import {
  Connection, Keypair, PublicKey, SendTransactionError, SystemProgram, TransactionMessage, VersionedTransaction,
} from '@solana/web3.js';
import bs58 from 'bs58';
import fs from 'fs';
import { Payout, PreparedPayout } from './claims';

const RPC_TIMEOUT_MS = 10_000;

export class SolanaPayout implements Payout {
  private readonly connection: Connection;

  constructor(rpcUrl: string, private readonly keypairPath: string) {
    this.connection = new Connection(rpcUrl, {
      commitment: 'confirmed',
      fetch: ((url: string, init: RequestInit) => fetch(url, { ...init, signal: AbortSignal.timeout(RPC_TIMEOUT_MS) })) as any,
    });
  }

  async prepare(wallet: string, lamports: number): Promise<PreparedPayout> {
    const payer = Keypair.fromSecretKey(new Uint8Array(JSON.parse(fs.readFileSync(this.keypairPath, 'utf8'))));
    const { blockhash, lastValidBlockHeight } = await this.connection.getLatestBlockhash();
    const transaction = new VersionedTransaction(
      new TransactionMessage({
        payerKey: payer.publicKey,
        recentBlockhash: blockhash,
        instructions: [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: new PublicKey(wallet), lamports })],
      }).compileToV0Message()
    );
    transaction.sign([payer]);
    return {
      signature: bs58.encode(transaction.signatures[0]),
      lastValidBlockHeight,
      send: () => this.send(transaction.serialize()),
    };
  }

  private async send(transaction: Uint8Array): Promise<'sent' | 'rejected'> {
    try {
      await this.connection.sendRawTransaction(transaction);
      return 'sent';
    } catch (error) {
      console.error('payout was not accepted:', error);
      // A SendTransactionError is the node's own refusal, unless it says that the transaction is already on the chain.
      // After any other error, such as a timeout, the node may still have it.
      const refused = error instanceof SendTransactionError && !/already been processed/i.test(error.message);
      return refused ? 'rejected' : 'sent';
    }
  }

  async status(signature: string, lastValidBlockHeight: number): Promise<'paid' | 'failed' | 'pending'> {
    // Height first: once every block that could hold the transaction is final, a missing one never lands.
    const expired = (await this.connection.getBlockHeight('finalized')) > lastValidBlockHeight;
    const { value } = await this.connection.getSignatureStatuses([signature], { searchTransactionHistory: expired });
    const found = value[0];
    if (!found) return expired ? 'failed' : 'pending';
    if (found.confirmationStatus !== 'confirmed' && found.confirmationStatus !== 'finalized') return 'pending';
    return found.err ? 'failed' : 'paid';
  }
}

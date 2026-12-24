// The Slack client is created on import and needs a value to start. A developer's own .env must not change a test.
Object.assign(process.env, { COMMON_BOT_SLACK_TOKEN: 'unused-in-tests', COSMOS_SECRETKEY: '', COSMOS_AIRDROP_API_KEY: '' });

import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { loadSettings, LAMPORTS_PER_SOL } from '../source/config';
import { Payout, PreparedPayout } from '../source/services/claims';
import { ClaimRequest } from '../source/services/claimStore';

export const SOL = LAMPORTS_PER_SOL;
export const HOUR = 60 * 60 * 1000;
export const settings = loadSettings({ SECRETKEY: 'test-secret', SONIC_API_KEY: 'test-api-key' });
export const limits = settings.limits;

export const newDbPath = () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'faucet-test-'));
  process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true }));
  return path.join(folder, 'claims.sqlite');
};

let addresses = 0;
export const newIp = () => `203.0.113.${(addresses += 1)}`;

/** A claim that shares nothing with any other claim, apart from what the test sets. */
export const newRequest = (over: Partial<ClaimRequest> = {}): ClaimRequest => ({
  requestId: randomUUID(),
  wallet: `wallet-${randomUUID()}`,
  lamports: 5 * SOL,
  ip: newIp(),
  device: randomUUID(),
  ...over,
});

/** Stands in for the chain: remembers what was sent, and answers as the test says. */
export class FakePayout implements Payout {
  sent: { wallet: string; lamports: number; signature: string }[] = [];
  prepareFails = false;
  sendResult: 'sent' | 'rejected' = 'sent';
  result: 'paid' | 'failed' | 'pending' | 'node down' = 'paid';
  beforeSend: () => void = () => {};

  async prepare(wallet: string, lamports: number): Promise<PreparedPayout> {
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (this.prepareFails) throw new Error('no blockhash');
    const signature = `signature-${randomUUID()}`;
    return {
      signature,
      lastValidBlockHeight: 100,
      send: async () => {
        this.beforeSend();
        if (this.sendResult === 'sent') this.sent.push({ wallet, lamports, signature });
        return this.sendResult;
      },
    };
  }

  async status() {
    if (this.result === 'node down') throw new Error('node down');
    return this.result;
  }
}

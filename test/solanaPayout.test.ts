import { newDbPath, SOL } from './support';
import { Keypair } from '@solana/web3.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { SolanaPayout } from '../source/services/solanaPayout';

const context = { slot: 1 };
const refusal = (reason: string) => ({ error: { code: -32002, message: `Transaction simulation failed: ${reason}`, data: { logs: [] } } });
const statusOf = (value: object | null) => ({ result: { context, value: [value] } });
const confirmed = { slot: 1, confirmations: 3, err: null, confirmationStatus: 'confirmed' };

/** A Solana node that answers what the test sets, or hangs up when the test sets nothing. */
const start = async (t: { after(fn: () => void): void }) => {
  const answers: Record<string, object | undefined> = {
    getLatestBlockhash: { result: { context, value: { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 150 } } },
  };
  const calls: { method: string; params: any[] }[] = [];
  const node = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { id, method, params } = JSON.parse(body);
    calls.push({ method, params });
    if (!answers[method]) return req.socket.destroy();
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ jsonrpc: '2.0', id, ...answers[method] }));
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => node.once('listening', resolve));
  t.after(() => node.close());

  const keypairPath = `${newDbPath()}.json`;
  fs.writeFileSync(keypairPath, JSON.stringify([...Keypair.generate().secretKey]));
  return { answers, calls, payout: new SolanaPayout(`http://127.0.0.1:${(node.address() as AddressInfo).port}`, keypairPath) };
};

test('only a clear refusal by the node counts as rejected', async (t) => {
  const { answers, payout } = await start(t);
  const transfer = await payout.prepare(Keypair.generate().publicKey.toBase58(), SOL);
  answers.sendTransaction = { result: transfer.signature };
  assert.equal(await transfer.send(), 'sent');
  answers.sendTransaction = refusal('Attempt to debit an account but found no record of a prior credit.');
  assert.equal(await transfer.send(), 'rejected');
  answers.sendTransaction = refusal('This transaction has already been processed');
  assert.equal(await transfer.send(), 'sent');
  answers.sendTransaction = undefined;
  assert.equal(await transfer.send(), 'sent', 'the node may have it, although the answer was lost');
});

test('a missing transaction has failed only once its last possible block is final', async (t) => {
  const { answers, calls, payout } = await start(t);
  answers.getSignatureStatuses = statusOf(null);
  answers.getBlockHeight = { result: 150 };
  assert.equal(await payout.status('signature', 150), 'pending');
  answers.getBlockHeight = { result: 151 };
  assert.equal(await payout.status('signature', 150), 'failed');

  const [height, statuses] = calls.slice(-2);
  assert.equal(height.params[0].commitment, 'finalized');
  assert.equal(statuses.params[1].searchTransactionHistory, true, 'older blocks are searched before giving up');
});

test('a transaction on the chain is paid once confirmed, or failed if it has an error', async (t) => {
  const { answers, payout } = await start(t);
  answers.getBlockHeight = { result: 151 };
  for (const [found, status] of [
    [confirmed, 'paid'],
    [{ ...confirmed, confirmationStatus: 'finalized', confirmations: null }, 'paid'],
    [{ ...confirmed, confirmationStatus: 'processed' }, 'pending'],
    [{ ...confirmed, err: { InstructionError: [0, 'Custom'] } }, 'failed'],
  ] as const) {
    answers.getSignatureStatuses = statusOf(found);
    assert.equal(await payout.status('signature', 150), status);
  }
});

test('no answer from the node is an error, not a result', async (t) => {
  const { answers, payout } = await start(t);
  await assert.rejects(payout.status('signature', 150));
  answers.getBlockHeight = { result: 151 };
  answers.getSignatureStatuses = { error: { code: -32011, message: 'Transaction history is not available from this node' } };
  await assert.rejects(payout.status('signature', 150));
  answers.getLatestBlockhash = undefined;
  await assert.rejects(payout.prepare(Keypair.generate().publicKey.toBase58(), SOL));
});

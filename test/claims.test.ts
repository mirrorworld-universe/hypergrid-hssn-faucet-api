import { HOUR, FakePayout, limits, newDbPath, newIp, newRequest, SOL } from './support';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { ClaimService } from '../source/services/claims';
import { ClaimStore } from '../source/services/claimStore';

const setup = (over: Partial<typeof limits> = {}, dbPath = newDbPath()) => {
  const clock = { time: Date.UTC(2026, 0, 1) };
  const payout = new FakePayout();
  const store = new ClaimStore(dbPath);
  const claims = new ClaimService(store, payout, { ...limits, ...over }, { waitMs: 0, pollMs: 1, now: () => clock.time });
  return { claims, clock, dbPath, payout, store };
};

const limitedBy = (outcome: { kind: string; by?: string }) => (outcome.kind === 'limited' ? outcome.by : outcome.kind);

test('a wallet claims once per window, whatever its IP and device', async () => {
  const { claims, clock, payout } = setup();
  const { wallet } = newRequest();
  assert.equal((await claims.claim(newRequest({ wallet }))).kind, 'paid');
  assert.deepEqual(await claims.claim(newRequest({ wallet })), { kind: 'limited', by: 'wallet', retryAt: clock.time + 8 * HOUR });

  clock.time += 8 * HOUR - 1;
  assert.equal(limitedBy(await claims.claim(newRequest({ wallet }))), 'wallet');
  clock.time += 1;
  assert.equal((await claims.claim(newRequest({ wallet }))).kind, 'paid');
  assert.equal(payout.sent.length, 2);
});

test('an IP and a device have their own limits', async () => {
  const { claims } = setup({ perIp: 3, perDevice: 1 });
  const ip = newIp();
  for (let i = 0; i < 3; i += 1) assert.equal((await claims.claim(newRequest({ ip }))).kind, 'paid');
  assert.equal(limitedBy(await claims.claim(newRequest({ ip }))), 'ip');

  const device = randomUUID();
  assert.equal((await claims.claim(newRequest({ device }))).kind, 'paid');
  assert.equal(limitedBy(await claims.claim(newRequest({ device }))), 'device');
});

test('the whole pool stops at its daily cap and opens again after a day', async () => {
  const { claims, clock, payout } = setup({ dailyCapLamports: 12 * SOL });
  assert.equal((await claims.claim(newRequest())).kind, 'paid');
  assert.equal((await claims.claim(newRequest())).kind, 'paid');
  assert.equal(limitedBy(await claims.claim(newRequest())), 'pool');
  assert.equal((await claims.claim(newRequest({ lamports: 2 * SOL }))).kind, 'paid', 'what is left can still be claimed');
  assert.equal(payout.sent.reduce((sum, { lamports }) => sum + lamports, 0), 12 * SOL);

  clock.time += 24 * HOUR;
  assert.equal((await claims.claim(newRequest())).kind, 'paid');
});

for (const [shared, allowed] of [['wallet', 1], ['ip', 3], ['device', 1], ['pool', 4]] as const) {
  test(`claims at the same moment can't pass the ${shared} limit together`, async () => {
    const { claims, payout } = setup({ perIp: 3, perDevice: 1, dailyCapLamports: 20 * SOL });
    const same = shared === 'pool' ? {} : { [shared]: newRequest()[shared] };
    const outcomes = await Promise.all(Array.from({ length: 20 }, () => claims.claim(newRequest(same))));
    assert.equal(outcomes.filter(({ kind }) => kind === 'paid').length, allowed);
    assert.equal(outcomes.filter((outcome) => limitedBy(outcome) === shared).length, 20 - allowed);
    assert.equal(payout.sent.length, allowed);
  });
}

test("claims at the same moment from separate processes can't both pass", async () => {
  const { dbPath, store } = setup();
  const startAt = String(Date.now() + 4000);
  const reserve = () => promisify(execFile)(
    process.execPath,
    ['-r', 'ts-node/register/transpile-only', path.join(__dirname, 'reserveAt.ts'), dbPath, startAt, 'one-wallet']
  );
  const outcomes = (await Promise.all(Array.from({ length: 6 }, reserve))).map(({ stdout }) => stdout.trim());
  assert.deepEqual(outcomes.sort(), ['limited', 'limited', 'limited', 'limited', 'limited', 'reserved']);
  store.close();
});

test('a restart keeps the limits', async () => {
  const first = setup();
  const { wallet } = newRequest();
  assert.equal((await first.claims.claim(newRequest({ wallet }))).kind, 'paid');
  first.store.close();

  const second = setup({}, first.dbPath);
  assert.equal(limitedBy(await second.claims.claim(newRequest({ wallet }))), 'wallet');
  assert.equal(second.payout.sent.length, 0);
});

test('repeating a request returns the first payout and never pays again', async () => {
  const { claims, clock, payout } = setup();
  const request = newRequest();
  const together = await Promise.all([claims.claim(request), claims.claim(request)]);
  assert.deepEqual(together.map(({ kind }) => kind).sort(), ['in-progress', 'paid']);
  clock.time += 9 * HOUR;
  assert.deepEqual(await claims.claim(request), { kind: 'paid', signature: payout.sent[0].signature });
  assert.equal((await claims.claim({ ...request, wallet: 'another-wallet' })).kind, 'id-used');
  assert.equal(payout.sent.length, 1);
});

test('a payout that fails releases the claim', async () => {
  const failures: [string, (payout: FakePayout) => void][] = [
    ['it could not be prepared', (payout) => { payout.prepareFails = true; }],
    ['the node refused it', (payout) => { payout.sendResult = 'rejected'; }],
    ['it failed or expired on the chain', (payout) => { payout.result = 'failed'; }],
  ];
  for (const [name, breakIt] of failures) {
    const { claims, payout } = setup({ dailyCapLamports: 5 * SOL });
    const request = newRequest();
    breakIt(payout);
    assert.equal((await claims.claim(request)).kind, 'failed', name);
    Object.assign(payout, new FakePayout());
    assert.equal((await claims.claim(request)).kind, 'paid', `${name}: the same request can try again`);
  }
});

test('an unclear payout holds the claim until the chain gives an answer', async () => {
  for (const [answer, next] of [['paid', 'wallet'], ['failed', 'paid']] as const) {
    const { claims, payout } = setup();
    const { wallet } = newRequest();
    payout.result = 'node down';
    assert.deepEqual(await claims.claim(newRequest({ wallet })), { kind: 'pending', signature: payout.sent[0].signature });
    await claims.settleOutstanding();
    assert.equal(limitedBy(await claims.claim(newRequest({ wallet }))), 'wallet', 'held while unclear');

    payout.result = answer;
    await claims.settleOutstanding();
    payout.result = 'paid';
    assert.equal(limitedBy(await claims.claim(newRequest({ wallet }))), next);
  }
});

test('an open claim without an answer does not hold up the others', async () => {
  const { claims, payout } = setup();
  const [open, expired] = [newRequest(), newRequest()];
  payout.result = 'pending';
  await claims.claim(open);
  await claims.claim(expired);
  payout.status = async (signature?: string) => {
    if (signature === payout.sent[0].signature) throw new Error('no answer');
    return 'failed';
  };
  await claims.settleOutstanding();
  payout.status = async () => 'paid';
  assert.equal(limitedBy(await claims.claim(newRequest({ wallet: open.wallet }))), 'wallet');
  assert.equal(limitedBy(await claims.claim(newRequest({ wallet: expired.wallet }))), 'paid');
});

test('the signature is saved before the payout is sent, so a crash in between is settled later', async () => {
  const first = setup();
  const request = newRequest();
  first.payout.beforeSend = () => { throw new Error('crash'); };
  await assert.rejects(first.claims.claim(request), /crash/);
  first.store.close();

  const second = setup({}, first.dbPath);
  assert.equal((await second.claims.claim(request)).kind, 'pending', 'held after the restart');
  second.payout.result = 'failed';
  await second.claims.settleOutstanding();
  second.payout.result = 'paid';
  assert.equal((await second.claims.claim(request)).kind, 'paid');
});

test('a reservation that a crash left behind is released, and its old payout can no longer be sent', async () => {
  const { claims, clock, store } = setup();
  const request = newRequest();
  assert.equal(store.reserve(request, limits, clock.time).kind, 'reserved');
  clock.time += 2 * 60 * 1000;
  await claims.settleOutstanding();
  assert.equal(store.reserve(newRequest({ wallet: request.wallet }), limits, clock.time).kind, 'limited', 'two minutes is not long enough');
  clock.time += 1;
  await claims.settleOutstanding();
  assert.equal(store.markSent(request.requestId, 'late', 100), false);
  assert.equal(store.reserve(newRequest({ wallet: request.wallet }), limits, clock.time).kind, 'reserved');
});

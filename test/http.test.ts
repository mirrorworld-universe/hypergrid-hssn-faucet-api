import { FakePayout, HOUR, limits, newDbPath, newIp, settings, SOL } from './support';
import { Keypair } from '@solana/web3.js';
import axios from 'axios';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { mock, test } from 'node:test';
import { createApp } from '../source/app';
import { Settings } from '../source/config';
import { hssnRoutes, sonicRoutes } from '../source/routes/api';
import { ClaimService } from '../source/services/claims';
import { ClaimStore } from '../source/services/claimStore';
import { requestIdFor } from '../source/services/turnstile';

const CLOUDFLARE_IP = '104.16.0.1';
const solved = { success: true, hostname: 'faucet.sonicsvm.org', action: 'faucet-claim' };

/** The real app on a local port, with a fake chain and a fake siteverify. */
const start = async (t: { after(fn: () => void): void }, over: Partial<Settings> = {}, routes = sonicRoutes) => {
  const clock = { time: Date.now() };
  const payout = new FakePayout();
  const merged = { ...settings, ...over };
  const store = new ClaimStore(newDbPath());
  const claims = new ClaimService(store, payout, merged.limits, { waitMs: 0, pollMs: 1, now: () => clock.time });
  const siteverify = mock.method(axios, 'post', async (): Promise<unknown> => ({ status: 200, data: solved }));
  const server = createApp(routes(merged, claims)).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => { siteverify.mock.restore(); server.close(); });

  const request = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, init);
    return { status: response.status, body: (await response.json()) as any };
  };
  /** A claim through the website, by a visitor who shares nothing with any other visitor. */
  const claim = ({ wallet = newWallet(), amount = '5', token = randomUUID() as string, device = randomUUID() as string, ip = newIp() } = {}) =>
    request(`/airdrop/${wallet}/${amount}/${token}?device=${device}`, { headers: { 'x-real-ip': CLOUDFLARE_IP, 'cf-connecting-ip': ip } });
  const partnerClaim = (key: string | null, wallet = newWallet()) =>
    request('/airdrop', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key === null ? {} : { 'api-key': key }) },
      body: JSON.stringify({ data: { user: wallet, amount: 1 } }),
    });
  return { claim, clock, partnerClaim, payout, request, siteverify, store };
};

const newWallet = () => Keypair.generate().publicKey.toBase58();
const answer = (data: unknown, status = 200) => async () => ({ status, data });

test('a claim without a CAPTCHA token is refused before anything else happens', async (t) => {
  const { payout, request, siteverify } = await start(t);
  const wallet = newWallet();
  const paths = ['5', '5/', '5/%20', `5/${'x'.repeat(2049)}`].map((rest) => `/airdrop/${wallet}/${rest}`);
  for (const path of [...paths, `/AIRDROP/${wallet}/5/`, '/airdrop/not-a-wallet/5/', `/airdrop/${wallet}/5/?device=${randomUUID()}`]) {
    assert.equal((await request(path)).status, 401, path);
  }
  assert.equal((await request(`/airdrop/${wallet}/5//`)).status, 404);
  assert.equal((await request(`/airdrop/${wallet}`)).status, 404);
  assert.equal(siteverify.mock.callCount(), 0);
  assert.equal(payout.sent.length, 0);
});

test('a claim is paid only on a clear yes from siteverify, for this site and this action', async (t) => {
  const { claim, payout, siteverify } = await start(t);
  const refusals: [string, number, () => Promise<unknown>][] = [
    ['invalid token', 401, answer({ success: false, 'error-codes': ['invalid-input-response'] })],
    ['expired or used token', 401, answer({ success: false, 'error-codes': ['timeout-or-duplicate'] }, 400)],
    ['another site', 401, answer({ ...solved, hostname: 'example.com' })],
    ['no site', 401, answer({ success: true, action: solved.action })],
    ['another action', 401, answer({ ...solved, action: 'login' })],
    ['no action', 401, answer({ success: true, hostname: solved.hostname })],
    ['wrong secret', 503, answer({ success: false, 'error-codes': ['invalid-input-secret'] }, 400)],
    ['Cloudflare error', 503, answer({ success: false, 'error-codes': ['internal-error'] })],
    ['not a boolean', 503, answer({ ...solved, success: 'true' })],
    ['an error page', 503, answer('<html>', 502)],
    ['an empty answer', 503, answer(undefined)],
    ['no connection', 503, async () => { throw new Error('ECONNREFUSED'); }],
  ];
  for (const [name, status, siteverifyAnswer] of refusals) {
    siteverify.mock.mockImplementation(siteverifyAnswer);
    assert.equal((await claim()).status, status, name);
  }
  assert.equal(payout.sent.length, 0);
});

test('every claim is refused while the CAPTCHA secret is not set', async (t) => {
  const { claim, payout, siteverify } = await start(t, { captcha: { ...settings.captcha, secret: '' } });
  assert.equal((await claim()).status, 503);
  assert.equal(siteverify.mock.callCount(), 0);
  assert.equal(payout.sent.length, 0);
});

test('a solved CAPTCHA pays the wallet and returns the signature', async (t) => {
  const { claim, payout, siteverify } = await start(t);
  const wallet = newWallet();
  const response = await claim({ wallet, token: 'the-token', ip: '198.51.100.7' });
  assert.deepEqual(response, { status: 200, body: { status: 'ok', data: payout.sent[0].signature } });
  assert.deepEqual([payout.sent[0].wallet, payout.sent[0].lamports], [wallet, 5 * SOL]);

  const [url, body] = siteverify.mock.calls[0].arguments as unknown[];
  assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.deepEqual(body, {
    secret: 'test-secret', response: 'the-token', remoteip: '198.51.100.7', idempotency_key: requestIdFor('the-token'),
  });
  assert.match(requestIdFor('the-token'), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('one token pays once: a retry gets the first signature, another wallet gets nothing', async (t) => {
  const { claim, payout } = await start(t);
  const [wallet, token] = [newWallet(), 'one-token'];
  const first = await claim({ wallet, token });
  assert.deepEqual(await claim({ wallet, token }), first);
  assert.equal((await claim({ token })).status, 401);
  assert.equal(payout.sent.length, 1);
});

test('claims for one wallet at the same moment pay once, even after each solved its own CAPTCHA', async (t) => {
  const { claim, payout, siteverify } = await start(t);
  let release = () => {};
  const allArrived = new Promise<void>((resolve) => { release = resolve; });
  siteverify.mock.mockImplementation(async () => {
    if (siteverify.mock.callCount() >= 9) release();
    await allArrived;
    return { status: 200, data: solved };
  });
  const wallet = newWallet();
  const statuses = (await Promise.all(Array.from({ length: 10 }, () => claim({ wallet })))).map(({ status }) => status);
  assert.deepEqual(statuses.sort(), [200, ...Array(9).fill(429)]);
  assert.equal(payout.sent.length, 1);
});

test('the limits say who is limited and until when', async (t) => {
  const { claim, clock } = await start(t);
  clock.time = Date.UTC(2026, 0, 1, 11, 59, 30);
  const [wallet, device, ip] = [newWallet(), randomUUID(), newIp()];
  await claim({ wallet, device, ip });
  assert.deepEqual(await claim({ wallet }), {
    status: 429, body: { message: 'This wallet has already claimed. The next claim is possible after 2026-01-01 20:00 UTC.' },
  });
  assert.match((await claim({ device })).body.message, /^This device/);
  await claim({ ip });
  await claim({ ip });
  assert.match((await claim({ ip })).body.message, /^Your network/);
  clock.time += 8 * HOUR;
  assert.equal((await claim({ wallet, device, ip })).status, 200);
});

test('the daily cap applies to the website and partners together', async (t) => {
  const { claim, partnerClaim } = await start(t, { limits: { ...limits, dailyCapLamports: 6 * SOL } });
  assert.equal((await claim()).status, 200);
  assert.equal((await partnerClaim('test-api-key')).status, 200);
  assert.deepEqual(await partnerClaim('test-api-key'), {
    status: 429, body: { message: 'The faucet has paid out its daily limit. Please try again later.' },
  });
  assert.equal((await claim({ amount: '0.1' })).status, 429);
});

test('a partner needs the right key and meets the same wallet limit', async (t) => {
  const { claim, partnerClaim, payout } = await start(t);
  for (const key of [null, '', 'wrong', 'test-api-key2']) assert.equal((await partnerClaim(key)).status, 401);
  assert.equal(payout.sent.length, 0);

  const wallet = newWallet();
  assert.equal((await partnerClaim('test-api-key', wallet)).status, 200);
  assert.equal((await partnerClaim('test-api-key', wallet)).status, 429);
  assert.equal((await claim({ wallet })).status, 429);
});

test('no key opens the partner route while its key is not set', async (t) => {
  const { partnerClaim } = await start(t, { apiKey: '' });
  for (const key of [null, '', 'undefined']) assert.equal((await partnerClaim(key)).status, 401);
});

test('a wrong wallet, amount or device ID is refused without a payout', async (t) => {
  const { claim, payout } = await start(t);
  for (const bad of [{ wallet: 'nope' }, { amount: '5.1' }, { amount: '0' }, { amount: '-1' }, { amount: 'NaN' }, { amount: '1e-10' }, { device: '' }, { device: 'me' }]) {
    assert.equal((await claim(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(payout.sent.length, 0);
});

test('a claim is refused when nginx does not say who the visitor is', async (t) => {
  const { payout, request } = await start(t);
  assert.equal((await request(`/airdrop/${newWallet()}/5/token?device=${randomUUID()}`)).status, 503);
  assert.equal(payout.sent.length, 0);
});

test("Cloudflare's own device ID is used when siteverify returns one", async (t) => {
  const { claim, siteverify } = await start(t);
  siteverify.mock.mockImplementation(answer({ ...solved, metadata: { ephemeral_id: 'x:9f78e0ed210960d7693b167e' } }));
  assert.equal((await claim()).status, 200);
  assert.match((await claim()).body.message, /^This device/);
});

test('nothing is paid while the claims database cannot be used', async (t) => {
  const { claim, partnerClaim, payout, store } = await start(t);
  store.close();
  assert.deepEqual(await claim(), { status: 503, body: { error: 'Please try again later.' } });
  assert.equal((await partnerClaim('test-api-key')).status, 503);
  assert.equal(payout.sent.length, 0);
});

test('failures get a short answer without internal details', async (t) => {
  const { claim, payout, request } = await start(t);
  payout.sendResult = 'rejected';
  assert.deepEqual(await claim(), { status: 503, body: { error: 'The airdrop could not be sent. Please try again.' } });
  payout.sendResult = 'sent';
  payout.result = 'pending';
  assert.deepEqual(await claim(), { status: 202, body: { status: 'pending', data: payout.sent[0].signature } });

  assert.deepEqual(await request('/airdrop/%/5/token'), { status: 400, body: { error: 'Bad request' } });
  const badJson = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' };
  assert.deepEqual(await request('/airdrop', badJson), { status: 400, body: { error: 'Bad request' } });
  assert.deepEqual(await request('/'), { status: 404, body: { message: 'not found, req_path: /' } });
});

test('the HSSN mode has the same CAPTCHA and key checks', async (t) => {
  const { claim, partnerClaim } = await start(t, {}, hssnRoutes);
  assert.equal((await claim()).status, 503, 'its CAPTCHA secret is not set');
  assert.equal((await partnerClaim(null)).status, 401);
});

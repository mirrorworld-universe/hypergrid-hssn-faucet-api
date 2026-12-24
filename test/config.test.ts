import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSettings } from '../source/config';

test('the limits have safe defaults', () => {
  for (const env of [{}, { CLAIMS_PER_IP: '', DAILY_CAP_SOL: ' ' }]) {
    assert.deepEqual(loadSettings(env).limits, { windowMs: 8 * 3_600_000, perIp: 3, perDevice: 1, dailyCapLamports: 500e9 });
  }
  assert.equal(loadSettings({ DAILY_CAP_SOL: '0' }).limits.dailyCapLamports, 0, '0 stops every payout');
});

test('a limit that is not a valid number stops the service', () => {
  for (const value of ['none', '-1', '0', '1.5', 'Infinity', '1,000']) {
    assert.throws(() => loadSettings({ CLAIMS_PER_IP: value }), /CLAIMS_PER_IP must be a whole number/, value);
  }
  assert.throws(() => loadSettings({ DAILY_CAP_SOL: '-1' }));
  assert.throws(() => loadSettings({ CLAIM_WINDOW_HOURS: '0' }));
});

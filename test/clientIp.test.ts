import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clientIp, ipLimitKey } from '../source/services/clientIp';

const from = (remoteAddress: string | undefined, headers: Record<string, string> = {}) =>
  clientIp({ headers, socket: { remoteAddress } } as any);

test('a visitor through Cloudflare and the local nginx is known by CF-Connecting-IP', () => {
  for (const nginx of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    for (const cloudflare of ['104.16.0.1', '162.158.1.2', '2606:4700::1']) {
      assert.equal(from(nginx, { 'x-real-ip': cloudflare, 'cf-connecting-ip': '198.51.100.7' }), '198.51.100.7');
    }
  }
});

test('CF-Connecting-IP counts for nothing when the request did not come through Cloudflare', () => {
  const claimed = { 'cf-connecting-ip': '198.51.100.7' };
  assert.equal(from('127.0.0.1', { ...claimed, 'x-real-ip': '203.0.113.9' }), '203.0.113.9');
  assert.equal(from('203.0.113.9', claimed), '203.0.113.9');
  assert.equal(from('203.0.113.9', { ...claimed, 'x-real-ip': '104.16.0.1' }), '203.0.113.9', 'only the local nginx may set X-Real-IP');
});

test('without a usable address there is no visitor address', () => {
  assert.equal(from(undefined), null);
  assert.equal(from('127.0.0.1', { 'cf-connecting-ip': '198.51.100.7' }), null, 'nginx did not set X-Real-IP');
  assert.equal(from('127.0.0.1', { 'x-real-ip': '104.16.0.1' }), null);
  assert.equal(from('127.0.0.1', { 'x-real-ip': '104.16.0.1', 'cf-connecting-ip': '198.51.100.7, 198.51.100.8' }), null);
  assert.equal(from('127.0.0.1', { 'x-real-ip': 'unknown' }), null);
});

test('one address has one spelling, and an IPv6 /64 counts as one address', () => {
  const key = (ip: string) => ipLimitKey(from(ip) as string);
  assert.equal(key('::ffff:198.51.100.7'), '198.51.100.7');
  assert.equal(key('198.51.100.7'), '198.51.100.7');
  assert.equal(key('2001:db8:0:1::1'), '2001:db8:0:1::/64');
  assert.equal(key('2001:0DB8:0000:0001:ffff:0:0:2'), '2001:db8:0:1::/64');
  assert.equal(key('fe80::1%eth0'), 'fe80:0:0:0::/64');
  assert.notEqual(key('2001:db8:0:2::1'), key('2001:db8:0:1::1'));
});

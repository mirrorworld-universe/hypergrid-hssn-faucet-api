import { Request } from 'express';
import { BlockList, isIP } from 'net';

// https://www.cloudflare.com/ips/, read on 24 Dec 2026.
const CLOUDFLARE_RANGES = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
  '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
  '2a06:98c0::/29', '2c0f:f248::/32',
];

const listOf = (ranges: string[]): BlockList => {
  const list = new BlockList();
  for (const range of ranges) {
    const [address, bits] = range.split('/');
    list.addSubnet(address, Number(bits), isIP(address) === 6 ? 'ipv6' : 'ipv4');
  }
  return list;
};
const cloudflare = listOf(CLOUDFLARE_RANGES);
const loopback = listOf(['127.0.0.0/8', '::1/128']);
const contains = (list: BlockList, ip: string) => list.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');

/** The eight groups of an IPv6 address, without leading zeros. */
const ipv6Groups = (ip: string): string[] => {
  const [head, tail] = new URL(`http://[${ip}]`).hostname.slice(1, -1).split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  return [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
};

/** One spelling per address, with IPv4 inside IPv6 (::ffff:1.2.3.4) turned back into IPv4. Null if it isn't an address. */
const parseIp = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const ip = raw.trim().replace(/%.*$/, '');
  if (isIP(ip) !== 6) return isIP(ip) === 4 ? ip : null;
  const groups = ipv6Groups(ip);
  if (groups.slice(0, 5).every((group) => group === '0') && groups[5] === 'ffff') {
    const [high, low] = [parseInt(groups[6], 16), parseInt(groups[7], 16)];
    return [high >> 8, high & 255, low >> 8, low & 255].join('.');
  }
  return groups.join(':');
};

/**
 * The visitor's address. Anyone can send these headers, so each one counts only when the machine that
 * sets it sent the request: X-Real-IP from the nginx on this machine, CF-Connecting-IP from Cloudflare.
 */
export const clientIp = (req: Pick<Request, 'headers' | 'socket'>): string | null => {
  const peer = parseIp(req.socket.remoteAddress);
  if (!peer) return null;
  const sender = contains(loopback, peer) ? parseIp(req.headers['x-real-ip']) : peer;
  if (!sender) return null;
  return contains(cloudflare, sender) ? parseIp(req.headers['cf-connecting-ip']) : sender;
};

/** What the IP limit counts. One IPv6 customer gets at least a whole /64, so that counts as one address. */
export const ipLimitKey = (ip: string): string => (isIP(ip) === 6 ? `${ip.split(':').slice(0, 4).join(':')}::/64` : ip);

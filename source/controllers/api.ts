import { PublicKey } from '@solana/web3.js';
import { randomUUID } from 'crypto';
import { Request, Response } from 'express';
import fs from 'fs';
import { LAMPORTS_PER_SOL, Settings } from '../config';
import { isApiKey } from '../services/apiKey';
import { ClaimOutcome, ClaimService } from '../services/claims';
import { clientIp, ipLimitKey } from '../services/clientIp';
import { requestIdFor, verifyCaptcha } from '../services/turnstile';

const MAX_SOL_PER_CLAIM = 5;
const DEVICE_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The random ID that the website keeps in the browser. */
const browserId = (device: unknown): string | null => (typeof device === 'string' && DEVICE_ID.test(device) ? device : null);

const parseTransfer = (user: unknown, amount: unknown): { wallet: string; lamports: number } | { error: string } => {
  let wallet: string;
  try {
    wallet = new PublicKey(String(user)).toBase58();
  } catch {
    return { error: 'Invalid Solana address' };
  }
  const lamports = Math.floor(Number(amount) * LAMPORTS_PER_SOL);
  if (!(lamports > 0)) return { error: 'Amount must be a positive number' };
  if (lamports > MAX_SOL_PER_CLAIM * LAMPORTS_PER_SOL) return { error: `Airdrop amount must <= ${MAX_SOL_PER_CLAIM}` };
  return { wallet, lamports };
};

const limitMessage = (outcome: Extract<ClaimOutcome, { kind: 'limited' }>): string => {
  if (outcome.by === 'pool') return 'The faucet has paid out its daily limit. Please try again later.';
  const nextMinute = new Date(Math.ceil(outcome.retryAt / 60_000) * 60_000);
  const again = `${nextMinute.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const who = { wallet: 'This wallet has', ip: 'Your network has', device: 'This device has' }[outcome.by];
  return `${who} already claimed. The next claim is possible after ${again}.`;
};

const reply = (res: Response, outcome: ClaimOutcome) => {
  switch (outcome.kind) {
    case 'paid':
      return res.status(200).json({ status: 'ok', data: outcome.signature });
    case 'pending':
      return res.status(202).json({ status: 'pending', data: outcome.signature });
    case 'limited':
      return res.status(429).json({ message: limitMessage(outcome) });
    case 'in-progress':
      return res.status(409).json({ error: 'This claim is already being processed.' });
    case 'id-used':
      return res.status(401).json({ error: 'This CAPTCHA was already used. Please complete it again.' });
    case 'failed':
      return res.status(503).json({ error: 'The airdrop could not be sent. Please try again.' });
  }
};

export const createSonicController = (settings: Settings, claims: ClaimService) => ({
  airdrop: async (req: Request, res: Response) => {
    const token = req.params.token ?? '';
    const ip = clientIp(req);
    const captcha = await verifyCaptcha(token, ip, settings.captcha);
    if (!captcha.ok) return res.status(captcha.status).json({ error: captcha.error });

    const transfer = parseTransfer(req.params.user, req.params.amount);
    if ('error' in transfer) return res.status(400).json(transfer);

    if (!ip) {
      console.error('The visitor has no address: nginx must set X-Real-IP');
      return res.status(503).json({ error: 'Please try again later.' });
    }
    const device = captcha.deviceId ?? browserId(req.query.device);
    if (!device) return res.status(400).json({ error: 'Please reload the page and try again.' });

    return reply(res, await claims.claim({ requestId: requestIdFor(token), ...transfer, ip: ipLimitKey(ip), device }));
  },

  airdropWithApikey: async (req: Request, res: Response) => {
    if (!isApiKey(req.get('API-KEY'), settings.apiKey)) return res.status(401).json({ error: 'Invalid apikey' });

    const transfer = parseTransfer(req.body?.data?.user, req.body?.data?.amount);
    if ('error' in transfer) return res.status(400).json(transfer);

    return reply(res, await claims.claim({ requestId: randomUUID(), ...transfer, ip: null, device: null }));
  },

  walletsCount: async (req: Request, res: Response) => {
    try {
      const wallets = fs.readFileSync('.wallets').toString();
      res.status(200).json({ status: 'ok', data: wallets });
    } catch (error: any) {
      res.status(401).json({ error: error.toString() });
    }
  },
});

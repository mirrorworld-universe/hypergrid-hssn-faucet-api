import { config as dotEnvConfig } from 'dotenv';
import path from 'path';
dotEnvConfig();

export const LAMPORTS_PER_SOL = 1_000_000_000;

export interface CaptchaSettings {
  secret: string;
  hostnames: string[];
  action: string;
}

/** A wallet can always claim once per window. The other limits are settings. */
export interface ClaimLimits {
  windowMs: number;
  perIp: number;
  perDevice: number;
  dailyCapLamports: number;
}

export interface Settings {
  host: string;
  rpcUrl: string;
  keypairPath: string;
  claimsDbPath: string;
  apiKey: string;
  captcha: CaptchaSettings;
  limits: ClaimLimits;
}

type Env = Record<string, string | undefined>;

// An unset or empty setting takes its default. Anything else that isn't a valid whole number stops
// the service at startup, so a typo can't switch a limit off.
const wholeNumber = (env: Env, name: string, fallback: number, min: number): number => {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min) {
    throw new Error(`${name} must be a whole number of at least ${min}`);
  }
  return value;
};

export const loadSettings = (env: Env = process.env): Settings => ({
  // Only the nginx on this machine needs to reach the service.
  host: env.HOST || '127.0.0.1',
  rpcUrl: env.SOLANA_RPC_URL || 'http://127.0.0.1:8899',
  keypairPath: env.FAUCET_KEYPAIR_PATH || '/home/ubuntu/.config/solana/id.json',
  claimsDbPath: env.CLAIMS_DB_PATH || path.join(__dirname, '..', 'data', 'claims.sqlite'),
  apiKey: env.SONIC_API_KEY || '',
  captcha: {
    secret: env.SECRETKEY || '',
    hostnames: (env.TURNSTILE_HOSTNAMES || 'faucet.sonicsvm.org').split(',').map((name) => name.trim()).filter(Boolean),
    action: env.TURNSTILE_ACTION || 'faucet-claim',
  },
  limits: {
    windowMs: wholeNumber(env, 'CLAIM_WINDOW_HOURS', 8, 1) * 60 * 60 * 1000,
    perIp: wholeNumber(env, 'CLAIMS_PER_IP', 3, 1),
    perDevice: wholeNumber(env, 'CLAIMS_PER_DEVICE', 1, 1),
    dailyCapLamports: wholeNumber(env, 'DAILY_CAP_SOL', 500, 0) * LAMPORTS_PER_SOL,
  },
});

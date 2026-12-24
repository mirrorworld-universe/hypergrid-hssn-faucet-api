import axios from 'axios';
import { createHash } from 'crypto';
import { CaptchaSettings } from '../config';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const MAX_TOKEN_LENGTH = 2048;
const TIMEOUT_MS = 10_000;

// These say that our setup or Cloudflare is at fault, not the visitor.
const SERVICE_ERRORS = ['missing-input-secret', 'invalid-input-secret', 'internal-error'];

export type CaptchaResult =
  /** `deviceId` is Cloudflare's own device ID, which only some plans return. */
  | { ok: true; deviceId?: string }
  | { ok: false; status: 401 | 503; error: string };

const refused: CaptchaResult = { ok: false, status: 401, error: 'Please complete the CAPTCHA and try again.' };
const unavailable: CaptchaResult = { ok: false, status: 503, error: 'The CAPTCHA check is unavailable. Please try again later.' };

/**
 * One token stands for one claim, so the claim's ID comes from the token. Cloudflare can accept the
 * same token twice when the requests are close together; the claim store never accepts the same ID twice.
 */
export const requestIdFor = (token: string): string => {
  const hash = createHash('sha256').update(token).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
};

/** Passes only on a clear yes from Cloudflare for this site and this action. */
export const verifyCaptcha = async (token: string, ip: string | null, settings: CaptchaSettings): Promise<CaptchaResult> => {
  if (!token.trim() || token.length > MAX_TOKEN_LENGTH) return refused;
  if (!settings.secret) {
    console.error('SECRETKEY is not set, so every claim is refused');
    return unavailable;
  }

  let answer: any;
  try {
    const response = await axios.post(
      SITEVERIFY_URL,
      { secret: settings.secret, response: token, remoteip: ip ?? undefined, idempotency_key: requestIdFor(token) },
      { timeout: TIMEOUT_MS, validateStatus: () => true }
    );
    answer = response.data;
  } catch (error: any) {
    // Not the whole error: it contains the request, and the request contains the secret.
    console.error('siteverify could not be reached:', error.message);
    return unavailable;
  }

  if (answer?.success !== true) {
    const codes: string[] = Array.isArray(answer?.['error-codes']) ? answer['error-codes'] : [];
    console.warn('siteverify said no:', codes.join(', ') || 'no reason given');
    return answer?.success !== false || codes.some((code) => SERVICE_ERRORS.includes(code)) ? unavailable : refused;
  }
  if (!settings.hostnames.includes(answer.hostname) || answer.action !== settings.action) {
    console.warn('CAPTCHA token is for another page:', answer.hostname, answer.action);
    return refused;
  }
  return { ok: true, deviceId: answer.metadata?.ephemeral_id || undefined };
};

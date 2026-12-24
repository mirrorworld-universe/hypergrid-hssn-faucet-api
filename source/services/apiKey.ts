import { createHash, timingSafeEqual } from 'crypto';

const digest = (value: string) => createHash('sha256').update(value).digest();

/** A key that isn't configured never matches. */
export const isApiKey = (given: string | undefined, expected: string | undefined): boolean =>
  Boolean(given && expected) && timingSafeEqual(digest(given as string), digest(expected as string));

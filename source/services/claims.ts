import { ClaimLimits } from '../config';
import { ClaimRequest, ClaimStore, Reservation } from './claimStore';

const MINUTE_MS = 60 * 1000;
const ABANDONED_AFTER_MS = 2 * MINUTE_MS;
const KEEP_MS = 30 * 24 * 60 * MINUTE_MS;

export interface PreparedPayout {
  signature: string;
  lastValidBlockHeight: number;
  /** 'rejected' only when the node refused the transaction, so it can never land. Anything unclear is 'sent'. */
  send(): Promise<'sent' | 'rejected'>;
}

export interface Payout {
  /** Signs the transfer without sending it, so the signature can be saved before any money moves. */
  prepare(wallet: string, lamports: number): Promise<PreparedPayout>;
  /** 'failed' only when the transaction can never be paid. Throws if the node can't say. */
  status(signature: string, lastValidBlockHeight: number): Promise<'paid' | 'failed' | 'pending'>;
}

export type ClaimOutcome =
  | { kind: 'paid' | 'pending'; signature: string }
  | { kind: 'failed' | 'in-progress' | 'id-used' }
  | Extract<Reservation, { kind: 'limited' }>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class ClaimService {
  constructor(
    private readonly store: ClaimStore,
    private readonly payout: Payout,
    private readonly limits: ClaimLimits,
    private readonly timing = { waitMs: 20_000, pollMs: 500, now: Date.now }
  ) {}

  /** Pays a claim at most once per request ID. Repeating a request returns the first result. */
  async claim(request: ClaimRequest): Promise<ClaimOutcome> {
    const reservation = this.store.reserve(request, this.limits, this.timing.now());
    if (reservation.kind === 'limited') return reservation;
    if (reservation.kind === 'existing') {
      const { claim } = reservation;
      if (claim.wallet !== request.wallet || claim.lamports !== request.lamports) return { kind: 'id-used' };
      if (claim.status === 'reserved') return { kind: 'in-progress' };
      return { kind: claim.status === 'paid' ? 'paid' : 'pending', signature: claim.signature as string };
    }

    let payout: PreparedPayout;
    try {
      payout = await this.payout.prepare(request.wallet, request.lamports);
    } catch (error) {
      console.error('payout could not be prepared:', error);
      this.store.releaseReserved(request.requestId);
      return { kind: 'failed' };
    }

    const { signature, lastValidBlockHeight } = payout;
    if (!this.store.markSent(request.requestId, signature, lastValidBlockHeight)) return { kind: 'failed' };
    if ((await payout.send()) === 'rejected') {
      this.store.settle(signature, 'released');
      return { kind: 'failed' };
    }
    return this.waitForResult(signature, lastValidBlockHeight);
  }

  private async waitForResult(signature: string, lastValidBlockHeight: number): Promise<ClaimOutcome> {
    const deadline = this.timing.now() + this.timing.waitMs;
    for (;;) {
      const status = await this.settle(signature, lastValidBlockHeight).catch(() => 'pending' as const);
      if (status === 'paid') return { kind: 'paid', signature };
      if (status === 'failed') return { kind: 'failed' };
      if (this.timing.now() >= deadline) return { kind: 'pending', signature };
      await sleep(this.timing.pollMs);
    }
  }

  private async settle(signature: string, lastValidBlockHeight: number) {
    const status = await this.payout.status(signature, lastValidBlockHeight);
    if (status !== 'pending') this.store.settle(signature, status === 'paid' ? 'paid' : 'released');
    return status;
  }

  /** Finishes what a crash, a restart or a slow chain left open. Run it at startup and then regularly. */
  async settleOutstanding(): Promise<void> {
    const now = this.timing.now();
    this.store.releaseReservedBefore(now - ABANDONED_AFTER_MS);
    this.store.deleteBefore(now - Math.max(KEEP_MS, this.limits.windowMs));
    for (const { signature, lastValidBlockHeight } of this.store.sentClaims()) {
      // One claim without an answer must not hold up the others.
      await this.settle(signature, lastValidBlockHeight).catch((error) => {
        console.error(`claim ${signature} is still open:`, error.message);
      });
    }
  }
}

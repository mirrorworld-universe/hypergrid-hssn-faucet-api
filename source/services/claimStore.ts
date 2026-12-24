import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { ClaimLimits } from '../config';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ClaimRequest {
  requestId: string;
  wallet: string;
  lamports: number;
  /** Null for a partner service, which claims for its own users from its own server. */
  ip: string | null;
  device: string | null;
}

/**
 * reserved: counted, nothing signed yet. sent: signed and saved, so it may reach the chain.
 * paid: on the chain. released: it can never be paid, so it no longer counts.
 */
export interface Claim extends ClaimRequest {
  status: 'reserved' | 'sent' | 'paid' | 'released';
  signature: string | null;
  lastValidBlockHeight: number | null;
  createdAt: number;
}

export type Reservation =
  | { kind: 'reserved' }
  | { kind: 'existing'; claim: Claim }
  | { kind: 'limited'; by: 'wallet' | 'ip' | 'device'; retryAt: number }
  | { kind: 'limited'; by: 'pool' };

/** Every claim, in a SQLite file, so limits survive a restart and hold across processes. */
export class ClaimStore {
  private readonly db: Database.Database;

  constructor(file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    this.db = new Database(file, { timeout: 5000 });
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = FULL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS claims (
        requestId TEXT PRIMARY KEY,
        wallet TEXT NOT NULL,
        lamports INTEGER NOT NULL,
        ip TEXT,
        device TEXT,
        status TEXT NOT NULL,
        signature TEXT,
        lastValidBlockHeight INTEGER,
        createdAt INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS claims_by_wallet ON claims (wallet, createdAt);
      CREATE INDEX IF NOT EXISTS claims_by_ip ON claims (ip, createdAt);
      CREATE INDEX IF NOT EXISTS claims_by_device ON claims (device, createdAt);
      CREATE INDEX IF NOT EXISTS claims_by_time ON claims (createdAt);
    `);
  }

  /** Checks every limit and records the claim in one write transaction, so two claims can't both pass. */
  reserve(request: ClaimRequest, limits: ClaimLimits, now: number): Reservation {
    return this.db.transaction((): Reservation => {
      const claim = this.db.prepare('SELECT * FROM claims WHERE requestId = ?').get(request.requestId) as Claim | undefined;
      if (claim && claim.status !== 'released') return { kind: 'existing', claim };

      const since = now - limits.windowMs;
      const checks = [
        ['wallet', request.wallet, 1],
        ['ip', request.ip, limits.perIp],
        ['device', request.device, limits.perDevice],
      ] as const;
      for (const [by, value, max] of checks) {
        const last = value === null ? undefined : this.nthLatestClaim(by, value, since, max);
        if (last !== undefined) return { kind: 'limited', by, retryAt: last + limits.windowMs };
      }

      const paidToday = this.db
        .prepare("SELECT COALESCE(SUM(lamports), 0) FROM claims WHERE createdAt > ? AND status <> 'released'")
        .pluck()
        .get(now - DAY_MS) as number;
      if (paidToday + request.lamports > limits.dailyCapLamports) return { kind: 'limited', by: 'pool' };

      this.db
        .prepare(
          `INSERT OR REPLACE INTO claims (requestId, wallet, lamports, ip, device, status, createdAt)
           VALUES (@requestId, @wallet, @lamports, @ip, @device, 'reserved', @now)`
        )
        .run({ ...request, now });
      return { kind: 'reserved' };
    }).immediate();
  }

  /** When the n-th latest claim that still counts was made. Undefined if there are fewer than n. */
  private nthLatestClaim(column: 'wallet' | 'ip' | 'device', value: string, since: number, n: number): number | undefined {
    return this.db
      .prepare(
        `SELECT createdAt FROM claims WHERE ${column} = ? AND createdAt > ? AND status <> 'released'
         ORDER BY createdAt DESC LIMIT 1 OFFSET ?`
      )
      .pluck()
      .get(value, since, n - 1) as number | undefined;
  }

  /** False if the claim is no longer reserved. The caller must not send the payout then. */
  markSent(requestId: string, signature: string, lastValidBlockHeight: number): boolean {
    return (
      this.db
        .prepare("UPDATE claims SET status = 'sent', signature = ?, lastValidBlockHeight = ? WHERE requestId = ? AND status = 'reserved'")
        .run(signature, lastValidBlockHeight, requestId).changes === 1
    );
  }

  settle(signature: string, status: 'paid' | 'released'): void {
    this.db.prepare("UPDATE claims SET status = ? WHERE signature = ? AND status = 'sent'").run(status, signature);
  }

  releaseReserved(requestId: string): void {
    this.db.prepare("UPDATE claims SET status = 'released' WHERE requestId = ? AND status = 'reserved'").run(requestId);
  }

  /** For reservations that a crash left behind: nothing was signed, so nothing can be paid. */
  releaseReservedBefore(time: number): void {
    this.db.prepare("UPDATE claims SET status = 'released' WHERE createdAt < ? AND status = 'reserved'").run(time);
  }

  sentClaims(): { signature: string; lastValidBlockHeight: number }[] {
    return this.db.prepare("SELECT signature, lastValidBlockHeight FROM claims WHERE status = 'sent' ORDER BY createdAt").all() as {
      signature: string;
      lastValidBlockHeight: number;
    }[];
  }

  deleteBefore(time: number): void {
    this.db.prepare('DELETE FROM claims WHERE createdAt < ?').run(time);
  }

  close(): void {
    this.db.close();
  }
}

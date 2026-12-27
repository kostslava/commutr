// "Try the demo": every guest gets a private in-memory database with its own demo world, so
// guests can't reach each other or real accounts. Gone after a day idle or a server restart.
import type { Hono } from 'hono';
import { randomInt } from 'node:crypto';
import { shareLimitBucket, unshareLimitBucket } from '../chat/usage.js';
import { openDb, type DB } from '../db.js';
import { seedDemoWorld } from '../seed.js';
import { hashToken, newToken, type Account } from './accounts.js';

export const GUEST_SESSION_SEC = 24 * 3600;
const IDLE_MS = GUEST_SESSION_SEC * 1000;
/** Plan caches and rate limits are keyed by user id, so guest ids never repeat or meet real ones. */
const FIRST_GUEST_ID = 1_000_000_001;

/** Guest worlds live in the server's memory: 2 MB each at most (512 pages of 4 KB). routes/trips.ts refuses politely well before that. */
const GUEST_LIMITS = 'PRAGMA max_page_count = 512';
/** A world used this recently is never closed to make room for a new visitor. */
const KEEP_MS = 30 * 60_000;

export type GuestWorld = {
  account: Account;
  db: DB;
  api: Hono<any>;
  createdAt: number;
  lastUsed: number;
  /** Requests answered so far. 0 = opened and never used. */
  uses: number;
  /** Requests running now: the database stays open until they finish. */
  busy: number;
  gone: boolean;
};

export function guestRegistry(buildApi: (db: DB) => GuestWorld['api'], opts: { max?: number; idleMs?: number; keepMs?: number } = {}) {
  const max = opts.max ?? 200; // about 0.7 MB each; the free host has 512 MB
  const idleMs = opts.idleMs ?? IDLE_MS;
  const keepMs = opts.keepMs ?? KEEP_MS;
  const worlds = new Map<string, GuestWorld>(); // by token hash
  let nextId = FIRST_GUEST_ID;

  const closeIfDone = (w: GuestWorld) => {
    if (w.gone && w.busy === 0) w.db.close();
  };

  function drop(hash: string) {
    const w = worlds.get(hash);
    if (!w) return;
    worlds.delete(hash);
    unshareLimitBucket(w.account.id);
    w.gone = true;
    closeIfDone(w);
  }

  function sweep(now = Date.now()) {
    for (const [hash, w] of worlds) if (now - w.lastUsed > idleMs) drop(hash);
  }

  /** Room for one more: closes the longest idle worlds, or ones opened and never used. False if all are in use. */
  function makeRoom(now: number): boolean {
    if (worlds.size < max) return true;
    const idleSince = (w: GuestWorld) => (w.uses === 0 ? now - w.createdAt > 60_000 : now - w.lastUsed > keepMs);
    const idle = [...worlds].filter(([, w]) => idleSince(w)).sort(([, a], [, b]) => a.lastUsed - b.lastUsed);
    for (const [hash] of idle.slice(0, worlds.size - max + 1)) drop(hash);
    return worlds.size < max;
  }

  return {
    /** null when every place is taken by someone who is using it. */
    create(limitBucket: string): { account: Account; token: string } | null {
      const now = Date.now();
      sweep(now);
      if (!makeRoom(now)) return null;
      const id = nextId++;
      const db = openDb(':memory:');
      db.exec(GUEST_LIMITS);
      // Trip ids start somewhere different in every world, so one guest's id means nothing in another's.
      seedDemoWorld(db, { userId: id, tripIdOffset: randomInt(1_000_000, 2 ** 40) });
      const { name } = db.prepare('SELECT name FROM users WHERE id = ?').get(id) as { name: string };
      const account: Account = { kind: 'guest', id, name, email: null };
      const token = newToken('g');
      worlds.set(hashToken(token), { account, db, api: buildApi(db), createdAt: now, lastUsed: now, uses: 0, busy: 0, gone: false });
      shareLimitBucket(id, limitBucket);
      return { account, token };
    },
    find(token: string): GuestWorld | null {
      const hash = hashToken(token);
      const w = worlds.get(hash);
      if (!w) return null;
      if (Date.now() - w.lastUsed > idleMs) {
        drop(hash);
        return null;
      }
      return w;
    },
    /** Run one request against a guest's world, keeping its database open until the answer is ready. */
    async use<T>(w: GuestWorld, fn: () => T | Promise<T>): Promise<T> {
      w.lastUsed = Date.now();
      w.uses++;
      w.busy++;
      try {
        return await fn();
      } finally {
        w.busy--;
        closeIfDone(w);
      }
    },
    remove: (token: string) => drop(hashToken(token)),
    sweep,
    size: () => worlds.size,
  };
}
export type GuestRegistry = ReturnType<typeof guestRegistry>;

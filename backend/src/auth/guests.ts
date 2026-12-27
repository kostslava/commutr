// "Try the demo": every guest gets a private in-memory database with its own demo world, so
// guests can't reach each other or real accounts. Gone after a day idle or a server restart.
import type { Hono } from 'hono';
import { shareLimitBucket, unshareLimitBucket } from '../chat/usage.js';
import { openDb, type DB } from '../db.js';
import { seedDemoWorld } from '../seed.js';
import { hashToken, newToken, type Account } from './accounts.js';

export const GUEST_SESSION_SEC = 24 * 3600;
const IDLE_MS = GUEST_SESSION_SEC * 1000;
/** Plan caches and rate limits are keyed by user id, so guest ids never repeat or meet real ones. */
const FIRST_GUEST_ID = 1_000_000_001;

/**
 * Guest worlds live in the server's memory. 16 MB each at most (4096 pages of 4 KB), and demo
 * photos are dropped as soon as they arrive: only "a photo was added" is kept, nothing reads them back.
 */
const GUEST_LIMITS = `
  PRAGMA max_page_count = 4096;
  CREATE TRIGGER forget_new_photo AFTER INSERT ON trip_evidence WHEN length(NEW.photo) > 0
    BEGIN UPDATE trip_evidence SET photo = x'' WHERE trip_id = NEW.trip_id; END;
  CREATE TRIGGER forget_replaced_photo AFTER UPDATE OF photo ON trip_evidence WHEN length(NEW.photo) > 0
    BEGIN UPDATE trip_evidence SET photo = x'' WHERE trip_id = NEW.trip_id; END;
`;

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

export function guestRegistry(buildApi: (db: DB) => GuestWorld['api'], opts: { max?: number; idleMs?: number } = {}) {
  const max = opts.max ?? 200; // about 0.7 MB each; the free host has 512 MB
  const idleMs = opts.idleMs ?? IDLE_MS;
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

  /** Room for one more. Worlds nobody ever used go first (scripted sign-ups), then the longest idle. */
  function makeRoom(now: number) {
    if (worlds.size < max) return;
    const neverUsed = (w: GuestWorld) => (w.uses === 0 && now - w.createdAt > 60_000 ? 0 : 1);
    const order = [...worlds].sort(([, a], [, b]) => neverUsed(a) - neverUsed(b) || a.lastUsed - b.lastUsed);
    for (const [hash] of order.slice(0, worlds.size - max + 1)) drop(hash);
  }

  return {
    create(limitBucket: string): { account: Account; token: string } {
      const now = Date.now();
      sweep(now);
      makeRoom(now);
      const id = nextId++;
      const db = openDb(':memory:');
      db.exec(GUEST_LIMITS);
      seedDemoWorld(db, { userId: id });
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

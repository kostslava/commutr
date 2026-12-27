// Shared test harness: a throwaway seeded database, the real server on its own
// port (test-only SCORING_ALLOW_BACKDATED=1), API calls as any user, trip replay
// and a table printer. Your dev database is never touched.
//
// Signing in: the harness writes a session row straight into the test database for whichever
// user a call is made as, then sends the normal session cookie. For guests use startGuest().
// Tests that mount routes without the server use testUser() (header X-Test-User).

import Database from 'better-sqlite3';
import type { MiddlewareHandler } from 'hono';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { CurrentUserEnv } from '../../src/currentUser.js';
import { openDb } from '../../src/db.js';
import { seedDemoWorld } from '../../src/seed.js';
import { track, type Piece } from './gps.js';

export const BACKEND = fileURLToPath(new URL('../..', import.meta.url));

export type Api = (userId: number, method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>;

export type Harness = {
  base: string;
  db: Database.Database;
  api: Api;
  serverRunning: () => boolean;
  serverLog: () => string;
  stop: () => Promise<void>;
};

/** TEST_PORT_OFFSET=100 shifts every test port and database name, so suites can run side by side. */
const PORT_OFFSET = Number(process.env.TEST_PORT_OFFSET ?? 0) || 0;
export const testPort = (port: number) => port + PORT_OFFSET;

/** Fresh DB `backend/data/<dbName>`, seeded, and a server on `port`. */
export async function startHarness(opts: { dbName: string; port: number; env?: Record<string, string> }): Promise<Harness> {
  const port = testPort(opts.port);
  const dbName = PORT_OFFSET ? opts.dbName.replace(/\.db$/, `-${PORT_OFFSET}.db`) : opts.dbName;
  const dbPath = fileURLToPath(new URL(`../../data/${dbName}`, import.meta.url));
  const base = `http://localhost:${port}`;

  mkdirSync(fileURLToPath(new URL('../../data/', import.meta.url)), { recursive: true });
  for (const f of [dbPath, dbPath + '-journal']) if (existsSync(f)) rmSync(f);
  const seeded = openDb(dbPath);
  seedDemoWorld(seeded);
  seeded.close();

  const server = spawn('npx', ['tsx', 'src/index.ts'], {
    cwd: BACKEND,
    // COMMUTR_ENV_FILE=none: test servers never load the real backend/.env unless a test asks for it.
    env: { ...process.env, COMMUTR_ENV_FILE: 'none', VALHALLA_BASE_URL: 'off', DB_PATH: dbPath, PORT: String(port), SCORING_ALLOW_BACKDATED: '1', ...opts.env },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true, // own process group, so npx -> tsx -> node can all be stopped together
  });
  let log = '';
  server.stdout.on('data', (d) => (log += d));
  server.stderr.on('data', (d) => (log += d));
  let exited = false;
  server.on('exit', () => (exited = true));

  const stop = async () => {
    if (exited || !server.pid) return;
    const done = new Promise((r) => server.once('exit', r));
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
    await Promise.race([done, new Promise((r) => setTimeout(r, 5000))]);
  };

  try {
    await waitForHealth(base, 60_000);
  } catch (err) {
    await stop();
    throw new Error(`${(err as Error).message}\n--- server log ---\n${log}`);
  }

  const db = new Database(dbPath);
  db.pragma('busy_timeout = 5000');
  const api: Api = (userId, method, path, body) => call(base, authHeaders({ db }, userId), method, path, body);

  return { base, db, api, serverRunning: () => !exited, serverLog: () => log, stop };
}

/** One JSON request with the given headers. */
export async function call(base: string, headers: Record<string, string>, method: string, path: string, body?: unknown): Promise<{ status: number; json: any; headers: Headers }> {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, headers: res.headers };
}

const signedIn = new WeakMap<Database.Database, Set<number>>();

/** Headers that sign a request in as any user in the test database (cookie + X-Commutr). No Content-Type. */
export function authHeaders(h: { db: Database.Database }, userId: number): Record<string, string> {
  const token = `u_test-session-${userId}`;
  const known = signedIn.get(h.db) ?? new Set<number>();
  signedIn.set(h.db, known);
  // A user that doesn't exist gets no session row, so the server answers 401.
  if (!known.has(userId) && h.db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId)) {
    h.db
      .prepare('INSERT OR REPLACE INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(createHash('sha256').update(token).digest('hex'), userId, new Date(Date.now() + 86_400_000).toISOString());
    known.add(userId);
  }
  return { Cookie: `commutr_session=${token}`, 'X-Commutr': '1' };
}

/** The session cookie from a sign-in response, ready to send back. */
export function sessionCookie(headers: Headers): string {
  const set = headers.getSetCookie().find((c) => c.startsWith('commutr_session='));
  if (!set) throw new Error('no session cookie in the response');
  return set.split(';')[0]!;
}

/** Press "Try the demo": a new guest with its own private world. */
export async function startGuest(base: string, headers: Record<string, string> = {}) {
  const res = await call(base, { 'X-Commutr': '1', ...headers }, 'POST', '/api/auth/guest', {});
  if (res.status !== 201) throw new Error(`guest sign-in failed ${res.status} ${JSON.stringify(res.json)}`);
  const auth = { Cookie: sessionCookie(res.headers), 'X-Commutr': '1' };
  const api: Api = (_userId, method, path, body) => call(base, auth, method, path, body);
  return { id: res.json.account.id as number, headers: auth, api };
}

/** For tests that mount routes in-process: X-Test-User picks the user (default 1), X-Test-Guest: 1 makes it a guest. */
export function testUser(): MiddlewareHandler<CurrentUserEnv> {
  return async (c, next) => {
    c.set('userId', Number(c.req.header('X-Test-User') ?? 1));
    c.set('isGuest', c.req.header('X-Test-Guest') === '1');
    await next();
  };
}

async function waitForHealth(base: string, timeoutMs: number) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      if ((await fetch(base + '/health')).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('server did not start');
}

/** Insert a test user directly (tests only). */
export function addUser(db: Database.Database, id: number, name: string, fields: { points?: number; eco_score?: number; trust_multiplier?: number } = {}) {
  db.prepare('INSERT INTO users (id, name, email, points, eco_score, trust_multiplier, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    id,
    `Test: ${name}`,
    `test${id}@demo.commutr.test`,
    fields.points ?? 0,
    fields.eco_score ?? 90,
    fields.trust_multiplier ?? 1.0,
    new Date().toISOString(),
  );
}

/** Replay a synthetic trip through the real endpoints, backdated so it ended 2 minutes ago. */
export async function runTrip(api: Api, userId: number, mode: string, seed: number, pieces: Piece[]) {
  const { points, durationSec } = track(seed, pieces);
  const startMs = Date.now() - (durationSec + 120) * 1000;
  const gps = points.map(({ tSec, ...p }) => ({ ...p, timestamp: new Date(startMs + tSec * 1000).toISOString() }));

  const start = await api(userId, 'POST', '/api/trips', { mode, started_at: new Date(startMs).toISOString() });
  if (start.status !== 201) throw new Error(`start failed ${start.status} ${JSON.stringify(start.json)}`);
  const id = start.json.id as number;

  let rejected = 0;
  for (let i = 0; i < gps.length; i += 100) {
    const r = await api(userId, 'POST', `/api/trips/${id}/points`, { points: gps.slice(i, i + 100) });
    if (r.status !== 200) throw new Error(`points failed ${r.status} ${JSON.stringify(r.json)}`);
    rejected += r.json.rejected;
  }
  const fin = await api(userId, 'POST', `/api/trips/${id}/finish`, {});
  if (fin.status !== 200) throw new Error(`finish failed ${fin.status} ${JSON.stringify(fin.json)}`);
  return { tripId: id, sent: gps.length, rejected, minutes: Math.round(durationSec / 60), ...fin.json };
}

export function table(rows: Record<string, string | number>[]) {
  const cols = Object.keys(rows[0]!);
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c]).length)));
  const line = (cells: string[]) => '| ' + cells.map((x, i) => x.padEnd(w[i]!)).join(' | ') + ' |';
  console.log(line(cols));
  console.log('|' + w.map((n) => '-'.repeat(n + 2)).join('|') + '|');
  for (const r of rows) console.log(line(cols.map((c) => String(r[c]))));
}

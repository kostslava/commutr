// Checks the hosted-database mode against a real libSQL server, which the other suites
// can't cover: reads right after writes, data surviving a wiped local disk, and what
// happens while the hosted database is down or stops answering.
//
//   TURSO_TEST_URL=http://127.0.0.1:8080 npm run test:turso
//
// Use a local `sqld` or an empty scratch database, never the production one: it writes test rows.
// The outage checks need a plain http:// server. TEST_SERVER=dist tests the compiled server (npm run build first).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = process.env.TURSO_TEST_URL;
if (!url) {
  console.log('test:turso skipped: set TURSO_TEST_URL to a scratch libSQL server.');
  process.exit(0);
}
process.env.COMMUTR_ENV_FILE = 'none';
const dir = mkdtempSync(join(tmpdir(), 'commutr-turso-'));
process.env.TURSO_DATABASE_URL = url;
process.env.TURSO_AUTH_TOKEN = process.env.TURSO_TEST_TOKEN ?? '';
process.env.TURSO_REPLICA_PATH = join(dir, 'replica.db');
const { isUniqueClash, openAccountsDb } = await import('../src/db.js');
const { AccountsUnavailable } = await import('../src/hostedDb.js');
const { BACKEND, call, sessionCookie, startGuest, testPort } = await import('./lib/harness.js');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, ok: () => unknown, ms = 30_000) {
  for (const end = Date.now() + ms; !(await ok()); await sleep(100)) assert.ok(Date.now() < end, `timed out waiting for: ${what}`);
}
const connect = async () => {
  const db = openAccountsDb();
  assert.equal(db.ready(), false, 'opening does not wait');
  assert.throws(() => db.prepare('SELECT 1').get(), AccountsUnavailable);
  await until('connected', () => db.ready());
  return db;
};
let server: { stop: () => void } | undefined;
const tag = `turso-test-${Date.now()}`;

try {
  let db = await connect();
  const user = Number(db.prepare('INSERT INTO users (name, email) VALUES (?, ?)').run(tag, tag).lastInsertRowid);
  // libsql's own get() left statements open and froze the replica: 599 of 600 of these missed.
  const write = () => Number(db.prepare("INSERT INTO trips (user_id, mode) VALUES (?, 'walk')").run(user).lastInsertRowid);
  for (let i = 0; i < 60; i++) {
    const id = i % 2 ? write() : db.transaction(write)();
    assert.ok(db.prepare('SELECT id FROM trips WHERE id = ?').get(id), `trip ${id} readable right after it was written`);
  }
  const points = () => (db.prepare('SELECT points FROM users WHERE id = ?').get(user) as { points: number }).points;
  assert.throws(() => db.transaction(() => { db.prepare('UPDATE users SET points = 9 WHERE id = ?').run(user); throw new Error('undo'); })(), /undo/);
  assert.equal(points(), 0, 'failed transaction rolls back');
  assert.throws(() => db.transaction(() => { db.prepare('UPDATE users SET points = 9 WHERE id = ?').run(user); db.prepare('INSERT INTO users (name, email) VALUES (?, ?)').run(tag, tag); })(), (err) => isUniqueClash(err, 'users.email'));
  assert.equal(points(), 0, 'a refused statement rolls back too');
  assert.throws(() => db.prepare('SELECT nope').get(), /nope/);
  assert.ok(db.ready(), 'SQL mistakes do not count as an outage');
  const named = db.transaction(() => db.prepare("SELECT @b || 'x@a' || @a || @b AS v").get({ a: '1', b: '2' }))() as { v: string };
  assert.equal(named.v, '2x@a12', 'named parameters work in a transaction (libsql itself crashes the process)');
  db.close();
  rmSync(dir, { recursive: true, force: true }); // what a Render restart does
  db = await connect();
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM trips WHERE user_id = ?').get(user) as { n: number }).n, 60, 'trips survive a wiped disk');
  db.prepare('DELETE FROM users WHERE id = ?').run(user);
  console.log('ok   60 reads after writes, rollback, unique clashes and a wiped disk');

  if (!url.startsWith('http://')) {
    db.close();
    console.log('Turso: passed. Outage checks skipped (they need a plain http:// server).');
  } else {
    await outages(db);
    db.close();
    console.log('Turso: passed.');
  }
} finally {
  server?.stop();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(0);

/** The real server, reaching the database through a proxy we can break. `direct` is a second connection that skips it. */
async function outages(direct: ReturnType<typeof openAccountsDb>) {
  const target = new URL(url!);
  // down: refuses connections. hang: accepts and never answers. pass: normal.
  // A trap forwards everything until it sees `text`; then it hangs, having sent that message on or not.
  let mode: 'pass' | 'down' | 'hang' = 'down';
  let trap: { text: string; deliver: boolean } | null = null;
  const conns = new Set<net.Socket>();
  const proxy = net.createServer((c) => {
    if (mode === 'down') return void c.destroy();
    const up = net.connect(Number(target.port), target.hostname);
    conns.add(c);
    c.on('data', (d) => {
      if (trap && d.includes(trap.text)) {
        if (trap.deliver) up.write(d);
        trap = null;
        mode = 'hang';
      } else if (mode !== 'hang') up.write(d);
    });
    up.on('data', (d) => void (mode !== 'hang' && c.write(d)));
    const end = () => (c.destroy(), up.destroy(), conns.delete(c));
    for (const s of [c, up]) s.on('close', end).on('error', end);
  });
  const proxyPort = testPort(8792);
  await new Promise<void>((r) => proxy.listen(proxyPort, '127.0.0.1', r));
  // Connections that hung stay dead, like after a real network cut.
  const recover = () => {
    for (const c of conns) c.destroy();
    mode = 'pass';
  };

  const port = testPort(8793);
  const base = `http://localhost:${port}`;
  const entry = process.env.TEST_SERVER === 'dist' ? ['dist/index.js'] : ['--import', 'tsx', 'src/index.ts'];
  const child = spawn('node', entry, {
    cwd: BACKEND,
    env: {
      ...process.env, NODE_ENV: 'test', PORT: String(port), AUTH_FAKE_GOOGLE: '1', SCORING_ALLOW_BACKDATED: '1', PLACE_WARM_ON_BOOT: '0',
      TURSO_DATABASE_URL: `http://127.0.0.1:${proxyPort}`, TURSO_REPLICA_PATH: join(dir, 'server.db'), CHAT_USAGE_FILE: join(dir, 'usage.json'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  server = { stop: () => (child.kill('SIGTERM'), proxy.close()) };

  const get = (headers: Record<string, string>, path: string) => call(base, headers, 'GET', path);
  const post = (headers: Record<string, string>, path: string, body: unknown = {}) => call(base, headers, 'POST', path, body);
  const accountsReady = async () => (await get({}, '/api/auth/config')).json.accounts_ready as boolean;
  const signIn = async () => {
    const r = await post({ 'X-Commutr': '1' }, '/api/auth/google', { credential: `fake:${tag}:Tess Turso` });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return { Cookie: sessionCookie(r.headers), 'X-Commutr': '1' };
  };
  const timed = async <T>(p: Promise<T>) => {
    const t0 = performance.now();
    return { value: await p, ms: performance.now() - t0 };
  };
  const demoWorks = async () => {
    const g = await startGuest(base);
    assert.equal((await g.api(0, 'GET', '/api/me')).json.points, 3200);
    assert.equal((await g.api(0, 'POST', '/api/rewards/1/redeem', {})).status, 201);
  };
  /** Nothing on the server may wait longer than the one call that found the problem. */
  const DEADLINE = 4500;

  try {
    await until('health while Turso is down', () => fetch(base + '/health').then((r) => r.ok, () => false));
    await demoWorks();
    assert.equal(await accountsReady(), false);
    const stranger = await get({ Cookie: 'commutr_session=u_someone' }, '/api/auth/session');
    assert.deepEqual([stranger.status, stranger.json.error.code, stranger.headers.getSetCookie().length], [503, 'accounts_unavailable', 0]);
    assert.equal((await post({ 'X-Commutr': '1' }, '/api/auth/google', { credential: 'fake:a:A' })).status, 503);
    recover();
    await until('accounts after Turso came up', accountsReady);
    const me = await signIn();
    assert.equal((await get(me, '/api/me')).json.points, 0);
    console.log('ok   started with Turso down: health and demo at once, accounts once it was up');

    mode = 'hang';
    const [writing, health, demo] = await Promise.all([
      timed(post(me, '/api/locations', { kind: 'favourite', label: 'Hang', lat: 43.46, lng: -80.52 })),
      sleep(200).then(() => timed(get({}, '/health'))),
      sleep(300).then(() => timed(demoWorks())),
    ]);
    assert.deepEqual([writing.value.status, writing.value.json.error.code], [503, 'accounts_unavailable']);
    for (const [what, r] of Object.entries({ writing, health, demo })) assert.ok(r.ms < DEADLINE, `${what} took ${Math.round(r.ms)} ms`);
    const later = await timed(get(me, '/api/me'));
    assert.equal(later.value.status, 503);
    assert.ok(later.ms < 200, `later calls fail at once (${Math.round(later.ms)} ms)`);
    const slowest = { ms: 0 };
    for (const end = Date.now() + 5000; Date.now() < end; await sleep(50)) slowest.ms = Math.max(slowest.ms, (await timed(get({}, '/health'))).ms);
    assert.ok(slowest.ms < 500, `health during the outage: ${Math.round(slowest.ms)} ms`);
    const second = { ...me };
    assert.equal((await get(second, '/api/auth/session')).headers.getSetCookie().length, 0, 'the cookie is kept');
    recover();
    await until('accounts after the hang', accountsReady);
    assert.equal((await get(me, '/api/me')).status, 200, 'still signed in');
    assert.equal((await post(me, '/api/locations', { kind: 'home', label: 'Back', lat: 43.46, lng: -80.52 })).status, 201);
    console.log(`ok   Turso hung: one request waited ${Math.round(writing.ms)} ms, health at most ${Math.round(Math.max(health.ms, slowest.ms))} ms, then recovered`);

    // Turso disappears in the middle of paying for a trip. The app retries, as it does after any 503.
    for (const [name, text, deliver] of [['before the points were written', 'UPDATE users SET points', false], ['with the commit sent but not confirmed', 'COMMIT', true]] as const) {
      const rider = await (async () => {
        const r = await post({ 'X-Commutr': '1' }, '/api/auth/google', { credential: `fake:${tag}-${deliver}:Rider` });
        return { id: r.json.account.id as number, headers: { Cookie: sessionCookie(r.headers), 'X-Commutr': '1' } };
      })();
      const startMs = Date.now() - 22 * 60_000;
      const trip = (await post(rider.headers, '/api/trips', { mode: 'walk', started_at: new Date(startMs).toISOString() })).json;
      const track = Array.from({ length: 120 }, (_, i) => ({ lat: 43.45 + i * 0.000118 + (i % 3) * 0.000004, lng: -80.49 + (i % 5) * 0.00001, accuracy: 6 + (i % 4), timestamp: new Date(startMs + i * 10_000 + (i % 3) * 700).toISOString() }));
      assert.equal((await post(rider.headers, `/api/trips/${trip.id}/points`, { points: track })).status, 200);

      trap = { text, deliver };
      const cut = await timed(post(rider.headers, `/api/trips/${trip.id}/finish`));
      assert.equal(trap, null, 'the trap was reached');
      assert.equal(cut.value.status, 503, JSON.stringify(cut.value.json));
      assert.ok(cut.ms < 6500, `transaction gave up after ${Math.round(cut.ms)} ms`);
      recover();
      await until('accounts after the cut', accountsReady);
      let retry = await post(rider.headers, `/api/trips/${trip.id}/finish`);
      // Turso may hold the abandoned transaction's lock for a few seconds: the app keeps retrying.
      await until('finish went through', async () => retry.status !== 503 || ((retry = await post(rider.headers, `/api/trips/${trip.id}/finish`)), false));
      assert.equal(retry.status, deliver ? 409 : 200, JSON.stringify(retry.json));
      const result = deliver ? retry.json.result : retry.json;
      const balance = (await get(rider.headers, '/api/me')).json.points;
      assert.ok(result.trip.points_awarded > 0, JSON.stringify(result));
      assert.equal(balance, result.trip.points_awarded, 'paid exactly once');
      assert.equal((await post(rider.headers, `/api/trips/${trip.id}/finish`)).status, 409);
      console.log(`ok   Turso cut off mid-transaction ${name}: ${balance} points, once`);
    }
    assert.equal(child.exitCode, null);
  } catch (err) {
    console.log('--- server log ---\n' + log.slice(-3000));
    throw err;
  } finally {
    for (const { id } of direct.prepare("SELECT id FROM users WHERE google_sub LIKE ?").all(`fake:${tag}%`) as { id: number }[]) direct.prepare('DELETE FROM users WHERE id = ?').run(id);
  }
}

// Accounts, guests and isolation, over HTTP against the real server (npm run test:accounts).
// Google is faked (AUTH_FAKE_GOOGLE=1) except in the token checks, which use real signed
// tokens and a key made here. No network calls, and backend/.env is never read.

process.env.COMMUTR_ENV_FILE = 'none';
for (const k of ['TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN', 'GOOGLE_CLIENT_ID', 'AUTH_FAKE_GOOGLE', 'NODE_ENV']) delete process.env[k];

import { exportJWK, createLocalJWKSet, generateKeyPair, SignJWT, UnsecuredJWT, type JWTPayload } from 'jose';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BACKEND, call, sessionCookie, startGuest, startHarness, testPort, type Harness } from './lib/harness.js';

const { buildApp } = await import('../src/api.js');
const { openDb } = await import('../src/db.js');
const { seedCatalogue, seedDemoWorld } = await import('../src/seed.js');
const { clientIp } = await import('../src/auth/limits.js');
const { shareLimitBucket, takeUserRequest, unshareLimitBucket } = await import('../src/chat/usage.js');

let passed = 0;
const failures: string[] = [];
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`FAIL ${name}\n     ${(err as Error).message.split('\n').slice(0, 12).join('\n     ')}`);
  }
}

type Client = { id: number; headers: Record<string, string>; get: (p: string) => ReturnType<typeof call>; post: (p: string, b?: unknown) => ReturnType<typeof call>; del: (p: string) => ReturnType<typeof call> };
const client = (base: string, id: number, headers: Record<string, string>): Client => ({
  id,
  headers,
  get: (p) => call(base, headers, 'GET', p),
  post: (p, b = {}) => call(base, headers, 'POST', p, b),
  del: (p) => call(base, headers, 'DELETE', p),
});
async function google(base: string, sub: string, name: string, headers: Record<string, string> = {}) {
  const res = await call(base, { 'X-Commutr': '1', ...headers }, 'POST', '/api/auth/google', { credential: `fake:${sub}:${name}` });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return { account: res.json.account, client: client(base, res.json.account.id, { Cookie: sessionCookie(res.headers), 'X-Commutr': '1' }) };
}
const guest = async (base: string) => {
  const g = await startGuest(base);
  return client(base, g.id, g.headers);
};
const KW = { lat: 43.4643, lng: -80.5204 };
const gps = (lat = KW.lat, lng = KW.lng) => ({ points: [{ lat, lng, accuracy: 5, timestamp: new Date().toISOString() }] });
const photo = () => {
  const form = new FormData();
  form.append('photo', new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])], { type: 'image/png' }), 'a.png');
  return form;
};

/** Every id-based way one person could reach another's trip or saved place. */
async function cannotTouch(who: Client, tripId: number, placeId: number) {
  assert.equal((await who.get(`/api/trips/${tripId}`)).status, 404, 'read trip');
  assert.equal((await who.post(`/api/trips/${tripId}/points`, gps())).status, 404, 'add points');
  const up = await fetch(`${h.base}/api/trips/${tripId}/evidence`, { method: 'POST', headers: who.headers, body: photo() });
  assert.ok([403, 404].includes(up.status), `upload evidence: ${up.status}`);
  assert.equal((await who.post(`/api/trips/${tripId}/finish`)).status, 404, 'finish trip');
  assert.equal((await who.del(`/api/locations/${placeId}`)).status, 404, 'delete place');
}

const PORT = 8790;
const h: Harness = await startHarness({ dbName: 'test-accounts.db', port: PORT, env: { AUTH_FAKE_GOOGLE: '1', CHAT_USAGE_FILE: fileURLToPath(new URL('../data/test-accounts-usage.json', import.meta.url)) } });
const servers: { stop: () => Promise<void> }[] = [h];
const count = (sql: string, ...args: unknown[]) => (h.db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...args) as { n: number }).n;

try {
  // --- Real accounts ------------------------------------------------------------------
  const a = await google(h.base, 'ana', 'Ana Alvarez');
  const b = await google(h.base, 'ben', 'Ben Brooks');
  const [A, B] = [a.client, b.client];

  await test('a new Google account starts empty', async () => {
    assert.deepEqual(a.account, { kind: 'user', id: A.id, name: 'Ana Alvarez', email: 'ana@fake.commutr.test' });
    assert.notEqual(A.id, B.id);
    const me = (await A.get('/api/me')).json;
    assert.equal(me.account_kind, 'user');
    assert.equal(me.points, 0);
    assert.equal(me.eco_score, 100);
    assert.deepEqual([me.saved_locations, me.clubs], [[], []]);
    assert.deepEqual((await A.get('/api/trips')).json.trips, []);
    assert.deepEqual((await A.get('/api/redemptions')).json.redemptions, []);
  });

  const place = async (who: Client, label: string) => {
    const r = await who.post('/api/locations', { label, ...KW, kind: 'home' });
    assert.ok([200, 201].includes(r.status), JSON.stringify(r.json));
    return (await who.get('/api/locations')).json.locations.find((l: any) => l.label === label).id as number;
  };
  const start = async (who: Client) => {
    const r = await who.post('/api/trips', { mode: 'walk' });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json.id as number;
  };
  let [tripA, placeA, tripB, placeB] = [0, 0, 0, 0];

  await test('two accounts cannot read, change, finish or delete each other\'s data', async () => {
    [placeA, placeB] = [await place(A, 'Ana home'), await place(B, 'Ben home')];
    [tripA, tripB] = [await start(A), await start(B)];
    assert.equal((await A.post(`/api/trips/${tripA}/points`, gps())).status, 200);
    await cannotTouch(B, tripA, placeA);
    await cannotTouch(A, tripB, placeB);
    assert.equal(count('trips WHERE id = ? AND user_id = ? AND status = ?', tripA, A.id, 'active'), 1);
    assert.equal(count('trip_points WHERE trip_id = ?', tripA), 1);
    assert.equal(count('trip_evidence WHERE trip_id IN (?, ?)', tripA, tripB), 0);
    assert.deepEqual((await A.get('/api/trips')).json.trips.map((t: any) => t.id), [tripA]);
    assert.deepEqual((await B.get('/api/me')).json.saved_locations.map((l: any) => l.label), ['Ben home']);
  });

  await test('ids sent by the client are ignored', async () => {
    for (const headers of [{ 'X-Demo-User': String(B.id) }, { 'X-Test-User': String(B.id) }, { 'X-User-Id': String(B.id) }]) {
      assert.equal((await call(h.base, { ...A.headers, ...headers }, 'GET', `/api/me?user_id=${B.id}&userId=${B.id}`)).json.id, A.id);
    }
    assert.equal((await call(h.base, { 'X-Demo-User': '1' }, 'GET', '/api/me')).status, 401);
    await A.post('/api/locations', { label: 'Sneaky', ...KW, user_id: B.id });
    assert.equal(count("saved_locations WHERE label = 'Sneaky' AND user_id = ?", B.id), 0);
  });

  await test('real accounts cannot be reset', async () => {
    const r = await A.post('/api/me/reset');
    assert.deepEqual([r.status, r.json.error.code], [403, 'demo_only']);
    assert.equal(count('trips WHERE user_id = ?', A.id), 1);
  });

  await test('club lists show other people by first name only', async () => {
    await A.post('/api/clubs/1/join');
    await B.post('/api/clubs/1/join');
    const res = await A.get('/api/clubs/1');
    const text = JSON.stringify(res.json);
    assert.equal(res.json.members.find((m: any) => m.user_id === B.id).name, 'Ben');
    assert.equal(res.json.members.find((m: any) => m.user_id === A.id).name, 'Ana Alvarez');
    assert.ok(!text.includes('Brooks') && !text.includes('@') && !text.includes('google_sub'), text);
  });

  // --- No session -----------------------------------------------------------------------
  const ENDPOINTS: [string, string][] = [
    ['GET', '/api/me'], ['POST', '/api/me/reset'], ['GET', '/api/trips'], ['POST', '/api/trips'], ['GET', '/api/trips/1'],
    ['POST', '/api/trips/1/points'], ['POST', '/api/trips/1/finish'], ['POST', '/api/trips/1/evidence'], ['GET', '/api/locations'],
    ['POST', '/api/locations'], ['DELETE', '/api/locations/1'], ['GET', '/api/rewards'], ['POST', '/api/rewards/1/redeem'],
    ['GET', '/api/redemptions'], ['GET', '/api/clubs'], ['GET', '/api/clubs/1'], ['POST', '/api/clubs/1/join'], ['POST', '/api/clubs/1/leave'],
    ['POST', '/api/chat'], ['POST', '/api/chat/voice'], ['GET', '/api/companion/account'], ['POST', '/api/companion/discover'],
    ['POST', '/api/companion/chat'], ['POST', '/api/companion/plan'], ['POST', '/api/companion/session'],
    ['POST', '/api/companion/route-safety'], ['POST', '/api/plan'], ['POST', '/api/route'], ['GET', '/api/anything'],
  ];
  const all401 = async (headers: Record<string, string>) => {
    for (const [method, path] of ENDPOINTS) {
      const r = await call(h.base, { 'X-Commutr': '1', ...headers }, method, path, method === 'POST' ? {} : undefined);
      assert.deepEqual([method, path, r.status, r.json?.error?.code], [method, path, 401, 'not_signed_in']);
    }
  };
  await test('no session: 401 on every user endpoint', () => all401({}));
  await test('garbage session: 401 and the cookie is cleared', async () => {
    await all401({ Cookie: 'commutr_session=u_nope' });
    for (const token of ['u_nope', 'g_nope', 'x', "u_' OR 1=1 --", 'u_'.padEnd(5000, 'a')]) {
      const r = await call(h.base, { Cookie: `commutr_session=${token}` }, 'GET', '/api/me');
      assert.equal(r.status, 401);
      assert.match(r.headers.getSetCookie().join(), /commutr_session=;.*Max-Age=0/);
      assert.equal((await call(h.base, { Cookie: `commutr_session=${token}` }, 'GET', '/api/auth/session')).json.account, null);
    }
    const stored = (h.db.prepare('SELECT token_hash FROM sessions LIMIT 1').get() as { token_hash: string }).token_hash;
    for (const t of [stored, `u_${stored}`]) assert.equal((await call(h.base, { Cookie: `commutr_session=${t}` }, 'GET', '/api/me')).status, 401, 'a stored hash is not a token');
  });
  await test('public endpoints and the sign-in check answer without a session', async () => {
    assert.equal((await call(h.base, {}, 'GET', '/health')).status, 200);
    assert.equal((await call(h.base, {}, 'GET', '/api/stops?bbox=43.46,-80.53,43.47,-80.51')).status, 200);
    assert.deepEqual((await call(h.base, {}, 'GET', '/api/auth/session')).json, { account: null });
  });

  await test('changes without the X-Commutr header are refused', async () => {
    const { 'X-Commutr': _, ...cookieOnly } = A.headers;
    for (const [method, path] of [...ENDPOINTS.filter(([m]) => m !== 'GET'), ['POST', '/api/auth/google'], ['POST', '/api/auth/guest'], ['POST', '/api/auth/logout']] as [string, string][]) {
      const r = await call(h.base, cookieOnly, method, path, {});
      assert.deepEqual([path, r.status, r.json.error.code], [path, 403, 'bad_request_origin']);
    }
    assert.equal((await call(h.base, cookieOnly, 'GET', '/api/me')).status, 200);
  });

  // --- Sessions -------------------------------------------------------------------------
  await test('cookies are HttpOnly and SameSite=Lax, and only a hash is stored', async () => {
    const r = await call(h.base, { 'X-Commutr': '1' }, 'POST', '/api/auth/google', { credential: 'fake:cookie:Cookie Test' });
    const cookie = r.headers.getSetCookie().find((c) => c.startsWith('commutr_session='))!;
    assert.match(cookie, /Max-Age=2592000/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    assert.match(cookie, /Path=\//);
    const token = cookie.split(';')[0]!.split('=')[1]!;
    assert.ok(Buffer.from(token.slice(2), 'base64url').length === 32);
    assert.equal(count('sessions WHERE token_hash = ?', createHash('sha256').update(token).digest('hex')), 1);
    assert.equal(count('sessions WHERE token_hash = ?', token), 0);
  });
  await test('expired and signed-out sessions stop working', async () => {
    const one = (await google(h.base, 'ana', 'Ana Alvarez')).client;
    const hash = createHash('sha256').update(one.headers.Cookie!.split('=')[1]!).digest('hex');
    h.db.prepare("UPDATE sessions SET expires_at = '2020-01-01T00:00:00.000Z' WHERE token_hash = ?").run(hash);
    assert.equal((await one.get('/api/me')).status, 401);
    const two = (await google(h.base, 'ana', 'Ana Alvarez')).client;
    assert.equal(count('sessions WHERE token_hash = ?', hash), 0, 'expired rows are cleaned up at the next sign-in');
    assert.equal((await two.get('/api/me')).json.id, A.id, 'same Google id, same account');
    assert.deepEqual((await two.post('/api/auth/logout')).json, { ok: true });
    assert.equal((await two.get('/api/me')).status, 401);
    assert.equal((await A.get('/api/me')).status, 200, 'other devices stay signed in');
  });
  await test('signing in again replaces the old session', async () => {
    const one = (await google(h.base, 'rot', 'Rot One')).client;
    const two = (await google(h.base, 'rot', 'Rot One', { Cookie: one.headers.Cookie! })).client;
    assert.equal((await one.get('/api/me')).status, 401);
    assert.equal((await two.get('/api/me')).status, 200);
    const g = await guest(h.base);
    const three = (await google(h.base, 'rot', 'Rot One', { Cookie: g.headers.Cookie! })).client;
    assert.equal((await g.get('/api/me')).status, 401, 'the guest it replaced is gone');
    assert.equal((await three.get('/api/me')).json.points, 0, 'demo points never reach a real account');
  });
  await test('simultaneous first sign-ins make one account', async () => {
    const all = await Promise.all(Array.from({ length: 12 }, () => google(h.base, 'race', 'Race Case')));
    assert.equal(new Set(all.map((x) => x.account.id)).size, 1);
    assert.equal(count("users WHERE google_sub = 'fake:race'"), 1);
  });
  await test('bad fake credentials are refused', async () => {
    for (const credential of ['', 'fake:', 'fake::X', 'fake:a', 'nonsense', 5, null]) {
      const r = await call(h.base, { 'X-Commutr': '1' }, 'POST', '/api/auth/google', { credential });
      assert.ok([400, 401].includes(r.status), `${credential}: ${r.status}`);
    }
  });

  // --- Guests ---------------------------------------------------------------------------
  await test('two guests are isolated from each other and from real accounts', async () => {
    const before = { users: count('users'), trips: count('trips'), places: count('saved_locations'), redemptions: count('redemptions'), clubs: count('club_members') };
    const [g1, g2] = [await guest(h.base), await guest(h.base)];
    assert.ok(g1.id > 1_000_000_000 && g2.id !== g1.id);
    const me = (await g1.get('/api/me')).json;
    assert.deepEqual([me.account_kind, me.name, me.email, me.points, me.eco_score], ['guest', 'Alex Demo', null, 3200, 98]);
    assert.equal(me.saved_locations.find((l: any) => l.kind === 'home').label, 'Builders Club');
    const untouched = JSON.stringify((await g2.get('/api/me')).json);
    const g2Trips = JSON.stringify((await g2.get('/api/trips')).json);
    const g2Club = JSON.stringify((await g2.get('/api/clubs/2')).json);

    // The same ids exist in both worlds, but they are different trips and places.
    const [t1, t2] = [await start(g1), await start(g2)];
    assert.equal(t1, t2);
    assert.equal((await g1.post(`/api/trips/${t1}/points`, gps(43.4501))).json.total_points, 1);
    assert.equal((await g2.get(`/api/trips/${t2}`)).json.points.length, 0);
    assert.equal((await g1.post('/api/rewards/1/redeem')).status, 201);
    assert.equal((await g1.post('/api/clubs/2/join')).status, 200);
    const extra = await place(g1, 'Guest one place'); // a new home replaces the old one
    assert.equal((await g2.del(`/api/locations/${extra}`)).status, 404);
    assert.equal((await g1.del(`/api/locations/${me.saved_locations.find((l: any) => l.kind === 'favourite').id}`)).status < 300, true);
    assert.equal((await g1.post(`/api/trips/${t1}/finish`)).status, 200);
    assert.equal((await g2.get(`/api/trips/${t2}`)).json.status, 'active');

    assert.equal(JSON.stringify((await g2.get('/api/me')).json), untouched);
    assert.equal(JSON.stringify((await g2.get('/api/clubs/2')).json), g2Club);
    assert.equal((await g2.get('/api/redemptions')).json.redemptions.length, 1);

    // Reset is this guest's only.
    const reset = await g1.post('/api/me/reset');
    assert.equal(reset.status, 200);
    assert.deepEqual([reset.json.me.id, reset.json.me.points, reset.json.trips.length], [g1.id, 3200, 3]);
    assert.equal((await g2.get(`/api/trips/${t2}`)).json.status, 'active', "the other guest's trip is still running");
    assert.equal(JSON.parse(g2Trips).trips.length, 3);

    // Nothing reached the accounts database, and no real id opens anything in a guest world.
    assert.deepEqual({ users: count('users'), trips: count('trips'), places: count('saved_locations'), redemptions: count('redemptions'), clubs: count('club_members') }, before);
    await cannotTouch(g1, 5000, 5000);
    await cannotTouch(A, 5000, 5000);
    assert.ok(!JSON.stringify((await g1.get('/api/clubs/1')).json).includes('Ana'));
    assert.ok(!(await A.get('/api/clubs/1')).json.members.some((m: any) => m.user_id > 1_000_000_000));
  });
  await test('guest sign-out ends the demo; a new one starts fresh', async () => {
    const g = await guest(h.base);
    await g.post('/api/rewards/1/redeem');
    assert.equal((await g.post('/api/auth/logout')).status, 200);
    assert.equal((await g.get('/api/me')).status, 401);
    const next = await guest(h.base);
    assert.equal((await next.get('/api/me')).json.points, 3200);
  });

  // --- Restart --------------------------------------------------------------------------
  await test('a restart and a re-run of the seed keep real accounts, trips and sessions', async () => {
    const dbPath = h.db.name;
    const dump = () => JSON.stringify(['users', 'trips', 'trip_points', 'saved_locations', 'club_members', 'redemptions', 'streaks', 'sessions'].map((t) => h.db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()));
    const before = dump();
    const g = await guest(h.base);
    await h.stop();
    const seed = spawnSync('npx', ['tsx', 'src/seed.ts'], { cwd: BACKEND, env: { ...process.env, DB_PATH: dbPath }, encoding: 'utf8' });
    assert.equal(seed.status, 0, seed.stderr);
    assert.match(seed.stdout, /already up to date/);
    assert.equal(dump(), before);

    const server = spawn('npx', ['tsx', 'src/index.ts'], {
      cwd: BACKEND,
      env: { ...process.env, DB_PATH: dbPath, PORT: String(testPort(PORT)), AUTH_FAKE_GOOGLE: '1' },
      stdio: 'ignore',
      detached: true,
    });
    servers.push({ stop: async () => void (server.exitCode === null && process.kill(-server.pid!, 'SIGTERM')) });
    for (let i = 0; ; i++) {
      if (await fetch(h.base + '/health').then((r) => r.ok, () => false)) break;
      assert.ok(i < 200, 'server did not come back');
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(dump(), before);
    assert.equal((await A.get('/api/me')).json.id, A.id, 'still signed in');
    assert.equal((await A.get(`/api/trips/${tripA}`)).json.points.length, 1);
    const lost = await g.get('/api/me');
    assert.equal(lost.status, 401, 'guests end with the server');
    assert.match(lost.headers.getSetCookie().join(), /commutr_session=;/);
  });
} finally {
  h.db.close();
  for (const s of servers) await s.stop();
  rmSync(h.db.name, { force: true });
}

// --- In-process: token checks, limits, guest lifetime ------------------------------------
const CLIENT_ID = 'test-client.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
const keys = await generateKeyPair('RS256');
const otherKeys = await generateKeyPair('RS256');
const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
const post = (app: ReturnType<typeof buildApp>['app'], path: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Commutr': '1', ...headers }, body: JSON.stringify(body) });

const accounts = openDb(':memory:');
const { app } = buildApp({ accountsDb: accounts, googleKeys: jwks });
const now = () => Math.floor(Date.now() / 1000);

/** Fetch a nonce like the page does, then post a token built from `claims`. */
async function tokenSignIn(claims: JWTPayload = {}, opts: { key?: typeof keys.privateKey; sendNonce?: boolean; raw?: (payload: JWTPayload) => string | Promise<string> } = {}) {
  const config = await app.request('/api/auth/config');
  const { nonce } = (await config.json()) as { nonce: string };
  const cookie = config.headers.getSetCookie()[0]!.split(';')[0]!;
  const payload: JWTPayload = { iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: '1001', email: 'pat@example.test', email_verified: true, name: 'Pat Doe', nonce, iat: now(), exp: now() + 600, ...claims };
  for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k];
  const credential = opts.raw ? await opts.raw(payload) : await new SignJWT(payload).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).sign(opts.key ?? keys.privateKey);
  const res = await post(app, '/api/auth/google', { credential }, opts.sendNonce === false ? {} : { Cookie: cookie });
  return { status: res.status, json: (await res.json()) as any, credential, res };
}

await test('Google config: client id, no fake mode, HttpOnly nonce that tabs share', async () => {
  const one = await app.request('/api/auth/config');
  const body = (await one.json()) as any;
  assert.deepEqual([body.google_client_id, body.fake_google], [CLIENT_ID, false]);
  const cookie = one.headers.getSetCookie()[0]!;
  assert.match(cookie, /HttpOnly/);
  const two = await app.request('/api/auth/config', { headers: { Cookie: cookie.split(';')[0]! } });
  assert.equal(((await two.json()) as any).nonce, body.nonce);
});
await test('valid Google tokens sign in (both issuer spellings)', async () => {
  const first = await tokenSignIn();
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.deepEqual({ ...first.json.account, id: 0 }, { kind: 'user', id: 0, name: 'Pat Doe', email: 'pat@example.test' });
  assert.equal((await tokenSignIn({ iss: 'accounts.google.com' })).json.account.id, first.json.account.id);
});
await test('bad Google tokens are refused', async () => {
  const users = () => (accounts.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  const before = users();
  const cases: Record<string, Parameters<typeof tokenSignIn>> = {
    'wrong signature': [{ sub: 'evil' }, { key: otherKeys.privateKey }],
    'wrong audience': [{ sub: 'evil', aud: 'someone-else' }],
    expired: [{ sub: 'evil', iat: now() - 7200, exp: now() - 3600 }],
    'no expiry': [{ sub: 'evil', exp: undefined }],
    'wrong nonce': [{ sub: 'evil', nonce: 'x'.repeat(32) }],
    'no nonce': [{ sub: 'evil', nonce: undefined }],
    'no nonce cookie': [{ sub: 'evil' }, { sendNonce: false }],
    'wrong issuer': [{ sub: 'evil', iss: 'https://accounts.google.com.evil.test' }],
    'no sub': [{ sub: undefined }],
    'empty sub': [{ sub: '' }],
    unsigned: [{ sub: 'evil' }, { raw: (p) => new UnsecuredJWT(p).encode() }],
    'HMAC with the public key': [{ sub: 'evil' }, { raw: async (p) => new SignJWT(p).setProtectedHeader({ alg: 'HS256', kid: 'k1' }).sign(new TextEncoder().encode(JSON.stringify(await exportJWK(keys.publicKey)))) }],
    'fake credential outside fake mode': [{}, { raw: () => 'fake:ana:Ana' }],
  };
  for (const [name, args] of Object.entries(cases)) {
    const r = await tokenSignIn(...args);
    assert.deepEqual([name, r.status, r.json.error?.code], [name, 401, 'google_sign_in_failed']);
    assert.equal(r.res.headers.getSetCookie().filter((c) => c.startsWith('commutr_session')).length, 0, name);
  }
  const good = await tokenSignIn();
  assert.equal((await post(app, '/api/auth/google', { credential: good.credential })).status, 401, 'a token cannot be replayed without its nonce cookie');
  assert.equal(users(), before);
});
await test("Google's keys unreachable: 503, not a refusal", async () => {
  const down = buildApp({ accountsDb: accounts, googleKeys: () => Promise.reject(new TypeError('fetch failed')) }).app;
  const config = await down.request('/api/auth/config');
  const good = await new SignJWT({ nonce: 'n' }).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).sign(keys.privateKey);
  const r = await post(down, '/api/auth/google', { credential: good }, { Cookie: config.headers.getSetCookie()[0]!.split(';')[0]! });
  assert.deepEqual([r.status, ((await r.json()) as any).error.code], [503, 'google_unavailable']);
});
await test('accounts follow the Google id, never the email', async () => {
  const one = (await tokenSignIn({ sub: 's1', email: 'shared@example.test' })).json.account;
  const two = (await tokenSignIn({ sub: 's2', email: 'shared@example.test' })).json.account;
  assert.notEqual(one.id, two.id);
  assert.deepEqual([one.email, two.email], ['shared@example.test', null], 'no placeholder is shown');
  const moved = (await tokenSignIn({ sub: 's1', email: 'new@example.test', name: 'New Name' })).json.account;
  assert.deepEqual([moved.id, moved.email, moved.name], [one.id, 'new@example.test', 'New Name']);
  assert.equal((await tokenSignIn({ sub: 's2', email: 'shared@example.test' })).json.account.email, 'shared@example.test', 'free again, so it can be used');
  assert.equal((await tokenSignIn({ sub: 's1', email: 'shared@example.test' })).json.account.id, one.id, 'a clash on change does not fail');
  const none = (await tokenSignIn({ sub: 's3', email: undefined })).json.account;
  assert.equal(none.email, null);
  assert.equal((await tokenSignIn({ sub: 's4', email: 'unverified@example.test', email_verified: false })).json.account.email, null);
});

const quietly = async <T>(env: Record<string, string>, fn: () => T | Promise<T>) => {
  const old = { ...process.env };
  Object.assign(process.env, env);
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(env)) old[k] === undefined ? delete process.env[k] : (process.env[k] = old[k]);
  }
};
await test('production without Turso: Google is off, guests work, cookies are Secure', () =>
  quietly({ NODE_ENV: 'production' }, async () => {
    const prod = buildApp({ accountsDb: accounts, googleKeys: jwks }).app;
    assert.equal(((await (await prod.request('/api/auth/config')).json()) as any).google_client_id, null);
    const refused = await post(prod, '/api/auth/google', { credential: 'fake:a:A' });
    assert.deepEqual([refused.status, ((await refused.json()) as any).error.code], [503, 'accounts_unavailable']);
    const g = await post(prod, '/api/auth/guest');
    assert.equal(g.status, 201);
    assert.match(g.headers.getSetCookie()[0]!, /Secure/);
  }));
await test('production refuses to start with test-only flags', () => {
  for (const flag of ['AUTH_FAKE_GOOGLE', 'SCORING_ALLOW_BACKDATED']) {
    for (const value of ['1', 'true']) {
      const r = spawnSync('npx', ['tsx', 'src/index.ts'], { cwd: BACKEND, encoding: 'utf8', timeout: 30_000, env: { ...process.env, NODE_ENV: 'production', PORT: String(testPort(PORT + 1)), DB_PATH: ':memory:', [flag]: value } });
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, new RegExp(`${flag} is a test-only flag`));
    }
  }
});

await test('guest creation is limited per visitor and overall', async () => {
  const limited = buildApp({ accountsDb: accounts, limits: { guestsPerIp: 2, guestsPerMinute: 4 } }).app;
  const from = (ip: string) => post(limited, '/api/auth/guest', {}, { 'X-Forwarded-For': `${ip}, 76.76.21.21` });
  assert.deepEqual([(await from('1.1.1.1')).status, (await from('1.1.1.1')).status], [201, 201]);
  const third = await from('1.1.1.1');
  assert.equal(third.status, 429);
  const body = (await third.json()) as any;
  assert.equal(body.error.code, 'rate_limited');
  assert.ok(body.retry_after_sec > 0 && third.headers.get('Retry-After') === String(body.retry_after_sec));
  assert.deepEqual([(await from('2.2.2.2')).status, (await from('3.3.3.3')).status, (await from('4.4.4.4')).status], [201, 201, 429]);
});
await test('visitor address: forwarded first entry, IPv6 by /64, junk ignored', () => {
  const ip = (xff?: string) => clientIp({ req: { header: () => xff }, env: { incoming: { socket: { remoteAddress: '::ffff:10.0.0.9' } } } } as any);
  assert.equal(ip('9.9.9.9, 1.2.3.4'), '9.9.9.9');
  assert.equal(ip('2001:db8:1:2:aaaa::1'), ip('2001:0db8:1:2:bbbb:1:2:3'));
  assert.notEqual(ip('2001:db8:1:2::1'), ip('2001:db8:1:3::1'));
  assert.equal(ip('<script>'), '10.0.0.9');
  assert.equal(ip(undefined), '10.0.0.9');
});
await test('new guests from one address share the paid-API allowance', () => {
  for (const id of [901, 902]) shareLimitBucket(id, 'ip:test');
  for (let i = 0; i < 4; i++) assert.ok(takeUserRequest('voice', 901).ok);
  assert.ok(!takeUserRequest('voice', 902).ok);
  unshareLimitBucket(901);
  shareLimitBucket(903, 'ip:test');
  assert.ok(!takeUserRequest('voice', 903).ok);
  assert.ok(takeUserRequest('voice', 904).ok);
});
await test('guest worlds: oldest idle goes first when full, idle ones expire, photos are not kept', async () => {
  const { app: small, guests } = buildApp({ accountsDb: accounts, maxGuests: 2, guestIdleMs: 400 });
  const make = async () => sessionCookie((await post(small, '/api/auth/guest')).headers);
  const me = async (Cookie: string) => (await small.request('/api/me', { headers: { Cookie } })).status;
  const [one, two] = [await make(), await make()];
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(await me(one), 200);
  const three = await make();
  assert.deepEqual([await me(one), await me(two), await me(three), guests.size()], [200, 401, 200, 2]);
  const world = guests.find(three.split('=')[1]!)!;
  world.db.exec("INSERT INTO trip_evidence (trip_id, mime_type, photo) VALUES (1, 'image/png', x'0102')");
  assert.deepEqual(world.db.prepare('SELECT length(photo) AS n FROM trip_evidence').get(), { n: 0 });
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(await me(one), 401);
  guests.sweep();
  assert.equal(guests.size(), 0);
});
await test('starting a demo takes under 50 ms', async () => {
  const { guests } = buildApp({ accountsDb: accounts });
  guests.create('ip:warm');
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) guests.create('ip:speed');
  const ms = (performance.now() - t0) / 20;
  console.log(`     ${ms.toFixed(1)} ms each`);
  assert.ok(ms < 50);
});
await test('the agent tools use their own demo world, not an account', () =>
  quietly({ AGENT_TOOL_SECRET: 'test-secret' }, async () => {
    const { app: withAgent } = buildApp({ accountsDb: accounts });
    const agent = (path: string, body?: unknown) =>
      withAgent.request(`/api/agent${path}`, { method: body ? 'POST' : 'GET', headers: { 'X-Agent-Secret': 'test-secret', 'X-Demo-User': '1', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    assert.equal((await withAgent.request('/api/agent/status')).status, 401);
    assert.equal(((await (await agent('/status')).json()) as any).points, 3200);
    assert.equal(((await (await agent('/redeem', { reward_id: 1, confirm: true })).json()) as any).points, 2700);
    assert.equal((accounts.prepare('SELECT COUNT(*) AS n FROM redemptions').get() as { n: number }).n, 0);
  }));
await test('the catalogue seed only writes what changed and never touches people', () => {
  const db = openDb(':memory:');
  assert.ok(seedCatalogue(db) > 0);
  assert.equal(seedCatalogue(db), 0);
  db.exec("INSERT INTO users (id, name, email) VALUES (1, 'Real Person', 'real@example.test'); UPDATE rewards SET points_cost = 1 WHERE id = 1;");
  assert.equal(seedCatalogue(db), 1);
  assert.deepEqual(db.prepare('SELECT id, name FROM users').all(), [{ id: 1, name: 'Real Person' }]);
  assert.throws(() => seedDemoWorld(db), /without users/);
});

console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ': ' + failures.join('; ') : ''}`);
process.exit(failures.length ? 1 : 0);

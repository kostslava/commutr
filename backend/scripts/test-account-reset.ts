// POST /api/me/reset: guests only, and it brings back that guest's whole starting state.
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { openDb } from '../src/db.js';
import type { CurrentUserEnv } from '../src/currentUser.js';
import { meRoutes } from '../src/routes/me.js';
import { rewardRoutes } from '../src/routes/rewards.js';
import { seedDemoWorld } from '../src/seed.js';
import { testUser } from './lib/harness.js';

const GUEST = 1_000_000_123;
const db = openDb(':memory:');
seedDemoWorld(db, { userId: GUEST });
const app = new Hono<CurrentUserEnv>();
app.use('*', testUser());
app.route('/api', meRoutes(db));
app.route('/api', rewardRoutes(db));
app.onError(() => new Response('{}', { status: 500 }));

const post = (path: string, guest = true) =>
  app.request('/api' + path, { method: 'POST', headers: { 'X-Test-User': String(GUEST), ...(guest ? { 'X-Test-Guest': '1' } : {}) } });
const count = (sql: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get() as { n: number }).n;
/** Everything a reset must bring back. Trip ids move on, so they are left out. */
const snapshot = () => ({
  users: db.prepare('SELECT * FROM users ORDER BY id').all(),
  places: db.prepare('SELECT user_id, kind, label, lat, lng FROM saved_locations ORDER BY id').all(),
  clubs: db.prepare('SELECT * FROM club_members ORDER BY club_id, user_id').all(),
  streaks: db.prepare('SELECT * FROM streaks ORDER BY user_id').all(),
  redemptions: db.prepare('SELECT user_id, reward_id, code FROM redemptions ORDER BY id').all(),
  trips: db.prepare('SELECT user_id, mode, status, started_at, points_awarded FROM trips ORDER BY id').all(),
  points: count('trip_points'),
});

try {
  const start = snapshot();
  const lastTrip = () => (db.prepare('SELECT MAX(id) AS id FROM trips').get() as { id: number }).id;
  assert.equal((await post('/rewards/1/redeem')).status, 201);
  db.exec(`UPDATE users SET eco_score = 40, trust_multiplier = .5 WHERE id = ${GUEST};
    INSERT INTO trips(user_id, mode, status) VALUES(${GUEST}, 'walk', 'active');
    INSERT INTO trip_evidence(trip_id, mime_type, photo) SELECT MAX(id), 'image/png', X'01' FROM trips;
    INSERT INTO saved_locations(user_id, label, lat, lng) VALUES(${GUEST}, 'Extra', 43.45, -80.49);
    DELETE FROM club_members WHERE user_id = ${GUEST};
    DELETE FROM streaks WHERE user_id = ${GUEST};`);
  const changed = snapshot();
  const oldLast = lastTrip();

  assert.equal((await post('/me/reset', false)).status, 403, 'a real account cannot be reset');
  assert.deepEqual(snapshot(), changed, 'a refused reset changes nothing');

  db.exec("CREATE TRIGGER fail_reset BEFORE INSERT ON trip_points BEGIN SELECT RAISE(ABORT, 'test rollback'); END;");
  assert.equal((await post('/me/reset')).status, 500);
  assert.deepEqual(snapshot(), changed, 'a failed reset rolls back completely');
  db.exec('DROP TRIGGER fail_reset');

  const res = await post('/me/reset');
  assert.equal(res.status, 200);
  const result = (await res.json()) as any;
  assert.equal(result.ok, true);
  assert.equal(result.me.account_kind, 'guest');
  assert.deepEqual([result.me.points, result.me.eco_score, result.me.trust_multiplier, result.me.points_today], [3200, 98, 1, 0]);
  assert.equal(result.rewards[0].redeemed_today, false);
  assert.equal(result.redemptions.length, 1);
  assert.equal(result.trips.length, 3);
  assert.ok(result.trips.every((t: any) => t.status === 'finished'));
  assert.equal(result.me.clubs.length, 1);
  assert.deepEqual(snapshot(), start, 'starting state is back');
  assert.equal(count('trip_evidence'), 0);
  assert.ok((db.prepare('SELECT MIN(id) AS id FROM trips').get() as { id: number }).id > oldLast, 'old trip ids are not reused');

  assert.equal((await post('/rewards/1/redeem')).status, 201, 'the reward can be redeemed again');
  assert.equal((await post('/me/reset')).status, 200);
  assert.equal((await post('/me/reset')).status, 200, 'resetting twice is fine');
  assert.deepEqual(snapshot(), start);
  console.log('Account reset: guests only, full starting state, rollback, no reused trip ids, repeat redemption and repeat reset passed.');
} finally {
  db.close();
}

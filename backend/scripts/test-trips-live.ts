// Live trips: arrival, points paid once, location gaps and vehicle stretches.
//
//   npm run test:trips
//
// Part 1 scores synthetic GPS tracks directly. Part 2 runs whole trips against the real server.

import assert from 'node:assert/strict';
import { haversineM, type LatLng } from '../src/geo.js';
import type { Mode } from '../src/scoring/config.js';
import { openDb, type DB } from '../src/db.js';
import { finishTrip, type FinishResult } from '../src/scoring/apply.js';
import { scoreTrip, type GpsPoint } from '../src/scoring/score.js';
import { cycling, mulberry32, phone, track, walking, type Piece, type TimedPoint } from './lib/gps.js';
import { addUser, startGuest, startHarness, type Api } from './lib/harness.js';

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

const START: LatLng = [43.45, -80.5];
/** A straight line east, from kilometre a to kilometre b. */
const line = (a: number, b: number): LatLng[] => [a, b].map((km) => [START[0], START[1] + km / (111.195 * Math.cos((START[0] * Math.PI) / 180))] as LatLng);
/** A location gap: `km` further on, `min` minutes later. */
const gap = (a: number, km: number, min: number): Piece => ({ path: line(a, a + km), speed: () => (km / min) * 60, ...phone, silent: true });
const go = (a: number, b: number, speed: Piece['speed'], opts: Partial<Piece> = {}): Piece => ({ path: line(a, b), speed, ...phone, ...opts });
const steady = (kmh: number) => (_: number, rng: () => number) => kmh + (rng() - 0.5) * 2;
/** Stop and go: `run` seconds driving with 10 s ramps, `dwell` seconds at the stop. */
const busStops = (kmh: number, run: number, dwell: number, phase = 0) => (t: number) => {
  const x = (t + phase) % (run + dwell);
  return x > run ? 0 : kmh * Math.min(1, x / 10, (run - x) / 10);
};
const WALK10 = 5 / 6; // km walked in 10 minutes at 5 km/h

const toGps = (points: TimedPoint[], t0 = 1.8e12): GpsPoint[] => points.map(({ tSec, ...p }) => ({ ...p, timestamp: new Date(t0 + tSec * 1000).toISOString() }));
const scorePoints = (mode: Mode, points: GpsPoint[]) => scoreTrip({ mode, points, previousTrip: null, nearestStopMeters: () => 20 });
const score = (mode: Mode, pieces: Piece[], seed = 1) => scorePoints(mode, toGps(track(seed, pieces).points));
const near = (km: number, want: number, tol: number, msg?: string) => assert.ok(Math.abs(km - want) <= tol, `${msg ?? 'km'}: got ${km}, want ${want} +- ${tol}`);

async function scoring() {
  console.log('SCORING');
  await check('walk 10 min + bus in a gap (5 km in 25 min) + walk 10 min: only the walks count, no penalty', () => {
    const r = score('walk', [go(0, WALK10, walking()), gap(WALK10, 5, 25), go(WALK10 + 5, 2 * WALK10 + 5, walking())]);
    near(r.verified_km, 2 * WALK10, 0.35);
    assert.equal(r.confidence, 1);
    assert.deepEqual(r.flags, ['gap_not_counted']);
  });
  await check('walk + visible bus at 18 km/h + walk: only the walks count', () => {
    const r = score('walk', [go(0, WALK10, walking()), go(WALK10, WALK10 + 3, steady(18)), go(WALK10 + 3, 2 * WALK10 + 3, walking())]);
    near(r.verified_km, 2 * WALK10, 0.35);
    assert.ok(r.flags.includes('fast_part_not_counted'));
  });
  await check('steady 18 and 35 km/h as a walk earn nothing', () => {
    for (const kmh of [18, 35]) assert.ok(score('walk', [go(0, 6, steady(kmh))]).verified_km < 0.05, `${kmh} km/h`);
  });
  await check('a locked phone at 5 km/h still earns, also when it stands still first', () => {
    near(score('walk', [go(0, 0.5, walking()), gap(0.5, 1, 12), go(1.5, 2, walking())]).verified_km, 2, 0.25);
    const wait = Array.from({ length: 60 }, (_, i) => ({ lat: START[0], lng: START[1], accuracy: 8, timestamp: new Date(1.8e12 - (60 - i) * 5000).toISOString() }));
    near(scorePoints('walk', [...wait, ...toGps(track(2, [gap(0, 1, 12), go(1, 2, walking())]).points)]).verified_km, 2, 0.25);
  });
  await check('a visible wait does not make the gap after it look slow', () => {
    // 20 min visibly at the stop, then 2 km in 6 min unseen: 20 km/h, not 4.6.
    const wait = Array.from({ length: 240 }, (_, i) => ({ lat: START[0], lng: START[1], accuracy: 8, timestamp: new Date(1.8e12 + i * 5000).toISOString() }));
    const [end] = line(2, 2);
    const after = { lat: end![0], lng: end![1], accuracy: 8, timestamp: new Date(1.8e12 + (1195 + 360) * 1000).toISOString() };
    const r = scorePoints('walk', [...wait, after]);
    assert.equal(r.verified_km, 0);
    assert.ok(r.flags.includes('gap_not_counted'));
  });
  await check('every mode: a plausible gap earns, an implausible one does not', () => {
    const cases: [Mode, number, number][] = [['walk', 6, 8.5], ['bike', 22, 28], ['scooter', 22, 28], ['transit', 60, 80]];
    for (const [mode, ok, tooFast] of cases) {
      const own = mode === 'walk' ? walking() : steady(16);
      for (const [kmh, counts] of [[ok, true], [tooFast, false]] as const) {
        const km = kmh / 6; // 10 minutes
        const r = score(mode, [go(0, 1, own), gap(1, km, 10), go(1 + km, 2 + km, own)]);
        near(r.verified_km, counts ? 2 + km : 2, 0.35, `${mode} ${kmh} km/h`);
        assert.equal(r.flags.includes('gap_not_counted'), !counts, `${mode} ${kmh} km/h flag`);
      }
    }
  });
  await check('honest walk, 10 km/h jog and bike ride keep their distance at 1, 5, 15 and 30 s sampling', () => {
    for (const intervalSec of [1, 5, 15, 30]) {
      for (let seed = 1; seed <= 20; seed++) {
        for (const [mode, speed, km] of [['walk', walking(), 2], ['walk', walking(10), 3], ['bike', cycling, 5]] as const) {
          const r = score(mode, [go(0, km, speed, { intervalSec })], seed);
          assert.ok(r.verified_km > km * 0.9, `${mode} ${km} km at ${intervalSec} s, seed ${seed}: ${r.verified_km}`);
          assert.equal(r.confidence, 1, `${mode} at ${intervalSec} s, seed ${seed}: ${r.flags}`);
        }
      }
    }
  });
  await check('sparse GPS (one fix a minute): walk and bike still earn', () => {
    near(score('walk', [go(0, 2, walking(), { intervalSec: 60 })]).verified_km, 2, 0.15);
    near(score('bike', [go(0, 5, steady(18), { intervalSec: 60 })]).verified_km, 5, 0.4);
  });
  await check('a bus with stops leaks almost nothing as a walk, however the phone samples it', () => {
    const patterns: [string, (t: number) => boolean][] = [
      ['every 5 s', () => true],
      ['every 30 s', (t) => t % 30 < 5],
      ['every 45 s', (t) => t % 45 < 5],
      ['every 2 min', (t) => t % 120 < 5],
      ['10 s on, 50 s off', (t) => t % 60 < 10],
      ['40 s on, 60 s off', (t) => t % 100 < 40],
    ];
    for (const [name, keep] of patterns) {
      let sum = 0, max = 0;
      for (let seed = 0; seed < 40; seed++) {
        const { points } = track(seed, [go(0, 5, busStops(35, 40, 25, seed * 7))]);
        const km = scorePoints('walk', toGps(points.filter((p) => keep(p.tSec)))).verified_km;
        sum += km / 40;
        max = Math.max(max, km);
      }
      console.log(`        5 km bus, ${name}: ${sum.toFixed(3)} km on average, ${max.toFixed(3)} at most`);
      assert.ok(sum < 0.1 && max < 0.3, name);
    }
  });
  await check('hiding tricks: bad-accuracy points, a frozen position, repeated 400 m hops, shuffled points', () => {
    const { points } = track(3, [go(0, WALK10, walking()), go(WALK10, WALK10 + 5, steady(12.5)), go(WALK10 + 5, 2 * WALK10 + 5, walking())]);
    const blurred = toGps(points.map((p) => (p.lng > line(WALK10, WALK10)[0]![1] && p.lng < line(WALK10 + 5, WALK10 + 5)[0]![1] ? { ...p, accuracy: 200 } : p)));
    near(scorePoints('walk', blurred).verified_km, 2 * WALK10, 0.35, 'bad accuracy does not bridge a gap');

    const hops = Array.from({ length: 200 }, (_, i) => ({ lat: START[0], lng: line(0, Math.floor(i / 10) * 0.4)[1]![1], accuracy: 8, timestamp: new Date(1.8e12 + i * 5000).toISOString() }));
    assert.equal(scorePoints('walk', hops).verified_km, 0, 'frozen for 45 s, then 400 m further, repeated');

    const honest = toGps(track(4, [go(0, 2, walking())]).points);
    assert.deepEqual(scorePoints('walk', [...honest].reverse()), scorePoints('walk', honest), 'order of arrival');
    const doubled = scorePoints('walk', [...honest, ...honest, ...honest]);
    assert.equal(doubled.verified_km, scorePoints('walk', honest).verified_km, 'duplicates');
    assert.equal(doubled.confidence, 1);
  });
  await check('a phone lying still for an hour earns 0 to 3 points and no streak day; the same GPS on a walk is paid fairly', () => {
    for (const acc of [5, 10, 20]) {
      for (const [kmh, sec] of [[0, 3600], [5, 1440]] as const) {
        let sum = 0;
        for (let seed = 1; seed <= 20; seed++) sum += scorePoints('walk', wobbly(kmh, sec, acc, seed)).verified_km / 20;
        console.log(`        ${kmh ? 'walk 2 km' : 'still 1 h'}, ${acc} m accuracy: ${sum.toFixed(2)} km`);
        if (kmh) near(sum, 2, 0.2, `walk at ${acc} m accuracy`);
        else assert.ok(sum < 0.3, `still at ${acc} m accuracy: ${sum}`);
      }
    }
  });
  await check('an out-and-back GPS spike costs nothing, but teleports still do', () => {
    const honest = toGps(track(5, [go(0, 2, walking())]).points);
    const clean = scorePoints('walk', honest);
    for (const m of [60, 200, 700]) {
      for (const len of [1, 3]) {
        const r = scorePoints('walk', honest.map((p, i) => (i % 80 >= 40 && i % 80 < 40 + len ? { ...p, lat: p.lat + m / 111_195 } : p)));
        near(r.verified_km, clean.verified_km, 0.06, `${m} m spike of ${len}`);
        assert.equal(r.confidence, 1, `${m} m spike of ${len}: ${r.flags}`);
      }
    }
    const back = scorePoints('walk', Array.from({ length: 200 }, (_, i) => ({ ...honest[0]!, lat: START[0] + (i % 2) * 0.0045, timestamp: honest[i]!.timestamp })));
    assert.equal(back.verified_km, 0, 'hopping back and forth');
    const parked = Array.from({ length: 120 }, (_, i) => ({ ...honest[0]!, lat: START[0] + (i === 119 ? 0.0036 : 0), timestamp: honest[i]!.timestamp }));
    assert.equal(scorePoints('walk', parked).verified_km, 0, 'still for 10 min, then 400 m in 5 s');
    const away = scorePoints('walk', honest.map((p, i) => (i > 100 ? { ...p, lat: p.lat + 0.02 } : p)));
    assert.ok(away.flags.includes('impossible_jump'));
  });
  await check('a jog at 12 km/h earns', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const r = score('walk', [go(0, 3, walking(11.7))], seed);
      assert.ok(r.verified_km > 2.6, `seed ${seed}: ${r.verified_km}`);
    }
  });
  await check('forgot to finish: walk + bus + walk pays both walks, whatever the length of the ride', () => {
    for (const km of [1, 3, 10]) {
      const r = score('walk', [go(0, 0.6, walking()), go(0.6, 0.6 + km, busStops(45, 60, 25)), go(0.6 + km, 1.2 + km, walking())]);
      near(r.verified_km, 1.2, 0.15, `${km} km ride`);
      assert.equal(r.confidence, 1, String(r.flags));
    }
  });
  await check('a plain bus or car as a walk: 0 km, flagged, trust drops', () => {
    for (const speed of [busStops(40, 45, 25), busStops(55, 90, 30)]) {
      const r = score('walk', [go(0, 6, speed)]);
      assert.equal(r.verified_km, 0);
      assert.ok(r.confidence! < 0.3 && r.flags.includes('car_like_burst') && r.flags.includes('speed_too_high'), String(r.flags));
    }
  });
  await check('transit: stops are checked where the ride starts and ends; the walks are paid as walks', () => {
    // Stops at km 0.6 and km 5.6 only.
    const stops = [line(0.6, 0.6)[0]!, line(5.6, 5.6)[0]!];
    const nearestStopMeters = (lat: number, lng: number) => Math.min(...stops.map((s) => haversineM(s, [lat, lng])));
    const ride = (pieces: Piece[]) => scoreTrip({ mode: 'transit', points: toGps(track(6, pieces).points), previousTrip: null, nearestStopMeters });
    const r = ride([go(0, 0.6, walking()), go(0.6, 5.6, busStops(40, 45, 25)), go(5.6, 6.2, walking())]);
    assert.deepEqual(r.flags, []);
    near(r.verified_km, 6.2, 0.3);
    near(r.walk_link_km, 1.2, 0.15);
    const off = ride([go(0, 0.6, walking()), go(0.6, 4.6, busStops(40, 45, 25)), go(4.6, 5.6, walking())]);
    assert.deepEqual(off.flags, ['transit_end_not_near_stop'], 'got off 1 km before the stop, then walked to it');
    // Locked the phone at home, unlocked it on the bus.
    const unseen = ride([go(0, 0.05, walking()), gap(0.05, 2.55, 14), go(2.6, 5.6, busStops(40, 45, 25)), go(5.6, 6.2, walking())]);
    assert.deepEqual(unseen.flags, []);
    // Never at vehicle speed: the whole trip is checked and paid as a walk.
    const slow = ride([go(0.6, 1.6, walking())]);
    assert.deepEqual(slow.flags, ['transit_end_not_near_stop']);
    near(slow.walk_link_km, slow.verified_km, 0.001);
  });
}

/** Points every 5 s with slowly drifting GPS error, as real phones have, of the size the phone reports. */
function wobbly(kmh: number, sec: number, accuracy: number, seed: number): GpsPoint[] {
  const rng = mulberry32(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
  const sd = accuracy / 1.515, keep = Math.exp(-5 / 40), fresh = sd * Math.sqrt(1 - keep * keep);
  let x = gauss() * sd, y = gauss() * sd;
  return Array.from({ length: sec / 5 }, (_, i) => {
    x = x * keep + gauss() * fresh;
    y = y * keep + gauss() * fresh;
    const [at] = line(((kmh / 3600) * i * 5) * (1 + 0.02 * Math.sin(i / 9)), 0);
    return { lat: at![0] + y / 111_195, lng: at![1] + x / 80_700, accuracy, timestamp: new Date(1.8e12 + i * 5000).toISOString() };
  });
}

function realTime() {
  console.log('REAL TIME');
  const db: DB = openDb(':memory:');
  let uid = 0;
  /** A trip that really lasted `realSec`, with points covering `gpsSec` that end `aheadSec` after the finish. */
  const finishOne = (startMs: number, realSec: number, gpsSec: number, aheadSec: number, kmh = 5): FinishResult => {
    const id = Number(db.prepare("INSERT INTO trips (user_id, mode, status, started_at) VALUES (?, 'walk', 'active', ?)").run(uid, new Date(startMs).toISOString()).lastInsertRowid);
    const endMs = startMs + realSec * 1000;
    const gps = toGps(track(id, [go(0, (kmh * gpsSec) / 3600, walking(kmh))]).points.filter((p) => p.tSec <= gpsSec), endMs + (aheadSec - gpsSec) * 1000);
    for (const p of gps) db.prepare('INSERT INTO trip_points (trip_id, lat, lng, accuracy, timestamp) VALUES (?, ?, ?, ?, ?)').run(id, p.lat, p.lng, p.accuracy, p.timestamp);
    const r = finishTrip(db, uid, id, () => new Date(endMs).toISOString());
    if ('code' in r) throw new Error(r.code);
    return r;
  };
  const user = () => db.prepare('INSERT INTO users (id, name, email) VALUES (?, ?, ?)').run(++uid, 'T', `t${uid}@example.test`);
  const T0 = Date.parse('2026-12-20T15:00:00Z');
  return check('a trip is never paid for more time than really passed, also across trips; a steady clock offset is fine', () => {
    user();
    let total = 0;
    for (let i = 0; i < 50; i++) total += finishOne(T0 + i * 20, 0.015, 118, 59, 11).trip.distance_km;
    assert.equal(total, 0, '50 instant trips with 118 s of points each');
    user();
    near(finishOne(T0, 60, 118, 59, 5).trip.distance_km, 5 / 60, 0.03, 'one minute is worth one minute');
    for (const ahead of [-50, -20, 0, 20, 50]) {
      user();
      near(finishOne(T0, 1200, 1195, ahead).trip.distance_km, 5 / 3, 0.2, `clock ${ahead} s off`);
    }
    user();
    const first = finishOne(T0, 1200, 1195, 50).trip.distance_km, second = finishOne(T0 + 1201e3, 1200, 1195, 50).trip.distance_km;
    near(first + second, 10 / 3, 0.4, 'two trips in a row');
    db.close();
  });
}

// --- Whole trips against the real server ----------------------------------------

type Trip = { id: number; gps: GpsPoint[]; last: any };
/** Start a backdated trip whose track ends about now, and upload all of it. */
async function ride(api: Api, uid: number, mode: Mode, pieces: Piece[], destination: { name: string; lat: number; lng: number } | undefined, simulate = false): Promise<Trip> {
  const { points, durationSec } = track(uid, pieces);
  const startMs = Date.now() - Math.ceil(durationSec) * 1000;
  const gps = toGps(points, startMs);
  const start = await api(uid, 'POST', '/api/trips', { mode, destination, ...(simulate ? { simulate: { duration_sec: Math.ceil(durationSec) } } : { started_at: new Date(startMs).toISOString() }) });
  assert.equal(start.status, 201, JSON.stringify(start.json));
  let last: any;
  for (let i = 0; i < gps.length; i += 100) {
    const r = await api(uid, 'POST', `/api/trips/${start.json.id}/points`, { points: gps.slice(i, i + 100) });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    last = r.json;
  }
  return { id: start.json.id, gps, last };
}
const destAt = (km: number) => ({ name: 'Test place', lat: line(km, km)[0]![0], lng: line(km, km)[0]![1] });

async function server() {
  console.log('SERVER');
  const h = await startHarness({ dbName: 'test-trips-live.db', port: 8811 });
  const { api, db } = h;
  try {
    for (let id = 201; id <= 212; id++) addUser(db, id, `live ${id}`);
    const points = (uid: number) => (db.prepare('SELECT points FROM users WHERE id = ?').get(uid) as { points: number }).points;
    const finish = (uid: number, id: number) => api(uid, 'POST', `/api/trips/${id}/finish`, {});

    await check('a walk arrives, and 10 parallel finishes plus a retry pay once', async () => {
      const t = await ride(api, 201, 'walk', [go(0, 1.5, walking())], destAt(1.5));
      assert.equal(t.last.arrived, true);
      assert.ok(t.last.remaining_m <= 60);
      const all = await Promise.all(Array.from({ length: 10 }, () => finish(201, t.id)));
      const ok = all.filter((r) => r.status === 200);
      assert.equal(ok.length, 1);
      const paid = ok[0]!.json;
      assert.ok(paid.trip.points_awarded >= 13 && paid.trip.points_awarded <= 19, `points ${paid.trip.points_awarded}`);
      assert.equal(paid.trip.arrived, true);
      assert.deepEqual(paid.trip.destination, destAt(1.5));
      // The lost-response case: every other caller still gets the original answer.
      for (const r of [...all.filter((x) => x.status !== 200), await finish(201, t.id)]) {
        assert.equal(r.status, 409);
        assert.equal(r.json.error.code, 'trip_not_active');
        assert.deepEqual(r.json.result, paid);
      }
      assert.equal(points(201), paid.trip.points_awarded);
      const late = await api(201, 'POST', `/api/trips/${t.id}/points`, { points: t.gps.slice(0, 5) });
      assert.equal(late.status, 409);
      const seen = (await api(201, 'GET', `/api/trips/${t.id}`)).json;
      assert.deepEqual([seen.arrived, seen.simulated, seen.destination], [true, false, destAt(1.5)]);
      assert.equal((await api(201, 'GET', '/api/trips')).json.trips[0].arrived, true);
    });

    await check('remaining_m shrinks; arrival needs an accurate point; it stays once set', async () => {
      const startMs = Date.now() - 600_000;
      const { json: trip } = await api(202, 'POST', '/api/trips', { mode: 'walk', destination: destAt(0.5), started_at: new Date(startMs).toISOString() });
      const send = async (km: number, sec: number, accuracy: number) => (await api(202, 'POST', `/api/trips/${trip.id}/points`, { points: [{ lat: line(km, km)[0]![0], lng: line(km, km)[0]![1], accuracy, timestamp: new Date(startMs + sec * 1000).toISOString() }] })).json;
      assert.deepEqual([(await send(0.5, 1, 400)).remaining_m, (await send(0.5, 2, 400)).arrived], [null, false], 'a 400 m accurate point is no arrival');
      near((await send(0, 10, 10)).remaining_m, 500, 2);
      near((await send(0.2, 150, 10)).remaining_m, 300, 2);
      assert.equal((await send(0.43, 310, 10)).arrived, false, '70 m away');
      assert.equal((await send(0.46, 330, 10)).arrived, true, '40 m away');
      const past = await send(0.6, 430, 10);
      assert.equal(past.arrived, true);
      near(past.remaining_m, 100, 2);
      await finish(202, trip.id);
    });

    await check('a retried batch is stored once and scores the same', async () => {
      const t = await ride(api, 203, 'walk', [go(0, 1, walking())], undefined);
      assert.deepEqual([t.last.arrived, t.last.remaining_m], [false, null]);
      const again = await api(203, 'POST', `/api/trips/${t.id}/points`, { points: [...t.gps, ...t.gps.slice(0, 20)] });
      assert.deepEqual([again.json.accepted, again.json.rejected, again.json.total_points], [t.gps.length + 20, 0, t.gps.length]);
      const r = (await finish(203, t.id)).json;
      assert.equal(r.trip.confidence, 1);
      assert.equal(r.trip.arrived, false);
      assert.equal(r.trip.destination, null);
    });

    await check('points racing a finish never land on a finished trip', async () => {
      const t = await ride(api, 204, 'walk', [go(0, 1, walking())], undefined);
      const extra = (i: number) => ({ points: [{ ...t.gps[0]!, lat: 43.4 + i / 1000, timestamp: new Date(Date.now() - i).toISOString() }] });
      const all = await Promise.all(Array.from({ length: 20 }, (_, i) => (i === 10 ? finish(204, t.id) : api(204, 'POST', `/api/trips/${t.id}/points`, extra(i)))));
      const stored = all.filter((r, i) => i !== 10 && r.status === 200).length;
      assert.ok(all.every((r) => r.status === 200 || r.status === 409));
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM trip_points WHERE trip_id = ?').get(t.id) as { n: number }).n, t.gps.length + stored);
    });

    await check('instant trips full of points earn nothing', async () => {
      for (let i = 0; i < 5; i++) {
        const { json: trip } = await api(210, 'POST', '/api/trips', { mode: 'transit' });
        const end = Date.now() + 58_000;
        const gps = Array.from({ length: 24 }, (_, k) => ({ lat: 43.45, lng: line(0, k * 0.09)[1]![1], accuracy: 5, timestamp: new Date(end - (23 - k) * 4950).toISOString() }));
        await api(210, 'POST', `/api/trips/${trip.id}/points`, { points: gps });
        assert.equal((await finish(210, trip.id)).json.trip.points_awarded, 0);
      }
      assert.equal(points(210), 0);
    });

    await check('a bus-speed trip as a walk arrives but earns 0', async () => {
      const t = await ride(api, 205, 'walk', [go(0, 5, busStops(35, 40, 25))], destAt(5));
      const r = (await finish(205, t.id)).json;
      assert.equal(r.trip.arrived, true);
      assert.equal(r.trip.points_awarded, 0);
      assert.equal(points(205), 0);
    });

    await check('a walk that was all one implausible gap arrives with 0 points and no trust loss', async () => {
      const t = await ride(api, 206, 'walk', [go(0, 0.01, walking()), gap(0.01, 5, 25), go(5.01, 5.02, walking())], destAt(5.02));
      const r = (await finish(206, t.id)).json;
      assert.deepEqual([r.trip.arrived, r.trip.points_awarded], [true, 0]);
      assert.ok(r.trip.flags.includes('gap_not_counted'));
      assert.equal((db.prepare('SELECT trust_multiplier AS t FROM users WHERE id = 206').get() as { t: number }).t, 1);
    });

    await check('two quick starts make one trip', async () => {
      const all = await Promise.all(Array.from({ length: 5 }, () => api(207, 'POST', '/api/trips', { mode: 'walk' })));
      const made = all.filter((r) => r.status === 201);
      assert.equal(made.length, 1);
      for (const r of all.filter((x) => x.status !== 201)) assert.deepEqual([r.status, r.json.active_trip_id], [409, made[0]!.json.id]);
    });

    await check("another user's trip is 404 everywhere", async () => {
      const id = (await api(207, 'GET', '/api/trips?limit=1')).json.trips[0].id;
      const one = { points: [{ lat: 43.45, lng: -80.5, accuracy: 5, timestamp: new Date().toISOString() }] };
      for (const [method, path, body] of [['GET', '', undefined], ['POST', '/points', one], ['POST', '/finish', {}]] as const) {
        assert.equal((await api(208, method, `/api/trips/${id}${path}`, body)).status, 404, path);
      }
      assert.equal((await api(208, 'GET', '/api/trips')).json.trips.length, 0);
    });

    await check('bad destinations are refused', async () => {
      const d = destAt(1);
      for (const destination of ['x', {}, { ...d, name: '' }, { ...d, name: 'x'.repeat(121) }, { ...d, lat: '43.45' }, { ...d, lat: 0, lng: 0 }, { ...d, lat: 95 }, { name: 'x', lat: d.lat }]) {
        assert.equal((await api(209, 'POST', '/api/trips', { mode: 'walk', destination })).status, 400, JSON.stringify(destination));
      }
    });

    await check('simulated and photo trips are refused for signed-in users', async () => {
      const sim = await api(209, 'POST', '/api/trips', { mode: 'walk', simulate: { duration_sec: 600 } });
      assert.deepEqual([sim.status, sim.json.error.code], [403, 'simulate_guest_only']);
      const photo = await api(209, 'POST', '/api/trips', { mode: 'walk', demo: true, demo_destination: 'Kitchener City Hall' });
      assert.deepEqual([photo.status, photo.json.error.code], [403, 'demo_only']);
      assert.equal((await api(209, 'GET', '/api/trips')).json.trips.length, 0);
    });

    await check('a guest can simulate a walk; the real rules score it once', async () => {
      const g = await startGuest(h.base);
      for (const duration_sec of [29, 7201, '600', null]) assert.equal((await g.api(0, 'POST', '/api/trips', { mode: 'walk', simulate: { duration_sec } })).status, 400);
      const before = (await g.api(0, 'GET', '/api/me')).json.points;
      const t = await ride(g.api, 1, 'walk', [go(0, 1, walking())], destAt(1), true);
      const r = await g.api(0, 'POST', `/api/trips/${t.id}/finish`, {});
      assert.equal(r.status, 200);
      assert.deepEqual([r.json.trip.arrived, r.json.trip.simulated, r.json.trip.confidence], [true, true, 1]);
      assert.ok(r.json.trip.points_awarded > 0);
      assert.deepEqual((await g.api(0, 'POST', `/api/trips/${t.id}/finish`, {})).json.result, r.json);
      assert.equal((await g.api(0, 'GET', '/api/me')).json.points, before + r.json.trip.points_awarded);

      const bus = await ride(g.api, 2, 'walk', [go(1, 5, steady(30))], destAt(5), true);
      const b = (await g.api(0, 'POST', `/api/trips/${bus.id}/finish`, {})).json;
      assert.deepEqual([b.trip.arrived, b.trip.points_awarded], [true, 0], 'a simulated bus earns nothing either');
    });
    assert.ok(h.serverRunning());
  } catch (err) {
    console.error('--- server log ---\n' + h.serverLog());
    throw err;
  } finally {
    db.close();
    await h.stop();
  }
}

await scoring();
await realTime();
await server();
console.log(`\nLive trips: ${passed} checks passed.`);

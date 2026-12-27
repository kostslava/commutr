import { Hono, type Context } from 'hono';
import type { CurrentUserEnv } from '../currentUser.js';
import type { DB } from '../db.js';
import { rateWindow } from '../auth/limits.js';
import { haversineM } from '../geo.js';
import { inKwArea } from '../planner/config.js';
import { destinationOf, finishTrip, type Destination, type DestinationColumns } from '../scoring/apply.js';
import * as C from '../scoring/config.js';
import type { Mode } from '../scoring/config.js';
import { bad, idParam, isObj, jsonBody, notFound as notFoundOf } from './http.js';
import {demoDistances,evidenceRoutes,finishDemoTrip} from './tripEvidence.js';

// Test-only: lets POST /api/trips take a past `started_at`, so scripts can replay
// realistic trips through the real endpoints. Refused in production (see index.ts).
export const ALLOW_BACKDATED = process.env.SCORING_ALLOW_BACKDATED === '1';

type TripRow = {
  id: number;
  mode: Mode;
  status: 'active' | 'finished';
  started_at: string;
  ended_at: string | null;
  distance_km: number | null;
  confidence: number | null;
  points_awarded: number | null;
  flags: string;
  demo?: number;
  evidence_submitted?: number;
  arrived_at: string | null;
  simulated: number;
} & DestinationColumns;

const TRIP_COLUMNS = 'id, mode, status, started_at, ended_at, distance_km, confidence, points_awarded, flags, demo, demo_destination, dest_name, dest_lat, dest_lng, arrived_at, simulated, (SELECT COUNT(*) FROM trip_evidence WHERE trip_id=trips.id) AS evidence_submitted';
const tripJson = ({ dest_name, dest_lat, dest_lng, arrived_at, ...t }: TripRow) => ({ ...t, destination: destinationOf({ dest_name, dest_lat, dest_lng }), arrived: arrived_at !== null, simulated: Boolean(t.simulated), demo:Boolean(t.demo),evidence_status:t.evidence_submitted?'submitted':'none',flags: JSON.parse(t.flags) as string[] });

const notFound = (c: Parameters<typeof notFoundOf>[0], id: unknown) => notFoundOf(c, 'trip', id);

/** The optional destination of a new trip: null if there is none, or a message saying what is wrong. */
function parseDestination(v: unknown): Destination | null | string {
  if (v === undefined || v === null) return null;
  if (!isObj(v)) return 'destination must be an object with name, lat and lng';
  const { name, lat, lng } = v;
  if (typeof name !== 'string' || !name.trim() || name.trim().length > C.DEST_NAME_MAX) return `destination.name must be 1 to ${C.DEST_NAME_MAX} characters`;
  if (typeof lat !== 'number' || typeof lng !== 'number' || !inKwArea(lat, lng)) return 'destination.lat and destination.lng must be numbers inside the Kitchener-Waterloo area';
  return { name: name.trim(), lat, lng };
}

// Trip starts per hour: far above real use. Guests replay simulated walks, so they get more.
const HOUR_MS = 3_600_000;
const userStarts = rateWindow(30, HOUR_MS);
const guestStarts = rateWindow(60, HOUR_MS);

/** Guest worlds live in the server's memory, so each has room for so many trips and GPS points. */
const GUEST_MAX_TRIPS = 100;
const GUEST_MAX_POINTS = 12_000;
const demoFull = (c: Context) => c.json({ error: { code: 'demo_full', message: 'This demo is full. Reset it from your wallet to keep going.' } }, 409);

export function tripRoutes(db: DB) {
  const r = new Hono<CurrentUserEnv>();
  r.route('/',evidenceRoutes(db));

  // Start a trip. The user picks the mode first.
  r.post('/trips', async (c) => {
    const body = await jsonBody(c);
    if (!isObj(body) || typeof body.mode !== 'string' || !C.MODES.includes(body.mode as Mode)) {
      return bad(c, `mode must be one of: ${C.MODES.join(', ')}`);
    }
    const userId = c.get('userId');
    const demo=body.demo===true;
    const distance=typeof body.demo_destination==='string'&&Object.hasOwn(demoDistances,body.demo_destination)?demoDistances[body.demo_destination]:undefined;
    if(demo){
      // Photo trips pay without GPS, so only throwaway guest accounts get them.
      if(!c.get('isGuest'))return c.json({error:{code:'demo_only',message:'Photo trips are only available in the demo.'}},403);
      if(!['walk','bike','transit'].includes(body.mode)||distance===undefined)return bad(c,'Choose a suggested destination and walk, bike, or transit for a demo trip.');
    }

    const destination = parseDestination(body.destination);
    if (typeof destination === 'string') return bad(c, destination);

    // Guests can replay a walk in seconds: the trip starts in the past, so the points can carry
    // realistic times and are scored by the normal rules.
    const simulated = body.simulate !== undefined && body.simulate !== null;
    let simulateSec = 0;
    if (simulated) {
      if (!c.get('isGuest')) return c.json({ error: { code: 'simulate_guest_only', message: 'Simulated trips are only available in the demo.' } }, 403);
      const sec = isObj(body.simulate) ? body.simulate.duration_sec : undefined;
      if (demo) return bad(c, 'a photo trip cannot be simulated');
      if (typeof sec !== 'number' || !(sec >= C.SIMULATE_MIN_SEC && sec <= C.SIMULATE_MAX_SEC)) {
        return bad(c, `simulate.duration_sec must be a number from ${C.SIMULATE_MIN_SEC} to ${C.SIMULATE_MAX_SEC}`);
      }
      simulateSec = sec;
    }

    let startedAt = new Date(Date.now() - simulateSec * 1000).toISOString();
    if (body.started_at !== undefined) {
      if (!ALLOW_BACKDATED) return bad(c, 'started_at is not accepted (the server sets it)');
      const t = typeof body.started_at === 'string' ? Date.parse(body.started_at) : NaN;
      if (!Number.isFinite(t) || t > Date.now()) return bad(c, 'started_at must be a past ISO 8601 time');
      startedAt = new Date(t).toISOString();
    }

    const starts = c.get('isGuest') ? guestStarts : userStarts;
    const wait = body.started_at === undefined ? starts.check(String(userId)) : 0; // backdated trips are tests
    if (wait) {
      c.header('Retry-After', String(wait));
      return c.json({ error: { code: 'rate_limited', message: 'Too many trips started. Take a break and try again later.' }, retry_after_sec: wait }, 429);
    }
    if (c.get('isGuest') && (db.prepare('SELECT COUNT(*) AS n FROM trips WHERE user_id = ?').get(userId) as { n: number }).n >= GUEST_MAX_TRIPS) return demoFull(c);

    // Check and insert in one statement, so two quick taps can't start two trips.
    const { changes, lastInsertRowid } = db
      .prepare(
        `INSERT INTO trips (user_id, mode, status, started_at, demo, demo_destination, demo_distance, dest_name, dest_lat, dest_lng, simulated)
         SELECT ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM trips WHERE user_id = ? AND status = 'active')`,
      )
      .run(
        userId, body.mode, startedAt, demo ? 1 : 0, demo ? body.demo_destination : null, demo ? distance : null,
        destination?.name ?? null, destination?.lat ?? null, destination?.lng ?? null, simulated ? 1 : 0, userId,
      );
    if (changes === 0) {
      const active = db.prepare("SELECT id FROM trips WHERE user_id = ? AND status = 'active'").get(userId) as { id: number } | undefined;
      return c.json({ error: { code: 'trip_already_active', message: 'Finish the active trip first' }, active_trip_id: active?.id ?? null }, 409);
    }
    starts.take(String(userId));
    return c.json({ id: Number(lastInsertRowid), mode: body.mode, status: 'active', started_at: startedAt, server_now: new Date().toISOString(), destination, simulated, demo, demo_destination: demo ? body.demo_destination : null }, 201);
  });

  // Add a batch of GPS points. Malformed points fail the request (400); points
  // outside the trip's time window are skipped and counted as `rejected`. Points already
  // stored (a retry after a lost response) count as accepted but are not stored twice.
  r.post('/trips/:id/points', async (c) => {
    const tripId = idParam(c);
    if (tripId === null) return notFound(c, c.req.param('id'));
    const userId = c.get('userId');
    const loadTrip = () =>
      db.prepare('SELECT status, started_at, demo, dest_name, dest_lat, dest_lng, arrived_at FROM trips WHERE id = ? AND user_id = ?').get(tripId, userId) as
        | ({ status: string; started_at: string; demo: number; arrived_at: string | null } & DestinationColumns)
        | undefined;
    const trip = loadTrip();
    const notActive = () => c.json({ error: { code: 'trip_not_active', message: `Trip ${tripId} is already finished` } }, 409);
    if (!trip) return notFound(c, tripId);
    if (trip.demo) return bad(c, 'Demo trips use photo evidence, not GPS samples.');
    if (trip.status !== 'active') return notActive();

    const body = await jsonBody(c);
    if (!isObj(body) || !Array.isArray(body.points) || body.points.length === 0) return bad(c, 'points must be a non-empty array');
    if (body.points.length > C.MAX_POINTS_PER_BATCH) return bad(c, `at most ${C.MAX_POINTS_PER_BATCH} points per request`);

    const parsed: { lat: number; lng: number; accuracy: number | null; t: number }[] = [];
    for (const [i, p] of body.points.entries()) {
      if (!isObj(p)) return bad(c, `points[${i}] must be an object`);
      const { lat, lng, accuracy, timestamp } = p;
      if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) return bad(c, `points[${i}].lat must be a number between -90 and 90`);
      if (typeof lng !== 'number' || !Number.isFinite(lng) || lng < -180 || lng > 180) return bad(c, `points[${i}].lng must be a number between -180 and 180`);
      if (accuracy !== undefined && accuracy !== null && (typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy < 0)) {
        return bad(c, `points[${i}].accuracy must be a non-negative number or null`);
      }
      const t = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
      if (!Number.isFinite(t)) return bad(c, `points[${i}].timestamp must be an ISO 8601 time`);
      parsed.push({ lat, lng, accuracy: (accuracy as number | null | undefined) ?? null, t });
    }

    const slackMs = C.CLOCK_SLACK_SEC * 1000;
    const earliest = Date.parse(trip.started_at) - slackMs;
    const latest = Date.now() + slackMs;
    const inWindow = parsed.filter((p) => p.t >= earliest && p.t <= latest).map((p) => ({ ...p, timestamp: new Date(p.t).toISOString() }));
    const times = inWindow.map((p) => p.timestamp).sort();
    const usable = (p: { accuracy: number | null }) => p.accuracy !== null && p.accuracy <= C.MAX_ACCURACY_M;
    const destination = destinationOf(trip);

    const saved = db.transaction(() => {
      // Again, now that the body has been read: the trip may have been finished meanwhile.
      const current = loadTrip();
      if (current?.status !== 'active') return null;

      const key = (p: { lat: number; lng: number; timestamp: string }) => `${p.timestamp}|${p.lat}|${p.lng}`;
      const seen = new Set<string>();
      if (times.length) {
        const already = db.prepare('SELECT lat, lng, timestamp FROM trip_points WHERE trip_id = ? AND timestamp BETWEEN ? AND ?').all(tripId, times[0], times[times.length - 1]);
        for (const p of already as { lat: number; lng: number; timestamp: string }[]) seen.add(key(p));
      }
      const fresh = inWindow.filter((p) => !seen.has(key(p)) && seen.add(key(p)));

      if (c.get('isGuest') && (db.prepare('SELECT COUNT(*) AS n FROM trip_points').get() as { n: number }).n + fresh.length > GUEST_MAX_POINTS) return 'full' as const;

      const { n: stored } = db.prepare('SELECT COUNT(*) AS n FROM trip_points WHERE trip_id = ?').get(tripId) as { n: number };
      const toStore = fresh.slice(0, Math.max(0, C.MAX_POINTS_PER_TRIP - stored));
      // One statement for the whole batch: each write is a network round trip on the hosted database.
      if (toStore.length) {
        db.prepare(`INSERT INTO trip_points (trip_id, lat, lng, accuracy, timestamp) VALUES ${toStore.map(() => '(?, ?, ?, ?, ?)').join(', ')}`).run(
          ...toStore.flatMap((p) => [tripId, p.lat, p.lng, p.accuracy, p.timestamp]),
        );
      }

      // Arrival is decided here, from the points, never by the client. Stored once.
      let arrived = current.arrived_at !== null;
      let remainingM: number | null = null;
      if (destination) {
        const distM = (p: { lat: number; lng: number }) => haversineM([p.lat, p.lng], [destination.lat, destination.lng]);
        const there = arrived ? undefined : inWindow.filter((p) => usable(p) && distM(p) <= C.ARRIVAL_RADIUS_M).sort((a, b) => a.t - b.t)[0];
        if (there) {
          db.prepare('UPDATE trips SET arrived_at = ? WHERE id = ? AND arrived_at IS NULL').run(there.timestamp, tripId);
          arrived = true;
        }
        const newest = db.prepare('SELECT lat, lng FROM trip_points WHERE trip_id = ? AND accuracy <= ? ORDER BY timestamp DESC, id DESC LIMIT 1').get(tripId, C.MAX_ACCURACY_M) as { lat: number; lng: number } | undefined;
        if (newest) remainingM = Math.round(distM(newest));
      }
      return { accepted: inWindow.length - (fresh.length - toStore.length), total: stored + toStore.length, arrived, remainingM };
    })();
    if (!saved) return notActive();
    if (saved === 'full') return demoFull(c);

    return c.json({
      trip_id: tripId,
      accepted: saved.accepted,
      rejected: parsed.length - saved.accepted,
      total_points: saved.total,
      arrived: saved.arrived,
      remaining_m: saved.remainingM,
      server_now: new Date().toISOString(), // lets the app correct a phone clock that is off
    });
  });

  // Finish and score.
  r.post('/trips/:id/finish', (c) => {
    const tripId = idParam(c);
    if (tripId === null) return notFound(c, c.req.param('id'));
    const demo=db.prepare('SELECT demo FROM trips WHERE id=? AND user_id=?').get(tripId,c.get('userId')) as {demo:number}|undefined;
    if(demo?.demo){const result=finishDemoTrip(db,c.get('userId'),tripId);if('error' in result)return c.json({error:result.error,...('result' in result?{result:result.result}:{})},result.status);return c.json(result)}
    // Normally the trip ends now. In test mode (backdated trips) it ends at its last point.
    const endedAt = (points: { timestamp: string }[]) => {
      const now = new Date().toISOString();
      const last = ALLOW_BACKDATED ? points[points.length - 1]?.timestamp : undefined;
      return last && last < now ? last : now;
    };

    const result = finishTrip(db, c.get('userId'), tripId, endedAt);
    // A repeat finish never pays again, but hands back the first response in case it got lost.
    if ('code' in result) return c.json({ error: { code: result.code, message: result.message }, ...(result.status === 409 ? { result: result.result ?? null } : {}) }, result.status);
    return c.json(result);
  });

  // My trips, newest first.
  r.get('/trips', (c) => {
    const raw = c.req.query('limit');
    const limit = raw === undefined ? 20 : Number(raw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return bad(c, 'limit must be an integer from 1 to 100');
    const rows = db.prepare(`SELECT ${TRIP_COLUMNS} FROM trips WHERE user_id = ? ORDER BY started_at DESC, id DESC LIMIT ?`).all(c.get('userId'), limit) as TripRow[];
    return c.json({ trips: rows.map(tripJson) });
  });

  // One trip with its GPS path.
  r.get('/trips/:id', (c) => {
    const tripId = idParam(c);
    if (tripId === null) return notFound(c, c.req.param('id'));
    const trip = db.prepare(`SELECT ${TRIP_COLUMNS} FROM trips WHERE id = ? AND user_id = ?`).get(tripId, c.get('userId')) as TripRow | undefined;
    if (!trip) return notFound(c, tripId);
    const points = db.prepare('SELECT lat, lng, accuracy, timestamp FROM trip_points WHERE trip_id = ? ORDER BY timestamp, id').all(tripId);
    const evidence=db.prepare('SELECT submitted_at FROM trip_evidence WHERE trip_id=?').get(tripId);
    return c.json({ ...tripJson(trip), points,evidence_status:evidence?'submitted':'none' });
  });

  return r;
}

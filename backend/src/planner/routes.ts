// Trip options, computed in code. Every number the planner returns comes from here.
//
//   walk / bike: the street route that is also drawn (street.ts), at a fixed speed;
//                straight line x detour factor when no street route is available
//   transit:     direct GRT routes only. A stop near each end, on the same route
//                shape, in the right order. Ride length is measured along the shape,
//                and the drawn path is that part of the shape plus the walks at each end.
//                Next bus: live trip-updates prediction, else an estimate from live
//                vehicle positions, else unknown (a default wait is assumed).
//   points:      the real scoring formula (scoring/apply.ts) with confidence 1.0,
//                the user's trust multiplier and what's left of today's cap.

import { haversineKm, haversineM, bearingDeg, type LatLng } from '../geo.js';
import { capToDaily, tripPoints } from '../scoring/apply.js';
import type { Mode } from '../scoring/config.js';
import type { UserStatus } from '../status.js';
import { getLiveVehicles, type LiveResult } from '../transit/liveVehicles.js';
import { getStaticFeeds, onStaticReload, type Stop } from '../transit/staticGtfs.js';
import { getArrivals, type ArrivalIndex } from '../transit/tripUpdates.js';
import * as P from './config.js';
import type { Origin, Place } from './places.js';
import { estimateRoute, streetRoute, type RouteSource, type StreetRoute } from './street.js';

export type PlanMode = 'walk' | 'bike' | 'transit';
export const PLAN_MODES: readonly PlanMode[] = ['walk', 'bike', 'transit'];

export type NextBus = {
  route: string;
  headsign: string | null;
  stop_name: string;
  stop_code: string | null;
  minutes: number;
  arrives_at: string;
  source: 'live' | 'estimate';
};

export type PlanOption = {
  mode: PlanMode;
  minutes: number;
  km: number;
  /** The km that earn the points: the whole trip. */
  points_km: number;
  /** Transit only: the part of points_km walked to and from the bus, paid at the walking rate. */
  walk_km?: number;
  points_estimate: number;
  /** True when today's daily cap cuts the estimate. */
  points_capped: boolean;
  eco_note: string;
  steps: string[];
  next_bus: NextBus | null;
  /** The line to draw, from the exact start to the exact destination. */
  path: LatLng[];
  /** "street": measured along streets (transit: along the GRT route). "estimate": some of it is a straight line. */
  source: RouteSource;
};

const round1 = (n: number) => Math.round(n * 10) / 10;
const minutesAt = (km: number, kmh: number) => (km / kmh) * 60;

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const compass = (a: LatLng, b: LatLng) => COMPASS[Math.round(bearingDeg(a, b) / 45) % 8]!;
/** GRT headsigns repeat the route number ("301 Fairway"): show just "Fairway". */
const towardName = (route: string, headsign: string | null) => (headsign?.startsWith(`${route} `) ? headsign.slice(route.length + 1) : headsign);
const distText = (km: number) => (km < 1 ? `${Math.max(50, Math.round((km * 1000) / 50) * 50)} m` : `${round1(km)} km`);

export function pointsEstimate(mode: Mode, km: number, status: UserStatus, walkKm = 0) {
  const raw = tripPoints(km, mode, 1.0, status.trust_multiplier, walkKm);
  const points = capToDaily(raw, status.points_today);
  return { points_estimate: points, points_capped: points < raw };
}

function ecoNote(mode: PlanMode, km: number): string {
  const kg = round1(km * P.CAR_KG_CO2_PER_KM);
  const saved = kg >= 0.1 ? `Saves about ${kg} kg of CO2 compared with driving.` : 'Zero tailpipe emissions.';
  if (mode === 'walk') return `${saved} Walking also counts toward your club's weekly steps.`;
  if (mode === 'bike') return `${saved} No emissions at all on a bike.`;
  return `${saved} A shared bus ride is far greener than driving alone.`;
}

// --- Route shapes, indexed once per static GTFS load -----------------------------

type ShapeInfo = {
  feed: number;
  shape_id: string;
  route_id: string;
  route_name: string;
  headsign: string | null;
  pts: LatLng[];
  /** Cumulative km at each point. */
  cum: number[];
};

let shapeIndex: ShapeInfo[] | null = null;
onStaticReload(() => (shapeIndex = null));

function shapes(): ShapeInfo[] {
  if (shapeIndex) return shapeIndex;
  const out: ShapeInfo[] = [];
  getStaticFeeds().forEach((feed, i) => {
    if (!feed) return;
    const seen = new Set<string>();
    for (const t of feed.trips.values()) {
      if (!t.shape_id || seen.has(t.shape_id)) continue;
      const pts = feed.shapes.get(t.shape_id);
      if (!pts || pts.length < 2) continue;
      seen.add(t.shape_id);
      const route = feed.routes.get(t.route_id);
      const cum = [0];
      for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1]! + haversineKm(pts[k - 1]!, pts[k]!));
      out.push({ feed: i, shape_id: t.shape_id, route_id: t.route_id, route_name: route?.short_name ?? route?.long_name ?? t.route_id, headsign: t.headsign, pts, cum });
    }
  });
  shapeIndex = out;
  return out;
}

type OnShape = { distM: number; alongKm: number };

/** Nearest position on the shape: distance to it (m) and how far along the shape (km). */
function project(s: ShapeInfo, p: LatLng): OnShape {
  let best: OnShape = { distM: Infinity, alongKm: 0 };
  eachSegment(s, p, (x) => {
    if (x.distM < best.distM) best = x;
  });
  return best;
}

/** Every time the shape passes within `maxM` of the point (loops and out-and-back routes pass twice). */
function passes(s: ShapeInfo, p: LatLng, maxM: number): OnShape[] {
  const out: OnShape[] = [];
  let current: OnShape | null = null;
  eachSegment(s, p, (x) => {
    if (x.distM > maxM) current = null;
    else if (!current) out.push((current = { ...x }));
    else if (x.distM < current.distM) Object.assign(current, x);
  });
  return out;
}

function eachSegment(s: ShapeInfo, p: LatLng, visit: (x: OnShape) => void) {
  const kx = 111_320 * Math.cos((p[0] * Math.PI) / 180), ky = 110_574;
  for (let k = 1; k < s.pts.length; k++) {
    const a = s.pts[k - 1]!, b = s.pts[k]!;
    const ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * ky;
    const bx = (b[1] - p[1]) * kx, by = (b[0] - p[0]) * ky;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2));
    visit({ distM: Math.hypot(ax + t * dx, ay + t * dy), alongKm: s.cum[k - 1]! + t * (s.cum[k]! - s.cum[k - 1]!) });
  }
}

/** The part of the shape between two distances along it. */
function sliceShape(s: ShapeInfo, fromKm: number, toKm: number): LatLng[] {
  const at = (km: number): LatLng => {
    let k = s.cum.findIndex((c) => c >= km);
    if (k <= 0) k = k < 0 ? s.cum.length - 1 : 1;
    const a = s.pts[k - 1]!, b = s.pts[k]!, len = s.cum[k]! - s.cum[k - 1]!;
    const t = len > 0 ? Math.min(1, Math.max(0, (km - s.cum[k - 1]!) / len)) : 0;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  return [at(fromKm), ...s.pts.filter((_, k) => s.cum[k]! > fromKm && s.cum[k]! < toKm), at(toKm)];
}

const samePoint = (a: LatLng, b: LatLng) => a[0] === b[0] && a[1] === b[1];
/** Pieces joined into one line, rounded to about 0.1 m, without repeated points. */
function joinPath(...pieces: LatLng[][]): LatLng[] {
  const out: LatLng[] = [];
  for (const [lat, lng] of pieces.flat()) {
    const p: LatLng = [Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6];
    if (!out.length || !samePoint(out[out.length - 1]!, p)) out.push(p);
  }
  return out;
}

function stopsNear(at: LatLng, radiusM: number): { stop: Stop; feed: number; m: number }[] {
  return getStaticFeeds()
    .flatMap((f, feed) => (f?.stops ?? []).map((stop) => ({ stop, feed, m: haversineM(at, [stop.lat, stop.lng]) })))
    .filter((x) => x.m <= radiusM);
}

type TransitCandidate = {
  shape: ShapeInfo;
  board: Stop;
  alight: Stop;
  walkToKm: number;
  walkFromKm: number;
  rideKm: number;
  boardAlongKm: number;
};

export function transitCandidates(origin: LatLng, dest: LatLng): TransitCandidate[] {
  const near1 = stopsNear(origin, P.STOP_SEARCH_M);
  const near2 = stopsNear(dest, P.STOP_SEARCH_M);
  if (!near1.length || !near2.length) return [];

  const best = new Map<string, TransitCandidate & { score: number }>();
  for (const s of shapes()) {
    // Only stops from the route's own feed (a bus platform next to the ION track isn't an ION stop).
    const on1 = near1.filter((x) => x.feed === s.feed).flatMap((x) => passes(s, [x.stop.lat, x.stop.lng], P.STOP_ON_SHAPE_M).map((pr) => ({ ...x, pr })));
    if (!on1.length) continue;
    const on2 = near2.filter((x) => x.feed === s.feed).flatMap((x) => passes(s, [x.stop.lat, x.stop.lng], P.STOP_ON_SHAPE_M).map((pr) => ({ ...x, pr })));
    for (const a of on1) {
      for (const b of on2) {
        const rideKm = b.pr.alongKm - a.pr.alongKm;
        // The bus reached this stop earlier on the way: nobody rides past it and round again.
        if (on2.some((x) => x.stop.id === b.stop.id && x.pr.alongKm > a.pr.alongKm && x.pr.alongKm < b.pr.alongKm)) continue;
        if (rideKm < P.MIN_RIDE_KM) continue; // wrong direction, or not worth it
        const walkToKm = (a.m / 1000) * P.DETOUR.walk;
        const walkFromKm = (b.m / 1000) * P.DETOUR.walk;
        const score = minutesAt(walkToKm + walkFromKm, P.SPEED_KMH.walk) + minutesAt(rideKm, P.SPEED_KMH.bus);
        // One candidate per route + direction + boarding stop: the fastest. Keeping each
        // boarding stop lets one with live arrivals win over a nearer one without.
        const key = `${s.route_id}|${s.headsign ?? ''}|${a.stop.id}`;
        const prev = best.get(key);
        if (!prev || score < prev.score) best.set(key, { shape: s, board: a.stop, alight: b.stop, walkToKm, walkFromKm, rideKm, boardAlongKm: a.pr.alongKm, score });
      }
    }
  }
  return [...best.values()].sort((x, y) => x.score - y.score).slice(0, P.MAX_TRANSIT_CANDIDATES);
}

function nextBus(c: TransitCandidate, walkMin: number, arrivals: ArrivalIndex, live: LiveResult | null, now: number): NextBus | null {
  const earliest = now + walkMin * 60_000;
  const latest = now + P.MAX_WAIT_MIN * 60_000;
  const trips = getStaticFeeds()[c.shape.feed]?.trips;
  const base = { route: c.shape.route_name, headsign: towardName(c.shape.route_name, c.shape.headsign), stop_name: c.board.name, stop_code: c.board.code };

  const predicted = (arrivals.byStop.get(c.board.id) ?? []).find((a) => {
    if (a.at_ms < earliest || a.at_ms > latest) return false;
    const trip = trips?.get(a.trip_id);
    return trip ? trip.shape_id === c.shape.shape_id || (trip.route_id === c.shape.route_id && trip.headsign === c.shape.headsign) : a.route_id === c.shape.route_id;
  });
  if (predicted) {
    return { ...base, minutes: Math.max(0, Math.round((predicted.at_ms - now) / 60_000)), arrives_at: new Date(predicted.at_ms).toISOString(), source: 'live' };
  }

  // Estimate from live vehicle positions (never from the fake buses).
  if (live?.source === 'live') {
    let bestMin = Infinity;
    for (const v of live.vehicles) {
      if (v.route_id !== c.shape.route_id || (v.headsign && c.shape.headsign && v.headsign !== c.shape.headsign)) continue;
      const pr = project(c.shape, [v.lat, v.lng]);
      if (pr.distM > 150 || pr.alongKm > c.boardAlongKm) continue;
      const eta = minutesAt(c.boardAlongKm - pr.alongKm, P.SPEED_KMH.bus);
      if (eta >= walkMin && eta < bestMin && eta <= P.MAX_WAIT_MIN) bestMin = eta;
    }
    if (Number.isFinite(bestMin)) {
      const at = now + bestMin * 60_000;
      return { ...base, minutes: Math.round(bestMin), arrives_at: new Date(at).toISOString(), source: 'estimate' };
    }
  }
  return null;
}

export type LiveData = { arrivals: ArrivalIndex; vehicles: LiveResult | null };

/** Fetch live data within `timeoutMs` (whatever isn't ready in time is treated as missing). */
export async function liveData(timeoutMs: number): Promise<LiveData> {
  const timeout = <T>(p: Promise<T>, fallback: T) => Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), Math.max(0, timeoutMs)).unref())]);
  const [arrivals, vehicles] = await Promise.all([
    timeout(getArrivals(), { ok: false, byStop: new Map() } as ArrivalIndex),
    timeout(getLiveVehicles().catch(() => null), null),
  ]);
  return { arrivals, vehicles };
}

type Links = { to: StreetRoute; from: StreetRoute };
const stopAt = (s: Stop): LatLng => [s.lat, s.lng];

/** One transit candidate with its walks at each end, or null when no bus is coming. */
function transitOption(c: TransitCandidate, links: Links, origin: Origin, place: Place, status: UserStatus, live: LiveData, now: number): PlanOption | null {
  const walkToMin = minutesAt(links.to.km, P.SPEED_KMH.walk);
  const bus = nextBus(c, walkToMin, live.arrivals, live.vehicles, now);
  // With working live predictions, a route with no bus in the next hour isn't running now (e.g. night-only routes).
  if (!bus && live.arrivals.ok) return null;
  const startRideMin = bus ? Math.max(walkToMin, bus.minutes) : walkToMin + P.DEFAULT_WAIT_MIN;
  const minutes = Math.max(1, Math.round(startRideMin + minutesAt(c.rideKm, P.SPEED_KMH.bus) + minutesAt(links.from.km, P.SPEED_KMH.walk)));
  const totalKm = round1(links.to.km + c.rideKm + links.from.km), walkKm = round1(links.to.km + links.from.km);
  const stop = (s: Stop) => `${s.name}${s.code ? ` (stop ${s.code})` : ''}`;
  const headsign = towardName(c.shape.route_name, c.shape.headsign);
  const toward = headsign ? ` toward ${headsign}` : '';
  // A stop right at the door has a straight link on purpose, not for want of a route.
  const measured = (r: StreetRoute, a: LatLng, b: LatLng) => r.source === 'street' || haversineM(a, b) < P.STREET_MIN_M;
  return {
    mode: 'transit',
    minutes,
    km: totalKm,
    points_km: totalKm,
    walk_km: walkKm,
    ...pointsEstimate('transit', totalKm, status, walkKm),
    eco_note: ecoNote('transit', c.rideKm),
    steps: [
      `Walk about ${distText(links.to.km)} to ${stop(c.board)}.`,
      `Take route ${c.shape.route_name}${toward}${bus ? ` (next one in about ${bus.minutes} min)` : ''}.`,
      `Ride about ${distText(c.rideKm)} and get off at ${stop(c.alight)}.`,
      `Walk about ${distText(links.from.km)} to ${place.safe_name}.`,
    ],
    next_bus: bus,
    path: joinPath(links.to.path, sliceShape(c.shape, c.boardAlongKm, c.boardAlongKm + c.rideKm), links.from.path),
    source: measured(links.to, origin.at, stopAt(c.board)) && measured(links.from, stopAt(c.alight), place.at) ? 'street' : 'estimate',
  };
}

/**
 * The fastest direct bus. Candidates are compared with estimated walks first; the best
 * ones then get real walking routes, because a stop that looks close can be a long way
 * round (an expressway or the river in between).
 */
async function bestTransit(origin: Origin, place: Place, status: UserStatus, live: LiveData, now: number, left: () => number): Promise<PlanOption | null> {
  const rough = transitCandidates(origin.at, place.at)
    .map((c) => {
      const links: Links = { to: estimateRoute('walk', origin.at, stopAt(c.board)), from: estimateRoute('walk', stopAt(c.alight), place.at) };
      return { c, option: transitOption(c, links, origin, place, status, live, now) };
    })
    .filter((x): x is { c: TransitCandidate; option: PlanOption } => !!x.option)
    .sort((a, b) => a.option.minutes - b.option.minutes);

  let best: PlanOption | null = null;
  for (const { c, option } of rough.slice(0, P.MAX_TRANSIT_REFINED)) {
    if (best && best.minutes <= option.minutes + P.TRANSIT_REFINE_SLACK_MIN) break; // the next one is no better
    const [to, from] = await Promise.all([streetRoute('walk', origin.at, stopAt(c.board), left()), streetRoute('walk', stopAt(c.alight), place.at, left())]);
    const real = transitOption(c, { to, from }, origin, place, status, live, now);
    if (real && (!best || real.minutes < best.minutes)) best = real;
  }
  return best;
}

/**
 * All options from origin to the place, fastest first. Never throws. `deadline`: street
 * routes not ready by then are replaced by estimates.
 */
export async function computeOptions(origin: Origin, place: Place, status: UserStatus, live: LiveData, deadline: number, now = Date.now()): Promise<PlanOption[]> {
  const straight = haversineKm(origin.at, place.at);
  const dir = compass(origin.at, place.at);
  const until = Math.min(deadline, now + P.STREET_OPTIONS_BUDGET_MS);
  const left = () => until - Date.now();

  const option = (mode: 'walk' | 'bike', r: StreetRoute): PlanOption => ({
    mode,
    minutes: r.minutes,
    km: round1(r.km),
    points_km: round1(r.km),
    ...pointsEstimate(mode, round1(r.km), status),
    eco_note: ecoNote(mode, r.km),
    steps: [`${mode === 'walk' ? 'Walk' : 'Ride'} ${dir} about ${distText(r.km)} to ${place.safe_name}.`],
    next_bus: null,
    path: r.path,
    source: r.source,
  });
  // The street route can be shorter than the estimate, so only the straight line rules a mode out early.
  const route = (mode: 'walk' | 'bike', maxKm: number) => (straight <= maxKm ? streetRoute(mode, origin.at, place.at, left()) : null);

  const near = straight < P.WALK_ONLY_BELOW_KM;
  const [walk, firstBike, transit] = await Promise.all([
    route('walk', P.WALK_MAX_KM),
    near ? null : route('bike', P.BIKE_MAX_KM),
    near
      ? null
      : bestTransit(origin, place, status, live, now, left).catch((err) => {
          console.warn(`[planner] transit option failed: ${(err as Error).message}`);
          return null;
        }),
  ]);
  // Close as the crow flies, but a long way round on foot: offer the bike too.
  const bike = near && walk && walk.km >= P.WALK_ONLY_BELOW_KM * 2 ? await route('bike', P.BIKE_MAX_KM) : firstBike;

  const options: PlanOption[] = [];
  if (walk && walk.km <= P.WALK_MAX_KM) options.push(option('walk', walk));
  if (bike && bike.km <= P.BIKE_MAX_KM) options.push(option('bike', bike));
  if (transit) options.push(transit);
  return options.sort((a, b) => a.minutes - b.minutes);
}

/** The computed recommendation (used when Gemini isn't). */
export function computedRecommendation(options: PlanOption[]): PlanMode | null {
  const has = (m: PlanMode) => options.find((o) => o.mode === m);
  const walk = has('walk'), bike = has('bike'), transit = has('transit');
  if (walk && walk.km <= P.WALK_RECOMMEND_MAX_KM) return 'walk';
  if (bike && bike.km <= P.BIKE_RECOMMEND_MAX_KM) return 'bike';
  if (transit) return 'transit';
  if (bike) return 'bike';
  return options[0]?.mode ?? null;
}

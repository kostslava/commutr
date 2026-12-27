// Walking and cycling routes along real streets and paths, from the free public
// Valhalla server run by FOSSGIS (OpenStreetMap data).
//
// Only two coordinates (rounded to about 1 m) and the mode are sent: no user, no names.
// Never throws: when the server is down, slow, busy or gives an unusable answer, the
// result is a straight-line estimate marked source "estimate".
//
// Kind to the public server: finished routes are kept in memory, the same request in
// flight is sent once, the whole backend shares one rate ceiling, and after repeated
// failures it is left alone for a short while.

import { haversineKm, haversineM, type LatLng } from '../geo.js';
import * as P from './config.js';

export type StreetMode = 'walk' | 'bike';
export type RouteSource = 'street' | 'estimate';
export type StreetRoute = { km: number; minutes: number; path: LatLng[]; source: RouteSource };

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;
const point = (p: LatLng): LatLng => [round(p[0], 6), round(p[1], 6)];
const minutesFor = (mode: StreetMode, km: number) => Math.max(1, Math.round((km / P.SPEED_KMH[mode]) * 60));

export function pathKm(path: readonly LatLng[]): number {
  let km = 0;
  for (let i = 1; i < path.length; i++) km += haversineKm(path[i - 1]!, path[i]!);
  return km;
}

/** Straight line, with the length and time scaled up the way real streets usually are. */
export function estimateRoute(mode: StreetMode, from: LatLng, to: LatLng): StreetRoute {
  const km = haversineKm(from, to) * P.DETOUR[mode];
  return { km, minutes: minutesFor(mode, km), path: [point(from), point(to)], source: 'estimate' };
}

/** Google's polyline format with 6 decimals, as Valhalla sends it. Null when it is broken. */
export function decodePolyline6(encoded: string): LatLng[] | null {
  const out: LatLng[] = [];
  let i = 0, lat = 0, lng = 0;
  const next = (): number | null => {
    let shift = 0, value = 0, byte: number;
    do {
      if (i >= encoded.length || shift > 30) return null;
      byte = encoded.charCodeAt(i++) - 63;
      if (byte < 0 || byte > 63) return null;
      value |= (byte & 31) << shift;
      shift += 5;
    } while (byte >= 32);
    return value & 1 ? ~(value >> 1) : value >> 1;
  };
  while (i < encoded.length) {
    const dLat = next(), dLng = next();
    if (dLat === null || dLng === null) return null;
    lat += dLat;
    lng += dLng;
    out.push([lat / 1e6, lng / 1e6]);
  }
  return out;
}

/** The street part of the answer, or null when it can't be this trip. */
export function readRoute(body: unknown, from: LatLng, to: LatLng): LatLng[] | null {
  const trip = (body as { trip?: { legs?: { shape?: unknown }[]; summary?: { length?: unknown } } } | null)?.trip;
  const shape = trip?.legs?.length === 1 ? trip.legs[0]?.shape : undefined;
  const length = trip?.summary?.length;
  if (typeof shape !== 'string' || typeof length !== 'number' || !Number.isFinite(length)) return null;
  const path = decodePolyline6(shape);
  if (!path || path.length < 2) return null;
  // Both ends must be next to the points asked for.
  if (haversineM(path[0]!, from) > P.STREET_MAX_SNAP_M || haversineM(path[path.length - 1]!, to) > P.STREET_MAX_SNAP_M) return null;
  // The line and the stated length must agree, and the detour must be believable.
  const km = pathKm(path), straight = haversineKm(from, to);
  if (Math.abs(km - length) > 0.05 + length * 0.1) return null;
  if (km > straight * P.STREET_MAX_DETOUR + P.STREET_EXTRA_DETOUR_KM) return null;
  return path;
}

/** Add the real start and end, so the drawn line meets both pins. */
function joinEnds(path: LatLng[], from: LatLng, to: LatLng): LatLng[] {
  const out = path.map(point);
  if (haversineM(out[0]!, from) > 1) out.unshift(point(from));
  else out[0] = point(from);
  if (haversineM(out[out.length - 1]!, to) > 1) out.push(point(to));
  else out[out.length - 1] = point(to);
  return out;
}

// --- Cache, shared requests, rate ceiling ------------------------------------------

type Entry = { until: number; path: LatLng[] | null };
const cache = new Map<string, Entry>();
const inFlight = new Map<string, Promise<LatLng[] | null>>();

let tokens = P.STREET_BURST;
let refilledAt = Date.now();
let failures = 0;
let restUntil = 0;

function remember(key: string, path: LatLng[] | null) {
  cache.delete(key);
  cache.set(key, { path, until: Date.now() + (path ? P.STREET_CACHE_MS : P.STREET_NO_ROUTE_CACHE_MS) });
  while (cache.size > P.STREET_CACHE_MAX) cache.delete(cache.keys().next().value!);
}

/** Book a request. Returns the wait in ms, or null when the queue is too long. */
function bookSlot(): number | null {
  const now = Date.now();
  tokens = Math.min(P.STREET_BURST, tokens + ((now - refilledAt) / 1000) * P.STREET_PER_SECOND);
  refilledAt = now;
  const wait = tokens >= 1 ? 0 : ((1 - tokens) / P.STREET_PER_SECOND) * 1000;
  if (wait > P.STREET_MAX_QUEUE_MS) return null;
  tokens -= 1;
  return wait;
}

async function request(base: string, key: string, mode: StreetMode, from: LatLng, to: LatLng): Promise<LatLng[] | null> {
  const wait = bookSlot();
  if (wait === null) return null; // busy: not remembered, the next request may get through
  if (wait) await new Promise((r) => setTimeout(r, wait));
  try {
    const res = await fetch(new URL('/route', base), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': P.VALHALLA_CLIENT_ID, 'X-Client-Id': P.VALHALLA_CLIENT_ID },
      body: JSON.stringify({
        locations: [from, to].map(([lat, lon]) => ({ lat, lon })),
        costing: mode === 'walk' ? 'pedestrian' : 'bicycle',
        ...(mode === 'bike' ? { costing_options: { bicycle: { bicycle_type: 'Hybrid', use_roads: 0.3 } } } : {}),
        directions_type: 'none',
        units: 'kilometers',
      }),
      signal: AbortSignal.timeout(P.STREET_TIMEOUT_MS),
    });
    // 400 = "no route between these points": the server is fine.
    if (!res.ok && res.status !== 400) throw new Error(`HTTP ${res.status}`);
    const path = res.ok ? readRoute(await res.json(), from, to) : null;
    failures = 0;
    remember(key, path);
    return path;
  } catch (err) {
    if (++failures >= P.STREET_FAILURES_BEFORE_REST) restUntil = Date.now() + P.STREET_REST_MS;
    console.warn(`[planner] street route failed: ${(err as Error).name === 'TimeoutError' ? 'timed out' : (err as Error).message}`);
    return null;
  }
}

/** The street route from `from` to `to`, waiting at most `timeoutMs`; else an estimate. */
export async function streetRoute(mode: StreetMode, from: LatLng, to: LatLng, timeoutMs: number = P.STREET_TIMEOUT_MS): Promise<StreetRoute> {
  const base = P.valhallaBaseUrl();
  const estimate = () => estimateRoute(mode, from, to);
  // A few steps: nothing to route.
  if (haversineM(from, to) < P.STREET_MIN_M || base === 'off') return estimate();

  const r5 = (p: LatLng): LatLng => [round(p[0], 5), round(p[1], 5)];
  const a = r5(from), b = r5(to);
  const key = `${mode}|${a.join()}|${b.join()}`;
  let path: LatLng[] | null;
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) {
    cache.delete(key); // re-insert: least recently used goes first
    cache.set(key, hit);
    path = hit.path;
  } else {
    let pending = inFlight.get(key);
    if (!pending) {
      if (timeoutMs <= 0 || Date.now() < restUntil) return estimate();
      pending = request(base, key, mode, a, b).finally(() => inFlight.delete(key));
      inFlight.set(key, pending);
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), Math.max(0, timeoutMs))));
    path = await Promise.race([pending, late]);
    clearTimeout(timer);
  }
  if (!path) return estimate();
  const joined = joinEnds(path, from, to);
  const km = pathKm(joined);
  return { km, minutes: minutesFor(mode, km), path: joined, source: 'street' };
}

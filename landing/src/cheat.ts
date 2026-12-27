// Runs the backend's own scorer in the page, on made-up GPS tracks.
// Nothing is reimplemented: scoreTrip and every number come from backend/src/scoring.
import { scoreTrip, type GpsPoint } from '../../backend/src/scoring/score.ts';
import * as C from '../../backend/src/scoring/config.ts';
import { haversineKm, type LatLng } from '../../backend/src/geo.ts';
import city from './data/city.json';

export { C };
const walk = city.walk as LatLng[];
const cum = [0];
for (let i = 1; i < walk.length; i++) cum.push(cum[i - 1]! + haversineKm(walk[i - 1]!, walk[i]!));
export const routeKm = cum[cum.length - 1]!;

/** Position after `km` along the real walking route. */
export function at(km: number): LatLng {
  const d = Math.min(routeKm, Math.max(0, km));
  let i = 1;
  while (i < cum.length - 1 && cum[i]! < d) i++;
  const t = (d - cum[i - 1]!) / (cum[i]! - cum[i - 1]! || 1);
  const a = walk[i - 1]!, b = walk[i]!;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

// Small repeatable random numbers, so each scenario always looks the same.
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

type Id = 'honest' | 'drive' | 'teleport' | 'fake' | 'signal';
const T0 = Date.parse('2026-11-08T14:00:00Z');

function track(id: Id): GpsPoint[] {
  const r = rng(11);
  const out: GpsPoint[] = [];
  let t = 0, km = 0;
  const push = (acc: number) => {
    const [lat, lng] = at(km);
    out.push({ lat, lng, accuracy: acc, timestamp: new Date(T0 + t * 1000).toISOString() });
  };
  const go = (kmh: number, sec: number) => { t += sec; km += (kmh * sec) / 3600; };
  const acc = () => 5 + r() * 9;
  push(acc());
  if (id === 'honest') while (km < routeKm) { go(4.2 + r() * 1.7, 30); push(acc()); }
  if (id === 'drive') while (km < routeKm) { go(30 + r() * 22, 12); push(acc()); }
  if (id === 'teleport') {
    while (km < 1) { go(4.2 + r() * 1.7, 30); push(acc()); }
    km += 2; t += 20; push(acc());
    while (km < routeKm) { go(4.2 + r() * 1.7, 30); push(acc()); }
  }
  // Straight-line legs of equal length and time, the way a script would write them.
  if (id === 'fake') {
    const a = walk[0]!, b = walk[walk.length - 1]!;
    out.length = 0;
    for (let i = 0; i <= 80; i++) out.push({ lat: a[0] + ((b[0] - a[0]) * i) / 80, lng: a[1] + ((b[1] - a[1]) * i) / 80, accuracy: 5, timestamp: new Date(T0 + i * 30_000).toISOString() });
  }
  if (id === 'signal') for (let i = 0; i < 3; i++) { go(4.8, 1000); push(acc()); }
  return out;
}

export function run(id: Id) {
  const points = track(id);
  const s = scoreTrip({ mode: 'walk', points, previousTrip: null, nearestStopMeters: () => null });
  const confidence = s.confidence ?? 0;
  const earned = confidence < C.LOW_CONFIDENCE ? 0 : Math.round(s.verified_km * C.MODE_RATES.walk * confidence);
  return { points, ...s, confidence, earned: Math.min(C.DAILY_POINTS_CAP, earned), trustDrops: confidence < C.LOW_CONFIDENCE };
}

// Trip scoring: GPS points in, distance + confidence + flags out.
// Pure function, no database access. All numbers come from ./config.ts.

import { haversineKm, haversineM, type LatLng } from '../geo.js';
import * as C from './config.js';
import type { Mode } from './config.js';

export type GpsPoint = { lat: number; lng: number; accuracy: number | null; timestamp: string };

export type ScoreInput = {
  mode: Mode;
  points: GpsPoint[];
  /** Where and when the user's previous finished trip ended, if any. */
  previousTrip: { lat: number; lng: number; ended_at: string } | null;
  /** Distance to the nearest GRT stop in metres, or null if stop data is unavailable. */
  nearestStopMeters: (lat: number, lng: number) => number | null;
};

/** Flags outside PENALTIES are information only and cost no confidence. */
export type Flag = keyof typeof C.PENALTIES | 'stop_check_unavailable' | 'gap_not_counted' | 'fast_part_not_counted';

export type ScoreResult = {
  /** Distance that counts: no jumps, no implausible gaps, no vehicle stretches. */
  verified_km: number;
  /** null for car trips (not checked). */
  confidence: number | null;
  flags: Flag[];
  stats: {
    points_received: number;
    points_used: number; // after dropping bad accuracy
    segments: number;
    jumps: number;
    avg_speed_kmh: number | null;
  };
};

type P = { ll: LatLng; t: number; acc: number | null };
type Segment = { distKm: number; dtSec: number; kmh: number; jump: boolean; badGap: boolean };

const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function scoreTrip(input: ScoreInput): ScoreResult {
  const { mode } = input;
  const flags = new Set<Flag>();

  // 1. Sort, drop bad accuracy, drop duplicate timestamps.
  const sorted: P[] = input.points
    .map((p) => ({ ll: [p.lat, p.lng] as LatLng, t: Date.parse(p.timestamp), acc: p.accuracy }))
    .filter((p) => Number.isFinite(p.t))
    .sort((a, b) => a.t - b.t);
  const accurate = sorted.filter((p) => p.acc === null || p.acc <= C.MAX_ACCURACY_M);
  const usable = accurate.filter((p, i) => i === 0 || p.t !== accurate[i - 1]!.t);
  const dropped = sorted.length - accurate.length;

  // 2-3. Segments between points that really moved. Car trips use the most generous jump limit
  // (transit's) just to drop GPS glitches, and have no gap rule: a hidden drive still costs eco score.
  const limits = mode === 'car' ? null : C.SPEED_LIMITS[mode];
  const { moved, segments } = buildSegments(thin(usable), limits?.jumpKmh ?? C.SPEED_LIMITS.transit.jumpKmh, limits?.gapMaxKmh ?? Infinity);
  const jumps = segments.filter((s) => s.jump).length;
  const real = segments.filter((s) => !s.jump && !s.badGap && s.dtSec > 0);
  const realKm = real.reduce((sum, s) => sum + s.distKm, 0);
  const realSec = real.reduce((sum, s) => sum + s.dtSec, 0);
  const avgKmh = realSec > 0 ? realKm / (realSec / 3600) : null;

  const stats = {
    points_received: input.points.length,
    points_used: usable.length,
    segments: segments.length,
    jumps,
    avg_speed_kmh: avgKmh === null ? null : round(avgKmh, 1),
  };

  // Car trips: measured (the eco penalty needs km) but not checked.
  if (mode === 'car' || !limits) {
    return { verified_km: round(realKm, 3), confidence: null, flags: [], stats };
  }

  // 4. Verified km: no jumps or implausible gaps, no vehicle stretches (e.g. a bus ride inside
  // a "walk"), and no single segment faster than the mode's burst limit.
  const maxCountedKmh = limits.carBurstKmh ?? limits.jumpKmh;
  const vehicle = vehicleSegments(moved, segments, limits);
  const verifiedKm = segments.reduce((sum, s, i) => sum + (vehicle[i] || s.dtSec <= 0 || s.kmh > maxCountedKmh ? 0 : s.distKm), 0);

  // 5. Checks.
  if (avgKmh !== null && avgKmh > limits.avgMaxKmh) flags.add('speed_too_high');

  if (limits.carBurstKmh !== null && hasCarLikeBurst(moved, segments, limits.carBurstKmh)) flags.add('car_like_burst');

  if (jumps > 0) flags.add('impossible_jump');

  if (segments.some((s) => s.badGap)) flags.add('gap_not_counted');
  if (segments.some((s, i) => vehicle[i] && !s.badGap && !s.jump && s.distKm > 0)) flags.add('fast_part_not_counted');

  if (usable.length < C.MIN_POINTS) flags.add('too_few_points');

  const medianAcc = median(usable.flatMap((p) => (p.acc === null ? [] : [p.acc])));
  if ((sorted.length > 0 && dropped / sorted.length > C.POOR_ACCURACY_DROPPED_SHARE) || (medianAcc !== null && medianAcc > C.POOR_ACCURACY_MEDIAN_M)) {
    flags.add('poor_accuracy');
  }

  // Waits split off by buildSegments (under MIN_MOVE_M) are not movement.
  const speeds = real.filter((s) => s.distKm * 1000 >= C.MIN_MOVE_M).map((s) => s.kmh);
  if (speeds.length >= C.CONSTANT_SPEED_MIN_SEGMENTS) {
    const mean = speeds.reduce((a, b) => a + b, 0) / speeds.length;
    const sd = Math.sqrt(speeds.reduce((a, b) => a + (b - mean) ** 2, 0) / speeds.length);
    if (mean > 0 && sd / mean < C.CONSTANT_SPEED_MAX_CV) flags.add('constant_speed');
  }

  const first = usable[0], last = usable[usable.length - 1];
  const prev = input.previousTrip;
  if (first && prev) {
    const minutesSince = (first.t - Date.parse(prev.ended_at)) / 60_000;
    if (minutesSince < C.FAR_START_WINDOW_MIN && haversineKm([prev.lat, prev.lng], first.ll) > C.FAR_START_KM) {
      flags.add('far_from_last_trip');
    }
  }

  if (mode === 'transit' && first && last) {
    const startM = input.nearestStopMeters(first.ll[0], first.ll[1]);
    const endM = input.nearestStopMeters(last.ll[0], last.ll[1]);
    if (startM === null || endM === null) flags.add('stop_check_unavailable'); // no penalty
    else {
      if (startM > C.STOP_RADIUS_M) flags.add('transit_start_not_near_stop');
      if (endM > C.STOP_RADIUS_M) flags.add('transit_end_not_near_stop');
    }
  }

  // 6. Confidence.
  let confidence = 1;
  for (const f of flags) if (f in C.PENALTIES) confidence -= C.PENALTIES[f as keyof typeof C.PENALTIES];
  confidence = round(Math.max(0, confidence), 2);

  return { verified_km: round(verifiedKm, 3), confidence, flags: [...flags], stats };
}

function thin(points: P[]): P[] {
  const out: P[] = [];
  for (const p of points) if (!out.length || (p.t - out[out.length - 1]!.t) / 1000 >= C.MIN_STEP_SEC) out.push(p);
  return out;
}

// Turns usable points into movement. A point counts only once it is MIN_MOVE_M from the last
// counted one (GPS jitter). When the phone goes quiet after standing still, the wait becomes
// its own segment, so waiting at a stop can't be averaged into the ride that follows.
function buildSegments(usable: P[], jumpKmh: number, gapMaxKmh: number): { moved: P[]; segments: Segment[] } {
  const moved: P[] = [];
  const segments: Segment[] = [];
  const push = (p: P) => {
    const last = moved[moved.length - 1];
    moved.push(p);
    if (!last) return;
    const distKm = haversineKm(last.ll, p.ll);
    const dtSec = (p.t - last.t) / 1000;
    const kmh = dtSec > 0 ? distKm / (dtSec / 3600) : Infinity;
    const jump = distKm * 1000 >= C.JUMP_MIN_DISTANCE_M && kmh > jumpKmh;
    segments.push({ distKm, dtSec, kmh, jump, badGap: !jump && dtSec > C.GAP_SEC && kmh > gapMaxKmh });
  };
  for (const [i, p] of usable.entries()) {
    const last = moved[moved.length - 1];
    if (last && haversineM(last.ll, p.ll) < C.MIN_MOVE_M) continue;
    const before = usable[i - 1];
    if (before && before !== last && (p.t - before.t) / 1000 >= C.WAIT_SPLIT_SEC) push(before);
    push(p);
  }
  return { moved, segments };
}

// Which segments belong to a vehicle (or can't be trusted) and earn nothing:
//   - jumps and implausible gaps;
//   - any window of BURST_WINDOW_SEC averaging above the mode's sustained limit, or of
//     VEHICLE_WINDOW_SEC above its burst limit, from its first to its last fast segment, so
//     the slow honest part on either side of the ride keeps its points;
//   - slow bits shorter than VEHICLE_MERGE_SEC between two of those, or shorter than
//     VEHICLE_EDGE_SEC between one of those and the start or end of the trip.
function vehicleSegments(points: P[], segments: Segment[], limits: C.SpeedLimits): boolean[] {
  const out = segments.map((s) => s.jump || s.badGap);

  const markWindows = (windowSec: number, maxKmh: number) => {
    let from = 0; // windows never cross a jump or an implausible gap
    for (let end = 0; end <= segments.length; end++) {
      if (end < segments.length && !segments[end]!.jump && !segments[end]!.badGap) continue;
      let j = from;
      for (let i = from; i < end; i++) {
        while (j <= end && (points[j]!.t - points[i]!.t) / 1000 < windowSec) j++;
        if (j > end) break;
        if (windowKmh(points, i, j) <= maxKmh) continue;
        let a = i, b = j - 1;
        while (a < b && segments[a]!.kmh <= limits.sustainedMaxKmh) a++;
        while (b > a && segments[b]!.kmh <= limits.sustainedMaxKmh) b--;
        out.fill(true, a, b + 1);
      }
      from = end + 1;
    }
  };
  markWindows(C.BURST_WINDOW_SEC, limits.sustainedMaxKmh);
  if (limits.carBurstKmh !== null) markWindows(C.VEHICLE_WINDOW_SEC, limits.carBurstKmh);

  let last = -1; // last vehicle segment so far
  for (let i = 0; i < segments.length; i++) {
    if (!out[i]) continue;
    const slowSec = (points[i]!.t - points[last + 1]!.t) / 1000;
    if (slowSec < (last >= 0 ? C.VEHICLE_MERGE_SEC : C.VEHICLE_EDGE_SEC)) out.fill(true, last + 1, i);
    last = i;
  }
  if (last >= 0 && (points[points.length - 1]!.t - points[last + 1]!.t) / 1000 < C.VEHICLE_EDGE_SEC) out.fill(true, last + 1);
  return out;
}

// Average speed from point i to j, measured through the middle point: GPS wobble hardly
// lengthens two long lines, while a sum of many short ones can make a jog look like a bus.
function windowKmh(points: P[], i: number, j: number): number {
  const a = points[i]!, b = points[j]!;
  const half = (a.t + b.t) / 2;
  let m = i;
  while (m < j && points[m]!.t < half) m++;
  const mid = points[m]!;
  return (haversineKm(a.ll, mid.ll) + haversineKm(mid.ll, b.ll)) / ((b.t - a.t) / 3_600_000);
}

// Any rolling window of at least BURST_WINDOW_SEC whose average speed exceeds the
// threshold. Jumps contribute no distance (a teleport isn't a "burst") and implausible gaps
// neither distance nor time (they already earn nothing and carry no penalty).
function hasCarLikeBurst(points: P[], segments: Segment[], thresholdKmh: number): boolean {
  const cumKm = [0], cumSec = [0];
  for (const s of segments) {
    cumKm.push(cumKm[cumKm.length - 1]! + (s.jump || s.badGap ? 0 : s.distKm));
    cumSec.push(cumSec[cumSec.length - 1]! + (s.badGap ? 0 : s.dtSec));
  }

  let j = 0;
  for (let i = 0; i < points.length; i++) {
    if (j < i) j = i;
    while (j < points.length && cumSec[j]! - cumSec[i]! < C.BURST_WINDOW_SEC) j++;
    if (j >= points.length) break;
    const hours = (cumSec[j]! - cumSec[i]!) / 3600;
    if (hours > 0 && (cumKm[j]! - cumKm[i]!) / hours > thresholdKmh) return true;
  }
  return false;
}

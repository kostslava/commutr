// Places a search just showed one person, so "take me to that one" goes to the place that
// was named, with no new search. Which places are shown depends on where that person is, so
// they are kept per user and never reach the shared place cache (geocode.ts).
//
// In memory only: never written to disk, never logged.

import type { GeoResult } from './geocode.js';
import * as P from './config.js';

type Shown = { until: number; place: GeoResult };
const byUser = new Map<number, Map<string, Shown>>();

const key = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** Remember a search's results, best first. A new search replaces the same names from an earlier one. */
export function rememberShown(userId: number, places: GeoResult[]) {
  const now = Date.now();
  const mine = new Map([...(byUser.get(userId) ?? [])].filter(([, s]) => s.until > now));
  // Worst first, so when two branches share a short name the best one (named first) wins.
  for (const place of [...places].reverse()) {
    const short = key(place.name.split(', ')[0]!);
    // The short name only when it is specific enough (two words or more), and not for long:
    // later on, "Tim Hortons" means the nearest one again.
    if (short.split(' ').length >= 2) put(mine, short, { place, until: now + P.SHOWN_SHORT_NAME_MS });
    put(mine, key(place.name), { place, until: now + P.SHOWN_FULL_NAME_MS });
  }
  while (mine.size > P.SHOWN_MAX_NAMES) mine.delete(mine.keys().next().value!);
  byUser.delete(userId); // re-insert: the longest unused person goes first
  byUser.set(userId, mine);
  while (byUser.size > P.SHOWN_MAX_USERS) byUser.delete(byUser.keys().next().value!);
}

function put(m: Map<string, Shown>, k: string, v: Shown) {
  m.delete(k);
  m.set(k, v);
}

export function shownPlace(userId: number, name: string): GeoResult | null {
  const s = byUser.get(userId)?.get(key(name));
  return s && s.until > Date.now() ? s.place : null;
}

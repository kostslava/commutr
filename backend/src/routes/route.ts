import { Hono } from 'hono';
import { takeUserRequest } from '../chat/usage.js';
import type { CurrentUserEnv } from '../currentUser.js';
import type { DB } from '../db.js';
import type { LatLng } from '../geo.js';
import { inKwArea, OUTSIDE_AREA_MESSAGE } from '../planner/config.js';
import { validLatLng } from '../planner/places.js';
import { streetRoute } from '../planner/street.js';
import { bad, isObj, jsonBody } from './http.js';

const pointOf = (v: unknown): LatLng | null => (isObj(v) && validLatLng(v.lat, v.lng) ? [v.lat as number, v.lng as number] : null);

/** The line to draw and follow, also used to reroute while moving. See docs/api.md. */
export function routeRoutes(_db: DB) {
  const r = new Hono<CurrentUserEnv>();

  r.post('/route', async (c) => {
    const body = await jsonBody(c);
    if (!isObj(body)) return bad(c, 'Send { mode, from: { lat, lng }, to: { lat, lng } }');
    const { mode } = body;
    if (mode !== 'walk' && mode !== 'bike') return bad(c, 'mode must be walk or bike');
    const from = pointOf(body.from), to = pointOf(body.to);
    if (!from || !to) return bad(c, 'from and to must be { lat, lng } with valid numbers');
    if (!inKwArea(...from) || !inKwArea(...to)) return c.json({ error: { code: 'outside_area', message: OUTSIDE_AREA_MESSAGE } }, 422);

    const limit = takeUserRequest('route', c.get('userId'));
    if (!limit.ok) {
      c.header('Retry-After', String(limit.retryAfterSec));
      return c.json({ error: { code: 'rate_limited', message: 'Too many route updates. Try again soon.' }, retry_after_sec: limit.retryAfterSec }, 429);
    }
    const route = await streetRoute(mode, from, to);
    return c.json({ mode, km: Math.round(route.km * 1000) / 1000, minutes: route.minutes, path: route.path, source: route.source });
  });

  return r;
}

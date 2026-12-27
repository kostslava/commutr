import { Hono } from 'hono';
import { myClubs } from '../clubs/progress.js';
import type { CurrentUserEnv } from '../currentUser.js';
import type { DB } from '../db.js';
import { shownEmail } from '../auth/accounts.js';
import { resetDemoWorld } from '../seed.js';
import { userStatus } from '../status.js';
import { listRedemptions, listRewards } from '../rewards/redeem.js';
import { listLocations } from './locations.js';
import { tripRoutes } from './trips.js';

export function meRoutes(db: DB) {
  const r = new Hono<CurrentUserEnv>();

  function account(userId: number, isGuest: boolean) {
    const user = db.prepare('SELECT id, name, email FROM users WHERE id = ?').get(userId) as { id: number; name: string; email: string };
    const status = userStatus(db, userId);
    return {
      ...user,
      email: isGuest ? null : shownEmail(user.email),
      account_kind: isGuest ? 'guest' : 'user',
      points: status.points,
      eco_score: status.eco_score,
      trust_multiplier: status.trust_multiplier,
      points_today: status.points_today,
      daily_cap: status.daily_cap,
      streak: status.streak,
      clubs: myClubs(db, userId),
      saved_locations: listLocations(db, userId),
    };
  }

  r.get('/me', (c) => c.json(account(c.get('userId'), c.get('isGuest'))));

  /** The same list GET /api/trips gives. */
  async function tripList(userId: number): Promise<unknown> {
    const app = new Hono<CurrentUserEnv>();
    app.use('*', async (c, next) => {
      c.set('userId', userId);
      c.set('isGuest', true);
      await next();
    });
    app.route('/', tripRoutes(db));
    return ((await (await app.request('/trips')).json()) as { trips: unknown }).trips;
  }

  r.post('/me/reset', async (c) => {
    // Resets the whole database behind this request, so only ever a guest's private one.
    if (!c.get('isGuest')) return c.json({ error: { code: 'demo_only', message: 'Only demo accounts can be reset.' } }, 403);
    const userId = c.get('userId');
    resetDemoWorld(db, userId);
    return c.json({ ok: true, me: account(userId, true), rewards: listRewards(db, userId), redemptions: listRedemptions(db, userId), trips: await tripList(userId), clubs: myClubs(db, userId) });
  });

  return r;
}

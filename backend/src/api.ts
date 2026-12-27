// Puts the HTTP app together.
// - buildApi(db): the signed-in app endpoints over one database. The accounts database gets
//   one, and so does each guest's private one, so the same code serves both.
// - buildApp(...): public endpoints, sign-in, the legacy agent tools, and the session check
//   that picks the right buildApi() for each request.

import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie } from 'hono/cookie';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { agentAuth } from './agent/auth.js';
import { accountForToken, type Account } from './auth/accounts.js';
import { isProduction } from './auth/config.js';
import { guestRegistry } from './auth/guests.js';
import { currentUser, type AccountBindings, type CurrentUserEnv } from './currentUser.js';
import { openDb, type DB } from './db.js';
import { AccountsUnavailable } from './hostedDb.js';
import { agentRoutes } from './routes/agent.js';
import { authRoutes, clearSessionCookie, SESSION_COOKIE, type AuthOptions } from './routes/auth.js';
import { chatAudioRoutes, chatRoutes } from './routes/chat.js';
import { clubRoutes } from './routes/clubs.js';
import { companionRoutes } from './routes/companion.js';
import { locationRoutes } from './routes/locations.js';
import { meRoutes } from './routes/me.js';
import { planRoutes } from './routes/plan.js';
import { rewardRoutes } from './routes/rewards.js';
import { routeRoutes } from './routes/route.js';
import { safetyRoutes } from './routes/safety.js';
import { transitRoutes } from './routes/transit.js';
import { tripRoutes } from './routes/trips.js';
import { seedDemoWorld } from './seed.js';

type Env = CurrentUserEnv & { Bindings: AccountBindings };

function onError(err: Error, c: Context) {
  if (err instanceof HTTPException) return err.getResponse();
  if (err instanceof AccountsUnavailable) {
    c.header('Retry-After', '5');
    return c.json({ error: { code: 'accounts_unavailable', message: "Accounts can't be reached right now. Try again in a moment." }, retry_after_sec: 5 }, 503);
  }
  // Only guest worlds have a size limit.
  if ((err as { code?: string }).code === 'SQLITE_FULL') return c.json({ error: { code: 'demo_full', message: 'This demo is full. Reset it from your wallet to keep going.' } }, 409);
  console.error(err);
  return c.json({ error: { code: 'server_error', message: 'Something went wrong. Please try again.' } }, 500);
}

export function buildApi(db: DB) {
  const api = new Hono<Env>().basePath('/api');
  api.onError(onError);
  api.notFound((c) => c.json({ error: { code: 'not_found', message: 'No such endpoint' } }, 404));
  api.use('*', currentUser);
  api.route('/', tripRoutes(db));
  api.route('/', meRoutes(db));
  api.route('/', rewardRoutes(db));
  api.route('/', clubRoutes(db));
  api.route('/', locationRoutes(db));
  api.route('/', chatRoutes(db));
  api.route('/', companionRoutes(db));
  api.route('/', safetyRoutes(db));
  api.route('/', planRoutes(db));
  api.route('/', routeRoutes(db));
  return api;
}

/** The legacy agent endpoints act for this demo person, never for a real account. Below the guest ids. */
const AGENT_ACCOUNT: Account = { kind: 'guest', id: 1_000_000_000, name: 'Alex Demo', email: null };

/** Tool endpoints for the ElevenLabs agent (server to server, X-Agent-Secret), on their own in-memory demo world. */
function agentApp() {
  const db = openDb(':memory:');
  seedDemoWorld(db, { userId: AGENT_ACCOUNT.id });
  const agent = new Hono<Env>();
  agent.use('*', agentAuth()); // the secret is checked before anything else
  agent.use('*', async (c, next) => {
    c.set('userId', AGENT_ACCOUNT.id);
    c.set('isGuest', true);
    await next();
  });
  agent.route('/', agentRoutes(db));
  return agent;
}

const UPLOADS = /^\/api\/(chat\/voice|trips\/[^/]+\/evidence)$/;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export type AppOptions = Omit<AuthOptions, 'guests'> & { frontendOrigins?: string[]; maxGuests?: number; guestIdleMs?: number; guestKeepMs?: number };

export function buildApp(opts: AppOptions) {
  const guests = guestRegistry(buildApi, { max: opts.maxGuests, idleMs: opts.guestIdleMs, keepMs: opts.guestKeepMs });
  setInterval(() => guests.sweep(), 10 * 60_000).unref();

  const app = new Hono();
  app.onError(onError);

  // CORS. Development: any origin. Production: only the origins in FRONTEND_ORIGINS; unset =
  // no cross-origin access. Cookies are never allowed cross-origin: the app and the API share
  // one origin (Vite proxy, Vercel rewrite).
  if (!isProduction()) app.use('*', cors());
  else if (opts.frontendOrigins?.length) app.use('*', cors({ origin: opts.frontendOrigins }));

  app.get('/health', (c) => c.json({ ok: true }));

  // Requests are small JSON. Photo and voice uploads set their own, larger limits.
  const jsonLimit = bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ error: { code: 'too_large', message: 'Request is too large' } }, 413) });
  app.use('/api/*', (c, next) => (UPLOADS.test(c.req.path) ? next() : jsonLimit(c, next)));

  // Public transit data and chat audio (an <audio src>; file names are unguessable hashes).
  app.route('/api', transitRoutes);
  app.route('/api', chatAudioRoutes);

  app.route('/api/agent', agentApp());

  // Everything below belongs to one person: never cached on the way, and changes need the
  // X-Commutr header, which a form or script on another site can't send.
  app.use('/api/*', async (c, next) => {
    if (!SAFE_METHODS.has(c.req.method) && c.req.header('X-Commutr') !== '1') {
      return c.json({ error: { code: 'bad_request_origin', message: 'This request has to come from the Commutr app.' } }, 403);
    }
    await next();
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'private, no-store');
  });

  app.route('/api/auth', authRoutes({ ...opts, guests }));

  const accountsApi = buildApi(opts.accountsDb);
  app.all('/api/*', async (c) => {
    // A tab left open on another account must not act on this one: ids can look the same in both.
    const shown = c.req.header('X-Commutr-Account');
    const otherAccount = (account: Account) => shown !== undefined && shown !== String(account.id);
    const changed = () => c.json({ error: { code: 'account_changed', message: 'You switched accounts in another tab.' } }, 409);
    const env = (account: Account) => ({ ...(c.env as object | undefined), account });
    const token = getCookie(c, SESSION_COOKIE);
    if (token?.startsWith('g_')) {
      const world = guests.find(token);
      if (world && otherAccount(world.account)) return changed();
      if (world) return guests.use(world, () => world.api.fetch(c.req.raw, env(world.account)));
    } else if (token) {
      const account = accountForToken(opts.accountsDb, token);
      if (account && otherAccount(account)) return changed();
      if (account) return accountsApi.fetch(c.req.raw, env(account));
    }
    if (token) clearSessionCookie(c); // expired, signed out, or a guest from before a restart
    return c.json({ error: { code: 'not_signed_in', message: 'Sign in or try the demo first.' } }, 401);
  });

  return { app, guests };
}

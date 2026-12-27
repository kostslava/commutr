// Sign-in, sign-out and "who am I": /api/auth/*. Reachable without a session.
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { JWTVerifyGetKey } from 'jose';
import { randomBytes } from 'node:crypto';
import { accountForToken, endSession, signIn, USER_SESSION_SEC, type Account } from '../auth/accounts.js';
import { accountsAvailable, fakeGoogle, googleClientId, isProduction } from '../auth/config.js';
import { readFakeCredential, useTokenOnce, verifyGoogleToken, type GoogleProfile } from '../auth/google.js';
import { GUEST_SESSION_SEC, type GuestRegistry } from '../auth/guests.js';
import { clientAddress, rateWindow } from '../auth/limits.js';
import type { DB } from '../db.js';
import { AccountsUnavailable } from '../hostedDb.js';
import { bad, isObj, jsonBody } from './http.js';

export const SESSION_COOKIE = 'commutr_session';
const NONCE_COOKIE = 'commutr_nonce';
const NONCE_SEC = 3600;
const NONCE_SHAPE = /^[A-Za-z0-9_-]{32}$/;

const cookieOptions = (maxAge: number, path = '/') => ({ httpOnly: true, sameSite: 'Lax' as const, secure: isProduction(), path, maxAge });

export const clearSessionCookie = (c: Context) => void deleteCookie(c, SESSION_COOKIE, { path: '/', secure: isProduction() });

const error = (c: Context, status: 401 | 429 | 503, code: string, message: string, extra: Record<string, unknown> = {}) =>
  c.json({ error: { code, message }, ...extra }, status);

const tooMany = (c: Context, retryAfterSec: number, message: string) => {
  c.header('Retry-After', String(retryAfterSec));
  return error(c, 429, 'rate_limited', message, { retry_after_sec: retryAfterSec });
};

export type AuthOptions = {
  accountsDb: DB;
  guests: GuestRegistry;
  /** Tests pass their own public key; otherwise Google's published keys. */
  googleKeys?: JWTVerifyGetKey;
  limits?: { guestsPerIp?: number; guestsPerConnection?: number; guestsPerMinute?: number };
};

export function authRoutes({ accountsDb, guests, googleKeys, limits = {} }: AuthOptions) {
  const r = new Hono();
  const guestsByIp = rateWindow(limits.guestsPerIp ?? 20, 10 * 60_000);
  const guestsByConnection = rateWindow(limits.guestsPerConnection ?? 60, 10 * 60_000);
  const guestsOverall = rateWindow(limits.guestsPerMinute ?? 60, 60_000);
  const signInsByIp = rateWindow(60, 60_000);

  r.get('/config', (c) => {
    // Reuse the nonce of another open tab, so its Google button keeps working.
    const existing = getCookie(c, NONCE_COOKIE) ?? '';
    const nonce = NONCE_SHAPE.test(existing) ? existing : randomBytes(24).toString('base64url');
    setCookie(c, NONCE_COOKIE, nonce, cookieOptions(NONCE_SEC, '/api/auth'));
    return c.json({ google_client_id: accountsAvailable() ? googleClientId() : null, fake_google: fakeGoogle(), accounts_ready: accountsAvailable() && accountsDb.ready(), nonce });
  });

  // While accounts can't be reached a signed-in cookie gets 503 (see onError in api.ts), never "signed out".
  r.get('/session', (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    const account: Account | null = !token ? null : token.startsWith('g_') ? (guests.find(token)?.account ?? null) : accountForToken(accountsDb, token);
    if (token && !account) clearSessionCookie(c);
    return c.json({ account });
  });

  r.post('/google', async (c) => {
    const clientId = googleClientId();
    if (!accountsAvailable() || (!clientId && !fakeGoogle())) {
      return error(c, 503, 'accounts_unavailable', "Google sign-in isn't available right now. You can still try the demo.");
    }
    if (!accountsDb.ready()) throw new AccountsUnavailable();
    const wait = signInsByIp.take(clientAddress(c).visitor);
    if (wait) return tooMany(c, wait, 'Too many sign-in attempts. Try again soon.');
    const body = await jsonBody(c);
    if (!isObj(body) || typeof body.credential !== 'string' || !body.credential) return bad(c, 'credential is required');

    let undoUse = () => {};
    let profile: GoogleProfile | null = readFakeCredential(body.credential);
    if (!profile && clientId) {
      const result = await verifyGoogleToken(body.credential, { clientId, nonce: getCookie(c, NONCE_COOKIE) ?? '', keys: googleKeys });
      if (!result.ok && result.reason === 'unavailable') return error(c, 503, 'google_unavailable', "Couldn't reach Google. Try again in a moment.");
      if (result.ok) {
        const use = useTokenOnce(body.credential, result.expiresAt);
        if (use.ok) {
          profile = result.profile;
          undoUse = use.undo;
        }
      }
    }
    if (!profile) return error(c, 401, 'google_sign_in_failed', "Google sign-in didn't work. Please try again.");

    const previous = getCookie(c, SESSION_COOKIE);
    let signedIn: ReturnType<typeof signIn>;
    try {
      signedIn = signIn(accountsDb, profile, previous);
    } catch (err) {
      undoUse(); // it didn't get them in, so they may try the same one again
      throw err;
    }
    const { account, token } = signedIn;
    if (previous?.startsWith('g_')) guests.remove(previous);
    deleteCookie(c, NONCE_COOKIE, { path: '/api/auth', secure: isProduction() });
    setCookie(c, SESSION_COOKIE, token, cookieOptions(USER_SESSION_SEC));
    return c.json({ account });
  });

  r.post('/guest', (c) => {
    const { visitor, connection } = clientAddress(c);
    const wait = guestsByIp.check(visitor) || guestsByConnection.check(connection) || guestsOverall.check('all');
    if (wait) return tooMany(c, wait, 'Lots of demos starting right now. Try again soon.');
    const previous = getCookie(c, SESSION_COOKIE);
    if (previous?.startsWith('g_')) guests.remove(previous); // starting over frees its own place first
    const guest = guests.create(`ip:${visitor}`);
    if (!guest) return tooMany(c, 300, 'Every demo spot is taken right now. Try again in a few minutes.');
    // Only demos that really started count.
    guestsByIp.take(visitor);
    guestsByConnection.take(connection);
    guestsOverall.take('all');
    const { account, token } = guest;
    if (previous) signOut(previous);
    setCookie(c, SESSION_COOKIE, token, cookieOptions(GUEST_SESSION_SEC));
    return c.json({ account }, 201);
  });

  r.post('/logout', (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) signOut(token);
    clearSessionCookie(c);
    return c.json({ ok: true });
  });

  function signOut(token: string) {
    if (token.startsWith('g_')) guests.remove(token);
    else endSession(accountsDb, token);
  }

  return r;
}

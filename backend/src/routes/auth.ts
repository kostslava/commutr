// Sign-in, sign-out and "who am I": /api/auth/*. Reachable without a session.
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { JWTVerifyGetKey } from 'jose';
import { randomBytes } from 'node:crypto';
import { accountForToken, endSession, signIn, USER_SESSION_SEC, type Account } from '../auth/accounts.js';
import { accountsAvailable, fakeGoogle, googleClientId, isProduction } from '../auth/config.js';
import { readFakeCredential, verifyGoogleToken, type GoogleProfile } from '../auth/google.js';
import { GUEST_SESSION_SEC, type GuestRegistry } from '../auth/guests.js';
import { clientIp, rateWindow } from '../auth/limits.js';
import type { DB } from '../db.js';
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
  limits?: { guestsPerIp?: number; guestsPerMinute?: number };
};

export function authRoutes({ accountsDb, guests, googleKeys, limits = {} }: AuthOptions) {
  const r = new Hono();
  const guestsByIp = rateWindow(limits.guestsPerIp ?? 20, 10 * 60_000);
  const guestsOverall = rateWindow(limits.guestsPerMinute ?? 60, 60_000);
  const signInsByIp = rateWindow(60, 60_000);

  r.use('*', bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: { code: 'too_large', message: 'Request is too large' } }, 413) }));

  r.get('/config', (c) => {
    // Reuse the nonce of another open tab, so its Google button keeps working.
    const existing = getCookie(c, NONCE_COOKIE) ?? '';
    const nonce = NONCE_SHAPE.test(existing) ? existing : randomBytes(24).toString('base64url');
    setCookie(c, NONCE_COOKIE, nonce, cookieOptions(NONCE_SEC, '/api/auth'));
    return c.json({ google_client_id: accountsAvailable() ? googleClientId() : null, fake_google: fakeGoogle(), nonce });
  });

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
    const wait = signInsByIp.take(clientIp(c));
    if (wait) return tooMany(c, wait, 'Too many sign-in attempts. Try again soon.');
    const body = await jsonBody(c);
    if (!isObj(body) || typeof body.credential !== 'string' || !body.credential) return bad(c, 'credential is required');

    let profile: GoogleProfile | null = readFakeCredential(body.credential);
    if (!profile && clientId) {
      const result = await verifyGoogleToken(body.credential, { clientId, nonce: getCookie(c, NONCE_COOKIE) ?? '', keys: googleKeys });
      if (!result.ok && result.reason === 'unavailable') return error(c, 503, 'google_unavailable', "Couldn't reach Google. Try again in a moment.");
      if (result.ok) profile = result.profile;
    }
    if (!profile) return error(c, 401, 'google_sign_in_failed', "Google sign-in didn't work. Please try again.");

    const previous = getCookie(c, SESSION_COOKIE);
    const { account, token } = signIn(accountsDb, profile, previous);
    if (previous?.startsWith('g_')) guests.remove(previous);
    deleteCookie(c, NONCE_COOKIE, { path: '/api/auth', secure: isProduction() });
    setCookie(c, SESSION_COOKIE, token, cookieOptions(USER_SESSION_SEC));
    return c.json({ account });
  });

  r.post('/guest', (c) => {
    const ip = clientIp(c);
    // Per visitor first, so one person over their limit doesn't use up everyone's.
    const wait = guestsByIp.take(ip) || guestsOverall.take('all');
    if (wait) return tooMany(c, wait, 'Lots of demos starting right now. Try again soon.');
    const previous = getCookie(c, SESSION_COOKIE);
    const { account, token } = guests.create(`ip:${ip}`);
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

// Checks a Google ID token (the `credential` the Google button hands to the page).
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { fakeGoogle } from './config.js';

export type GoogleProfile = { sub: string; name: string; email: string | null };
/** 'invalid': not a token we accept. 'unavailable': Google's keys could not be fetched. */
export type VerifyResult = { ok: true; profile: GoogleProfile } | { ok: false; reason: 'invalid' | 'unavailable' };

export const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

let remoteKeys: JWTVerifyGetKey | undefined;
/** Google's public keys: fetched on first use, then cached by jose. */
const googleKeys = () => (remoteKeys ??= createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')));

const cleanName = (v: unknown) =>
  (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Commutr rider';

export async function verifyGoogleToken(token: string, opts: { clientId: string; nonce: string; keys?: JWTVerifyGetKey }): Promise<VerifyResult> {
  try {
    const { payload } = await jwtVerify(token, opts.keys ?? googleKeys(), {
      issuer: GOOGLE_ISSUERS,
      audience: opts.clientId,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'iat', 'sub', 'nonce'],
      clockTolerance: 30,
    });
    if (!opts.nonce || payload.nonce !== opts.nonce || typeof payload.sub !== 'string' || !payload.sub) return { ok: false, reason: 'invalid' };
    const email = typeof payload.email === 'string' && payload.email_verified === true ? payload.email.slice(0, 254) : null;
    return { ok: true, profile: { sub: payload.sub, name: cleanName(payload.name), email } };
  } catch (err) {
    // Bad tokens throw jose errors; anything else, or a key fetch timeout, is a problem reaching Google.
    // A non-200 answer from the key endpoint is a plain JOSEError.
    const reachable = err instanceof errors.JOSEError && !(err instanceof errors.JWKSTimeout) && err.code !== 'ERR_JOSE_GENERIC';
    return { ok: false, reason: reachable ? 'invalid' : 'unavailable' };
  }
}

/** Fake mode only: "fake:<id>:<Name>". The stored id keeps the prefix, so it can never match a real Google account. */
export function readFakeCredential(credential: string): GoogleProfile | null {
  if (!fakeGoogle()) return null;
  const m = /^fake:([A-Za-z0-9_-]{1,64}):(.{1,80})$/.exec(credential);
  return m ? { sub: `fake:${m[1]}`, name: cleanName(m[2]), email: `${m[1]!.toLowerCase()}@fake.commutr.test` } : null;
}

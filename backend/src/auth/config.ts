// Sign-in settings, read from the environment when asked for (tests change them).
import { tursoConfigured } from '../db.js';

/** Render sets RENDER itself, so a missing NODE_ENV there doesn't switch the safety checks off. */
export const isProduction = () => process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER);

const flagSet = (v: string | undefined) => v !== undefined && v !== '' && v !== '0';

/** Why made-up Google accounts are not allowed here, or null on a developer's own machine. */
function fakeGoogleProblem(): string | null {
  if (isProduction()) return 'with NODE_ENV=production or on Render';
  if (!['', 'development', 'test'].includes(process.env.NODE_ENV ?? '')) return `with NODE_ENV=${process.env.NODE_ENV}`;
  const url = process.env.TURSO_DATABASE_URL?.trim();
  if (!url) return null;
  const host = URL.canParse(url) ? new URL(url).hostname : '';
  return ['localhost', '127.0.0.1', '[::1]'].includes(host) ? null : 'with a hosted accounts database';
}

/** Test and development only: accept made-up Google accounts ("fake:<id>:<Name>"). */
export const fakeGoogle = () => process.env.AUTH_FAKE_GOOGLE === '1' && !fakeGoogleProblem();

/** See clientAddress() in limits.ts. 0 = nothing in front of the server: use the connection's own address. */
export function trustedProxyHops(): number {
  const n = Number(process.env.TRUSTED_PROXY_HOPS || NaN);
  return Number.isInteger(n) && n >= 0 ? n : isProduction() ? 3 : 0;
}

export const googleClientId = () => process.env.GOOGLE_CLIENT_ID?.trim() || null;

/**
 * Real accounts need a database that outlives the server. In production the disk is wiped on
 * every restart, so without Turso Google sign-in stays off instead of losing people's data.
 */
export const accountsAvailable = () => !isProduction() || tursoConfigured();

/** Refuse to start with test-only settings in production. */
export function checkStartupSettings() {
  if (isProduction() && flagSet(process.env.SCORING_ALLOW_BACKDATED)) {
    throw new Error('SCORING_ALLOW_BACKDATED is a test-only flag and must be unset (or 0) with NODE_ENV=production');
  }
  const problem = fakeGoogleProblem();
  if (flagSet(process.env.AUTH_FAKE_GOOGLE) && problem) {
    throw new Error(`AUTH_FAKE_GOOGLE is a test-only flag and must be unset (or 0) ${problem}`);
  }
}

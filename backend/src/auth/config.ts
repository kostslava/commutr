// Sign-in settings, read from the environment when asked for (tests change them).
import { tursoConfigured } from '../db.js';

export const isProduction = () => process.env.NODE_ENV === 'production';

const flagSet = (v: string | undefined) => v !== undefined && v !== '' && v !== '0';

/** Test and development only: accept made-up Google accounts ("fake:<id>:<Name>"). */
export const fakeGoogle = () => process.env.AUTH_FAKE_GOOGLE === '1' && !isProduction();

export const googleClientId = () => process.env.GOOGLE_CLIENT_ID?.trim() || null;

/**
 * Real accounts need a database that outlives the server. In production the disk is wiped on
 * every restart, so without Turso Google sign-in stays off instead of losing people's data.
 */
export const accountsAvailable = () => !isProduction() || tursoConfigured();

/** Refuse to start with test-only settings in production. */
export function checkStartupSettings() {
  if (!isProduction()) return;
  if (flagSet(process.env.SCORING_ALLOW_BACKDATED)) {
    throw new Error('SCORING_ALLOW_BACKDATED is a test-only flag and must be unset (or 0) with NODE_ENV=production');
  }
  if (flagSet(process.env.AUTH_FAKE_GOOGLE)) {
    throw new Error('AUTH_FAKE_GOOGLE is a test-only flag and must be unset (or 0) with NODE_ENV=production');
  }
}

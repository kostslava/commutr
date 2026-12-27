// Real (Google) accounts and their sessions, in the accounts database.
// The cookie holds a random token; the database only holds its SHA-256.
import { createHash, randomBytes } from 'node:crypto';
import { isUniqueClash, type DB } from '../db.js';
import { AccountsUnavailable } from '../hostedDb.js';
import type { GoogleProfile } from './google.js';

export type Account = { kind: 'user' | 'guest'; id: number; name: string; email: string | null };

export const USER_SESSION_SEC = 30 * 24 * 3600;

/** The prefix says where to look a token up: "u_" in the accounts database, "g_" in the guest registry. */
export const newToken = (kind: 'u' | 'g') => `${kind}_${randomBytes(32).toString('base64url')}`;
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

// users.email is unique and required, but accounts are matched by google_sub only. When Google
// gives no email, or another account already holds it, this stands in and is never shown.
const PLACEHOLDER_DOMAIN = '@no-email.invalid';
const placeholderEmail = (sub: string) => `${sub}${PLACEHOLDER_DOMAIN}`;
export const shownEmail = (email: string) => (email.endsWith(PLACEHOLDER_DOMAIN) ? null : email);

type UserRow = { id: number; name: string; email: string };
const toAccount = (u: UserRow): Account => ({ kind: 'user', id: u.id, name: u.name, email: shownEmail(u.email) });

/** The account for this Google id, created on first sign-in, plus a new session. Drops the session it replaces. */
export function signIn(db: DB, profile: GoogleProfile, replacedToken?: string): { account: Account; token: string } {
  const token = newToken('u');
  const now = new Date().toISOString();
  const expires = new Date(Date.now() + USER_SESSION_SEC * 1000).toISOString();

  const attempt = db.transaction(() => {
    const emailFree = (id: number) => profile.email !== null && !db.prepare('SELECT 1 FROM users WHERE email = ? AND id <> ?').get(profile.email, id);
    let user = db.prepare('SELECT id, name, email FROM users WHERE google_sub = ?').get(profile.sub) as UserRow | undefined;
    if (!user) {
      const email = emailFree(0) ? profile.email! : placeholderEmail(profile.sub);
      const { lastInsertRowid } = db.prepare('INSERT INTO users (name, email, google_sub) VALUES (?, ?, ?)').run(profile.name, email, profile.sub);
      user = { id: Number(lastInsertRowid), name: profile.name, email };
    } else {
      const email = profile.email !== null && profile.email !== user.email && emailFree(user.id) ? profile.email : user.email;
      if (email !== user.email || profile.name !== user.name) {
        db.prepare('UPDATE users SET name = ?, email = ? WHERE id = ?').run(profile.name, email, user.id);
        user = { ...user, name: profile.name, email };
      }
    }
    const replaced = replacedToken ? hashToken(replacedToken) : '';
    if (db.prepare('SELECT 1 FROM sessions WHERE token_hash = ? OR (user_id = ? AND expires_at <= ?) LIMIT 1').get(replaced, user.id, now)) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ? OR (user_id = ? AND expires_at <= ?)').run(replaced, user.id, now);
    }
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(hashToken(token), user.id, expires);
    return toAccount(user);
  });

  // Another server instance can add the same person or email between the check and the insert: look again.
  for (let tries = 0; ; tries++) {
    try {
      return { account: attempt(), token };
    } catch (err) {
      if (tries >= 2 || !isUniqueClash(err)) throw err;
    }
  }
}

/** The signed-in account for a token, or null. Reads only. */
export function accountForToken(db: DB, token: string): Account | null {
  if (unfinishedSignOuts.has(hashToken(token))) {
    endSession(db, token);
    return null;
  }
  const row = db
    .prepare('SELECT u.id, u.name, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?')
    .get(hashToken(token), new Date().toISOString()) as UserRow | undefined;
  return row ? toAccount(row) : null;
}

/** Sign-outs made while the database was unreachable. Refused here at once, deleted when the token is next seen. */
const unfinishedSignOuts = new Set<string>();

/** End a session. Never fails because the accounts database is away. */
export function endSession(db: DB, token: string) {
  const hash = hashToken(token);
  try {
    if (db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get(hash)) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
    unfinishedSignOuts.delete(hash);
  } catch (err) {
    if (!(err instanceof AccountsUnavailable)) throw err;
    if (unfinishedSignOuts.size < 10_000) unfinishedSignOuts.add(hash);
  }
}

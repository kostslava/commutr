import type { MiddlewareHandler } from 'hono';
import type { Account } from './auth/accounts.js';

/** What every app route can read. Both come from the session (api.ts), never from the request itself. */
export type CurrentUserEnv = { Variables: { userId: number; isGuest: boolean } };

/** The verified account travels from the session check to the app's routes in the bindings, which clients can't set. */
export type AccountBindings = { account?: Account };

export const currentUser: MiddlewareHandler<CurrentUserEnv & { Bindings: AccountBindings }> = async (c, next) => {
  const account = c.env?.account;
  if (!account) return c.json({ error: { code: 'not_signed_in', message: 'Sign in or try the demo first.' } }, 401);
  c.set('userId', account.id);
  c.set('isGuest', account.kind === 'guest');
  await next();
};

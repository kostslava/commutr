// Who is calling, and simple in-memory request windows for the sign-in endpoints.
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';
import { isIP } from 'node:net';

/**
 * The visitor's address, used only to share rate limits. Vercel and Render put the visitor
 * first in X-Forwarded-For. Someone calling the server directly can put anything there, so
 * this is a courtesy limit: the server-wide limits (guest creation per minute, provider
 * ceilings in chat/usage.ts) are what hold against abuse.
 */
export function clientIp(c: Context): string {
  const forwarded = c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ?? '';
  let ip = isIP(forwarded) ? forwarded : '';
  if (!ip) {
    try {
      ip = getConnInfo(c).remote.address ?? '';
    } catch {
      /* no socket (in-process tests) */
    }
  }
  ip = ip.toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
  if (isIP(ip) !== 6) return ip || 'unknown';
  // One household or phone holds a whole IPv6 /64.
  const [head = '', tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/** At most `max` calls per key in `windowMs`. take() returns 0 when allowed, else seconds to wait. */
export function rateWindow(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return {
    take(key: string, now = Date.now()): number {
      if (hits.size > 5000) for (const [k, times] of hits) if (now - times[times.length - 1]! >= windowMs) hits.delete(k);
      const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      if (recent.length >= max) return Math.max(1, Math.ceil((windowMs - (now - recent[0]!)) / 1000));
      recent.push(now);
      hits.set(key, recent);
      return 0;
    },
  };
}

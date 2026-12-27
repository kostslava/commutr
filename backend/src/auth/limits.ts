// Who is calling, and simple in-memory request windows for the sign-in endpoints.
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';
import { isIP } from 'node:net';
import { trustedProxyHops } from './config.js';

/**
 * Two addresses for each request, used only to share rate limits.
 *
 * In production a request passes Vercel, then Render (which sits behind Cloudflare). Vercel
 * replaces X-Forwarded-For with the visitor's address; Render only adds to whatever it gets.
 * So the header reads "visitor, Vercel, ..." for the app, and "anything the caller typed,
 * caller, ..." for someone calling Render directly. The two look alike, so:
 * - visitor: the entry TRUSTED_PROXY_HOPS places from the end. Right for people using the app,
 *   but a direct caller can invent it, so it only gets the tighter, friendlier limits.
 * - connection: who connected to Render, from CF-Connecting-IP, which Cloudflare overwrites.
 *   Can't be invented there, but everyone coming through one Vercel server shares it, so its
 *   limits are looser.
 * Server-wide limits sit behind both.
 */
export function clientAddress(c: Context): { visitor: string; connection: string } {
  let socket = '';
  try {
    socket = getConnInfo(c).remote.address ?? '';
  } catch {
    /* no socket (in-process tests) */
  }
  const hops = trustedProxyHops();
  if (hops === 0) return { visitor: normalize(socket), connection: normalize(socket) };

  const chain = [...(c.req.header('X-Forwarded-For') ?? '').split(',').map((s) => s.trim()).filter(Boolean), socket];
  // A shorter chain than expected: take its first entry.
  const visitor = chain[Math.max(0, chain.length - 1 - hops)]!;
  const connecting = c.req.header('CF-Connecting-IP')?.trim() ?? '';
  const connection = isIP(connecting) ? connecting : (chain[Math.max(0, chain.length - hops)] ?? socket);
  return { visitor: normalize(isIP(visitor) ? visitor : isIP(connection) ? connection : socket), connection: normalize(isIP(connection) ? connection : socket) };
}

function normalize(address: string): string {
  const ip = address.toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
  if (isIP(ip) !== 6) return ip || 'unknown';
  // One household or phone holds a whole IPv6 /64.
  const [head = '', tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/**
 * At most `max` counted calls per key in `windowMs`. check() returns 0 when there is room, else
 * the seconds to wait. take() is check() that also counts the call when there is room.
 */
export function rateWindow(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  const recentHits = (key: string, now: number) => (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  const wait = (recent: number[], now: number) => (recent.length >= max ? Math.max(1, Math.ceil((windowMs - (now - recent[0]!)) / 1000)) : 0);
  return {
    check: (key: string, now = Date.now()) => wait(recentHits(key, now), now),
    take(key: string, now = Date.now()): number {
      if (hits.size > 5000) for (const [k, times] of hits) if (now - times[times.length - 1]! >= windowMs) hits.delete(k);
      const recent = recentHits(key, now);
      const seconds = wait(recent, now);
      if (seconds) return seconds;
      recent.push(now);
      hits.set(key, recent);
      return 0;
    },
  };
}

// What Muta does when Gemini can't answer (no key, an error, a used-up quota): a short table
// of rules for the most common requests. Anything else gets an honest "here is what I can do".
//
// Account answers read the same tools Gemini uses. Actions are only requested, exactly like
// Gemini's: they pass actionFor() and the browser validates and runs them.

import type { DB } from '../db.js';
import { SUGGESTED_PLACES } from '../demoPlaces.js';
import { runTool } from './tools.js';

const clean = (s: string) => s.toLowerCase().replace(/[’‘`]/g, "'").replace(/[?!.,]+(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// --- The user's own numbers -----------------------------------------------------------

type Status = { points: number; eco_score: number; streak_days: number; points_today: number; daily_cap: number };
type Reward = { title: string; merchant: string; points_cost: number; redeemed_today?: boolean; eco_needed?: number; points_needed?: number };

const ACCOUNT_RULES: { when: RegExp; say: (db: DB, userId: number) => string }[] = [
  {
    when: /\b(locked|unlock)\b/,
    say: (db, id) => {
      const r = (runTool(db, id, 'get_locked_rewards').rewards as Reward[])[0];
      if (!r) return 'None of your rewards are locked right now.';
      const needs = [r.points_needed ? plural(r.points_needed, 'more point') : '', r.eco_needed ? `${r.eco_needed} more on your eco score` : ''].filter(Boolean).join(' and ');
      return `${r.title} at ${r.merchant} still needs ${needs}. Rewards shows the rest.`;
    },
  },
  {
    when: /\b(rewards?|afford|redeem|enough points)\b/,
    say: (db, id) => {
      const list = (runTool(db, id, 'get_affordable_rewards').rewards as Reward[]).filter((r) => !r.redeemed_today);
      if (!list.length) return `You have ${plural((runTool(db, id, 'get_my_status') as Status).points, 'point')}, and nothing is ready to redeem right now.`;
      return `You can redeem ${list.slice(0, 3).map((r) => `${r.title} (${r.points_cost} points)`).join(', ')}. These are demo rewards.`;
    },
  },
  {
    when: /\bclubs?\b/,
    say: (db, id) => {
      const clubs = runTool(db, id, 'get_clubs').clubs as { club: string; my_steps_this_week: number; progress_percent: number }[];
      if (!clubs.length) return "You aren't in a club yet. Community has the list.";
      return clubs.slice(0, 2).map((c) => `${c.club} is at ${c.progress_percent}% of its weekly goal, with ${plural(c.my_steps_this_week, 'step')} from you.`).join(' ');
    },
  },
  {
    when: /\btrips?\b/,
    say: (db, id) => {
      const { n } = db.prepare("SELECT COUNT(*) AS n FROM trips WHERE user_id = ? AND status = 'finished'").get(id) as { n: number };
      const last = db.prepare("SELECT mode, distance_km, points_awarded FROM trips WHERE user_id = ? AND status = 'finished' ORDER BY ended_at DESC, id DESC LIMIT 1").get(id) as { mode: string; distance_km: number | null; points_awarded: number | null } | undefined;
      if (!last) return "You haven't finished a trip yet.";
      return `You've finished ${plural(n, 'trip')}. The latest was ${Math.round((last.distance_km ?? 0) * 10) / 10} km by ${last.mode === 'walk' ? 'foot' : last.mode}, for ${plural(last.points_awarded ?? 0, 'point')}.`;
    },
  },
  {
    when: /\bstreak\b/,
    say: (db, id) => {
      const s = runTool(db, id, 'get_my_status') as Status;
      return s.streak_days ? `You're on a ${s.streak_days}-day streak.` : 'You have no streak going yet. One green trip today starts it.';
    },
  },
  { when: /\beco\b/, say: (db, id) => `Your eco score is ${(runTool(db, id, 'get_my_status') as Status).eco_score} out of 100.` },
  {
    when: /\b(points?|balance|earned)\b/,
    say: (db, id) => {
      const s = runTool(db, id, 'get_my_status') as Status;
      return `You have ${plural(s.points, 'point')}. Today you've earned ${s.points_today} of up to ${s.daily_cap}.`;
    },
  },
];

/** An answer from the user's own account, or null when the message isn't about it. */
export function accountReply(db: DB, userId: number, message: string): string | null {
  const t = clean(message);
  if (!/\b(my|i|i've|i'm|me)\b/.test(t) || /^how (do|can|should|would) i\b/.test(t)) return null; // "how do I earn points" is a how-to
  return ACCOUNT_RULES.find((r) => r.when.test(t))?.say(db, userId) ?? null;
}

// --- Requests to do something -----------------------------------------------------------

export type RuleRequest = { reply: string; action?: { name: string; args: Record<string, unknown> } };

const MODES: [RegExp, string][] = [
  [/^(walk|walking|foot)$/, 'walk'],
  [/^(bike|biking|bicycle|cycle|cycling|bike ride)$/, 'bike'],
  [/^(scooter|e-scooter)$/, 'scooter'],
  [/^(bus|transit|ion|train|lrt|bus ride)$/, 'transit'],
  [/^(car|drive)$/, 'car'],
];
const modeOf = (w: string | undefined) => (w ? MODES.find(([re]) => re.test(w))?.[1] : undefined);
const MODE_WORDS = 'walk|walking|foot|bike ride|bike|biking|bicycle|cycle|cycling|e-scooter|scooter|bus ride|bus|transit|ion|train|lrt|car|drive';
const HOW: Record<string, string> = { walk: 'on foot', bike: 'by bike', transit: 'by bus' };
const PAGES: Record<string, string> = { home: 'Home', map: 'Explore', explore: 'Explore', wallet: 'Wallet', rewards: 'Rewards', shop: 'Rewards', community: 'Community', clubs: 'Community' };

const POLITE = /^((hey|hi|ok|okay|muta|please|can you|could you|i want to|i'd like to|i would like to|let's|lets) )+/;
const START = new RegExp(`^(?:start|begin|track|record|go for)(?: me)?(?: a| an| my| the)?(?: new)?(?: (${MODE_WORDS}))?(?: (?:trip|ride|journey))?(?: now)?$`);
const FINISH = /^(?:(?:finish|end|stop|complete)(?: my| the| this)?(?: current)?(?: (?:walk|bike|scooter|bus|transit|car))?(?: (?:trip|ride|journey|tracking|walk))?|i'm (?:done|here)|i(?:'ve| have) arrived)(?: now)?$/;
const OPEN = /^(?:open|show|show me|go to|take me to)(?: the| my)? (home|map|explore|wallet|rewards|shop|community|clubs)(?: page| screen| tab)$|^(?:open|show|show me)(?: the| my)? (map|explore|wallet|rewards|shop|community)$|^go to(?: the| my)? (map|explore|wallet|rewards|community)$/;
const GO = new RegExp(`^(?:(?:take|get|bring) me|go|navigate|directions|route|plan (?:a|my) (?:trip|route)|how do i get|(${MODE_WORDS})(?: me)?) (?:to )?(home.*|(?<= to ).+)$`);
const BY = new RegExp(`(?:^| )(?:by|on|using|via)(?: the| a)? (${MODE_WORDS})(?= from |$)`);

const isSuggested = (name: string) => SUGGESTED_PLACES.some((p) => [p.name, ...p.aliases].some((n) => clean(n) === clean(name.replace(/^the /i, ''))));

/** A clear request to go somewhere, start or finish a trip, or open a screen; else null. */
export function requestFor(message: string, activeTrip: string | null): RuleRequest | null {
  const t = clean(message).replace(POLITE, '').replace(/ (please|muta|now)$/, '');

  if (FINISH.test(t)) return activeTrip ? { reply: `Finishing your ${activeTrip} trip.`, action: { name: 'finish_trip', args: {} } } : { reply: "You don't have a trip going right now." };

  const start = t.match(START);
  if (start) {
    if (activeTrip) return { reply: `You already have a ${activeTrip} trip going. Say "finish my trip" first.` };
    const mode = modeOf(start[1]);
    if (mode) return { reply: `Starting a ${mode} trip.`, action: { name: 'start_trip', args: { mode } } };
    if (/\b(trip|journey|ride)$/.test(t)) return { reply: 'How are you travelling: walk, bike, scooter, transit or car?' };
    return null;
  }

  const open = t.match(OPEN);
  if (open) {
    const page = PAGES[(open[1] ?? open[2] ?? open[3])!]!;
    return { reply: `Opening ${page}.`, action: { name: 'navigate', args: { page } } };
  }

  const go = t.match(GO);
  const by = t.match(BY);
  let place = (go ? go[2]! : t).replace(BY, '').trim();
  let origin: string | undefined;
  const from = place.match(/^(.+?) from (.+)$/);
  if (from) [place, origin] = [from[1]!, from[2]!];
  place = place.replace(/^the /, '');
  if (!go && !isSuggested(place)) return null; // a bare name only counts when we know the place
  if (/^(there|it|that|this|that one|this one|that place|somewhere|anywhere)( .*)?$/.test(place)) return { reply: 'Which place do you mean? Tell me its name.' };
  const mode = modeOf(by?.[1] ?? go?.[1]);
  if (mode && !HOW[mode]) return { reply: 'I can plan routes on foot, by bike or by bus. Which one?' };
  const name = SUGGESTED_PLACES.find((p) => [p.name, ...p.aliases].some((n) => clean(n) === place))?.name ?? place;
  return {
    reply: `Here's the way to ${name}${mode ? ` ${HOW[mode]}` : ''}.`,
    action: { name: 'plan_trip', args: { destination: name, ...(origin && !/^(here|my location)$/.test(origin) ? { origin_name: origin.slice(0, 120) } : {}), ...(mode ? { mode } : {}) } },
  };
}

// --- Last resort --------------------------------------------------------------------------

/** For the plain chat, which can't run anything in the app. */
export const FALLBACK_REPLY = "I can't answer that one. Ask about your points, eco score, streak, rewards, clubs or trips, or how Commutr works.";
/** For Muta, which can. */
export const MUTA_FALLBACK_REPLY = 'I can\'t answer that one. I can tell you your points, streak, rewards or trips, plan a route ("take me to Victoria Park by bike"), or start and finish a trip.';

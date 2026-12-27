// Every trip-planner number lives here. The planner's per-user limit and its share
// of the Gemini ceilings are in ../chat/config.ts (USER_LIMITS.plan,
// PLANNER_MAX_GEMINI_CALLS), next to the other Gemini limits.

const env = process.env;

/** Whole request, from arrival to response (geocoding, Gemini, fallback). */
export const PLAN_BUDGET_MS = 8_000;
/**
 * The same for POST /api/companion/plan (Muta), counted from arrival and including the
 * origin and destination look-ups. Shorter so a voice answer never stalls: Gemini still
 * runs whenever enough time is left (see plan.ts), else the computed answer comes sooner.
 */
export const COMPANION_PLAN_BUDGET_MS = 6_000;
/** Kept back from the budget so the computed fallback always has time to run. */
export const FALLBACK_RESERVE_MS = 400;
/** Max wait for Nominatim inside one plan. */
export const GEOCODE_TIMEOUT_MS = 2_500;

// --- Plan cache (in memory only: never written to disk or logged) ----------------

/** How long a Gemini plan is reused for the same user, destination and origin (~100 m). 0 = off. */
export const PLAN_CACHE_MS = env.PLAN_CACHE_OFF === '1' ? 0 : 5 * 60_000;
/** Most plans kept; the oldest is dropped first. */
export const PLAN_CACHE_MAX = 200;

// --- Distance and time: straight line x detour factor -------------------------

/** Real streets are longer than the straight line. */
export const DETOUR = { walk: 1.3, bike: 1.25 } as const;
/** km/h */
export const SPEED_KMH = { walk: 5, bike: 15, bus: 20 } as const;

/** Options offered only up to these route lengths (km). */
export const WALK_MAX_KM = 6;
export const BIKE_MAX_KM = 25;
/** Below this, only walking is offered. */
export const WALK_ONLY_BELOW_KM = 0.4;
/** Destinations farther than this (straight line) are refused: outside the planner's area. */
export const MAX_TRIP_KM = 40;

// --- Street routes (Valhalla, see street.ts) -----------------------------------

/** Read per request, so tests can point it at the mock. "off" = always estimate. */
export const valhallaBaseUrl = () => process.env.VALHALLA_BASE_URL || 'https://valhalla1.openstreetmap.de';
export const VALHALLA_CLIENT_ID = 'commutr-demo';
/** One request; also the longest a caller waits for a route. */
export const STREET_TIMEOUT_MS = Number(env.STREET_TIMEOUT_MS || 2_500);
/** Whole-server ceiling: this many a second on average, with short bursts. */
export const STREET_PER_SECOND = Number(env.STREET_PER_SECOND || 2);
export const STREET_BURST = Number(env.STREET_BURST || 8);
/** Longer queue than this: answer with an estimate instead. */
export const STREET_MAX_QUEUE_MS = 1_000;
export const STREET_CACHE_MS = 6 * 60 * 60_000;
export const STREET_CACHE_MAX = 500;
/** "No route" and unusable answers are asked again after this. */
export const STREET_NO_ROUTE_CACHE_MS = 60_000;
/** After this many failures in a row, leave the server alone for a while. */
export const STREET_FAILURES_BEFORE_REST = 3;
export const STREET_REST_MS = Number(env.STREET_REST_MS || 20_000);
/** The nearest street must be this close to each end. */
export const STREET_MAX_SNAP_M = 150;
/** Longest believable route: straight line x this + the extra (e.g. going round an expressway). */
export const STREET_MAX_DETOUR = 5;
export const STREET_EXTRA_DETOUR_KM = 2;
/** All street routes of one set of options; estimates fill in for whatever is late. */
export const STREET_OPTIONS_BUDGET_MS = 3_000;
/** Bus candidates that get real walking routes, and how much better the next one must look. */
export const MAX_TRANSIT_REFINED = 3;
export const TRANSIT_REFINE_SLACK_MIN = 1;
/** Closer than this, there is nothing to route. */
export const STREET_MIN_M = 15;

// --- Transit (direct routes only, no transfers) --------------------------------

/** Stops this close (straight line) to the origin or destination are candidates. */
export const STOP_SEARCH_M = 800;
/** A stop counts as served by a route when it is this close to the route's shape. */
export const STOP_ON_SHAPE_M = 60;
/** Route + direction + boarding stop candidates checked for the next bus (fastest by walk + ride time first). */
export const MAX_TRANSIT_CANDIDATES = 20;
/** Ride must be at least this long, or transit isn't worth offering. */
export const MIN_RIDE_KM = 0.8;
/** Wait assumed when there's no live prediction (minutes). */
export const DEFAULT_WAIT_MIN = 10;
/** Predictions further out than this are ignored (minutes). */
export const MAX_WAIT_MIN = 60;

// --- Computed recommendation (used when Gemini is not) --------------------------

/** walk if <= this km, else bike if <= BIKE_RECOMMEND_MAX_KM, else transit if offered, else bike. */
export const WALK_RECOMMEND_MAX_KM = 2;
export const BIKE_RECOMMEND_MAX_KM = 8;

/**
 * Rough CO2 of an average petrol car, kg per km, for the eco notes only (an
 * approximation; never used for points or the eco score).
 */
export const CAR_KG_CO2_PER_KM = 0.17;

// --- Gemini's final answer --------------------------------------------------------

export const SUMMARY_MAX_CHARS = 300;
export const ECO_NOTE_MAX_CHARS = 160;

// --- Nominatim (OpenStreetMap search) -------------------------------------------

/** Read per request, so tests can point it at the mock after this module loaded. */
export const nominatimBaseUrl = () => process.env.NOMINATIM_BASE_URL || 'https://nominatim.openstreetmap.org';
export const NOMINATIM_USER_AGENT = 'Commutr/0.1 (hackathon demo)';
/** Nominatim's usage policy: at most 1 request per second. A little margin on top. */
export const NOMINATIM_MIN_INTERVAL_MS = 1_100;
/** Boot warm-up (low priority): at most one search this often... */
export const BACKGROUND_INTERVAL_MS = Number(env.GEOCODE_BACKGROUND_INTERVAL_MS || 3_000);
/** ...and only when no user search started this recently... */
export const BACKGROUND_QUIET_MS = Number(env.GEOCODE_BACKGROUND_QUIET_MS || 3_000);
/** ...checked this often; after this long waiting it goes ahead anyway (still 1 per second). */
export const BACKGROUND_POLL_MS = 200;
export const BACKGROUND_MAX_WAIT_MS = 60_000;
export const GEOCODE_CACHE_MS = 24 * 60 * 60_000;
/** Places a search showed one person (shown.ts): how long each name leads back to that exact place. */
export const SHOWN_SHORT_NAME_MS = 30 * 60_000;
export const SHOWN_FULL_NAME_MS = 24 * 60 * 60_000;
export const SHOWN_MAX_NAMES = 60;
export const SHOWN_MAX_USERS = 1_000;
/** Places pre-loaded by npm run geocode:warm (src/planner/places-warm.ts) stay this long. */
export const GEOCODE_WARM_MS = 30 * 24 * 60 * 60_000;
/**
 * Place searches are limited to this box around Kitchener-Waterloo (west, north, east,
 * south): Nominatim is asked with bounded=1, and any result outside it is dropped
 * anyway. Excludes Guelph and Cambridge; includes Conestoga Doon, St. Jacobs Market
 * and RIM Park.
 */
export const KW_VIEWBOX = { west: -80.62, north: 43.53, east: -80.37, south: 43.37 };
export const inKwArea = (lat: number, lng: number) =>
  lat >= KW_VIEWBOX.south && lat <= KW_VIEWBOX.north && lng >= KW_VIEWBOX.west && lng <= KW_VIEWBOX.east;
export const OUTSIDE_AREA_MESSAGE = 'Commutr only plans trips inside Kitchener-Waterloo.';
export const OSM_ATTRIBUTION = 'Search: © OpenStreetMap contributors (Nominatim)';

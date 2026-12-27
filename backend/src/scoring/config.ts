// Every tunable scoring number lives here. Change values in this file only.
//
//   points = verified_km x MODE_RATES[mode] x confidence x trust_multiplier
//            (rounded, then limited by DAILY_POINTS_CAP)
//
// Confidence starts at 1.0; each failed check subtracts its PENALTIES entry
// (floor 0). Below LOW_CONFIDENCE the trip earns nothing and lowers trust.

export type Mode = 'walk' | 'bike' | 'scooter' | 'transit' | 'car';
export const MODES: readonly Mode[] = ['walk', 'bike', 'scooter', 'transit', 'car'];

// --- Points ------------------------------------------------------------------

/** Points per verified km. Transit includes the paid-fare incentive. */
export const MODE_RATES: Record<Mode, number> = { walk: 10, bike: 6, scooter: 4, transit: 12, car: 0 };

/** Max points per user per Toronto calendar day (by the day the trip ended). */
export const DAILY_POINTS_CAP = 200;

/** Confidence below this: 0 points, trust drops, no eco penalty. */
export const LOW_CONFIDENCE = 0.3;

// --- Speed limits (km/h) -----------------------------------------------------

export type SpeedLimits = {
  /** Average moving speed above this flags `speed_too_high`. */
  avgMaxKmh: number;
  /** Any rolling window of BURST_WINDOW_SEC above this flags `car_like_burst`. null = no check. */
  carBurstKmh: number | null;
  /** A segment of at least JUMP_MIN_DISTANCE_M faster than this is an impossible jump. */
  jumpKmh: number;
  /** A location gap (see GAP_SEC) counts only if its average speed is at most this. */
  gapMaxKmh: number;
  /** Distance inside any rolling window of BURST_WINDOW_SEC averaging more than this earns nothing. */
  sustainedMaxKmh: number;
};

export const SPEED_LIMITS: Record<Exclude<Mode, 'car'>, SpeedLimits> = {
  walk: { avgMaxKmh: 12, carBurstKmh: 20, jumpKmh: 25, gapMaxKmh: 7, sustainedMaxKmh: 14 }, // 12 still allows jogging
  bike: { avgMaxKmh: 30, carBurstKmh: 45, jumpKmh: 70, gapMaxKmh: 25, sustainedMaxKmh: 35 },
  scooter: { avgMaxKmh: 28, carBurstKmh: 40, jumpKmh: 60, gapMaxKmh: 25, sustainedMaxKmh: 32 },
  transit: { avgMaxKmh: 70, carBurstKmh: null, jumpKmh: 130, gapMaxKmh: 70, sustainedMaxKmh: 130 },
};

/** Length of the rolling window used to detect car-like bursts. */
export const BURST_WINDOW_SEC = 60;

// --- Location gaps and vehicle stretches --------------------------------------

/** More than this between two usable points is a gap (locked phone, tunnel, bad accuracy). Phones normally report every 1-15 s while moving. */
export const GAP_SEC = 30;
/** After standing still for at least this long, the next movement is timed from the last fix, not from the start of the wait. (Sooner if that one step is already a full move.) */
export const WAIT_SPLIT_SEC = 15;
/** A straight-line speed above carBurstKmh for this long marks a vehicle even when stops pull the 60 s average down. */
export const VEHICLE_WINDOW_SEC = 15;
/** Slow bits shorter than this between two vehicle stretches (bus stops, red lights, phone waking up) earn nothing. */
export const VEHICLE_MERGE_SEC = 180;
/** The same at the very start or end of a trip: pulling out of or into a stop is part of the ride. */
export const VEHICLE_EDGE_SEC = 60;

/** A segment must cover at least this much to count as a jump (filters small GPS glitches). */
export const JUMP_MIN_DISTANCE_M = 500;

// --- Data quality ------------------------------------------------------------

/** Points with accuracy worse (larger) than this are dropped. */
export const MAX_ACCURACY_M = 50;

/** Points closer in time than this to the last used one are skipped: at one fix a second, GPS wobble alone looks like speed. */
export const MIN_STEP_SEC = 4;

/** Movement smaller than this, or than MOVE_ACCURACY x the reported accuracy, from the last counted point is GPS jitter. */
export const MIN_MOVE_M = 10;
export const MOVE_ACCURACY = 1.5;

/** A phone lying still wobbles; a person going somewhere gets away. Movement counts only as part of a stretch of at
 *  most TRAVEL_WINDOW_SEC (or one step between two fixes) that ends this far from where it began ... */
export const TRAVEL_WINDOW_SEC = 120;
export const TRAVEL_MIN_M = 30;
/** ... or this many times the worse reported accuracy of its two ends, if that is more. */
export const TRAVEL_ACCURACY = 3;

/** Out-and-back GPS spikes: at most this many points ... */
export const SPIKE_MAX_POINTS = 3;
/** ... between two good fixes at most this far apart in time are dropped. */
export const SPIKE_MAX_SEC = 60;

/** Fewer usable points than this flags `too_few_points`. */
export const MIN_POINTS = 5;

/** `poor_accuracy` when more than this share of points was dropped ... */
export const POOR_ACCURACY_DROPPED_SHARE = 0.5;
/** ... or the median accuracy of the kept points is worse than this. */
export const POOR_ACCURACY_MEDIAN_M = 30;

/** `constant_speed` when speed varies less than this (coefficient of variation) ... */
export const CONSTANT_SPEED_MAX_CV = 0.05;
/** ... over at least this many moving segments. */
export const CONSTANT_SPEED_MIN_SEGMENTS = 10;

// --- Context checks ----------------------------------------------------------

/** `far_from_last_trip` when the trip starts farther than this from the previous trip's end ... */
export const FAR_START_KM = 2;
/** ... and the previous trip ended less than this long before. */
export const FAR_START_WINDOW_MIN = 60;

/** The ride of a transit trip (its vehicle-speed part) must start and end within this distance of a GRT stop. */
export const STOP_RADIUS_M = 200;
/** The same when the ride began or ended unseen in a gap: the planner sends people up to this far to a stop. */
export const STOP_RADIUS_GAP_M = 800;

/** speed_too_high and car_like_burst look at what is left once vehicle stretches are out, unless less than this share
 *  of the distance is left. Then the trip was a vehicle ride: both look at all of it, and trust drops. */
export const HONEST_MIN_SHARE = 0.05;

// --- Confidence penalties (subtracted from 1.0) -------------------------------

export const PENALTIES = {
  speed_too_high: 0.5,
  car_like_burst: 0.6,
  impossible_jump: 0.5, // once, however many jumps
  too_few_points: 0.5,
  poor_accuracy: 0.2,
  constant_speed: 0.5,
  far_from_last_trip: 0.2,
  transit_start_not_near_stop: 0.4,
  transit_end_not_near_stop: 0.4,
} as const;

// --- Trust multiplier --------------------------------------------------------

/** Subtracted when a trip scores below LOW_CONFIDENCE. */
export const TRUST_DROP = 0.15;
/** Trust never goes below this, so users can recover. */
export const TRUST_FLOOR = 0.4;
/** Added per clean trip (confidence >= CLEAN_TRIP_CONFIDENCE and verified km >= CLEAN_TRIP_MIN_KM), up to 1.0. */
export const TRUST_RECOVERY = 0.02;
export const CLEAN_TRIP_CONFIDENCE = 0.8;
export const CLEAN_TRIP_MIN_KM = 0.5;

// --- Eco score (0-100) -------------------------------------------------------

/** Car trips lower the eco score by this many points per km (rounded) ... */
export const ECO_PENALTY_PER_CAR_KM = 0.5;
/** ... at least this much ... */
export const ECO_PENALTY_MIN = 1;
/** ... and at most this much per trip. */
export const ECO_PENALTY_MAX = 10;

/** Green trips (non-car, confidence >= LOW_CONFIDENCE, verified km >= ECO_RECOVERY_MIN_KM) add this ... */
export const ECO_RECOVERY_PER_TRIP = 1;
export const ECO_RECOVERY_MIN_KM = 1;
/** ... up to this much per Toronto day. */
export const ECO_RECOVERY_MAX_PER_DAY = 3;

// --- Streaks and clubs -------------------------------------------------------

/** A streak day needs one finished non-car trip with confidence >= LOW_CONFIDENCE and at least this many verified km. */
export const STREAK_MIN_KM = 0.5;

/** Club progress: walk trips only, verified km x this. */
export const STEPS_PER_WALK_KM = 1300;

// --- Destination and arrival --------------------------------------------------

/** A usable point this close to the destination means arrived: typical phone error (10-30 m) plus the distance from a building's map pin to its door. */
export const ARRIVAL_RADIUS_M = 60;
export const DEST_NAME_MAX = 120;

/** Guest-only simulated trips: allowed length. The start is backdated by this much. */
export const SIMULATE_MIN_SEC = 30;
export const SIMULATE_MAX_SEC = 7200;

// --- Input limits ------------------------------------------------------------

/** Max points per POST /api/trips/:id/points request. */
export const MAX_POINTS_PER_BATCH = 500;
/** Max points stored per trip. */
export const MAX_POINTS_PER_TRIP = 10_000;
/** Allowed clock drift for point timestamps (before the trip start / after now). */
export const CLOCK_SLACK_SEC = 60;

# Commutr API contract

Owned by the backend (Shahmeer). The frontend agent must not edit this file. If the frontend needs a change, tell your human, who asks the backend owner. See AGENTS.md.

**Status: every endpoint is built.** Shapes of built endpoints only change after an announcement.

> **Changed (2026-11-07):** added the five [Muta companion endpoints](#muta-companion-the-in-app-assistant) (`/api/companion/*`, added with the Muta PR #14). Corrected the transit rate to **12 points per km** (the code has used 12 since PR #14; this file said 3). The `/api/agent/*` webhook endpoints are now **legacy**: still built, but the frontend doesn't use them.
>
> **Changed (2026-11-08):** added [`POST /api/companion/route-safety`](#post-apicompanionroute-safety--street-photo-safety-rating-for-a-demo-route--built): Gemini street-photo safety ratings for 4 precomputed demo routes (Mapillary imagery, CC BY-SA 4.0).
>
> **Changed (2026-11-08, later):** limits for a public demo, where every visitor is demo user 1. The plan limit is now **10 a minute, 300 a day**. [`POST /api/companion/discover`](#post-apicompaniondiscover--find-real-places-in-kw--built) has **its own** limit (10 a minute, 300 a day) and no longer uses planning slots. Every `/api/companion/*` 429 now has `retry_after_sec` and a `Retry-After` header. [`POST /api/companion/plan`](#post-apicompanionplan--plan-a-trip-and-preload-the-map--built) has a **6 s** budget from arrival (look-ups included), so its computed fallback comes sooner; Gemini still runs when there's time. The boot place warm-up now runs at low priority and never delays a user's search.
>
> **Changed (2026-11-08, discover distances):** [`POST /api/companion/discover`](#post-apicompaniondiscover--find-real-places-in-kw--built) keeps its fields and adds `origin`, `target_km` and, per place, `lat`, `lng`, `distance_km`, `walk_km`, `walk_minutes` and `walkable`. It reads a distance from the query ("about 2 km"), returns up to 5 places closest to it (or nearest first), says honestly when nothing is close, and accepts an optional `origin`. The search area is unchanged (Kitchener-Waterloo).

> **Changed (2026-12-26, breaking):** the fake `X-Demo-User` header is gone. Every user endpoint needs a [signed-in session](#sign-in-and-sessions): Google, or a private guest demo. Trips can carry a destination and the server decides arrival. Location gaps and vehicle-speed stretches no longer earn points. Plans return the street path they were measured on, and [`POST /api/route`](#post-apiroute--one-street-route--built) is new.

## Basics

- Base URL (local dev): `http://localhost:8787`. The port can be changed with the `PORT` env var.
- All app endpoints are under `/api`. `/health` is at the root.
- JSON in, JSON out. Send `Content-Type: application/json` on requests with a body.
- **Times:** ISO 8601 UTC strings, for example `"2026-11-07T14:05:00.000Z"`. Exception: streak dates are Toronto local dates, `"YYYY-MM-DD"`.
- **IDs** are integers.
- **Distances** are in km.
- **CORS:** any origin is allowed in development (`NODE_ENV` not `production`).

- **One backend instance only.** Each server keeps guests, rate limits and a synced copy of the accounts database in memory or on its own disk, and that copy only syncs on its own writes. A second instance would show old points and lose guests.

### Sign-in and sessions

A session is the HttpOnly cookie `commutr_session`. Browsers send it on their own because the app and `/api` share an origin (Vite proxy locally, Vercel rewrite in production).

- Every request that isn't GET or HEAD needs the header `X-Commutr: 1` (stops other sites from acting as the user). Not needed on `/api/agent/*`.
- **Users** sign in with Google and live in the accounts database: Turso when `TURSO_DATABASE_URL` is set, else a local file. They are identified by Google's account id, never by email. Sessions last 30 days.
- **Guests** each get a private in-memory copy of the demo data (Alex Demo, 3,200 points). Nothing is shared between guests or with users. A guest ends after 24 idle hours or when the server restarts. Each guest's demo holds at most 2 MB, 100 trips and 12,000 GPS points; past that, saving returns 409 `demo_full` until `POST /api/me/reset`.
- `X-Commutr-Account: <account id>` is optional: the account the page is showing. If the session now belongs to another account (signed in again in another tab), the request returns 409 `account_changed` and does nothing.

| Endpoint | Returns |
|---|---|
| `GET /api/auth/config` | `{ google_client_id, fake_google, accounts_ready, nonce }`. `accounts_ready` is false while the accounts database can't be reached. Also sets the nonce cookie, so call it once per sign-in screen. |
| `GET /api/auth/session` | `{ account: null }` or `{ account: { kind: "user" or "guest", id, name, email } }`. Never 401. |
| `POST /api/auth/google` `{ credential }` | `{ account }`. With `AUTH_FAKE_GOOGLE=1` (development only) `credential` is `fake:<id>:<Name>`. |
| `POST /api/auth/guest` `{}` | `201 { account }`, or 429 `rate_limited` with `retry_after_sec` (20 per address per 10 minutes, 60 a minute overall). |
| `POST /api/auth/logout` `{}` | `{ ok: true }` |

In production without Turso, Google sign-in is off (503 `accounts_unavailable`), because the host's disk is wiped on restart. If Turso can't be reached, everything that needs a user's account (including `GET /api/auth/session` with a user cookie) returns 503 `accounts_unavailable` with `retry_after_sec`; the user is not signed out. A write that timed out may still have been saved, so check before repeating it. Guests still work in both cases.

### Errors

Errors always use this shape, with a matching HTTP status:

```json
{ "error": { "code": "not_signed_in", "message": "Sign in or start a demo first" } }
```

| Status | `code` | When |
|---|---|---|
| 401 | `not_signed_in` | No session, or it expired |
| 403 | `bad_request_origin` | A write without `X-Commutr: 1` |
| 409 | `account_changed` | `X-Commutr-Account` doesn't match the session |
| 409 | `demo_full` | A guest's demo reached its size limit |
| 413 | `too_large` | Body over 256 KB (photo and voice uploads have their own limits) |
| 503 | `accounts_unavailable` | The accounts database can't be reached: try again after `retry_after_sec` |
| 400 | `validation_error` | Bad request body or params *(built)* |
| 404 | `not_found` | Trip, reward, club or location doesn't exist, or isn't yours *(built)* |

Endpoint-specific codes are listed with each endpoint.

---

## Health

### `GET /health` — **built**

```json
{ "ok": true }
```

---

## Trips

The user picks the mode **before** the trip. While the app is open in the foreground, the frontend sends GPS points in batches, then finishes the trip. The backend scores it and updates points, trust, eco score, streak and club steps.

`mode` is one of `"walk" | "bike" | "scooter" | "transit" | "car"`.

**Sparse points are fine.** Browsers pause GPS in the background, so gaps are expected. A gap alone never lowers confidence.

**What a gap earns.** A gap is more than 30 s between usable points. It earns points only if its average speed (straight line over time) is plausible for the mode: walk 7, bike 25, scooter 25, transit 70 km/h. Otherwise that stretch earns nothing (`gap_not_counted`) and the rest of the trip still counts. Stretches recorded at vehicle speed earn nothing either (`fast_part_not_counted`). Neither flag lowers confidence, and speed penalties judge only what is left, unless almost nothing is left. No more time is scored than really passed between start and finish. Movement smaller than the reported GPS error doesn't count, and lone out-and-back GPS spikes are dropped. On transit trips the 200 m stop check applies where the ride starts and ends (800 m if that part fell in a gap), and distance outside the ride is paid at the walking rate. Numbers: `backend/src/scoring/config.ts`.

**Destination, arrival and simulated walks**
- `POST /api/trips` also takes `destination: { name, lat, lng }` (inside KW, name up to 120 characters) and, for guests only, `simulate: { duration_sec }` (30 to 7200): the trip is backdated by that long, so time-stamped points can be played back quickly and scored by the normal rules.
- `POST /api/trips/:id/points` also returns `arrived` and `remaining_m` (straight line). The server sets `arrived` when a point with accuracy of 50 m or better is within 60 m of the destination.
- `POST /api/trips/:id/finish` adds `arrived`, `destination` and `simulated` to `trip`. Points are awarded once: finishing again returns 409 `trip_not_active` with the original response in `result`.

### `POST /api/trips` — start a trip — **built**

Request:
```json
{ "mode": "walk" }
```

Response `201`:
```json
{ "id": 11, "mode": "walk", "status": "active", "started_at": "2026-11-07T14:05:00.000Z", "server_now": "2026-11-07T14:05:00.000Z" }
```

- `server_now` is the server's clock, so the app can correct a phone clock that is off before it sends points.
- The server sets `started_at`. Sending `started_at` returns `400`; it's only accepted in a test-only server mode.
- Errors: `400 validation_error` for an unknown mode.
- Errors: `409 trip_already_active` if the user already has an active trip. The response includes `"active_trip_id"`, so the frontend can resume or finish it.

### `POST /api/trips/:id/points` — add GPS points — **built**

Send batches, for example every 10–30 seconds and whenever the app comes back to the foreground. A batch holds 1 to 500 points, and a trip at most 10,000.

Request:
```json
{
  "points": [
    { "lat": 43.4723, "lng": -80.5449, "accuracy": 6, "timestamp": "2026-11-07T14:05:10.000Z" },
    { "lat": 43.4726, "lng": -80.5431, "accuracy": 8, "timestamp": "2026-11-07T14:05:40.000Z" }
  ]
}
```

- `accuracy` is in metres, from `GeolocationCoordinates.accuracy`. It may be `null` or left out.
- `timestamp` is the GPS fix time, from `GeolocationPosition.timestamp` converted to ISO.
- Points can arrive out of order; the backend sorts them.

Response `200`:
```json
{ "trip_id": 11, "accepted": 2, "rejected": 0, "total_points": 14, "server_now": "2026-11-07T14:05:41.000Z" }
```

`rejected` counts points that were well-formed but not stored, either because they're timestamped outside the trip or because the trip is full. A point is outside the trip if its time is before the trip start or after the current time, allowing 60 s for clock drift.

Errors:
- `400 validation_error`: malformed points (bad lat or lng, a non-ISO timestamp, a negative accuracy) or too many points.
- `404 not_found`: not your trip.
- `409 trip_not_active`: the trip is already finished.

### `POST /api/trips/:id/finish` — finish and score a trip — **built**

Request: an empty body `{}`.

Response `200`:
```json
{
  "trip": {
    "id": 11,
    "mode": "walk",
    "status": "finished",
    "started_at": "2026-11-07T14:05:00.000Z",
    "ended_at": "2026-11-07T14:31:00.000Z",
    "distance_km": 2.71,
    "confidence": 1,
    "points_awarded": 27,
    "capped": false,
    "flags": []
  },
  "user": { "points": 3227, "eco_score": 99 },
  "streak": { "current_days": 6, "longest_days": 12, "last_active_date": "2026-11-07", "active_today": true },
  "steps_added": 3526
}
```

Errors: `404 not_found` · `409 trip_not_active` (already finished).

**How a trip is scored.** Every number below can be tuned in `backend/src/scoring/config.ts`.

- **`distance_km`** is the *verified* distance. It counts no impossible jumps and nothing faster than the mode allows, so a "walk" doesn't earn for a car stretch. Points with accuracy worse than 50 m are dropped, and movements under 10 m are treated as GPS jitter.
- **`points_awarded`** = verified km × mode rate × confidence × the user's trust multiplier, rounded, then limited by the daily cap.
  - Mode rates per km: walk 10, bike 6, scooter 4, transit 12, car 0. (Transit includes a paid-fare incentive; the values live in `backend/src/scoring/config.ts`.)
  - **Daily cap: 200 points per Toronto calendar day.** `capped: true` means the cap cut this trip's points.
- **`confidence`** is between 0 and 1, or `null` for car trips, which aren't checked. It starts at 1, and each check that fails subtracts its penalty and adds a flag:

| Flag | Meaning | Penalty |
|---|---|---|
| `speed_too_high` | Average moving speed is too high for the mode (walk 12, bike 30, scooter 28, transit 70 km/h) | 0.5 |
| `car_like_burst` | Walk, bike or scooter going car-speed for a minute or more (over 20 / 45 / 40 km/h) | 0.6 |
| `impossible_jump` | The position jumped 500 m or more faster than possible (walk 25, bike 70, scooter 60, transit 130 km/h) | 0.5 |
| `too_few_points` | Fewer than 5 usable GPS points | 0.5 |
| `poor_accuracy` | More than half the points dropped, or median accuracy worse than 30 m | 0.2 |
| `constant_speed` | Suspiciously constant speed: less than 5% variation over 10+ segments | 0.5 |
| `far_from_last_trip` | Starts more than 2 km from where the previous trip ended, less than 60 min later | 0.2 |
| `transit_start_not_near_stop` | Transit trip doesn't start within 200 m of a GRT stop | 0.4 |
| `transit_end_not_near_stop` | Transit trip doesn't end within 200 m of a GRT stop | 0.4 |
| `stop_check_unavailable` | Stop data wasn't loaded, so the transit check was skipped | 0 (info only) |

**Side effects of finishing:**

| Case | Points | Trust multiplier | Eco score | Streak and club steps |
|---|---|---|---|---|
| Confidence ≥ 0.8 and ≥ 0.5 km | Yes | +0.02 (max 1.0) | +1 if ≥ 1 km (max +3 a day, max 100) | Yes |
| Confidence 0.3 to under 0.8 | Yes | No change | +1 if ≥ 1 km (same limits) | Yes |
| **Confidence below 0.3** | **0** | **−0.15** (min 0.4) | No change (not a car penalty) | No |
| **Car trip** | **0** | No change | **−0.5 per km**, rounded, between −1 and −10 per trip | No |

- **Streak:** a day counts with one finished non-car trip with confidence ≥ 0.3 and at least 0.5 verified km, by Toronto date. A trip the day after the last active day adds +1; a later trip restarts the streak at 1. Car trips never break a streak.
- **Club steps:** walk trips only (confidence ≥ 0.3) add verified km × 1,300 steps to every club the user is in. Club totals reset when a new Toronto week starts (Monday).

### `GET /api/trips?limit=20` — my trips, newest first — **built**

`limit` is between 1 and 100, and defaults to 20.

Response `200`:
```json
{
  "trips": [
    {
      "id": 3,
      "mode": "walk",
      "status": "finished",
      "started_at": "2026-11-05T13:00:00.000Z",
      "ended_at": "2026-11-05T13:22:00.000Z",
      "distance_km": 1.8,
      "confidence": 1,
      "points_awarded": 18,
      "flags": []
    }
  ]
}
```

Active trips appear too, with `ended_at`, `distance_km`, `confidence` and `points_awarded` set to `null`.

### `GET /api/trips/:id` — one trip with its GPS path — **built**

Response `200`: the same fields as a list item, plus
```json
{ "points": [ { "lat": 43.4655, "lng": -80.5228, "accuracy": 5, "timestamp": "2026-11-05T13:00:00.000Z" } ] }
```

The points are every stored point, sorted by time, including ones that scoring dropped. Errors: `404 not_found`.

---

## Me (profile, points, eco score)

### `GET /api/me` — **built**

Response `200`:
```json
{
  "id": 1,
  "name": "Alex Demo",
  "email": "alex@demo.commutr.test",
  "points": 3200,
  "eco_score": 98,
  "trust_multiplier": 1,
  "points_today": 40,
  "daily_cap": 200,
  "streak": { "current_days": 5, "longest_days": 12, "last_active_date": "2026-11-06", "active_today": false },
  "clubs": [
    {
      "id": 1,
      "name": "UW Walkers",
      "my_steps_this_week": 42300,
      "steps_this_week": 92350,
      "weekly_goal_steps": 150000,
      "progress": 0.616,
      "goal_reached": false
    }
  ],
  "saved_locations": [
    { "id": 1, "kind": "home", "label": "Builders Club", "lat": 43.450696, "lng": -80.492268 },
    { "id": 2, "kind": "favourite", "label": "Campus", "lat": 43.4723, "lng": -80.5449 }
  ]
}
```

| Field | Notes |
|---|---|
| `eco_score` | 0–100. Car trips lower it; green trips of 1 km or more raise it by 1 (at most +3 a day). See Trips. |
| `trust_multiplier` | 0.4–1.0. It multiplies trip points. It drops after a trip with confidence below 0.3, and recovers slowly with clean trips. |
| `points_today`, `daily_cap` | Trip points earned today (Toronto time) and the daily cap, for example "40 / 200 today" |
| `streak.current_days` | **Shows 0 if the last active day was before yesterday** (Toronto time); the streak is broken. `longest_days` is always kept. |
| `streak.active_today` | `true` if today already counts toward the streak |
| `clubs` | The clubs I'm in. `my_steps_this_week` is my share; `steps_this_week` is the club's total. Both follow the weekly reset. |
| `saved_locations` | The home comes first, then favourites. Same as `GET /api/locations`. |

A streak day is one finished non-car trip with confidence of at least 0.3 and at least 0.5 verified km, counted by Toronto date.

---

## Rewards

A reward is **locked** when the user's eco score is below `min_eco_score`, **even if they have enough points**. It is **affordable** when `points >= points_cost`. Each reward can be redeemed **once per day** (Toronto time) per user. All merchants and rewards are demo data, and redemption codes are demo codes.

### `GET /api/rewards` — **built**

Response `200`:
```json
{
  "rewards": [
    {
      "id": 3,
      "title": "$25 Maple Loop Coffee card",
      "points_cost": 2500,
      "min_eco_score": 95,
      "locked": true,
      "affordable": true,
      "lock_reason": "eco_score_too_low",
      "points_needed": 0,
      "eco_needed": 13,
      "redeemed_today": false,
      "merchant": {
        "id": 1,
        "name": "Maple Loop Coffee",
        "category": "coffee",
        "address": "King St N, Uptown Waterloo (demo location)",
        "lat": 43.4651,
        "lng": -80.5225
      }
    }
  ]
}
```

| Field | Notes |
|---|---|
| `lock_reason` | `"eco_score_too_low"` when locked by eco score. `"not_enough_points"` when unlocked but not affordable. Otherwise `null`. Eco takes priority when both apply. |
| `points_needed` | How many more points are needed. 0 if affordable. |
| `eco_needed` | How much more eco score is needed. 0 if unlocked. |
| `redeemed_today` | Already redeemed today, so a redeem now would return `409 already_redeemed_today` |

Gift card merchants have `address`, `lat` and `lng` set to `null`. Rewards are sorted by merchant, then cost.

### `POST /api/rewards/:id/redeem` — **built**

Request: an empty body `{}`.

The checks, the point deduction and the new redemption all happen in one transaction, so points can't be spent twice.

Response `201`:
```json
{
  "redemption": {
    "id": 3,
    "reward_id": 2,
    "title": "$10 Maple Loop Coffee card",
    "merchant_name": "Maple Loop Coffee",
    "points_spent": 1000,
    "code": "CMTR-7F3K-Q2PX",
    "redeemed_at": "2026-11-07T15:00:00.000Z"
  },
  "user": { "points": 2200 }
}
```

Codes look like `CMTR-XXXX-XXXX`. They use letters and digits but never 0, O, 1 or I, so they're easy to read out.

Errors (checked in this order):

| Status | `code` | Extra fields |
|---|---|---|
| 404 | `not_found` | Unknown reward |
| 403 | `eco_score_too_low` | `min_eco_score`, `eco_score` |
| 409 | `already_redeemed_today` | (none) |
| 409 | `not_enough_points` | `points_cost`, `points` |

```json
{ "error": { "code": "eco_score_too_low", "message": "This reward needs an eco score of 95; yours is 82" }, "min_eco_score": 95, "eco_score": 82 }
```

### `GET /api/redemptions` — my redeemed rewards — **built**

Newest first, at most 100.

Response `200`:
```json
{
  "redemptions": [
    { "id": 1, "reward_id": 6, "title": "Free coffee and pastry", "merchant_name": "Belmont Bakehouse", "points_spent": 300, "code": "DEMO-0001", "redeemed_at": "2026-11-04T17:20:00.000Z" }
  ]
}
```

---

## Clubs

Each club has a weekly shared step goal and a group reward.
- **Progress counts walking only:** verified walk km × 1,300 steps, from trips with confidence of at least 0.3.
- **Weekly reset:** weeks start on Monday, Toronto time. Steps from an earlier week count as 0.
- **New members start at 0 steps.** Walks from earlier in the week don't count.
- **Leaving removes your steps** from the club total.

### `GET /api/clubs` — **built**

Response `200`:
```json
{
  "clubs": [
    {
      "id": 1,
      "name": "UW Walkers",
      "description": "Students walking to campus instead of driving.",
      "weekly_goal_steps": 150000,
      "steps_this_week": 92350,
      "progress": 0.616,
      "goal_reached": false,
      "week_start": "2026-11-02",
      "member_count": 3,
      "is_member": true,
      "group_reward": "Free medium coffee for every member at Maple Loop Coffee (demo)"
    }
  ]
}
```

- `progress` runs from 0 to 1 and is capped at 1.
- `goal_reached` is `true` once `steps_this_week >= weekly_goal_steps`.
- `week_start` is the Monday of the current week. The group reward is shown as text only; claiming it isn't built yet.

### `GET /api/clubs/:id` — **built**

Response `200`: the same fields as a list item, plus the members, sorted by steps. Only members see them: for everyone else `members` is empty. Other people appear by first name only, with no ids:
```json
{
  "members": [
    { "name": "Alex Demo", "steps_this_week": 42300, "is_me": true },
    { "name": "Sam", "steps_this_week": 31850, "is_me": false }
  ]
}
```

Errors: `404 not_found`.

### `POST /api/clubs/:id/join` — **built**
### `POST /api/clubs/:id/leave` — **built**

Request: an empty body `{}`.

Both can safely be repeated. Joining a club you're already in, or leaving one you're not in, still returns `200`.

Response `200`:
```json
{ "club_id": 1, "joined": true, "club": { "id": 1, "member_count": 4, "is_member": true, "steps_this_week": 92350, "…": "same fields as GET /api/clubs" } }
```

`leave` returns `"left": true` instead of `"joined": true`. Errors: `404 not_found` for an unknown club.

---

## Saved locations

Each user has **at most one home**, and adding a new home replaces the old one. Users can have up to **20 favourites**.

### `GET /api/locations` — **built**

Response `200`:
```json
{
  "locations": [
    { "id": 1, "kind": "home", "label": "Builders Club", "lat": 43.450696, "lng": -80.492268 },
    { "id": 2, "kind": "favourite", "label": "Campus", "lat": 43.4723, "lng": -80.5449 }
  ]
}
```

The home comes first, then favourites in the order they were added.

### `POST /api/locations` — **built**

Request:
```json
{ "kind": "favourite", "label": "Gym", "lat": 43.46, "lng": -80.52 }
```

`kind` is `"home"` or `"favourite"`. `label` is 1–50 characters.

Response `201`:
```json
{ "location": { "id": 7, "kind": "favourite", "label": "Gym", "lat": 43.46, "lng": -80.52 }, "replaced_id": null }
```

When a new home replaces the old one, `replaced_id` is the old home's id.

Errors: `400 validation_error` · `409 too_many_favourites`.

### `DELETE /api/locations/:id` — **built**

Response `204` with no body. Errors: `404 not_found` if the location doesn't exist or isn't yours.

---

## Transit (GRT buses and ION light rail)

These endpoints use real Grand River Transit open data: GTFS-realtime vehicle positions and the static GTFS schedule, for both buses (feed 1) and ION light rail (feed 2, route `301`).

- **No sign-in needed.** They don't depend on the user.
- **Attribution:** both responses include an `attribution` string. Show it on the map, for example in a corner: `"Transit data: Grand River Transit, Region of Waterloo Open Data"`.
- **Bounding box (optional, both endpoints):** `?bbox=west,south,east,north`, in degrees. That's lng,lat,lng,lat, the same order as MapLibre's `map.getBounds().toArray().flat()`. For example: `?bbox=-80.530,43.460,-80.515,43.472`. A malformed box returns `400 validation_error`.

### `GET /api/buses/live` — **built**

Response `200`:
```json
{
  "source": "live",
  "updated_at": "2026-11-07T19:35:07.000Z",
  "attribution": "Transit data: Grand River Transit, Region of Waterloo Open Data",
  "vehicles": [
    {
      "id": "20913",
      "route_id": "7",
      "route_short_name": "7",
      "headsign": "Fairway Station",
      "lat": 43.46545,
      "lng": -80.522453,
      "bearing": null,
      "speed": null,
      "timestamp": "2026-11-07T19:35:34.000Z"
    }
  ]
}
```

| Field | Notes |
|---|---|
| `source` | `"live"` = real GRT positions. `"fake"` = simulated vehicles, because the feed failed. **Show a small "simulated" label when it's `"fake"`.** |
| `updated_at` | Live: the feed's own timestamp. Fake: when the fake positions were generated. |
| `id` | Vehicle id (string). Fake vehicles use `"fake-1"`, `"fake-2"`, and so on. |
| `route_id`, `route_short_name` | For example `"7"`. ION is `"301"`. Can be `null` if the vehicle isn't on a known trip. |
| `headsign` | Where it's going, for example `"Fairway Station"` or `"301 Fairway"`. Can be `null`. |
| `bearing` | Degrees, 0 = north, clockwise. **GRT currently doesn't send it, so it's `null` for live vehicles.** Fake vehicles have it. |
| `speed` | km/h. **GRT currently doesn't send it, so it's `null` for live vehicles.** Fake vehicles have it. |
| `timestamp` | When this vehicle's position was reported. |

**Behaviour:**
- The backend caches results for 10 seconds, so polling every 10–15 s is plenty.
- It returns `"live"` if at least one feed (buses or ION) returned vehicles.
- It returns `"fake"` (about 8 vehicles moving along real GRT and ION routes) when every feed:
  - fails,
  - times out (5 s),
  - is stale (its timestamp is more than 5 minutes old), or
  - returns zero vehicles.

  GRT also stops running overnight, so expect `"fake"` then.

### `GET /api/stops` — **built**

Returns every boardable stop: about 2,250 bus stops and 32 ION platforms. Parent "station" entries are left out. The response is about 200 KB without a `bbox`.

Response `200`:
```json
{
  "attribution": "Transit data: Grand River Transit, Region of Waterloo Open Data",
  "stops": [
    { "id": "1270", "code": "1270", "name": "Willis Way Station", "lat": 43.46211, "lng": -80.523307 },
    { "id": "6001", "code": null, "name": "Conestoga Station - Southbound", "lat": 43.498292, "lng": -80.529516 }
  ]
}
```

| Field | Notes |
|---|---|
| `id` | GTFS stop id (string) |
| `code` | The stop number printed on the sign, which riders use. ION platforms have none, so it's `null`. |
| `name`, `lat`, `lng` | Stop name and position |

The schedule data refreshes automatically every 24 hours.

---

## Chatbot (`/api/chat`, the Community tab's "commutr-help" chat)

This chatbot answers questions about Commutr and getting around Kitchener-Waterloo, in text and voice. The app uses it in the Community tab. **The Muta assistant uses different endpoints:** see [Muta companion](#muta-companion-the-in-app-assistant).

**How a message is answered:**
- **General questions** ("how do points work") come from a built-in FAQ of about 90 entries, matched on the server with no AI call. These are instant, with `source: "faq"`.
- **Personal questions** ("how many points do I have", "what can I afford", "why is my reward locked") go to **Gemini with function calling**. Gemini reads the user's points, eco score, streak, rewards and clubs through tools. Gemini never sees the user's name, email, location or ID.
- **"What should I eat / where should I go"** builds `suggestions` on the server from the demo merchants and rewards:
  - affordable ones first;
  - if nothing is affordable, the cheapest one, with how far to walk or bike to earn the difference.

  Gemini words the reply.
- **If Gemini is slow (over 5 s), down or over its limits,** the reply is a canned message with `source: "fallback"`. **Chat never returns an error because of Gemini.**

**Voice:**
- **Show the text at once, and play the audio when it's ready.** Every reply has an `audio_url`.
- Usually the voice is ElevenLabs (`voice: "elevenlabs"`), and the file is ready when the reply arrives.
- If ElevenLabs is unavailable, `voice` is `"gemini"`. The first request for `audio_url` then generates the audio, which can take a few seconds.
- If speech fails, that request returns `503`; the text still works. Use `<audio src={base + audio_url}>`, which doesn't need a session.
- **Show `attribution` when it isn't null.** It's `"Voice by ElevenLabs"` for ElevenLabs audio.

**Limits per user:** 10 text messages a minute and 100 a day; 4 voice messages a minute and 30 a day. Over the limit returns `429`:
```json
{ "error": { "code": "rate_limited", "message": "Too many chat messages. Try again soon." }, "retry_after_sec": 42 }
```

### `POST /api/chat` — **built**

Request:
```json
{ "message": "I'm hungry, where should I eat?" }
```

`message` is 1–500 characters.

Response `200`:
```json
{
  "reply": "You can grab a coffee and pastry at Belmont Bakehouse for 300 points, or a wrap at Uptown Shawarma House!",
  "source": "gemini",
  "audio_url": "/api/chat/audio/3f2a…64 hex chars…",
  "voice": "elevenlabs",
  "attribution": "Voice by ElevenLabs",
  "suggestions": [
    {
      "type": "reward",
      "reward_id": 6,
      "merchant_id": 4,
      "name": "Belmont Bakehouse",
      "category": "bakery",
      "reward_title": "Free coffee and pastry",
      "lat": 43.4436,
      "lng": -80.5047,
      "points_cost": 300,
      "affordable": true,
      "locked": false,
      "points_short": 0,
      "eco_needed": 0,
      "earn_by_walking_km": null,
      "earn_by_biking_km": null,
      "distance_km": 4.2
    }
  ]
}
```

| Field | Notes |
|---|---|
| `source` | `"faq"` (built-in answer), `"gemini"`, or `"fallback"` (Gemini unavailable; a canned or template reply) |
| `audio_url` | Relative URL of the spoken reply, or `null` if there's nothing to say |
| `voice` | `"elevenlabs"` (ready now) or `"gemini"` (generated on the first request) |
| `attribution` | `"Voice by ElevenLabs"`, or `null` |
| `suggestions` | Only for "where to eat or go" questions, otherwise `[]`. `type: "reward"` means redeemable now. `type: "destination"` means go there and earn the rest: `points_short` points, about `earn_by_walking_km` km of walking or `earn_by_biking_km` km of biking. `distance_km` is measured from the user's saved home, and is `null` without one. |

Errors: `400 validation_error` · `429 rate_limited`.

### `POST /api/chat/voice` — **built**

Request: `multipart/form-data` with one file field, `audio`.

- **Types:** `audio/webm` (Chrome and Firefox recordings), `audio/mp4` / `audio/m4a` (Safari), `audio/wav`, `audio/mpeg`, `audio/ogg`.
- **Size:** at most **5 MB**.
- **Length:** at most **30 seconds**. The server checks this for WAV only, from the file header. For other formats it relies on the size limit, so **the frontend must stop recording at 30 s**.

Gemini transcribes the audio word for word, and the transcript is then answered like a typed message.

Response `200`: the same fields as `POST /api/chat`, plus
```json
{ "transcript": "how do i earn points" }
```

- `transcript` is `""` when no speech was heard. The reply then asks the user to try again, with `source: "fallback"`.
- `transcript` is `null` if transcription failed. The reply suggests typing instead.

Errors: `400 validation_error` (no `audio` field, empty file) · `413 too_large` (over 5 MB) · `413 too_long` (WAV over 30 s) · `415 unsupported_audio` · `429 rate_limited`.

### `GET /api/chat/audio/:id` — **built**

Serves the spoken reply: `audio/mpeg` for ElevenLabs, `audio/wav` for the Gemini voice. It's cached for a long time and is public: no session needed, and IDs are unguessable hashes.

| Status | Meaning |
|---|---|
| `200` | The audio |
| `404 not_found` | Unknown ID |
| `503 audio_unavailable` | Speech generation failed or hit a limit (`Retry-After: 30`). The text reply still works; skip the audio. |

---

## Trip planner

Plans a green trip to a destination: walk, bike and direct GRT transit options, a recommendation, and a short summary the app can show or read aloud.

**How it works:**
- **The server computes every number:** minutes, km, points estimates and the next bus. Gemini (function calling, then a structured-output answer) only **chooses, orders and explains** the options. The server checks Gemini's answer. A summary that contains a number not in the computed data is replaced by a computed summary.
- **Distances** are measured along the street route that is also drawn (`path`), at 5 km/h on foot and 15 km/h by bike. When no street route is available, they are the straight line times a detour factor (walk ×1.3, bike ×1.25) and `source` is `"estimate"`. The `steps` are general directions, not turn by turn.
- **Transit** covers direct routes only (no transfers): a stop within 800 m of each end, on the same route, in the right direction.
  - The ride length is measured along the route, at about 20 km/h.
  - `next_bus` is a live GRT prediction (`source: "live"`), else an estimate from live bus positions (`"estimate"`), else `null` (then a 10-minute wait is assumed).
  - When live predictions work, routes with no bus in the next hour are left out.
- **Points estimates** use the real scoring formula: `points_km × mode rate × 1.0 confidence × your trust`, rounded, then limited by what's left of today's 200 cap (`points_capped: true`).
  - `points_km` is always the whole trip. For transit, `walk_km` is the part of it walked to and from the bus: that part earns the walking rate and the rest the transit rate, `(points_km − walk_km) × 12 + walk_km × 10`. The user can start the transit trip when they set off.
- **If Gemini fails, is slow or is over its limits,** the answer is computed entirely on the server (`source: "computed"`). It has the same options, a rule-based recommendation and a template summary. The whole request takes at most about 8 s (`POST /api/companion/plan`: about 6 s, see below).
- **Privacy:** the origin stays on the server. Gemini sees only place ids, public place names, GRT stop names and the computed numbers. A saved location is described as "your home", "your saved home" or "your saved place", never by its label. The starting point reaches Gemini only as a name (`origin_name`), never as coordinates. Only the destination and `origin_name` texts are sent to Nominatim (the OpenStreetMap search).

- **Destination choice:** place-search results are ranked by how many of the requested words their name contains, then exact names, then real places before stops of the same name, then distance. So "Waterloo Public Library" picks Waterloo's library even when the search lists Kitchener's first. The computed answer uses the top result; Gemini sees them in that order.
- **Cache:** for 5 minutes, the same user asking for the same destination from about the same place (within about 100 m) reuses Gemini's earlier choice and summary, with no Gemini call (`cached: true`). **The numbers are always recomputed** (next bus, minutes, points). A summary whose numbers no longer match is replaced by the computed one. Computed answers aren't cached. The cache is in memory only.

**Limit per user:** 10 plans a minute and 300 a day, shared with `POST /api/agent/plan` and `POST /api/companion/plan` (not with `POST /api/companion/discover`, which has its own limit). Cache hits count too. Over the limit returns `429 rate_limited` with `retry_after_sec` and a `Retry-After` header.

**This limit doesn't guard the Gemini quota; the provider ceilings do.** Gemini runs only when the per-minute and per-day ceiling for the chat model has room for a whole plan (up to 4 calls). Otherwise the plan is still `200`, with `source: "computed"`. Typed chat, transcription and the planner share that ceiling.

### `POST /api/route` — one street route — **built**

`{ mode: "walk" | "bike", from: { lat, lng }, to: { lat, lng } }` returns `{ mode, km, minutes, path: [[lat, lng], ...], source }`. `source` is `"street"` (public Valhalla server) or `"estimate"` (a straight line, when no street route is available). 422 `outside_area` when either end is outside Kitchener-Waterloo. Limit: 20 a minute per user.

### `POST /api/plan` — **built**

Each option also has `path` and `source`; its km, minutes and points are measured on that same path. The response has `map_origin` and `map_destination`. `origin_lat` and `origin_lng` (the phone's position) win over the saved home.

Request:
```json
{ "destination": "Waterloo Public Library", "origin_name": "University of Waterloo" }
```

- `destination`, required, is one of:
  - **a string** (max 200 characters). It's matched first against your saved locations (`"home"`, or a label like `"campus"`), then the demo merchants, then a place search limited to Kitchener-Waterloo. Cambridge, Guelph and anything else outside KW aren't found (`404 destination_not_found`). Common places, and ION stations and the Kitchener GO station from the GRT stops data, are pre-loaded by `npm run geocode:warm`; in production the server also loads them at boot, **at low priority**: at most one search every 3 s, only when no user search is waiting or started in the last 3 s, so the warm-up never delays a user's search (a user waits at most about 1.1 s for one warm-up search already running).
  - **or a place** `{ "name": "...", "lat": 43.46, "lng": -80.52 }`, for example from a map tap.
- **The starting point** is one of these, never both kinds together (that's a `400`):
  - `origin_name` (optional): a place name, resolved like `destination` (saved places, demo merchants, the warmed cache, then the KW place search);
  - or `origin_lat` and `origin_lng` (optional, sent together).

  Without either, the start is your saved home.

Response `200`:
```json
{
  "source": "gemini",
  "cached": false,
  "destination": { "name": "Waterloo Public Library, Albert Street, Waterloo", "kind": "search" },
  "origin": "home",
  "origin_name": "your saved home",
  "options": [
    {
      "mode": "bike",
      "minutes": 11,
      "km": 2.8,
      "points_km": 2.8,
      "points_estimate": 17,
      "points_capped": false,
      "eco_note": "Saves about 0.5 kg of CO2 compared with driving. No emissions at all on a bike.",
      "steps": ["Ride south-east about 2.8 km to Waterloo Public Library, Albert Street, Waterloo."],
      "next_bus": null
    },
    {
      "mode": "transit",
      "minutes": 18,
      "km": 3.1,
      "points_km": 3.1,
      "walk_km": 0.9,
      "points_estimate": 35,
      "points_capped": false,
      "eco_note": "Saves about 0.4 kg of CO2 compared with driving. A shared bus ride is far greener than driving alone.",
      "steps": [
        "Walk about 600 m to University Of Waterloo Station - Southbound.",
        "Take route 301 toward Fairway (next one in about 8 min).",
        "Ride about 2.2 km and get off at Willis Way Station - Southbound.",
        "Walk about 300 m to Waterloo Public Library, Albert Street, Waterloo."
      ],
      "next_bus": {
        "route": "301",
        "headsign": "Fairway",
        "stop_name": "University Of Waterloo Station - Southbound",
        "stop_code": null,
        "minutes": 8,
        "arrives_at": "2026-11-07T22:31:00.000Z",
        "source": "live"
      }
    },
    { "mode": "walk", "minutes": 34, "km": 2.9, "points_km": 2.9, "points_estimate": 29, "points_capped": false, "eco_note": "…", "steps": ["…"], "next_bus": null }
  ],
  "recommendation": "bike",
  "summary": "From your saved home, biking gets you there in about 11 minutes and earns about 17 points.",
  "map_origin": { "name": "your saved home", "lat": 43.4507, "lng": -80.4923 },
  "map_destination": { "name": "Waterloo Public Library, Albert Street, Waterloo", "lat": 43.4661, "lng": -80.5245 },
  "attribution": ["Transit data: Grand River Transit, Region of Waterloo Open Data", "Search: © OpenStreetMap contributors (Nominatim)"]
}
```

- `path` and `source` are left out of the example options. `path` is `[[lat, lng], ...]` from the exact start to the exact destination.
- `POST /api/agent/plan` leaves out `path`, `map_origin` and `map_destination`: the voice agent never gets coordinates.
- `options` come **recommended first**, then in the order Gemini chose (or fastest first, when computed). The response leaves out an option that doesn't apply:
  - walking over 6 km;
  - biking over 25 km;
  - transit with no direct route;
  - only walking under 0.4 km.
- `cached`: `true` when Gemini's decision came from the 5-minute cache.
- `destination.kind`: `saved` | `merchant` | `search` | `given`.
- `origin`: `home` | `named` (from `origin_name`) | `given` (from coordinates).
- `origin_name`: the starting point in words: `"your saved home"`, `"your current location"`, a place name (like `"University of Waterloo"`), or `"your saved place"` for a saved label. **Never coordinates.**
- **`summary` always begins with the starting point:** "From your saved home, …". If Gemini leaves it out, the server puts "Starting from … ." in front.
- `recommendation` is `null` only if `options` is empty.
- **Show `attribution`.** The OpenStreetMap line is there when the place search was used.

Errors:

| Status | `code` | When |
|---|---|---|
| 400 | `validation_error` | Bad `destination` or `origin_name`; only one of `origin_lat` and `origin_lng`; or `origin_name` together with coordinates |
| 400 | `no_origin` | No starting point given and no saved home |
| 404 | `origin_not_found` | `origin_name` matches nothing in Kitchener-Waterloo |
| 422 | `outside_area` | The start or the destination is outside Kitchener-Waterloo (also catches swapped latitude and longitude) |
| 404 | `destination_not_found` | Nothing in Kitchener-Waterloo matches |
| 503 | `search_unavailable` | The place search is down or too slow (saved places and merchants still work) |
| 429 | `rate_limited` | Over the per-user plan limit |

---

## Muta companion (the in-app assistant)

Muta is the mascot in the app, in text and in live voice. These endpoints are under `/api` and need a [session](#sign-in-and-sessions). Code: `backend/src/routes/companion.ts`, `backend/src/chat/companion.ts`, `backend/src/chat/discover.ts`.

**How voice works:** the browser asks `POST /api/companion/session` for a signed link, then talks to the ElevenLabs agent directly. The agent's tools are **browser (client) tools** that run inside the app and call the normal app endpoints below and in the rest of this file. ElevenLabs never calls our backend for Muta, so no tunnel and no `AGENT_TOOL_SECRET` are needed. Tool list: [`docs/agent-tools.md`](agent-tools.md#muta-browser-tools-current).

**Per-user limits** (in memory, reset on restart):

| Endpoint | Limit bucket | Limit |
|---|---|---|
| `POST /api/companion/chat` | text (shared with `POST /api/chat`) | 10 a minute, 100 a day |
| `POST /api/companion/session` | voice (shared with `POST /api/chat/voice`) | 4 a minute, 30 a day |
| `POST /api/companion/plan` | plan (shared with `/api/plan`, `/api/agent/plan`) | 10 a minute, 300 a day |
| `POST /api/companion/discover` | discover (its own bucket) | 10 a minute, 300 a day |
| `GET /api/companion/account` | none | — |
| `POST /api/companion/route-safety` | safety | 20 a minute, 200 a day (429 includes `retry_after_sec`) |

Over a limit returns `429 rate_limited` with `retry_after_sec` (seconds until a retry can succeed) and the same value in a `Retry-After` header:
```json
{ "error": { "code": "rate_limited", "message": "Please wait a moment before planning another trip." }, "retry_after_sec": 42 }
```

### `POST /api/companion/chat` — typed Muta chat — **built**

Request:
```json
{
  "message": "I'm bored. Where should I go?",
  "history": [{ "role": "user", "text": "hi" }, { "role": "agent", "text": "Hey! What's the plan?" }],
  "context": { "page": "Home", "activeTrip": null }
}
```

- `message`: required, 1–2000 characters.
- `history`: optional. Only the **last 6** items are used; each needs `role` `"user"` or `"agent"` and `text` of at most 4000 characters (others are dropped).
- `context`: optional. `page` is one of `Home`, `Explore`, `Wallet`, `Rewards`, `Community` (anything else becomes `Home`); `activeTrip` is a mode or `null`.

Response `200`:
```json
{
  "reply": "Victoria Park is a nice walk from home. Want me to show the route?",
  "source": "gemini",
  "actions": [{ "type": "plan_trip", "destination": "Victoria Park", "mode": "walk" }]
}
```

- Gemini (function calling, up to 3 tool rounds, 12 s) reads the user's status, rewards and clubs and can search places (`discover_places`). It never runs app actions itself: it **requests** them in `actions`, and the browser validates and runs them.
- `actions`: at most 3. Each is one of:
  - `{ "type": "navigate", "page": "Home" | "Explore" | "Wallet" | "Rewards" | "Community" }`
  - `{ "type": "plan_trip", "destination": "...", "origin_name"?: "...", "mode"?: "walk" | "bike" | "transit" }`
  - `{ "type": "start_trip", "mode": "walk" | "bike" | "scooter" | "transit" | "car" }`
  - `{ "type": "finish_trip" }`
  - `{ "type": "redeem_reward", "reward_id": 3 }`
- **If Gemini fails** (no key, slow, over its limits, an error), a small rule table answers (`backend/src/chat/fallback.ts`): `{ "reply", "source": "faq" | "fallback", "suggestions": [...], "actions": [...] }`. It reads points, eco score, streak, rewards, clubs and trips from the account, answers from the FAQ, and turns clear requests ("take me to Victoria Park by bike", "start a walk", "finish my trip", "open the map") into the same validated actions. Actions Gemini asked for before it failed are dropped. Gemini problems never cause an error status.

Errors: `400 validation_error` (missing or too long `message`) · `429 rate_limited`.

### `POST /api/companion/plan` — plan a trip and preload the map — **built**

Request: the same `destination` and starting point as [`POST /api/plan`](#post-apiplan--built): `destination` is a string or `{ "name", "lat", "lng" }`; the start is `origin_name`, **or** `origin_lat` + `origin_lng`, **or** nothing (saved home).

```json
{ "destination": "Waterloo Park", "origin_name": "University of Waterloo" }
```

The server resolves the origin and the destination first (each place search up to 2.5 s), then runs the planner with those coordinates, so the numbers match the geometry the app draws.

**Time budget: about 6 s from arrival,** shared by the look-ups and the planner (`COMPANION_PLAN_BUDGET_MS`; `/api/plan` keeps 8 s). Gemini still plans whenever at least 1.5 s is left after 0.4 s kept back for the computed answer. Otherwise, or if Gemini is slow, the answer is computed (`source: "computed"`), with the same options and map points.

Response `200`: the `POST /api/plan` answer, plus:

| Field | Meaning |
|---|---|
| `origin` | `home` \| `named` \| `given` |
| `origin_name` | The start in words (as in `/api/plan`) |
| `summary` | As in `/api/plan`, but "From your current location, …" is replaced by "From <origin_name>, …" |
| `map_origin` | `{ "name", "lat", "lng" }`: where the app draws the start |
| `map_destination` | `{ "name", "lat", "lng" }`: where the app draws the destination (the full search name) |
| `attribution` | As in `/api/plan`, plus the Nominatim line when a search was used for the origin or destination |

Errors. **Known quirk:** the statuses differ from `POST /api/plan`.

| Status | `code` | When |
|---|---|---|
| 400 | `validation_error` | Body isn't an object, or `destination` is missing or invalid |
| 400 | `no_origin` | No starting point and no saved home |
| 400 | `conflict` | `origin_name` together with coordinates |
| 400 | `invalid` | Bad `origin_name` (empty, over 120 characters) or bad coordinates |
| 400 | `origin_not_found` | `origin_name` matches nothing in KW (`/api/plan` uses 404) |
| 400 | `search_unavailable` | The place search failed while resolving the **origin** |
| 503 | `destination_not_found` | Nothing in KW matches the destination (`/api/plan` uses 404) |
| 503 | `search_unavailable` | The place search failed while resolving the **destination** |
| *(as `/api/plan`)* | e.g. `too_far` | Errors from the planner itself pass through with their status |
| 429 | `rate_limited` | Over the per-user plan limit (with `retry_after_sec` and `Retry-After`) |

### `GET /api/companion/account` — status, clubs and rewards in one call — **built**

Response `200`:
```json
{
  "status": { "points": 3200, "eco_score": 98, "streak_days": 5, "longest_streak_days": 12, "active_today": false, "points_today": 0, "daily_cap": 200 },
  "clubs": {
    "clubs": [
      { "club": "UW Walkers", "weekly_goal_steps": 150000, "club_steps_this_week": 92350, "my_steps_this_week": 42300, "progress_percent": 62, "goal_reached": false }
    ]
  },
  "rewards": [
    { "reward_id": 3, "title": "$25 Maple Loop Coffee card", "merchant": "Maple Loop Coffee", "points_cost": 2500, "min_eco_score": 95, "affordable": true, "locked": true, "redeemed_today": false, "points_needed": 0, "eco_needed": 13 }
  ]
}
```

- `clubs` is an object holding a `clubs` array (it's the chatbot's `get_clubs` tool result), not a bare array. Only clubs the user belongs to.
- `rewards` lists every reward, with the same meaning as [`GET /api/rewards`](#get-apirewards--built) but flatter field names.
- No errors beyond the usual `400 bad_demo_user`.

### `POST /api/companion/session` — signed link for a Muta voice call — **built**

Request: `{}` (the body is ignored).

Response `200`, with `Cache-Control: no-store`:
```json
{ "signed_url": "wss://…" }
```

- The backend calls ElevenLabs' `get-signed-url` with its own `ELEVENLABS_API_KEY`. The browser never sees the key or the agent ID.
- The agent ID is `ELEVENLABS_AGENT_ID` if set, otherwise `agent_id` in `backend/elevenlabs/state.json`.
- Use the link at once with `Conversation.startSession({ signedUrl, connectionType: 'websocket' })`. ElevenLabs says a signed URL must be used within 15 minutes.
- **Every call uses ElevenLabs quota.** Don't call it in a loop or in tests.

Errors:

| Status | `code` | When |
|---|---|---|
| 503 | `voice_not_configured` | No `ELEVENLABS_API_KEY`, or no agent ID |
| 503 | `voice_unavailable` | ElevenLabs failed, timed out (10 s) or returned no `wss://` link |
| 429 | `rate_limited` | Over the per-user voice limit |

### `POST /api/companion/discover` — find real places in KW — **built**

Request:
```json
{ "query": "I want a walk of about 2 km, where can I go?" }
```

- `query`: required, 1–160 characters. Free text, as the user or the agent said it.
- `origin`: optional `{ "lat", "lng" }` inside Kitchener-Waterloo, where distances are measured from. Leave it out to use the user's saved home. Outside KW or malformed → `400 validation_error`.

Response `200`:
```json
{
  "ok": true,
  "origin": "home",
  "target_km": 2,
  "places": [
    { "name": "Some Park, Some Street, Kitchener", "town": "Kitchener", "lat": 43.4612, "lng": -80.4821, "distance_km": 1.5, "walk_km": 2, "walk_minutes": 23, "walkable": true }
  ],
  "summary": "Closest to about 2 km on foot from your saved home: Some Park (about 2 km walk, 23 min). Suggest one or two, then offer to plan a route. Opening hours, prices and events have not been checked.",
  "attribution": "© OpenStreetMap contributors (Nominatim)"
}
```

| Field | Meaning |
|---|---|
| `ok`, `places[].name`, `places[].town`, `summary`, `attribution` | As before. `name` keeps its format ("Name, Street, Town"). |
| `origin` | `"home"` (saved home), `"given"` (the request's `origin`) or `null` (no saved home and no `origin`: no distances). **Never coordinates**; the start's coordinates are never in the reply. |
| `target_km` | The distance read from `query` (km along the route), or `null` |
| `places[].lat`, `lng` | The place's own coordinates (5 decimals) |
| `places[].distance_km` | Straight line from the start, 0.1 km (`null` without a start) |
| `places[].walk_km` | `distance_km × 1.3`: the **same** estimate `plan_trip` uses for the walk option |
| `places[].walk_minutes` | At 5 km/h |
| `places[].walkable` | `walk_km ≤ 6` (the planner offers walks up to 6 km) |

**How places are chosen:**
- **One** Nominatim request (`limit=10`, `bounded=1`, inside the KW box, the same 1-per-second queue and 24 h cache). At most **5** places come back.
- **A distance in the query** is read and removed from the search text: "about 2 km", "2k", "1.5 kilometres", "1,5 km", "two km", "half a mile", "500 m", "a 20 minute walk" (5 km/h, or 15 km/h for a bike ride), "under/within/up to 3 km" (a maximum). A query with nothing left but walking words ("a walk of about 2 km, where can I go?") searches **"park"**.
- **With a distance and a start,** the search box is centred on the start (half-width 1.5 × the straight-line distance, at least 1.5 km, rounded outward to 0.01°, kept inside the KW box), so results land near the distance. Nominatim gets only the search text and that box, never `lat`/`lon`.
- **Order:** with a distance, places within **0.5 km or 30%** of it (whichever is larger) come first, closest first (bike requests compare the bike estimate, `distance_km × 1.25`). Without a distance, nearest first. Without a start, Nominatim's order (as before).
- **Nothing close:** the closest real places are still returned and the `summary` says so ("Nothing came up close to 0.5 km. The closest match is …"). No place is ever invented.
- **Long distances:** a walk over 6 km keeps the target, and the `summary` says walks are planned up to 6 km and a bike may suit better. A request over 25 km is read as 25 km. Under 0.3 km is read as 0.3 km.
- **Same place in `plan_trip`:** every returned place is remembered in the geocode cache for 24 h under its `name`, and under its short name ("Some Park") when that's two words or more and not already cached. Planning to that name then finds the same place, with no new search.

- `summary` is written for the agent to read aloud: up to 3 places with their walking (or bike) distance and minutes from "your saved home" or "your current location".
- **Typed Muta** (`POST /api/companion/chat`) uses the same search. Gemini gets only `name`, `town` and `walk_km` rounded to 0.5 km, with no coordinates, keeping the rule that Gemini never sees coordinates.
- **Voice Muta:** the browser passes this JSON unchanged to the ElevenLabs agent, so its LLM sees the places' coordinates and distances (not the home's). The demo home is a public address.
- **Known quirk:** if the place search is down, the answer is still **`200`**, with `{ "ok": false, "summary": "Place search is unavailable right now. …" }`. Check `ok`.
- **Limit:** its own bucket, 10 searches a minute and 300 a day per user. It doesn't use planning slots. Nominatim is still asked at most once a second for the whole server.

Errors: `400 validation_error` (bad `query` or `origin`) · `429 rate_limited` with `retry_after_sec` and a `Retry-After` header.

### `POST /api/companion/route-safety` — street-photo safety rating for a demo route — **built**

Gemini rated a few **precomputed demo routes** from Mapillary street-level photos, once, with `npm run safety:generate`. The ratings are saved in `backend/src/safety/ratings.json`, so this endpoint only reads that file. It never calls Gemini or Mapillary, and answers instantly. Any other route gets an honest "no data" answer.

Rated routes (walking paths), matched in either direction:

| `route.id` | From | To |
|---|---|---|
| `builders-central-station` | Builders Club (user 1's saved home) | Central Station |
| `builders-victoria-park` | Builders Club | Victoria Park |
| `waterloo-park-public-square` | Waterloo Park | Waterloo Public Square Station |
| `uw-public-square` | University of Waterloo | Waterloo Public Square Station |

Request:
```json
{ "destination": "Victoria Park", "origin": "Builders Club" }
```

- `destination`: required, a place name (1–200 characters) or `{ "lat", "lng" }`.
- `origin`: optional, the same forms. Leave it out, or send `"home"`, to use the user's saved home.
- **Matching:** coordinates match an endpoint within **400 m**. Names match an endpoint's name or alias (case-insensitive, for example `"UW"`, `"Public Square"`), or a longer name that contains it (`"Victoria Park, Kitchener"`). No place search runs, so names outside this list don't match.

Response `200`, rated route:
```json
{
  "available": true,
  "route": { "id": "builders-victoria-park", "from": "Builders Club", "to": "Victoria Park", "km": 0.73 },
  "rating": {
    "overall": "good",
    "score": 4,
    "summary": "One or two plain sentences, written to be read aloud.",
    "factors": {
      "lighting":  { "rating": "good", "note": "…" },
      "sidewalks": { "rating": "good", "note": "…" },
      "traffic":   { "rating": "fair", "note": "…" },
      "crossings": { "rating": "good", "note": "…" }
    },
    "confidence": "high"
  },
  "summary": "Same as rating.summary.",
  "photos": { "count": 6, "captured_from": "2019-10", "captured_to": "2023-09" },
  "note": "Based on 6 street photos from 2019–2023, rated by Gemini. Conditions change; this isn't a safety guarantee.",
  "attribution": ["Street imagery: Mapillary contributors, CC BY-SA 4.0 (mapillary.com)", "Photos by: <Mapillary usernames>"],
  "generated_at": "2026-11-08T…Z"
}
```

- `overall` is `good` | `fair` | `poor`; `score` is 1–5. Each factor's `rating` is `good` | `fair` | `poor` | `unknown` (`unknown` = not visible in the photos). `confidence` is `high` | `medium` | `low`. The generator lowers it when fewer than 4 photos were used, or when the newest photo is older than 2022.
- **Show `attribution` and `note` whenever you show a rating.** Mapillary imagery is CC BY-SA 4.0. The photos aren't stored or sent; only the rating, the photo counts and dates, and the creators' names are.

Response `200`, no data:
```json
{ "available": false, "code": "no_route_data", "summary": "I don't have street photo data for that route yet.", "rated_routes": [{ "from": "Builders Club", "to": "Central Station" }] }
```

- `code: "not_generated"` (with a `summary`) means the ratings file is missing or empty.

Errors: `400 validation_error` (missing or bad `destination` or `origin`) · `400 no_origin` (no origin and no saved home) · `429 rate_limited` with `retry_after_sec`.

**How the ratings were made** (`backend/scripts/route-safety-generate.ts`):
1. One walking path per route from the public Valhalla server.
2. Photo positions from Mapillary's coverage tiles.
3. Up to 6 photos spread along the path: within 25 m, not panoramic, 2022 or later preferred, at most 2 from one Mapillary sequence.
4. One Gemini call per route (`gemini-3.5-flash-lite`). The photos go in memory only, with a response schema; the answer is validated in code.

The script needs `MAPILLARY_ACCESS_TOKEN` and `GEMINI_API_KEY` in `backend/.env`. The server doesn't. `--dry-run` prints the photo counts without lookups or Gemini, and `--only <route.id>` rates a single route.

---

## Live voice agent tools (legacy)

> **Legacy:** still built, but **not used by the frontend**. The live agent (Muta) now uses browser tools and `POST /api/companion/session`; see [Muta companion](#muta-companion-the-in-app-assistant).

The original live voice agent design ran its tools on our server: ElevenLabs' servers call `/api/agent/*` over HTTPS. **These endpoints aren't for the frontend.** The exact tool definitions to paste into the ElevenLabs dashboard, and the tunnel setup, are in [`docs/agent-tools.md`](agent-tools.md).

- **Auth:** the header `X-Agent-Secret` must match `AGENT_TOOL_SECRET` in `backend/.env`:
  - missing or wrong → `401 bad_agent_secret`;
  - not set on the server → `503 agent_not_configured`.
- **User:** the agent acts on its own in-memory demo account, never a real one.
- **Every response has `ok` and a short spoken `summary`.** Expected refusals are `200` with `ok: false` and a `code`; malformed input is `400`. Expected refusals:
  - redeeming without `confirm: true`;
  - can't afford;
  - a trip is already running;
  - place not found.

| Method | Path | What |
|---|---|---|
| GET | `/api/agent/status` | Points, eco score, streak, points today *(built)* |
| GET | `/api/agent/rewards` | Affordable and locked rewards, with what's missing *(built)* |
| POST | `/api/agent/redeem` | `{ reward_id, confirm: true }`. Without `confirm: true` it only asks *(built)* |
| POST | `/api/agent/plan` | Same body and answer as `POST /api/plan`, plus `ok` *(built)* |
| POST | `/api/agent/trips/start` | `{ mode }`. The app then records GPS for this trip *(built)* |
| POST | `/api/agent/trips/finish` | `{ confirm? }`. Finishes the active trip. With fewer than 5 GPS points it warns first *(built)* |
| POST | `/api/agent/route-safety` | `{ destination }`. **Stub** for now: `available: false` *(built)* |


---

## Not in this draft (yet)

- Abandoned trips: a trip left active (the app was closed mid-trip) stays active until it is finished, and blocks starting a new one (`409 trip_already_active` gives its id). Auto-finishing is not built yet.
- Editing a saved location (`PATCH`). For now, delete it and add it again.
- Claiming or issuing a club's group reward when the weekly goal is reached. `goal_reached` is shown, but nothing is issued.
- Route safety for routes other than the 4 precomputed demo routes. Those are rated (see [`POST /api/companion/route-safety`](#post-apicompanionroute-safety--street-photo-safety-rating-for-a-demo-route--built)); everything else answers "no street photo data". The legacy `POST /api/agent/route-safety` is still a stub.
- Transit with transfers: the planner only finds direct routes.
- A place-search endpoint for the frontend. The planner searches on the server; the frontend may still call Nominatim directly for a map search box.

### Trip photo evidence and rehearsals

`POST /api/trips/:id/evidence` accepts multipart form field `photo` (JPG, PNG, WebP, up to 5 MB), while the trip is active. Sending another replaces the first. It returns `evidence_status: "submitted"`. Photos are checked (type and size) and then dropped for everyone, never stored, and are never sent to a third-party vision service. Submission is supporting evidence, not automatic proof of transport mode. Normal trips continue to use GPS scoring.

For a no-GPS rehearsal, `POST /api/trips` accepts `demo: true` and `demo_destination` equal to one of the six map suggestions. The server chooses the fixed illustrative distance; the client cannot supply it. Demo trips require a photo before `/finish`, reject GPS sample submissions, and return `trip.demo: true`. Demo points use the configured mode rate and daily cap, with no changes to eco score, trust, streaks, or club steps. Photo trips are guests only (403 `demo_only` for signed-in users). A hand-drawn ticket is suitable for this explicitly labelled demonstration; it is not validated as a real fare ticket.

Trip lists and details include `demo`, `demo_destination`, and `evidence_status`, so an active photo submission survives refresh. Existing databases receive additive columns and the evidence table on startup, without a reset.

### `POST /api/me/reset` — start the guest demo again

Guests only (403 `demo_only` for signed-in users). Restores that guest's starting points, trips, redemptions, club and places.

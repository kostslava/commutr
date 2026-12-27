import Libsql from 'libsql';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openHostedDb } from './hostedDb.js';

// backend/data/commutr.db, resolved the same way from src/ (tsx) and dist/ (node).
const DEFAULT_DB_PATH = fileURLToPath(new URL('../data/commutr.db', import.meta.url));

// Local copy of the hosted Turso database (disposable).
const DEFAULT_REPLICA_PATH = fileURLToPath(new URL('../data/turso-replica.db', import.meta.url));

// Conventions: integer IDs, times as ISO 8601 UTC text (e.g. 2026-11-07T14:05:00.000Z).
// Tables are created only if missing. Changing a table here does NOT update an
// existing database: delete backend/data/commutr.db and run `npm run seed`.
const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id               INTEGER PRIMARY KEY,
  name             TEXT    NOT NULL,
  email            TEXT    NOT NULL UNIQUE,
  points           INTEGER NOT NULL DEFAULT 0   CHECK (points >= 0),
  eco_score        INTEGER NOT NULL DEFAULT 100 CHECK (eco_score BETWEEN 0 AND 100),
  trust_multiplier REAL    NOT NULL DEFAULT 1.0,
  created_at       TEXT    NOT NULL DEFAULT ${NOW}
);

CREATE TABLE IF NOT EXISTS trips (
  id             INTEGER PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode           TEXT    NOT NULL CHECK (mode IN ('walk', 'bike', 'scooter', 'transit', 'car')),
  status         TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'finished')),
  distance_km    REAL,
  confidence     REAL,
  points_awarded INTEGER,
  started_at     TEXT    NOT NULL DEFAULT ${NOW},
  ended_at       TEXT,
  flags          TEXT    NOT NULL DEFAULT '[]', -- JSON array of scoring flag codes
  eco_delta      INTEGER NOT NULL DEFAULT 0,    -- eco score change this trip caused
  trust_delta    REAL    NOT NULL DEFAULT 0     -- trust multiplier change this trip caused
);
CREATE INDEX IF NOT EXISTS idx_trips_user ON trips(user_id, started_at);
CREATE INDEX IF NOT EXISTS idx_trips_user_status ON trips(user_id, status);

CREATE TABLE IF NOT EXISTS trip_points (
  id        INTEGER PRIMARY KEY,
  trip_id   INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  lat       REAL    NOT NULL,
  lng       REAL    NOT NULL,
  accuracy  REAL,
  timestamp TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trip_points_trip ON trip_points(trip_id, timestamp);

CREATE TABLE IF NOT EXISTS trip_evidence (
  trip_id INTEGER PRIMARY KEY REFERENCES trips(id) ON DELETE CASCADE,
  mime_type TEXT NOT NULL,
  photo BLOB NOT NULL,
  submitted_at TEXT NOT NULL DEFAULT ${NOW}
);

CREATE TABLE IF NOT EXISTS merchants (
  id       INTEGER PRIMARY KEY,
  name     TEXT NOT NULL,
  category TEXT NOT NULL,
  address  TEXT,
  lat      REAL,
  lng      REAL
);

CREATE TABLE IF NOT EXISTS rewards (
  id            INTEGER PRIMARY KEY,
  merchant_id   INTEGER NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  title         TEXT    NOT NULL,
  points_cost   INTEGER NOT NULL CHECK (points_cost > 0),
  min_eco_score INTEGER NOT NULL DEFAULT 0 CHECK (min_eco_score BETWEEN 0 AND 100)
);

CREATE TABLE IF NOT EXISTS redemptions (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reward_id    INTEGER NOT NULL REFERENCES rewards(id),
  points_spent INTEGER NOT NULL,
  code         TEXT    NOT NULL UNIQUE,
  redeemed_at  TEXT    NOT NULL DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS idx_redemptions_user ON redemptions(user_id);
CREATE INDEX IF NOT EXISTS idx_redemptions_user_reward ON redemptions(user_id, reward_id, redeemed_at);

CREATE TABLE IF NOT EXISTS clubs (
  id                INTEGER PRIMARY KEY,
  name              TEXT    NOT NULL,
  description       TEXT,
  weekly_goal_steps INTEGER NOT NULL CHECK (weekly_goal_steps > 0),
  group_reward      TEXT
);

-- steps_this_week is a placeholder filled by the seed. Real progress will come
-- from walk km x 1300 steps/km (see AGENTS.md / docs/api.md).
CREATE TABLE IF NOT EXISTS club_members (
  club_id         INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at       TEXT    NOT NULL DEFAULT ${NOW},
  steps_this_week INTEGER NOT NULL DEFAULT 0,
  week_start      TEXT, -- Toronto Monday (YYYY-MM-DD) that steps_this_week belongs to
  PRIMARY KEY (club_id, user_id)
);

-- last_active_date is a Toronto local date (YYYY-MM-DD), not a UTC timestamp.
CREATE TABLE IF NOT EXISTS streaks (
  user_id          INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  current_days     INTEGER NOT NULL DEFAULT 0,
  longest_days     INTEGER NOT NULL DEFAULT 0,
  last_active_date TEXT
);

CREATE TABLE IF NOT EXISTS saved_locations (
  id      INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind    TEXT    NOT NULL DEFAULT 'favourite' CHECK (kind IN ('home', 'favourite')),
  label   TEXT    NOT NULL,
  lat     REAL    NOT NULL,
  lng     REAL    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_saved_locations_user ON saved_locations(user_id);

-- Signed-in (Google) sessions. Only the SHA-256 of the cookie token is stored.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT    NOT NULL DEFAULT ${NOW},
  expires_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
`;

// One small interface over the `libsql` package (the synchronous, better-sqlite3 style
// driver for Turso), so local files, in-memory guest databases and the hosted Turso
// database all run on the same engine. The wrapper hides four libsql quirks: get()
// leaves its statement open, a lone null parameter is rejected, nested transactions throw,
// and named parameters crash the process on Turso.
export type RunResult = { changes: number; lastInsertRowid: number | bigint };
export type Statement = {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): RunResult;
};
export type DB = {
  prepare(sql: string): Statement;
  exec(sql: string): void;
  /** Runs fn in one transaction and rolls back if it throws. Nested calls join the outer one. */
  transaction<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R;
  /** False while the hosted database can't be reached: calls would throw AccountsUnavailable. Local ones are always ready. */
  ready(): boolean;
  close(): void;
};

const isParamsObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && !Buffer.isBuffer(v) && !(v instanceof Uint8Array);

/**
 * "@name" parameters become numbered ones, and parameters always travel as one array. libsql
 * crashes the whole process on a named parameter in a statement that Turso runs, such as any
 * write or anything inside a transaction.
 */
function numbered(sql: string): { text: string; bind: (params: unknown[]) => unknown[] } {
  const names: string[] = [];
  const text = sql.replace(/'(?:[^']|'')*'|"[^"]*"|--[^\n]*|@([A-Za-z_]\w*)/g, (token, name?: string) => {
    if (!name) return token; // quoted text or a comment
    if (!names.includes(name)) names.push(name);
    return `?${names.indexOf(name) + 1}`;
  });
  return {
    text,
    bind(params) {
      const [first] = params;
      if (params.length === 1 && isParamsObject(first)) {
        for (const name of names) if (first[name] === undefined) throw new TypeError(`missing SQL parameter @${name}`);
        return [names.map((name) => first[name])];
      }
      return params.length === 0 ? [] : params.length === 1 && Array.isArray(first) ? params : [params];
    },
  };
}

function wrap(raw: Libsql.Database): DB {
  let depth = 0;
  return {
    prepare(sql) {
      const { text, bind } = numbered(sql);
      const st = raw.prepare(text);
      return {
        // Through all(), never st.get(): get() leaves the statement open after the first row, which
        // pins a Turso replica to an old snapshot, so later reads miss writes that already succeeded.
        get: (...params) => (st.all(...bind(params)) as unknown[])[0],
        all: (...params) => st.all(...bind(params)) as unknown[],
        run: (...params) => st.run(...bind(params)) as RunResult,
      };
    },
    exec: (sql) => void raw.exec(sql),
    transaction: (fn) => (...args) => {
      if (depth > 0) return fn(...args);
      depth++;
      try {
        return raw.transaction(() => fn(...args)).immediate() as ReturnType<typeof fn>;
      } finally {
        depth--;
      }
    },
    ready: () => true,
    close: () => void raw.close(),
  };
}

function prepareSchema(raw: Libsql.Database, hosted = false): DB {
  // Default rollback journal (not WAL) for local files: the repo may sit on NTFS/FUSE, where WAL's shared memory is unreliable.
  raw.exec('PRAGMA foreign_keys = ON');
  if (!hosted) raw.exec('PRAGMA busy_timeout = 5000'); // Turso rejects this one
  raw.exec(SCHEMA);
  const db = wrap(raw);
  addMissingColumns(db);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub)');
  return db;
}

/** A local database file, or ':memory:' for a private throwaway one. */
export function openDb(path = process.env.DB_PATH ?? DEFAULT_DB_PATH): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  return prepareSchema(new Libsql(path));
}

export const tursoConfigured = () => Boolean(process.env.TURSO_DATABASE_URL?.trim());

/**
 * The database for real accounts. With TURSO_DATABASE_URL set, the hosted Turso database is
 * the truth: reads come from a local replica file, writes go to Turso before they return. It
 * runs in a worker (see hostedDb.ts), is not ready at first, and throws AccountsUnavailable
 * whenever Turso can't be reached. It never falls back to an empty database, which would look
 * like every account had vanished. Otherwise: a local file.
 */
export function openAccountsDb(): DB {
  const syncUrl = process.env.TURSO_DATABASE_URL?.trim();
  if (!syncUrl) return openDb();
  return openHostedDb({ syncUrl, authToken: process.env.TURSO_AUTH_TOKEN ?? '', replicaPath: process.env.TURSO_REPLICA_PATH ?? DEFAULT_REPLICA_PATH });
}

/** The hosted connection itself: blocks until the first sync is done. Only the worker (hostedDbWorker.ts) calls this. */
export function openReplica(path: string, syncUrl: string, authToken: string): DB {
  mkdirSync(dirname(path), { recursive: true });
  const raw = new Libsql(path, { syncUrl, authToken } as Libsql.Options);
  (raw as unknown as { sync(): unknown }).sync();
  return prepareSchema(raw, true);
}

/** A write that broke a UNIQUE rule on `column` ("table.column"). Turso reports these without the usual error code. */
export const isUniqueClash = (err: unknown, column = '') => String((err as Error)?.message).includes(`UNIQUE constraint failed: ${column}`);

// CREATE TABLE IF NOT EXISTS doesn't add columns to tables that already exist.
// Columns added after the first release are listed here and added on startup,
// so existing databases keep working without a wipe. Add-only; never drops.
// `after` runs once, right after the column is added (e.g. to backfill values).
type AddedColumn = string | { ddl: string; after: string };
const ADDED_COLUMNS: Record<string, Record<string, AddedColumn>> = {
  users: {
    google_sub: 'TEXT', // Google's stable account id; null for demo people. Unique index above.
  },
  trips: {
    dest_name: 'TEXT',
    dest_lat: 'REAL',
    dest_lng: 'REAL',
    arrived_at: 'TEXT', // set by the server when a recorded point reaches the destination
    simulated: 'INTEGER NOT NULL DEFAULT 0', // guest-only simulated walk
    result: 'TEXT', // JSON of the finish response, so a retried finish can show it again
    demo: 'INTEGER NOT NULL DEFAULT 0',
    demo_destination: 'TEXT',
    demo_distance: 'REAL',
    flags: "TEXT NOT NULL DEFAULT '[]'",
    eco_delta: 'INTEGER NOT NULL DEFAULT 0',
    trust_delta: 'REAL NOT NULL DEFAULT 0',
  },
  club_members: {
    week_start: 'TEXT',
  },
  saved_locations: {
    kind: {
      ddl: "TEXT NOT NULL DEFAULT 'favourite' CHECK (kind IN ('home', 'favourite'))",
      // Older rows: the seed's "Home" rows become the user's home (one per user).
      after: `UPDATE saved_locations SET kind = 'home'
              WHERE label = 'Home' AND id IN (SELECT MIN(id) FROM saved_locations WHERE label = 'Home' GROUP BY user_id)`,
    },
  },
};

function addMissingColumns(db: DB) {
  for (const [table, columns] of Object.entries(ADDED_COLUMNS)) {
    const existing = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
    for (const [name, spec] of Object.entries(columns)) {
      if (existing.has(name)) continue;
      const { ddl, after } = typeof spec === 'string' ? { ddl: spec, after: undefined } : spec;
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
      if (after) db.exec(after);
    }
  }
}

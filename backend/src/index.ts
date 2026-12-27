import './env.js'; // must be first: loads backend/.env before other modules read process.env
import { serve } from '@hono/node-server';
import { buildApp } from './api.js';
import { accountsAvailable, checkStartupSettings, fakeGoogle, googleClientId, isProduction as inProduction } from './auth/config.js';
import { bootInBackground } from './boot.js';
import { openAccountsDb, tursoConfigured } from './db.js';
import { ALLOW_BACKDATED } from './routes/trips.js';
import { seedCatalogue } from './seed.js';

const isProduction = inProduction();
checkStartupSettings(); // test-only flags refuse to start in production
if (ALLOW_BACKDATED) console.warn('[trips] TEST MODE: backdated trips allowed (SCORING_ALLOW_BACKDATED=1)');
if (fakeGoogle()) console.warn('[auth] TEST MODE: made-up Google accounts allowed (AUTH_FAKE_GOOGLE=1)');

const accountsDb = openAccountsDb(); // creates the schema on startup if missing
// Merchants, rewards, clubs; never touches people or trips. A hosted database is still
// connecting at this point and does the same once it is up (hostedDbWorker.ts).
if (accountsDb.ready()) seedCatalogue(accountsDb);
const port = Number(process.env.PORT ?? 8787);
// Render and similar hosts need 0.0.0.0; HOST overrides it.
const hostname = process.env.HOST || '0.0.0.0';

// Comma separated, e.g. https://commutr.example.app. See the CORS note in api.ts.
export const frontendOrigins = (process.env.FRONTEND_ORIGINS ?? '')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const { app } = buildApp({ accountsDb, frontendOrigins });

serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.log(`Commutr backend listening on http://${hostname}:${info.port}${isProduction ? ' (production)' : ''}`);
  // Which optional features are configured: yes/no only, never values.
  const yes = (v: unknown) => (v ? 'yes' : 'no');
  const e = process.env;
  console.log(
    `[config] Gemini key: ${yes(e.GEMINI_API_KEY)}, ElevenLabs key: ${yes(e.ELEVENLABS_API_KEY)}, ElevenLabs voice: ${yes(e.ELEVENLABS_VOICE_ID)}, agent secret: ${yes(e.AGENT_TOOL_SECRET)}, ` +
      `CORS: ${isProduction ? `${frontendOrigins.length} allowed origin(s)` : 'any origin (development)'}`,
  );
  console.log(`[config] Google sign-in: ${yes(googleClientId() && accountsAvailable())}, accounts database: ${tursoConfigured() ? 'Turso' : 'local file'}`);
  if (googleClientId() && !accountsAvailable()) console.warn('[config] Google sign-in is off: set TURSO_DATABASE_URL, or accounts would be lost on every restart');
  if (isProduction && !frontendOrigins.length) console.warn('[config] FRONTEND_ORIGINS is not set: browsers on other origins cannot call this API');
  void bootInBackground(); // GTFS + place warm-up after /health is up
});

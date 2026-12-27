// The real app in its own process for the planner tests, with one difference: the agent
// tools (/api/agent/*) share the test database and act for the user in X-Test-User.
// (In the app they always act for one demo person in a private in-memory world, so their
// answers couldn't be checked against the database.) Same shape as startHarness().

import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Harness } from './harness.js';

const SELF = fileURLToPath(import.meta.url);

export async function startPlannerServer(opts: { dbName: string; port: number; env?: Record<string, string> }): Promise<Harness> {
  const { default: Database } = await import('better-sqlite3');
  const { authHeaders, BACKEND, call, testPort } = await import('./harness.js');
  const { openDb } = await import('../../src/db.js');
  const { seedDemoWorld } = await import('../../src/seed.js');
  const port = testPort(opts.port);
  const dbPath = `${BACKEND}data/${opts.dbName.replace(/\.db$/, `-${port}.db`)}`;
  const base = `http://localhost:${port}`;
  mkdirSync(`${BACKEND}data`, { recursive: true });
  for (const f of [dbPath, `${dbPath}-journal`]) rmSync(f, { force: true });
  const seeded = openDb(dbPath);
  seedDemoWorld(seeded);
  seeded.close();

  const server = spawn('npx', ['tsx', SELF], {
    cwd: BACKEND,
    env: { ...process.env, COMMUTR_ENV_FILE: 'none', DB_PATH: dbPath, PORT: String(port), SCORING_ALLOW_BACKDATED: '1', ...opts.env },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true, // own process group, so npx -> tsx -> node stop together
  });
  let log = '', exited = false;
  server.stdout.on('data', (d) => (log += d));
  server.stderr.on('data', (d) => (log += d));
  server.on('exit', () => (exited = true));
  const stop = async () => {
    if (exited || !server.pid) return;
    const done = new Promise((r) => server.once('exit', r));
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
    await Promise.race([done, new Promise((r) => setTimeout(r, 5000))]);
  };
  for (const until = Date.now() + 60_000; ; ) {
    if (await fetch(`${base}/health`).then((r) => r.ok, () => false)) break;
    if (exited || Date.now() > until) {
      await stop();
      throw new Error(`server did not start\n--- server log ---\n${log}`);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  const db = new Database(dbPath);
  db.pragma('busy_timeout = 5000');
  return { base, db, api: (userId, method, path, body) => call(base, authHeaders({ db }, userId), method, path, body), serverRunning: () => !exited, serverLog: () => log, stop };
}

if (process.argv[1] === SELF) {
  await import('../../src/env.js');
  const { serve } = await import('@hono/node-server');
  const { Hono } = await import('hono');
  const { agentAuth } = await import('../../src/agent/auth.js');
  const { buildApp } = await import('../../src/api.js');
  const { bootInBackground } = await import('../../src/boot.js');
  const { openAccountsDb } = await import('../../src/db.js');
  const { agentRoutes } = await import('../../src/routes/agent.js');
  const { testUser } = await import('./harness.js');
  const db = openAccountsDb();
  const app = new Hono();
  app.use('/api/agent/*', agentAuth(), testUser() as never);
  app.route('/api/agent', agentRoutes(db));
  const { app: main } = buildApp({ accountsDb: db });
  app.all('*', (c) => main.fetch(c.req.raw, c.env as never));
  serve({ fetch: app.fetch, port: Number(process.env.PORT) }, () => void bootInBackground());
}

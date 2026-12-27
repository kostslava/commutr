// Checks the hosted-database mode against a real libSQL server, which the other suites
// can't cover: reads right after writes, and data surviving a wiped local disk.
//
//   TURSO_TEST_URL=http://127.0.0.1:8080 npm run test:turso
//
// Use a local `sqld` or an empty scratch database, never the production one: it writes test rows.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = process.env.TURSO_TEST_URL;
if (!url) {
  console.log('test:turso skipped: set TURSO_TEST_URL to a scratch libSQL server.');
  process.exit(0);
}
const dir = mkdtempSync(join(tmpdir(), 'commutr-turso-'));
process.env.TURSO_DATABASE_URL = url;
process.env.TURSO_AUTH_TOKEN = process.env.TURSO_TEST_TOKEN ?? '';
process.env.TURSO_REPLICA_PATH = join(dir, 'replica.db');
const { openAccountsDb } = await import('../src/db.js');

try {
  let db = openAccountsDb();
  const tag = `turso-test-${Date.now()}`;
  const user = Number(db.prepare('INSERT INTO users (name, email) VALUES (?, ?)').run(tag, tag).lastInsertRowid);
  // libsql's own get() left statements open and froze the replica: 599 of 600 of these missed.
  const write = () => Number(db.prepare("INSERT INTO trips (user_id, mode) VALUES (?, 'walk')").run(user).lastInsertRowid);
  for (let i = 0; i < 60; i++) {
    const id = i % 2 ? write() : db.transaction(write)();
    assert.ok(db.prepare('SELECT id FROM trips WHERE id = ?').get(id), `trip ${id} readable right after it was written`);
  }
  assert.throws(() => db.transaction(() => { db.prepare('UPDATE users SET points = 9 WHERE id = ?').run(user); throw new Error('undo'); })(), /undo/);
  assert.equal((db.prepare('SELECT points FROM users WHERE id = ?').get(user) as { points: number }).points, 0, 'failed transaction rolls back');
  db.close();
  rmSync(dir, { recursive: true, force: true }); // what a Render restart does
  db = openAccountsDb();
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM trips WHERE user_id = ?').get(user) as { n: number }).n, 60, 'trips survive a wiped disk');
  db.prepare('DELETE FROM users WHERE id = ?').run(user);
  db.close();
  console.log('Turso: 60 reads after writes, rollback and wiped disk passed.');
} finally {
  rmSync(dir, { recursive: true, force: true });
}

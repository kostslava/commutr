// Worker side of hostedDb.ts: owns the one connection to Turso. The libsql driver is
// synchronous, so a Turso that stops answering blocks this thread and not the server.
import { workerData, type MessagePort } from 'node:worker_threads';
import { openReplica, type DB } from './db.js';
import { seedCatalogue } from './seed.js';

export type Call = { id: number; op: 'all' | 'run' | 'exec'; sql: string; params: unknown[] };
export type Reply = { id: number; value?: unknown; error?: { message: string; code: string; network: boolean } };
export type WorkerData = { port: MessagePort; signal: Int32Array; replicaPath: string; syncUrl: string; authToken: string };

const { port, signal, replicaPath, syncUrl, authToken } = workerData as WorkerData;

const REMOTE_CODES: Record<string, string> = { '5': 'SQLITE_BUSY', '517': 'SQLITE_BUSY', '1555': 'SQLITE_CONSTRAINT_PRIMARYKEY', '2067': 'SQLITE_CONSTRAINT_UNIQUE' };

/** SQL errors keep their meaning; anything about reaching Turso is marked as such. */
function describe(err: unknown): NonNullable<Reply['error']> {
  const e = err as { message?: string; code?: string };
  const message = String(e?.message ?? err);
  const remote = /RemoteSqliteFailure\(\d+, (\d+)/.exec(message)?.[1];
  const code = e?.code || (remote ? (REMOTE_CODES[remote] ?? 'SQLITE_ERROR') : '');
  const network = !remote && !code.startsWith('SQLITE_') && /Replication|WriteDelegation|sync error|transport|connect|Status|Hrana|timed out|tls/i.test(message);
  return { message, code, network };
}

function answer(reply: Reply) {
  port.postMessage(reply);
  Atomics.add(signal, 0, 1);
  Atomics.notify(signal, 0);
}

let db: DB | undefined;
try {
  db = openReplica(replicaPath, syncUrl, authToken);
  seedCatalogue(db);
  answer({ id: 0 });
} catch (err) {
  answer({ id: 0, error: describe(err) });
}

port.on('message', (message: Call | 'leave') => {
  if (message === 'leave') {
    try {
      db?.close();
    } catch {
      /* the connection is gone anyway */
    }
    process.exit(); // ends this thread only
  }
  const { id, op, sql, params } = message;
  try {
    if (!db) throw new Error('not connected');
    // Buffers arrive as plain byte arrays.
    const values = params.map((p) => (p instanceof Uint8Array ? Buffer.from(p) : p));
    if (op === 'exec') db.exec(sql);
    answer({ id, value: op === 'all' ? db.prepare(sql).all(...values) : op === 'run' ? db.prepare(sql).run(...values) : undefined });
  } catch (err) {
    answer({ id, error: describe(err) });
  }
});

// The hosted (Turso) accounts database, behind the same synchronous DB interface as a local file.
//
// The libsql driver blocks its thread on every write until Turso answers, with no time limit.
// So it runs in a worker thread, and the server waits for each answer with a deadline. When
// one passes, that worker is abandoned, every later call fails at once with AccountsUnavailable
// (HTTP 503), and a new worker is opened in the background once Turso answers again. Guests,
// /health and transit data don't use this database, so they keep working throughout.
//
// After a timeout nobody knows whether the write reached Turso. Callers must be safe to retry.

import { readdirSync, rmSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from 'node:worker_threads';
import type { DB, RunResult } from './db.js';
import type { Call, Reply, WorkerData } from './hostedDbWorker.js';

export class AccountsUnavailable extends Error {
  readonly code = 'accounts_unavailable';
  constructor(message = 'the accounts database cannot be reached') {
    super(message);
    this.name = 'AccountsUnavailable';
  }
}

const CALL_MS = 4000;
/** A whole transaction, however many statements it has. */
const TRANSACTION_MS = 6000;
/** The first sync copies the whole database, so it gets longer. It never blocks the server. */
const OPEN_MS = 60_000;
const PROBE_MS = 3000;
const BACKOFF_MS = [500, 1000, 2000, 5000, 10_000, 30_000, 60_000];
/** Abandoned threads can stay stuck in a dead connection. Past this many, new attempts are rare. */
const MAX_STUCK = 4;
const STUCK_BACKOFF_MS = 10 * 60_000;

type Connection = { worker: Worker; port: MessagePort; signal: Int32Array; replicaPath: string };

// Same file extension as this file: .ts under tsx, .js once compiled.
const WORKER_URL = new URL(`./hostedDbWorker${extname(new URL(import.meta.url).pathname)}`, import.meta.url);

export function openHostedDb(opts: { syncUrl: string; authToken: string; replicaPath: string }): DB {
  let live: Connection | null = null;
  let opening: Connection | null = null;
  let closed = false;
  let failures = 0;
  let opened = 0;
  let stuck = 0;
  let nextCallId = 1;
  let transactionEnds: number | null = null; // the running transaction's deadline
  const log = (message: string) => console.warn(`[accounts] ${message}`);

  // --- Opening, in the background ------------------------------------------------------

  /** Any HTTP answer will do. Keeps us from starting threads that would only get stuck. */
  async function tursoAnswers(): Promise<boolean> {
    try {
      const res = await fetch(opts.syncUrl.replace(/^(libsql|wss):/, 'https:').replace(/^ws:/, 'http:'), { signal: AbortSignal.timeout(PROBE_MS) });
      void res.body?.cancel();
      return true;
    } catch {
      return false;
    }
  }

  async function open() {
    if (closed) return;
    if (!(await tursoAnswers())) return retry('Turso does not answer');
    if (closed) return;

    // A new file each time: an abandoned worker may still hold the last one.
    const replicaPath = opts.replicaPath.replace(/(\.db)?$/, `-${process.pid}-${++opened}.db`);
    removeOldReplicas();
    const { port1: port, port2 } = new MessageChannel();
    const signal = new Int32Array(new SharedArrayBuffer(4));
    const data: WorkerData = { port: port2, signal, replicaPath, syncUrl: opts.syncUrl, authToken: opts.authToken };
    const worker = new Worker(WORKER_URL, { workerData: data, transferList: [port2] });
    const conn: Connection = { worker, port, signal, replicaPath };
    opening = conn;

    const timer = setTimeout(() => settle('the first sync took too long'), OPEN_MS);
    timer.unref();
    const settle = (problem?: string) => {
      clearTimeout(timer);
      port.off('message', onFirst);
      if (opening !== conn) return;
      opening = null;
      if (problem !== undefined || closed) {
        abandon(conn);
        return retry(problem ?? 'closed');
      }
      live = conn;
      failures = 0;
      port.unref();
      worker.unref();
      console.log('[accounts] connected to Turso');
    };
    const onFirst = (reply: Reply) => settle(reply.error?.message);
    port.on('message', onFirst);
    worker.on('error', (err) => {
      if (opening === conn) settle(err.message);
      else if (live === conn) goDown(err.message);
    });
  }

  function retry(reason: string) {
    if (closed) return;
    const wait = stuck >= MAX_STUCK ? STUCK_BACKOFF_MS : BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)]!;
    if (failures === 0 || wait >= 60_000) log(`accounts are unavailable (${firstLine(reason)}). Retrying in the background; the demo still works.`);
    failures++;
    setTimeout(() => void open(), wait).unref();
  }

  /**
   * Stop using a worker. It is asked to leave, never terminated: ending a thread while it is
   * inside the driver crashes the whole server once that call returns. A stuck one leaves when
   * its connection finally breaks, which also undoes any transaction it had open.
   */
  function abandon(conn: Connection) {
    stuck++;
    conn.worker.once('exit', () => stuck--);
    conn.port.postMessage('leave');
    conn.port.unref();
    conn.worker.unref();
  }

  function goDown(reason: string) {
    if (!live) return;
    const conn = live;
    live = null;
    abandon(conn);
    retry(reason);
  }

  function removeOldReplicas() {
    const dir = dirname(opts.replicaPath);
    const base = basename(opts.replicaPath).replace(/\.db$/, '');
    let files: string[] = [];
    try {
      files = readdirSync(dir);
    } catch {
      return; // no folder yet
    }
    for (const file of files) {
      if (!file.startsWith(base)) continue;
      const pid = Number(/^-(\d+)-\d+\.db/.exec(file.slice(base.length))?.[1]);
      if (pid !== process.pid && isRunning(pid)) continue; // another server on this machine
      rmSync(join(dir, file), { force: true, recursive: true });
    }
  }

  // --- Calls -----------------------------------------------------------------------------

  function call(op: Call['op'], sql: string, params: unknown[] = []): unknown {
    const conn = live;
    if (!conn) throw new AccountsUnavailable();
    const id = nextCallId++;
    const now = performance.now();
    const deadline = Math.min(now + CALL_MS, transactionEnds ?? Infinity);
    let seen = Atomics.load(conn.signal, 0);
    conn.port.postMessage({ id, op, sql, params } satisfies Call);
    for (;;) {
      for (let received; (received = receiveMessageOnPort(conn.port)); ) {
        const reply = received.message as Reply;
        if (reply.id !== id) continue;
        if (!reply.error) return reply.value;
        const { message, code, network } = reply.error;
        if (network) {
          goDown(message);
          throw new AccountsUnavailable(firstLine(message));
        }
        // Another writer holds the database: nothing was written, so "try again" is the right answer.
        if (code === 'SQLITE_BUSY') throw new AccountsUnavailable('the accounts database is busy');
        throw Object.assign(new Error(message), { code });
      }
      const left = deadline - performance.now();
      if (left <= 0 || Atomics.wait(conn.signal, 0, seen, left) === 'timed-out') {
        goDown('Turso stopped answering');
        throw new AccountsUnavailable('the accounts database took too long to answer');
      }
      seen = Atomics.load(conn.signal, 0);
    }
  }

  void open();

  return {
    prepare: (sql) => ({
      get: (...params) => (call('all', sql, params) as unknown[])[0],
      all: (...params) => call('all', sql, params) as unknown[],
      run: (...params) => call('run', sql, params) as RunResult,
    }),
    exec: (sql) => void call('exec', sql),
    transaction: (fn) => (...args) => {
      if (transactionEnds !== null) return fn(...args);
      transactionEnds = performance.now() + TRANSACTION_MS;
      const conn = live;
      try {
        call('exec', 'BEGIN IMMEDIATE');
        try {
          const result = fn(...args);
          call('exec', 'COMMIT');
          return result;
        } catch (err) {
          // Same connection still up: undo. If it was abandoned, its transaction ends with it.
          if (live && live === conn) {
            try {
              call('exec', 'ROLLBACK');
            } catch (undo) {
              // Not known to be undone: don't let later calls land inside this transaction.
              goDown(`rollback failed: ${(undo as Error).message}`);
            }
          }
          throw err;
        }
      } finally {
        transactionEnds = null;
      }
    },
    ready: () => live !== null,
    close() {
      closed = true;
      for (const conn of [live, opening]) if (conn) abandon(conn);
      live = opening = null;
      removeOldReplicas();
    },
  };
}

const firstLine = (s: string) => s.split('\n')[0]!.slice(0, 200);

function isRunning(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

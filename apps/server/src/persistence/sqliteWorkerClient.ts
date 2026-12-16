import { Worker } from "node:worker_threads";
import type { SqliteOpenOptions, SqliteQuery } from "./sqliteStatements.ts";

interface Reply {
  id: number;
  rows: readonly unknown[];
  error?: { message: string; code?: string; errcode?: number; errstr?: string };
}

export function openSqliteWorker(options: SqliteOpenOptions) {
  const entry = import.meta.url.endsWith(".ts")
    ? new URL("../sqliteWorker.ts", import.meta.url)
    : new URL("./sqliteWorker.mjs", import.meta.url);
  const worker = new Worker(entry, { workerData: options, execArgv: [] });
  const pending = new Map<
    number,
    {
      resolve: (rows: readonly unknown[]) => void;
      reject: (cause: Error) => void;
    }
  >();
  let nextId = 0;
  let failure: Error | undefined;
  let closing = false;
  const fail = (error: Error) => {
    failure = error;
    for (const call of pending.values()) call.reject(error);
    pending.clear();
  };
  worker.on("error", fail);
  const exited = new Promise<void>((resolve) => {
    worker.once("exit", (code) => {
      if (!failure && (!closing || code !== 0 || pending.size !== 0)) {
        fail(new Error(`SQLite worker exited unexpectedly (code ${code}).`));
      }
      resolve();
    });
  });
  worker.on("message", (reply: Reply) => {
    const call = pending.get(reply.id);
    if (!call) return;
    pending.delete(reply.id);
    if (reply.error) call.reject(Object.assign(new Error(reply.error.message), reply.error));
    else call.resolve(reply.rows);
  });
  return {
    execute(query: SqliteQuery) {
      return new Promise<readonly unknown[]>((resolve, reject) => {
        if (failure || closing) {
          reject(failure ?? new Error("SQLite database is not open."));
          return;
        }
        const id = ++nextId;
        worker.postMessage({ id, query }, []);
        pending.set(id, { resolve, reject });
      });
    },
    async close() {
      // Closing is ordered behind all submitted queries. Never release the
      // lifecycle lock while another thread still owns the database.
      closing = true;
      if (!failure) worker.postMessage("close", []);
      await exited;
      if (failure) throw failure;
    },
  };
}

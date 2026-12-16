// File-backed SQLite is exclusive. Move its single connection, including the
// transaction control statements, off the HTTP/WebSocket event loop.
import { parentPort, workerData } from "node:worker_threads";
import {
  openSqliteStatements,
  type SqliteOpenOptions,
  type SqliteQuery,
} from "./persistence/sqliteStatements.ts";

const port = parentPort!;
const connection = openSqliteStatements(workerData as SqliteOpenOptions);
port.on("message", (request: { id: number; query: SqliteQuery } | "close") => {
  if (request === "close") {
    connection.close();
    port.close();
    return;
  }
  const { id, query } = request;
  try {
    port.postMessage({ id, rows: connection.execute(query) });
  } catch (cause) {
    // Structured cloning Error does not retain Node's SQLite error fields.
    const error = cause as Error & { code?: string; errcode?: number; errstr?: string };
    port.postMessage({
      id,
      error: {
        message: error.message,
        code: error.code,
        errcode: error.errcode,
        errstr: error.errstr,
      },
    });
  }
});

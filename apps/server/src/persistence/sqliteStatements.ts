// The connection and its statements stay on one thread for their entire lifetime.
import { createHash } from "node:crypto";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";

export interface SqliteOpenOptions {
  filename: string;
  readOnly: boolean;
  allowExtension: boolean;
  cacheSize: number;
  cacheTtlMs: number;
}

export interface SqliteQuery {
  sql: string;
  params: readonly unknown[];
  mode: "rows" | "values" | "raw";
  bigInts: boolean;
}

const SLOW_STATEMENT_MS = 250;

export function openSqliteStatements(options: SqliteOpenOptions) {
  const db = new DatabaseSync(options.filename, {
    readOnly: options.readOnly,
    allowExtension: options.allowExtension,
  });
  const cache = new Map<string, { statement: StatementSync; reader: boolean; expires: number }>();
  function execute({ sql, params, mode, bigInts }: SqliteQuery): ReadonlyArray<unknown> {
    const start = performance.now();
    try {
      let entry = cache.get(sql);
      if (entry) cache.delete(sql);
      if (!entry || start >= entry.expires) {
        const statement = db.prepare(sql);
        entry = {
          statement,
          reader: statement.columns().length > 0,
          expires: start + options.cacheTtlMs,
        };
      }
      if (options.cacheSize > 0) {
        cache.set(sql, entry);
        if (cache.size > options.cacheSize) cache.delete(cache.keys().next().value!);
      }
      const { statement, reader } = entry;
      statement.setReadBigInts(bigInts);
      const bindings = params as SQLInputValue[];
      if (reader) {
        statement.setReturnArrays(mode === "values");
        return statement.all(...bindings);
      }
      const result = statement.run(...bindings);
      return mode === "raw" ? (result as unknown as ReadonlyArray<unknown>) : [];
    } finally {
      const elapsedMs = Math.round(performance.now() - start);
      if (elapsedMs >= SLOW_STATEMENT_MS) {
        // Statements may contain inline secrets, paths and transcript data.
        const operation =
          /^\s*(SELECT|WITH|UPDATE|INSERT|DELETE|CREATE|VACUUM|PRAGMA|COMMIT)\b/i
            .exec(sql)?.[1]
            ?.toUpperCase() ?? "OTHER";
        const fingerprint = createHash("sha256").update(sql).digest("hex").slice(0, 12);
        console.warn("[sqlite] slow statement", { operation, fingerprint, elapsedMs });
      }
    }
  }
  return { execute, close: () => db.close() };
}

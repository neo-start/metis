import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import * as SqliteClient from "./NodeSqliteClient.ts";

const layer = it.layer(SqliteClient.layerMemory());

layer("NodeSqliteClient", (it) => {
  it.effect("runs prepared queries and returns positional values", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      yield* sql`CREATE TABLE entries(id INTEGER PRIMARY KEY, name TEXT NOT NULL)`;
      yield* sql`INSERT INTO entries(name) VALUES (${"alpha"}), (${"beta"})`;

      const rows = yield* sql<{ readonly id: number; readonly name: string }>`
      SELECT id, name FROM entries ORDER BY id
    `;
      assert.equal(rows.length, 2);
      assert.equal(rows[0]?.name, "alpha");
      assert.equal(rows[1]?.name, "beta");

      const values = yield* sql`SELECT id, name FROM entries ORDER BY id`.values;
      assert.equal(values.length, 2);
      assert.equal(values[0]?.[1], "alpha");
      assert.equal(values[1]?.[1], "beta");
    }),
  );
});

it("keeps file queries off the main thread and preserves transaction, value and error semantics", async () => {
  const directory = mkdtempSync(join(tmpdir(), "metis-sql-worker-"));
  try {
    const program = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE worker_test(id INTEGER PRIMARY KEY, value BLOB)`;
      const duplicate = sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`INSERT INTO worker_test VALUES (1, NULL)`;
          yield* sql`INSERT INTO worker_test VALUES (1, NULL)`;
        }),
      );
      const failure = yield* Effect.flip(duplicate);
      assert.equal((failure.cause as { code?: string }).code, "ERR_SQLITE_ERROR");
      assert.deepEqual(yield* sql`SELECT * FROM worker_test`, []);
      yield* sql`INSERT INTO worker_test VALUES (1, ${new Uint8Array([7])})`;
      const values = yield* sql`SELECT * FROM worker_test`.values;
      assert.deepEqual(values, [[1, new Uint8Array([7])]]);
      assert.deepEqual(yield* sql`SELECT * FROM worker_test`, [
        { id: 1, value: new Uint8Array([7]) },
      ]);
      let ticks = 0;
      const timer = setInterval(() => ticks++, 5);
      try {
        yield* sql`WITH RECURSIVE t(x) AS (VALUES (0) UNION ALL SELECT x+1 FROM t WHERE x<500000)
          SELECT max(x) FROM t`;
        assert.isAbove(ticks, 1);
      } finally {
        clearInterval(timer);
      }
    });
    await Effect.runPromise(
      program.pipe(
        Effect.provide(SqliteClient.layer({ filename: join(directory, "data.sqlite") })),
      ),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

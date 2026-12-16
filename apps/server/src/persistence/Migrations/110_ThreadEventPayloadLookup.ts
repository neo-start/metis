import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Modern events are already indexed by stream_id. Keep a sparse lookup for
// imported events whose payload points at a different thread. Invalid historic
// JSON must not prevent opening the database.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_orch_events_other_thread
    ON orchestration_events(json_extract(payload_json, '$.threadId'))
    WHERE aggregate_kind = 'thread'
      AND CASE WHEN json_valid(payload_json)
        THEN json_extract(payload_json, '$.threadId') END <> stream_id
  `;
});

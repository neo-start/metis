import type * as SqlClient from "effect/unstable/sql/SqlClient";

// A single OR on stream_id and json_extract makes SQLite walk every thread
// event. Both branches here are disjoint, covered lookups. Keep the second
// predicate identical to migration 110 so SQLite can use the partial index.
export function threadEventSequences(sql: SqlClient.SqlClient, threadId: string) {
  return sql`
    SELECT sequence FROM orchestration_events
    WHERE aggregate_kind = 'thread' AND stream_id = ${threadId}
    UNION ALL
    SELECT sequence FROM orchestration_events INDEXED BY idx_orch_events_other_thread
    WHERE aggregate_kind = 'thread'
      AND CASE WHEN json_valid(payload_json)
        THEN json_extract(payload_json, '$.threadId') END <> stream_id
      AND json_extract(payload_json, '$.threadId') = ${threadId}
  `;
}

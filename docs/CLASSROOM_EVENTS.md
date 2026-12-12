# Gurukula World classroom event stream

## Purpose

The classroom event stream is the durable instructional history for one TutorOS classroom session. It is separate from ephemeral realtime signals such as presence, typing indicators, cursor movement, and transport heartbeats.

The event log is the source of truth for replay. Realtime delivery is an optimization: clients must be able to recover from disconnects by requesting events after their last committed sequence.

## Ordering and idempotency

- Each session owns a monotonically increasing `nextEventSequence` counter.
- Writers increment the counter and insert the corresponding event in one PostgreSQL transaction.
- Updating the session row serializes sequence allocation for that session. Different sessions remain independent.
- The event API acquires that same row lock before checking whether the session is LIVE. Under PostgreSQL READ COMMITTED, this makes the lifecycle check and append linearizable against pause/end/cancel transitions without forcing competing writers to restart Serializable snapshots.
- Unique constraints on `(sessionId, sequence)` and `(sessionId, commandId)` are final integrity guards.
- A client must create one stable `commandId` per logical command and reuse it for retries. A command ID must never be reused for different content.
- The append service compares normalized JSON object content, so key ordering does not change idempotency.
- Transaction conflicts are retryable with the same command ID. A retry must never generate a new command ID for the same logical action.

## Replay contract

`GET /api/classrooms/:sessionId/events?after=N&limit=L` uses an exclusive cursor: only events with `sequence > N` are returned.

- Results are ordered by ascending sequence.
- Page size is between 1 and 100.
- The server fetches one look-ahead row to calculate `hasMore`.
- `nextCursor.afterSequence` is the last event actually returned, not the look-ahead row.
- Clients should persist the cursor only after applying the corresponding events successfully.
- Reconnect by requesting from the last committed cursor; replay is safe to repeat.

## Event payload rules

- Event kind is a server-validated enum.
- Payloads are JSON objects, not arbitrary JSON scalars or arrays.
- The API caps payload size at 16 KiB.
- Do not place access tokens, invitation secrets, provider credentials, or unnecessary personal data in event payloads.
- Events should contain stable domain identifiers and enough information to render/reconstruct the intended instructional state.
- The event actor identity follows the classroom participant contract: human participant IDs are the authenticated user IDs; agent participant IDs are server-issued agent IDs.

## Snapshot and retention policy

No automatic event deletion or compaction is enabled.

Before compaction is considered, implement a versioned snapshot model with at least:

- `sessionId`
- `throughSequence` (the highest event sequence included)
- `contractVersion`
- `state` (validated serialized classroom state)
- `checksum` (integrity verification)
- `createdAt`

The snapshot and its `throughSequence` must be written atomically after replaying a contiguous event range. Recovery must load the newest supported snapshot and replay every subsequent event. A snapshot is an optimization, never a replacement for the event log until restore tests prove equivalence.

Do not delete events before all of the following exist:

1. Snapshot creation and schema-version compatibility tests.
2. Snapshot checksum and contiguous-sequence verification.
3. Replay equivalence tests comparing snapshot-plus-tail against full replay.
4. A documented retention window and backup/restore procedure.
5. A safe rollback path that preserves the original event history.

Until then, retain the complete per-session log. Deleting a classroom session may cascade its events according to the existing session deletion policy.

## Operational verification

The opt-in PostgreSQL integration runner `pnpm --filter @tutoros/db test:postgres:classroom` creates a unique schema inside a database whose name must contain `ci` or `test`. It refuses to run unless `ALLOW_DISPOSABLE_POSTGRES_SCHEMA=1` is explicitly set. It removes only the schema it created.

The runner exercises the real `appendClassroomEvent` service against PostgreSQL, including concurrent sequence allocation, concurrent idempotent retries, conflict rejection, transaction rollback, cursor pagination, and per-session sequence isolation.

The regular CI job first deploys the full Prisma migration chain to its disposable pgvector/PostgreSQL service, then runs this isolated event integration suite.

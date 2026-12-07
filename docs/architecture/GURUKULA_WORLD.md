# Gurukula World: architecture and delivery plan

Status: Accepted foundation; implementation proceeds incrementally behind additive contracts.
Date: 2026-12-06

## Product boundary

Gurukula World evolves TutorOS from a single-learner lesson workspace into a multi-participant learning environment. The first release is a browser-based classroom with an optional lightweight 3D scene. The classroom remains useful without WebGL, microphone permission, or a GPU.

The authoritative learning experience is a structured classroom session: a teacher agent conducts a lesson grounded in course materials; learners can join, ask questions, interact with a shared whiteboard, complete checks for understanding, and receive persisted progress evidence.

## Architectural decisions

### 1. Modular monolith first

Keep the existing pnpm monorepo and Next.js/FastAPI boundaries. Do not introduce microservices solely for anticipated scale. Extract services only when independent scaling, deployment, or fault isolation is demonstrated by evidence.

- Next.js remains the authenticated web application and BFF.
- PostgreSQL/Prisma remains the source of truth for users, courses, lessons, assessments, and durable classroom records.
- Redis (when provisioned) is for ephemeral presence, fan-out, rate limits, and job coordination—not authoritative learning records.
- Object storage holds uploaded media and generated assets; never store large binary media in PostgreSQL.
- The animation service remains an isolated rendering worker. Long-running rendering must not run in a web request.

### 2. Classroom domain

A classroom session is a scheduled or ad-hoc teaching event scoped to a course and owner. Participants have explicit roles: HOST, TEACHER_AGENT, STUDENT, ASSISTANT_AGENT. A session has a lifecycle: SCHEDULED, LIVE, PAUSED, ENDED, CANCELLED. All mutations are authorized server-side and scoped to the session/course owner.

The session timeline is append-oriented: learner messages, teacher turns, whiteboard commands, attendance transitions, assessment events, and moderation events are ordered events. Persist durable instructional events; keep high-frequency cursor/presence/typing signals ephemeral.

#### Session lifecycle implementation increment

The first runtime increment adds authenticated session creation, invitation-based joining, member-only session/roster reads, participant leave, and host-controlled lifecycle transitions. It remains inside the existing Next.js/Prisma modular monolith.

- A host can create a session only for a course they own. An optional lesson must belong to that same course and owner.
- The host identity and role are derived from the authenticated server session. Invitees are assigned STUDENT by the server; clients cannot request HOST or agent roles.
- The session invitation is a 256-bit random secret, returned only at creation, stored as a SHA-256 digest, and expires after 24 hours. It is submitted in a POST body, never in a URL.
- Each participant receives a separate 256-bit short-lived realtime grant (five-minute expiry), stored as a digest. The grant is a contract for the later realtime gateway; this increment does not yet expose a WebSocket or WebRTC transport.
- Cookie-authenticated mutation routes require an exact same-origin `Origin` header, or a same-origin `Referer` fallback, before authentication or database work; cross-origin and context-less requests are rejected.
- Lifecycle changes use a compare-and-set update against the expected current status. Only the host can start, pause, resume, end, or cancel. Terminal transitions invalidate the invitation and all participant grants.
- PostgreSQL constraints enforce lifecycle timestamp consistency, credential/hash-expiry pairs, human-versus-agent identity/role consistency, and at most one host participant per session.
- The current participant row represents the latest membership interval. Repeated join/leave transitions are preserved in the append-only event timeline.

#### Durable event log and replay increment

This increment adds a durable timeline to PostgreSQL without introducing a broker or a new service:

- Each classroom session owns a monotonically increasing `lastEventSequence`. The event writer increments it inside the same database transaction that inserts the event. Updating the session row serializes writers for that session; different sessions remain independent.
- The database enforces unique `(sessionId, sequence)` and `(sessionId, idempotencyKey)` constraints. Client commands carry a UUID `commandId`; retrying a previously committed command returns the original event and does not allocate another sequence. A serialization conflict is retryable with the same command ID.
- Event actors are derived from active server-side participant membership. A composite database foreign key proves the participant record belongs to the event's session; the public contract exposes the stable user/agent identity used by the roster. Reusing a command ID with a different actor, kind, or payload is rejected rather than returning another participant's event.
- Session creation, participant joins/rejoins/leaves, and host lifecycle transitions are appended in the same transaction as their state changes. This prevents the durable timeline from disagreeing with the authoritative session state.
- The authenticated event API currently accepts bounded learner messages and host-issued whiteboard commands. Learner messages require a LIVE session; host whiteboard commands are allowed in LIVE or PAUSED sessions. Teacher turns, assessments, moderation and agent-generated events are reserved for their later authorized service boundaries.
- Reconnect replay uses `GET /api/classrooms/:sessionId/events?afterSequence=N&limit=50`. Pages are ordered by sequence, capped at 100 records, and return `nextCursor`, `hasMore`, `latestSequence`, and `caughtUp`. The cursor is a sequence number, not a timestamp.
- Cursor, typing, and presence signals remain ephemeral and are not written to this table. The API does not claim WebSocket delivery; clients can poll/replay until the realtime gateway is implemented.

Payloads are schema-validated and bounded; raw invitation/realtime credentials are never event payloads. Event reads are member-scoped and mutation writes retain same-origin checks. Retention/deletion policy and load-tested throughput remain production gates.

Before production realtime transport, the WebSocket gateway must validate the Origin allowlist, authenticate the participant, authorize every command against session state/role, bound message sizes, rate-limit abusive clients, and avoid logging credentials. These controls follow the OWASP WebSocket security guidance. LiveKit is the leading WebRTC/SFU candidate for later voice/video: its access tokens carry participant identity, room grants, and expiry; use opaque participant IDs rather than names or emails in transport metadata. Set publish, subscribe, and data-publish permissions explicitly for each role because omitted grants are permissive by default. The application remains authoritative for membership and must actively remove/disconnect participants on leave or session end rather than relying on token expiry alone. See [OWASP WebSocket Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html), [LiveKit token grants](https://docs.livekit.io/frontends/reference/tokens-grants/), and [LiveKit SFU architecture](https://docs.livekit.io/reference/internals/livekit-sfu/).

### 3. Agent orchestration

Use LangGraph as the orchestration boundary, not as the source of truth. A session coordinator owns turn-taking and delegates bounded tasks to specialist capabilities: Teacher, Teaching Assistant, Visual Demonstrator, Assessment, Mentor, and Moderator.

Agents do not directly write arbitrary database records. They return validated, versioned domain commands; application services authorize and persist them. Agent output is untrusted input and must be schema-validated, size-bounded, and checked against session state.

### 4. Realtime and voice

Begin with HTTP APIs plus WebSocket session events. Add WebRTC for low-latency audio when a tested media/signaling design is ready. Do not couple classroom correctness to a particular speech or model vendor.

Voice pipeline: capture with explicit consent -> streaming ASR -> speaker/turn attribution -> session coordinator -> teacher response -> streaming TTS. Provide text fallback and accessible controls. Speaker attribution is probabilistic; never silently treat it as identity proof.

### 5. 3D as a progressive enhancement

Start with a 2D classroom layout, shared whiteboard, teacher presence, and accessible controls. Add React Three Fiber/Three.js as an optional scene layer after the classroom workflow is stable. The same session state and domain events power both 2D and 3D clients. Avoid making the 3D engine own business logic.

### 6. Privacy, safety, and tenancy

- Every read/write is authenticated and owner/session scoped.
- Session join uses short-lived, unguessable join credentials; never expose provider secrets to clients.
- Validate participant role transitions and prevent students from issuing host/agent commands.
- Obtain explicit microphone/camera consent; camera-based attention inference is out of scope for the first releases.
- Do not infer comprehension from gaze, facial expression, or presence. Use demonstrated learning evidence such as answers and learner-initiated feedback.
- Retention, deletion, recording, and guardian/teacher controls must be explicit before real student deployment.
- Uploaded course material is evidence, not executable instruction. Preserve existing prompt-injection boundaries.

## Delivery sequence

1. Foundation: versioned, framework-independent classroom contracts and architecture documentation. No database migration or runtime behavior change.
2. Single-host classroom MVP: authenticated session create/join/end, participant roster, session state, server-authorized event timeline; 2D classroom shell.
3. Teacher-agent integration: reuse grounded tutor engine and conversation history; coordinator controls turn-taking; whiteboard commands reuse existing contract.
4. Multi-learner realtime: WebSocket event protocol, reconnect/resume, presence TTL, backpressure and idempotency.
5. Voice: consent-driven WebRTC/ASR/TTS with text fallback and explicit speaker attribution confidence.
6. Interactive world: 3D campus/classroom as progressive enhancement; shared simulations and visual agent.
7. Scale and operations: load tests, observability, retention policies, cost controls, abuse prevention, disaster recovery.

## Non-functional requirements and acceptance gates

- No breaking changes to existing lesson, quiz, ingestion, or mastery APIs.
- All classroom writes enforce authentication, tenant ownership, role permissions, schema validation, idempotency where retries are possible, and bounded payload sizes.
- Realtime disconnects do not lose durable instructional events; reconnect resumes from a server-issued event cursor.
- WebGL, microphone, or GPU failure must not block core learning.
- Tests cover unauthorized access, cross-tenant access, invalid role transitions, duplicate events, reconnect ordering, and agent-output validation.
- Migrations are additive and tested against disposable PostgreSQL before deployment. Existing-database adoption must be rehearsed separately.
- Performance targets are established with realistic multi-user load tests before claiming scalability.

## Explicitly deferred

No premature microservices, blockchain, persistent 3D physics simulation, always-on video surveillance, emotion/attention scoring, autonomous grading of high-stakes exams, or custom model training. These add cost and risk before the core learning loop is validated.

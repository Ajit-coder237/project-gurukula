# API authentication and ownership inventory

Last reviewed: 2026-12-05  
Reviewed against: `master` at `0d0e86fe57c2423f0ef14fbf2a3858967e8c9757`

This is a route-level inventory, not a substitute for live multi-user integration tests. Protected handlers must authenticate before resource access and scope every resource lookup or mutation to the authenticated user's ownership.

| Route                                            | Methods   | Authentication / ownership boundary                                                                          | Test coverage status                                                                                                                              |
| ------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/animation`                                 | POST      | Authenticates and verifies the lesson belongs to the current user before creating work                       | Anonymous, foreign-owner, and owner-success route tests in `api-route-auth-matrix.test.ts`                                                        |
| `/api/courses`                                   | POST      | Authenticates; creates the course with the resolved user's ID (never accepts an owner ID from the client)    | Session-derived owner assignment tested in `api-route-auth-matrix.test.ts`                                                                        |
| `/api/courses/[courseId]/materials`              | POST      | Authenticates and verifies course ownership before reading upload data or creating material records          | Route-level anonymous/non-owner tests still needed                                                                                                |
| `/api/courses/[courseId]/materials/[materialId]` | GET       | Authenticates; filters material by material ID, course ID, and course owner                                  | Anonymous and foreign-owner tests added in `material-status-route.test.ts`                                                                        |
| `/api/ingestion`                                 | POST      | Authenticates; resolves material through its owning course before updating ingestion state or embedding text | Anonymous and foreign-owner tests added in `ingestion-route-auth.test.ts`                                                                         |
| `/api/lesson/respond`                            | POST      | Authenticates and scopes lesson lookup to the current user before reading history or persisting messages     | Route-level anonymous/non-owner tests still needed                                                                                                |
| `/api/quiz`                                      | POST      | Authenticates and verifies course ownership before generating or persisting a quiz                           | Anonymous, foreign-owner, and missing-topic tests in `api-route-auth-matrix.test.ts`; owner-success generation still needs a provider-mocked test |
| `/api/quiz/[quizId]/attempts`                    | GET, POST | Authenticates; scopes quiz lookup to its course owner and attempt history/writes to the current user         | Anonymous and foreign-owner tests exist in `quiz-attempt-route.test.ts`                                                                           |
| `/api/retrieval`                                 | POST      | Authenticates and verifies course ownership before retrieving course chunks                                  | Route-level anonymous/non-owner tests still needed                                                                                                |
| `/api/whiteboard`                                | GET, POST | Authenticates and scopes lesson reads/writes to the current user                                             | Anonymous, foreign-owner, and owner-success GET/POST tests in `api-route-auth-matrix.test.ts`; command tests cover payload/replay logic           |

## Findings and follow-up

- All ten API route modules present in the reviewed application API tree use the shared `getOrCreateCurrentUser` resolver.
- Resource-specific reads/writes are owner-scoped in the reviewed handlers. Course creation derives `userId` from the authenticated session.
- No separate server-action module was found in the reviewed application source tree; current interactive writes are routed through the API handlers listed above.
- The route matrix now exercises owner-success paths for animation creation and whiteboard reads/writes, plus a missing nested quiz topic. Retrieval, quiz-attempt, quiz-confidence, and course-creation suites already exercise successful owner paths.
- AUTH-07 remains open: course-material upload, lesson response, and quiz generation still need provider/storage-mocked owner-success tests; material-status and ingestion need explicit owner-success cases; missing-resource cases must be audited across every protected handler. These unit/route tests do not replace live multi-user integration tests.
- Re-run this inventory whenever a new API route or server action is added. New handlers must add ownership tests in the same change.

## Verification boundary

Unit tests can verify that handlers issue owner-scoped database queries and stop before mutation for non-owners. They do not replace PostgreSQL integration tests or deployment-level authorization checks.

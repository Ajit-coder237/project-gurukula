# API authentication and ownership inventory

Last reviewed: 2026-12-07
Reviewed against: `master` plus the AUTH-07 completion branch

This inventory covers the protected App Router API handlers. Route-level tests verify authentication ordering, owner-scoped lookups, successful owner workflows, and missing-resource behavior. They do not replace live multi-user integration tests.

| Route                                                | Methods   | Authorization boundary                                                                                           | Coverage                                                                                                                                                                     |
| ---------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/animation`                                     | POST      | Authenticates and verifies lesson ownership before job creation                                                  | Anonymous, foreign-owner, missing-lesson, and owner-success cases in `api-route-auth-matrix.test.ts`                                                                         |
| `/api/courses`                                       | POST      | Derives the new course owner from the authenticated session; ignores client-supplied owner IDs                   | Anonymous rejection and session-derived owner-success case in `api-route-auth-matrix.test.ts`                                                                                |
| `/api/courses/[courseId]/materials`                  | POST      | Verifies course ownership before reading multipart data, writing private storage, or enqueuing ingestion         | Anonymous, foreign-owner, missing-course, and mocked owner-success cases in `api-route-auth-matrix.test.ts` and `material-upload-route-auth.test.ts`                         |
| `/api/courses/[courseId]/materials/[materialId]`     | GET       | Filters by material ID, course ID, and owning course user                                                        | Anonymous, foreign-owner, missing-material, and owner-success cases in `material-status-route.test.ts`                                                                       |
| `/api/ingestion`                                     | POST      | Resolves the material through its owning course before changing state, embedding, or replacing chunks            | Anonymous, foreign-owner, missing-material, and mocked owner-success cases in `ingestion-route-auth.test.ts`                                                                 |
| `/api/lesson/respond`                                | POST      | Scopes lesson lookup to the current user before reading history, storing the student turn, or invoking the tutor | Anonymous, foreign-owner, missing-lesson, and mocked owner-success cases in `api-route-auth-matrix.test.ts` and `lesson-response-route-auth.test.ts`                         |
| `/api/quiz`                                          | POST      | Verifies course ownership and topic membership before calling the quiz provider or persisting a quiz             | Anonymous, foreign-owner, missing-course, missing-topic, and mocked owner-success cases in `api-route-auth-matrix.test.ts` and `quiz-generation-route-auth.test.ts`          |
| `/api/quiz/[quizId]/attempts`                        | GET, POST | Scopes quiz lookup to its course owner and attempt history/writes to the authenticated learner                   | Anonymous, foreign-owner, missing-quiz, owner-success, and learner-scoped history cases in `quiz-attempt-route.test.ts`                                                      |
| `/api/quiz/[quizId]/attempts/[attemptId]/confidence` | POST      | Scopes quiz to course owner and attempt to the authenticated learner before atomic one-time reflection           | Anonymous, foreign-owner, missing-quiz, missing/foreign-attempt, validation, and owner-success cases in `quiz-confidence-route.test.ts`                                      |
| `/api/retrieval`                                     | POST      | Verifies course ownership before embedding or retrieving chunks                                                  | Anonymous, foreign-owner, missing-course, owner-success, invalid-payload, and safe-error cases in `retrieval-route.test.ts`                                                  |
| `/api/whiteboard`                                    | GET, POST | Scopes lesson reads and writes to the current user                                                               | Anonymous, foreign-owner, missing-lesson, and owner-success GET/POST cases in `api-route-auth-matrix.test.ts`; command replay/payload tests in `whiteboard-commands.test.ts` |

## Findings and follow-up

- All 11 protected API route handlers in the reviewed application tree use the shared `getOrCreateCurrentUser` resolver.
- Resource lookups are owner-scoped before protected reads or mutations. Course creation derives `userId` from the authenticated session.
- No separate server-action module was found in the reviewed application source tree. Re-run this inventory whenever a new API route or server action is added.
- Owner-success tests mock provider, storage, and queue boundaries; they do not make external provider calls or write to a shared database.
- Missing-resource tests verify that handlers return 404 and stop before downstream provider, storage, retrieval, or persistence side effects.
- AUTH-07 route coverage is complete at the unit/route-handler level once the full web suite and production build pass. Live multi-user integration, deployed Clerk configuration, and end-to-end authorization remain separate release gates.

## Verification boundary

Unit tests verify handler authorization decisions and the owner filters sent to Prisma. PostgreSQL integration tests verify persistence behavior but do not by themselves prove Clerk session isolation. A deployed multi-user journey must still be exercised before opening classrooms to real learners.

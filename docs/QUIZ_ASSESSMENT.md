# Quiz assessment API

This document describes the first server-authoritative quiz assessment workflow.

## Generate a quiz

`POST /api/quiz`

Request:

```json
{
  "courseId": "course-id",
  "topicId": "optional-topic-id",
  "title": "Revision quiz"
}
```

The route verifies that the signed-in learner owns the course and, when supplied, the topic belongs to that course. Generated questions are validated before persistence.

Canonical answer-key contracts:

- MCQ: `{ "correctOption": "exact option text" }`. The answer must match one of the 3–5 unique options.
- SHORT_ANSWER: `{ "acceptedAnswers": ["answer", "accepted alternative"] }`. Options are not allowed.

The response is projected through an explicit student allow-list. It does not contain answer keys or explanations.

## Submit an attempt

`POST /api/quiz/:quizId/attempts`

Request:

```json
{
  "responses": {
    "question-id-1": "learner response",
    "question-id-2": "another response"
  }
}
```

The route:

1. Requires an authenticated learner.
2. Looks up the quiz through its owning course, scoped to the current user.
3. Rejects unknown question IDs and oversized/malformed submissions.
4. Grades on the server using the persisted answer keys.
5. Persists the attempt, percentage score, submitted responses, and incorrect question IDs.
6. Returns feedback, including the expected answer and explanation, only after submission.

Unanswered questions are incorrect. Scores are `correct / total × 100`, rounded to two decimal places.

### Grading semantics and limitations

- MCQ answers are matched against the exact option text. A legacy A/B/C-style answer key is accepted when it maps to an existing option.
- Short answers use deterministic normalized exact matching: Unicode NFKC normalization, trim, whitespace collapse, and case-insensitive comparison.
- This release does not claim semantic equivalence, partial credit, or AI-judged free-text grading. Those require a separately evaluated rubric and human-reviewed benchmark.
- An unsupported or malformed stored answer key fails closed with HTTP 422; it never silently marks a question correct.
- No answer key is returned by quiz generation or attempt-history endpoints. The post-submission feedback endpoint intentionally reveals the correct answer and explanation to the learner who owns the quiz.

## Retrieve attempt history

`GET /api/quiz/:quizId/attempts`

Returns up to the 20 most recent attempts for the signed-in owner, with only attempt ID, score, and submission timestamp. It does not return stored responses or answer keys.

## Verification boundary

Unit tests cover schema validation, deterministic grading, authentication/ownership behavior, persistence calls, and score-history scoping. A live disposable-PostgreSQL integration test is still required before marking QUIZ-02 complete or deploying the feature.


## Topic mastery updates

When a generated quiz is linked to a topic, a successfully graded attempt updates that learner's topic confidence in the same serializable PostgreSQL transaction as the attempt record. The update uses the verified correct/total question counts and a prior strength of four pseudo-observations to dampen very short quizzes. The latest evidence note records the attempt ID and score, not the learner's raw answers.

A quiz without a topic still records its attempt but does not change topic mastery. Tutor-message activity alone does not change mastery. Explicit learner confidence ratings and other interaction evidence remain future inputs; this avoids treating engagement as proof of understanding. The update rule is a bounded progress estimate, not a clinically or psychometrically calibrated probability.

The lesson assessment panel also asks for an optional post-quiz confidence rating (1–5). The rating is stored on the attempt and updates topic mastery with a lower weight than graded quiz outcomes. A reflection can be saved only once per attempt. Self-report is kept distinct from objective quiz accuracy and is not presented as proof of understanding.

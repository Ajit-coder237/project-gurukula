export interface GradedQuizQuestion {
  id: string;
  questionType: string;
  options: unknown;
  answerKey: unknown;
  explanation: string;
}

export interface QuizQuestionResult {
  questionId: string;
  isCorrect: boolean;
  submittedAnswer: string;
  correctAnswer: string;
  explanation: string;
}

export interface QuizGradingResult {
  score: number;
  correctCount: number;
  totalQuestions: number;
  responses: Record<string, string>;
  incorrectQuestionIds: string[];
  results: QuizQuestionResult[];
}

export class QuizGradingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuizGradingError";
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function normalizeAnswer(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function stringOptions(value: unknown): string[] | null {
  if (
    !Array.isArray(value) ||
    !value.every((option): option is string => typeof option === "string")
  ) {
    return null;
  }
  return value;
}

function acceptedAnswers(question: GradedQuizQuestion): string[] | null {
  const key = asRecord(question.answerKey);
  if (!key) return null;

  if (question.questionType === "MCQ") {
    const options = stringOptions(question.options);
    if (!options || options.length < 2) return null;

    const index = key.correctOptionIndex;
    if (typeof index === "number" && Number.isInteger(index)) {
      return index >= 0 && index < options.length ? [options[index]!] : null;
    }

    const candidate =
      typeof key.correctOption === "string"
        ? key.correctOption
        : typeof key.correctAnswer === "string"
          ? key.correctAnswer
          : typeof key.answer === "string"
            ? key.answer
            : null;
    if (!candidate) return null;

    // Accept either the exact option text or a conventional A/B/C option label.
    const letterIndex = /^[A-Z]$/i.test(candidate)
      ? candidate.toUpperCase().charCodeAt(0) - 65
      : -1;
    const resolved =
      letterIndex >= 0 && letterIndex < options.length
        ? options[letterIndex]
        : options.find(
            (option) => normalizeAnswer(option) === normalizeAnswer(candidate),
          );
    return resolved ? [resolved] : null;
  }

  if (question.questionType === "SHORT_ANSWER") {
    const candidates = Array.isArray(key.acceptedAnswers)
      ? key.acceptedAnswers
      : [
          key.expectedAnswer ??
            key.correctAnswer ??
            key.answer ??
            key.correctOption,
        ];
    if (
      candidates.length === 0 ||
      !candidates.every(
        (candidate): candidate is string =>
          typeof candidate === "string" && candidate.trim().length > 0,
      )
    ) {
      return null;
    }
    return candidates;
  }

  return null;
}

/**
 * Deterministic first-release grading. Short answers use normalized exact
 * matching; semantic/LLM grading is intentionally not implied.
 */
export function gradeQuizSubmission(
  questions: GradedQuizQuestion[],
  submittedResponses: Record<string, string>,
): QuizGradingResult {
  if (questions.length === 0) {
    throw new QuizGradingError("This quiz has no gradable questions.");
  }

  const questionIds = new Set(questions.map((question) => question.id));
  const unknownIds = Object.keys(submittedResponses).filter(
    (questionId) => !questionIds.has(questionId),
  );
  if (unknownIds.length > 0) {
    throw new QuizGradingError("The submission contains an unknown question.");
  }

  const results = questions.map((question) => {
    const expected = acceptedAnswers(question);
    if (!expected) {
      throw new QuizGradingError(
        "This quiz contains an unsupported answer key and cannot be graded safely.",
      );
    }

    const submittedAnswer = submittedResponses[question.id]?.trim() ?? "";
    const isCorrect =
      submittedAnswer.length > 0 &&
      expected.some(
        (answer) =>
          normalizeAnswer(answer) === normalizeAnswer(submittedAnswer),
      );

    return {
      questionId: question.id,
      isCorrect,
      submittedAnswer,
      correctAnswer: expected[0]!,
      explanation: question.explanation,
    };
  });

  const correctCount = results.filter((result) => result.isCorrect).length;
  const totalQuestions = questions.length;

  return {
    score: Number(((correctCount / totalQuestions) * 100).toFixed(2)),
    correctCount,
    totalQuestions,
    responses: Object.fromEntries(
      results.map((result) => [result.questionId, result.submittedAnswer]),
    ),
    incorrectQuestionIds: results
      .filter((result) => !result.isCorrect)
      .map((result) => result.questionId),
    results,
  };
}

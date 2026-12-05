export interface StudentQuizQuestion {
  id: string;
  prompt: string;
  questionType: string;
  options: string[] | null;
  orderIndex: number;
}

export interface StudentQuizPayload {
  id: string;
  courseId: string;
  topicId: string | null;
  title: string;
  createdAt: string;
  questions: StudentQuizQuestion[];
}

type QuizQuestionRecord = {
  id: string;
  prompt: string;
  questionType: string;
  options: unknown;
  orderIndex: number;
  answerKey?: unknown;
  explanation?: unknown;
};

type QuizRecord = {
  id: string;
  courseId: string;
  topicId: string | null;
  title: string;
  createdAt: Date;
  generatedByLessonId?: string | null;
  questions: QuizQuestionRecord[];
};

function toStudentOptions(options: unknown): string[] | null {
  if (!Array.isArray(options)) return null;
  if (
    !options.every((option): option is string => typeof option === "string")
  ) {
    return null;
  }
  return options;
}

/**
 * Explicit allow-list for student-facing quiz data. Answer keys and grading
 * explanations remain server-side even if a future Prisma query selects them.
 */
export function toStudentQuiz(quiz: QuizRecord): StudentQuizPayload {
  return {
    id: quiz.id,
    courseId: quiz.courseId,
    topicId: quiz.topicId,
    title: quiz.title,
    createdAt: quiz.createdAt.toISOString(),
    questions: quiz.questions.map((question) => ({
      id: question.id,
      prompt: question.prompt,
      questionType: question.questionType,
      options: toStudentOptions(question.options),
      orderIndex: question.orderIndex,
    })),
  };
}

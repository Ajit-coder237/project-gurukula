ALTER TABLE "QuizAttempt"
ADD COLUMN "selfReportedConfidence" INTEGER;

ALTER TABLE "QuizAttempt"
ADD CONSTRAINT "QuizAttempt_selfReportedConfidence_check"
CHECK (
  "selfReportedConfidence" IS NULL OR
  ("selfReportedConfidence" >= 1 AND "selfReportedConfidence" <= 5)
);

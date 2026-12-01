import { describe, expect, it } from "vitest";
import { envSchema } from "./index";

const validEnv = {
  DATABASE_URL: "postgresql://user:pass@localhost:5432/tutoros",
  OPENAI_API_KEY: "test-key",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example",
  CLERK_SECRET_KEY: "sk_test_example",
  S3_ENDPOINT: "http://localhost:9000",
  S3_BUCKET: "tutoros",
  S3_ACCESS_KEY_ID: "test-access",
  S3_SECRET_ACCESS_KEY: "test-secret",
  POSTHOG_KEY: "test-posthog",
  SENTRY_DSN: "https://example@o0.ingest.sentry.io/0"
};

describe("envSchema", () => {
  it("accepts a complete valid environment", () => {
    expect(envSchema.safeParse(validEnv).success).toBe(true);
  });

  it("rejects missing required secrets", () => {
    const { OPENAI_API_KEY: _removed, ...incomplete } = validEnv;
    expect(envSchema.safeParse(incomplete).success).toBe(false);
  });
});

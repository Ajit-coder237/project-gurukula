import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AiNotConfiguredError,
  chatTargets,
  embeddingModelName,
  withChatFallback,
} from "../lib/ai-provider";

afterEach(() => vi.unstubAllEnvs());

function keys(env: Record<string, string>) {
  for (const name of ["OPENAI_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "AI_PROVIDER", "AI_FALLBACK_PROVIDER", "AI_MODEL", "EMBEDDING_PROVIDER"]) {
    vi.stubEnv(name, env[name] ?? "");
  }
}

describe("ai provider selection", () => {
  it("orders primary then fallback and skips providers without a key", () => {
    keys({ AI_PROVIDER: "openrouter", AI_FALLBACK_PROVIDER: "gemini", GEMINI_API_KEY: "g" });
    expect(chatTargets().map((t) => t.provider)).toEqual(["gemini"]);

    keys({ AI_PROVIDER: "openrouter", AI_FALLBACK_PROVIDER: "gemini", GEMINI_API_KEY: "g", OPENROUTER_API_KEY: "o", AI_MODEL: "x/custom" });
    expect(chatTargets().map((t) => `${t.provider}:${t.model}`)).toEqual([
      "openrouter:x/custom",
      "gemini:gemini-flash-lite-latest",
    ]);
  });

  it("defaults to OpenAI, as before", () => {
    keys({ OPENAI_API_KEY: "sk" });
    expect(chatTargets().map((t) => `${t.provider}:${t.model}`)).toEqual(["openai:gpt-4.1-mini"]);
    expect(embeddingModelName()).toBe("text-embedding-3-small");
  });

  it("uses Gemini embeddings when asked, and OpenAI when the provider has none", () => {
    keys({ EMBEDDING_PROVIDER: "gemini" });
    expect(embeddingModelName()).toBe("gemini-embedding-001");
    keys({ EMBEDDING_PROVIDER: "openrouter" });
    expect(embeddingModelName()).toBe("text-embedding-3-small");
  });

  it("falls back to the next provider when the first fails", async () => {
    keys({ AI_PROVIDER: "openrouter", AI_FALLBACK_PROVIDER: "gemini", GEMINI_API_KEY: "g", OPENROUTER_API_KEY: "o" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const run = vi.fn(async ({ provider }: { provider: string }) => {
      if (provider === "openrouter") throw new Error("402 no credits");
      return provider;
    });
    await expect(withChatFallback(run)).resolves.toBe("gemini");
    expect(run).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("throws when no provider has a key", async () => {
    keys({});
    await expect(withChatFallback(async () => "x")).rejects.toBeInstanceOf(AiNotConfiguredError);
  });
});

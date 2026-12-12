import OpenAI from "openai";

/**
 * Every provider here speaks the OpenAI Chat Completions/Embeddings API, so one
 * SDK covers all of them. Selected with AI_PROVIDER, AI_FALLBACK_PROVIDER and
 * EMBEDDING_PROVIDER; AI_MODEL overrides the primary chat model.
 */
const PROVIDERS = {
  openai: {
    baseURL: undefined,
    keyEnv: "OPENAI_API_KEY",
    chatModel: "gpt-4.1-mini",
    embeddingModel: "text-embedding-3-small",
  },
  gemini: {
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
    keyEnv: "GEMINI_API_KEY",
    // The full Flash models took 25-50 s per tutor turn in testing; lite answers in ~1 s.
    chatModel: "gemini-flash-lite-latest",
    embeddingModel: "gemini-embedding-001",
  },
  openrouter: {
    baseURL: "https://openrouter.ai/api/v1",
    keyEnv: "OPENROUTER_API_KEY",
    chatModel: "google/gemini-3.5-flash-lite",
    embeddingModel: null,
  },
} as const;

export type AiProvider = keyof typeof PROVIDERS;

export interface ChatTarget {
  provider: AiProvider;
  client: OpenAI;
  model: string;
}

function providerName(value: string | undefined, fallback: AiProvider): AiProvider {
  const name = (value ?? fallback).trim().toLowerCase();
  return name in PROVIDERS ? (name as AiProvider) : fallback;
}

function clientFor(provider: AiProvider, options: { timeout: number; maxRetries: number }) {
  const config = PROVIDERS[provider];
  const apiKey = process.env[config.keyEnv];
  return apiKey ? new OpenAI({ apiKey, baseURL: config.baseURL, ...options }) : null;
}

/** Primary chat provider first, then the fallback; providers without a key are skipped. */
export function chatTargets(
  options = { timeout: 45_000, maxRetries: 1 },
): ChatTarget[] {
  const primary = providerName(process.env.AI_PROVIDER, "openai");
  const fallback = process.env.AI_FALLBACK_PROVIDER
    ? providerName(process.env.AI_FALLBACK_PROVIDER, primary)
    : primary;

  return [...new Set([primary, fallback])].flatMap((provider) => {
    const client = clientFor(provider, options);
    if (!client) return [];
    const model =
      provider === primary && process.env.AI_MODEL
        ? process.env.AI_MODEL
        : PROVIDERS[provider].chatModel;
    return [{ provider, client, model }];
  });
}

/** Tries each chat target in order; throws the last error if all fail. */
export async function withChatFallback<T>(
  run: (target: ChatTarget) => Promise<T>,
  options?: { timeout: number; maxRetries: number },
): Promise<T> {
  const targets = chatTargets(options);
  if (targets.length === 0) throw new AiNotConfiguredError();
  let lastError: unknown;
  for (const target of targets) {
    try {
      return await run(target);
    } catch (error) {
      lastError = error;
      console.warn(
        `[ai] ${target.provider}/${target.model} failed; ${target === targets.at(-1) ? "no fallback left" : "trying fallback"}.`,
        error instanceof Error ? error.message.slice(0, 200) : "",
      );
    }
  }
  throw lastError;
}

export class AiNotConfiguredError extends Error {
  constructor() {
    super("No AI provider key is configured.");
    this.name = "AiNotConfiguredError";
  }
}

export function embeddingProviderName(): AiProvider {
  const name = providerName(process.env.EMBEDDING_PROVIDER, "openai");
  return PROVIDERS[name].embeddingModel ? name : "openai";
}

export function embeddingModelName(): string {
  return PROVIDERS[embeddingProviderName()].embeddingModel!;
}

export function embeddingClient(): OpenAI {
  const provider = embeddingProviderName();
  const client = clientFor(provider, { timeout: 60_000, maxRetries: 3 });
  if (!client) {
    throw new Error(`${PROVIDERS[provider].keyEnv} is required for semantic course search.`);
  }
  return client;
}

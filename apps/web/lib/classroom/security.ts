import { createHash, randomBytes } from "node:crypto";

export const CLASSROOM_INVITE_TTL_MS = 24 * 60 * 60 * 1_000;
export const CLASSROOM_PARTICIPANT_TOKEN_TTL_MS = 5 * 60 * 1_000;

/** Generates an unguessable bearer secret. Only its hash is persisted. */
export function createClassroomSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function hashClassroomSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

/**
 * Rejects cookie-authenticated mutations without a verifiable same-origin
 * browser context. Origin is preferred; Referer is a strict fallback.
 */
export function isSameOriginRequest(request: Request): boolean {
  const expectedOrigin = new URL(request.url).origin;
  const origin = request.headers.get("origin");

  if (origin !== null) {
    try {
      return new URL(origin).origin === expectedOrigin;
    } catch {
      return false;
    }
  }

  const referer = request.headers.get("referer");
  if (!referer) return false;

  try {
    return new URL(referer).origin === expectedOrigin;
  } catch {
    return false;
  }
}

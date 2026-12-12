import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  getPrivateObjectStore,
  resetPrivateObjectStoreForTests,
} from "../lib/storage/private-object-store";

const previousBucket = process.env.S3_BUCKET;

afterEach(() => {
  if (previousBucket === undefined) delete process.env.S3_BUCKET;
  else process.env.S3_BUCKET = previousBucket;
  resetPrivateObjectStoreForTests();
});

describe("local private object storage", () => {
  it("stores, reads, and deletes an opaque private object key", async () => {
    process.env.S3_BUCKET = "";
    resetPrivateObjectStoreForTests();

    const store = getPrivateObjectStore();
    const key = "test-fixtures/" + randomUUID() + "/course-note.txt";
    const bytes = new TextEncoder().encode("Private curriculum source text");
    const sha256 = "test-sha256";

    await store.put({
      key,
      body: bytes,
      contentType: "text/plain",
      sha256,
    });

    expect(await store.get(key)).toEqual(Buffer.from(bytes));
    await store.delete(key);
    await expect(store.get(key)).rejects.toThrow();
  });

  it("rejects object keys that resolve outside the private storage root", async () => {
    process.env.S3_BUCKET = "";
    resetPrivateObjectStoreForTests();

    const store = getPrivateObjectStore();
    await expect(store.get("../outside-private-storage.txt")).rejects.toThrow(
      "Invalid private object key.",
    );
  });
});

import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export interface StoredObject {
  key: string;
  body: Uint8Array;
  contentType: string;
  sha256: string;
}

export interface PrivateObjectStore {
  put(input: StoredObject): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

let s3Client: S3Client | undefined;

function getS3Client() {
  if (s3Client) return s3Client;

  const endpoint = process.env.S3_ENDPOINT;
  const region = process.env.S3_REGION ?? "us-east-1";
  const accessKeyId =
    process.env.S3_ACCESS_KEY_ID ?? process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey =
    process.env.S3_SECRET_ACCESS_KEY ?? process.env.AWS_SECRET_ACCESS_KEY;

  if (Boolean(accessKeyId) !== Boolean(secretAccessKey)) {
    throw new Error(
      "Configure both S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY, or use an IAM role.",
    );
  }

  s3Client = new S3Client({
    region,
    ...(endpoint ? { endpoint } : {}),
    forcePathStyle:
      process.env.S3_FORCE_PATH_STYLE === "true" ||
      Boolean(endpoint && !endpoint.includes("amazonaws.com")),
    ...(accessKeyId && secretAccessKey
      ? { credentials: { accessKeyId, secretAccessKey } }
      : {}),
  });

  return s3Client;
}

function getBucket() {
  const bucket = process.env.S3_BUCKET;
  if (!bucket)
    throw new Error("S3_BUCKET must be configured for production uploads.");
  return bucket;
}

function getServerSideEncryption(): "AES256" | "aws:kms" | undefined {
  const configured = process.env.S3_SERVER_SIDE_ENCRYPTION;
  if (!configured) return undefined;
  if (configured === "AES256" || configured === "aws:kms") return configured;
  throw new Error(
    "S3_SERVER_SIDE_ENCRYPTION must be AES256 or aws:kms when configured.",
  );
}

function getLocalPath(key: string) {
  const root = path.resolve(process.cwd(), ".data", "private-uploads");
  const resolved = path.resolve(root, ...key.split("/"));
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error("Invalid private object key.");
  }
  return resolved;
}

class LocalPrivateObjectStore implements PrivateObjectStore {
  async put(input: StoredObject) {
    const destination = getLocalPath(input.key);
    const temporary = destination + "." + randomUUID() + ".tmp";
    await mkdir(path.dirname(destination), { recursive: true });
    try {
      await writeFile(temporary, input.body, { flag: "wx" });
      await rename(temporary, destination);
      await writeFile(
        destination + ".json",
        JSON.stringify({
          contentType: input.contentType,
          sha256: input.sha256,
        }),
      );
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async get(key: string) {
    return readFile(getLocalPath(key));
  }

  async delete(key: string) {
    const filePath = getLocalPath(key);
    await Promise.all([
      rm(filePath, { force: true }),
      rm(filePath + ".json", { force: true }),
    ]);
  }
}

class S3PrivateObjectStore implements PrivateObjectStore {
  async put(input: StoredObject) {
    await getS3Client().send(
      new PutObjectCommand({
        Bucket: getBucket(),
        Key: input.key,
        Body: input.body,
        ContentLength: input.body.byteLength,
        ContentType: input.contentType,
        Metadata: { sha256: input.sha256 },
        ServerSideEncryption: getServerSideEncryption(),
      }),
    );
  }

  async get(key: string) {
    const result = await getS3Client().send(
      new GetObjectCommand({ Bucket: getBucket(), Key: key }),
    );
    if (!result.Body)
      throw new Error(
        "The uploaded document could not be retrieved from storage.",
      );
    return Buffer.from(await result.Body.transformToByteArray());
  }

  async delete(key: string) {
    await getS3Client().send(
      new DeleteObjectCommand({ Bucket: getBucket(), Key: key }),
    );
  }
}

let objectStore: PrivateObjectStore | undefined;

export function getPrivateObjectStore(): PrivateObjectStore {
  if (objectStore) return objectStore;

  if (process.env.S3_BUCKET) {
    objectStore = new S3PrivateObjectStore();
    return objectStore;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "Configure S3_BUCKET and S3 storage credentials before accepting uploads.",
    );
  }

  objectStore = new LocalPrivateObjectStore();
  return objectStore;
}

/** Test-only hook; production code should use the configured adapter. */
export function resetPrivateObjectStoreForTests() {
  objectStore = undefined;
  s3Client = undefined;
}

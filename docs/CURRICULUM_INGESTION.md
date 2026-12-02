# Curriculum document ingestion and retrieval

## Supported materials

Course owners can upload PDF, DOCX, PPTX, and UTF-8 TXT files from the course page. The upload endpoint verifies the signed-in user's course ownership before accepting the file. The browser's MIME declaration is checked against the filename extension, and the server independently checks the PDF signature or OOXML ZIP package structure.

| Format | Extraction strategy          | Provenance                         |
| ------ | ---------------------------- | ---------------------------------- |
| PDF    | PDF.js text layer extraction | Page number                        |
| DOCX   | Mammoth raw-text extraction  | Document section                   |
| PPTX   | OOXML slide text extraction  | Slide number in presentation order |
| TXT    | Strict UTF-8 decoding        | Text document                      |

Scanned/image-only PDFs are rejected with an explicit OCR-required message. No OCR or image understanding is implied by this release. DOCX does not have a reliable fixed page layout without a rendering engine, so its citations identify the document rather than inventing page numbers.

## Resource limits

The current first-release limits are deliberately bounded:

- 10 MiB maximum uploaded file size.
- 2,000 ZIP entries, 50 MiB aggregate expanded size, and 25 MiB per ZIP entry for DOCX/PPTX containers.
- 400 pages per PDF and 400 slides per presentation.
- 3,000,000 extracted text characters per document.
- 2,000 generated chunks per upload.

A document that exceeds a limit is rejected and the material is marked FAILED with an explanatory ingestion error. The service never silently truncates a document and marks it complete.

## Storage

Original documents are kept in a private object store. The storage key is generated from server-side course/material identifiers; a client filename is used only as display metadata and is sanitized. No public object URL is returned.

For local development, leave \`S3_BUCKET\` empty. The server writes to \`.data/private-uploads\`, which is excluded from Git. Do not use this local adapter for production.

For production, configure a private S3-compatible bucket and set:

- \`S3_BUCKET\`
- \`S3_REGION\` (defaults to \`us-east-1\`)
- Optional \`S3_ENDPOINT\` for S3-compatible services
- Optional \`S3_FORCE_PATH_STYLE=true\` when required by the provider
- Either \`S3_ACCESS_KEY_ID\` and \`S3_SECRET_ACCESS_KEY\`, or the AWS SDK's configured IAM credentials
- Optional \`S3_SERVER_SIDE_ENCRYPTION=AES256\` or \`aws:kms\`

Block public access on the bucket and grant the application role only the object permissions it needs. Bucket lifecycle, encryption-at-rest, backups, and retention should follow the deployment's data governance policy.

## Ingestion lifecycle

A successful upload creates a CourseMaterial row in PENDING, stores the original privately, and advances it to PROCESSING. The server extracts source sections, chunks each section independently, obtains embeddings, and then commits the replacement chunks and vectors in one database transaction. Only after that transaction succeeds is the material marked COMPLETED.

On failure, the material is marked FAILED with a bounded error message. Re-uploading an identical file is blocked while an earlier copy is PENDING, PROCESSING, or COMPLETED; a failed upload can be retried. The material's previous searchable chunk set is retained if a replacement embedding operation fails.

The original object is stored before extraction so it remains available for later retry or an administrative repair workflow. Re-ingestion marks the prior searchable chunks inactive and removes their vectors, but retains the chunk rows so historical lesson-message citations remain valid. Retrieval queries only active chunks.

Orphan-object cleanup and a durable background ingestion queue are follow-up operations work; this release performs ingestion synchronously in the Next.js Node route.

## Chunking and embeddings

Chunks are created independently for each source section so that a chunk never crosses a PDF page or presentation slide boundary. The chunk metadata records a stable source-section index and, where available, page number, slide number, and section label.

The embedding model is \`text-embedding-3-small\` with 1,536 dimensions. Embeddings are requested in batches of 32 and validated for finite values and exact dimensions before storage. The model name and dimensions are stored with every vector so later model upgrades can coexist with existing vectors.

Prisma does not expose PostgreSQL's \`vector\` type as a normal field in this schema. Vector inserts and cosine-distance reads therefore use parameterized Prisma raw SQL; vector values are validated and serialized separately from SQL syntax.

## Retrieval

Retrieval is scoped by course ownership and joins chunks back to their course materials. It combines:

1. PostgreSQL full-text search using \`to_tsvector('simple', content)\` and \`plainto_tsquery\`.
2. pgvector cosine-distance ranking using the \`<=>\` operator and the selected embedding model/dimension.

The two ranked lists are combined with weighted reciprocal-rank fusion (semantic 0.7, lexical 0.3, k=60). The database query bounds each candidate list and the response limit. If embedding generation is temporarily unavailable, the tutor falls back to course-filtered full-text retrieval for that request.

Page and slide provenance is included in tutor citation metadata and displayed in the lesson conversation. The same chunk ID remains the citation reference for a retrieved excerpt.

A GIN expression index supports the PostgreSQL text-search expression. Vector search is exact cosine search in this release; an HNSW index is intentionally deferred until a reviewed course-query benchmark demonstrates a useful recall/latency trade-off for the deployment's corpus size and course filters.

## Verification

Unit tests cover:

- PDF page extraction and scanned-PDF rejection.
- DOCX text extraction.
- PPTX slide order and slide provenance.
- Invalid document signatures and ZIP expanded-size limits.
- Page/slide provenance in chunk creation.
- Reciprocal-rank fusion and metadata retention.

The tests use generated in-memory fixtures and do not require a database or OpenAI credentials. A live S3-compatible storage round-trip, real OpenAI embedding request, database migration against a clean production-like PostgreSQL instance, OCR, and the full sign-in-to-tutor browser journey are not claimed by these tests.

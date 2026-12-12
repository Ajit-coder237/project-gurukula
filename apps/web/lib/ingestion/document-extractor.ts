import mammoth from "mammoth";
import { unzipSync } from "fflate";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

export type DocumentFormat = "pdf" | "docx" | "pptx" | "txt";

export interface ExtractedSection {
  text: string;
  pageNumber?: number;
  slideNumber?: number;
  sectionLabel?: string;
}

export interface DocumentExtraction {
  format: DocumentFormat;
  sections: ExtractedSection[];
  extractedCharacters: number;
}

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_EXTRACTED_CHARACTERS = 3_000_000;
const MAX_ARCHIVE_ENTRIES = 2_000;
const MAX_ARCHIVE_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
const MAX_ARCHIVE_ENTRY_BYTES = 25 * 1024 * 1024;
const MAX_PDF_PAGES = 400;
const MAX_PPTX_SLIDES = 400;

export class DocumentIngestionError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "UNSUPPORTED_FORMAT"
      | "INVALID_FILE"
      | "ARCHIVE_LIMIT"
      | "PAGE_LIMIT"
      | "EXTRACTED_TEXT_LIMIT"
      | "NO_EXTRACTABLE_TEXT"
      | "MATERIAL_NOT_FOUND"
      | "STORAGE_INTEGRITY_FAILED",
  ) {
    super(message);
    this.name = "DocumentIngestionError";
  }
}

export function detectDocumentFormat(filename: string): DocumentFormat {
  const extension = filename.toLowerCase().split(".").pop();
  switch (extension) {
    case "pdf":
    case "docx":
    case "pptx":
    case "txt":
      return extension;
    default:
      throw new DocumentIngestionError(
        "Only PDF, DOCX, PPTX, and TXT files are supported.",
        "UNSUPPORTED_FORMAT",
      );
  }
}

function assertFileSignature(bytes: Uint8Array, format: DocumentFormat) {
  if (format === "pdf") {
    const header = new TextDecoder().decode(bytes.slice(0, 1_024));
    if (!header.includes("%PDF-")) {
      throw new DocumentIngestionError(
        "The uploaded file is not a valid PDF.",
        "INVALID_FILE",
      );
    }
    return;
  }

  if (format === "txt") return;

  // OOXML documents are ZIP containers. Their internal package parts are
  // checked after the central directory has been validated.
  if (
    bytes.length < 4 ||
    bytes[0] !== 0x50 ||
    bytes[1] !== 0x4b ||
    ![0x03, 0x05, 0x07].includes(bytes[2]) ||
    ![0x04, 0x06, 0x08].includes(bytes[3])
  ) {
    throw new DocumentIngestionError(
      "The uploaded Office document is not a valid ZIP-based file.",
      "INVALID_FILE",
    );
  }
}

interface ZipEntryInfo {
  name: string;
  uncompressedSize: number;
}

/**
 * Inspect ZIP central-directory metadata before decompressing anything.
 * This prevents small compressed uploads from expanding without a bound.
 */
function inspectZipArchive(bytes: Uint8Array): ZipEntryInfo[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minimumSearchOffset = Math.max(0, bytes.length - 65_557);
  let endOffset = -1;

  for (
    let offset = bytes.length - 22;
    offset >= minimumSearchOffset;
    offset -= 1
  ) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      endOffset = offset;
      break;
    }
  }

  if (endOffset < 0 || endOffset + 22 > bytes.length) {
    throw new DocumentIngestionError(
      "The Office document archive is incomplete.",
      "INVALID_FILE",
    );
  }

  const diskNumber = view.getUint16(endOffset + 4, true);
  const centralDirectoryDisk = view.getUint16(endOffset + 6, true);
  const entriesOnDisk = view.getUint16(endOffset + 8, true);
  const entryCount = view.getUint16(endOffset + 10, true);
  const centralDirectorySize = view.getUint32(endOffset + 12, true);
  const centralDirectoryOffset = view.getUint32(endOffset + 16, true);

  if (
    diskNumber !== 0 ||
    centralDirectoryDisk !== 0 ||
    entriesOnDisk !== entryCount ||
    entryCount === 0xffff ||
    centralDirectoryOffset === 0xffffffff ||
    centralDirectorySize === 0xffffffff ||
    entryCount > MAX_ARCHIVE_ENTRIES ||
    centralDirectoryOffset + centralDirectorySize > endOffset
  ) {
    throw new DocumentIngestionError(
      "The Office document uses an unsupported or oversized ZIP layout.",
      "ARCHIVE_LIMIT",
    );
  }

  const entries: ZipEntryInfo[] = [];
  let totalUncompressedBytes = 0;
  let offset = centralDirectoryOffset;

  for (let index = 0; index < entryCount; index += 1) {
    if (
      offset + 46 > bytes.length ||
      view.getUint32(offset, true) !== 0x02014b50
    ) {
      throw new DocumentIngestionError(
        "The Office document archive is malformed.",
        "INVALID_FILE",
      );
    }

    const flags = view.getUint16(offset + 8, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const nameStart = offset + 46;
    const nextOffset = nameStart + nameLength + extraLength + commentLength;

    if (
      (flags & 0x0001) !== 0 ||
      uncompressedSize === 0xffffffff ||
      nextOffset > bytes.length
    ) {
      throw new DocumentIngestionError(
        "Encrypted or ZIP64 Office documents are not supported.",
        "ARCHIVE_LIMIT",
      );
    }

    const nameBytes = bytes.slice(nameStart, nameStart + nameLength);
    const name = new TextDecoder(
      (flags & 0x0800) !== 0 ? "utf-8" : "windows-1252",
    ).decode(nameBytes);
    const segments = name.replace(/\\/g, "/").split("/");

    if (
      name.startsWith("/") ||
      segments.some((segment) => segment === "..") ||
      uncompressedSize > MAX_ARCHIVE_ENTRY_BYTES
    ) {
      throw new DocumentIngestionError(
        "The Office document contains an unsafe or oversized archive entry.",
        "ARCHIVE_LIMIT",
      );
    }

    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > MAX_ARCHIVE_UNCOMPRESSED_BYTES) {
      throw new DocumentIngestionError(
        "The expanded Office document exceeds the 50 MB extraction limit.",
        "ARCHIVE_LIMIT",
      );
    }

    entries.push({ name, uncompressedSize });
    offset = nextOffset;
  }

  return entries;
}

function decodeXmlText(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,
    (entity, token: string) => {
      const lower = token.toLowerCase();
      if (lower === "amp") return "&";
      if (lower === "lt") return "<";
      if (lower === "gt") return ">";
      if (lower === "quot") return '"';
      if (lower === "apos") return "'";
      const codePoint = lower.startsWith("#x")
        ? Number.parseInt(lower.slice(2), 16)
        : Number.parseInt(lower.slice(1), 10);
      try {
        return Number.isInteger(codePoint) &&
          codePoint > 0 &&
          codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : "";
      } catch {
        return "";
      }
    },
  );
}

function getXmlAttribute(tag: string, attribute: string): string | undefined {
  const escaped = attribute.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
  const match = tag.match(new RegExp("\\b" + escaped + '="([^"]*)"'));
  return match?.[1];
}

function extractPptxSections(
  archive: Record<string, Uint8Array>,
  entries: ZipEntryInfo[],
): ExtractedSection[] {
  const entryNames = new Set(entries.map((entry) => entry.name));
  if (
    !entryNames.has("[Content_Types].xml") ||
    !entryNames.has("ppt/presentation.xml") ||
    !entryNames.has("ppt/_rels/presentation.xml.rels")
  ) {
    throw new DocumentIngestionError(
      "The PPTX package is missing required PowerPoint parts.",
      "INVALID_FILE",
    );
  }

  const presentationXml = new TextDecoder().decode(
    archive["ppt/presentation.xml"],
  );
  const relationshipsXml = new TextDecoder().decode(
    archive["ppt/_rels/presentation.xml.rels"],
  );
  const relationshipTargets = new Map<string, string>();

  for (const match of relationshipsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = getXmlAttribute(match[0], "Id");
    const target = getXmlAttribute(match[0], "Target");
    if (
      id &&
      target &&
      target.startsWith("slides/") &&
      !target.includes("..")
    ) {
      relationshipTargets.set(id, "ppt/" + target.replace(/^\//, ""));
    }
  }

  const orderedSlidePaths: string[] = [];
  for (const match of presentationXml.matchAll(/<p:sldId\b[^>]*>/g)) {
    const relationshipId = getXmlAttribute(match[0], "r:id");
    const target = relationshipId
      ? relationshipTargets.get(relationshipId)
      : undefined;
    if (target && entryNames.has(target)) orderedSlidePaths.push(target);
  }

  // Fall back to slide-number order for unusual but otherwise valid packages.
  if (orderedSlidePaths.length === 0) {
    orderedSlidePaths.push(
      ...entries
        .map((entry) => entry.name)
        .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
        .sort((left, right) => {
          const leftNumber = Number(left.match(/slide(\d+)\.xml$/)?.[1] ?? 0);
          const rightNumber = Number(right.match(/slide(\d+)\.xml$/)?.[1] ?? 0);
          return leftNumber - rightNumber;
        }),
    );
  }

  if (orderedSlidePaths.length > MAX_PPTX_SLIDES) {
    throw new DocumentIngestionError(
      "Presentations are limited to " + MAX_PPTX_SLIDES + " slides.",
      "PAGE_LIMIT",
    );
  }

  return orderedSlidePaths.map((path, index) => {
    const xml = new TextDecoder().decode(archive[path]);
    const paragraphXml = xml.replace(/<\/a:p>/g, "\n");
    const text = [
      ...paragraphXml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g),
    ]
      .map((match) => decodeXmlText(match[1]))
      .join(" ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    return {
      text,
      slideNumber: index + 1,
      sectionLabel: "Slide " + (index + 1),
    };
  });
}

async function extractPdfSections(
  bytes: Uint8Array,
): Promise<ExtractedSection[]> {
  const loadingTask = getDocument({
    // pdf.js 5 rejects Node Buffers (a Uint8Array subclass) and may detach the
    // array it is given, so hand it a plain copy.
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    isEvalSupported: false,
    stopAtErrors: true,
    disableFontFace: true,
  });

  try {
    const document = await loadingTask.promise;
    if (document.numPages > MAX_PDF_PAGES) {
      throw new DocumentIngestionError(
        "PDFs are limited to " + MAX_PDF_PAGES + " pages.",
        "PAGE_LIMIT",
      );
    }

    const sections: ExtractedSection[] = [];
    let totalCharacters = 0;

    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        const text = content.items
          .map((item) => ("str" in item ? item.str : ""))
          .filter(Boolean)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();

        totalCharacters += text.length;
        if (totalCharacters > MAX_EXTRACTED_CHARACTERS) {
          throw new DocumentIngestionError(
            "The extracted document text exceeds the 3 MB character limit.",
            "EXTRACTED_TEXT_LIMIT",
          );
        }

        sections.push({ text, pageNumber, sectionLabel: "Page " + pageNumber });
      } finally {
        page.cleanup();
      }
    }

    return sections;
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}

export async function extractDocument(
  bytes: Uint8Array,
  format: DocumentFormat,
): Promise<DocumentExtraction> {
  if (bytes.length === 0 || bytes.length > MAX_UPLOAD_BYTES) {
    throw new DocumentIngestionError(
      "The uploaded file is empty or exceeds the 10 MB limit.",
      "INVALID_FILE",
    );
  }

  assertFileSignature(bytes, format);
  let sections: ExtractedSection[];

  if (format === "txt") {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true })
        .decode(bytes)
        .replace(/^\uFEFF/, "");
    } catch {
      throw new DocumentIngestionError(
        "TXT files must use valid UTF-8 encoding.",
        "INVALID_FILE",
      );
    }
    sections = [
      { text: text.replace(/\r\n?/g, "\n"), sectionLabel: "Text document" },
    ];
  } else if (format === "pdf") {
    sections = await extractPdfSections(bytes);
  } else {
    const entries = inspectZipArchive(bytes);
    const archive = unzipSync(bytes);
    if (format === "docx") {
      if (!entries.some((entry) => entry.name === "word/document.xml")) {
        throw new DocumentIngestionError(
          "The DOCX package is missing its main document.",
          "INVALID_FILE",
        );
      }
      const result = await mammoth.extractRawText({
        buffer: Buffer.from(bytes),
      });
      sections = [{ text: result.value, sectionLabel: "Word document" }];
    } else {
      sections = extractPptxSections(archive, entries);
    }
  }

  const extractedCharacters = sections.reduce(
    (sum, section) => sum + section.text.length,
    0,
  );
  if (extractedCharacters > MAX_EXTRACTED_CHARACTERS) {
    throw new DocumentIngestionError(
      "The extracted document text exceeds the 3 MB character limit.",
      "EXTRACTED_TEXT_LIMIT",
    );
  }

  if (!sections.some((section) => section.text.trim().length > 0)) {
    throw new DocumentIngestionError(
      "No selectable text was found. Scanned/image-only PDFs require OCR, which is not enabled yet.",
      "NO_EXTRACTABLE_TEXT",
    );
  }

  return { format, sections, extractedCharacters };
}

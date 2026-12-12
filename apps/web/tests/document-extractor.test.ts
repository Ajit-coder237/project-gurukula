import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  detectDocumentFormat,
  DocumentIngestionError,
  extractDocument,
} from "../lib/ingestion/document-extractor";

function makeZip(files: Record<string, string>) {
  const entries: Record<string, Uint8Array> = {};
  for (const [name, value] of Object.entries(files)) {
    entries[name] = new TextEncoder().encode(value);
  }
  return zipSync(entries);
}

function makeMinimalPdf(text: string) {
  const escapedText = text
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
  const stream = "BT /F1 16 Tf 72 720 Td (" + escapedText + ") Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " +
      Buffer.byteLength(stream, "binary") +
      " >>\nstream\n" +
      stream +
      "\nendstream",
  ];

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, "binary"));
    pdf += index + 1 + " 0 obj\n" + object + "\nendobj\n";
  });

  const xrefOffset = Buffer.byteLength(pdf, "binary");
  pdf += "xref\n0 " + (objects.length + 1) + "\n";
  pdf += "0000000000 65535 f \n";
  for (const offset of offsets.slice(1)) {
    pdf += String(offset).padStart(10, "0") + " 00000 n \n";
  }
  pdf += "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\n";
  pdf += "startxref\n" + xrefOffset + "\n%%EOF";

  return new Uint8Array(Buffer.from(pdf, "binary"));
}

describe("course document extraction", () => {
  it("detects supported formats without trusting the MIME type", () => {
    expect(detectDocumentFormat("Syllabus.PDF")).toBe("pdf");
    expect(detectDocumentFormat("lecture.docx")).toBe("docx");
    expect(detectDocumentFormat("slides.pptx")).toBe("pptx");
    expect(detectDocumentFormat("notes.txt")).toBe("txt");
    expect(() => detectDocumentFormat("archive.zip")).toThrow(
      DocumentIngestionError,
    );
  });

  it("extracts UTF-8 TXT text and normalizes line endings", async () => {
    const result = await extractDocument(
      new TextEncoder().encode("Probability basics\r\nConditional probability"),
      "txt",
    );

    expect(result.sections).toHaveLength(1);
    expect(result.sections[0].text).toBe(
      "Probability basics\nConditional probability",
    );
    expect(result.extractedCharacters).toBeGreaterThan(20);
  });

  it("extracts PDF page text while preserving the page number", async () => {
    const result = await extractDocument(
      makeMinimalPdf("A probability distribution"),
      "pdf",
    );

    expect(result.sections).toHaveLength(1);
    expect(result.sections[0].pageNumber).toBe(1);
    expect(result.sections[0].text).toContain("probability distribution");
  });

  it("extracts a PDF given as a Node Buffer, as storage returns it", async () => {
    const result = await extractDocument(
      Buffer.from(makeMinimalPdf("Sampling distributions")),
      "pdf",
    );

    expect(result.sections[0].text).toContain("Sampling distributions");
  });

  it("reports scanned/image-only PDFs as requiring OCR instead of inventing text", async () => {
    await expect(
      extractDocument(makeMinimalPdf(""), "pdf"),
    ).rejects.toMatchObject({
      code: "NO_EXTRACTABLE_TEXT",
    });
  });

  it("extracts DOCX paragraph text from an in-memory buffer", async () => {
    const docx = makeZip({
      "[Content_Types].xml":
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
      "word/document.xml":
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Regression analysis</w:t></w:r></w:p><w:p><w:r><w:t>Linear models</w:t></w:r></w:p></w:body></w:document>',
    });
    const result = await extractDocument(docx, "docx");

    expect(result.sections).toHaveLength(1);
    expect(result.sections[0].text).toContain("Regression analysis");
    expect(result.sections[0].text).toContain("Linear models");
  });

  it("preserves the presentation order and slide numbers for PPTX files", async () => {
    const pptx = makeZip({
      "[Content_Types].xml":
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
      "ppt/presentation.xml":
        '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId r:id="rId1"/><p:sldId r:id="rId2"/></p:sldIdLst></p:presentation>',
      "ppt/_rels/presentation.xml.rels":
        '<Relationships><Relationship Id="rId1" Target="slides/slide2.xml"/><Relationship Id="rId2" Target="slides/slide1.xml"/></Relationships>',
      "ppt/slides/slide1.xml":
        '<p:sld xmlns:a="a"><a:p><a:r><a:t>Second in deck</a:t></a:r></a:p></p:sld>',
      "ppt/slides/slide2.xml":
        '<p:sld xmlns:a="a"><a:p><a:r><a:t>First in deck</a:t></a:r></a:p></p:sld>',
    });
    const result = await extractDocument(pptx, "pptx");

    expect(result.sections).toHaveLength(2);
    expect(result.sections[0]).toMatchObject({
      text: "First in deck",
      slideNumber: 1,
      sectionLabel: "Slide 1",
    });
    expect(result.sections[1]).toMatchObject({
      text: "Second in deck",
      slideNumber: 2,
      sectionLabel: "Slide 2",
    });
  });

  it("rejects an Office ZIP whose declared expanded size exceeds the safety limit", async () => {
    const docx = makeZip({
      "[Content_Types].xml": "<Types />",
      "word/document.xml": "<document>Text</document>",
    });
    const bytes = new Uint8Array(docx);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let centralDirectoryOffset = -1;

    for (
      let offset = bytes.length - 22;
      offset >= Math.max(0, bytes.length - 65_557);
      offset -= 1
    ) {
      if (view.getUint32(offset, true) === 0x06054b50) {
        centralDirectoryOffset = view.getUint32(offset + 16, true);
        break;
      }
    }

    expect(centralDirectoryOffset).toBeGreaterThanOrEqual(0);
    // A central-directory file header stores the uncompressed size at +24.
    view.setUint32(centralDirectoryOffset + 24, 60 * 1024 * 1024, true);

    await expect(extractDocument(bytes, "docx")).rejects.toMatchObject({
      code: "ARCHIVE_LIMIT",
    });
  });

  it("rejects content whose bytes do not match the claimed document format", async () => {
    await expect(
      extractDocument(new TextEncoder().encode("not a PDF"), "pdf"),
    ).rejects.toMatchObject({ code: "INVALID_FILE" });
  });
});

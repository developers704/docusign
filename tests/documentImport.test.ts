import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  convertUploadToPdf,
  convertUploadsToMergedPdf,
  detectSupportedUpload,
  filesFromFormData,
  mergePdfBuffers,
} from "@/lib/documentImport";

test("detectSupportedUpload accepts common document types", () => {
  assert.equal(detectSupportedUpload("contract.pdf"), ".pdf");
  assert.equal(detectSupportedUpload("notes.docx"), ".docx");
  assert.equal(detectSupportedUpload("policy.txt"), ".txt");
  assert.equal(detectSupportedUpload("scan.png"), ".png");
  assert.equal(detectSupportedUpload("photo.jpg"), ".jpg");
  assert.equal(detectSupportedUpload("photo.jpeg"), ".jpeg");
  assert.equal(detectSupportedUpload("legacy.doc"), null);
});

test("convertUploadToPdf converts plain text to a valid PDF", async () => {
  const result = await convertUploadToPdf({
    bytes: Buffer.from("Hello agreement text for signing."),
    fileName: "agreement.txt",
    mimeType: "text/plain",
    title: "Agreement",
  });

  assert.equal(result.convertedFrom, ".txt");
  assert.ok(result.pdfBytes.length > 100);
  assert.match(result.pdfBytes.toString("utf8", 0, 5), /^%PDF-/);

  const pdf = await PDFDocument.load(result.pdfBytes);
  assert.ok(pdf.getPageCount() >= 1);
});

test("convertUploadToPdf passes through valid PDF bytes", async () => {
  const source = await PDFDocument.create();
  source.addPage([612, 792]);
  const sourceBytes = Buffer.from(await source.save());

  const result = await convertUploadToPdf({
    bytes: sourceBytes,
    fileName: "existing.pdf",
    mimeType: "application/pdf",
    title: "Existing",
  });

  assert.equal(result.convertedFrom, ".pdf");
  assert.equal(result.pdfBytes.length, sourceBytes.length);
});

test("mergePdfBuffers keeps page order across documents", async () => {
  const first = await PDFDocument.create();
  first.addPage([200, 200]);
  const second = await PDFDocument.create();
  second.addPage([200, 200]);
  second.addPage([200, 200]);

  const merged = await mergePdfBuffers([Buffer.from(await first.save()), Buffer.from(await second.save())]);
  const pdf = await PDFDocument.load(merged);
  assert.equal(pdf.getPageCount(), 3);
});

test("convertUploadsToMergedPdf combines selected files in order", async () => {
  const files = [
    new File(["First document text for signing."], "one.txt", { type: "text/plain" }),
    new File(["Second document text for signing."], "two.txt", { type: "text/plain" }),
  ];
  const result = await convertUploadsToMergedPdf(files, "Packet");
  assert.equal(result.originalFileName, "one.txt + two.txt");
  const pdf = await PDFDocument.load(result.bytes);
  assert.ok(pdf.getPageCount() >= 2);
});

test("filesFromFormData prefers pdfFiles and falls back to pdfFile", () => {
  const form = new FormData();
  form.append("pdfFile", new File(["legacy"], "legacy.txt", { type: "text/plain" }));
  assert.equal(filesFromFormData(form)[0]?.name, "legacy.txt");

  form.append("pdfFiles", new File(["a"], "a.txt", { type: "text/plain" }));
  form.append("pdfFiles", new File(["b"], "b.txt", { type: "text/plain" }));
  assert.deepEqual(
    filesFromFormData(form).map((file) => file.name),
    ["a.txt", "b.txt"]
  );
});

test("convertUploadToPdf rejects unsupported extensions", async () => {
  await assert.rejects(
    () =>
      convertUploadToPdf({
        bytes: Buffer.from("data"),
        fileName: "archive.zip",
        title: "Archive",
      }),
    /Unsupported file type/
  );
});

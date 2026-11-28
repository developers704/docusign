import crypto from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  bulkBatchSiblings,
  bulkDisplayTitle,
  canReceiveBulkCorrection,
  soleSigner,
} from "@/lib/bulkBatch";
import type { EnvelopeRecord } from "@/lib/types";

/** Server-only: write PDF bytes for one envelope (new filename each replace so viewers cannot reuse a stale file). */
export async function writeEnvelopeOriginalPdf(
  envelope: EnvelopeRecord,
  pdfBytes: Buffer,
  originalFileName?: string
) {
  const officeId = envelope.officeId;
  const dir = path.join(process.cwd(), "storage", "offices", officeId, "original");
  await mkdir(dir, { recursive: true });
  const sha = crypto.createHash("sha256").update(pdfBytes).digest("hex");
  // Unique path per replace — avoids OneDrive/OS serving a cached previous ${id}.pdf.
  const fileName = `${envelope.id}-${sha.slice(0, 12)}.pdf`;
  const absolute = path.join(dir, fileName);
  await writeFile(absolute, pdfBytes);
  envelope.originalPdfPath = `storage/offices/${officeId}/original/${fileName}`;
  if (originalFileName) envelope.originalFileName = originalFileName;
  envelope.workingPdfPath = null;
  envelope.signedPdfPath = null;
  envelope.signedSha256 = null;
  envelope.certificateId = null;
  envelope.originalSha256 = sha;
  envelope.updatedAt = new Date().toISOString();
}

/**
 * Server-only: copy the shared PDF + metadata onto every other open member of the bulk batch.
 */
export async function syncBulkDraftDocument(input: {
  envelopes: EnvelopeRecord[];
  source: EnvelopeRecord;
  pdfBytes: Buffer;
  originalFileName?: string;
  baseTitle?: string;
  message?: string | null;
  category?: string | null;
  reminderFrequency?: string | null;
}) {
  const { source, pdfBytes } = input;
  if (!source.bulkBatchId) return 0;
  let synced = 0;
  const siblings = bulkBatchSiblings(input.envelopes, source).filter(canReceiveBulkCorrection);
  for (const sibling of siblings) {
    await writeEnvelopeOriginalPdf(sibling, pdfBytes, input.originalFileName);
    if (typeof input.baseTitle === "string" && input.baseTitle.trim()) {
      sibling.bulkBaseTitle = input.baseTitle.trim();
      const person = soleSigner(sibling);
      sibling.title = bulkDisplayTitle(input.baseTitle, person?.name || "");
    }
    if (input.message !== undefined) sibling.message = input.message || "";
    if (input.category !== undefined) sibling.category = input.category;
    if (input.reminderFrequency !== undefined) sibling.reminderFrequency = input.reminderFrequency;
    sibling.templateId = source.templateId;
    sibling.templateVersionId = source.templateVersionId;
    sibling.updatedAt = new Date().toISOString();
    synced += 1;
  }
  return synced;
}

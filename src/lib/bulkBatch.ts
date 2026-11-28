import type { DocumentField, EnvelopeRecord, RecipientRecord } from "@/lib/types";

/** In-flight or finished contracts that can still get an in-place document fix. */
const CORRECTABLE = new Set(["sent", "viewed", "scheduled", "completed"]);
const DONE = new Set(["signed", "completed", "approved", "acknowledged"]);
const AUTO_FILL = new Set(["name", "email", "signer_name", "signer_email", "date", "signature_date", "auto_date"]);

/** Browser + server safe (no node: imports — used by client components). */
function newId() {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  return `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function isSignedRecipientStatus(status: string) {
  return DONE.has(status);
}

/** Sent / viewed / scheduled / completed (not voided). May include already-signed people. */
export function isEnvelopeCorrectable(envelope: EnvelopeRecord) {
  if (["voided", "declined", "expired", "draft"].includes(envelope.status)) return false;
  return CORRECTABLE.has(envelope.status);
}

export function bulkBatchSiblings(envelopes: EnvelopeRecord[], envelope: EnvelopeRecord) {
  if (!envelope.bulkBatchId) return [];
  return envelopes.filter(
    (item) => item.id !== envelope.id && item.bulkBatchId === envelope.bulkBatchId
  );
}

export function soleSigner(envelope: EnvelopeRecord): RecipientRecord | null {
  return (
    envelope.recipients.find(
      (recipient) => !["receives_copy", "view_only"].includes(recipient.recipientType || "signer")
    ) ||
    envelope.recipients[0] ||
    null
  );
}

export function bulkDisplayTitle(baseTitle: string, personName: string) {
  const base = baseTitle.trim() || "Contract";
  const name = personName.trim();
  return name ? `${base} — ${name}` : base;
}

/** Copy field layout onto another draft; remap to that envelope's sole signer. */
export function cloneFieldsForSoleSigner(fields: DocumentField[], soleId: string): DocumentField[] {
  return fields.map((field) => {
    const next: DocumentField = {
      ...field,
      id: newId(),
      recipientId: soleId,
    };
    if (field.tooltip !== "__prefill__" && AUTO_FILL.has(field.type)) {
      delete next.value;
    }
    return next;
  });
}

/** Draft or in-flight / completed envelopes that can still receive a shared document/field fix. */
export function canReceiveBulkCorrection(envelope: EnvelopeRecord) {
  return envelope.status === "draft" || isEnvelopeCorrectable(envelope);
}

/**
 * Recipients who already signed must re-sign after a document correction.
 * Unsigned recipients keep their existing link and get no email.
 * Returns the recipients that need a "please sign again" notice.
 */
export function resetSignedRecipientsForResign(envelope: EnvelopeRecord): RecipientRecord[] {
  const needResign: RecipientRecord[] = [];
  for (const recipient of envelope.recipients) {
    if (["receives_copy", "view_only"].includes(recipient.recipientType || "signer")) continue;
    if (!DONE.has(recipient.status)) continue;
    recipient.status = "sent";
    recipient.signedAt = null;
    recipient.completedAt = null;
    recipient.approvedAt = null;
    recipient.acknowledgedAt = null;
    recipient.declinedAt = null;
    recipient.declineReason = null;
    recipient.viewedAt = null;
    recipient.activatedAt = recipient.activatedAt || new Date().toISOString();
    recipient.sentAt = recipient.sentAt || new Date().toISOString();
    recipient.signatureMethod = null;
    recipient.signerIpAddress = null;
    recipient.signerUserAgent = null;
    recipient.signerTimezone = null;
    needResign.push(recipient);
  }
  if (needResign.length || envelope.status === "completed") {
    envelope.status = "sent";
    envelope.completedAt = null;
    envelope.signedPdfPath = null;
    envelope.workingPdfPath = null;
    envelope.signedSha256 = null;
    envelope.certificateId = null;
    envelope.updatedAt = new Date().toISOString();
  }
  return needResign;
}

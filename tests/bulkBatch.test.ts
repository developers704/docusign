import assert from "node:assert/strict";
import test from "node:test";
import {
  bulkDisplayTitle,
  cloneFieldsForSoleSigner,
  isEnvelopeCorrectable,
  resetSignedRecipientsForResign,
} from "@/lib/bulkBatch";
import type { DocumentField, EnvelopeRecord } from "@/lib/types";

test("bulkDisplayTitle keeps person suffix", () => {
  assert.equal(bulkDisplayTitle("Policy", "Ali"), "Policy — Ali");
  assert.equal(bulkDisplayTitle("Policy", ""), "Policy");
});

test("cloneFieldsForSoleSigner remaps recipient and clears auto values", () => {
  const fields: DocumentField[] = [
    {
      id: "a",
      type: "signature",
      recipientId: "old",
      page: 1,
      x: 10,
      y: 10,
      width: 14,
      height: 3,
      required: true,
      label: "Signature",
      tooltip: "Sign",
    },
    {
      id: "b",
      type: "name",
      recipientId: "old",
      page: 1,
      x: 10,
      y: 20,
      width: 16,
      height: 3,
      required: true,
      label: "Name",
      tooltip: "Name",
      value: "Old Name",
    },
  ];
  const next = cloneFieldsForSoleSigner(fields, "new-signer");
  assert.equal(next.length, 2);
  assert.equal(next[0].recipientId, "new-signer");
  assert.notEqual(next[0].id, "a");
  assert.equal(next[1].recipientId, "new-signer");
  assert.equal(next[1].value, undefined);
});

test("isEnvelopeCorrectable allows sent/completed even if someone signed", () => {
  const base = {
    status: "sent",
    recipients: [{ status: "pending" }],
  } as EnvelopeRecord;
  assert.equal(isEnvelopeCorrectable(base), true);
  assert.equal(
    isEnvelopeCorrectable({
      ...base,
      recipients: [{ status: "signed" } as EnvelopeRecord["recipients"][number]],
    }),
    true
  );
  assert.equal(isEnvelopeCorrectable({ ...base, status: "completed" }), true);
  assert.equal(isEnvelopeCorrectable({ ...base, status: "voided" }), false);
});

test("resetSignedRecipientsForResign only reopens people who already signed", () => {
  const envelope = {
    status: "completed",
    completedAt: "2026-01-01T00:00:00.000Z",
    signedPdfPath: "storage/x.pdf",
    recipients: [
      { id: "a", status: "signed", recipientType: "signer", signedAt: "2026-01-01T00:00:00.000Z" },
      { id: "b", status: "sent", recipientType: "signer", signedAt: null },
    ],
  } as EnvelopeRecord;
  const needResign = resetSignedRecipientsForResign(envelope);
  assert.equal(needResign.length, 1);
  assert.equal(needResign[0].id, "a");
  assert.equal(needResign[0].status, "sent");
  assert.equal(envelope.recipients[1].status, "sent");
  assert.equal(envelope.status, "sent");
  assert.equal(envelope.signedPdfPath, null);
});

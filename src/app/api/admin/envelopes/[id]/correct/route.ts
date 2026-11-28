import { NextResponse } from "next/server";
import { canAccessOffice, canCreateEnvelopes, requireAdminApi } from "@/lib/auth";
import {
  bulkBatchSiblings,
  canReceiveBulkCorrection,
  isEnvelopeCorrectable,
} from "@/lib/bulkBatch";
import { addAuditEvent, readEnvelopes, writeEnvelopes } from "@/lib/store";

/**
 * Open correction UI for an envelope (and its bulk batch).
 * Keeps status + signing tokens so recipients keep the same link and see the
 * corrected PDF without a new email.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireAdminApi();
  if (!session) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!canCreateEnvelopes(session)) {
    return NextResponse.json({ error: "Your role cannot correct envelopes." }, { status: 403 });
  }

  const { id } = await params;
  const envelopes = await readEnvelopes();
  const envelope = envelopes.find((item) => item.id === id);
  if (!envelope || !canAccessOffice(session, envelope.officeId)) {
    return NextResponse.json({ error: "Envelope not found." }, { status: 404 });
  }
  if (!isEnvelopeCorrectable(envelope)) {
    return NextResponse.json(
      { error: "Only sent, in-progress, or completed envelopes can be corrected." },
      { status: 409 }
    );
  }

  // Touch updatedAt so UIs refresh; do not revoke tokens or move to draft.
  envelope.updatedAt = new Date().toISOString();

  let bulkTotal = 0;
  if (envelope.bulkBatchId) {
    bulkTotal =
      1 +
      bulkBatchSiblings(envelopes, envelope).filter(canReceiveBulkCorrection).length;
  }

  await writeEnvelopes(envelopes);
  await addAuditEvent({
    officeId: envelope.officeId,
    envelopeId: envelope.id,
    recipientId: null,
    type: "envelope_created",
    message:
      bulkTotal > 1
        ? `${session.name} opened in-place bulk correction (${bulkTotal} contracts, same signing links)`
        : `${session.name} opened in-place correction (same signing link)`,
    ipAddress: null,
    userAgent: _request.headers.get("user-agent"),
    metadata: { action: "correct_inplace", bulkTotal },
  });

  return NextResponse.json({
    success: true,
    envelopeId: envelope.id,
    inplace: true,
    bulkTotal,
  });
}

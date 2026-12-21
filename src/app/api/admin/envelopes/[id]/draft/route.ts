import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { canAccessOffice, canCreateEnvelopes, requireAdminApi } from "@/lib/auth";
import {
  bulkDisplayTitle,
  canReceiveBulkCorrection,
  isEnvelopeCorrectable,
  soleSigner,
} from "@/lib/bulkBatch";
import { syncBulkDraftDocument, writeEnvelopeOriginalPdf } from "@/lib/bulkBatchIo";
import {
  convertUploadsToMergedPdf,
  detectSupportedUpload,
  filesFromFormData,
  MAX_UPLOAD_FILES,
  MAX_UPLOAD_SIZE,
} from "@/lib/documentImport";
import { createPolicyPdf } from "@/lib/pdf";
import { actionToRecipientType, roleForSigningStep } from "@/lib/recipientFormUtils";
import { resolveTemplatePdfForEnvelope } from "@/lib/services/templatePdfResolve";
import { createTemplateService } from "@/lib/services/templateService";
import { addAuditEvent, getOfficeById, readEnvelopes, writeEnvelopes } from "@/lib/store";
import type { RecipientRecord, RecipientType, WorkflowType } from "@/lib/types";

const templateService = createTemplateService();

type RecipientInput = {
  id: string;
  name: string;
  email: string;
  phone?: string;
  signingStep?: number;
  required?: boolean;
  templateRoleId?: string;
  action?: string;
  recipientType?: RecipientType;
  role?: string;
};

function newDraftRecipient(item: RecipientInput, envelopeId: string, index: number): RecipientRecord {
  const signingStep = Math.max(1, Number(item.signingStep) || index + 1);
  const roleLabel = item.role?.trim() || roleForSigningStep(signingStep);
  return {
    id: item.id || crypto.randomUUID(),
    envelopeId,
    templateRoleId: item.templateRoleId || null,
    name: item.name.trim(),
    email: item.email.trim().toLowerCase(),
    phone: item.phone?.trim() || null,
    recipientType: item.recipientType || actionToRecipientType(item.action),
    order: index + 1,
    signingStep,
    stepGroup: null,
    status: "pending",
    isRequired: item.required !== false,
    activatedAt: null,
    completedAt: null,
    sentAt: null,
    viewedAt: null,
    signedAt: null,
    approvedAt: null,
    acknowledgedAt: null,
    declinedAt: null,
    declineReason: null,
    authenticationMethod: "none",
    tokenHash: "",
    tokenVersion: 0,
    tokenRevokedAt: null,
    tokenExpiresAt: null,
    otpHash: null,
    otpExpiresAt: null,
    otpVerifiedAt: null,
    otpAttemptCount: 0,
    otpLockedUntil: null,
    otpLastSentAt: null,
    reminderCount: 0,
    metadata: { roleLabel },
    signatureMethod: null,
    signerIpAddress: null,
    signerUserAgent: null,
    signerTimezone: null,
  };
}

function applyRecipientPatch(
  envelope: { id: string; recipients: RecipientRecord[] },
  cleaned: RecipientInput[]
) {
  const existingById = new Map(envelope.recipients.map((recipient) => [recipient.id, recipient]));
  envelope.recipients = cleaned.map((item, index) => {
    const existing = existingById.get(item.id);
    if (existing) {
      const signingStep = Math.max(1, Number(item.signingStep) || index + 1);
      const roleLabel = item.role?.trim() || roleForSigningStep(signingStep);
      return {
        ...existing,
        name: item.name.trim(),
        email: item.email.trim().toLowerCase(),
        phone: item.phone?.trim() || null,
        recipientType: item.recipientType || actionToRecipientType(item.action),
        order: index + 1,
        signingStep,
        isRequired: item.required !== false,
        templateRoleId: item.templateRoleId || existing.templateRoleId || null,
        metadata: { ...(existing.metadata || {}), roleLabel },
      };
    }
    return newDraftRecipient(item, envelope.id, index);
  });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireAdminApi();
  if (!session) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!canCreateEnvelopes(session)) {
    return NextResponse.json({ error: "Your role cannot edit envelopes." }, { status: 403 });
  }

  const { id } = await params;
  const envelopes = await readEnvelopes();
  const envelope = envelopes.find((item) => item.id === id);
  if (!envelope || !canAccessOffice(session, envelope.officeId)) {
    return NextResponse.json({ error: "Envelope not found." }, { status: 404 });
  }
  if (envelope.status !== "draft" && !isEnvelopeCorrectable(envelope)) {
    return NextResponse.json(
      { error: "Only draft or in-progress envelopes can be corrected." },
      { status: 409 }
    );
  }

  const contentType = request.headers.get("content-type") || "";
  const isMultipart = contentType.includes("multipart/form-data");

  let title: string | undefined;
  let message: string | undefined;
  let category: string | undefined;
  let reminderFrequency: string | undefined;
  let workflowType: WorkflowType | undefined;
  let recipients: RecipientInput[] | undefined;
  let documentMode: string | undefined;
  let documentText = "";
  let templateId = "";
  let uploadedFiles: File[] = [];

  if (isMultipart) {
    const formData = await request.formData();
    title = String(formData.get("title") || "").trim() || undefined;
    message = String(formData.get("message") || "");
    category = String(formData.get("category") || "");
    reminderFrequency = String(formData.get("reminderFrequency") || "");
    const wf = String(formData.get("workflowType") || "");
    if (wf === "sequential" || wf === "parallel" || wf === "grouped") workflowType = wf;
    const rawRecipients = String(formData.get("recipients") || "");
    if (rawRecipients) {
      try {
        recipients = JSON.parse(rawRecipients) as RecipientInput[];
      } catch {
        return NextResponse.json({ error: "Invalid recipients payload." }, { status: 400 });
      }
    }
    documentMode = String(formData.get("documentMode") || "");
    documentText = String(formData.get("documentText") || "").trim();
    templateId = String(formData.get("templateId") || "").trim();
    uploadedFiles = filesFromFormData(formData);
  } else {
    const body = (await request.json()) as {
      title?: string;
      message?: string;
      category?: string;
      reminderFrequency?: string;
      workflowType?: WorkflowType;
      recipients?: RecipientInput[];
    };
    title = typeof body.title === "string" ? body.title.trim() : undefined;
    message = typeof body.message === "string" ? body.message : undefined;
    category = typeof body.category === "string" ? body.category : undefined;
    reminderFrequency = typeof body.reminderFrequency === "string" ? body.reminderFrequency : undefined;
    workflowType = body.workflowType;
    recipients = body.recipients;
  }

  if (title) {
    if (envelope.bulkBatchId) {
      envelope.bulkBaseTitle = title;
      const person = soleSigner(envelope);
      envelope.title = bulkDisplayTitle(title, person?.name || "");
    } else {
      envelope.title = title.slice(0, 200);
    }
  }
  if (typeof message === "string") {
    envelope.message = message.trim().slice(0, 2000);
  }
  if (typeof category === "string") {
    envelope.category = category.trim().slice(0, 80) || null;
  }
  if (typeof reminderFrequency === "string") {
    envelope.reminderFrequency = reminderFrequency.slice(0, 40) || null;
  }
  if (workflowType === "sequential" || workflowType === "parallel" || workflowType === "grouped") {
    envelope.workflowType = workflowType;
  }

  if (Array.isArray(recipients) && recipients.length) {
    const cleaned = recipients.filter(
      (item) => item && typeof item.id === "string" && item.name?.trim() && item.email?.trim()
    );
    if (!cleaned.length) {
      return NextResponse.json({ error: "Please provide valid recipients." }, { status: 400 });
    }
    applyRecipientPatch(envelope, cleaned);
    if (envelope.bulkBatchId && envelope.bulkBaseTitle) {
      const person = soleSigner(envelope);
      envelope.title = bulkDisplayTitle(envelope.bulkBaseTitle, person?.name || "");
    }
  }

  let documentReplaced = false;
  let bulkDocumentSynced = 0;
  const wantsReplace =
    uploadedFiles.length > 0 ||
    documentMode === "write" ||
    documentMode === "template" ||
    (documentMode === "upload" && uploadedFiles.length > 0);

  if (wantsReplace) {
    const office = await getOfficeById(envelope.officeId);
    if (!office) return NextResponse.json({ error: "Office not found." }, { status: 404 });

    if (uploadedFiles.length > MAX_UPLOAD_FILES) {
      return NextResponse.json({ error: `You can upload up to ${MAX_UPLOAD_FILES} documents at once.` }, { status: 400 });
    }
    for (const file of uploadedFiles) {
      if (file.size > MAX_UPLOAD_SIZE) {
        return NextResponse.json({ error: `"${file.name}" is too large (max 20 MB).` }, { status: 400 });
      }
      if (!detectSupportedUpload(file.name, file.type)) {
        return NextResponse.json({ error: "Unsupported file type." }, { status: 400 });
      }
    }

    const baseTitle = (envelope.bulkBaseTitle || envelope.title || "Contract").trim();
    let pdfBytes: Buffer;
    let originalFileName = envelope.originalFileName || "document.pdf";

    try {
      if (uploadedFiles.length) {
        const converted = await convertUploadsToMergedPdf(uploadedFiles, baseTitle);
        pdfBytes = converted.bytes;
        originalFileName = converted.originalFileName;
      } else if (documentMode === "template" && templateId) {
        const selectedTemplate = await templateService.getById(templateId);
        if (!selectedTemplate) {
          return NextResponse.json({ error: "Template not found." }, { status: 404 });
        }
        const resolved = await resolveTemplatePdfForEnvelope({
          template: selectedTemplate,
          officeName: office.name,
          title: baseTitle,
          recipients: envelope.recipients.map((item) => ({ name: item.name, email: item.email })),
        });
        pdfBytes = Buffer.from(resolved.bytes);
        originalFileName = resolved.originalFileName;
        envelope.templateId = selectedTemplate.id;
        envelope.templateVersionId = selectedTemplate.currentVersionId || null;
      } else if (documentMode === "write") {
        if (documentText.length < 20) {
          return NextResponse.json({ error: "Write at least 20 characters for the document." }, { status: 400 });
        }
        pdfBytes = Buffer.from(
          await createPolicyPdf({
            officeName: office.name,
            title: baseTitle,
            content: documentText,
            recipients: envelope.recipients.map((item) => ({ name: item.name, email: item.email })),
          })
        );
        originalFileName = `${baseTitle.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "policy"}.pdf`;
      } else {
        return NextResponse.json({ error: "No document provided to replace." }, { status: 400 });
      }
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "Could not process document." },
        { status: 400 }
      );
    }

    await writeEnvelopeOriginalPdf(envelope, pdfBytes, originalFileName);
    documentReplaced = true;

    if (envelope.bulkBatchId) {
      bulkDocumentSynced = await syncBulkDraftDocument({
        envelopes,
        source: envelope,
        pdfBytes,
        originalFileName,
        baseTitle: envelope.bulkBaseTitle || baseTitle,
        message: envelope.message,
        category: envelope.category,
        reminderFrequency: envelope.reminderFrequency,
      });
    }
  } else if (envelope.bulkBatchId) {
    // Shared metadata (no PDF change) — still push to open bulk siblings.
    const baseTitle = envelope.bulkBaseTitle || undefined;
    const siblings = envelopes.filter(
      (item) =>
        item.id !== envelope.id &&
        item.bulkBatchId === envelope.bulkBatchId &&
        canReceiveBulkCorrection(item)
    );
    for (const sibling of siblings) {
      if (baseTitle) {
        sibling.bulkBaseTitle = baseTitle;
        const person = soleSigner(sibling);
        sibling.title = bulkDisplayTitle(baseTitle, person?.name || "");
      }
      sibling.message = envelope.message;
      sibling.category = envelope.category;
      sibling.reminderFrequency = envelope.reminderFrequency;
      sibling.updatedAt = new Date().toISOString();
      bulkDocumentSynced += 1;
    }
  }

  envelope.updatedAt = new Date().toISOString();
  await writeEnvelopes(envelopes);
  await addAuditEvent({
    officeId: envelope.officeId,
    envelopeId: envelope.id,
    recipientId: null,
    type: "envelope_created",
    message: documentReplaced
      ? `${session.name} replaced draft document${bulkDocumentSynced ? ` (synced to ${bulkDocumentSynced} bulk drafts)` : ""}`
      : `${session.name} updated draft recipients`,
    ipAddress: null,
    userAgent: request.headers.get("user-agent"),
    metadata: {
      recipients: envelope.recipients.length,
      documentReplaced,
      bulkDocumentSynced,
    },
  });

  return NextResponse.json({
    success: true,
    envelopeId: envelope.id,
    documentReplaced,
    bulkDocumentSynced,
    originalSha256: envelope.originalSha256 || null,
    originalFileName: envelope.originalFileName || null,
  });
}

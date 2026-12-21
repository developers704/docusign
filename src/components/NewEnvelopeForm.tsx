"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { OfficeRecord, TemplateRecord, EnvelopeRecord } from "@/lib/types";
import RecipientList from "@/components/envelope/RecipientList";
import { Icon } from "@/components/Icons";
import DocumentPreviewModal from "@/components/templates/DocumentPreviewModal";
import TemplateDocumentCard from "@/components/templates/TemplateDocumentCard";
import { MAX_UPLOAD_FILES, UPLOAD_ACCEPT, UPLOAD_HELP_TEXT } from "@/lib/documentImport";
import { REMINDER_FREQUENCY_OPTIONS } from "@/lib/categoryConstants";
import CategoryPicker from "@/components/CategoryPicker";
import { invalidatePdfCache } from "@/components/PdfPageCanvas";
import ScheduleDateTimeFields, { useDetectedTimeZone } from "@/components/ScheduleDateTimeFields";
import { toDateTimeLocalValue, wallTimeInZoneToUtcIso } from "@/lib/timezone";
import {
  autoAssignSingleTemplateRoles,
  createRecipient,
  envelopeRecipientsToForm,
  inferWorkflowType,
  normalizeRecipientsForSubmit,
  parseRecipientCsv,
  sendModeUsesSigningOrder,
  validateRecipientForm,
  type AgreementSendMode,
  type RecipientFormInput,
} from "@/lib/recipientFormUtils";

type Section = "documents" | "recipients" | "message";

export default function NewEnvelopeForm({
  templates,
  offices,
  defaultOfficeId,
  allowOfficeSelection,
  initialTemplate,
  initialCategories = [],
  bulkMode = false,
  editEnvelope,
}: {
  templates: TemplateRecord[];
  offices: OfficeRecord[];
  defaultOfficeId: string;
  allowOfficeSelection: boolean;
  initialTemplate?: TemplateRecord;
  initialCategories?: string[];
  /** Bulk send: one independent agreement per recipient (same document). */
  bulkMode?: boolean;
  /** Edit an existing draft (back from prepare). */
  editEnvelope?: EnvelopeRecord;
}) {
  const router = useRouter();
  const editMode = Boolean(editEnvelope);
  const isBulkEdit = Boolean(editEnvelope?.bulkBatchId);
  const fileRef = useRef<HTMLInputElement>(null);
  const replaceFileRef = useRef<HTMLInputElement>(null);
  const [openSection, setOpenSection] = useState<Section>(
    editMode ? "documents" : bulkMode ? "recipients" : "documents"
  );
  const [editFileName, setEditFileName] = useState(editEnvelope?.originalFileName || "document.pdf");
  const [editDocumentSrc, setEditDocumentSrc] = useState(
    editEnvelope
      ? `/api/admin/envelopes/${editEnvelope.id}/document?source=original&v=${encodeURIComponent(editEnvelope.originalSha256 || editEnvelope.updatedAt)}`
      : null
  );
  const [replacingDoc, setReplacingDoc] = useState(false);
  const [uploadMenuOpen, setUploadMenuOpen] = useState(false);
  const [recipients, setRecipients] = useState<RecipientFormInput[]>(() => {
    if (editEnvelope) return envelopeRecipientsToForm(editEnvelope.recipients);
    if (bulkMode) {
      return [createRecipient(0), createRecipient(1)];
    }
    if (initialTemplate?.recipientRoles?.length) {
      return [...initialTemplate.recipientRoles]
        .sort((a, b) => a.signingOrder - b.signingOrder)
        .map((role, index) => ({
          ...createRecipient(index),
          name: role.defaultName || "",
          email: role.defaultEmail || "",
          templateRoleId: role.id,
          role: role.roleName || "Signer",
          recipientType:
            role.roleType === "receives_copy"
              ? "receives_copy"
              : role.roleType === "view_only"
                ? "view_only"
                : role.roleType === "approver"
                  ? "approver"
                  : "signer",
          signingStep: role.signingStep || index + 1,
        }));
    }
    return [createRecipient(0)];
  });
  const [sendMode, setSendMode] = useState<AgreementSendMode>(() => {
    if (editEnvelope?.workflowType === "parallel") return "group";
    if (editEnvelope?.workflowType === "sequential" || editEnvelope?.workflowType === "grouped") {
      return "sequential";
    }
    return bulkMode ? "group" : "sequential";
  });
  const signingOrderEnabled = bulkMode ? false : sendModeUsesSigningOrder(sendMode);
  /** Bulk: how to add recipients — manual cards vs CSV file / paste */
  const [bulkAddMethod, setBulkAddMethod] = useState<"manual" | "csv">("manual");
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const [officeId, setOfficeId] = useState(editEnvelope?.officeId || defaultOfficeId);
  const [documentMode, setDocumentMode] = useState<"write" | "upload" | "template">(() =>
    initialTemplate?.documents?.some((doc) => doc.filePath) ? "template" : "upload"
  );
  const [documentText, setDocumentText] = useState(initialTemplate?.content || "");
  const [uploadedFiles, setUploadedFiles] = useState<File[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [title, setTitle] = useState(
    editEnvelope?.bulkBaseTitle || editEnvelope?.title || initialTemplate?.title || ""
  );
  /** Edit/correct: keep current PDF unless user uploads/writes/picks a template. */
  const [replaceDocument, setReplaceDocument] = useState(false);
  const [envelopeMessage, setEnvelopeMessage] = useState(editEnvelope?.message || initialTemplate?.message || "");
  const [emailSubject, setEmailSubject] = useState(
    editEnvelope
      ? `Complete with Valliani: ${editEnvelope.title}`
      : initialTemplate
        ? `Complete with Valliani: ${initialTemplate.title}`
        : "Complete with Valliani Contracts"
  );
  const [templateId, setTemplateId] = useState(editEnvelope?.templateId || initialTemplate?.id || "");
  const [categories, setCategories] = useState<string[]>(initialCategories);
  const [category, setCategory] = useState(editEnvelope?.category || "");
  const [reminderFrequency, setReminderFrequency] = useState(editEnvelope?.reminderFrequency || "every_day");
  const [deliveryMode, setDeliveryMode] = useState<"later" | "schedule">("later");
  const [timeZone, setTimeZone] = useDetectedTimeZone();
  const [scheduleAt, setScheduleAt] = useState("");
  const [scheduleSeeded, setScheduleSeeded] = useState(false);
  const [templateDocPreview, setTemplateDocPreview] = useState<{ fileName: string; src: string } | null>(null);

  useEffect(() => {
    const stored = sessionStorage.getItem("esign_notice");
    if (!stored) return;
    sessionStorage.removeItem("esign_notice");
    setNotice(stored);
  }, []);

  useEffect(() => {
    if (scheduleSeeded || !timeZone) return;
    setScheduleAt(toDateTimeLocalValue(new Date(Date.now() + 60 * 60 * 1000), timeZone));
    setScheduleSeeded(true);
  }, [scheduleSeeded, timeZone]);

  const visibleTemplates = useMemo(
    () => templates.filter((template) => template.officeId === officeId || template.visibility === "global"),
    [templates, officeId]
  );
  const selectedTemplate = useMemo(
    () => visibleTemplates.find((template) => template.id === templateId),
    [visibleTemplates, templateId]
  );
  const templateRoles = selectedTemplate?.recipientRoles || [];
  const showTemplateRoles = Boolean(selectedTemplate && templateRoles.length > 0);
  const templateDocuments = selectedTemplate?.documents || [];
  const hasTemplateDocuments = templateDocuments.some((doc) => Boolean(doc.filePath));

  useEffect(() => {
    if (!uploadMenuOpen) return;
    function onDocClick(event: MouseEvent) {
      const target = event.target as HTMLElement | null;
      if (!target?.closest?.("[data-upload-menu]")) setUploadMenuOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [uploadMenuOpen]);

  useEffect(() => {
    if (initialCategories.length) return;
    void fetch("/api/categories")
      .then((res) => res.json())
      .then((data: { items?: string[] }) => {
        if (Array.isArray(data.items)) setCategories(data.items);
      })
      .catch(() => undefined);
  }, [initialCategories.length]);

  function applyTemplate(id: string) {
    setTemplateId(id);
    const template = visibleTemplates.find((item) => item.id === id) || templates.find((item) => item.id === id);
    if (!template) {
      setDocumentMode("upload");
      return;
    }
    setTitle(template.title);
    setEnvelopeMessage(template.message);
    setEmailSubject(`Complete with Valliani: ${template.title}`);
    setDocumentText(template.content || "");
    setUploadedFiles([]);
    setDocumentMode(template.documents?.some((doc) => doc.filePath) ? "template" : "write");
    setCategory(template.category || "");
    if (!bulkMode) {
      const roles = [...(template.recipientRoles || [])].sort((a, b) => a.signingOrder - b.signingOrder);
      if (roles.length) {
        setRecipients(
          roles.map((role, index) => ({
            ...createRecipient(index),
            name: role.defaultName || "",
            email: role.defaultEmail || "",
            templateRoleId: role.id,
            role: role.roleName || "Signer",
            recipientType:
              role.roleType === "receives_copy"
                ? "receives_copy"
                : role.roleType === "view_only"
                  ? "view_only"
                  : role.roleType === "approver"
                    ? "approver"
                    : "signer",
            signingStep: role.signingStep || index + 1,
          }))
        );
      } else {
        setRecipients((current) => autoAssignSingleTemplateRoles(template.recipientRoles || [], current));
      }
    }
    setOpenSection("recipients");
  }

  function validateDocumentStep() {
    if (!officeId) return "Select an office workspace.";
    if (!title.trim()) return "Enter a document title.";
    if (editMode && !replaceDocument) return null;
    if (documentMode === "template") {
      if (!templateId || !hasTemplateDocuments) return "Selected template has no uploaded documents.";
      return null;
    }
    if (documentMode === "write" && documentText.trim().length < 20) {
      return "Write at least 20 characters of contract content.";
    }
    if (documentMode === "upload" && uploadedFiles.length === 0) {
      return "Upload a document or choose Write / Use a template.";
    }
    return null;
  }

  async function saveNewCategory(rawName: string) {
    const name = rawName.trim();
    if (!name) return;
    const response = await fetch("/api/categories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const result = (await response.json()) as { items?: string[]; error?: string };
    if (!response.ok) {
      setMessage(result.error || "Could not add category.");
      throw new Error(result.error || "Could not add category.");
    }
    setCategories(result.items || []);
    setCategory(name);
  }

  function addUploadedFiles(fileList: FileList | File[] | null) {
    if (!fileList) return;
    const incoming = Array.from(fileList).filter((file) => file.size > 0);
    if (!incoming.length) return;
    setUploadedFiles((current) => {
      const next = [...current];
      for (const file of incoming) {
        if (next.length >= MAX_UPLOAD_FILES) break;
        const exists = next.some(
          (item) => item.name === file.name && item.size === file.size && item.lastModified === file.lastModified
        );
        if (!exists) next.push(file);
      }
      return next;
    });
    setDocumentMode("upload");
    setReplaceDocument(true);
  }

  function appendPdfFiles(formData: FormData, files: File[]) {
    for (const file of files) formData.append("pdfFiles", file);
    if (files[0]) formData.set("pdfFile", files[0]);
  }

  async function replaceDraftDocument(files: File[]) {
    if (!editEnvelope || !files.length) return;
    setReplacingDoc(true);
    setMessage("");
    try {
      const formData = new FormData();
      appendPdfFiles(formData, files);
      const response = await fetch(`/api/admin/envelopes/${editEnvelope.id}/replace-document`, {
        method: "POST",
        body: formData,
      });
      const result = (await response.json()) as {
        error?: string;
        originalFileName?: string;
        documentSrc?: string;
      };
      if (!response.ok) {
        setMessage(result.error || "Could not replace document.");
        return;
      }
      setEditFileName(result.originalFileName || files.map((file) => file.name).join(" + "));
      const nextSrc =
        result.documentSrc ||
        `/api/admin/envelopes/${editEnvelope.id}/document?source=original&t=${Date.now()}`;
      setEditDocumentSrc(nextSrc);
      invalidatePdfCache(`/api/admin/envelopes/${editEnvelope.id}/document`);
      setReplaceDocument(false);
      setUploadedFiles([]);
      setNotice(
        isBulkEdit
          ? "Document replaced for this bulk send. Signature fields were cleared — place them again on Next."
          : "Document replaced. Signature fields were cleared — place them again on Next."
      );
      setOpenSection("documents");
    } catch {
      setMessage("Connection error while replacing document.");
    } finally {
      setReplacingDoc(false);
      if (replaceFileRef.current) replaceFileRef.current.value = "";
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editMode) {
      const documentError = validateDocumentStep();
      if (documentError) {
        setMessage(documentError);
        setOpenSection("documents");
        return;
      }
    }

    // If paste box still has text (user didn't click "Add"), import it automatically.
    let workingRecipients = recipients;
    const pasteEl =
      typeof document !== "undefined"
        ? (document.getElementById("recipient-csv-paste") as HTMLTextAreaElement | null)
        : null;
    const pasteText = pasteEl?.value?.trim() || "";
    const hasNamedRecipients = workingRecipients.some((r) => r.name.trim() && r.email.trim());
    if (pasteText && (!hasNamedRecipients || bulkAddMethod === "csv" || bulkMode)) {
      const parsed = parseRecipientCsv(pasteText, bulkMode || sendMode === "group" ? "group" : "sequential");
      if (parsed.errors.length) {
        setMessage(parsed.errors[0]);
        setOpenSection("recipients");
        setBulkAddMethod("csv");
        return;
      }
      if (parsed.recipients.length) {
        workingRecipients = parsed.recipients;
        setRecipients(workingRecipients);
      }
    }

    const validationErrors = validateRecipientForm({
      recipients: workingRecipients,
      signingOrderEnabled,
      templateRoles: bulkMode ? [] : templateRoles,
      requireContactDetails: true,
    });
    if (validationErrors.length) {
      setMessage(
        pasteText && !hasNamedRecipients
          ? validationErrors[0]
          : bulkAddMethod === "csv" && !hasNamedRecipients
            ? "Paste name,email lines, then click Add recipients from paste (or Next)."
            : validationErrors[0]
      );
      setOpenSection("recipients");
      return;
    }

    const preparedRecipients = normalizeRecipientsForSubmit(signingOrderEnabled, workingRecipients);
    if (bulkMode && preparedRecipients.length < 2) {
      setMessage("Bulk send needs at least two recipients — each gets their own contract.");
      setOpenSection("recipients");
      return;
    }
    const workflowType = bulkMode ? "parallel" : inferWorkflowType(signingOrderEnabled, preparedRecipients);

    if (editMode && editEnvelope) {
      if (!title.trim()) {
        setMessage("Enter a document title.");
        setOpenSection("documents");
        return;
      }
      if (replaceDocument) {
        const documentError = validateDocumentStep();
        if (documentError) {
          setMessage(documentError);
          setOpenSection("documents");
          return;
        }
      }
      setLoading(true);
      setMessage(
        replaceDocument
          ? isBulkEdit
            ? "Updating document for all bulk contracts..."
            : "Updating document..."
          : "Saving..."
      );
      try {
        const formData = new FormData();
        formData.set("title", title.trim());
        formData.set("message", envelopeMessage.trim() || emailSubject.trim());
        formData.set("category", category);
        formData.set("reminderFrequency", reminderFrequency);
        formData.set("workflowType", workflowType);
        formData.set(
          "recipients",
          JSON.stringify(
            preparedRecipients.map((recipient) => ({
              id: recipient.id,
              name: recipient.name,
              email: recipient.email,
              phone: recipient.phone,
              signingStep: recipient.signingStep,
              required: recipient.required,
              templateRoleId: recipient.templateRoleId,
              action: recipient.action,
              recipientType: recipient.recipientType,
              role: recipient.role,
            }))
          )
        );
        if (replaceDocument) {
          formData.set("documentMode", documentMode);
          formData.set("documentText", documentText);
          if (templateId) formData.set("templateId", templateId);
          if (documentMode === "upload" && uploadedFiles.length) appendPdfFiles(formData, uploadedFiles);
        }
        const response = await fetch(`/api/admin/envelopes/${editEnvelope.id}/draft`, {
          method: "PATCH",
          body: formData,
        });
        const result = (await response.json()) as {
          error?: string;
          envelopeId?: string;
          documentReplaced?: boolean;
          bulkDocumentSynced?: number;
          originalSha256?: string;
        };
        if (!response.ok || !result.envelopeId) {
          setMessage(result.error || "Could not save changes.");
          return;
        }
        if (replaceDocument && !result.documentReplaced) {
          setMessage("Document was not replaced. Upload a file, pick a template, or write content, then try again.");
          setOpenSection("documents");
          return;
        }
        if (result.documentReplaced && result.bulkDocumentSynced) {
          sessionStorage.setItem(
            "esign_notice",
            `Document updated on this contract and ${result.bulkDocumentSynced} other bulk contracts. Confirm the new PDF on Prepare, then apply.`
          );
        } else if (result.documentReplaced) {
          sessionStorage.setItem(
            "esign_notice",
            "Document replaced. Confirm the new PDF on Prepare, place fields if needed, then continue."
          );
        } else if (isBulkEdit && result.bulkDocumentSynced) {
          sessionStorage.setItem(
            "esign_notice",
            `Shared details synced to ${result.bulkDocumentSynced} other bulk contracts. Continue to Prepare.`
          );
        }
        // Drop any cached PDF bytes for this envelope so Prepare cannot show the old file.
        invalidatePdfCache(`/api/admin/envelopes/${result.envelopeId}/document`);
        const bust = encodeURIComponent(result.originalSha256 || String(Date.now()));
        router.push(`/prepare/${result.envelopeId}?v=${bust}`);
        router.refresh();
      } catch {
        setMessage("Connection error. Please try again.");
      } finally {
        setLoading(false);
      }
      return;
    }

    const formData = new FormData();
    formData.set("officeId", officeId);
    formData.set("title", title.trim());
    formData.set("message", envelopeMessage.trim() || emailSubject.trim());
    formData.set("category", category);
    formData.set("reminderFrequency", reminderFrequency);
    formData.set("workflowType", workflowType);
    formData.set("recipients", JSON.stringify(preparedRecipients));
    formData.set("documentMode", documentMode);
    formData.set("documentText", documentText);
    if (bulkMode) formData.set("bulkSend", "1");
    if (templateId) formData.set("templateId", templateId);
    if (documentMode === "upload" && uploadedFiles.length) {
      appendPdfFiles(formData, uploadedFiles);
    }

    setLoading(true);
    setMessage(bulkMode ? "Creating contracts for each recipient..." : "Creating contract...");

    try {
      const response = await fetch("/api/documents", { method: "POST", body: formData });
      const result = (await response.json()) as {
        error?: string;
        envelopeId?: string;
        emailWarning?: string;
        bulk?: boolean;
        bulkCount?: number;
      };
      if (!response.ok || !result.envelopeId) {
        setMessage(result.error || "The contract could not be created.");
        return;
      }
      if (result.emailWarning) sessionStorage.setItem("esign_notice", result.emailWarning);
      if (result.bulk && result.bulkCount) {
        sessionStorage.setItem(
          "esign_notice",
          `Created ${result.bulkCount} contracts from your CSV. Place Signature/Name/Email once — the same layout applies to everyone (each person keeps their own name & email). Then Save or Send.`
        );
      }
      if (deliveryMode === "schedule" && scheduleAt && timeZone) {
        const iso = wallTimeInZoneToUtcIso(scheduleAt, timeZone);
        if (iso && new Date(iso).getTime() > Date.now() + 30_000) {
          sessionStorage.setItem(
            `esign_schedule_${result.envelopeId}`,
            JSON.stringify({ scheduledSendAt: iso, scheduledTimezone: timeZone })
          );
        }
      }
      router.push(`/prepare/${result.envelopeId}`);
      router.refresh();
    } catch {
      setMessage("Connection error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  function SectionHeader({
    id,
    title: sectionTitle,
  }: {
    id: Section;
    title: string;
  }) {
    const open = openSection === id;
    return (
      <button
        type="button"
        onClick={() => setOpenSection(id)}
        className="flex w-full items-center justify-between border-b border-[#e8e8e8] px-1 py-4 text-left"
      >
        <span className="text-[18px] font-semibold text-[#212121]">{sectionTitle}</span>
        <Icon name="chevron" className={`h-4 w-4 text-[#666] transition ${open ? "-rotate-90" : "rotate-90"}`} />
      </button>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-1">
      {allowOfficeSelection && (
        <div className="mb-4 rounded-lg border border-[#e8e8e8] bg-[#fafafa] p-4">
          <label htmlFor="officeId" className="mb-2 block text-sm font-semibold text-[#212121]">
            Office workspace
          </label>
          <select
            id="officeId"
            value={officeId}
            onChange={(event) => {
              setOfficeId(event.target.value);
              setTemplateId("");
            }}
            required
            className="h-10 w-full rounded border border-[#c6c6c6] bg-white px-3 text-sm"
          >
            <option value="">Select an office</option>
            {offices
              .filter((office) => office.isActive)
              .map((office) => (
                <option key={office.id} value={office.id}>
                  {office.name}
                </option>
              ))}
          </select>
        </div>
      )}
      {!allowOfficeSelection && <input type="hidden" name="officeId" value={officeId} />}

      {/* Add / edit documents */}
      <section>
        <SectionHeader id="documents" title={editMode ? "Document & title" : "Add documents"} />
        {openSection === "documents" && (
          <div className="space-y-4 py-4">
            {editMode && isBulkEdit ? (
              <div className="rounded border border-[#d9ccff] bg-[#faf8ff] px-4 py-3 text-[13px] text-[#333]">
                <p className="font-semibold text-[#4c00ff]">Bulk correction</p>
                <p className="mt-1">
                  Replace the document once — it updates <strong>every contract in this bulk send</strong>.
                  Signing links stay the same (no resend). Recipient name/email on this screen only
                  updates this person.
                </p>
              </div>
            ) : editMode && editEnvelope && editEnvelope.status !== "draft" ? (
              <div className="rounded border border-[#d9ccff] bg-[#faf8ff] px-4 py-3 text-[13px] text-[#333]">
                <p className="font-semibold text-[#4c00ff]">In-place correction</p>
                <p className="mt-1">
                  Replace the document if needed, then continue to fields. The signing link stays the same —
                  no new email is sent.
                </p>
              </div>
            ) : null}
            <div>
              <label htmlFor="title" className="mb-1 block text-[13px] text-[#666]">
                Document title <span className="text-red-600">*</span>
              </label>
              <input
                id="title"
                value={title}
                onChange={(event) => {
                  setTitle(event.target.value);
                  if (!emailSubject || emailSubject.startsWith("Complete with")) {
                    setEmailSubject(`Complete with Valliani: ${event.target.value || "Contract"}`);
                  }
                }}
                required
                placeholder="Employee Workplace Policies Acknowledgment Contract"
                className="h-11 w-full rounded-[2px] border border-[#c6c6c6] px-3 text-[15px] outline-none focus:border-[#4c00ff]"
              />
              {editMode && isBulkEdit ? (
                <p className="mt-1 text-[11px] text-[#888]">
                  Base title for the batch (each person still shows as “Title — Name”).
                </p>
              ) : null}
            </div>

            {editMode && editEnvelope && editDocumentSrc ? (
              <div className="space-y-3">
                <p className="text-[13px] text-[#666]">
                  Use the ⋮ menu on the document for Preview or Change file. Title, recipients, and message are editable below.
                </p>
                <div className="flex flex-wrap items-start gap-3">
                  <TemplateDocumentCard
                    fileName={editFileName}
                    previewSrc={editDocumentSrc}
                    onPreview={() =>
                      setTemplateDocPreview({
                        fileName: editFileName,
                        src: editDocumentSrc,
                      })
                    }
                    onChangeFile={() => {
                      if (replacingDoc) return;
                      replaceFileRef.current?.click();
                    }}
                    changeFileLabel={replacingDoc ? "Replacing…" : "Change file"}
                  />
                </div>
                {replacingDoc ? (
                  <p className="text-[12px] font-semibold text-[#4c00ff]">Uploading new document…</p>
                ) : (
                  <p className="text-[11px] text-[#888]">
                    PDF, Word, TXT, PNG, or JPG. Select multiple files to combine them. Changing the file clears old signature fields.
                  </p>
                )}
                <input
                  ref={replaceFileRef}
                  type="file"
                  accept={UPLOAD_ACCEPT}
                  multiple
                  className="hidden"
                  onChange={(event) => {
                    const files = Array.from(event.target.files || []).filter((file) => file.size > 0);
                    if (files.length) void replaceDraftDocument(files);
                  }}
                />
              </div>
            ) : (
              <>
                <div
                  className={`relative flex min-h-[140px] flex-col items-center justify-center rounded-[2px] border px-6 py-8 text-center ${
                    dragOver ? "border-[#4c00ff] bg-[#f0ebff]" : "border-[#d8d8d8] bg-[#f7f7f7]"
                  }`}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(event) => {
                    event.preventDefault();
                    setDragOver(false);
                    addUploadedFiles(event.dataTransfer.files);
                  }}
                >
                  <Icon name="upload" className="h-7 w-7 text-[#4c00ff]" />
                  <div className="mt-3 text-[14px] text-[#333]">
                    Drop your files here or{" "}
                    <span className="relative inline-block align-middle" data-upload-menu>
                      <button
                        type="button"
                        onClick={() => setUploadMenuOpen((value) => !value)}
                        className="inline-flex items-center gap-1 rounded-[2px] bg-[#4c00ff] px-3 py-1.5 text-[13px] font-semibold text-white"
                      >
                        Upload
                        <Icon name="chevron" className="h-3 w-3 rotate-90" />
                      </button>
                      {uploadMenuOpen && (
                        <div className="absolute left-0 top-full z-30 mt-1 w-56 overflow-hidden rounded-[2px] border border-[#d8d8d8] bg-white text-left shadow-lg">
                          <button
                            type="button"
                            className="flex w-full items-center gap-2 px-3 py-2.5 text-[13px] hover:bg-[#f2f2f2]"
                            onClick={() => {
                              setDocumentMode("upload");
                              setUploadMenuOpen(false);
                              fileRef.current?.click();
                            }}
                          >
                            <Icon name="file" className="h-4 w-4 text-[#4c00ff]" /> Browse
                          </button>
                          <button
                            type="button"
                            className="flex w-full items-center gap-2 px-3 py-2.5 text-[13px] hover:bg-[#f2f2f2]"
                            onClick={() => {
                              setDocumentMode("template");
                              setUploadMenuOpen(false);
                            }}
                          >
                            <Icon name="template" className="h-4 w-4 text-[#4c00ff]" /> Use a template
                          </button>
                          <button
                            type="button"
                            className="flex w-full items-center gap-2 border-t border-[#eee] px-3 py-2.5 text-[13px] hover:bg-[#f2f2f2]"
                            onClick={() => {
                              setDocumentMode("write");
                              setUploadMenuOpen(false);
                            }}
                          >
                            <Icon name="agreement" className="h-4 w-4 text-[#4c00ff]" /> Write text
                          </button>
                        </div>
                      )}
                    </span>
                  </div>
                  <input
                    ref={fileRef}
                    type="file"
                    accept={UPLOAD_ACCEPT}
                    multiple
                    className="hidden"
                    onChange={(event) => {
                      addUploadedFiles(event.target.files);
                      event.target.value = "";
                    }}
                  />
                  {uploadedFiles.length > 0 && (
                    <ul className="mt-3 w-full max-w-md space-y-1 text-left">
                      {uploadedFiles.map((file, index) => (
                        <li
                          key={`${file.name}-${file.size}-${file.lastModified}`}
                          className="flex items-center justify-between gap-2 rounded-[2px] border border-[#e4e4e4] bg-white px-3 py-1.5 text-[12px]"
                        >
                          <span className="truncate font-semibold text-emerald-700">
                            {index + 1}. {file.name}
                          </span>
                          <button
                            type="button"
                            className="shrink-0 text-[12px] font-semibold text-[#4c00ff] hover:underline"
                            onClick={() =>
                              setUploadedFiles((current) => current.filter((_, itemIndex) => itemIndex !== index))
                            }
                          >
                            Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {uploadedFiles.length > 0 && uploadedFiles.length < MAX_UPLOAD_FILES ? (
                    <button
                      type="button"
                      className="mt-2 text-[12px] font-semibold text-[#4c00ff] hover:underline"
                      onClick={() => fileRef.current?.click()}
                    >
                      Add more files
                    </button>
                  ) : null}
                  <p className="mt-2 text-[11px] text-[#888]">{UPLOAD_HELP_TEXT}</p>
                </div>

                {documentMode === "template" && (
                  <div className="space-y-2">
                    <label className="block text-[13px] text-[#666]">Template</label>
                    <select
                      value={templateId}
                      onChange={(event) => applyTemplate(event.target.value)}
                      className="h-10 w-full rounded-[2px] border border-[#c6c6c6] px-3 text-sm"
                    >
                      <option value="">Select a template</option>
                      {visibleTemplates.map((template) => (
                        <option key={template.id} value={template.id}>
                          {template.name}
                        </option>
                      ))}
                    </select>
                    {hasTemplateDocuments && selectedTemplate ? (
                      <div className="flex flex-wrap gap-3 pt-2">
                        {templateDocuments
                          .filter((doc) => Boolean(doc.filePath))
                          .map((doc) => {
                            const src = `/api/admin/templates/${selectedTemplate.id}/documents/${doc.id}`;
                            return (
                              <TemplateDocumentCard
                                key={doc.id}
                                fileName={doc.originalFileName}
                                pageCount={doc.pageCount}
                                previewSrc={src}
                                onPreview={() =>
                                  setTemplateDocPreview({
                                    fileName: doc.originalFileName,
                                    src,
                                  })
                                }
                              />
                            );
                          })}
                      </div>
                    ) : null}
                  </div>
                )}

                {documentMode === "write" && (
                  <textarea
                    value={documentText}
                    onChange={(event) => setDocumentText(event.target.value)}
                    rows={10}
                    placeholder="Write your contract content here..."
                    className="w-full rounded-[2px] border border-[#c6c6c6] px-3 py-3 text-sm leading-6"
                  />
                )}
              </>
            )}
          </div>
        )}
      </section>

      {/* Add recipients */}
      <section>
        <SectionHeader id="recipients" title="Add recipients" />
        {openSection === "recipients" && (
          <div className="space-y-4 py-4">
            {bulkMode && (
              <>
                <div className="rounded border border-[#d9ccff] bg-[#faf8ff] px-4 py-3 text-[13px] text-[#333]">
                  Each recipient gets <strong>their own contract</strong> with the same document. Contracts list will
                  show them separately (e.g. &ldquo;{title || "Policy"} — Name&rdquo;), each with its own certificate after
                  signing.
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setBulkAddMethod("manual")}
                    className={`rounded border p-4 text-left ${
                      bulkAddMethod === "manual"
                        ? "border-2 border-[#4c00ff] bg-[#faf8ff]"
                        : "border border-[#d8d8d8] bg-white"
                    }`}
                  >
                    <p className="font-semibold text-[#212121]">Enter manually</p>
                    <p className="mt-1 text-[13px] text-[#666]">Best for shorter lists. Type each name and email.</p>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBulkAddMethod("csv");
                      setOpenSection("recipients");
                    }}
                    className={`rounded border p-4 text-left ${
                      bulkAddMethod === "csv"
                        ? "border-2 border-[#4c00ff] bg-[#faf8ff]"
                        : "border border-[#d8d8d8] bg-white"
                    }`}
                  >
                    <p className="font-semibold text-[#212121]">CSV upload or paste</p>
                    <p className="mt-1 text-[13px] text-[#666]">
                      Same format for both: <code className="rounded bg-white px-1">name,email</code>
                    </p>
                  </button>
                </div>
              </>
            )}
            <RecipientList
              recipients={recipients}
              sendMode={sendMode}
              bulkMode={bulkMode}
              forceCsvOpen={bulkMode && bulkAddMethod === "csv"}
              hideManualCards={bulkMode && bulkAddMethod === "csv"}
              templateRoles={templateRoles}
              showTemplateRoles={showTemplateRoles}
              onRecipientsChange={setRecipients}
              onSendModeChange={setSendMode}
            />
          </div>
        )}
      </section>

      {/* Add message */}
      <section>
        <SectionHeader id="message" title="Add message" />
        {openSection === "message" && (
          <div className="space-y-4 py-4">
            <div>
              <label className="mb-1 block text-[13px] text-[#666]">Email subject</label>
              <input
                value={emailSubject}
                onChange={(event) => setEmailSubject(event.target.value)}
                className="h-11 w-full rounded-[2px] border border-[#c6c6c6] px-3 text-[15px]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[13px] text-[#666]">Email message</label>
              <textarea
                value={envelopeMessage}
                onChange={(event) => setEnvelopeMessage(event.target.value)}
                rows={4}
                placeholder="Please review and sign this contract."
                className="w-full rounded-[2px] border border-[#c6c6c6] px-3 py-3 text-sm"
              />
            </div>
          </div>
        )}
      </section>

      {/* Category + reminders */}
      <div className="grid gap-4 border-t border-[#e8e8e8] pt-5 sm:grid-cols-2">
        <div>
          <label className="mb-1 flex items-center gap-1 text-[13px] font-semibold text-[#212121]">
            Category <Icon name="help" className="h-3.5 w-3.5 text-[#888]" />
          </label>
          <CategoryPicker
            categories={categories}
            value={category}
            onChange={setCategory}
            onAddCategory={saveNewCategory}
            disabled={loading}
          />
        </div>
        <div>
          <label className="mb-1 flex items-center gap-1 text-[13px] font-semibold text-[#212121]">
            Frequency of reminders <Icon name="help" className="h-3.5 w-3.5 text-[#888]" />
          </label>
          <select
            value={reminderFrequency}
            onChange={(event) => setReminderFrequency(event.target.value)}
            className="h-10 w-full rounded-[2px] border border-[#c6c6c6] bg-white px-3 text-sm"
          >
            {REMINDER_FREQUENCY_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="space-y-3 border-t border-[#e8e8e8] pt-5">
        <p className="text-[13px] font-semibold text-[#212121]">Send timing (after you place fields)</p>
        <p className="text-[12px] text-[#666]">
          Choose Schedule now to lock a date & time — after Prepare, one click schedules the signing emails.
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          <label
            className={`flex cursor-pointer items-start gap-2 rounded-[2px] border px-3 py-3 ${
              deliveryMode === "later" ? "border-[#21004c] ring-1 ring-[#21004c]" : "border-[#c6c6c6]"
            }`}
          >
            <input
              type="radio"
              name="delivery-mode"
              checked={deliveryMode === "later"}
              onChange={() => setDeliveryMode("later")}
              className="mt-0.5"
            />
            <span>
              <span className="block text-sm font-semibold">Decide on Prepare</span>
              <span className="block text-xs text-[#666]">Send now or schedule after placing fields</span>
            </span>
          </label>
          <label
            className={`flex cursor-pointer items-start gap-2 rounded-[2px] border px-3 py-3 ${
              deliveryMode === "schedule" ? "border-[#4c00ff] ring-1 ring-[#4c00ff]" : "border-[#c6c6c6]"
            }`}
          >
            <input
              type="radio"
              name="delivery-mode"
              checked={deliveryMode === "schedule"}
              onChange={() => setDeliveryMode("schedule")}
              className="mt-0.5"
            />
            <span>
              <span className="block text-sm font-semibold">Schedule</span>
              <span className="block text-xs text-[#666]">Pick date & time — emails auto-send then</span>
            </span>
          </label>
        </div>
        {deliveryMode === "schedule" ? (
          <ScheduleDateTimeFields
            value={scheduleAt}
            onChange={setScheduleAt}
            timeZone={timeZone}
            onTimeZoneChange={(next) => {
              if (scheduleAt) {
                const previousIso = wallTimeInZoneToUtcIso(scheduleAt, timeZone);
                if (previousIso) setScheduleAt(toDateTimeLocalValue(previousIso, next));
              }
              setTimeZone(next);
            }}
          />
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#e8e8e8] pt-5">
        {editMode && editEnvelope ? (
          <button
            type="button"
            disabled={loading}
            onClick={() => router.push("/agreements?view=draft")}
            className="rounded-[2px] border border-[#c6c6c6] px-5 py-2.5 text-[14px] font-semibold text-[#333]"
          >
            Back
          </button>
        ) : bulkMode ? (
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              if (typeof window !== "undefined" && window.history.length > 1) router.back();
              else router.push("/");
            }}
            className="rounded-[2px] border border-[#c6c6c6] px-5 py-2.5 text-[14px] font-semibold text-[#333]"
          >
            Back
          </button>
        ) : (
          <span />
        )}
        <button
          disabled={loading || !officeId}
          type="submit"
          className="rounded-[2px] bg-[#4c00ff] px-6 py-2.5 text-[14px] font-semibold text-white disabled:opacity-50"
        >
          {loading ? (editMode ? "Saving..." : "Creating...") : "Next"}
        </button>
      </div>

      {notice && (
        <div className="rounded border border-[#d8ccff] bg-[#f7f4ff] p-3 text-sm font-semibold text-[#4c00ff]">
          {notice}
        </div>
      )}

      {message && (
        <div role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-900">
          {message}
        </div>
      )}

      {templateDocPreview ? (
        <DocumentPreviewModal
          fileName={templateDocPreview.fileName}
          src={templateDocPreview.src}
          onClose={() => setTemplateDocPreview(null)}
        />
      ) : null}
    </form>
  );
}

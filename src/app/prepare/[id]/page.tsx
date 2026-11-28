"use client";

import { use, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { EnvelopeRecord } from "@/lib/types";
import PrepareEditor from "@/components/PrepareEditor";
import { invalidatePdfCache } from "@/components/PdfPageCanvas";

export default function PrepareEnvelopePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const searchParams = useSearchParams();
  const cacheBust = searchParams.get("v") || "";
  const [envelope, setEnvelope] = useState<EnvelopeRecord | null>(null);
  const [pageSizes, setPageSizes] = useState<Array<{ width: number; height: number }>>([]);
  const [bulkBatchCount, setBulkBatchCount] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    invalidatePdfCache(`/api/admin/envelopes/${id}/document`);
    (async () => {
      try {
        const response = await fetch(
          `/api/admin/envelopes/${encodeURIComponent(id)}/prepare-bootstrap?t=${encodeURIComponent(cacheBust || String(Date.now()))}`,
          { cache: "no-store" }
        );
        const result = (await response.json()) as {
          error?: string;
          envelope?: EnvelopeRecord;
          pageSizes?: Array<{ width: number; height: number }>;
          bulkBatchCount?: number;
        };
        if (!response.ok || !result.envelope) {
          if (!cancelled) setError(result.error || "Could not load envelope.");
          return;
        }
        if (!cancelled) {
          setEnvelope(result.envelope);
          setPageSizes(result.pageSizes || [{ width: 612, height: 792 }]);
          setBulkBatchCount(Number(result.bulkBatchCount) || 0);
        }
      } catch {
        if (!cancelled) setError("Connection error while loading prepare.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, cacheBust]);

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f7f5f9] p-6 text-sm font-semibold text-red-700">
        {error}
      </div>
    );
  }

  if (!envelope) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f7f5f9] text-sm text-[#6b6578]">
        Loading document prepare…
      </div>
    );
  }

  return (
    <PrepareEditor
      key={`${envelope.id}-${envelope.originalSha256 || cacheBust || envelope.updatedAt}`}
      envelope={envelope}
      pageSizes={pageSizes}
      bulkBatchCount={bulkBatchCount}
    />
  );
}

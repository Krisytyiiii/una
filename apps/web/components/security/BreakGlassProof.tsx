"use client";

import { useState } from "react";
import { ImageIcon, Loader2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import {
  signProofUrls,
  type BreakGlassAttachment,
} from "@/lib/hooks/use-break-glass-attachments";
import { cn } from "@/lib/utils";

/**
 * Proof-of-need images attached to a break-glass event (00091).
 * Metadata is already loaded with the event; signed URLs are only minted when
 * the reviewer opens the strip, so a long access list never fan-outs hundreds
 * of storage calls. Read access is RLS-scoped to the uploader and the head.
 */
export function BreakGlassProof({
  attachments,
  className,
}: {
  attachments: BreakGlassAttachment[];
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  if (!attachments.length) return null;

  const toggle = async () => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    setError(null);
    const missing = attachments.map((a) => a.storage_path).filter((p) => !(p in urls));
    if (!missing.length) return;
    setBusy(true);
    try {
      const signed = await signProofUrls(createClient(), missing);
      setUrls((prev) => ({ ...prev, ...signed }));
    } catch {
      setError("Couldn't load the proof images.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={cn("mt-1.5", className)}>
      <button
        type="button"
        onClick={() => void toggle()}
        aria-expanded={open}
        aria-label={`${open ? "Hide" : "View"} ${attachments.length} proof image${attachments.length === 1 ? "" : "s"}`}
        className="inline-flex h-6 items-center gap-1 rounded-full border border-primary-200 bg-primary-50 px-2.5 text-[11px] font-bold text-primary-700 transition hover:bg-primary-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
      >
        <ImageIcon className="h-3 w-3" aria-hidden />
        Proof · {attachments.length} image{attachments.length === 1 ? "" : "s"}
      </button>

      {open && (
        <div className="mt-2">
          {busy ? (
            <p className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-faint">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
              Loading proof…
            </p>
          ) : error ? (
            <p className="text-[11px] font-medium text-red-600">{error}</p>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {attachments.map((a, i) => {
                const url = urls[a.storage_path];
                return (
                  <li key={a.id}>
                    <a
                      href={url ?? undefined}
                      target="_blank"
                      rel="noreferrer"
                      title="Open full image in a new tab"
                      className="group block overflow-hidden rounded-lg border border-ink/10 bg-cream focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
                    >
                      {url ? (
                        // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL
                        <img
                          src={url}
                          alt={`Emergency access proof ${i + 1}`}
                          className="h-16 w-16 object-cover transition group-hover:opacity-90"
                        />
                      ) : (
                        <span className="flex h-16 w-16 items-center justify-center text-ink-faint">
                          <ImageIcon className="h-4 w-4" aria-hidden />
                        </span>
                      )}
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

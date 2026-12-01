"use client";

import { useQuery } from "@tanstack/react-query";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  BREAK_GLASS_ATTACHMENT_MIME_TYPES,
  MAX_BREAK_GLASS_ATTACHMENTS,
  MAX_BREAK_GLASS_ATTACHMENT_BYTES,
} from "@dorsu/shared-schemas";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { createClient } from "@/lib/supabase/client";

/** 00091 — proof-of-need image attached to one break-glass access event. */
export type BreakGlassAttachment = {
  id: string;
  break_glass_id: string;
  uploader_profile_id: string;
  storage_path: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
};

/** Private bucket — never public; reads go through short-lived signed URLs. */
export const BREAK_GLASS_BUCKET = "break-glass-attachments";
export const MAX_PROOF_IMAGES = MAX_BREAK_GLASS_ATTACHMENTS;
export const MAX_PROOF_BYTES = MAX_BREAK_GLASS_ATTACHMENT_BYTES;

const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
};

/** Client-side gate mirroring the API + bucket caps (JPG/PNG, 5MB each). */
export function proofValidationError(file: File): string | null {
  if (!(BREAK_GLASS_ATTACHMENT_MIME_TYPES as readonly string[]).includes(file.type)) {
    return "Proof images must be JPG or PNG.";
  }
  if (file.size <= 0) return "That image is empty — pick another file.";
  if (file.size > MAX_PROOF_BYTES) return "Each proof image must be under 5MB.";
  return null;
}

export const breakGlassAttachmentsKey = (logId: string) => ["break-glass-attachments", logId] as const;

/** RLS scopes this: uploader of the log or the guidance head only. */
async function fetchBreakGlassAttachments(
  supabase: SupabaseClient,
  logId: string
): Promise<BreakGlassAttachment[]> {
  const { data, error } = await supabase
    .from("break_glass_attachments")
    .select("id, break_glass_id, uploader_profile_id, storage_path, mime_type, size_bytes, created_at")
    .eq("break_glass_id", logId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as BreakGlassAttachment[];
}

export function useBreakGlassAttachments(logId: string | null) {
  return useQuery({
    queryKey: logId ? breakGlassAttachmentsKey(logId) : ["break-glass-attachments", "none"],
    queryFn: () => fetchBreakGlassAttachments(createClient(), logId as string),
    enabled: !!logId,
    staleTime: 30_000,
    retry: 1,
  });
}

/**
 * Upload one proof image to the private bucket, then register it on the access
 * log. Runs as the caller (storage + row RLS apply); the API re-checks
 * ownership, review state, MIME, size, path and the 5-image cap. Removes the
 * orphaned object if the metadata write fails.
 */
export async function uploadBreakGlassAttachment(
  supabase: SupabaseClient,
  logId: string,
  file: File
): Promise<BreakGlassAttachment> {
  const problem = proofValidationError(file);
  if (problem) throw new Error(problem);
  const ext = EXT_BY_MIME[file.type] ?? "jpg";
  const path = `${logId}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from(BREAK_GLASS_BUCKET).upload(path, file, {
    contentType: file.type,
    upsert: false,
  });
  if (error) throw new Error("Proof upload failed — please try again.");

  const res = await fetchWithTimeout("/api/staff/security/attachments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ logId, storagePath: path, mimeType: file.type, sizeBytes: file.size }),
  });
  const body = (await res.json().catch(() => null)) as { attachment?: BreakGlassAttachment; error?: string } | null;
  if (!res.ok || !body?.attachment) {
    await supabase.storage.from(BREAK_GLASS_BUCKET).remove([path]).catch(() => {});
    throw new Error(body?.error ?? "Couldn't attach the proof image.");
  }
  return body.attachment;
}

/** Short-lived (1h) signed URLs for private-bucket previews. */
export async function signProofUrls(
  supabase: SupabaseClient,
  paths: string[]
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    paths.map(async (path) => {
      const { data } = await supabase.storage.from(BREAK_GLASS_BUCKET).createSignedUrl(path, 3600);
      if (data?.signedUrl) out[path] = data.signedUrl;
    })
  );
  return out;
}

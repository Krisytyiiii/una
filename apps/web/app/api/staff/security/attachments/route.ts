import { NextResponse } from "next/server";
import {
  BREAK_GLASS_ATTACHMENT_MIME_TYPES,
  MAX_BREAK_GLASS_ATTACHMENTS,
  breakGlassAttachmentSchema,
} from "@dorsu/shared-schemas";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

/**
 * POST /api/staff/security/attachments — register one proof-of-need image
 * that the uploader already placed in the private `break-glass-attachments`
 * bucket.
 *
 * SECURITY MODEL (00091):
 * - Only the log's own accessor (counselor or head) may add proof.
 * - Only before head review: a reviewed log's proof set is closed, so a
 *   submission can never be altered after oversight begins.
 * - JPG/PNG only, 5MB per file, max 5 per log; the bucket enforces the same
 *   MIME/size caps at the storage layer.
 * - Metadata rows are append-only (RLS + trigger). There is deliberately no
 *   PATCH/DELETE route: proof can never be replaced or removed.
 * - Every registered image gets its own audit_logs row (ids/size/mime only —
 *   never the image bytes or any student detail).
 */
export async function POST(request: Request) {
  const json = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const parsed = breakGlassAttachmentSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input." }, { status: 400 });
  }
  const { logId, storagePath, mimeType, sizeBytes } = parsed.data;

  if (!BREAK_GLASS_ATTACHMENT_MIME_TYPES.includes(mimeType)) {
    return NextResponse.json({ error: "Only JPG and PNG images can be attached." }, { status: 400 });
  }
  // The object must live under this log's folder and not escape it.
  if (!storagePath.startsWith(`${logId}/`) || storagePath.includes("..")) {
    return NextResponse.json({ error: "Invalid attachment path." }, { status: 400 });
  }

  const supabase = await createClient();
  const {
    data: { user: caller },
  } = await supabase.auth.getUser();
  if (!caller) return NextResponse.json({ error: "Sign in required." }, { status: 401 });

  const { data: callerProfile } = await supabase
    .from("profiles")
    .select("role, is_active")
    .eq("id", caller.id)
    .single();
  const profile = callerProfile as { role: string; is_active: boolean | null } | null;
  if (profile?.is_active === false) {
    return NextResponse.json({ error: "Account deactivated." }, { status: 403 });
  }
  if (!profile || !["counselor", "guidance_head"].includes(profile.role)) {
    return NextResponse.json({ error: "Only counselors and the guidance head may attach proof." }, { status: 403 });
  }

  const admin = createAdminClient();
  const { data: logRow } = await admin
    .from("break_glass_logs")
    .select("id, accessor_profile_id, reviewed_at, expires_at")
    .eq("id", logId)
    .maybeSingle();
  const log = logRow as { id: string; accessor_profile_id: string; reviewed_at: string | null; expires_at: string | null } | null;
  if (!log) return NextResponse.json({ error: "Access event not found." }, { status: 404 });
  if (log.accessor_profile_id !== caller.id) {
    return NextResponse.json({ error: "You can only attach proof to your own access event." }, { status: 403 });
  }
  if (log.reviewed_at) {
    return NextResponse.json(
      { error: "This access event is already reviewed — proof can no longer be added." },
      { status: 409 }
    );
  }
  if (log.expires_at && new Date(log.expires_at).getTime() <= Date.now()) {
    return NextResponse.json({ error: "The access window has closed — proof can no longer be added." }, { status: 409 });
  }

  const { count } = await admin
    .from("break_glass_attachments")
    .select("id", { count: "exact", head: true })
    .eq("break_glass_id", logId);
  if ((count ?? 0) >= MAX_BREAK_GLASS_ATTACHMENTS) {
    return NextResponse.json(
      { error: `Up to ${MAX_BREAK_GLASS_ATTACHMENTS} proof images per access event.` },
      { status: 422 }
    );
  }

  // Service-role insert; the API already re-checked ownership, review state,
  // MIME, size, path and count above.
  const { data: attachment, error: insertError } = await admin
    .from("break_glass_attachments")
    .insert({
      break_glass_id: logId,
      uploader_profile_id: caller.id,
      storage_path: storagePath,
      mime_type: mimeType,
      size_bytes: sizeBytes,
    })
    .select("id, break_glass_id, uploader_profile_id, storage_path, mime_type, size_bytes, created_at")
    .single();
  if (insertError || !attachment) {
    return NextResponse.json({ error: "Couldn't save the attachment." }, { status: 500 });
  }

  // Audit the attachment itself. IDs and file facts only — the image is never
  // copied into the ledger.
  await admin.from("audit_logs").insert({
    actor_profile_id: caller.id,
    action: "break_glass.attachment_added",
    entity: "break_glass_logs",
    entity_id: logId,
    metadata: {
      attachment_id: (attachment as { id: string }).id,
      mime_type: mimeType,
      size_bytes: sizeBytes,
    },
  });

  return NextResponse.json({ attachment }, { status: 201 });
}

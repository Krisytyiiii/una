import type { createClient } from "@/lib/supabase/client";

type SupabaseBrowser = ReturnType<typeof createClient>;

/** Minimal row shape: anything the inbox / bell renders as a link. */
export type LinkableNotice = {
  type?: string | null;
  link?: string | null;
  ref_type?: string | null;
  ref_id?: string | null;
  dedupe_key?: string | null;
};

/** Message id encoded in `chat:<id>` / `chat:<id>:thread` / `chat:<id>:dm`. */
function messageIdFromKey(key: string | null | undefined): string | null {
  const match = key ? /^chat:([0-9a-f-]{36})(?::|$)/i.exec(key) : null;
  return match?.[1] ?? null;
}

/** A chat row whose stored link does not name the conversation yet. */
function isBareChat(row: LinkableNotice): boolean {
  if (row.type !== "chat") return false;
  const link = row.link ?? "";
  return !link.includes("?") && (link === "" || link === "/chat" || link === "/notifications");
}

/**
 * Upgrade legacy chat notices to the exact conversation (QA 1.9).
 *
 * Chat rows written before migration 00086 stored a bare `/chat`; the row's
 * `ref_id` is the message id (parsed from its `chat:<id>:thread` / `:dm`
 * dedupe key), so one batched lookup per table recovers the thread or the DM
 * counterpart without a schema backfill. Rows that already carry
 * `?thread=` / `?dm=` are untouched.
 */
export async function resolveNotificationLinks<T extends LinkableNotice>(
  supabase: SupabaseBrowser,
  rows: T[],
  me: string | null
): Promise<T[]> {
  const bare = rows.filter(isBareChat);
  if (!bare.length) return rows;

  const ids = [
    ...new Set(
      bare
        .map((r) => r.ref_id ?? messageIdFromKey(r.dedupe_key))
        .filter((id): id is string => !!id)
    ),
  ];
  if (!ids.length) return rows;

  const [threadRes, dmRes] = await Promise.all([
    supabase.from("chat_messages").select("id, thread_id").in("id", ids),
    supabase
      .from("staff_messages")
      .select("id, sender_profile_id, recipient_profile_id")
      .in("id", ids),
  ]);

  const threadByMessage = new Map(
    ((threadRes.data ?? []) as { id: string; thread_id: string }[]).map((m) => [m.id, m.thread_id])
  );
  const peerByMessage = new Map<string, string>();
  for (const m of (dmRes.data ?? []) as {
    id: string;
    sender_profile_id: string;
    recipient_profile_id: string;
  }[]) {
    const peer = m.sender_profile_id === me ? m.recipient_profile_id : m.sender_profile_id;
    if (peer) peerByMessage.set(m.id, peer);
  }

  return rows.map((row) => {
    if (!isBareChat(row)) return row;
    const messageId = row.ref_id ?? messageIdFromKey(row.dedupe_key);
    if (!messageId) return row;
    const threadId = threadByMessage.get(messageId);
    if (threadId) return { ...row, link: `/chat?thread=${threadId}` };
    const peer = peerByMessage.get(messageId);
    if (peer) return { ...row, link: `/chat?dm=${peer}` };
    return row;
  });
}

import type { ChatRequestSnapshot } from "@dorsu/shared-types";
import type { DbClient } from "../platform";
import { chatRequestIdSchema } from "@dorsu/shared-schemas";

/**
 * "Talk to someone now" queue (00101). All assignment logic lives in Postgres
 * RPCs so multiple clients cannot double-assign; these wrappers are thin.
 *
 * BigInt/time parsing is left to callers — the RPC returns ISO strings.
 */

function asSnapshot(data: unknown): ChatRequestSnapshot | null {
  return (data as ChatRequestSnapshot | null) ?? null;
}

/** Join the queue; resolves to the current request (assigned or waiting). */
export async function requestChat(db: DbClient): Promise<ChatRequestSnapshot | null> {
  const { data, error } = await db.rpc("request_chat");
  if (error) throw error;
  return asSnapshot(data);
}

/** Current active request for the signed-in student, if any. */
export async function currentChatRequest(db: DbClient): Promise<ChatRequestSnapshot | null> {
  const { data, error } = await db.rpc("current_chat_request");
  if (error) throw error;
  return asSnapshot(data);
}

/** Leave the queue (or abandon an assignment). Idempotent. */
export async function cancelChatRequest(
  db: DbClient,
  requestId: string,
): Promise<ChatRequestSnapshot | null> {
  const parsed = chatRequestIdSchema.parse({ requestId });
  const { data, error } = await db.rpc("cancel_chat_request", { p_request_id: parsed.requestId });
  if (error) throw error;
  return asSnapshot(data);
}

/** Refresh a single request (used after a realtime nudge). */
export async function chatRequestStatus(
  db: DbClient,
  requestId: string,
): Promise<ChatRequestSnapshot | null> {
  const parsed = chatRequestIdSchema.parse({ requestId });
  const { data, error } = await db.rpc("chat_request_status", { p_request_id: parsed.requestId });
  if (error) throw error;
  return asSnapshot(data);
}

/**
 * Staff presence heartbeat. Stores `last_seen_at` and lets the DB drain the
 * queue. Best-effort; callers should not await it in a render path.
 */
export async function chatCounselorHeartbeat(db: DbClient): Promise<string | null> {
  const { data, error } = await db.rpc("chat_counselor_heartbeat");
  if (error) throw error;
  return (data as string | null) ?? null;
}

/** Manual "accepting chats" switch (counselors.is_available). */
export async function setCounselorAvailability(
  db: DbClient,
  profileId: string,
  available: boolean,
): Promise<void> {
  const { error } = await db
    .from("counselors")
    .update({ is_available: available })
    .eq("profile_id", profileId);
  if (error) throw error;
}

/** How many concurrent "talk now" chats a counselor will take (1–20). */
export async function setCounselorCapacity(
  db: DbClient,
  profileId: string,
  capacity: number,
): Promise<void> {
  const value = Math.min(20, Math.max(1, Math.trunc(capacity)));
  const { error } = await db
    .from("counselors")
    .update({ chat_capacity: value })
    .eq("profile_id", profileId);
  if (error) throw error;
}

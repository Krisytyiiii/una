import { z } from "zod";

/** Shared chat validation — thread creation + message send. */
export const createThreadSchema = z.object({
  counselorId: z.string().uuid().optional(),
  appointmentId: z.string().uuid().optional(),
});
export type CreateThreadInput = z.infer<typeof createThreadSchema>;

export const sendMessageSchema = z.object({
  threadId: z.string().uuid(),
  body: z.string().trim().min(1, "Message cannot be empty").max(4000),
  /**
   * Idempotency key: client-generated UUID v4 per message (used as the row
   * PK). Reuse across retries of one send; a re-send hits the PK and the
   * service returns the existing row instead of duplicating.
   */
  messageId: z.string().uuid().optional(),
});
export type SendMessageInput = z.infer<typeof sendMessageSchema>;

/** Staff DM — office coordination outside student threads. */
export const staffMessageSchema = z.object({
  recipientProfileId: z.string().uuid("Choose who to message."),
  body: z.string().trim().min(1, "Message cannot be empty").max(2000),
});
export type StaffMessageInput = z.infer<typeof staffMessageSchema>;

/** "Talk to someone now" queue (00101). */
export const chatRequestIdSchema = z.object({
  requestId: z.string().uuid(),
});
export type ChatRequestIdInput = z.infer<typeof chatRequestIdSchema>;

/** Post-chat rating for a closed "talk to someone now" conversation (00105). */
export const chatFeedbackSchema = z.object({
  threadId: z.string().uuid(),
  rating: z.number().int().min(1, "Choose a rating").max(5),
  comment: z.string().trim().max(1000).optional().nullable(),
});
export type ChatFeedbackInput = z.infer<typeof chatFeedbackSchema>;

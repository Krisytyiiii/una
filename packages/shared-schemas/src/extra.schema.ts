import { z } from "zod";

/** Shared post-session feedback validation (students rate completed appointments). */
export const feedbackSchema = z.object({
  appointmentId: z.string().uuid(),
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(2000).optional().nullable(),
});
export type FeedbackInput = z.infer<typeof feedbackSchema>;

/** Shared session-note validation (counselors only). */
const noteSection = z.string().trim().max(4000).optional().nullable();

export const sessionNoteSchema = z.object({
  appointmentId: z.string().uuid(),
  content: z.string().min(10, "Note needs at least 10 characters").max(10000),
  isPrivate: z.boolean().default(true),
  /** 00070: freeform (default) or S.O.A.P. structured note. */
  noteFormat: z.enum(["freeform", "soap"]).default("freeform"),
  subjective: noteSection,
  objective: noteSection,
  assessment: noteSection,
  plan: noteSection,
});
export type SessionNoteInput = z.infer<typeof sessionNoteSchema>;

/** Shared break-glass validation — justification is mandatory, enforced here + service. */
export const breakGlassSchema = z.object({
  studentId: z.string().uuid(),
  justification: z
    .string()
    .trim()
    .min(20, "Justification must be at least 20 characters")
    .max(2000),
});
export type BreakGlassInput = z.infer<typeof breakGlassSchema>;

/**
 * Break-glass proof-of-need attachments (00091). JPG/PNG only, one per row,
 * registered after the file lands in the private `break-glass-attachments`
 * bucket. Immutable once written: no update/delete route or policy exists.
 */
export const BREAK_GLASS_ATTACHMENT_MIME_TYPES = ["image/jpeg", "image/png"] as const;
export const MAX_BREAK_GLASS_ATTACHMENTS = 5;
export const MAX_BREAK_GLASS_ATTACHMENT_BYTES = 5 * 1024 * 1024;

export const breakGlassAttachmentSchema = z.object({
  logId: z.string().uuid(),
  storagePath: z.string().min(1).max(500),
  mimeType: z.enum(BREAK_GLASS_ATTACHMENT_MIME_TYPES),
  sizeBytes: z.number().int().positive().max(MAX_BREAK_GLASS_ATTACHMENT_BYTES),
});
export type BreakGlassAttachmentInput = z.infer<typeof breakGlassAttachmentSchema>;


/** Shared announcement validation (guidance head). */
export const announcementSchema = z.object({
  title: z.string().min(4).max(200),
  body: z.string().min(10).max(10000),
  audience: z
    .array(z.enum(["student", "counselor", "guidance_head", "faculty"]))
    .nullable()
    .optional(),
});
export type AnnouncementInput = z.infer<typeof announcementSchema>;

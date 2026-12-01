import { z } from "zod";

/**
 * Student demographic fields (00079). Registration and the mobile profile
 * editor share these so the same rules apply wherever a student edits them.
 */
export const studentGenderSchema = z.enum(["male", "female", "prefer_not_to_say"], {
  errorMap: () => ({ message: "Choose your gender" }),
});

/** Philippine mobile number: 09XXXXXXXXX or +639XXXXXXXXX. */
export const studentContactSchema = z
  .string()
  .trim()
  .regex(/^(?:\+63|0)9\d{9}$/, "Use a mobile number like 09171234567");

export const studentBirthdateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD for the birthdate")
  // Round-trip through UTC so impossible dates (Feb 30, Apr 31) are rejected
  // instead of silently rolling over into the next month.
  .refine((value) => {
    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    );
  }, "That date doesn't exist — check the month and day")
  // Student records start at the 2000 cohort.
  .refine((value) => Number(value.slice(0, 4)) >= 2000, "Birth year must be 2000 or later")
  .refine(
    (value) => new Date(`${value}T00:00:00Z`).getTime() <= Date.now(),
    "Birthdate can't be in the future",
  );

/** Fields a student may change about themselves after signup. */
export const updateStudentProfileSchema = z.object({
  fullName: z.string().trim().min(2, "Full name is required").max(120),
  contactNo: studentContactSchema,
  gender: studentGenderSchema,
  birthdate: studentBirthdateSchema,
});
export type UpdateStudentProfileInput = z.infer<typeof updateStudentProfileSchema>;

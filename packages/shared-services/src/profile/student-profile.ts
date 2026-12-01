import { updateStudentProfileSchema } from "@dorsu/shared-schemas";
import type { DbClient } from "../platform";

/**
 * Update the personal details a student owns: display name (profiles) plus the
 * demographic fields on their student row. Program/year/college stay read-only
 * — those come from the official DOrSU record.
 *
 * RLS scopes both writes to the caller (`profiles_update_own`,
 * `students_update_own`), so no service-role access is needed or wanted.
 */
export async function updateStudentProfile(
  db: DbClient,
  profileId: string,
  input: {
    fullName: string;
    contactNo: string;
    gender: "male" | "female" | "prefer_not_to_say";
    birthdate: string;
  },
): Promise<void> {
  const parsed = updateStudentProfileSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Please check your details.");
  }
  const { fullName, contactNo, gender, birthdate } = parsed.data;

  const { error: studentError } = await db
    .from("students")
    .update({ contact_no: contactNo, gender, birthdate })
    .eq("profile_id", profileId);
  if (studentError) throw studentError;

  const { error: profileError } = await db
    .from("profiles")
    .update({ full_name: fullName })
    .eq("id", profileId);
  if (profileError) throw profileError;
}

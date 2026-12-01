import { NextResponse } from "next/server";
import { z } from "zod";
import { isStudentOnCounselorCaseload } from "@dorsu/shared-services";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

/**
 * POST /api/staff/security/reveal — resolve a student's real identity under
 * an active break-glass grant. The caller must hold an unexpired grant row
 * for that student (logged with justification); counselors additionally need
 * the grant reviewed by the head first, so no counselor reveal happens
 * without head oversight. The head holds the same grant requirement (but no
 * review gate — they are the reviewer) so every reveal is attributable. Each
 * successful reveal writes its own audit_logs row — grant + views are
 * independently traceable.
 */
const payloadSchema = z.object({
  studentId: z.string().uuid("Unknown student."),
});

export async function POST(request: Request) {
  const json = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const parsed = payloadSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input." }, { status: 400 });
  }

  const supabase = await createClient();
  const {
    data: { user: caller },
  } = await supabase.auth.getUser();
  if (!caller) return NextResponse.json({ error: "Sign in required." }, { status: 401 });

  const { data: callerProfile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", caller.id)
    .single();
  if (!callerProfile || !["counselor", "guidance_head"].includes((callerProfile as { role: string }).role)) {
    return NextResponse.json({ error: "Only counselors and the guidance head may reveal identities." }, { status: 403 });
  }
  const callerRole = (callerProfile as { role: string }).role;

  const admin = createAdminClient();
  const { data: grant } = await admin
    .from("break_glass_logs")
    .select("id, expires_at, reviewed_at")
    .eq("accessor_profile_id", caller.id)
    .eq("student_id", parsed.data.studentId)
    .gt("expires_at", new Date().toISOString())
    .order("accessed_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!grant) {
    return NextResponse.json(
      { error: "No active emergency grant for this student — log emergency access first." },
      { status: 403 }
    );
  }
  // Counselor gate — the head must review the log before a counselor reveal.
  // (Head callers skip this: they are the reviewers.)
  if (callerRole !== "guidance_head" && !(grant as { reviewed_at: string | null }).reviewed_at) {
    return NextResponse.json(
      { error: "Waiting for head review — the guidance head must review this access before the identity can be revealed." },
      { status: 403 }
    );
  }
  // Counselor caseload rule — reveal inherits the Step 1 scope so a grant
  // logged before enforcement (or via another path) cannot leak an
  // off-caseload identity: referred students / assigned appointments only.
  if (callerRole === "counselor") {
    const onCaseload = await isStudentOnCounselorCaseload(admin, {
      counselorProfileId: caller.id,
      studentId: parsed.data.studentId,
    });
    if (!onCaseload) {
      return NextResponse.json(
        { error: "Only students from your assigned appointments and referrals are eligible for emergency access." },
        { status: 403 }
      );
    }
  }

  const { data: student } = await admin
    .from("students")
    .select("id, profile_id, student_no, program, year_level, college, contact_no, anonymous_alias")
    .eq("id", parsed.data.studentId)
    .single();
  if (!student) return NextResponse.json({ error: "Student not found." }, { status: 404 });

  const s = student as {
    profile_id: string;
    student_no: string;
    program: string | null;
    year_level: string | null;
    college: string | null;
    contact_no: string | null;
    anonymous_alias: string | null;
  };
  const { data: profile } = await admin.from("profiles").select("full_name, email").eq("id", s.profile_id).single();
  const p = (profile ?? {}) as { full_name: string | null; email?: string };

  // Stamp the reveal so the counselor's sidebar counter drops to zero
  // immediately instead of lingering for the rest of the 30-minute window
  // (00090). Idempotent: a second reveal keeps the first timestamp.
  await admin
    .from("break_glass_logs")
    .update({ revealed_at: new Date().toISOString() })
    .eq("id", (grant as { id: string }).id)
    .is("revealed_at", null);

  // Retire the alias the accessor just tied to an identity (00095). Routine
  // surfaces (appointments, referrals, chat, reports, notifications) read
  // students.anonymous_alias, so they show a value the accessor has never
  // associated with this person. Best-effort: a failed rotation must never
  // block a crisis reveal.
  const { data: rotatedAlias, error: rotateError } = await admin.rpc(
    "rotate_student_alias",
    { p_student_id: parsed.data.studentId },
  );
  const aliasRetired = !rotateError && typeof rotatedAlias === "string";

  await admin.from("audit_logs").insert({
    actor_profile_id: caller.id,
    action: "break_glass.reveal",
    entity: "students",
    entity_id: parsed.data.studentId,
    metadata: {
      break_glass_id: (grant as { id: string }).id,
      alias_rotated: aliasRetired,
    },
  });

  return NextResponse.json({
    ok: true,
    identity: {
      fullName: p.full_name,
      email: p.email ?? null,
      studentNo: s.student_no,
      program: s.program,
      yearLevel: s.year_level,
      college: s.college,
      contactNo: s.contact_no,
      // The alias is the one that was current at reveal time. When the
      // rotation succeeded it is now retired; the new alias is deliberately
      // never returned, so the accessor cannot attach it to this identity.
      alias: s.anonymous_alias,
      aliasRetired,
    },
    expiresAt: (grant as { expires_at: string }).expires_at,
  });
}

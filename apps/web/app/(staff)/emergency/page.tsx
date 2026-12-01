"use client";

import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertOctagon,
  ArrowRight,
  Clock,
  Eye,
  FileText,
  ImagePlus,
  Loader2,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Timer,
  X,
} from "lucide-react";
import { breakGlassSchema, type BreakGlassInput } from "@dorsu/shared-schemas";
import { createClient } from "@/lib/supabase/client";
import {
  EMERGENCY_BOARD_KEY,
  useEmergencyBoard,
  type EmergencyBoardData,
} from "@/lib/hooks/use-emergency-board";
import { SIDEBAR_COUNTS_KEY } from "@/lib/hooks/use-sidebar-counts";
import {
  clearStoredGrant,
  isUnexpiredGrant,
  loadStoredGrant,
  saveStoredGrant,
  type EmergencyGrant as Grant,
} from "@/lib/hooks/use-emergency-grant";
import { Button, Card, FieldError, Textarea } from "@/components/ui/primitives";
import { Dropdown } from "@/components/shared/dropdown";
import { GrantBanner } from "@/components/emergency/grant-banner";
import { IdentityCard, type EmergencyIdentity as Identity } from "@/components/emergency/identity-card";
import { BreakGlassProof } from "@/components/security/BreakGlassProof";
import {
  breakGlassAttachmentsKey,
  MAX_PROOF_IMAGES,
  proofValidationError,
  uploadBreakGlassAttachment,
  useBreakGlassAttachments,
  type BreakGlassAttachment,
} from "@/lib/hooks/use-break-glass-attachments";
import { notifyStaff } from "@/lib/notify";
import { cn } from "@/lib/utils";

/**
 * Justification starters — they only prefill the field; the counselor still
 * edits the wording so every audit row carries a real, human reason.
 */
const JUSTIFICATION_TEMPLATES = [
  "Student disclosed imminent risk during a session.",
  "Third-party crisis report referencing this student.",
  "Emergency contact from faculty about immediate danger.",
] as const;

const EMPTY_STUDENTS: { id: string; label: string; alias: string }[] = [];
const EMPTY_IDS: string[] = [];
const EMPTY_PROOF: BreakGlassAttachment[] = [];

type ProofDraft = { file: File; url: string };

/**
 * Shared /emergency — break-glass anonymity override for authorized
 * counselors and the head. Logging access opens a 30-minute grant; resolving
 * the real identity requires the grant and audit-logs every view. The head
 * reviews all events under /security.
 */
export default function EmergencyPage() {
  const qc = useQueryClient();
  const { data: board, isLoading, isError } = useEmergencyBoard();
  const role = board?.role ?? null;
  const me = board?.me ?? null;
  const myName = board?.myName ?? "Staff";
  const students = board?.students ?? EMPTY_STUDENTS;
  const headIds = board?.headIds ?? EMPTY_IDS;
  const loading = isLoading && !board;
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  // Restore the last unexpired grant AFTER mount, never during the first render.
  // localStorage only exists in the browser, so reading it in a state
  // initializer made the hydrating client markup differ from the server HTML
  // (React hydration error) whenever a grant was still stored.
  const [studentPick, setStudentPick] = useState("");
  const [grant, setGrant] = useState<Grant | null>(null);
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [busy, setBusy] = useState(false);
  const [proofFiles, setProofFiles] = useState<ProofDraft[]>([]);
  const [uploadingProof, setUploadingProof] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // Collapse the log-access form while a grant is live so the active window
  // (and the reveal) stays the focus; "Log new access" reopens it on demand.
  const [formOpen, setFormOpen] = useState(false);

  const { register, handleSubmit, formState, reset, setValue, watch } = useForm<BreakGlassInput>({
    resolver: zodResolver(breakGlassSchema),
  });
  const justification = watch("justification") ?? "";
  const justificationLen = justification.trim().length;
  // 00091 — proof images already registered on this access event (own uploads
  // or, for the head, any event). RLS scopes the read.
  const { data: grantProof = EMPTY_PROOF } = useBreakGlassAttachments(grant?.logId ?? null);

  const releaseProofDrafts = (drafts: ProofDraft[]) => {
    drafts.forEach((d) => URL.revokeObjectURL(d.url));
  };

  /** Queue local screenshots for the next submission (validated + previewed). */
  const addProofFiles = (files: FileList | null) => {
    if (!files?.length) return;
    const next = [...proofFiles];
    for (const file of Array.from(files)) {
      if (next.length >= MAX_PROOF_IMAGES) {
        toast.error(`Up to ${MAX_PROOF_IMAGES} proof images per access event.`);
        break;
      }
      const problem = proofValidationError(file);
      if (problem) {
        toast.error(problem);
        continue;
      }
      next.push({ file, url: URL.createObjectURL(file) });
    }
    setProofFiles(next);
  };

  const removeProofFile = (index: number) => {
    setProofFiles((prev) => {
      const target = prev[index];
      if (target) URL.revokeObjectURL(target.url);
      return prev.filter((_, i) => i !== index);
    });
  };

  /** Upload + register proof on the live grant (retry path before review). */
  const addProofToGrant = async (files: FileList | null) => {
    if (!grant || !files?.length) return;
    const room = MAX_PROOF_IMAGES - grantProof.length;
    if (room <= 0) return;
    setUploadingProof(true);
    const supabase = createClient();
    let added = 0;
    let failed = 0;
    for (const file of Array.from(files).slice(0, room)) {
      const problem = proofValidationError(file);
      if (problem) {
        toast.error(problem);
        continue;
      }
      try {
        await uploadBreakGlassAttachment(supabase, grant.logId, file);
        added += 1;
      } catch {
        failed += 1;
      }
    }
    if (added) void qc.invalidateQueries({ queryKey: breakGlassAttachmentsKey(grant.logId) });
    if (failed) toast.error(`${failed} proof image${failed === 1 ? "" : "s"} couldn't be attached — try again.`);
    else if (added) toast.success(`${added} proof image${added === 1 ? "" : "s"} attached.`);
    setUploadingProof(false);
  };

  useEffect(() => {
    if (isError) toast.error("Couldn't load emergency access right now.");
  }, [isError]);

  // Bring back the last unexpired grant once we're on the client, so a full
  // refresh keeps the waiting state without breaking hydration.
  useEffect(() => {
    const s = loadStoredGrant();
    if (!s) return;
    setGrant({
      studentId: s.studentId,
      alias: s.alias,
      expiresAt: s.expiresAt,
      logId: s.logId,
      reviewed: s.reviewed,
    });
    setStudentPick((prev) => prev || s.studentId);
  }, []);

  // Reconcile the local grant with the server board. The DB row is the source
  // of truth, but an unexpired local grant (e.g. just logged, waiting for
  // head review) is never wiped by a fetch that returns no grant — otherwise
  // a page refresh would make the waiting state vanish.
  useEffect(() => {
    if (!board) return;
    if (board.grant) {
      const server = board.grant;
      setGrant((prev) => {
        const reviewed =
          server.reviewed || (prev?.logId === server.logId && prev.reviewed);
        const next: Grant = { ...server, reviewed };
        if (
          prev &&
          prev.logId === next.logId &&
          prev.studentId === next.studentId &&
          prev.expiresAt === next.expiresAt &&
          prev.reviewed === next.reviewed &&
          prev.alias === next.alias
        ) {
          return prev;
        }
        return next;
      });
      setStudentPick((prev) => prev || server.studentId);
      saveStoredGrant(
        {
          ...server,
          reviewed:
            server.reviewed ||
            loadStoredGrant()?.reviewed === true,
        },
        board.me ?? null
      );
    } else {
      // Server reports no active grant. Only drop the local one when it is
      // expired (or belongs to another user — checked below); otherwise keep
      // showing the waiting state across refreshes.
      setGrant((prev) => {
        if (!prev) return prev;
        if (!isUnexpiredGrant(prev)) {
          clearStoredGrant();
          return null;
        }
        return prev;
      });
    }
  }, [board]);

  // A stored grant from another account (shared device) must never leak in.
  useEffect(() => {
    if (!me) return;
    const s = loadStoredGrant();
    if (s && s.accessorId && s.accessorId !== me) {
      clearStoredGrant();
      setGrant(null);
      setStudentPick("");
    }
  }, [me]);

  // Keep storage in step with local review/expiry transitions.
  useEffect(() => {
    if (grant && me) saveStoredGrant(grant, me);
  }, [grant, me]);

  // Countdown tick while a grant is live.
  useEffect(() => {
    if (!grant) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [grant]);

  const msLeft = grant ? new Date(grant.expiresAt).getTime() - now : 0;
  useEffect(() => {
    if (grant && msLeft <= 0) {
      setGrant(null);
      setIdentity(null);
      clearStoredGrant();
      toast.error("Emergency grant expired — log access again if still needed.");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msLeft > 0]);

  const logAccess = handleSubmit(async (v) => {
    if (!me) return;
    setBusy(true);
    try {
      // Server-enforced caseload scope: counselors may only log access for
      // referred students / assigned appointments (see log-break-glass route).
      const res = await fetch("/api/staff/security/log-break-glass", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId: v.studentId, justification: v.justification }),
      });
      const json = (await res.json().catch(() => null)) as {
        error?: string;
        log?: { id: string; student_id: string; expires_at: string };
      } | null;
      if (!res.ok) throw new Error(json?.error ?? "Couldn't log that access.");
      const row = json?.log as { id: string; student_id: string; expires_at: string };
      const alias = students.find((s) => s.id === v.studentId)?.alias ?? grant?.alias ?? "Student";
      // A fresh log is unreviewed — counselors wait for head review before reveal.
      // Persist + patch the board cache so a refresh keeps the waiting state.
      const next: Grant = { studentId: row.student_id, alias, expiresAt: row.expires_at, logId: row.id, reviewed: false };
      setGrant(next);
      saveStoredGrant(next, me);
      qc.setQueryData<EmergencyBoardData>([...EMERGENCY_BOARD_KEY], (prev) =>
        prev ? { ...prev, grant: { ...next } } : prev
      );
      setIdentity(null);
      reset();
      setFormOpen(false);
      setStudentPick(v.studentId);

      // 00091 — upload the queued proof images, then register each one. The
      // access is already logged, so a failed image never blocks the crisis
      // flow; the counselor can retry from the active grant until review.
      const drafts = proofFiles;
      const supabase = createClient();
      let attached = 0;
      let failed = 0;
      for (const draft of drafts) {
        try {
          await uploadBreakGlassAttachment(supabase, row.id, draft.file);
          attached += 1;
        } catch {
          failed += 1;
        }
      }
      releaseProofDrafts(drafts);
      setProofFiles([]);
      if (attached) void qc.invalidateQueries({ queryKey: breakGlassAttachmentsKey(row.id) });

      toast.success(
        role === "counselor"
          ? "Emergency access logged — waiting for head review before the identity can be revealed."
          : "Emergency access logged — 30-minute grant open."
      );
      if (failed) {
        toast.error(
          `${failed} proof image${failed === 1 ? "" : "s"} couldn't be attached — add ${failed === 1 ? "it" : "them"} from the active grant.`
        );
      }
      // Fire-and-forget: heads review from /security; the grant itself is
      // already persisted above. Body carries ids only, never identity.
      void notifyStaff(headIds.filter((id) => id !== me), {
        type: "system",
        title: "Emergency access logged",
        body: `${myName} opened a restricted record with justification on file.`,
        link: `/security?event=${row.id}`,
        dedupeKey: `breakglass:${row.id}:logged`,
        tone: "info",
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't log that access.");
    } finally {
      setBusy(false);
    }
  });

  const reveal = async () => {
    if (!grant) return;
    setRevealing(true);
    try {
      const res = await fetch("/api/staff/security/reveal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId: grant.studentId }),
      });
      const json = (await res.json().catch(() => null)) as { error?: string; identity?: Identity } | null;
      if (!res.ok) {
        // Counselor hitting the review gate (e.g. grant reviewed state changed
        // mid-session) — re-check so the UI reflects the current status.
        if (res.status === 403 && role !== "guidance_head") void checkReview();
        throw new Error(json?.error ?? "Couldn't reveal that identity.");
      }
      setIdentity(json?.identity ?? null);
      // Reveal ends the flow, so the sidebar's Emergency badge must drop now
      // rather than waiting for the next realtime tick or the 30-minute
      // expiry (00090).
      void qc.invalidateQueries({ queryKey: [...SIDEBAR_COUNTS_KEY] });
      // The reveal also retires the alias (00095), so the picker/queue must
      // refetch instead of showing a value the accessor just tied to identity.
      void qc.invalidateQueries({ queryKey: [...EMERGENCY_BOARD_KEY] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't reveal that identity.");
    } finally {
      setRevealing(false);
    }
  };

  // Re-read the grant's review flag (counselors can read their own log rows).
  const checkReview = async () => {
    if (!grant || !me) return false;
    setChecking(true);
    try {
      const { data } = await createClient()
        .from("break_glass_logs")
        .select("id, expires_at, reviewed_at")
        .eq("accessor_profile_id", me)
        .eq("student_id", grant.studentId)
        .gt("expires_at", new Date().toISOString())
        .order("accessed_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      const g = data as { id: string; expires_at: string; reviewed_at: string | null } | null;
      if (!g) {
        // No active row server-side (expired/closed) — drop the local copy so
        // the UI never gets stuck in "waiting for review".
        setGrant(null);
        setIdentity(null);
        clearStoredGrant();
        return false;
      }
      if (g.reviewed_at) {
        setGrant((prev) => {
          const next = prev ? { ...prev, logId: g.id, reviewed: true, expiresAt: g.expires_at } : prev;
          if (next) saveStoredGrant(next, me);
          return next;
        });
        qc.setQueryData<EmergencyBoardData>([...EMERGENCY_BOARD_KEY], (prev) =>
          prev?.grant ? { ...prev, grant: { ...prev.grant, logId: g.id, reviewed: true, expiresAt: g.expires_at } } : prev
        );
        toast.success("Head review complete — you may now reveal the identity.");
        // The queue state changed (urgent → ready), so refresh the sidebar
        // counters; the count itself stays until the reveal (00090).
        void qc.invalidateQueries({ queryKey: [...SIDEBAR_COUNTS_KEY] });
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      setChecking(false);
    }
  };

  // Counselors see no Reveal button until the head reviews the log. While the
  // board (and therefore the role) is still loading after a refresh, assume
  // the waiting state so an unreviewed grant never flashes a Reveal button.
  const needsReview = !!grant && !grant.reviewed && !identity && role !== "guidance_head";

  // While waiting, poll so Reveal appears on its own once reviewed.
  useEffect(() => {
    if (!needsReview) return;
    const t = setInterval(() => {
      void checkReview();
    }, 15000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsReview, grant?.studentId]);

  if (!loading && (!role || !["counselor", "guidance_head"].includes(role))) {
    return (
      <div className="mx-auto w-full max-w-2xl space-y-4">
        <h1 className="font-display text-2xl font-bold">Emergency access</h1>
        <Card><p className="text-sm text-ink-muted">Only counselors and the guidance head can open emergency access.</p></Card>
      </div>
    );
  }

  const isHead = role === "guidance_head";
  const formVisible = !grant || formOpen;
  const hideIdentity = () => setIdentity(null);

  return (
    <div className="mx-auto w-full max-w-2xl space-y-4">
      <header>
        <p className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.2em] text-red-700">
          <AlertOctagon className="h-3.5 w-3.5" aria-hidden />
          Crisis protocol
        </p>
        <h1 className="mt-1.5 font-display text-2xl font-bold text-ink">Emergency access</h1>
        <p className="mt-1 max-w-[560px] text-[13px] leading-relaxed text-ink-muted">
          Crisis only. Opens a 30-minute identity reveal for one student. Every log and reveal is
          audited under your name and reviewed by the head.
        </p>
      </header>

      {grant && (
        <GrantBanner grant={grant} msLeft={msLeft}>
          <div className="space-y-3">
            {/* 00091 — attached proof, plus a retry path while the event is
                still unreviewed and inside the grant window. */}
            {(grantProof.length > 0 || (!grant.reviewed && msLeft > 0)) && (
              <div className="rounded-lg border border-ink/10 bg-cream/40 px-3.5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex items-center gap-1.5 text-[12px] font-bold text-ink">
                    <ImagePlus className="h-3.5 w-3.5 text-primary-600" aria-hidden />
                    Proof of need
                    {grantProof.length > 0 && (
                      <span className="rounded-full bg-primary-100 px-1.5 text-[10.5px] font-bold text-primary-700">
                        {grantProof.length}
                      </span>
                    )}
                  </p>
                  {!grant.reviewed && msLeft > 0 && grantProof.length < MAX_PROOF_IMAGES && (
                    <label
                      className={cn(
                        "inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-ink/15 bg-white px-2.5 text-[11.5px] font-bold text-ink-soft transition hover:border-primary-300 hover:text-primary-700 focus-within:ring-2 focus-within:ring-primary-400",
                        uploadingProof && "pointer-events-none opacity-60"
                      )}
                    >
                      {uploadingProof ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                      ) : (
                        <ImagePlus className="h-3 w-3" aria-hidden />
                      )}
                      {uploadingProof ? "Adding…" : "Add proof"}
                      <input
                        type="file"
                        accept="image/jpeg,image/png"
                        multiple
                        disabled={uploadingProof}
                        className="sr-only"
                        onChange={(e) => {
                          void addProofToGrant(e.target.files);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  )}
                </div>
                {grantProof.length > 0 ? (
                  <BreakGlassProof attachments={grantProof} />
                ) : (
                  <p className="mt-1 text-[11.5px] leading-relaxed text-ink-muted">
                    No screenshots attached. Add the faculty message or report that prompted this access.
                  </p>
                )}
              </div>
            )}

            {!identity ? (
              needsReview ? (
                <div className="space-y-3">
                  <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
                    <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden />
                    <div>
                      <p className="text-[13px] font-bold text-amber-900">Waiting for head review</p>
                      <p className="mt-0.5 text-[12.5px] leading-relaxed text-amber-800">
                        Your access is logged and the guidance head has been notified. Reveal unlocks here
                        automatically once they review it — this page re-checks every 15 seconds.
                      </p>
                    </div>
                  </div>
                  <Button size="sm" variant="outline" disabled={checking} onClick={() => void checkReview()} className="gap-2">
                    {checking ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    ) : (
                      <Timer className="h-3.5 w-3.5" aria-hidden />
                    )}
                    {checking ? "Checking…" : "Check review status"}
                  </Button>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3">
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" aria-hidden />
                    <div>
                      <p className="text-[13px] font-bold text-emerald-900">
                        {isHead ? "Grant ready" : "Head review complete"}
                      </p>
                      <p className="mt-0.5 text-[12.5px] leading-relaxed text-emerald-800">
                        Resolving the real identity writes a second audit row tied to you. Only proceed if
                        the crisis requires it.
                      </p>
                    </div>
                  </div>
                  {/* `void` keeps Button's async auto-spinner off — this
                      button renders its own so only one spinner shows. */}
                  <Button size="sm" variant="danger" disabled={revealing} onClick={() => void reveal()} className="gap-2">
                    {revealing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    ) : (
                      <Eye className="h-3.5 w-3.5" aria-hidden />
                    )}
                    {revealing ? "Resolving…" : "Reveal identity"}
                    {!revealing && <ArrowRight className="h-3.5 w-3.5" aria-hidden />}
                  </Button>
                </div>
              )
            ) : (
              <IdentityCard identity={identity} onHide={hideIdentity} />
            )}
          </div>
        </GrantBanner>
      )}

      {formVisible ? (
        <Card id="log-access" className="scroll-mt-24 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-ink">Log emergency access</h2>
            <p className="flex items-center gap-1 text-[11px] font-medium text-ink-faint">
              <Clock className="h-3 w-3" aria-hidden />
              30-minute window
            </p>
          </div>

          {loading ? (
            <div className="animate-pulse space-y-3 pt-3" aria-hidden>
              <div className="h-10 rounded-lg bg-ink/10" />
              <div className="h-20 rounded-lg bg-ink/10" />
            </div>
          ) : (
            <form className="mt-3 space-y-4" onSubmit={logAccess}>
              <div>
                <label className="mb-1 block text-xs font-bold text-ink-muted">Student (shown by alias)</label>
                <Dropdown
                  menuKey="emergency-student"
                  openMenuKey={openMenuKey}
                  onOpenChange={setOpenMenuKey}
                  value={studentPick}
                  onChange={(val) => {
                    setStudentPick(val);
                    setValue("studentId", val, { shouldValidate: true });
                  }}
                  ariaLabel="Student for emergency access"
                  options={students.map((s) => ({ value: s.id, label: s.label }))}
                />
                <FieldError message={formState.errors.studentId?.message} />
                {role === "counselor" && (
                  <p className="mt-1.5 text-[11px] font-medium leading-relaxed text-ink-faint">
                    {students.length
                      ? "Only students from your assigned appointments and referrals appear here."
                      : "No students on your caseload yet — emergency access unlocks once you have an assigned appointment or referral."}
                  </p>
                )}
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="block text-xs font-bold text-ink-muted">Emergency justification (min 20 chars)</label>
                  <span
                    className={cn(
                      "font-mono text-[11px] font-bold tabular-nums",
                      justificationLen >= 20 ? "text-emerald-600" : "text-ink-faint"
                    )}
                  >
                    {justificationLen}/20
                  </span>
                </div>
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {JUSTIFICATION_TEMPLATES.map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setValue("justification", t, { shouldValidate: true, shouldDirty: true })}
                      className="inline-flex items-center gap-1 rounded-full border border-ink/10 bg-cream/60 px-2.5 py-1 text-[11px] font-semibold text-ink-soft transition hover:border-primary-300 hover:text-primary-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
                    >
                      <Sparkles className="h-3 w-3 text-primary-500" aria-hidden />
                      {t}
                    </button>
                  ))}
                </div>
                <Textarea
                  rows={3}
                  placeholder="Why must this student's identity be revealed right now?"
                  {...register("justification")}
                />
                <FieldError message={formState.errors.justification?.message} />
              </div>

              {/* 00091 — proof of need: screenshots that justify the emergency.
                  Collapsed by default so the form stays calm; stored privately,
                  readable only by this counselor and the head. */}
              <details className="rounded-lg border border-ink/10 bg-cream/40 px-3.5 py-2.5">
                <summary className="cursor-pointer text-xs font-bold text-ink-muted">
                  Proof of need{" "}
                  <span className="font-medium text-ink-faint">
                    (optional{proofFiles.length ? ` · ${proofFiles.length}/${MAX_PROOF_IMAGES}` : ""})
                  </span>
                </summary>

                <div className="mt-3">
                  {proofFiles.length > 0 && (
                    <ul className="mb-2 flex flex-wrap gap-2">
                      {proofFiles.map((p, i) => (
                        <li key={p.url} className="relative">
                          {/* eslint-disable-next-line @next/next/no-img-element -- local object URL preview */}
                          <img
                            src={p.url}
                            alt={`Proof preview ${i + 1}`}
                            className="h-16 w-16 rounded-lg border border-ink/10 object-cover"
                          />
                          <button
                            type="button"
                            onClick={() => removeProofFile(i)}
                            aria-label={`Remove proof image ${i + 1}`}
                            className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-ink text-white shadow transition hover:bg-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                          >
                            <X className="h-3 w-3" aria-hidden />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}

                  {proofFiles.length < MAX_PROOF_IMAGES && (
                    <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-dashed border-ink/20 bg-white px-3 text-[12px] font-bold text-ink-soft transition hover:border-primary-300 hover:text-primary-700 focus-within:ring-2 focus-within:ring-primary-400">
                      <ImagePlus className="h-3.5 w-3.5" aria-hidden />
                      Add screenshot
                      <input
                        type="file"
                        accept="image/jpeg,image/png"
                        multiple
                        className="sr-only"
                        onChange={(e) => {
                          addProofFiles(e.target.files);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  )}

                  <p className="mt-1.5 text-[11px] font-medium leading-relaxed text-ink-faint">
                    JPG or PNG, under 5MB each. Stored privately — only you and the guidance head can open
                    them, and they can&apos;t be removed once uploaded.
                  </p>
                </div>
              </details>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ink/5 pt-3">
                <p className="flex items-start gap-1.5 text-[11px] font-medium text-ink-faint">
                  <ScrollText className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                  Logged to the audit trail under your name.
                </p>
                <div className="flex items-center gap-2">
                  {grant && (
                    <Button type="button" size="sm" variant="ghost" onClick={() => setFormOpen(false)}>
                      Cancel
                    </Button>
                  )}
                  <Button disabled={busy} className="gap-2">
                    {busy ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    ) : (
                      <ShieldAlert className="h-4 w-4" aria-hidden />
                    )}
                    {busy ? "Logging…" : "Log emergency access"}
                  </Button>
                </div>
              </div>
            </form>
          )}
        </Card>
      ) : (
        <div className="flex justify-center">
          <Button variant="ghost" size="sm" onClick={() => setFormOpen(true)} className="gap-1.5 text-ink-muted">
            <FileText className="h-3.5 w-3.5" aria-hidden />
            Log access for a different student
          </Button>
        </div>
      )}
    </div>
  );
}

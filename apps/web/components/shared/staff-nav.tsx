"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Bell, ChevronDown, Loader2, Menu, Volume2, VolumeX } from "lucide-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { markAllRead, groupNotifications } from "@dorsu/shared-services";
import { ChekieMark } from "@/components/Logo";
import { createClient } from "@/lib/supabase/client";
import { NOTIFICATIONS_BOARD_KEY, NOTIFICATION_COUNTS_KEY } from "@/lib/hooks/use-notifications-board";
import {
  SIDEBAR_COUNTS_KEY,
  useSidebarCounts,
  type SidebarCounts,
} from "@/lib/hooks/use-sidebar-counts";
import {
  unseenBadgeCount,
  useSeenSectionBadges,
} from "@/lib/hooks/use-seen-section-badges";
import { useRealtime } from "./realtime-provider";
import { useNotificationSound } from "./notification-sound";
import { useRoutePending } from "./route-pending";
import { SignOutButton } from "./sign-out-button";
import { useAvatarUrl } from "@/lib/hooks/use-avatar-url";
import { LINK_ICONS } from "./nav-icons";
import { cn } from "@/lib/utils";
import { TYPE_META } from "@/components/notifications/NotificationRow";

export type StaffNavLink = { href: string; label: string; desc?: string; roles?: string[] };
export type StaffNavGroup = { label: string; inline?: boolean; links: StaffNavLink[] };
export type NavProfile = {
  id: string;
  email: string;
  role: string;
  full_name: string | null;
  avatar_url?: string | null;
} | null;

const ROLE_LABEL: Record<string, string> = {
  guidance_head: "Guidance Head",
  counselor: "Counselor",
  faculty: "Faculty",
  student: "Student",
};

/**
 * The single staff menu — shared by the admin, counselor, and staff shells.
 * Links render in the left sidebar (shadcn blocks style); this top bar stays
 * slim (menu trigger + brand on mobile, notifications bell on the right).
 * Guards still enforce who may open each page.
 *
 * `roles` allowlist (when set) hides the link from other roles. Only use it
 * for links whose page hard-blocks the excluded role — never show a link
 * that just bounces to "/" (e.g. counselor must not see /users, which lives
 * in the head-only (admin) group). Links without `roles` stay visible to all
 * shell roles; their pages handle roles internally.
 */
export const STAFF_NAV_GROUPS: StaffNavGroup[] = [
  {
    label: "Overview",
    links: [
      { href: "/dashboard", label: "Dashboard", desc: "Office overview", roles: ["counselor", "guidance_head", "faculty"] },
      { href: "/reports", label: "Reports", desc: "Session and referral reports", roles: ["counselor", "guidance_head", "faculty"] },
      { href: "/about", label: "About", desc: "How each page works", roles: ["counselor", "guidance_head", "faculty"] },
    ],
  },
  {
    label: "Sessions",
    links: [
      { href: "/sessions", label: "Session calendar", desc: "Month, week, day schedule", roles: ["counselor", "guidance_head"] },
      { href: "/appointments", label: "Appointments", desc: "Upcoming sessions", roles: ["counselor", "guidance_head"] },
      { href: "/availability", label: "Availability", desc: "Counselor open slots", roles: ["counselor", "guidance_head"] },
      { href: "/chat", label: "Chat", desc: "Direct messages", roles: ["counselor", "guidance_head", "faculty"] },
    ],
  },
  {
    label: "People",
    links: [
      { href: "/users", label: "Users", desc: "Manage accounts", roles: ["guidance_head"] },
      { href: "/students", label: "Students", desc: "Student directory", roles: ["counselor", "guidance_head"] },
      { href: "/referrals", label: "Referrals", desc: "Student referrals inbox", roles: ["counselor", "guidance_head"] },
    ],
  },
  {
    label: "Manage",
    links: [
      { href: "/refer-student", label: "Refer a student", desc: "Flag a student for counseling", roles: ["faculty"] },
      { href: "/emergency", label: "Emergency access", desc: "Reveal identity in a crisis", roles: ["counselor", "guidance_head"] },
      { href: "/users/new", label: "Add staff", desc: "Create counselor or faculty accounts", roles: ["guidance_head"] },
      { href: "/announcements", label: "Announcements", desc: "News and updates", roles: ["counselor", "guidance_head", "faculty"] },
      { href: "/feedback", label: "Feedback", desc: "Student feedback", roles: ["counselor", "guidance_head"] },
      { href: "/security", label: "Security", desc: "Access and safety logs", roles: ["guidance_head"] },
      { href: "/security/audit", label: "Audit trail", desc: "Full system activity log", roles: ["guidance_head"] },
      { href: "/backups", label: "Backups", desc: "Data backup and recovery", roles: ["guidance_head"] },
      { href: "/settings", label: "Settings", desc: "Profile and preferences", roles: ["counselor", "guidance_head", "faculty", "admin"] },
    ],
  },
];

/**
 * Role filter shared by the sidebar — links with a `roles` allowlist are
 * hidden from other roles so nobody is shown a page their guard would
 * bounce. Empty groups drop out. De-dupes repeated hrefs (first wins) so a
 * link never appears twice in the sidebar.
 */
export function filterNavGroups(groups: StaffNavGroup[], role?: string | null): StaffNavGroup[] {
  const seen = new Set<string>();
  return groups
    .map((g) => ({
      ...g,
      links: g.links.filter((l) => {
        if (l.roles && (role == null || !l.roles.includes(role))) return false;
        if (seen.has(l.href)) return false;
        seen.add(l.href);
        return true;
      }),
    }))
    .filter((g) => g.links.length > 0);
}

/**
 * Per-link unread counts from the shared realtime provider — one channel per
 * session, no per-component subscription, no resubscribe on navigation.
 * (Every transaction fan-out already carries a link: /appointments,
 * /referrals, /chat, /announcements, /security, /feedback.)
 */
export function useNavCounts() {
  return useRealtime().linkCounts;
}

/** Spoken label for the count so it names the queue, not just "3 new". */
export const BADGE_LABEL: Record<string, string> = {
  "/appointments": "appointment request",
  "/sessions": "upcoming session",
  "/referrals": "referral to triage",
  "/chat": "unread conversation",
  "/announcements": "unread announcement",
  "/feedback": "new feedback",
  "/security": "security update",
  "/emergency": "active emergency access",
};

/**
 * Prefer the derived (source-of-truth) counters. While the RPC is still
 * loading/failed, fall back to the notification feed so no badge flickers.
 * Shared by the sidebar and the header profile menu so both agree on where a
 * queue stands.
 */
export function pickCount(
  href: string,
  derived: SidebarCounts | undefined,
  feed: Map<string, number>
): number {
  if (derived) {
    switch (href) {
      case "/appointments":
        return derived.appointment_requests;
      case "/sessions":
        return derived.sessions_upcoming;
      case "/referrals":
        return derived.referrals_to_triage;
      case "/chat":
        return derived.chat_unread;
      case "/announcements":
        return derived.announcements_unread;
      case "/feedback":
        return derived.feedback_unread;
      case "/security":
        // An unreviewed emergency must be visible even before its
        // notification row exists.
        return Math.max(derived.security_unread, derived.emergency_unresolved);
      case "/emergency":
        // Counselor: a live break-glass grant of their own — reviewed or
        // still waiting on the head (00089). Heads keep using /security.
        return derived.emergency_active;
      default:
        return 0;
    }
  }
  return feed.get(href) ?? 0;
}

/** Urgent queues get a deeper red so they still stand out. */
export function isUrgentCount(href: string, derived: SidebarCounts | undefined): boolean {
  if (!derived) return false;
  switch (href) {
    case "/referrals":
      return derived.referrals_escalated > 0;
    case "/security":
      return derived.emergency_unresolved > 0;
    case "/emergency":
      // Reveal stays locked until the head reviews the log.
      return derived.emergency_awaiting_review > 0;
    default:
      return false;
  }
}

/**
 * Slim top bar for the staff shells — navigation links live in the left
 * sidebar, never here. Mobile shows the drawer trigger + brand; the right
 * side carries the notifications bell and the profile menu (user info +
 * logout in a dropdown).
 */
export function StaffNav({ title, profile, onMenuClick }: { title: string; profile?: NavProfile; onMenuClick?: () => void }) {
  return (
    <header data-shell-chrome className="sticky top-0 z-30 border-b border-ink/10 bg-white/90 text-ink backdrop-blur">
      <div className="flex h-14 w-full items-center gap-2 px-4">
        {onMenuClick && (
          <button
            type="button"
            onClick={onMenuClick}
            aria-label="Open navigation menu"
            className="flex h-10 w-10 items-center justify-center rounded-full text-ink-muted transition hover:bg-ink/[0.05] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 md:hidden"
          >
            <Menu className="h-5 w-5" aria-hidden />
          </button>
        )}
        {/* Mobile brand — desktop brand lives at the top of the sidebar. */}
        <Link href="/" className="flex min-w-0 items-center gap-2 md:hidden" aria-label="Chekie — back to home">
          <ChekieMark size={32} label="Chekie panda mascot" />
          <span className="leading-tight">
            <span className="block font-display text-[15px] font-semibold text-ink">Chekie</span>
            <span className="block text-[10px] font-bold uppercase tracking-[0.14em] text-ink-faint">
              {title}
            </span>
          </span>
        </Link>

        {/* Notifications bell + profile menu — right side */}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <NotifBell />
          <ProfileMenu profile={profile ?? null} />
        </div>
      </div>
    </header>
  );
}

/**
 * Profile menu — avatar button in the navbar that drops down the signed-in
 * user's info (name, email, role) plus the logout button.
 */
function ProfileMenu({ profile }: { profile: NavProfile }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  const { startNavigation } = useRoutePending();
  const { data: avatar = null } = useAvatarUrl(profile?.avatar_url);
  // Same per-queue counters as the sidebar, so the Manage rail reflects
  // unread work even though it lives in this header menu (00063/00081).
  const counts = useNavCounts();
  const { data: derivedCounts } = useSidebarCounts();
  // The Guidance Head's and counselor's "Manage" rail group lives here, under
  // their name, instead of the sidebar.
  const manage =
    profile?.role === "guidance_head" || profile?.role === "counselor"
      ? filterNavGroups(STAFF_NAV_GROUPS, profile.role).find(
          (g) => g.label === "Manage"
        )
      : undefined;

  // Same "already seen" baseline as the rail so a Manage page opened from this
  // menu also drops its dot until new work arrives.
  const { seen, markSeen } = useSeenSectionBadges(profile?.id ?? null);
  const manageLinks = manage?.links;
  const rawCounts = useMemo(() => {
    const next = new Map<string, number>();
    for (const link of manageLinks ?? []) {
      next.set(link.href, pickCount(link.href, derivedCounts, counts));
    }
    return next;
  }, [manageLinks, derivedCounts, counts]);
  const activeHref = useMemo(() => {
    const hrefs = (manageLinks ?? []).map((l) => l.href);
    if (hrefs.includes(pathname)) return pathname;
    return (
      hrefs
        .filter((href) => pathname.startsWith(`${href}/`))
        .sort((a, b) => b.length - a.length)[0] ?? ""
    );
  }, [pathname, manageLinks]);
  useEffect(() => {
    if (!derivedCounts) return;
    for (const [href, raw] of rawCounts) {
      const acknowledged = seen[href] ?? 0;
      if (href === activeHref || raw < acknowledged) {
        markSeen(href, raw);
      }
    }
  }, [activeHref, rawCounts, seen, derivedCounts, markSeen]);

  // Close the menu on navigation so it never lingers over the next page.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  // Click-outside + Escape to dismiss.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open ]);

  const initial = (profile?.full_name ?? profile?.email ?? "?").trim().charAt(0).toUpperCase();

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={open ? "Close account menu" : "Open account menu"}
        className="flex h-10 items-center gap-0.5 rounded-full py-1 pl-1 pr-1.5 transition hover:bg-ink/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
      >
        <span
          aria-hidden
          className="flex h-8 w-8 items-center justify-center overflow-hidden rounded-full bg-primary-600 font-display text-sm font-bold text-white"
        >
          {avatar ? (
            // eslint-disable-next-line @next/next/no-img-element -- signed, expiring URL
            <img src={avatar} alt="" className="h-full w-full object-cover" />
          ) : (
            initial
          )}
        </span>
        <ChevronDown aria-hidden className={cn("h-4 w-4 text-ink-faint transition-transform duration-200", open && "rotate-180")} />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Account"
          data-shell-popover
          className="absolute right-0 top-full z-50 mt-2 w-64 rounded-2xl border border-ink/10 bg-white text-ink shadow-[0_28px_70px_-20px_rgba(15,23,42,0.32)]"
        >
          <div className="flex items-center gap-3 px-4 py-3">
            <span
              aria-hidden
              className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary-600 font-display text-base font-bold text-white"
            >
              {avatar ? (
                // eslint-disable-next-line @next/next/no-img-element -- signed, expiring URL
                <img src={avatar} alt="" className="h-full w-full object-cover" />
              ) : (
                initial
              )}
            </span>
            <div className="min-w-0 flex-1 leading-tight">
              <p className="truncate text-[13px] font-bold text-ink">
                {profile?.full_name ?? "Staff member"}
              </p>
              <p className="truncate text-[11px] font-medium text-ink-muted">{profile?.email}</p>
              {profile?.role && (
                <p className="mt-1 inline-flex rounded-full bg-primary-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-primary-700 ring-1 ring-primary-200">
                  {ROLE_LABEL[profile.role] ?? profile.role}
                </p>
              )}
            </div>
          </div>

          {manage && (
            <div className="border-t border-ink/10 px-2 py-2">
              <p className="px-2 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-ink-faint">
                Manage
              </p>
              <ul className="space-y-0.5">
                {manage.links.map((l) => {
                  const Icon = LINK_ICONS[l.href] ?? Bell;
                  const raw = rawCounts.get(l.href) ?? 0;
                  const count = unseenBadgeCount(raw, seen, l.href);
                  const spoken = count
                    ? `${count} ${BADGE_LABEL[l.href] ?? "unread update"}${count === 1 ? "" : "s"}`
                    : null;
                  return (
                    <li key={l.href}>
                      <Link
                        href={l.href}
                        title={l.desc ?? l.label}
                        aria-label={spoken ? `${l.label}, ${spoken}` : undefined}
                        onClick={(e) => {
                          setOpen(false);
                          // Modified clicks open a new tab — no in-page nav,
                          // so don't replace this page with a skeleton.
                          if (
                            e.button === 0 &&
                            !e.metaKey &&
                            !e.ctrlKey &&
                            !e.shiftKey &&
                            !e.altKey
                          ) {
                            startNavigation(l.href);
                          }
                        }}
                        className="flex items-center gap-2.5 rounded-md px-2 py-2 text-[13px] font-medium text-ink-soft transition hover:bg-cream hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
                      >
                        <Icon
                          className="h-4 w-4 shrink-0 text-primary-600"
                          aria-hidden
                        />
                        <span className="truncate">{l.label}</span>
                        {count > 0 && (
                          <>
                            <span
                              aria-hidden
                              className={cn(
                                "ml-auto h-2 w-2 shrink-0 rounded-full",
                                isUrgentCount(l.href, derivedCounts)
                                  ? "bg-red-600 ring-2 ring-red-200"
                                  : "bg-red-500"
                              )}
                            />
                            <span className="sr-only">{spoken}</span>
                          </>
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div className="border-t border-ink/10 px-3 py-3">
            <SignOutButton />
          </div>
        </div>
      )}
    </div>
  );
}

function timeShort(iso: string): string {
  const mins = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/**
 * Notifications bell — right side of the bar. Live unread badge plus a
 * hover/focus dropdown with the latest unread items, all from the shared
 * realtime provider (no own subscription). Clicking through lands
 * on the full /notifications inbox.
 */
function NotifBell() {
  const { unreadCount: count, totalCount, latestNotices, latestUnread, refreshUnread, markRead } = useRealtime();
  const { enabled: soundOn, toggle: toggleSound } = useNotificationSound();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"all" | "unread">("all");
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [busyAll, setBusyAll] = useState(false);
  const [liveMessage, setLiveMessage] = useState("");
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { startNavigation } = useRoutePending();
  const qc = useQueryClient();
  // Hash deep-links (#focus-id) don't change the pathname — strip the hash
  // for pending-state so the overlay never sticks on same-page jumps.
  const start = (href = "/notifications") => startNavigation(href.split("#")[0]);
  const pathname = usePathname();

  // Opening a notice marks it read (QA 1.7) in the background; navigation is
  // never blocked on the write. Modified clicks (new tab) are not "opening"
  // the notice in this tab, so they leave the dot alone.
  const markOpened = (n: { id: string; link: string | null; title: string }, e: { button?: number; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean }) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    void markRead(n.id, n.link).then((ok) => {
      setLiveMessage(ok ? `${n.title} marked as read.` : "Couldn't mark that read — it will stay unread.");
      if (!ok) toast.error("Couldn't mark that read — it will stay unread.");
    });
  };

  // Close the dropdown on navigation so it never lingers over the next page.
  useEffect(() => {
    setOpen(false);
    return () => {
      if (closeTimer.current) clearTimeout(closeTimer.current);
    };
  }, [pathname]);

  const peek = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setOpen(true);
  };
  const hide = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), 120);
  };

  // Same action as /notifications: the inbox is informational, so every unread
  // row clears and the bell badge returns to zero. Pending requests stay
  // visible on the Appointments board and its sidebar badge, which are derived
  // from the appointments table rather than these notice rows (00081).
  const markAllReadAndRefresh = async () => {
    if (busyAll || count === 0) return;
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setBusyAll(true);
    try {
      const cleared = await markAllRead(createClient());
      // Bell state, inbox cache and sidebar counters all derive from the same
      // rows, so refresh them together or the badge lags behind the list.
      await refreshUnread();
      await Promise.all([
        qc.invalidateQueries({ queryKey: [...NOTIFICATIONS_BOARD_KEY] }),
        qc.invalidateQueries({ queryKey: [...NOTIFICATION_COUNTS_KEY] }),
        qc.invalidateQueries({ queryKey: [...SIDEBAR_COUNTS_KEY] }),
      ]);
      toast.success(
        cleared > 0
          ? `Marked ${cleared} update${cleared === 1 ? "" : "s"} read.`
          : "Nothing to clear — your inbox is already read.",
        { description: "Pending requests stay on the Appointments board." }
      );
    } catch {
      toast.error("Couldn't mark everything read — please try again.");
    } finally {
      setBusyAll(false);
    }
  };

  const items = tab === "all" ? latestNotices : latestUnread;
  // Preview grouping (QA 1.6): 5 recent rows can already contain a burst on one
  // record, so collapse them here too. Action-required items stay separate.
  const entries = useMemo(
    () =>
      groupNotifications(items, {
        isRead: (n) => n.read,
        isActionRequired: (n) => n.actionRequired,
        isUrgent: (n) => n.urgent === true,
      }),
    [items]
  );

  return (
    <div className="relative" onMouseEnter={peek} onMouseLeave={hide}>
      <span className="sr-only" role="status" aria-live="polite">
        {liveMessage}
      </span>
      <Link
        href="/notifications"
        onClick={(e) => {
          if (
            e.button === 0 &&
            !e.metaKey &&
            !e.ctrlKey &&
            !e.shiftKey &&
            !e.altKey
          ) {
            start();
          }
        }}
        onFocus={peek}
        onBlur={hide}
        aria-label={count ? `Notifications, ${count} unread` : "Notifications"}
        className="relative flex h-10 w-10 items-center justify-center rounded-full text-ink-muted transition hover:bg-ink/[0.05] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
      >
        <Bell className="h-5 w-5" aria-hidden />
        {count > 0 && (
          <span
            aria-hidden
            className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white ring-2 ring-white"
          >
            {count > 99 ? "99+" : count}
          </span>
        )}
      </Link>
      {open && (
        <div data-shell-popover className="absolute right-0 top-full z-50 mt-2 w-80 overflow-hidden rounded-2xl border border-ink/10 bg-white text-ink shadow-[0_28px_70px_-20px_rgba(15,23,42,0.32)]">
          <div className="flex items-center justify-between gap-2 border-b border-ink/10 px-4 py-2.5">
            <p className="min-w-0 truncate font-display text-sm font-bold text-ink">
              Notifications {count > 0 && <span className="text-ink-muted">· {count} unread</span>}
            </p>
            <div className="flex shrink-0 items-center gap-0.5">
              {/* QA 1.8 / D10 — mute toggle persisted on the profile. */}
              <button
                type="button"
                onClick={() => void toggleSound()}
                aria-label={soundOn ? "Mute notification sound" : "Unmute notification sound"}
                aria-pressed={!soundOn}
                title={soundOn ? "Sound on — click to mute" : "Sound off — click to unmute"}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-ink-muted transition hover:bg-ink/[0.05] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
              >
                {soundOn ? (
                  <Volume2 className="h-4 w-4" aria-hidden />
                ) : (
                  <VolumeX className="h-4 w-4" aria-hidden />
                )}
              </button>
              {count > 0 && (
                <button
                  type="button"
                  onClick={() => void markAllReadAndRefresh()}
                  disabled={busyAll}
                  className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-bold text-primary-700 transition hover:bg-blue-50 hover:text-primary-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 disabled:opacity-60"
                >
                  {busyAll && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
                  {busyAll ? "Marking…" : "Mark all read"}
                </button>
              )}
            </div>
          </div>
          {/* All / Unread tabs with exact head counts (QA 1.5) — switching is a
              pure client filter, so the list never refetches or jumps. */}
          <div role="tablist" aria-label="Notification preview" className="flex gap-1 border-b border-ink/10 px-2 py-1.5">
            {([
              { id: "all", label: "All", value: totalCount },
              { id: "unread", label: "Unread", value: count },
            ] as const).map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400",
                  tab === t.id
                    ? "bg-primary-50 text-primary-800"
                    : "text-ink-muted hover:bg-ink/[0.04] hover:text-ink"
                )}
              >
                {t.label}
                <span className={cn("text-[10.5px]", tab === t.id ? "text-primary-600" : "text-ink-faint")}>
                  {t.value}
                </span>
              </button>
            ))}
          </div>
          {entries.length ? (
            <ul className="max-h-72 overflow-y-auto">
              {entries.map((entry) => {
                if (entry.kind === "single") {
                  const n = entry.row;
                  return (
                    <li key={n.id}>
                      <Link
                        href={n.link ?? "/notifications"}
                        onClick={(e) => {
                          markOpened(n, e);
                          setOpen(false);
                          start(n.link ?? "/notifications");
                        }}
                        className="flex items-center gap-2.5 px-4 py-2.5 transition-colors hover:bg-cream"
                      >
                        <span
                          aria-hidden
                          className={cn(
                            "h-2 w-2 shrink-0 rounded-full",
                            n.read
                              ? "bg-transparent"
                              : n.urgent
                                ? "bg-red-600 ring-2 ring-red-200"
                                : "bg-accent-500"
                          )}
                        />
                        <span className="min-w-0 flex-1">
                          <span
                            className={cn(
                              "block truncate text-[13px] font-semibold",
                              n.read ? "text-ink-faint" : "text-ink-soft"
                            )}
                          >
                            {n.title}
                          </span>
                          {n.detail ? (
                            <span className="mt-0.5 block truncate text-[11px] font-medium text-ink-faint">
                              {n.detail}
                            </span>
                          ) : null}
                        </span>
                        <span className="shrink-0 text-[11px] font-medium text-ink-faint">{timeShort(n.created_at)}</span>
                      </Link>
                    </li>
                  );
                }
                const meta = TYPE_META[entry.type] ?? { label: entry.type, icon: Bell };
                const expanded = expandedGroups.has(entry.key);
                return (
                  <li key={entry.key}>
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() =>
                        setExpandedGroups((prev) => {
                          const next = new Set(prev);
                          if (next.has(entry.key)) next.delete(entry.key);
                          else next.add(entry.key);
                          return next;
                        })
                      }
                      className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left transition-colors hover:bg-cream focus-visible:outline-none focus-visible:bg-cream"
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "h-2 w-2 shrink-0 rounded-full",
                          entry.unread ? (entry.urgent ? "bg-red-600 ring-2 ring-red-200" : "bg-accent-500") : "bg-transparent"
                        )}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-semibold text-ink-soft">
                          {meta.label} update ({entry.items.length})
                        </span>
                        <span className="mt-0.5 block truncate text-[11px] font-medium text-ink-faint">
                          {entry.items.length} updates on the same record
                        </span>
                      </span>
                      <ChevronDown
                        aria-hidden
                        className={cn("h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform", expanded && "rotate-180")}
                      />
                    </button>
                    {expanded && (
                      <ul className="border-t border-ink/5 bg-cream/40">
                        {entry.items.map((n) => (
                          <li key={n.id}>
                            <Link
                              href={n.link ?? "/notifications"}
                              onClick={(e) => {
                                markOpened(n, e);
                                setOpen(false);
                                start(n.link ?? "/notifications");
                              }}
                              className="flex items-center gap-2.5 py-2 pl-8 pr-4 transition-colors hover:bg-cream"
                            >
                              <span
                                aria-hidden
                                className={cn(
                                  "h-1.5 w-1.5 shrink-0 rounded-full",
                                  n.read ? "bg-transparent" : n.urgent ? "bg-red-600" : "bg-accent-500"
                                )}
                              />
                              <span className="min-w-0 flex-1">
                                <span
                                  className={cn(
                                    "block truncate text-[12.5px]",
                                    n.read ? "text-ink-faint" : "font-semibold text-ink-soft"
                                  )}
                                >
                                  {n.title}
                                </span>
                                {n.detail ? (
                                  <span className="mt-0.5 block truncate text-[11px] font-medium text-ink-faint">
                                    {n.detail}
                                  </span>
                                ) : null}
                              </span>
                              <span className="shrink-0 text-[10.5px] font-medium text-ink-faint">
                                {timeShort(n.created_at)}
                              </span>
                            </Link>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="px-4 py-6 text-center text-[13px] text-ink-muted">
              {tab === "unread" ? "You're all caught up." : "No notifications yet."}
            </p>
          )}
          <Link
            href="/notifications"
            onClick={() => {
              setOpen(false);
              start();
            }}
            className="block border-t border-ink/10 bg-cream/60 px-4 py-2.5 text-center text-[13px] font-bold text-primary-700 hover:bg-cream"
          >
            View all notifications
          </Link>
        </div>
      )}
    </div>
  );
}

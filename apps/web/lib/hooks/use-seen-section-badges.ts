"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Per-section "seen" baseline for sidebar badges.
 *
 * Some sidebar counters (appointments, sessions, referrals, emergency) come
 * straight from the work-queue tables, so marking a notification read cannot
 * make them disappear. Opening those pages should still retire the badge the
 * user has already looked at, but only until *new* work arrives — and it must
 * never mutate the underlying queue (opening a page must not close clinical
 * work).
 *
 * We remember the worst-case count seen while the section was open, then show
 * only the overflow: `raw > seen ? raw - seen : 0`. The baseline is per
 * profile and persisted in localStorage so a reload keeps it, while a new
 * item still brings the badge back.
 */
export type SeenSectionCounts = Record<string, number>;

const keyFor = (profileId: string | null) =>
  `chekie.sidebar.seen.${profileId ?? "anon"}`;

function read(profileId: string | null): SeenSectionCounts {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(keyFor(profileId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const next: SeenSectionCounts = {};
    for (const [href, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "number" && Number.isFinite(value)) next[href] = value;
    }
    return next;
  } catch {
    return {};
  }
}

export function useSeenSectionBadges(profileId: string | null) {
  const [seen, setSeen] = useState<SeenSectionCounts>({});

  // localStorage is browser-only; hydrate after mount so SSR markup matches.
  useEffect(() => {
    setSeen(read(profileId));
  }, [profileId]);

  const markSeen = useCallback(
    (href: string, count: number) => {
      setSeen((prev) => {
        if (prev[href] === count) return prev;
        const next = { ...prev, [href]: count };
        try {
          window.localStorage.setItem(keyFor(profileId), JSON.stringify(next));
        } catch {
          // Private mode / quota — the in-memory baseline still works.
        }
        return next;
      });
    },
    [profileId]
  );

  return { seen, markSeen };
}

/** Badge number after removing the work a previous visit already saw. */
export function unseenBadgeCount(
  raw: number,
  seen: SeenSectionCounts,
  href: string
): number {
  if (raw <= 0) return 0;
  const acknowledged = seen[href] ?? 0;
  return raw > acknowledged ? raw - acknowledged : 0;
}

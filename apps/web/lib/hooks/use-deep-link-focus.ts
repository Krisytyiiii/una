"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";

/** Highlight lifetime for a deep-linked record (QA 1.9). */
export const DEEP_LINK_HIGHLIGHT_MS = 3000;

/** Neutral copy for a record that has since been deleted. */
export const RECORD_MISSING_MESSAGE = "This item is no longer available.";

/** Scroll to a focused row once it exists, retrying across a paint or two. */
function scrollToFocus(id: string, attempts = 3) {
  requestAnimationFrame(() => {
    const el = document.getElementById(`focus-${CSS.escape(id)}`);
    if (el) {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    if (attempts > 0) setTimeout(() => scrollToFocus(id, attempts - 1), 60);
  });
}

/**
 * One-shot deep-link focus for query-param links (`?appointment=`, `?event=`,
 * `?thread=`, `?dm=`). The param is handled exactly once, after `ready` says
 * the page's data has loaded:
 *
 *   - record present  → onFound(id), strip the param, scroll + highlight 3s
 *   - record absent   → neutral "This item is no longer available." toast
 *
 * The param is removed with router.replace so a refresh or back/forward never
 * replays the navigation. Returns the highlighted id while the ring is live.
 */
export function useDeepLinkFocus({
  param,
  ids,
  ready,
  onFound,
  missingMessage = RECORD_MISSING_MESSAGE,
}: {
  param: string;
  ids: string[];
  ready: boolean;
  onFound: (id: string) => void;
  missingMessage?: string;
}): string | null {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const value = searchParams.get(param);
  const consumed = useRef<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const onFoundRef = useRef(onFound);
  onFoundRef.current = onFound;
  const idsRef = useRef(ids);
  idsRef.current = ids;

  useEffect(() => {
    // Allow the same record to be re-opened later (e.g. another bell click
    // after the param was stripped above).
    if (!value) consumed.current = null;
  }, [value]);

  useEffect(() => {
    if (!value || !ready || consumed.current === value) return;
    consumed.current = value;

    // Keep every other query param intact; drop only this one.
    const next = new URLSearchParams(searchParams.toString());
    next.delete(param);
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });

    if (!idsRef.current.includes(value)) {
      toast.info(missingMessage);
      return;
    }
    onFoundRef.current(value);
    setFocusedId(value);
    scrollToFocus(value);
    // searchParams changes identity when router.replace lands; `value` and the
    // consumed guard keep this to a single run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, ready, pathname, router, param, missingMessage]);

  useEffect(() => {
    if (!focusedId) return;
    const t = setTimeout(() => setFocusedId(null), DEEP_LINK_HIGHLIGHT_MS);
    return () => clearTimeout(t);
  }, [focusedId]);

  return focusedId;
}

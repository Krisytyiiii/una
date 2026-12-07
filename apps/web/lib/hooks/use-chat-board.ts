"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { listStaffMessages } from "@dorsu/shared-services";

export type ChatThread = {
  id: string;
  student_id: string;
  counselor_id: string | null;
  appointment_id: string | null;
  status: string;
  /** Student opted to show their real identity in this thread (00096). */
  share_identity: boolean;
  created_at: string;
  updated_at: string;
};

export type ChatMsg = {
  id: string;
  thread_id: string;
  sender_profile_id: string;
  body: string;
  /** Peer read receipt (00100 mark_thread_read). Null = only Sent. */
  read_at: string | null;
  created_at: string;
};

export type ChatDm = {
  id: string;
  sender_profile_id: string;
  recipient_profile_id: string;
  body: string;
  is_read: boolean;
  created_at: string;
};

export type ChatContact = {
  profileId: string;
  name: string;
  role: string;
  detail: string | null;
};

/** A student the head can open a private conversation with (00092). */
export type ChatStudent = {
  studentId: string;
  profileId: string;
  alias: string;
};

export type ChatBoardData = {
  role: string | null;
  me: string | null;
  myName: string;
  ownCounselorId: string | null;
  threads: ChatThread[];
  aliases: Map<string, { alias: string; profileId: string }>;
  counselorNames: Map<string, string>;
  counselorProfiles: Map<string, string>;
  previews: Map<string, ChatMsg>;
  dms: ChatDm[];
  staffNames: Map<string, string>;
  /** Office contacts — faculty directory for counselors, office directory for faculty. */
  contacts: ChatContact[];
  /** Head only: students to start a private conversation with (00092). */
  students: ChatStudent[];
};

export const CHAT_BOARD_KEY = ["chat", "board"] as const;

/** Fresh window — inside it, going back to /chat renders zero-fetch. */
export const CHAT_BOARD_STALE_MS = 60_000;

const EMPTY_ALIASES = new Map<string, { alias: string; profileId: string }>();
const EMPTY_NAMES = new Map<string, string>();
const EMPTY_PREVIEWS = new Map<string, ChatMsg>();

export async function fetchChatBoard(): Promise<ChatBoardData> {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Sign in required.");
  const { data: profile } = await supabase.from("profiles").select("role, full_name").eq("id", user.id).single();
  const r = (profile as { role: string } | null)?.role ?? null;
  const myName = (profile as { full_name: string | null } | null)?.full_name ?? "Staff";
  let cid: string | null = null;
  if (r === "counselor") {
    const { data } = await supabase.from("counselors").select("id").eq("profile_id", user.id).single();
    cid = (data as { id: string } | null)?.id ?? null;
  }
  /** Office directory via /api/chat/contacts (faculty see the office, counselors see faculty). */
  async function fetchContacts(): Promise<ChatContact[]> {
    try {
      const res = await fetchWithTimeout("/api/chat/contacts", { credentials: "same-origin" }, 8_000);
      if (res.ok) return (((await res.json()) as { contacts?: ChatContact[] }).contacts ?? []);
    } catch {
      // Offline — inbox still renders, compose just has nobody to pick.
    }
    return [];
  }

  // Faculty inbox is office DMs only — no student threads (participant-
  // private). Names come from /api/chat/contacts because faculty clients
  // cannot read other profiles (RLS).
  if (r === "faculty") {
    const dms = ((await listStaffMessages(supabase, user.id)) ?? []) as ChatDm[];
    const contacts = await fetchContacts();
    return {
      role: r,
      me: user.id,
      myName,
      ownCounselorId: null,
      threads: [],
      aliases: EMPTY_ALIASES,
      counselorNames: EMPTY_NAMES,
      counselorProfiles: EMPTY_NAMES,
      previews: EMPTY_PREVIEWS,
      dms,
      staffNames: new Map(contacts.map((c) => [c.profileId, c.name])),
      contacts,
      students: [],
    };
  }
  if (!r || !["counselor", "guidance_head"].includes(r)) {
    return {
      role: r,
      me: user.id,
      myName,
      ownCounselorId: cid,
      threads: [],
      aliases: EMPTY_ALIASES,
      counselorNames: EMPTY_NAMES,
      counselorProfiles: EMPTY_NAMES,
      previews: EMPTY_PREVIEWS,
      dms: [],
      staffNames: EMPTY_NAMES,
      contacts: [],
      students: [],
    };
  }

  // Counselors load their own threads. The head is a participant on every
  // student thread (00092), so it loads all of them for oversight/replies.
  const isHead = r === "guidance_head";
  let threads: ChatThread[] = [];
  let aliases = EMPTY_ALIASES;
  let previews = EMPTY_PREVIEWS;
  let q = supabase
    .from("chat_threads")
    .select("id, student_id, counselor_id, appointment_id, status, share_identity, created_at, updated_at")
    .order("updated_at", { ascending: false })
    .limit(100);
  if (r === "counselor" && cid) q = q.eq("counselor_id", cid);
  const { data, error } = await q;
  if (error) throw error;
  threads = ((data ?? []) as ChatThread[]);

  const studentIds = [...new Set(threads.map((t) => t.student_id))];
  if (studentIds.length) {
    const { data: students } = await supabase.rpc("get_student_aliases", { ids: studentIds.slice(0, 200) });
    aliases = new Map(
      ((students ?? []) as { id: string; profile_id: string; anonymous_alias: string | null }[]).map((s) => [
        s.id,
        { alias: s.anonymous_alias ?? "Student", profileId: s.profile_id },
      ])
    );
  }

  const threadIds = threads.map((t) => t.id).slice(0, 100);
  if (threadIds.length) {
    const { data: recent } = await supabase
      .from("chat_messages")
      .select("id, thread_id, sender_profile_id, body, read_at, created_at")
      .in("thread_id", threadIds)
      .order("created_at", { ascending: false })
      .limit(400);
    const latest = new Map<string, ChatMsg>();
    for (const m of ((recent ?? []) as ChatMsg[])) {
      if (!latest.has(m.thread_id)) latest.set(m.thread_id, m);
    }
    previews = latest;
  }

  let counselorNames = EMPTY_NAMES;
  let counselorProfiles = EMPTY_NAMES;
  const { data: counselorRows } = await supabase.from("counselors").select("id, profile_id").limit(100);
  const rows = ((counselorRows ?? []) as { id: string; profile_id: string }[]);
  if (rows.length) {
    const { data: profiles } = await supabase.from("profiles").select("id, full_name").in("id", rows.map((c) => c.profile_id));
    const names = new Map(
      ((profiles ?? []) as { id: string; full_name: string | null }[]).map((p) => [p.id, p.full_name ?? "Counselor"])
    );
    counselorNames = new Map(rows.map((c) => [c.id, names.get(c.profile_id) ?? "Counselor"]));
    counselorProfiles = new Map(rows.map((c) => [c.id, c.profile_id]));
  }

  const dms = ((await listStaffMessages(supabase, user.id)) ?? []) as ChatDm[];
  const peers = [...new Set(dms.flatMap((d) => [d.sender_profile_id, d.recipient_profile_id]))].filter(
    (id) => id !== user.id
  );
  let staffNames = EMPTY_NAMES;
  if (peers.length) {
    const { data: staff } = await supabase.from("profiles").select("id, full_name").in("id", peers.slice(0, 100));
    staffNames = new Map(
      ((staff ?? []) as { id: string; full_name: string | null }[]).map((p) => [p.id, p.full_name ?? "Staff"])
    );
  }
  // Counselors and the head message faculty (referral follow-ups); faculty
  // message the office. Names come from the server route because faculty
  // clients cannot read other profiles. Merge them into the DM name map so a
  // referral deep link can open a first-time conversation.
  const contacts = r === "counselor" || isHead ? await fetchContacts() : [];
  if (contacts.length) {
    const merged = new Map(staffNames);
    for (const c of contacts) {
      if (!merged.has(c.profileId)) merged.set(c.profileId, c.name);
    }
    staffNames = merged;
  }

  // Head outreach: the head may open a thread with any student (00092), not
  // only the ones who already wrote in. Aliases only — no names or contact
  // details leave this query.
  let studentDirectory: ChatStudent[] = [];
  if (isHead) {
    const { data: studentRows } = await supabase
      .from("students")
      .select("id, profile_id, anonymous_alias")
      .order("anonymous_alias", { ascending: true })
      .limit(500);
    studentDirectory = ((studentRows ?? []) as {
      id: string;
      profile_id: string;
      anonymous_alias: string | null;
    }[]).map((s) => ({
      studentId: s.id,
      profileId: s.profile_id,
      alias: s.anonymous_alias ?? "Student",
    }));
  }

  return {
    role: r,
    me: user.id,
    myName,
    ownCounselorId: cid,
    threads,
    aliases,
    counselorNames,
    counselorProfiles,
    previews,
    dms,
    staffNames,
    contacts,
    students: studentDirectory,
  };
}

/**
 * Cached chat board — stale-while-revalidate.
 * The QueryClient lives in the root layout and survives in-app navigation,
 * so the second visit to /chat shows cached conversations instantly while a
 * background refetch (only if stale) refreshes them without blocking.
 * Realtime arrivals patch the cache in place (no list flash); the open
 * thread's messages stay live via their own subscription and are never
 * cached. Selection, search, and draft state stay local on purpose.
 */
export function useChatBoard() {
  return useQuery({
    queryKey: [...CHAT_BOARD_KEY],
    queryFn: fetchChatBoard,
    staleTime: CHAT_BOARD_STALE_MS,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
    placeholderData: keepPreviousData,
  });
}

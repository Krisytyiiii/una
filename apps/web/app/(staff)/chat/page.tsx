"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, Check, Clock, Inbox, Lock, MessagesSquare, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useQueryClient } from "@tanstack/react-query";
import {
  CHAT_BOARD_KEY,
  useChatBoard,
  type ChatBoardData,
  type ChatDm,
  type ChatMsg,
  type ChatThread,
} from "@/lib/hooks/use-chat-board";
import {
  closeThread,
  getThreadIdentity,
  getThreadWithMessages,
  markNotificationsRead,
  markStaffMessagesRead,
  markThreadRead,
  openThread as openChatThread,
  sendMessage,
  sendStaffMessage,
  type SharedIdentity,
} from "@dorsu/shared-services";
import { chatTypingKey, sendChatTyping, subscribeChatTyping } from "@dorsu/supabase-client";
import { Badge, Button, Card } from "@/components/ui/primitives";
import { initials } from "@/lib/format";
import { logEvent } from "@/lib/log-event";
import { patchBoard } from "@/lib/patch-board";
import { useDeepLinkFocus } from "@/lib/hooks/use-deep-link-focus";
import { useClearSectionBadge } from "@/lib/hooks/use-clear-section-badge";
import {
  NOTIFICATIONS_BOARD_KEY,
  type NotificationsBoardData,
} from "@/lib/hooks/use-notifications-board";
import { notifyStaff } from "@/lib/notify";
import { useRealtime } from "@/components/shared/realtime-provider";
import { ThreadList, avatarToneFor, type Convo } from "@/components/chat/ThreadList";
import { MessageList } from "@/components/chat/MessageList";
import { Composer } from "@/components/chat/Composer";
import { NewMessageModal } from "@/components/chat/NewMessageModal";

type Thread = ChatThread;

type Msg = ChatMsg;

type Dm = ChatDm;

const LAST_CHAT_KEY = "chekie.chat.last";

function readLastChat(): { threadId: string | null; dmPeer: string | null } {
  try {
    const raw = localStorage.getItem(LAST_CHAT_KEY);
    if (!raw) return { threadId: null, dmPeer: null };
    const p = JSON.parse(raw) as { threadId?: unknown; dmPeer?: unknown };
    return {
      threadId: typeof p.threadId === "string" ? p.threadId : null,
      dmPeer: typeof p.dmPeer === "string" ? p.dmPeer : null,
    };
  } catch {
    return { threadId: null, dmPeer: null };
  }
}

function writeLastChat(v: { threadId: string | null; dmPeer: string | null }) {
  try {
    localStorage.setItem(LAST_CHAT_KEY, JSON.stringify(v));
  } catch {
    // Private mode etc. — persistence is best-effort.
  }
}

const EMPTY_THREADS: Thread[] = [];
const EMPTY_DMS: Dm[] = [];
const EMPTY_MAP = new Map<string, string>();
const EMPTY_ALIASES = new Map<string, { alias: string; profileId: string }>();
const EMPTY_PREVIEWS = new Map<string, Msg>();

/**
 * Shared /chat — one URL, role-aware UI (same pattern as /appointments).
 * Counselors read + reply on their own threads; the head sees direct staff
 * messages with its contacts only — student–counselor threads are
 * participant-private (the head can neither list nor open them).
 */
export default function ChatPage() {
  const qc = useQueryClient();
  const { onlineProfiles } = useRealtime();
  const { data: board, isLoading, isError } = useChatBoard();
  const role = board?.role ?? null;
  const me = board?.me ?? null;
  const myName = board?.myName ?? "Staff";
  const ownCounselorId = board?.ownCounselorId ?? null;
  const threads = board?.threads ?? EMPTY_THREADS;
  const aliases = board?.aliases ?? EMPTY_ALIASES;
  const counselorNames = board?.counselorNames ?? EMPTY_MAP;
  const counselorProfiles = board?.counselorProfiles ?? EMPTY_MAP;
  const previews = board?.previews ?? EMPTY_PREVIEWS;
  const dms = board?.dms ?? EMPTY_DMS;
  const staffNames = board?.staffNames ?? EMPTY_MAP;
  const contacts = board?.contacts ?? [];
  const students = board?.students ?? [];
  const loading = isLoading && !board;
  // Opening Chat retires its unread notice badge, same as the other sections.
  useClearSectionBadge("/chat", !loading && !!board);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeDm, setActiveDm] = useState<string | null>(null);
  // Realtime handlers read the open DM through a ref so subscribing doesn't
  // churn every time the user switches conversations.
  const activeDmRef = useRef<string | null>(null);
  activeDmRef.current = activeDm;
  const [messages, setMessages] = useState<Msg[]>([]);
  const [draft, setDraft] = useState("");
  const [peerTyping, setPeerTyping] = useState(false);
  const [sending, setSending] = useState(false);
  const [closing, setClosing] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [showThreadMobile, setShowThreadMobile] = useState(false);
  const [msgOpen, setMsgOpen] = useState(false);
  const [msgCounselor, setMsgCounselor] = useState("");
  const [msgBody, setMsgBody] = useState("");
  const [msgBusy, setMsgBusy] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  // Resolved identity for the open thread, only when the student opted in
  // (00096). Cleared the moment the thread changes.
  const [activeIdentity, setActiveIdentity] = useState<SharedIdentity | null>(null);

  const onMessagesScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    atBottomRef.current = atBottom;
    setShowJump(!atBottom);
  };

  const jumpToLatest = () => {
    atBottomRef.current = true;
    setShowJump(false);
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  };

  // Return to the last open chat once cached data arrives (validated —
  // stale ids are dropped). Runs once so background refetches never yank
  // the user away from the conversation they switched to.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (!board || restoredRef.current) return;
    restoredRef.current = true;
    const last = readLastChat();
    if (last.threadId && board.threads.some((t) => t.id === last.threadId)) {
      setActiveId(last.threadId);
      setShowThreadMobile(true);
    } else if (
      last.dmPeer &&
      last.dmPeer !== board.me &&
      board.dms.some((d) => d.sender_profile_id === last.dmPeer || d.recipient_profile_id === last.dmPeer)
    ) {
      setActiveDm(last.dmPeer);
      setShowThreadMobile(true);
    }
  }, [board]);

  useEffect(() => {
    if (isError) toast.error("Couldn't load chats right now.");
  }, [isError]);

  // Active thread messages + realtime. History is bounded (latest 50 —
  // see getThreadWithMessages); "Load older" pages back via cursor below.
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  useEffect(() => {
    if (!activeId) {
      setMessages([]);
      setHasMoreHistory(false);
      return;
    }
    let alive = true;
    setHasMoreHistory(false);
    getThreadWithMessages(createClient(), activeId)
      .then(({ messages: ms }) => {
        if (!alive) return;
        const list = ((ms ?? []) as Msg[]);
        setMessages(list);
        setHasMoreHistory(list.length >= 50);
      })
      .catch(() => {});
    const ch = createClient()
      .channel(`thread-${activeId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "chat_messages", filter: `thread_id=eq.${activeId}` },
        (p) => {
          const row = p.new as Msg;
          setMessages((m) => (m.some((x) => x.id === row.id) ? m : [...m, row]));
          patchBoard<ChatBoardData>(qc, [...CHAT_BOARD_KEY], (prev) => ({ ...prev, previews: new Map(prev.previews).set(activeId, row) }));
        }
      )
      // The recipient's mark_thread_read RPC lands as an UPDATE. Patch the row
      // in place so the sender's "Sent" flips to "Seen" without a refetch.
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "chat_messages", filter: `thread_id=eq.${activeId}` },
        (p) => {
          const row = p.new as Partial<Msg> & { id?: string };
          if (!row?.id) return;
          setMessages((m) =>
            m.map((x) => (x.id === row.id ? { ...x, read_at: row.read_at ?? x.read_at } : x))
          );
        }
      )
      .subscribe();
    return () => {
      alive = false;
      createClient().removeChannel(ch);
    };
  }, [activeId]);

  // Opening (or receiving into) the visible thread marks the other party's
  // messages read. Optimistic locally; the 00100 RPC is participant-guarded
  // and its UPDATE fans out to the sender as "Seen".
  useEffect(() => {
    if (!activeId || !me) return;
    if (!messages.some((m) => m.sender_profile_id !== me && !m.read_at)) return;
    const seenAt = new Date().toISOString();
    setMessages((m) =>
      m.map((x) => (x.sender_profile_id !== me && !x.read_at ? { ...x, read_at: seenAt } : x))
    );
    void markThreadRead(createClient(), activeId).catch(() => undefined);
  }, [activeId, me, messages]);

  // P10: older history on demand — prepends the next page without yanking
  // the viewport (scrollTop is preserved; auto-stick-to-bottom is off while
  // reading history, so the arrival effect below stays quiet).
  const loadOlder = () => {
    if (!activeId || !messages.length || loadingOlder) return;
    setLoadingOlder(true);
    const oldest = messages[0]?.created_at;
    getThreadWithMessages(createClient(), activeId, { before: oldest })
      .then(({ messages: ms }) => {
        const page = ((ms ?? []) as Msg[]);
        atBottomRef.current = false;
        setShowJump(true);
        setMessages((m) => {
          const known = new Set(m.map((x) => x.id));
          return [...page.filter((x) => !known.has(x.id)), ...m];
        });
        if (page.length < 50) setHasMoreHistory(false);
      })
      .catch(() => {
        toast.error("Couldn't load older messages.");
      })
      .finally(() => setLoadingOlder(false));
  };

  // P9: visible-thread signature — the shared preview listener below
  // subscribes only to these thread ids (plus my DMs), never the whole
  // org's chat_messages table. Rebuilt when the thread set changes.
  const threadFilter = useMemo(
    () => threads.map((t) => t.id).slice(0, 100).sort().join(","),
    [threads]
  );

  // One shared channel for everything outside the open thread: thread-list
  // previews patch in place (never a full invalidate — the old chat-list
  // channel refetched the whole board on every message), and staff DMs land
  // live, filtered to messages addressed to me. The open thread keeps its
  // own filtered subchannel above. RLS still scopes chat_messages to
  // participant threads server-side; the thread_id=in.(...) filter narrows
  // realtime egress client-side so other counselors' messages never reach
  // this tab. Empty (faculty/head without threads) skips chat_messages.
  useEffect(() => {
    if (!me) return;
    const builder = createClient().channel(`chat-global-${me}`);
    if (threadFilter) {
      builder.on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "chat_messages", filter: `thread_id=in.(${threadFilter})` },
        (p) => {
          const row = p.new as Msg;
          if (!row?.id || !row.thread_id) return;
          patchBoard<ChatBoardData>(qc, [...CHAT_BOARD_KEY], (prev) => ({
            ...prev,
            previews: new Map(prev.previews).set(row.thread_id, row),
          }));
        }
      );
    }
    const ch = builder
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "staff_messages", filter: `recipient_profile_id=eq.${me}` },
        (p) => {
          const row = p.new as Dm;
          patchBoard<ChatBoardData>(qc, [...CHAT_BOARD_KEY], (prev) =>
            prev.dms.some((x) => x.id === row.id) ? prev : { ...prev, dms: [row, ...prev.dms] }
          );
          // The open DM is on screen, so an arriving message counts as read.
          if (row.sender_profile_id === activeDmRef.current) {
            void markStaffMessagesRead(createClient(), {
              readerProfileId: me,
              counterpartProfileId: row.sender_profile_id,
            })
              .then(() =>
                patchBoard<ChatBoardData>(qc, [...CHAT_BOARD_KEY], (prev) => ({
                  ...prev,
                  dms: prev.dms.map((d) => (d.id === row.id ? { ...d, is_read: true } : d)),
                }))
              )
              .catch(() => undefined);
          }
        }
      )
      // Read receipt for my outgoing DM: the recipient flips is_read (00023
      // policy), which arrives here because the row's sender is me.
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "staff_messages", filter: `sender_profile_id=eq.${me}` },
        (p) => {
          const row = p.new as { id?: string; is_read?: boolean };
          if (!row?.id || !row.is_read) return;
          patchBoard<ChatBoardData>(qc, [...CHAT_BOARD_KEY], (prev) => ({
            ...prev,
            dms: prev.dms.map((d) => (d.id === row.id ? { ...d, is_read: true } : d)),
          }));
        }
      )
      .subscribe();
    return () => {
      createClient().removeChannel(ch);
    };
  }, [me, qc, threadFilter]);

  // New arrivals stick to the bottom only while already viewing the latest —
  // reading history is never yanked away.
  useEffect(() => {
    if (atBottomRef.current) bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, dms]);

  // Switching conversations always lands on the latest messages.
  useEffect(() => {
    atBottomRef.current = true;
    setShowJump(false);
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [activeId, activeDm]);

  // Persist the open chat locally (skipped until first load so boot never wipes it).
  useEffect(() => {
    if (loading) return;
    writeLastChat({ threadId: activeId, dmPeer: activeDm });
  }, [activeId, activeDm, loading]);

  // Message-counselor dialog: Escape closes, background stays put while open.
  useEffect(() => {
    if (!msgOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMsgOpen(false);
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [msgOpen]);

  const openMessenger = () => {
    // Faculty + counselor pick a profile id directly; the head picks a
    // prefixed student thread or counselor DM option.
    const first = isFaculty || isCounselor
      ? (contacts[0]?.profileId ?? "")
      : students[0]
        ? `student:${students[0].studentId}`
        : ([...counselorNames.keys()][0]
          ? `counselor:${[...counselorNames.keys()][0]}`
          : "");
    setMsgCounselor((prev) => prev || first);
    setMsgOpen(true);
  };

  const sendToCounselor = async () => {
    const body = msgBody.trim();
    if (!me || !msgCounselor || !body || msgBusy) return;

    // Head outreach: "student:<students.id>" opens/reuses that student's
    // private thread (00092) and sends there. Everything else is the staff DM
    // flow below.
    if (isOffice && msgCounselor.startsWith("student:")) {
      const studentId = msgCounselor.slice("student:".length);
      const student = students.find((s) => s.studentId === studentId);
      if (!student) {
        toast.error("Couldn't find that student.");
        return;
      }
      setMsgBusy(true);
      try {
        const db = createClient();
        const created = (await openChatThread(db, { studentId })) as ChatThread;
        patchBoard<ChatBoardData>(qc, [...CHAT_BOARD_KEY], (prev) =>
          prev.threads.some((t) => t.id === created.id)
            ? prev
            : { ...prev, threads: [created, ...prev.threads] }
        );
        setMsgOpen(false);
        setMsgBody("");
        setActiveDm(null);
        setActiveId(created.id);
        setShowThreadMobile(true);
        const sent = (await sendMessage(db, {
          threadId: created.id,
          senderProfileId: me,
          body,
          messageId: crypto.randomUUID(),
        })) as Msg;
        patchBoard<ChatBoardData>(qc, [...CHAT_BOARD_KEY], (prev) => ({
          ...prev,
          previews: new Map(prev.previews).set(created.id, sent),
        }));
        // Content-free (AGENTS.md §9): the student's bell says a message
        // arrived, never what it said.
        void notifyStaff([student.profileId], {
          type: "chat",
          title: `New message from ${myName}`,
          link: `/chat?thread=${created.id}`,
          dedupeKey: `chat:${sent.id}:thread`,
          tone: "info",
        });
      } catch (e) {
        logEvent("CHAT_SEND_FAILED", {
          role: role ?? "unknown",
          detail: e instanceof Error ? e.message : "unknown",
        });
        toast.error("Couldn't start that conversation — please try again.");
      } finally {
        setMsgBusy(false);
      }
      return;
    }

    // Faculty + counselor compose is keyed by office profile id directly; the
    // head compose picks a counselor row or a faculty profile (both prefixed).
    const target = isOffice ? msgCounselor.replace(/^counselor:/, "") : msgCounselor;
    const peerProfile = isFaculty || isCounselor
      ? target
      : msgCounselor.startsWith("faculty:")
        ? msgCounselor.slice("faculty:".length)
        : counselorProfiles.get(target);
    if (!peerProfile) {
      toast.error("Couldn't find that counselor.");
      return;
    }
    setMsgBusy(true);
    // P14: optimistic — the DM renders and the view switches instantly;
    // the temp row is replaced by the server row (same replace-by-id the
    // realtime echo uses), removed on failure while staying on the view.
    const tempId = crypto.randomUUID();
    const optimistic: Dm = {
      id: tempId,
      sender_profile_id: me,
      recipient_profile_id: peerProfile,
      body,
      is_read: false,
      created_at: new Date().toISOString(),
    };
    patchBoard<ChatBoardData>(qc, [...CHAT_BOARD_KEY], (prev) =>
      prev.dms.some((x) => x.id === tempId) ? prev : { ...prev, dms: [optimistic, ...prev.dms] }
    );
    setMsgOpen(false);
    setMsgBody("");
    setActiveId(null);
    setMessages([]);
    setActiveDm(peerProfile);
    setShowThreadMobile(true);
    try {
      const sent = (await sendStaffMessage(createClient(), { senderProfileId: me, recipientProfileId: peerProfile, body })) as Dm;
      patchBoard<ChatBoardData>(qc, [...CHAT_BOARD_KEY], (prev) => ({
        ...prev,
        dms: prev.dms.map((x) => (x.id === tempId ? sent : x)),
      }));
      // Fire-and-forget: dialog close reflects the sent message, not delivery.
      void notifyStaff([peerProfile], {
        type: "chat",
        title: `New message from ${myName}`,
        body: body.length > 140 ? `${body.slice(0, 140)}…` : body,
        link: `/chat?dm=${me}`,
        ...(sent?.id ? { dedupeKey: `chat:${sent.id}:dm` } : {}),
        tone: "info",
      });
    } catch (e) {
      patchBoard<ChatBoardData>(qc, [...CHAT_BOARD_KEY], (prev) => ({
        ...prev,
        dms: prev.dms.filter((x) => x.id !== tempId),
      }));
      logEvent("CHAT_SEND_FAILED", { role: role ?? "unknown", detail: e instanceof Error ? e.message : "unknown" });
      toast.error("Couldn't deliver the message — please try again.");
    } finally {
      setMsgBusy(false);
    }
  };

  const isOffice = role === "guidance_head";
  const isFaculty = role === "faculty";
  const isCounselor = role === "counselor";
  const contactOptions = contacts.map((c) => ({
    value: c.profileId,
    label: `${c.name} · ${c.role === "guidance_head" ? "Guidance Head" : c.role === "faculty" ? "Faculty" : "Counselor"}`,
  }));
  // Head compose mixes both flows: "student:" opens/reuses a private student
  // thread (00092), "counselor:" sends a staff DM. Prefixed so the handler and
  // the modal never confuse a student row id with a counselor row id.
  const headOptions = [
    ...students.map((s) => ({ value: `student:${s.studentId}`, label: `${s.alias} · Student` })),
    ...[...counselorNames.entries()].map(([id, name]) => ({
      value: `counselor:${id}`,
      label: `${name} · Counselor`,
    })),
    ...contacts
      .filter((c) => c.role === "faculty")
      .map((c) => ({ value: `faculty:${c.profileId}`, label: `${c.name} · Faculty` })),
  ];

  const dmGroups = useMemo(() => {
    const byPeer = new Map<string, Dm[]>();
    for (const d of dms) {
      const peer = d.sender_profile_id === me ? d.recipient_profile_id : d.sender_profile_id;
      if (!byPeer.has(peer)) byPeer.set(peer, []);
      byPeer.get(peer)!.push(d);
    }
    return [...byPeer.entries()].map(([peer, list]) => {
      const sorted = [...list].sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at));
      return {
        peer,
        last: sorted[sorted.length - 1],
        unread: list.filter((x) => x.recipient_profile_id === me && !x.is_read).length,
      };
    });
  }, [dms, me]);

  const convos: Convo[] = useMemo(() => {
    const q = search.trim().toLowerCase();
    const out: Convo[] = [];
    for (const t of threads) {
      if (statusFilter !== "all" && t.status !== statusFilter) continue;
      const alias = aliases.get(t.student_id)?.alias ?? "";
      const cname = (t.counselor_id && counselorNames.get(t.counselor_id)) || "";
      const preview = previews.get(t.id)?.body ?? "";
      if (q && !`${alias} ${cname} ${preview}`.toLowerCase().includes(q)) continue;
      // Order by the latest message when known — thread.updated_at can lag
      // rows written before the bump trigger (00032) existed.
      const previewAt = previews.get(t.id)?.created_at;
      const at = previewAt && previewAt > t.updated_at ? previewAt : t.updated_at;
      out.push({ kind: "thread", key: `t-${t.id}`, at, thread: t });
    }
    for (const g of dmGroups) {
      const name = staffNames.get(g.peer) ?? "Staff";
      if (q && !`${name} ${g.last.body}`.toLowerCase().includes(q)) continue;
      out.push({ kind: "dm", key: `d-${g.peer}`, at: g.last.created_at, peer: g.peer, last: g.last, unread: g.unread });
    }
    return out.sort((a, b) => +new Date(b.at) - +new Date(a.at));
  }, [threads, dmGroups, search, statusFilter, aliases, counselorNames, previews, staffNames]);

  const dmHistory = useMemo(() => {
    if (!activeDm) return [];
    return dms
      .filter(
        (d) =>
          (d.sender_profile_id === me && d.recipient_profile_id === activeDm) ||
          (d.sender_profile_id === activeDm && d.recipient_profile_id === me)
      )
      .sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at));
  }, [dms, activeDm, me]);

  // Clear the sidebar/bell badge for the conversation being viewed. The
  // badge counts unread *notification* rows — opening a chat only marks the
  // message rows read, so without this the count sticks until the inbox is
  // visited. Matched per-conversation via dedupe_key; the DB UPDATE fans out
  // through the realtime channel and clears the badge on every open tab.
  const clearedNotifRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!me) return;
    const list = activeDm ? dmHistory : activeId ? messages : [];
    if (!list.length) return;
    const fresh = list.filter((m) => m.sender_profile_id !== me && !clearedNotifRef.current.has(m.id));
    if (!fresh.length) return;
    fresh.forEach((m) => clearedNotifRef.current.add(m.id));
    const keys = fresh.flatMap((m) => [`chat:${m.id}:dm`, `chat:${m.id}:thread`]);
    void (async () => {
      try {
        const db = createClient();
        const { data } = await db
          .from("notifications")
          .select("id")
          .eq("profile_id", me)
          .eq("type", "chat")
          .eq("is_read", false)
          .in("dedupe_key", keys);
        const ids = ((data ?? []) as { id: string }[]).map((n) => n.id);
        if (!ids.length) return;
        await markNotificationsRead(db, ids);
        patchBoard<NotificationsBoardData>(qc, [...NOTIFICATIONS_BOARD_KEY], (prev) => ({
          ...prev,
          rows: prev.rows.map((n) => (ids.includes(n.id) ? { ...n, is_read: true } : n)),
        }));
      } catch {
        // Badge converges via the realtime resync + inbox fallback.
      }
    })();
  }, [activeDm, activeId, dmHistory, messages, me, qc]);

  const active = threads.find((t) => t.id === activeId) ?? null;
  const activeAlias = active ? (aliases.get(active.student_id)?.alias ?? "Student") : "";
  const activeDisplayName = activeIdentity?.full_name ?? activeAlias;
  // The head is a participant on every student thread (00092) and may reply;
  // a counselor only on threads assigned to them.
  const iAmParticipant =
    !!active &&
    (role === "guidance_head" ||
      (role === "counselor" && active.counselor_id === ownCounselorId));
  // Only the thread's assigned counselor can end it (00104). A null-counselor
  // Guidance Office thread is answered by the head, so the head can close that.
  const canCloseActive =
    !!active &&
    active.status === "open" &&
    ((role === "counselor" && active.counselor_id === ownCounselorId) ||
      (role === "guidance_head" && active.counselor_id === null));

  const closeActiveThread = async () => {
    if (!active || !canCloseActive || closing) return;
    const threadId = active.id;
    setClosing(true);
    try {
      const ok = await closeThread(createClient(), threadId);
      if (!ok) {
        toast.error("Couldn't close this conversation.");
        return;
      }
      setConfirmClose(false);
      patchBoard<ChatBoardData>(qc, [...CHAT_BOARD_KEY], (prev) => ({
        ...prev,
        threads: prev.threads.map((t) =>
          t.id === threadId ? { ...t, status: "closed" } : t
        ),
      }));
      toast.success("Conversation closed.");
    } catch {
      toast.error("Couldn't close this conversation — please try again.");
    } finally {
      setClosing(false);
    }
  };
  const activeDmName = activeDm ? (staffNames.get(activeDm) ?? "Staff") : "";
  // Presence peer: a thread is with the student, a DM is with the staff peer.
  const activePeerProfileId = active
    ? (aliases.get(active.student_id)?.profileId ?? null)
    : activeDm;
  const activePeerOnline = !!activePeerProfileId && onlineProfiles.has(activePeerProfileId);
  const isOnline = (profileId: string | null | undefined) =>
    !!profileId && onlineProfiles.has(profileId);

  // Conversation key shared with the peer for ephemeral typing broadcasts.
  const typingKey = activeId
    ? chatTypingKey("thread", activeId)
    : activeDm && me
      ? chatTypingKey("dm", me, activeDm)
      : null;

  const typingHideRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    setPeerTyping(false);
    if (!me || !typingKey) return;
    const unsub = subscribeChatTyping(createClient(), me, (e) => {
      if (e.key !== typingKey || e.profileId === me) return;
      if (typingHideRef.current) clearTimeout(typingHideRef.current);
      setPeerTyping(e.typing);
      if (e.typing) {
        typingHideRef.current = setTimeout(() => setPeerTyping(false), 4_500);
      }
    });
    return () => {
      unsub();
      if (typingHideRef.current) clearTimeout(typingHideRef.current);
      typingHideRef.current = null;
    };
  }, [me, typingKey]);

  // Throttle outgoing typing pings (at most one per 2s while the draft grows)
  // and always clear the indicator when the box empties or a message sends.
  const typingSentAtRef = useRef(0);
  const changeDraft = (value: string) => {
    setDraft(value);
    if (!me || !typingKey) return;
    const typing = value.trim().length > 0;
    const now = Date.now();
    if (typing && now - typingSentAtRef.current < 2_000) return;
    typingSentAtRef.current = now;
    sendChatTyping(createClient(), me, typingKey, typing);
  };
  const stopTyping = () => {
    if (me && typingKey) sendChatTyping(createClient(), me, typingKey, false);
    typingSentAtRef.current = 0;
  };

  // Identity is per thread and per student choice: fetch it only for the open
  // thread that currently has share_identity on. The RPC also re-checks that
  // the caller is the thread's counselor or the head, so a stale or forged id
  // simply returns nothing.
  useEffect(() => {
    setActiveIdentity(null);
    if (!active?.share_identity) return;
    let alive = true;
    void getThreadIdentity(createClient(), active.id)
      .then((identity) => {
        if (alive) setActiveIdentity(identity);
      })
      .catch(() => {
        if (alive) setActiveIdentity(null);
      });
    return () => {
      alive = false;
    };
  }, [active?.id, active?.share_identity]);

  const needsReply = (t: Thread): boolean => {
    if (t.status !== "open") return false;
    const last = previews.get(t.id);
    if (!last) return true;
    const studentProfile = aliases.get(t.student_id)?.profileId;
    return !!studentProfile && last.sender_profile_id === studentProfile;
  };

  const awaitingCount = threads.filter(needsReply).length;
  const unreadDmCount = dmGroups.reduce((n, g) => n + g.unread, 0);

  const openThread = (id: string) => {
    setActiveDm(null);
    setActiveId(id);
    setShowThreadMobile(true);
  };

  const openDm = (peer: string) => {
    setActiveId(null);
    setMessages([]);
    setActiveDm(peer);
    setShowThreadMobile(true);
    if (me) {
      void markStaffMessagesRead(createClient(), { readerProfileId: me, counterpartProfileId: peer })
        .then(() =>
          patchBoard<ChatBoardData>(qc, [...CHAT_BOARD_KEY], (prev) => ({
            ...prev,
            dms: prev.dms.map((d) =>
              d.sender_profile_id === peer && d.recipient_profile_id === me ? { ...d, is_read: true } : d
            ),
          }))
        )
        .catch(() => {});
    }
  };

  // QA 1.9: chat notices carry /chat?thread=<id> (student → counselor) or
  // /chat?dm=<peer> (staff DM). Open that exact conversation once the board
  // is loaded; the shared hook strips the param and says "no longer
  // available" when the thread/DM is gone or outside this user's scope.
  useDeepLinkFocus({
    param: "thread",
    ids: threads.map((t) => t.id),
    ready: !!board,
    onFound: openThread,
  });
  useDeepLinkFocus({
    param: "dm",
    ids: [
      ...new Set(
        dms
          .flatMap((d) => [d.sender_profile_id, d.recipient_profile_id])
          .concat(contacts.map((c) => c.profileId))
          .filter((id): id is string => !!id && id !== me)
      ),
    ],
    ready: !!board,
    onFound: openDm,
  });

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!me || !activeId || !draft.trim() || sending) return;
    stopTyping();
    // P14: optimistic send — the message renders + composer clears instantly.
    // The client UUID doubles as the idempotency key (service messageId):
    // a retry reuses it, and the realtime echo carries the same id, so the
    // temp row reconciles instead of duplicating. Failure rolls back and
    // restores the draft so no text is lost.
    const body = draft.trim();
    const threadId = activeId;
    const tempId = crypto.randomUUID();
    const optimistic: Msg = {
      id: tempId,
      thread_id: threadId,
      sender_profile_id: me,
      body,
      read_at: null,
      created_at: new Date().toISOString(),
    };
    setMessages((m) => [...m, optimistic]);
    setDraft("");
    setSending(true);
    try {
      const sent = (await sendMessage(createClient(), {
        threadId,
        senderProfileId: me,
        body,
        messageId: tempId,
      })) as Msg;
      setMessages((m) => m.map((x) => (x.id === tempId ? sent : x)));
      // A student thread only has one other party: the student. (Counselors
      // can only post to their own threads; the head to any student thread.)
      const thread = threads.find((t) => t.id === threadId);
      const otherProfile = thread ? aliases.get(thread.student_id)?.profileId : null;
      // Fire-and-forget: composer reset reflects the sent message, not delivery.
      void notifyStaff([otherProfile], {
        type: "chat",
        title: `New message from ${myName}`,
        body: body.length > 140 ? `${body.slice(0, 140)}…` : body,
        link: `/chat?thread=${threadId}`,
        dedupeKey: `chat:${sent.id}:thread`,
        tone: "info",
      });
    } catch {
      setMessages((m) => m.filter((x) => x.id !== tempId));
      setDraft(body);
      toast.error("Couldn't send — please try again.");
    } finally {
      setSending(false);
    }
  };

  const sendDm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!me || !activeDm || !draft.trim() || sending) return;
    stopTyping();
    // P14: optimistic DM — temp row renders instantly, replaced by the
    // server row on success (realtime echo dedupes by id), removed on fail.
    const body = draft.trim();
    const peer = activeDm;
    const tempId = crypto.randomUUID();
    const optimistic: Dm = {
      id: tempId,
      sender_profile_id: me,
      recipient_profile_id: peer,
      body,
      is_read: false,
      created_at: new Date().toISOString(),
    };
    patchBoard<ChatBoardData>(qc, [...CHAT_BOARD_KEY], (prev) =>
      prev.dms.some((x) => x.id === tempId) ? prev : { ...prev, dms: [optimistic, ...prev.dms] }
    );
    setDraft("");
    setSending(true);
    try {
      const sent = (await sendStaffMessage(createClient(), {
        senderProfileId: me,
        recipientProfileId: peer,
        body,
      })) as Dm;
      patchBoard<ChatBoardData>(qc, [...CHAT_BOARD_KEY], (prev) => ({
        ...prev,
        dms: prev.dms.map((x) => (x.id === tempId ? sent : x)),
      }));
      // Fire-and-forget: composer reset reflects the sent message, not delivery.
      void notifyStaff([peer], {
        type: "chat",
        title: `New message from ${myName}`,
        body: body.length > 140 ? `${body.slice(0, 140)}…` : body,
        link: `/chat?dm=${me}`,
        dedupeKey: `chat:${sent.id}:dm`,
        tone: "info",
      });
    } catch {
      patchBoard<ChatBoardData>(qc, [...CHAT_BOARD_KEY], (prev) => ({
        ...prev,
        dms: prev.dms.filter((x) => x.id !== tempId),
      }));
      setDraft(body);
      toast.error("Couldn't send — please try again.");
    } finally {
      setSending(false);
    }
  };

  if (!loading && (!role || !["counselor", "guidance_head", "faculty"].includes(role))) {
    return (
      <div className="space-y-4">
        <h1 className="font-display text-2xl font-bold">Chat</h1>
        <Card><p className="text-sm text-ink-muted">Only counselors, the guidance head, and faculty can open chat.</p></Card>
      </div>
    );
  }

  const showing = active ?? activeDm;

  return (
    <div className="space-y-3 lg:flex lg:h-[calc(100vh-5rem-1.5rem-1rem)] lg:flex-col lg:gap-3 lg:space-y-0 lg:overflow-hidden">
      {/* Hero — role-aware summary so the inbox reads like a workspace, not a list. */}
      <section className="relative shrink-0 overflow-hidden rounded-2xl border border-primary-100 bg-gradient-to-br from-white via-cream to-blue-50 px-5 py-4 shadow-card sm:px-6">
        <div
          aria-hidden
          className="pointer-events-none absolute -right-14 -top-16 h-44 w-44 rounded-full bg-primary-200/40 blur-2xl"
        />
        <div className="relative flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-600 text-white shadow-soft">
              <MessagesSquare className="h-5 w-5" aria-hidden />
            </span>
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-primary-700">
                Guidance office · Messages
              </p>
              <h1 className="mt-0.5 font-display text-2xl font-bold text-ink">Checki chats</h1>
              <p className="mt-1 max-w-[600px] text-[13px] leading-relaxed text-ink-muted">
                {isFaculty
                  ? "Talk to the guidance office about your referrals — replies land right here."
                  : isOffice
                    ? "Every student conversation in one place — read and reply to all of them, or message a counselor directly."
                    : "Reply to students on your threads and coordinate with faculty — everything updates live."}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {isCounselor && awaitingCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-800 ring-1 ring-inset ring-amber-100">
                <Clock className="h-3 w-3" aria-hidden />
                {awaitingCount} awaiting reply
              </span>
            )}
            {unreadDmCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-primary-50 px-2.5 py-1 text-[11px] font-bold text-primary-700 ring-1 ring-inset ring-primary-100">
                <Inbox className="h-3 w-3" aria-hidden />
                {unreadDmCount} unread
              </span>
            )}
          </div>
        </div>
      </section>

      <div className="grid items-start gap-3 lg:min-h-0 lg:flex-1 lg:grid-cols-[340px_minmax(0,1fr)]">
        <ThreadList
          convos={convos}
          loading={loading}
          search={search}
          setSearch={setSearch}
          statusFilter={statusFilter}
          setStatusFilter={setStatusFilter}
          isOffice={isOffice}
          isFaculty={isFaculty}
          isCounselor={isCounselor}
          showThreadMobile={showThreadMobile}
          aliases={aliases}
          previews={previews}
          staffNames={staffNames}
          me={me}
          activeId={activeId}
          activeDm={activeDm}
          openThread={openThread}
          openDm={openDm}
          needsReply={needsReply}
          onNewMessage={openMessenger}
          isOnline={isOnline}
        />

        {/* Conversation */}
        <section
          aria-label={active ? `Chat with ${activeAlias}` : activeDm ? `Direct chat with ${activeDmName}` : "No chat selected"}
          className={`overflow-hidden rounded-2xl border border-ink/10 bg-white shadow-card lg:h-full lg:min-h-0 ${showThreadMobile ? "flex flex-col" : "hidden lg:flex lg:flex-col"}`}
        >
          {!showing ? (
            <div className="flex min-h-[420px] flex-col items-center justify-center bg-gradient-to-b from-white to-cream/40 px-6 py-12 text-center lg:min-h-0 lg:flex-1">
              <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-blue-50 text-primary-600 shadow-sm ring-1 ring-blue-100">
                <MessagesSquare className="h-8 w-8" aria-hidden />
              </span>
              <p className="mt-4 font-display text-lg font-bold text-ink">Pick a conversation</p>
              <p className="mt-1 max-w-[360px] text-sm leading-relaxed text-ink-muted">
                {isFaculty
                  ? "Select a conversation from the list to read and reply. Use + to message a counselor or the guidance head about your referrals."
                  : isOffice
                    ? "Select a student conversation to read and reply. Use + to start a chat with any student or message a counselor directly."
                    : "Select a conversation from the list to read and reply. Use + to message faculty about their referrals. Threads open from student sessions — the amber dot marks ones waiting on a counselor."}
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-ink-soft ring-1 ring-ink/5">
                  <Clock className="h-3 w-3 text-primary-600" aria-hidden /> Live updates
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-ink-soft ring-1 ring-ink/5">
                  <Inbox className="h-3 w-3 text-primary-600" aria-hidden /> Message history saved
                </span>
              </div>
            </div>
          ) : active ? (
            <>
              <div className="flex items-center gap-3 border-b border-ink/10 bg-gradient-to-b from-white to-cream/40 px-3.5 py-3 sm:px-4">
                <button
                  type="button"
                  onClick={() => setShowThreadMobile(false)}
                  aria-label="Back to conversations"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-ink-soft transition hover:bg-white hover:text-ink lg:hidden"
                >
                  <ArrowLeft className="h-5 w-5" aria-hidden />
                </button>
                <span className="relative shrink-0">
                  <span
                    aria-hidden
                    className={`flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br font-display text-sm font-bold text-white shadow-sm ${
                      active.status === "open" ? avatarToneFor(activeDisplayName) : "from-slate-400 to-slate-500"
                    }`}
                  >
                    {initials(activeDisplayName)}
                  </span>
                  <span
                    role="img"
                    aria-label={activePeerOnline ? "Active" : "Offline"}
                    title={activePeerOnline ? "Active" : "Offline"}
                    className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-white ${
                      activePeerOnline ? "bg-emerald-500" : "bg-slate-400"
                    }`}
                  />
                </span>
                <div className="min-w-0 flex-1 leading-tight">
                  <p className="truncate text-[15px] font-bold text-ink">{activeDisplayName}</p>
                  <p
                    className={`truncate text-xs font-medium ${
                      activePeerOnline ? "text-emerald-600" : "text-ink-muted"
                    }`}
                  >
                    {activePeerOnline ? "Active" : "Offline"}
                  </p>
                </div>
                {canCloseActive ? (
                  <button
                    type="button"
                    onClick={() => setConfirmClose(true)}
                    disabled={closing}
                    className="inline-flex h-8 items-center gap-1.5 rounded-full bg-white px-3 text-xs font-bold text-ink-soft ring-1 ring-ink/10 transition hover:text-ink disabled:opacity-50"
                    aria-label="Close this conversation"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden />
                    <span className="hidden sm:inline">{closing ? "Closing…" : "Close chat"}</span>
                  </button>
                ) : null}
                <Badge tone={active.status === "open" ? "success" : "info"}>
                  {active.status === "open" ? "Open" : "Closed"}
                </Badge>
              </div>

              {activeIdentity ? (
                <div className="mx-3.5 mt-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-[12px] sm:mx-4">
                  <p className="font-bold text-emerald-900">Identity shared by this student</p>
                  <p className="mt-0.5 text-emerald-800">
                    {[activeIdentity.student_no, activeIdentity.program, activeIdentity.year_level]
                      .filter(Boolean)
                      .join(" · ") || "No student details on file"}
                  </p>
                  <p className="mt-0.5 text-emerald-700">
                    {[activeIdentity.email, activeIdentity.contact_no].filter(Boolean).join(" · ") ||
                      "No contact details on file"}
                  </p>
                </div>
              ) : null}

              <MessageList
                messages={messages}
                me={me}
                bottomRef={bottomRef}
                showJump={showJump}
                onScroll={onMessagesScroll}
                onJump={jumpToLatest}
                emptyText="No messages yet — say hello first."
                peerLabel={activeDisplayName}
                peerTone={avatarToneFor(activeDisplayName)}
                typing={peerTyping}
                topSlot={
                  hasMoreHistory ? (
                    <button
                      type="button"
                      onClick={loadOlder}
                      disabled={loadingOlder}
                      className="rounded-full bg-white px-4 py-1.5 text-xs font-bold text-ink-soft shadow-sm ring-1 ring-ink/10 transition hover:text-ink disabled:opacity-50"
                    >
                      {loadingOlder ? "Loading…" : "Load older messages"}
                    </button>
                  ) : null
                }
              />

              {iAmParticipant && active.status === "open" ? (
                <Composer
                  draft={draft}
                  onDraftChange={changeDraft}
                  sending={sending}
                  onSubmit={send}
                  placeholder="Reply…"
                  inputLabel="Reply"
                  sendLabel="Send reply"
                />
              ) : (
                <p className="flex items-start gap-2 border-t border-ink/10 bg-cream px-4 py-3 text-[12.5px] leading-relaxed text-ink-muted">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-faint" aria-hidden />
                  <span>
                    {active.status === "closed"
                      ? "This conversation is closed. The student can start a new chat through the Talk to someone now queue or a new session assignment."
                      : "This conversation is read-only for you — only the student, the assigned counselor, and the guidance head can reply."}
                  </span>
                </p>
              )}
            </>
          ) : (
            <>
              <div className="flex items-center gap-3 border-b border-ink/10 bg-gradient-to-b from-white to-cream/40 px-3.5 py-3 sm:px-4">
                <button
                  type="button"
                  onClick={() => setShowThreadMobile(false)}
                  aria-label="Back to conversations"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-ink-soft transition hover:bg-white hover:text-ink lg:hidden"
                >
                  <ArrowLeft className="h-5 w-5" aria-hidden />
                </button>
                <span className="relative shrink-0">
                  <span
                    aria-hidden
                    className={`flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br font-display text-sm font-bold text-white shadow-sm ${avatarToneFor(
                      activeDmName
                    )}`}
                  >
                    {initials(activeDmName)}
                  </span>
                  <span
                    role="img"
                    aria-label={activePeerOnline ? "Active" : "Offline"}
                    title={activePeerOnline ? "Active" : "Offline"}
                    className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-white ${
                      activePeerOnline ? "bg-emerald-500" : "bg-slate-400"
                    }`}
                  />
                </span>
                <div className="min-w-0 flex-1 leading-tight">
                  <p className="truncate text-[15px] font-bold text-ink">{activeDmName}</p>
                  <p
                    className={`truncate text-xs font-medium ${
                      activePeerOnline ? "text-emerald-600" : "text-ink-muted"
                    }`}
                  >
                    {activePeerOnline ? "Active" : "Offline"}
                  </p>
                </div>
                {activePeerOnline && <Badge tone="success">Active</Badge>}
              </div>

              <MessageList
                messages={dmHistory.map((d) => ({
                  ...d,
                  read_at: d.is_read ? d.created_at : null,
                }))}
                me={me}
                bottomRef={bottomRef}
                showJump={showJump}
                onScroll={onMessagesScroll}
                onJump={jumpToLatest}
                peerLabel={activeDmName}
                peerTone={avatarToneFor(activeDmName)}
                typing={peerTyping}
              />

              <Composer
                draft={draft}
                onDraftChange={changeDraft}
                sending={sending}
                onSubmit={sendDm}
                placeholder="Write a message…"
                inputLabel="Write a message"
                sendLabel="Send message"
              />
            </>
          )}
        </section>
      </div>

      <NewMessageModal
        open={msgOpen}
        onClose={() => setMsgOpen(false)}
        counselor={msgCounselor}
        onCounselorChange={setMsgCounselor}
        body={msgBody}
        onBodyChange={setMsgBody}
        busy={msgBusy}
        onSend={sendToCounselor}
        counselorNames={counselorNames}
        openMenuKey={openMenuKey}
        onOpenMenuChange={setOpenMenuKey}
        title={
          isFaculty
            ? "Message the office"
            : isCounselor
              ? "Message faculty"
              : "New message"
        }
        description={
          isFaculty
            ? "Ask about your referrals — a counselor or the head will reply here."
            : isCounselor
              ? "Coordinate with faculty about their referrals — replies land here."
              : "Pick a student to start a private chat, or a counselor to send a staff message."
        }
        options={
          isFaculty || isCounselor
            ? contactOptions
            : isOffice
              ? headOptions
              : undefined
        }
        pickerLabel={
          isFaculty
            ? "Choose who to message"
            : isCounselor
              ? "Choose faculty"
              : "Choose a student or counselor"
        }
        searchable={isOffice}
      />

      {confirmClose && active ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="chat-close-title"
          aria-describedby="chat-close-desc"
        >
          <div
            aria-hidden
            className="absolute inset-0 bg-ink/40 backdrop-blur-[1px]"
            onClick={() => (closing ? undefined : setConfirmClose(false))}
          />
          <div className="relative w-full max-w-sm rounded-xl bg-white p-6 shadow-card">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                <Check className="h-4 w-4" aria-hidden />
              </span>
              <div className="min-w-0">
                <h2 id="chat-close-title" className="font-display text-lg font-bold text-ink">
                  Close this conversation?
                </h2>
                <p id="chat-close-desc" className="mt-1 text-sm leading-relaxed text-ink-muted">
                  The student will see it as closed and won&apos;t be able to reply here. They can
                  start a new chat through the queue or a new session assignment.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfirmClose(false)}
                disabled={closing}
                aria-label="Close"
                className="ml-auto inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-ink-faint transition hover:bg-cream hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={closing}
                onClick={() => setConfirmClose(false)}
                autoFocus
              >
                Keep open
              </Button>
              <Button
                size="sm"
                variant="danger"
                loading={closing}
                onClick={() => void closeActiveThread()}
              >
                Close chat
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

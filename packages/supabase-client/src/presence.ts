import type { TypedSupabaseClient } from "./config";

/**
 * Shared Realtime presence channel. Web and mobile must join the same topic so
 * a counselor on the web portal can see a student who has the mobile app open
 * (and vice versa). The same channel carries ephemeral "typing" broadcasts so
 * neither receipts nor typing need extra infrastructure.
 *
 * Payloads are IDs only: profile ids, conversation keys, and booleans. Nothing
 * is written to Postgres and no names, aliases, message bodies, or clinical
 * content ever cross this channel.
 */
export const CHAT_PRESENCE_TOPIC = "chat-presence";

export type ChatTypingEvent = {
  profileId: string;
  key: string;
  typing: boolean;
};

type PresenceListener = (online: Set<string>) => void;
type TypingListener = (event: ChatTypingEvent) => void;

type PresenceEntry = {
  client: TypedSupabaseClient;
  profileId: string;
  channel: ReturnType<TypedSupabaseClient["channel"]>;
  listeners: Set<PresenceListener>;
  typingListeners: Set<TypingListener>;
  idleTimer: ReturnType<typeof setTimeout> | null;
};

let entry: PresenceEntry | null = null;
/** Serialises channel creation/removal so a topic is never reused mid-teardown. */
let teardown: Promise<void> = Promise.resolve();

function onlineIds(channel: PresenceEntry["channel"]): Set<string> {
  // Presence keys are the profile ids we pass as `presence.key`, so the key
  // set IS the online roster. Meta payloads stay optional.
  return new Set(Object.keys(channel.presenceState()));
}

function emitPresence(e: PresenceEntry) {
  const ids = onlineIds(e.channel);
  for (const listener of e.listeners) listener(new Set(ids));
}

function isEmpty(e: PresenceEntry) {
  return e.listeners.size === 0 && e.typingListeners.size === 0;
}

async function stopEntry(e: PresenceEntry) {
  if (e.idleTimer) {
    clearTimeout(e.idleTimer);
    e.idleTimer = null;
  }
  if (entry === e) entry = null;
  const channel = e.channel;
  const previous = teardown;
  teardown = previous
    .catch(() => undefined)
    .then(() => e.client.removeChannel(channel) as Promise<unknown>)
    .then(() => undefined)
    .catch(() => undefined);
  await teardown;
}

function scheduleIdleTeardown(e: PresenceEntry) {
  if (e.idleTimer) clearTimeout(e.idleTimer);
  // React StrictMode mounts → cleans up → mounts again in the same tick. A
  // short grace period lets the second mount reuse the live channel instead
  // of racing removeChannel() (which makes `channel.on()` throw once joined).
  e.idleTimer = setTimeout(() => {
    e.idleTimer = null;
    if (entry === e && isEmpty(e)) void stopEntry(e);
  }, 1_500);
}

function createEntry(client: TypedSupabaseClient, profileId: string): PresenceEntry {
  const channel = client.channel(CHAT_PRESENCE_TOPIC, {
    config: { presence: { key: profileId } },
  });
  const created: PresenceEntry = {
    client,
    profileId,
    channel,
    listeners: new Set(),
    typingListeners: new Set(),
    idleTimer: null,
  };

  const emitHere = () => emitPresence(created);
  channel
    .on("presence", { event: "sync" }, emitHere)
    .on("presence", { event: "join" }, emitHere)
    .on("presence", { event: "leave" }, emitHere)
    .on("broadcast", { event: "typing" }, (message) => {
      const payload = message.payload as Partial<ChatTypingEvent> | null;
      if (!payload?.profileId || !payload.key) return;
      const event: ChatTypingEvent = {
        profileId: payload.profileId,
        key: payload.key,
        typing: payload.typing !== false,
      };
      for (const listener of created.typingListeners) listener(event);
    })
    .subscribe((status) => {
      if (status === "SUBSCRIBED") {
        // The payload keeps a timestamp for debuggability; membership is the
        // presence key (profile id), not this object.
        void channel.track({
          profile_id: profileId,
          online_at: new Date().toISOString(),
        });
      }
    });

  return created;
}

/**
 * Attach a subscriber to the single shared channel, creating or reusing it as
 * needed. Cleanup detaches the subscriber, then schedules teardown once nobody
 * is listening. Safe under React StrictMode double-invocation.
 */
function attach(
  client: TypedSupabaseClient,
  profileId: string,
  bind: (e: PresenceEntry) => () => void
): () => void {
  let disposed = false;
  let detach: (() => void) | null = null;

  const bindNow = (e: PresenceEntry) => {
    if (disposed) return;
    if (e.idleTimer) {
      clearTimeout(e.idleTimer);
      e.idleTimer = null;
    }
    detach = bind(e);
  };

  const live = entry;
  if (live && live.client === client && live.profileId === profileId) {
    bindNow(live);
  } else {
    if (live) void stopEntry(live);
    void teardown.then(() => {
      if (disposed) return;
      try {
        let current = entry;
        if (!current || current.client !== client || current.profileId !== profileId) {
          current = createEntry(client, profileId);
          entry = current;
        }
        bindNow(current);
      } catch {
        // A hot-reloaded module can inherit an already-joined channel from the
        // previous module instance; presence is best-effort and must never
        // break the chat screen (a full reload restores it).
      }
    });
  }

  return () => {
    disposed = true;
    if (detach) detach();
  };
}

/** Join the shared presence channel and report who is online. */
export function subscribeChatPresence(
  client: TypedSupabaseClient,
  profileId: string,
  listener: PresenceListener
): () => void {
  return attach(client, profileId, (e) => {
    e.listeners.add(listener);
    listener(onlineIds(e.channel));
    return () => {
      e.listeners.delete(listener);
      if (isEmpty(e)) scheduleIdleTeardown(e);
    };
  });
}

/**
 * Listen for ephemeral typing broadcasts on the same channel. Callers filter
 * by conversation key and ignore their own profile id.
 */
export function subscribeChatTyping(
  client: TypedSupabaseClient,
  profileId: string,
  listener: TypingListener
): () => void {
  return attach(client, profileId, (e) => {
    e.typingListeners.add(listener);
    return () => {
      e.typingListeners.delete(listener);
      if (isEmpty(e)) scheduleIdleTeardown(e);
    };
  });
}

/** Broadcast a typing state change for one conversation. Best-effort. */
export function sendChatTyping(
  client: TypedSupabaseClient,
  profileId: string,
  key: string,
  typing: boolean
) {
  const e = entry;
  if (!e || e.client !== client || e.profileId !== profileId) return;
  void Promise.resolve(
    e.channel.send({
      type: "broadcast",
      event: "typing",
      payload: { profileId, key, typing },
    })
  ).catch(() => undefined);
}

/**
 * Stable per-conversation key shared by both participants. Student threads key
 * off the thread id; staff DMs key off the sorted profile pair so sender and
 * recipient derive the same string.
 */
export function chatTypingKey(kind: "thread", id: string): string;
export function chatTypingKey(kind: "dm", a: string, b: string): string;
export function chatTypingKey(kind: "thread" | "dm", a: string, b?: string): string {
  if (kind === "thread") return `t:${a}`;
  return `d:${[a, b ?? ""].sort().join(":")}`;
}

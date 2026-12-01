"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";

export type NotificationSoundKind = "important" | "routine" | "emergency";

type SoundContextValue = {
  /** D10 default: sound on. Persisted per user in profiles (00085). */
  enabled: boolean;
  toggle: () => Promise<void>;
  /** Play a short synthesized tone; a no-op while muted or unprimed. */
  play: (kind: NotificationSoundKind) => void;
};

const NotificationSoundContext = createContext<SoundContextValue>({
  enabled: true,
  toggle: async () => {},
  play: () => {},
});

export function useNotificationSound(): SoundContextValue {
  return useContext(NotificationSoundContext);
}

/** Per-browser cache only — the profile column is the source of truth. */
const STORAGE_KEY = "chekie-notification-sound";

function cache(value: boolean) {
  try {
    localStorage.setItem(STORAGE_KEY, value ? "on" : "off");
  } catch {
    // Private mode / storage disabled — the DB value still applies next load.
  }
}

type Tone = { frequency: number; at: number; duration: number };

/** Synthesized fallback kinds — the emergency alert plays `public/emer.mp3`. */
type SynthKind = Exclude<NotificationSoundKind, "emergency">;

/** Dedicated break-glass alert, noticeably more urgent than the soft tones. */
const EMERGENCY_SRC = "/emer.mp3";

/**
 * Two very short sine tones at moderate gain (soft, but clearly audible):
 *   important — a gentle two-note rise (G5 → B5)
 *   routine   — a single soft E5
 * Synthesized locally, so no audio file, no content, and nothing to leak.
 */
const TONES: Record<SynthKind, Tone[]> = {
  important: [
    { frequency: 783.99, at: 0, duration: 0.1 },
    { frequency: 987.77, at: 0.12, duration: 0.14 },
  ],
  routine: [{ frequency: 659.25, at: 0, duration: 0.11 }],
};

const VOLUME = 0.18;

/** Emergency clip gain — louder than the synth tones, but not blaring. */
const EMERGENCY_GAIN = 0.9;

function emit(ctx: AudioContext, kind: SynthKind) {
  const now = ctx.currentTime;
  for (const tone of TONES[kind]) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(tone.frequency, now + tone.at);
    gain.gain.setValueAtTime(0.0001, now + tone.at);
    gain.gain.linearRampToValueAtTime(VOLUME, now + tone.at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + tone.at + tone.duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + tone.at);
    osc.stop(now + tone.at + tone.duration + 0.02);
  }
}

/**
 * App-wide notification sound (QA 1.8). Mounted once above RealtimeProvider so
 * the provider can play exactly one tone per incoming notification — never one
 * per listener or per tab subscription.
 *
 * Browsers keep an AudioContext suspended until the user interacts with the
 * page, so the context is created and resumed on the first pointerdown or
 * keypress. Until then `play()` is a silent no-op and the existing toast +
 * tab-title flash remain the fallback.
 */
export function NotificationSoundProvider({ children }: { children: ReactNode }) {
  const [enabled, setEnabled] = useState(true);
  const ctxRef = useRef<AudioContext | null>(null);
  // Decoded emergency clip. Playing it through the same AudioContext that
  // plays the synth tones avoids HTMLMediaElement autoplay restrictions —
  // the context is already resumed by the first user interaction.
  const emergencyBufferRef = useRef<AudioBuffer | null>(null);
  const uidRef = useRef<string | null>(null);
  const enabledRef = useRef(true);
  enabledRef.current = enabled;

  const ensureContext = useCallback((): AudioContext | null => {
    if (typeof window === "undefined") return null;
    if (!ctxRef.current) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        ctxRef.current = new Ctor();
      } catch {
        return null;
      }
    }
    if (ctxRef.current.state === "suspended") {
      void ctxRef.current.resume().catch(() => {});
    }
    return ctxRef.current;
  }, []);

  const play = useCallback(
    (kind: NotificationSoundKind) => {
      if (!enabledRef.current) return;

      // Break-glass gets its own, deliberately louder alert: the clip decodes
      // once and plays through the same AudioContext as the tones, so the
      // browser's HTMLMediaElement autoplay rules can't silence it. If the
      // clip is somehow still unavailable, fall back to the urgent tone.
      if (kind === "emergency") {
        const ctx = ensureContext();
        const buffer = emergencyBufferRef.current;
        if (ctx && buffer) {
          try {
            const source = ctx.createBufferSource();
            const gain = ctx.createGain();
            source.buffer = buffer;
            gain.gain.value = EMERGENCY_GAIN;
            source.connect(gain);
            gain.connect(ctx.destination);
            source.start();
            return;
          } catch {
            // Fall through to the synth tone below.
          }
        }
        if (ctx && ctx.state === "running") {
          try {
            emit(ctx, "important");
          } catch {
            // Audio device unavailable — the toast still delivered it.
          }
        }
        return;
      }

      const ctx = ensureContext();
      if (!ctx || ctx.state !== "running") return;
      try {
        emit(ctx, kind);
      } catch {
        // Audio device unavailable — the toast/title still delivered the alert.
      }
    },
    [ensureContext]
  );

  const loadPreference = useCallback(async (uid: string) => {
    const supabase = createClient();
    const { data, error } = await supabase
      .from("profiles")
      .select("notification_sound_enabled")
      .eq("id", uid)
      .maybeSingle();
    if (error || !data) return;
    const next =
      (data as { notification_sound_enabled?: boolean | null }).notification_sound_enabled !== false;
    setEnabled(next);
    cache(next);
  }, []);

  // Hydrate the cached value immediately, then reconcile with the profile row
  // (and re-read it whenever a different user signs in on this browser).
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw === "off") setEnabled(false);
      else if (raw === "on") setEnabled(true);
    } catch {
      // Cache unavailable — default stays on.
    }

    let alive = true;
    const supabase = createClient();
    void supabase.auth.getUser().then(({ data: { user } }) => {
      if (!alive) return;
      uidRef.current = user?.id ?? null;
      if (user) void loadPreference(user.id);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (!alive) return;
      uidRef.current = session?.user?.id ?? null;
      if (event === "SIGNED_IN" && session?.user) void loadPreference(session.user.id);
      if (event === "SIGNED_OUT") {
        setEnabled(true);
        cache(true);
      }
    });

    return () => {
      alive = false;
      subscription.unsubscribe();
    };
  }, [loadPreference]);

  // Fetch and decode the emergency clip once. An OfflineAudioContext can
  // decode without a user gesture, so the buffer is ready before the first
  // break-glass event arrives.
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(EMERGENCY_SRC, { cache: "force-cache" });
        if (!res.ok) return;
        const bytes = await res.arrayBuffer();
        const Ctor =
          window.OfflineAudioContext ??
          (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
            .webkitOfflineAudioContext;
        if (!Ctor) return;
        const offline = new Ctor(1, 1, 44100);
        const decoded = await offline.decodeAudioData(bytes);
        if (!cancelled) emergencyBufferRef.current = decoded;
      } catch {
        // Missing/unsupported clip — the urgent synth tone still alerts.
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  // Prime the audio context on the first real interaction (browser policy).
  useEffect(() => {
    const prime = () => {
      ensureContext();
    };
    window.addEventListener("pointerdown", prime, { capture: true, once: true });
    window.addEventListener("keydown", prime, { capture: true, once: true });
    return () => {
      window.removeEventListener("pointerdown", prime, { capture: true });
      window.removeEventListener("keydown", prime, { capture: true });
    };
  }, [ensureContext]);

  useEffect(() => {
    return () => {
      void ctxRef.current?.close().catch(() => {});
      ctxRef.current = null;
    };
  }, []);

  const toggle = useCallback(async () => {
    const next = !enabledRef.current;
    setEnabled(next);
    cache(next);
    const uid = uidRef.current;
    if (!uid) return;
    const { error } = await createClient()
      .from("profiles")
      .update({ notification_sound_enabled: next })
      .eq("id", uid);
    if (error) {
      setEnabled(!next);
      cache(!next);
      toast.error("Couldn't save the sound setting — please try again.");
    }
  }, []);

  return (
    <NotificationSoundContext.Provider value={{ enabled, toggle, play }}>
      {children}
    </NotificationSoundContext.Provider>
  );
}

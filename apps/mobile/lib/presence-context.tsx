import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { getSupabase } from '@/lib/supabase/client';
import { subscribeChatPresence } from '@dorsu/supabase-client';

type PresenceValue = {
  /** Profile ids currently connected to the shared chat presence channel. */
  onlineProfiles: Set<string>;
  isOnline: (profileId: string | null | undefined) => boolean;
};

const PresenceContext = createContext<PresenceValue>({
  onlineProfiles: new Set(),
  isOnline: () => false,
});

/**
 * One shared presence channel per signed-in student session, mounted at the
 * app root so "active now" means the app is open — not just the chat screen.
 * The channel carries profile ids only; names and messages never cross it.
 */
export function PresenceProvider({ children }: { children: ReactNode }) {
  const [onlineProfiles, setOnlineProfiles] = useState<Set<string>>(new Set());
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    const supabase = getSupabase();
    let unsubscribe: (() => void) | null = null;
    let currentUid: string | null = null;

    const start = (uid: string) => {
      if (!aliveRef.current || currentUid === uid) return;
      currentUid = uid;
      unsubscribe?.();
      unsubscribe = subscribeChatPresence(supabase, uid, (online) => {
        if (aliveRef.current) setOnlineProfiles(online);
      });
    };

    const stop = () => {
      currentUid = null;
      unsubscribe?.();
      unsubscribe = null;
      if (aliveRef.current) setOnlineProfiles(new Set());
    };

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (!aliveRef.current) return;
      if (event === 'SIGNED_OUT' || !session?.user) stop();
      else start(session.user.id);
    });

    supabase.auth
      .getUser()
      .then(({ data: { user } }) => {
        if (aliveRef.current && user) start(user.id);
      })
      .catch(() => undefined);

    return () => {
      aliveRef.current = false;
      subscription.unsubscribe();
      unsubscribe?.();
    };
  }, []);

  const isOnline = useCallback(
    (profileId: string | null | undefined) =>
      !!profileId && onlineProfiles.has(profileId),
    [onlineProfiles],
  );

  const value = useMemo(
    () => ({ onlineProfiles, isOnline }),
    [onlineProfiles, isOnline],
  );

  return <PresenceContext.Provider value={value}>{children}</PresenceContext.Provider>;
}

export function usePresence(): PresenceValue {
  return useContext(PresenceContext);
}

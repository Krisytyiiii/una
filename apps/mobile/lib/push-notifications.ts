import Constants from 'expo-constants';
import { requireOptionalNativeModule } from 'expo';
import type { NotificationResponse } from 'expo-notifications';
import { Platform } from 'react-native';
import type { TypedSupabaseClient } from '@dorsu/supabase-client';

/**
 * Expo push registration.
 *
 * The token is stored per device in `device_tokens` through the
 * `register_device_token` RPC (00097), which reassigns a phone that switches
 * accounts and keeps the row scoped to the signed-in student. Registration is
 * best-effort: a denied permission, Expo Go, a simulator, or an offline device
 * must never block sign-in or the rest of the app.
 *
 * `expo-notifications` v58 evaluates an Android-only
 * `ExpoTopicSubscriptionModule` at import time. A dev client or Expo Go built
 * before that module was linked would otherwise throw during the very first
 * import and take the whole router down with it. Load it lazily and treat a
 * missing native module as "push unavailable" instead.
 */

type NotificationsModule = typeof import('expo-notifications');

let loaded: NotificationsModule | null | undefined;
let currentToken: string | null = null;
let handlerInstalled = false;

/**
 * Expo Go on Android has no remote push since SDK 53, and the
 * `expo-notifications` copy inside Expo Go throws *while its module graph
 * evaluates* `TopicSubscriptionModule.android`. That throw happens during
 * Metro's module factory, before any `try/catch` around `require` can observe
 * it, so the package must never be required there at all.
 */
function isAndroidExpoGo(): boolean {
  if (Platform.OS !== 'android') return false;
  // `appOwnership` is 'expo' inside Expo Go; null/'standalone' everywhere else.
  return Constants.appOwnership === 'expo';
}

/** Whether this binary registers the Android topic-subscription module. */
function hasTopicModule(): boolean {
  try {
    return requireOptionalNativeModule('ExpoTopicSubscriptionModule') != null;
  } catch {
    return false;
  }
}

/** Native push module, or null when this binary does not include it. */
function notifications(): NotificationsModule | null {
  if (loaded !== undefined) return loaded;

  // Expo Go: never touch the package (see isAndroidExpoGo).
  if (isAndroidExpoGo()) {
    loaded = null;
    return loaded;
  }

  // A dev/standalone build can still predate `expo-notifications` being
  // linked. Probe the native module first so the require is skipped there too.
  if (Platform.OS === 'android' && !hasTopicModule()) {
    loaded = null;
    return loaded;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    loaded = require('expo-notifications') as NotificationsModule;
  } catch {
    loaded = null;
  }
  return loaded;
}

/** Whether this build can receive remote push at all. */
export function pushSupported(): boolean {
  return notifications() !== null;
}

/** Foreground presentation. Background notifications are drawn by the OS. */
export function installPushHandler(): void {
  if (handlerInstalled) return;
  const Notifications = notifications();
  if (!Notifications) return;
  handlerInstalled = true;
  try {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
  } catch {
    handlerInstalled = false;
  }
}

/**
 * Subscribe to notification taps. Returns null when push is unavailable, so
 * callers can keep the in-app notification path alive without special cases.
 */
export function addPushResponseListener(
  handler: (response: NotificationResponse) => void,
): { remove: () => void } | null {
  const Notifications = notifications();
  if (!Notifications) return null;
  try {
    return Notifications.addNotificationResponseReceivedListener(handler);
  } catch {
    return null;
  }
}

/** Cold-start tap response, if the OS launched us from a notification. */
export async function getLastPushResponse(): Promise<NotificationResponse | null> {
  const Notifications = notifications();
  if (!Notifications) return null;
  try {
    return await Notifications.getLastNotificationResponseAsync();
  } catch {
    return null;
  }
}

/** Clear the stored cold-start response once it has been routed. */
export function clearLastPushResponse(): void {
  const Notifications = notifications();
  if (!Notifications) return;
  try {
    Notifications.clearLastNotificationResponse();
  } catch {
    // Best-effort; the next cold start simply replays the same deep link.
  }
}

function projectId(): string | undefined {
  const extra = Constants.expoConfig?.extra as
    | { eas?: { projectId?: string } }
    | undefined;
  return Constants.easConfig?.projectId ?? extra?.eas?.projectId;
}

async function ensureAndroidChannel(Notifications: NotificationsModule): Promise<void> {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync('default', {
    name: 'General',
    importance: Notifications.AndroidImportance.HIGH,
    sound: 'default',
    vibrationPattern: [0, 250, 250, 250],
    lightColor: '#2563B8',
  });
}

export async function registerPushDevice(supabase: TypedSupabaseClient): Promise<void> {
  // Remote push is a native feature; the web target, simulators without a
  // project id, and builds missing the native module simply skip it.
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return;

  try {
    installPushHandler();
    const Notifications = notifications();
    if (!Notifications) return;

    const existing = await Notifications.getPermissionsAsync();
    let status = existing.status;
    if (status !== 'granted') {
      status = (await Notifications.requestPermissionsAsync()).status;
    }
    if (status !== 'granted') return;

    await ensureAndroidChannel(Notifications);

    const id = projectId();
    if (!id) return;

    const token = (await Notifications.getExpoPushTokenAsync({ projectId: id })).data;
    currentToken = token;

    const { error } = await supabase.rpc('register_device_token', {
      p_token: token,
      p_platform: Platform.OS,
      p_label: Constants.deviceName ?? null,
    });
    // Never surface token/provider details to the student.
    if (error) currentToken = null;
  } catch {
    // Push is additive; in-app notifications keep working without it.
  }
}

/** Remove this device from the signed-out account. */
export async function unregisterPushDevice(supabase: TypedSupabaseClient): Promise<void> {
  const token = currentToken;
  currentToken = null;
  if (!token) return;
  try {
    await supabase.rpc('unregister_device_token', { p_token: token });
  } catch {
    // The token is also reassigned on the next successful registration.
  }
}

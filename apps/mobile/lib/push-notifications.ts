import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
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
 */

let currentToken: string | null = null;
let handlerInstalled = false;

/** Foreground presentation. Background notifications are drawn by the OS. */
export function installPushHandler(): void {
  if (handlerInstalled) return;
  handlerInstalled = true;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

function projectId(): string | undefined {
  const extra = Constants.expoConfig?.extra as
    | { eas?: { projectId?: string } }
    | undefined;
  return Constants.easConfig?.projectId ?? extra?.eas?.projectId;
}

async function ensureAndroidChannel(): Promise<void> {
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
  // Remote push is a native feature; the web target and simulators without a
  // project id simply skip it.
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return;

  try {
    installPushHandler();

    const existing = await Notifications.getPermissionsAsync();
    let status = existing.status;
    if (status !== 'granted') {
      status = (await Notifications.requestPermissionsAsync()).status;
    }
    if (status !== 'granted') return;

    await ensureAndroidChannel();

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

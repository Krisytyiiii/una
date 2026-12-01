/**
 * Where an in-app notification (or a push tap) should land. Links are written
 * by the DB triggers (00086) and only ever contain routes + IDs.
 */
export function notificationDestination(link: string | null | undefined): string | null {
  if (!link) return null;
  if (link.startsWith('/chat')) return '/chat';
  if (link.startsWith('/appointments')) return '/(tabs)/sessions';
  if (link.startsWith('/announcements')) return '/announcements';
  if (link.startsWith('/check-in')) return '/check-in';
  return null;
}

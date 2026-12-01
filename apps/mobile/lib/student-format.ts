/**
 * Formatting helpers shared by student signup and the profile editor. Kept in
 * one place so both screens accept the same input shapes.
 */

/** Digits only, auto-formatted as YYYY-MM-DD. */
export function formatBirthdateInput(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 4) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
}

/**
 * Mobile number entry. Accepts 09XXXXXXXXX and the +63 form; everything else
 * is stripped so the field can only ever hold a valid-looking number.
 */
export function formatContactInput(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.startsWith('63')) return `+${digits.slice(0, 12)}`;
  if (digits.startsWith('9')) return `0${digits.slice(0, 10)}`;
  return digits.slice(0, 11);
}

/** Whole years between the birthdate and today. */
export function ageFromBirthdate(birthdate: string | null | undefined): number | null {
  if (!birthdate) return null;
  const [year, month, day] = birthdate.slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return null;
  const today = new Date();
  let age = today.getFullYear() - year;
  const beforeBirthday =
    today.getMonth() + 1 < month ||
    (today.getMonth() + 1 === month && today.getDate() < day);
  if (beforeBirthday) age -= 1;
  return age >= 0 ? age : null;
}

/** "March 14, 2005" for display; falls back to the raw value. */
export function formatBirthdateDisplay(birthdate: string | null | undefined): string {
  if (!birthdate) return '';
  const date = new Date(`${birthdate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return birthdate;
  return date.toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export const DEFAULT_APP_NAME = '牙牙消息';
export const MAX_CUSTOM_APP_NAME_LENGTH = 20;

/**
 * Normalizes a user-configured in-app brand name, returning an empty string when unset.
 */
export function sanitizeCustomAppName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.slice(0, MAX_CUSTOM_APP_NAME_LENGTH);
}

/**
 * Resolves the display name shown inside user-facing app headers.
 */
export function resolveCustomAppName(raw: unknown, fallback: string): string {
  return sanitizeCustomAppName(raw) || fallback;
}

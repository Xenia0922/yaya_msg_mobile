import type { DownloadItem } from '../services/downloads';

export type DownloadCategoryKey = 'replay' | 'onmic' | 'video' | 'image' | 'other';

export const DOWNLOAD_CATEGORY_ORDER: readonly DownloadCategoryKey[] = [
  'replay',
  'onmic',
  'video',
  'image',
  'other',
];

export function isOnMicDownloadItem(item: Pick<DownloadItem, 'id' | 'type' | 'url'>): boolean {
  return (
    item.type === 'audio' ||
    String(item.id || '').startsWith('onmic-') ||
    String(item.url || '').startsWith('onmic://')
  );
}

export function downloadCategoryOfItem(
  item: Pick<DownloadItem, 'id' | 'type' | 'url'>,
): DownloadCategoryKey {
  if (item.type === 'replay') return 'replay';
  if (isOnMicDownloadItem(item)) return 'onmic';
  if (item.type === 'video') return 'video';
  if (item.type === 'image') return 'image';
  return 'other';
}

export function pickDefaultDownloadCategory(
  items: Array<Pick<DownloadItem, 'id' | 'type' | 'url'>>,
): DownloadCategoryKey {
  if (!items.length) return 'replay';
  const present = new Set(items.map(downloadCategoryOfItem));
  return DOWNLOAD_CATEGORY_ORDER.find((key) => present.has(key)) ?? 'replay';
}

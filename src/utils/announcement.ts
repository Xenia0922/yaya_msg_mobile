export interface AnnouncementPayload {
  show?: boolean;
  id?: string | number;
  noticeId?: string | number;
  version?: string | number;
  header?: string;
  title?: string;
  fullContent?: string;
  imageUrl?: string;
  link?: string;
  linkLabel?: string;
  tone?: string;
  maxShows?: number | string;
  force?: boolean | string;
  priority?: string;
  minVersion?: string;
  maxVersion?: string;
  startAt?: string;
  endAt?: string;
  updatedAt?: string;
}

export interface AnnouncementModalData {
  id: string;
  title: string;
  header: string;
  content: string;
  imageUrl: string;
  link: string;
  linkLabel: string;
  tone: 'info' | 'warning';
  maxShows: number;
  force: boolean;
  minVersion: string;
  maxVersion: string;
  updatedAt: string;
}

export interface AnnouncementDecision {
  shouldShow: boolean;
  seenKey: string;
  maxShows: number;
  shownCount: number;
}

export interface AnnouncementSeenState {
  seenIds: string[];
  seenCounts: Record<string, number>;
}

const VERSION_RE = /^\d+(\.\d+){0,3}$/;
const NOTICE_DEVICE_ID_RE = /^[A-Za-z0-9._-]{8,64}$/;
const NOTICE_ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

export const NOTICE_DEVICE_ID_KEY = '@yaya_notice_device_id';

export function isValidNoticeDeviceId(raw: unknown): raw is string {
  return typeof raw === 'string' && NOTICE_DEVICE_ID_RE.test(raw.trim());
}

/** 生成匿名安装级随机标识（仅用于公告心跳同设备去重，不含任何硬件或账号信息）。 */
export function generateNoticeDeviceId(): string {
  const bytes = new Uint8Array(16);
  const cryptoObj = (globalThis as { crypto?: { getRandomValues?: (arr: Uint8Array) => void } })
    .crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let body = '';
  for (let i = 0; i < bytes.length; i += 1) {
    body += NOTICE_ID_ALPHABET[bytes[i] % NOTICE_ID_ALPHABET.length];
  }
  return `y_${body}`;
}

export async function readNoticeDeviceId(storage: {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}): Promise<string> {
  try {
    const stored = await storage.getItem(NOTICE_DEVICE_ID_KEY);
    if (isValidNoticeDeviceId(stored)) return stored.trim();
    const fresh = generateNoticeDeviceId();
    await storage.setItem(NOTICE_DEVICE_ID_KEY, fresh).catch(() => {});
    return fresh;
  } catch {
    // 读取失败时保留原有标识，当前公告请求可不带标识，下次再读。
    return '';
  }
}

function parseNumericVersion(raw: string): number[] | null {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^v/i, '')
    .split(/[+\-]/)[0]
    .trim();
  if (!cleaned || !VERSION_RE.test(cleaned)) return null;
  return cleaned.split('.').map((seg) => Number(seg));
}

/**
 * 安全的数字点分版本号比较：
 * - 返回 1 表示 a > b，-1 表示 a < b，0 表示相等或任一无法解析时视为不限制
 * - 兼容 v 前缀及短版本（如 2.13 === 2.13.0）
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseNumericVersion(a);
  const pb = parseNumericVersion(b);
  if (!pa || !pb) return 0;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

export function resolveAnnouncementId(notice: AnnouncementPayload | null | undefined): string {
  if (!notice || typeof notice !== 'object') return '';
  return String(notice.id || notice.noticeId || notice.version || '').trim();
}

export function buildAnnouncementSeenKey(notice: AnnouncementPayload | null | undefined): string {
  const id = resolveAnnouncementId(notice);
  if (!id) return '';
  const updatedAt = String(notice?.updatedAt || '').trim();
  return updatedAt ? `${id}@${updatedAt}` : id;
}

/**
 * 解析公告展示次数上限：
 * - 0：每次启动都展示（等价于 force: true / priority: 'urgent'）
 * - 1..99：每台设备累计最多展示 N 次
 * - 缺省：1 次
 */
export function resolveMaxShows(notice: AnnouncementPayload | null | undefined): number {
  if (!notice || typeof notice !== 'object') return 1;
  const legacyForce =
    notice.force === true || notice.force === 'true' || notice.priority === 'urgent';
  const raw = notice.maxShows;
  if (raw !== undefined && raw !== null && raw !== '') {
    const n = Number(raw);
    if (Number.isFinite(n)) {
      const intVal = Math.floor(n);
      if (intVal <= 0) return 0;
      return Math.min(99, intVal);
    }
  }
  return legacyForce ? 0 : 1;
}

export function sanitizeHttpUrl(raw: string | undefined | null): string {
  const val = String(raw || '').trim();
  if (!val) return '';
  return /^https?:\/\/\S+$/i.test(val) ? val : '';
}

function normalizeAnnouncementText(raw: string | undefined | null): string {
  return String(raw || '')
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
}

function parseTimestampMs(raw: string | undefined | null): number | null {
  const val = String(raw || '').trim();
  if (!val) return null;
  const parsed = Date.parse(val);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 解析本地持久化记录，自动将旧版 seenIds 数组迁移至 seenCounts。 */
export function parseAnnouncementSeenStorage(
  raw: string | null | undefined,
): AnnouncementSeenState {
  const empty: AnnouncementSeenState = { seenIds: [], seenCounts: {} };
  if (!raw) return empty;
  try {
    const parsed: unknown = JSON.parse(raw);
    const seenIds: string[] = [];
    const seenCounts: Record<string, number> = {};
    const addLegacyId = (idRaw: unknown) => {
      const id = String(idRaw || '').trim();
      if (!id) return;
      if (!seenIds.includes(id)) seenIds.push(id);
      seenCounts[id] = Math.max(seenCounts[id] || 0, 1);
    };
    if (Array.isArray(parsed)) {
      for (const item of parsed) addLegacyId(item);
      return { seenIds, seenCounts };
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as { seenIds?: unknown; seenCounts?: unknown };
      if (Array.isArray(obj.seenIds)) {
        for (const item of obj.seenIds) addLegacyId(item);
      }
      if (obj.seenCounts && typeof obj.seenCounts === 'object' && !Array.isArray(obj.seenCounts)) {
        for (const [key, val] of Object.entries(obj.seenCounts as Record<string, unknown>)) {
          const cleanKey = String(key || '').trim();
          const n = Number(val);
          if (!cleanKey || !Number.isFinite(n)) continue;
          const count = Math.floor(n);
          if (count <= 0) continue;
          seenCounts[cleanKey] = Math.max(seenCounts[cleanKey] || 0, count);
          if (!seenIds.includes(cleanKey)) seenIds.push(cleanKey);
        }
      }
      return { seenIds, seenCounts };
    }
    return empty;
  } catch {
    return empty;
  }
}

export function evaluateAnnouncement(
  notice: AnnouncementPayload | null | undefined,
  context: {
    appVersion: string;
    seenCounts?: Record<string, number>;
    seenIds?: string[];
    nowMs?: number;
  },
): AnnouncementDecision {
  const seenKey = buildAnnouncementSeenKey(notice);
  const maxShows = resolveMaxShows(notice);
  const countFromMap = seenKey ? Number(context.seenCounts?.[seenKey] || 0) : 0;
  const normalizedMapCount =
    Number.isFinite(countFromMap) && countFromMap > 0 ? Math.floor(countFromMap) : 0;
  const hasLegacyId = Boolean(
    seenKey && Array.isArray(context.seenIds) && context.seenIds.includes(seenKey),
  );
  const shownCount = Math.max(normalizedMapCount, hasLegacyId ? 1 : 0);

  if (!notice || typeof notice !== 'object' || notice.show !== true || !seenKey) {
    return { shouldShow: false, seenKey, maxShows, shownCount };
  }

  const nowMs =
    typeof context.nowMs === 'number' && Number.isFinite(context.nowMs)
      ? context.nowMs
      : Date.now();

  const startMs = parseTimestampMs(notice.startAt);
  if (startMs !== null && nowMs < startMs) {
    return { shouldShow: false, seenKey, maxShows, shownCount };
  }

  const endMs = parseTimestampMs(notice.endAt);
  if (endMs !== null && nowMs > endMs) {
    return { shouldShow: false, seenKey, maxShows, shownCount };
  }

  const normalizedTitle = String(notice.title || '').trim();
  const normalizedContent = normalizeAnnouncementText(notice.fullContent);
  const normalizedImage = sanitizeHttpUrl(notice.imageUrl);
  const normalizedLink = sanitizeHttpUrl(notice.link);
  if (!normalizedTitle && !normalizedContent && !normalizedImage && !normalizedLink) {
    return { shouldShow: false, seenKey, maxShows, shownCount };
  }

  const minVersion = String(notice.minVersion || '').trim();
  if (
    minVersion &&
    parseNumericVersion(minVersion) &&
    compareVersions(context.appVersion, minVersion) < 0
  ) {
    return { shouldShow: false, seenKey, maxShows, shownCount };
  }

  const maxVersion = String(notice.maxVersion || '').trim();
  if (
    maxVersion &&
    parseNumericVersion(maxVersion) &&
    compareVersions(context.appVersion, maxVersion) > 0
  ) {
    return { shouldShow: false, seenKey, maxShows, shownCount };
  }

  const shouldShow = maxShows === 0 ? true : shownCount < maxShows;
  return { shouldShow, seenKey, maxShows, shownCount };
}

export function normalizeAnnouncementModal(notice: AnnouncementPayload): AnnouncementModalData {
  const maxShows = resolveMaxShows(notice);
  const id = resolveAnnouncementId(notice);
  return {
    id,
    title: String(notice.title || '').trim(),
    header: String(notice.header || '系统公告').trim(),
    content: normalizeAnnouncementText(notice.fullContent),
    imageUrl: sanitizeHttpUrl(notice.imageUrl),
    link: sanitizeHttpUrl(notice.link),
    linkLabel: String(notice.linkLabel || '查看详情').trim() || '查看详情',
    tone: notice.tone === 'warning' ? 'warning' : 'info',
    maxShows,
    force: maxShows === 0,
    minVersion: String(notice.minVersion || '').trim(),
    maxVersion: String(notice.maxVersion || '').trim(),
    updatedAt: String(notice.updatedAt || '').trim(),
  };
}

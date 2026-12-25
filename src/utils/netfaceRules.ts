/**
 * 现场互动（口袋「云握手」/ netface）纯业务规则与数据规范化模块。
 * 零 React Native 依赖，供 UI、状态机及 Node 自动化单测复用。
 */

export const NETFACE_STATUS_TEXT = [
  '不可预约',
  '可预约',
  '排队中',
  '等待进入',
  '等待进入',
  '超时未入场',
];

export function netfaceStatusText(status: unknown): string {
  if (status === null || status === undefined || status === '') return '状态待确认';
  const n = Number(status);
  if (!Number.isFinite(n) || n < 0 || n >= NETFACE_STATUS_TEXT.length) return '状态待确认';
  return NETFACE_STATUS_TEXT[n];
}

/**
 * 是否允许进入房间：仅 status 3/4（等待进入）。
 * status 5 是「超时未入场」，必须禁止入场并让用户重新叫号/预约。
 */
export function isNetfaceJoinableStatus(status: unknown): boolean {
  const n = Number(status);
  return n === 3 || n === 4;
}

function safeDecodeURIComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function quoteLargeJsonIntegers(input: string): string {
  return input.replace(
    /"(?:\\.|[^"\\])*"|(:\s*)(-?\d{15,})(?=\s*[,}\]])/g,
    (match, prefix?: string, digits?: string) =>
      prefix !== undefined && digits !== undefined ? `${prefix}"${digits}"` : match,
  );
}

export function parseNetfaceTicketInput(input: unknown): string {
  const value = String(input ?? '').trim();
  if (!value) return '0';
  if (/^\d{1,32}$/.test(value)) return value;
  const matchScheme = value.match(/^([a-z0-9+.-]+):/i);
  if (!matchScheme) throw new Error('请输入口袋官方活动链接或活动编号');
  const protocol = `${matchScheme[1].toLowerCase()}:`;
  const afterScheme = value.slice(matchScheme[0].length);
  const hostAndPath = afterScheme.replace(/^\/\//, '').split('?')[0].split('#')[0];
  const host = (hostAndPath.split('/')[0] || '').toLowerCase();
  const path = hostAndPath.slice(host.length).toLowerCase();

  const validWeb = protocol === 'https:' && (host === 'h5.48.cn' || host === 'pocket.48.cn');
  const validApp =
    (protocol === 'pocket48:' || protocol === 'snh48:') &&
    (host === 'netface' || path.includes('netface'));
  if (!validWeb && !validApp) {
    throw new Error('请使用口袋官方云握手活动链接');
  }

  const queryStart = value.indexOf('?');
  const queryText = queryStart >= 0 ? value.slice(queryStart + 1).split('#')[0] : '';
  const params = new Map<string, string>();
  for (const part of queryText.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const k = safeDecodeURIComponent(eq >= 0 ? part.slice(0, eq) : part);
    const v = safeDecodeURIComponent(eq >= 0 ? part.slice(eq + 1) : '');
    if (!params.has(k)) params.set(k, v);
  }
  const result = params.get('ticketId') || (path.includes('/netface/') ? params.get('id') : null);
  if (!/^\d{1,32}$/.test(result || '')) {
    throw new Error('该链接没有包含云握手活动编号');
  }
  return String(result);
}

export interface NetfaceTicket {
  ticketId: string;
  ticketName: string;
  ticketTime: number;
  maxTpNum: number;
  raw: any;
}

export function netfaceTickets(content: unknown): NetfaceTicket[] {
  const list = Array.isArray(content) ? content : [];
  const out: NetfaceTicket[] = [];
  for (const item of list as any[]) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.ticketId ?? '').trim();
    if (!/^\d{1,32}$/.test(id) || id === '0') continue;
    const unitSeconds = Number(item.ticketTime);
    const maxTp = Number(item.maxTpNum);
    out.push({
      ticketId: id,
      ticketName: String(item.ticketName || item.name || `活动 ${id}`).trim(),
      ticketTime: Number.isFinite(unitSeconds) && unitSeconds > 0 ? unitSeconds : 0,
      maxTpNum: Number.isInteger(maxTp) && maxTp > 0 ? maxTp : 999,
      raw: item,
    });
  }
  return out;
}

export interface NetfaceGroupInfo {
  groupId: string;
  groupName: string;
}

export interface NetfaceEventItem {
  eventId: string;
  status: number;
  statusText: string;
  ordered: boolean;
  starId: string;
  starName: string;
  starAvatar: string;
  teamName: string;
  groupName: string;
  groupId: string;
  startTime: string;
  queueStartTime: string;
  queueSize: string;
  queueNumber: string;
  orderedCount: string;
  orderNum: number | null;
  orderedTime: number | null;
  maxSingleNum: number | null;
  waitText: string;
  imRoomId: string;
  reservationId: string;
  raw: any;
}

function textOf(obj: any, keys: string[]): string {
  for (const key of keys) {
    const value = obj?.[key];
    if (value === undefined || value === null) continue;
    const text = String(value).trim();
    if (text && text !== 'undefined' && text !== 'null') return text;
  }
  return '';
}

export function netfaceGroups(info: any): NetfaceGroupInfo[] {
  const groups = Array.isArray(info?.groupInfos) ? info.groupInfos : [];
  const out: NetfaceGroupInfo[] = [];
  const seen = new Set<string>();
  for (const g of groups as any[]) {
    const groupId = String(g?.groupId ?? '').trim();
    const groupName = String(g?.groupName ?? '').trim();
    if (!groupId || groupId === '0' || !groupName || seen.has(groupId)) continue;
    seen.add(groupId);
    out.push({ groupId, groupName });
  }
  return out;
}

export function netfaceEvents(info: any): NetfaceEventItem[] {
  const reservations = Array.isArray(info?.reservations)
    ? info.reservations
    : info?.netfaceEventInfos || [];
  const already = Array.isArray(info?.alreadyReservations)
    ? info.alreadyReservations
    : info?.orderedEventInfos || [];
  const orderedIds = new Set((already as any[]).map((v) => String(v?.eventId ?? '')));
  const queue = new Map<string, any>();
  for (const item of (Array.isArray(info?.eventIds) ? info.eventIds : []) as any[]) {
    const id = String(item?.eventId ?? '');
    if (id) queue.set(id, item);
  }
  const merged = new Map<string, any>();
  for (const item of [...(reservations as any[]), ...(already as any[])]) {
    const id = String(item?.eventId ?? '').trim();
    if (!id) continue;
    merged.set(id, { ...(merged.get(id) || {}), ...item, eventId: id });
  }
  const groupInfos = Array.isArray(info?.groupInfos) ? info.groupInfos : [];
  const out: NetfaceEventItem[] = [];
  for (const [eventId, item] of merged) {
    const status = Number(item?.status) || 0;
    const star = item?.starInfo || {};
    const position = queue.get(eventId);
    const groupId = String(item?.groupId ?? star?.groupId ?? '');
    const group = groupInfos.find((g: any) => String(g?.groupId ?? '') === groupId);

    const waitStr = textOf(position, ['time']) || textOf(item, ['waitTimeStr']);
    const waitSeconds = Number(item?.waitTime);
    const waitText =
      waitStr ||
      (item?.waitTime !== null &&
      item?.waitTime !== undefined &&
      item?.waitTime !== '' &&
      Number.isFinite(waitSeconds) &&
      waitSeconds >= 0
        ? `${Math.floor(waitSeconds / 60)}分${Math.floor(waitSeconds % 60)}秒`
        : '待更新');

    const rawOrderNum = Number(item?.orderNum);
    const orderNum = Number.isInteger(rawOrderNum) && rawOrderNum > 0 ? rawOrderNum : null;
    const rawOrderedTime = Number(position?.duration ?? item?.orderedTime);
    const orderedTime =
      Number.isFinite(rawOrderedTime) && rawOrderedTime > 0 ? rawOrderedTime : null;
    const rawMaxSingle = Number(item?.maxSingleNum);
    const maxSingleNum = Number.isInteger(rawMaxSingle) && rawMaxSingle > 0 ? rawMaxSingle : null;

    out.push({
      eventId,
      status,
      statusText: netfaceStatusText(status),
      // 只有整数 2~5 才是「已预约」相关状态；未知状态（如后端新增枚举）不应被当成我的预约。
      ordered: orderedIds.has(eventId) || (Number.isInteger(status) && status >= 2 && status <= 5),
      starId: String(star?.userId ?? star?.id ?? ''),
      starName: String(star?.name || star?.nickname || '成员'),
      starAvatar: String(star?.avatar || ''),
      teamName: String(star?.teamName || item?.teamName || ''),
      groupName: String(group?.groupName || star?.groupName || ''),
      groupId,
      startTime: String(item?.startTime ?? ''),
      queueStartTime: String(item?.queueStartTime ?? ''),
      queueSize: String(position?.queueSize ?? item?.queueSize ?? ''),
      queueNumber: String(position?.queueNumber ?? item?.queneNumber ?? item?.queueNumber ?? ''),
      orderedCount: String(orderNum ?? orderedTime ?? ''),
      orderNum,
      orderedTime,
      maxSingleNum,
      waitText,
      imRoomId: String(item?.imRoomId ?? ''),
      reservationId: String(item?.reservationId ?? ''),
      raw: item,
    });
  }
  return out;
}

export function netfaceReservationSummary(
  item: { orderNum?: unknown; orderedTime?: unknown },
  ticketTime?: unknown,
): { count: number | null; duration: number | null } {
  const count = Number(item?.orderNum);
  const unitSeconds = Number(ticketTime);
  const hasCount = Number.isInteger(count) && count > 0;
  const hasUnit = Number.isFinite(unitSeconds) && unitSeconds > 0;
  const duration = hasCount && hasUnit ? count * unitSeconds : Number(item?.orderedTime);
  const hasDuration = Number.isFinite(duration) && duration > 0;
  const inferredCount =
    hasDuration && hasUnit && Number.isInteger(duration / unitSeconds)
      ? duration / unitSeconds
      : null;
  return {
    count: hasCount ? count : inferredCount,
    duration: hasDuration ? duration : null,
  };
}

export interface NetfaceSignalPayload {
  messageType: string;
  eventId?: string;
  sourceId?: string;
  targetId?: string;
  reservationId?: string;
  signTime?: number | string;
  duration?: number | string;
  text?: string;
  [key: string]: any;
}

export function netfaceSignal(
  message: Record<string, any> | null | undefined,
): NetfaceSignalPayload | null {
  if (!message || typeof message !== 'object') return null;
  let extension: any =
    message.customRaw ||
    message.custom ||
    message.msg_setting_?.ext_ ||
    message.remoteExtension ||
    message.ext ||
    {};
  if (typeof extension === 'string') {
    const trimmed = extension.trim();
    if (!trimmed) return null;
    try {
      extension = JSON.parse(quoteLargeJsonIntegers(trimmed));
    } catch {
      return null;
    }
  }
  if (!extension || typeof extension !== 'object' || Array.isArray(extension)) return null;
  const msgType = String(extension.messageType || '');
  if (!msgType.startsWith('NETFACE_')) return null;
  return extension as NetfaceSignalPayload;
}

export function netfaceSession(info: any, now = Date.now()) {
  const started = Number(info?.joinStatus) === 1;
  const value = Number(info?.remainingTime);
  const remaining = Math.max(0, Number.isFinite(value) ? value : 0);
  const paused = started && Number(info?.eventPauseStatus || 0) !== 0;
  return {
    started,
    paused,
    remainingTime: remaining,
    deadline: started ? now + remaining * 1000 : 0,
  };
}

export interface NetfaceRoomTarget {
  roomId: string;
  streamId: string;
  starStreamId: string;
  adminStreamId?: string;
  userId: string;
  userName: string;
}

export function netfaceRoomInfo(
  info: any,
  account: { userId?: unknown; nickname?: unknown; nickName?: unknown } | null | undefined,
): NetfaceRoomTarget {
  const starId = String(info?.starInfo?.userId || '').trim();
  const userId = String(account?.userId || '').trim();
  if (!/^\d+$/.test(starId) || !/^\d+$/.test(userId) || !info?.reservationId) {
    throw new Error('口袋没有返回完整的入场信息');
  }
  const adminUserId = String(info?.adminUserId ?? info?.adminInfo?.userId ?? '').trim();
  const target: NetfaceRoomTarget = {
    roomId: `netface-${starId}`,
    streamId: `netface-${userId}-${starId}`,
    starStreamId: `netface-${starId}`,
    userId,
    userName: String(account?.nickname || account?.nickName || userId),
  };
  if (adminUserId && adminUserId !== '0' && /^\d+$/.test(adminUserId)) {
    target.adminStreamId = `netface-${adminUserId}`;
  }
  return target;
}

/**
 * 毫秒时间戳 → `YYYY-MM-DD HH:mm`（北京时间 UTC+8，不依赖设备时区）。
 */
export function netfaceTimeText(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 16);
  const ms = Number(raw);
  if (!ms || !Number.isFinite(ms)) return '';
  const d = new Date(ms + 8 * 3600 * 1000);
  if (!Number.isFinite(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function netfaceBalance(content: any): number | null {
  if (typeof content === 'number' && Number.isFinite(content) && content >= 0) return content;
  const raw = content?.tpNum ?? content?.balance ?? content?.num ?? content?.count;
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function isRealNameRequiredError(message: unknown): boolean {
  const text = String(message || '');
  return /实名|身份认证|realname|verify.*id|认证/i.test(text);
}

export function applyNetfaceWaitTimes(
  events: NetfaceEventItem[],
  waitContent: any,
): NetfaceEventItem[] {
  const rawRows =
    waitContent?.infos ??
    waitContent?.waitTimeResps ??
    waitContent?.content?.infos ??
    waitContent?.content?.waitTimeResps ??
    waitContent;
  const rows = Array.isArray(rawRows) ? rawRows : [];
  if (!rows.length) return events;
  const map = new Map<string, any>();
  for (const row of rows) {
    const id = String(row?.eventId ?? '').trim();
    if (id) map.set(id, row);
  }
  if (!map.size) return events;
  return events.map((item) => {
    const wait = map.get(item.eventId);
    if (!wait) return item;
    const nextWaitText =
      wait?.time !== undefined && wait?.time !== null && String(wait.time).trim() !== ''
        ? String(wait.time).trim()
        : item.waitText;
    const nextQueueSize =
      wait?.queueSize !== undefined && wait?.queueSize !== null
        ? String(wait.queueSize)
        : item.queueSize;
    const nextQueueNumber =
      wait?.queueNumber !== undefined && wait?.queueNumber !== null && wait.queueNumber !== ''
        ? String(wait.queueNumber)
        : item.queueNumber;
    return {
      ...item,
      waitText: nextWaitText,
      queueSize: nextQueueSize,
      queueNumber: nextQueueNumber,
    };
  });
}

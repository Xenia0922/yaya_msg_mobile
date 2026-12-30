const CONVERSATION_UNREAD_KEYS = ['noreadNum', 'unreadNum', 'unreadCount', 'unread'] as const;

export function getConversationUnreadCount(item: unknown): number {
  if (!item || typeof item !== 'object') return 0;
  const conv = item as Record<string, unknown>;
  for (const key of CONVERSATION_UNREAD_KEYS) {
    const raw = conv[key];
    if (raw === null || raw === undefined) continue;
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const n = Number(trimmed);
      if (Number.isFinite(n)) {
        return n > 0 ? Math.floor(n) : 0;
      }
      continue;
    }
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return raw > 0 ? Math.floor(raw) : 0;
    }
  }
  return 0;
}

export function clearConversationUnread<T extends Record<string, unknown>>(item: T): T {
  const next: Record<string, unknown> = { ...item, noreadNum: 0 };
  if (Object.prototype.hasOwnProperty.call(item, 'unreadNum')) next.unreadNum = 0;
  if (Object.prototype.hasOwnProperty.call(item, 'unreadCount')) next.unreadCount = 0;
  if (Object.prototype.hasOwnProperty.call(item, 'unread')) next.unread = 0;
  return next as T;
}

export function sumPrivateConversationUnread(list: unknown): number | null {
  if (!Array.isArray(list)) return null;
  let total = 0;
  for (const item of list) {
    total += getConversationUnreadCount(item);
  }
  return total;
}

type ParsedUnread = {
  value: number;
  explicitPm: boolean;
};

function parseNonNegativeInt(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'number' && typeof raw !== 'string') return null;
  const count = Number(raw);
  return Number.isFinite(count) && count >= 0 ? Math.floor(count) : null;
}

function parsePrivateUnread(response: any): ParsedUnread | null {
  const content = response?.content ?? response?.data;
  if (content != null && typeof content === 'object') {
    // Official /message/api/v1/unread/message/num returns MsgBoxUnRead:
    // { atme, comment, notice, user } where `user` is private-message unread count.
    if (typeof content.user === 'number' || typeof content.user === 'string') {
      const userCount = parseNonNegativeInt(content.user);
      if (userCount !== null) {
        return { value: userCount, explicitPm: true };
      }
    }

    const convList =
      content.userMessageList ?? content.unreadList ?? (Array.isArray(content) ? content : null);
    if (Array.isArray(convList)) {
      if (Array.isArray(content.userMessageList)) {
        const sum = sumPrivateConversationUnread(convList);
        return sum !== null ? { value: sum, explicitPm: true } : null;
      }

      let arrSum = 0;
      let sawNum = false;
      for (const row of convList) {
        if (!row || typeof row !== 'object') continue;
        const r = row as Record<string, unknown>;
        const v = r.noreadNum ?? r.unreadNum ?? r.num ?? r.count ?? r.unread;
        const n = parseNonNegativeInt(v);
        if (n !== null) {
          sawNum = true;
          arrSum += n;
        }
      }
      if (sawNum) return { value: arrSum, explicitPm: false };
    }

    const explicitCandidates = [
      content.userMessageNum,
      content.privateMessageNum,
      content.privateMsgNum,
      content.userMsgNum,
      content.imUnreadNum,
      content.privateNum,
      content.noreadNum,
      content.unreadNum,
    ];
    for (const candidate of explicitCandidates) {
      if (candidate !== null && candidate !== undefined && candidate !== '') {
        const count = parseNonNegativeInt(candidate);
        return count !== null ? { value: count, explicitPm: true } : null;
      }
    }

    const broadCandidates = [
      content.num,
      content.messageNum,
      content.msgNum,
      content.unreadMessageNum,
      content.unread,
      content.count,
      content.total,
    ];
    for (const candidate of broadCandidates) {
      if (candidate !== null && candidate !== undefined && candidate !== '') {
        const count = parseNonNegativeInt(candidate);
        return count !== null ? { value: count, explicitPm: false } : null;
      }
    }

    return null;
  }

  const count = parseNonNegativeInt(content);
  return count !== null ? { value: count, explicitPm: true } : null;
}

export function privateUnreadCount(response: any): number | null {
  return parsePrivateUnread(response)?.value ?? null;
}

function isValidPrivateUnreadResponse(response: any): boolean {
  if (!response || typeof response !== 'object') return false;
  if (response.success === false) return false;
  if (response.status != null && Number(response.status) !== 200) return false;
  return true;
}

function extractPrivateMessageArray(response: any): unknown[] | null {
  const candidates = [
    response?.content?.userMessageList,
    response?.content?.list,
    response?.content?.data,
    response?.data?.userMessageList,
    response?.userMessageList,
    response?.list,
  ];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
  }
  return null;
}

export function resolvePrivateUnreadCount(listResponse: any, numResponse: any): number | null {
  const rawList = isValidPrivateUnreadResponse(listResponse)
    ? extractPrivateMessageArray(listResponse)
    : null;
  const listUnread = rawList ? sumPrivateConversationUnread(rawList) : null;
  const numInfo = isValidPrivateUnreadResponse(numResponse)
    ? parsePrivateUnread(numResponse)
    : null;
  if (listUnread !== null && numInfo !== null) {
    return numInfo.explicitPm ? Math.max(listUnread, numInfo.value) : listUnread;
  }
  return listUnread ?? numInfo?.value ?? null;
}

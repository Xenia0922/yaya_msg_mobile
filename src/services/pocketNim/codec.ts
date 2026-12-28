import { BarrageItem, BarrageKind, NimModule, NimMsgType, NimSelfProfile } from './types';
import { looksLikeHtml, sanitizeText } from '../../utils/html';
import { logInfo } from '../../utils/runtimeLog';
import { findMemberBySender } from '../../utils/members';

function buildConfig() {
  return {
    build: '181022',
    mobileOperators: '',
    phoneName: 'Android',
    phoneSystemVersion: 'Android',
    version: '7.1.39',
  };
}

export function readExt(msg: any): Record<string, any> {
  if (!msg) return {};
  const candidates = [
    msg.remoteExtension,
    msg.ext,
    msg.custom,
    msg.localCustom,
    msg.msg_setting_ && msg.msg_setting_.ext_,
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    if (typeof raw === 'object') return raw as Record<string, any>;
    if (typeof raw === 'string') {
      const text = raw.trim();
      if (!text || text[0] !== '{') continue;
      try {
        const parsed = JSON.parse(
          text.replace(/("(?:userId|uid|id|pkId|liveId)"\s*:\s*)(\d{16,})(?=\s*[,}])/g, '$1"$2"'),
        );
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {}
    }
  }
  return {};
}

function toKind(messageType: string, ext: Record<string, any>): BarrageKind {
  switch (messageType) {
    case NimMsgType.BARRAGE_MEMBER:
      return 'member';
    case NimMsgType.BARRAGE_SUPERMAN:
      return 'superman';
    case NimMsgType.BARRAGE_PAY:
      return 'pay';
    case NimMsgType.BARRAGE_STARWO:
      return 'starwo';
    case NimMsgType.BARRAGE_NORMAL:
    case NimMsgType.TEXT:
    case NimMsgType.REPLY:
      return 'text';
    case NimMsgType.PRESENT:
    case NimMsgType.PRESENT_TEXT:
    case NimMsgType.PRESENT_GLOBAL:
    case NimMsgType.GENERAL_SEND_GIFT:
      return 'gift';
    case NimMsgType.EVENT_HAVEHEAD_ENTER:
    case NimMsgType.EVENT_NOHEAD_ENTER:
    case NimMsgType.EVENT_VIP_ENTER:
      return 'enter';
    default:
      break;
  }
  if (ext && ext.giftInfo) return 'gift';
  if (messageType === NimMsgType.LIVE_ANNOUNCE || messageType === NimMsgType.KTV_SONG_MSG)
    return 'system';
  return 'other';
}

function firstString(...values: any[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value) return value;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function toNumber(...values: any[]): number {
  for (const value of values) {
    if (value === null || value === undefined || value === '') continue;
    const num = Number(value);
    if (Number.isFinite(num)) return num;
  }
  return 0;
}

function toUserId(...values: any[]): string {
  for (const value of values) {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) continue;
    const id = String(value ?? '').trim();
    if (/^[1-9]\d*$/.test(id)) return id;
  }
  return '';
}

export function isLiveEndMessage(messageType: string): boolean {
  return messageType === 'CLOSELIVE';
}

export interface LivePkResultSummary {
  topUserInfo?: Record<string, any>;
  untilMs: number;
}

export interface LivePkEvent {
  messageType: string;
  pkId?: string;
  pkStatus?: number;
  pkFailStatus?: number;
  countdown?: number;
  topUserInfo?: Record<string, any>;
  users: any[];
}

export interface LivePkState {
  active: boolean;
  users: any[];
  pkId?: string;
  endedPkId?: string;
  endedAtMs?: number;
  countdownMs?: number;
  result?: LivePkResultSummary | null;
}

function normalizePkCountdownMs(raw: unknown): number | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  if (n < 86_400) return Date.now() + Math.round(n * 1000);
  if (n < 1_000_000_000) return Date.now() + Math.round(n);
  if (n < 100_000_000_000) return Math.round(n * 1000);
  return Math.round(n);
}

function isOlderPkId(candidate: string, current: string): boolean {
  if (!candidate || !current || candidate === current) return false;
  if (/^\d+$/.test(candidate) && /^\d+$/.test(current)) {
    const a = candidate.replace(/^0+/, '') || '0';
    const b = current.replace(/^0+/, '') || '0';
    if (a.length !== b.length) return a.length < b.length;
    return a < b;
  }
  return false;
}

function isClosedRound(id: string | undefined, ended: string | undefined): boolean {
  return !!id && !!ended && (id === ended || isOlderPkId(id, ended));
}

function hasNonEmptyText(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  return String(v).trim().length > 0;
}

function mergePkUser(
  prev: Record<string, any> | undefined,
  next: Record<string, any>,
): Record<string, any> {
  if (!prev) return { ...next };
  const merged: Record<string, any> = { ...prev };
  for (const [k, v] of Object.entries(next)) {
    // 缺少字段表示沿用旧值，明确的 null 表示本次不再展示分数。
    if (v === undefined || (v === null && k !== 'pkValue')) continue;
    if (
      (k === 'nickname' ||
        k === 'userName' ||
        k === 'nickName' ||
        k === 'name' ||
        k === 'avatar' ||
        k === 'userAvatar' ||
        k === 'headImg' ||
        k === 'headUrl') &&
      !hasNonEmptyText(v)
    ) {
      continue;
    }
    if (k === 'teamNo' && Number(v) === 0 && Number(prev.teamNo) > 0) {
      continue;
    }
    merged[k] = v;
  }
  return merged;
}

// 详情中的名单是全量的，但同一局的成员可能缺少实时分数和分组。
export function hydrateLivePk(
  current: LivePkState,
  snapshot: { pkId?: string; users: any[]; countdownMs?: number },
): LivePkState {
  const { pkId, users, countdownMs } = snapshot;
  if (
    !users.length ||
    isClosedRound(pkId, current.endedPkId) ||
    (pkId && current.pkId && isOlderPkId(pkId, current.pkId)) ||
    (!pkId && (current.result || (!current.active && current.endedPkId)))
  )
    return current;
  const sameRound = current.active && (!pkId || current.pkId === pkId);
  const previous = new Map<string, Record<string, any>>();
  if (sameRound) {
    for (const row of current.users) {
      if (row?.userId) previous.set(String(row.userId), row);
    }
  }
  return {
    active: true,
    users: users.map((row) => {
      const prior = row?.userId && previous.get(String(row.userId));
      return prior ? mergePkUser(prior, row) : row;
    }),
    pkId: pkId ?? (current.active ? current.pkId : undefined),
    countdownMs: countdownMs ?? (sameRound ? current.countdownMs : undefined),
    endedPkId: current.endedPkId,
    result: null,
  };
}

export function extractMultiMicUsers(ext: Record<string, any> | null | undefined): any[] {
  if (!ext || typeof ext !== 'object') return [];
  const candidates = [
    ext.multiMicUserInfoList,
    ext.pkUserInfoList,
    ext.userInfoList,
    ext.multiMicList,
    ext.micUserList,
  ];
  for (const list of candidates) {
    if (Array.isArray(list) && list.length) return list;
  }
  return [];
}

// 普通连麦的 scoreSwitch 逐人控制公开分数，不能借用上一次 PK 的队伍或分数。
export function visibleMicUsers(users: any[], previous: any[] = [], keepLiveScores = false) {
  const rows = users
    .filter((u) => u && (u.userId || u.liveId || u.nickname || u.userName || u.nickName))
    .map((u) => {
      const prior = previous.find((p) =>
        u.userId && p.userId
          ? String(p.userId) === String(u.userId)
          : u.liveId && String(p.liveId) === String(u.liveId),
      );
      const value = Number(u.score);
      const visible =
        Number(u.scoreSwitch) === 1 &&
        (typeof u.score === 'number' || (typeof u.score === 'string' && u.score.trim())) &&
        Number.isSafeInteger(value) &&
        value >= 0;
      return {
        userId: u.userId || prior?.userId,
        liveId: u.liveId || prior?.liveId,
        nickname: u.nickname || u.userName || u.nickName || prior?.nickname,
        avatar: u.avatar || u.userAvatar || prior?.avatar,
        pkValue:
          keepLiveScores && prior && (u.scoreSwitch === undefined || Number(u.scoreSwitch) === 1)
            ? prior.pkValue
            : visible
              ? value
              : null,
      };
    });
  return rows.length >= 2 || rows.some((u) => u.pkValue !== null) ? rows : [];
}

export function parseLivePkEvent(msg: any): LivePkEvent | null {
  const ext = readExt(msg);
  const messageType = firstString(ext.messageType);
  const upper = messageType.toUpperCase();
  if (!upper) return null;
  const isPkEvent =
    upper === 'MICROPHONE_CONNECTION_SCORE' ||
    upper.startsWith('MULTI_MIC_PK_') ||
    upper.startsWith('MICROPHONE_CONNECTION_FINISH') ||
    upper === 'MICROPHONE_CONNECTION_SETTLEMENT';
  if (!isPkEvent) return null;
  const pkIdRaw = ext.pkId !== undefined && ext.pkId !== null ? String(ext.pkId).trim() : '';
  const pkStatusRaw = Number(ext.pkStatus);
  const pkFailRaw = Number(ext.pkFailStatus);
  const countdown = normalizePkCountdownMs(ext.countdown ?? ext.pkCountdown ?? ext.endTime);
  const topUserInfo =
    ext.topUserInfo && typeof ext.topUserInfo === 'object' ? ext.topUserInfo : undefined;
  return {
    messageType,
    pkId: pkIdRaw && pkIdRaw !== '0' ? pkIdRaw : undefined,
    pkStatus: Number.isFinite(pkStatusRaw) ? pkStatusRaw : undefined,
    pkFailStatus: Number.isFinite(pkFailRaw) ? pkFailRaw : undefined,
    countdown,
    topUserInfo,
    users: extractMultiMicUsers(ext),
  };
}

export function reduceLivePkState(
  current: LivePkState,
  event: {
    messageType?: string;
    pkId?: string | number;
    pkStatus?: number;
    pkFailStatus?: number;
    countdown?: number;
    topUserInfo?: Record<string, any>;
    users?: any[];
    multiMicUserInfoList?: any[];
    nowMs?: number;
  },
): LivePkState {
  const upper = String(event?.messageType || '').toUpperCase();
  const nextPkId =
    event?.pkId !== undefined && event?.pkId !== null && String(event.pkId).trim() !== '0'
      ? String(event.pkId).trim()
      : '';
  const nextUsers = Array.isArray(event?.users)
    ? event.users
    : Array.isArray(event?.multiMicUserInfoList)
      ? event.multiMicUserInfoList
      : [];
  const nextCountdown =
    typeof event?.countdown === 'number' && Number.isFinite(event.countdown) && event.countdown > 0
      ? event.countdown
      : undefined;
  const now =
    typeof event?.nowMs === 'number' && Number.isFinite(event.nowMs) ? event.nowMs : Date.now();

  if (
    upper === 'MULTI_MIC_PK_FINISH' ||
    upper === 'MULTI_MIC_PK_REFUSE' ||
    upper === 'MULTI_MIC_PK_TIMEOUT' ||
    upper.startsWith('MICROPHONE_CONNECTION_FINISH') ||
    upper === 'MICROPHONE_CONNECTION_SETTLEMENT'
  ) {
    if (nextPkId && current.endedPkId && isOlderPkId(nextPkId, current.endedPkId)) return current;
    // 仅拦截明确更旧的 pkId，防止错过结束包后被新 pkId 永久卡住。
    if (
      current.active &&
      current.pkId &&
      nextPkId &&
      current.pkId !== nextPkId &&
      isOlderPkId(nextPkId, current.pkId)
    ) {
      return current;
    }
    const endedPkId = nextPkId || current.pkId || current.endedPkId;
    if (upper === 'MULTI_MIC_PK_FINISH' && event?.pkStatus === 3) {
      const sameRound = !current.pkId || !nextPkId || current.pkId === nextPkId;
      let finalUsers: any[] = nextUsers.length ? nextUsers : sameRound ? current.users : [];
      if (
        sameRound &&
        current.active &&
        nextUsers.length &&
        nextUsers.every((u) => u?.userId) &&
        current.users.every((u) => u?.userId)
      ) {
        const byId = new Map(current.users.map((u) => [String(u.userId), u]));
        finalUsers = nextUsers.map((user) => mergePkUser(byId.get(String(user.userId)), user));
      }
      const topUserInfo =
        event?.topUserInfo && typeof event.topUserInfo === 'object' ? event.topUserInfo : undefined;
      return {
        active: false,
        users: finalUsers,
        endedPkId,
        endedAtMs: now,
        countdownMs: undefined,
        result:
          finalUsers.length || topUserInfo
            ? {
                ...(topUserInfo ? { topUserInfo } : {}),
                untilMs: now + 45_000,
              }
            : null,
      };
    }
    return {
      active: false,
      users: [],
      endedPkId,
      endedAtMs: now,
      countdownMs: undefined,
      result: null,
    };
  }

  if (upper === 'MULTI_MIC_PK_SUCCESS') {
    if (isClosedRound(nextPkId, current.endedPkId)) return current;
    if (nextPkId && current.pkId && isOlderPkId(nextPkId, current.pkId)) return current;
    const isNewRound = Boolean(nextPkId && current.pkId && nextPkId !== current.pkId);
    const users = nextUsers.length ? nextUsers : isNewRound || !current.active ? [] : current.users;
    return {
      active: users.length > 0,
      users,
      pkId: nextPkId || current.pkId,
      countdownMs: nextCountdown,
      result: null,
      endedPkId: current.endedPkId,
      endedAtMs: undefined,
    };
  }

  if (upper === 'MULTI_MIC_PK_SCORE') {
    if (isClosedRound(nextPkId, current.endedPkId)) return current;
    if (
      current.result &&
      now < current.result.untilMs &&
      (!nextPkId ||
        nextPkId === current.endedPkId ||
        isOlderPkId(nextPkId, current.endedPkId || current.pkId || ''))
    ) {
      return current;
    }
    if (
      !current.active &&
      !nextPkId &&
      (current.endedPkId || (current.endedAtMs && now - current.endedAtMs < 10_000))
    ) {
      return current;
    }
    const isDifferentPk = Boolean(
      current.active && current.pkId && nextPkId && current.pkId !== nextPkId,
    );
    if (isDifferentPk && isOlderPkId(nextPkId, current.pkId!)) return current;
    const replacingPk = isDifferentPk;

    if (event?.pkStatus === 2 || event?.pkStatus === 3) {
      const endedPkId = nextPkId || current.pkId || current.endedPkId;
      if (event.pkStatus === 3) {
        let finalUsers: any[] = nextUsers.length ? nextUsers : !replacingPk ? current.users : [];
        if (
          !replacingPk &&
          current.active &&
          nextUsers.length &&
          nextUsers.every((u) => u?.userId) &&
          current.users.every((u) => u?.userId)
        ) {
          const byId = new Map(current.users.map((u) => [String(u.userId), u]));
          finalUsers = nextUsers.map((user) => mergePkUser(byId.get(String(user.userId)), user));
        }
        const topUserInfo =
          event?.topUserInfo && typeof event.topUserInfo === 'object'
            ? event.topUserInfo
            : undefined;
        return {
          active: false,
          users: finalUsers,
          endedPkId,
          endedAtMs: now,
          countdownMs: undefined,
          result:
            finalUsers.length || topUserInfo
              ? {
                  ...(topUserInfo ? { topUserInfo } : {}),
                  untilMs: now + 45_000,
                }
              : null,
        };
      }
      return {
        active: false,
        users: [],
        endedPkId,
        endedAtMs: now,
        countdownMs: undefined,
        result: null,
      };
    }

    let users = nextUsers.length ? nextUsers : replacingPk || !current.active ? [] : current.users;
    if (
      current.active &&
      !replacingPk &&
      nextUsers.length &&
      nextUsers.every((u) => u?.userId) &&
      current.users.every((u) => u?.userId)
    ) {
      const byId = new Map(current.users.map((u) => [String(u.userId), u]));
      const isCompleteSnapshot =
        nextUsers.length >= 2 &&
        nextUsers.every(
          (u) =>
            u &&
            hasNonEmptyText(u.nickname || u.userName || u.nickName || u.name) &&
            Number(u.teamNo) > 0,
        );
      if (isCompleteSnapshot) {
        users = nextUsers.map((user) => mergePkUser(byId.get(String(user.userId)), user));
      } else {
        for (const user of nextUsers) {
          const key = String(user.userId);
          byId.set(key, mergePkUser(byId.get(key), user));
        }
        users = Array.from(byId.values());
      }
    }
    if (!users.length) return current;
    return {
      active: true,
      users,
      pkId: nextPkId || (replacingPk ? undefined : current.pkId),
      countdownMs: nextCountdown ?? (replacingPk ? undefined : current.countdownMs),
      endedPkId: current.endedPkId,
      endedAtMs: undefined,
      result: null,
    };
  }

  return current;
}

export function isLiveStreamTransition(messageType: string): boolean {
  const upper = String(messageType || '').toUpperCase();
  if (
    /_(SCORE|REFUSE|TIMEOUT|CANCEL|REJECT|START_V2|APPLY|AGREE_V2|SETTLEMENT)(?:_|$)/.test(upper)
  ) {
    return false;
  }
  if (upper === 'MULTI_MIC_PK_START' || upper === 'MULTI_MIC_PK_AGREE') {
    return false;
  }
  return (
    upper.startsWith('MULTI_MIC_PK_') ||
    upper.startsWith('MICROPHONE_CONNECTION_') ||
    upper.includes('MIC_PK') ||
    upper.startsWith('PK_')
  );
}

export function parseLiveUpdate(msg: any): { audience?: string; rankAvatars?: string[] } | null {
  const ext = readExt(msg);
  if (ext.messageType !== 'LIVEUPDATE') return null;
  const info = ext.liveUpdateInfo || ext;
  const rawAudience = info.online;
  const audience =
    rawAudience === undefined || rawAudience === null ? undefined : String(rawAudience);
  const rankAvatars = Array.isArray(info.topList)
    ? info.topList
        .slice(0, 3)
        .map((row: any) =>
          firstString(row?.user?.userAvatar, row?.user?.avatar, row?.userAvatar, row?.avatar),
        )
        .filter(Boolean)
    : undefined;
  return { audience, rankAvatars };
}

export function parseChatroomMessage(msg: any): BarrageItem | null {
  if (!msg) return null;
  const type: string = String(msg.type || '');

  if (type && type !== 'text' && type !== 'custom' && type !== 'tip') return null;

  const ext = readExt(msg);
  const messageType: string = firstString(ext.messageType, type === 'text' ? NimMsgType.TEXT : '');
  const user = (
    ext.user && typeof ext.user === 'object'
      ? ext.user
      : ext.userInfo && typeof ext.userInfo === 'object'
        ? ext.userInfo
        : {}
  ) as Record<string, any>;
  const kind = toKind(messageType, ext);

  const nick = firstString(user.nickName, user.nickname, user.userName, msg.fromNick, msg.from);
  const avatar = firstString(
    user.avatar,
    user.userAvatar,
    user.headImg,
    user.headUrl,
    ext.avatar,
    ext.userAvatar,
    msg.fromAvatar,
  );
  const userId = toUserId(user.userId, user.id, user.uid, ext.userId);
  const fromAccount = firstString(msg.fromAccount, msg.from, user.accId, user.accid);
  const roleId = toNumber(user.roleId);
  const level = toNumber(user.level, user.userLevel, ext.level, ext.userLevel);
  const matchedStar = findMemberBySender({ accId: fromAccount, userId });
  const isMemberStar = Boolean(matchedStar || kind === 'member');

  let text = firstString(ext.text, msg.text);
  let gift: BarrageItem['gift'];

  if (text && looksLikeHtml(text)) {
    if (kind === 'gift' || kind === 'enter') {
      text = '';
    } else if (kind !== 'system') {
      return null;
    }
  }

  if (kind === 'gift') {
    const giftInfo = (ext.giftInfo || {}) as Record<string, any>;
    const acceptUser = (giftInfo.acceptUser || {}) as Record<string, any>;
    const giftName = firstString(giftInfo.giftName, giftInfo.name);
    const giftNum = toNumber(giftInfo.giftNum, 1);
    const tpNum = toNumber(giftInfo.tpNum);
    const toName = firstString(acceptUser.userName, acceptUser.nickName);
    gift = {
      giftId: toNumber(giftInfo.giftId),
      giftName,
      giftNum,
      tpNum,
      toName,
      picPath: firstString(giftInfo.picPath, giftInfo.icon),

      zipPath: firstString(
        giftInfo.zipPath,
        giftInfo.effectPath,
        giftInfo.pagPath,
        giftInfo.zipUrl,
        giftInfo.effectUrl,
      ),
      zipMd5: firstString(giftInfo.zipMd5, giftInfo.md5, giftInfo.zipMd5Value),
      resourceType: toNumber(giftInfo.resourceType),
    };
    if (!text) {
      text = toName
        ? `${nick} 送给 ${toName} ${giftNum}个${giftName}`
        : `${nick} 送出 ${giftNum}个${giftName}`;
    }
    try {
      logInfo(
        `[gift] type=${messageType} id=${gift.giftId} name=${giftName} num=${giftNum} zip=${gift.zipPath ? 'yes' : 'no'} keys=${Object.keys(giftInfo).slice(0, 15).join(',')}`,
        'gift',
      );
    } catch {}
  } else if (kind === 'enter' && !text) {
    text = `${nick} 进入直播间`;
  }

  text = sanitizeText(text);

  if (
    !text &&
    kind !== 'gift' &&
    !isLiveStreamTransition(messageType) &&
    !isLiveEndMessage(messageType)
  )
    return null;

  const extractedMultiMic = extractMultiMicUsers(ext);
  const liveEvent =
    isLiveStreamTransition(messageType) || isLiveEndMessage(messageType)
      ? {
          multiMicUserInfoList: extractedMultiMic.length ? extractedMultiMic : undefined,
          pkId: ext.pkId !== undefined && ext.pkId !== null ? String(ext.pkId) : undefined,
          pkStatus: ext.pkStatus,
          pkCreateSuccess: ext.pkCreateSuccess,
          pkFailStatus: ext.pkFailStatus,
          topUserInfo: ext.topUserInfo,
        }
      : undefined;
  return {
    id: firstString(msg.idClient, msg.idServer, msg.uuid, `${nick}-${msg.time}-${text}`),
    kind,
    messageType: messageType || type,
    text,
    nick,
    avatar,
    userId,
    ...(fromAccount ? { fromAccount } : {}),
    ...(isMemberStar ? { isMemberStar: true } : {}),
    ...(matchedStar?.ownerName ? { starName: matchedStar.ownerName } : {}),
    ...(matchedStar?.team ? { starTeam: matchedStar.team } : {}),
    ...(matchedStar?.teamColor || matchedStar?.groupColor
      ? { starTeamColor: matchedStar.teamColor || matchedStar.groupColor }
      : {}),
    roleId,
    level,
    time: toNumber(msg.time, Date.now()),
    ...(liveEvent ? { liveEvent } : {}),
    ...(gift ? { gift } : {}),
  };
}

export interface BuildLiveBarrageOptions {
  roomId: string | number;

  sourceId: string | number;
  text: string;
  self: NimSelfProfile;

  module?: string;

  messageType?: string;

  inTop?: boolean;

  imKey?: string;

  uuid?: string;
}

export function buildLiveBarrageExt(options: BuildLiveBarrageOptions): Record<string, any> {
  const { roomId, sourceId, text, self } = options;
  const ext: Record<string, any> = {
    fromApp: '201811',
    roomId: String(roomId),
    sourceId: String(sourceId),
    session: 0,
    bubbleId: '0',
    user: {
      userId: self.userId,
      nickName: self.nickName,
      avatar: self.avatar,
      level: self.level ?? 0,
      roleId: self.roleId ?? 0,
      vip: self.vip === true,
      pfUrl: self.pfUrl || '',
      teamLogo: self.teamLogo ?? null,
      isStar: self.isStar === true,
      badge: Array.isArray(self.badge) ? self.badge : [],
    },
    config: buildConfig(),
    text,
    messageType: options.messageType || NimMsgType.BARRAGE_NORMAL,
    module: options.module || NimModule.LIVE,
    inTop: options.inTop === true,
  };
  if (options.imKey) {
    ext.md5 = md5Hex(`${options.uuid || ''}${self.accid || ''}${options.imKey}`);
  }
  return ext;
}

export interface BuildSessionTextOptions {
  roomId: string | number;

  sourceId: string | number;
  text: string;
  self: NimSelfProfile;

  bubbleId?: string;
}

export function buildSessionTextExt(options: BuildSessionTextOptions): Record<string, any> {
  const { roomId, sourceId, text, self } = options;
  return {
    fromApp: '201811',
    roomId: String(roomId),
    sourceId: String(sourceId),
    session: 0,
    bubbleId: options.bubbleId || '0',
    user: {
      userId: self.userId,
      nickName: self.nickName,
      avatar: self.avatar,
      level: self.level ?? 0,
      roleId: self.roleId ?? 0,
    },
    config: buildConfig(),
    text,
    messageType: NimMsgType.TEXT,
    module: NimModule.SESSION,
  };
}

export function md5Hex(input: string): string {
  const add = (a: number, b: number): number => {
    const low = (a & 0xffff) + (b & 0xffff);
    return (((a >>> 16) + (b >>> 16) + (low >>> 16)) << 16) | (low & 0xffff);
  };
  const rol = (n: number, c: number): number => (n << c) | (n >>> (32 - c));
  const cmn = (q: number, a: number, b: number, x: number, s: number, t: number): number =>
    add(rol(add(add(a, q), add(x, t)), s), b);
  const ff = (
    a: number,
    b: number,
    c: number,
    d: number,
    x: number,
    s: number,
    t: number,
  ): number => cmn((b & c) | (~b & d), a, b, x, s, t);
  const gg = (
    a: number,
    b: number,
    c: number,
    d: number,
    x: number,
    s: number,
    t: number,
  ): number => cmn((b & d) | (c & ~d), a, b, x, s, t);
  const hh = (
    a: number,
    b: number,
    c: number,
    d: number,
    x: number,
    s: number,
    t: number,
  ): number => cmn(b ^ c ^ d, a, b, x, s, t);
  const ii = (
    a: number,
    b: number,
    c: number,
    d: number,
    x: number,
    s: number,
    t: number,
  ): number => cmn(c ^ (b | ~d), a, b, x, s, t);

  const str = unescape(encodeURIComponent(input));
  const len = str.length;
  const total = (((len + 8) >> 6) + 1) * 16;
  const x: number[] = new Array(total).fill(0);
  for (let i = 0; i < len; i += 1) {
    x[i >> 2] |= (str.charCodeAt(i) & 0xff) << ((i % 4) * 8);
  }
  x[len >> 2] |= 0x80 << ((len % 4) * 8);
  x[total - 2] = len * 8;
  x[total - 1] = Math.floor((len * 8) / 0x100000000);

  let a = 1732584193;
  let b = -271733879;
  let c = -1732584194;
  let d = 271733878;

  for (let i = 0; i < total; i += 16) {
    const oa = a;
    const ob = b;
    const oc = c;
    const od = d;
    a = ff(a, b, c, d, x[i], 7, -680876936);
    d = ff(d, a, b, c, x[i + 1], 12, -389564586);
    c = ff(c, d, a, b, x[i + 2], 17, 606105819);
    b = ff(b, c, d, a, x[i + 3], 22, -1044525330);
    a = ff(a, b, c, d, x[i + 4], 7, -176418897);
    d = ff(d, a, b, c, x[i + 5], 12, 1200080426);
    c = ff(c, d, a, b, x[i + 6], 17, -1473231341);
    b = ff(b, c, d, a, x[i + 7], 22, -45705983);
    a = ff(a, b, c, d, x[i + 8], 7, 1770035416);
    d = ff(d, a, b, c, x[i + 9], 12, -1958414417);
    c = ff(c, d, a, b, x[i + 10], 17, -42063);
    b = ff(b, c, d, a, x[i + 11], 22, -1990404162);
    a = ff(a, b, c, d, x[i + 12], 7, 1804603682);
    d = ff(d, a, b, c, x[i + 13], 12, -40341101);
    c = ff(c, d, a, b, x[i + 14], 17, -1502002290);
    b = ff(b, c, d, a, x[i + 15], 22, 1236535329);
    a = gg(a, b, c, d, x[i + 1], 5, -165796510);
    d = gg(d, a, b, c, x[i + 6], 9, -1069501632);
    c = gg(c, d, a, b, x[i + 11], 14, 643717713);
    b = gg(b, c, d, a, x[i], 20, -373897302);
    a = gg(a, b, c, d, x[i + 5], 5, -701558691);
    d = gg(d, a, b, c, x[i + 10], 9, 38016083);
    c = gg(c, d, a, b, x[i + 15], 14, -660478335);
    b = gg(b, c, d, a, x[i + 4], 20, -405537848);
    a = gg(a, b, c, d, x[i + 9], 5, 568446438);
    d = gg(d, a, b, c, x[i + 14], 9, -1019803690);
    c = gg(c, d, a, b, x[i + 3], 14, -187363961);
    b = gg(b, c, d, a, x[i + 8], 20, 1163531501);
    a = gg(a, b, c, d, x[i + 13], 5, -1444681467);
    d = gg(d, a, b, c, x[i + 2], 9, -51403784);
    c = gg(c, d, a, b, x[i + 7], 14, 1735328473);
    b = gg(b, c, d, a, x[i + 12], 20, -1926607734);
    a = hh(a, b, c, d, x[i + 5], 4, -378558);
    d = hh(d, a, b, c, x[i + 8], 11, -2022574463);
    c = hh(c, d, a, b, x[i + 11], 16, 1839030562);
    b = hh(b, c, d, a, x[i + 14], 23, -35309556);
    a = hh(a, b, c, d, x[i + 1], 4, -1530992060);
    d = hh(d, a, b, c, x[i + 4], 11, 1272893353);
    c = hh(c, d, a, b, x[i + 7], 16, -155497632);
    b = hh(b, c, d, a, x[i + 10], 23, -1094730640);
    a = hh(a, b, c, d, x[i + 13], 4, 681279174);
    d = hh(d, a, b, c, x[i], 11, -358537222);
    c = hh(c, d, a, b, x[i + 3], 16, -722521979);
    b = hh(b, c, d, a, x[i + 6], 23, 76029189);
    a = hh(a, b, c, d, x[i + 9], 4, -640364487);
    d = hh(d, a, b, c, x[i + 12], 11, -421815835);
    c = hh(c, d, a, b, x[i + 15], 16, 530742520);
    b = hh(b, c, d, a, x[i + 2], 23, -995338651);
    a = ii(a, b, c, d, x[i], 6, -198630844);
    d = ii(d, a, b, c, x[i + 7], 10, 1126891415);
    c = ii(c, d, a, b, x[i + 14], 15, -1416354905);
    b = ii(b, c, d, a, x[i + 5], 21, -57434055);
    a = ii(a, b, c, d, x[i + 12], 6, 1700485571);
    d = ii(d, a, b, c, x[i + 3], 10, -1894986606);
    c = ii(c, d, a, b, x[i + 10], 15, -1051523);
    b = ii(b, c, d, a, x[i + 1], 21, -2054922799);
    a = ii(a, b, c, d, x[i + 8], 6, 1873313359);
    d = ii(d, a, b, c, x[i + 15], 10, -30611744);
    c = ii(c, d, a, b, x[i + 6], 15, -1560198380);
    b = ii(b, c, d, a, x[i + 13], 21, 1309151649);
    a = ii(a, b, c, d, x[i + 4], 6, -145523070);
    d = ii(d, a, b, c, x[i + 11], 10, -1120210379);
    c = ii(c, d, a, b, x[i + 2], 15, 718787259);
    b = ii(b, c, d, a, x[i + 9], 21, -343485551);

    a = add(a, oa);
    b = add(b, ob);
    c = add(c, oc);
    d = add(d, od);
  }

  const hex = (num: number): string => {
    let out = '';
    for (let i = 0; i < 4; i += 1) {
      out += `0${((num >>> (i * 8)) & 0xff).toString(16)}`.slice(-2);
    }
    return out;
  };
  return `${hex(a)}${hex(b)}${hex(c)}${hex(d)}`;
}

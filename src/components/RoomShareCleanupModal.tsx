import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import pocketApi from '../api/pocket48';
import { showDialog } from './AppDialog';
import { AppleBottomSheet } from './AppleSheet';
import { IOS_MODAL_KB_DONE_ID } from './IosKeyboardDoneAccessory';
import { Button } from './Button';
import { GlassSegmented, GlassSegmentedScroll } from './GlassSegmented';
import { GlassSurface } from './GlassSurface';
import { ScalePressable } from './Motion';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { useI18n } from '../i18n';
import { currentUserIdFrom } from '../screens/followedRooms/roomDomain';
import {
  extractArea48ShareTargets,
  loadArea48LastRun,
  type Area48ShareTarget,
} from '../services/area48Experience';
import {
  deleteRoomMessage,
  fetchQChatRoomHistory,
  type RoomLiveMessage,
} from '../services/pocketNim/qchat';
import { loadNimCredentials, peekNimCredentials } from '../services/pocketNim/credentials';
import { hydrateFollowedIdsShared, peekFollowedIdsShared } from '../services/pocketSharedData';
import { useMemberStore, useSettingsStore, useUiStore } from '../store';
import { fontFamily, radii, usePalette } from '../theme';
import type { Member, RoomMessageWire } from '../types';
import { errorMessage, unwrapList } from '../utils/data';
import { formatTimestamp } from '../utils/format';
import { memberSearchText } from '../utils/members';
import { extractRoomMessageTimeMs } from '../utils/roomCacheLogic';
import { isRoomChannelMissingError, isRoomPermissionDeniedError } from '../utils/roomGate';
import { getLogEntries } from '../utils/runtimeLog';
import {
  extractRoomDeleteSpec,
  extractRoomSenderName,
  extractRoomSenderUserId,
  extractShareExpTimestamps,
  filterSuspectedBlacklistedRooms,
  formatDeleteSpecBatch,
  getTargetMsgLimitForDepth,
  isOwnRoomMessage,
  isSharePostRoomMessage,
  parseDeleteSpecBatch,
  parseDeleteSpecToken,
  parseFlexibleTimeMs,
  resolveNextRoomScanCursor,
  type MemberRoomAccessRecord,
  type RoomScanDepth,
  type RoomShareDeleteSpec,
  type ShareExpTimePoint,
  type SuspectedBlockedRoom,
} from '../utils/roomShareCleanup';

interface Props {
  visible: boolean;
  onClose: () => void;
}

type CleanupMode = 'scan' | 'direct';
type ScanScope = 'all' | 'followed' | 'single';

interface ScanTargetRoom {
  memberKey: string;
  memberName: string;
  channelId: string;
  serverId: string;
  roomName: string;
  isSmallRoom: boolean;
  isShareTarget: boolean;
  followed: boolean;
  inGroup: boolean;
}

interface ScannedShareItem extends RoomShareDeleteSpec {
  roomName: string;
  status: 'pending' | 'deleting' | 'deleted' | 'failed';
  error?: string;
}

interface ScannedOtherShareItem extends RoomShareDeleteSpec {
  roomName: string;
  senderUid: string;
  senderName: string;
}

const MULTI_ROOM_CONCURRENCY = 6;
const PAGE_LIMIT = 100;
const EXP_JUMP_BUFFER_MS = 180_000;
const EXP_LOG_MAX_PAGES = 5;
const MAX_OTHER_SHARE_CARDS = 120;
const QCHAT_POSITIVE_ID_RE = /^[1-9]\d{0,18}$/;

function roomLiveMessageToWire(msg: RoomLiveMessage): RoomMessageWire {
  const extObj = msg.ext && typeof msg.ext === 'object' ? msg.ext : {};
  const attachmentObj = msg.attachment && typeof msg.attachment === 'object' ? msg.attachment : {};
  const rawBodys =
    msg.bodys && String(msg.bodys).trim()
      ? String(msg.bodys)
      : Object.keys(attachmentObj).length > 0
        ? JSON.stringify(attachmentObj)
        : msg.text || '';
  return {
    channelId: String(msg.channelId || ''),
    serverId: String(msg.serverId || ''),
    msgidClient: msg.msgIdClient || msg.uuid || '',
    msgIdClient: msg.msgIdClient || msg.uuid || '',
    msgidServer: msg.msgIdServer || '',
    msgIdServer: msg.msgIdServer || '',
    msgTime: msg.time || 0,
    time: msg.time || 0,
    msgType: msg.messageType || msg.msgType || 'TEXT',
    bodys: rawBodys,
    extInfo: Object.keys(extObj).length > 0 ? JSON.stringify(extObj) : '',
    ext: extObj,
    attachment: attachmentObj,
    fromAccount: msg.fromAccount || '',
    fromNick: msg.fromNick || '',
  } as RoomMessageWire;
}

function qchatErrorStatus(error: unknown): number {
  const msg = errorMessage(error);
  const match = msg.match(/[（(](\d{3,4})[)）]/);
  if (match) {
    const parsed = Number(match[1]);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

function isQChatPermissionDeniedError(error: unknown): boolean {
  if (isRoomPermissionDeniedError(error)) return true;
  const status = qchatErrorStatus(error);
  if (status === 403 || status === 2001 || status === 2002 || status === 2003) {
    return true;
  }
  const msg = errorMessage(error);
  return /读取成员房间历史消息失败.*（\s*(?:403|2001|2002|2003)\s*）/.test(msg);
}

function isQChatChannelMissingError(error: unknown): boolean {
  if (isRoomChannelMissingError(error)) return true;
  const status = qchatErrorStatus(error);
  if (status === 404) return true;
  const msg = errorMessage(error);
  return /读取成员房间历史消息失败.*（\s*404\s*）/.test(msg);
}

async function fetchQChatRoomPage(params: {
  serverId: string;
  channelId: string;
  endTime: number;
  excludeMsgId?: string;
  limit: number;
}): Promise<{
  content: { messageList: RoomMessageWire[]; nextTime: number };
  __source: 'qchat';
  __oldestMsgIdServer?: string;
  __oldestTime: number;
}> {
  const safeExclude =
    params.excludeMsgId && QCHAT_POSITIVE_ID_RE.test(params.excludeMsgId)
      ? params.excludeMsgId
      : undefined;
  const safeLimit = Math.min(100, Math.max(1, params.limit));
  const rows = await fetchQChatRoomHistory({
    serverId: params.serverId,
    channelId: params.channelId,
    endTime: params.endTime > 0 ? Math.floor(params.endTime) : 0,
    excludeMsgId: safeExclude,
    limit: safeLimit,
  });
  const converted = rows.map(roomLiveMessageToWire);
  let oldestTime = 0;
  let oldestMsgIdServer: string | undefined;
  for (const row of rows) {
    const t = Number(row.time || 0);
    const mid = String(row.msgIdServer || '').trim();
    const validMid = QCHAT_POSITIVE_ID_RE.test(mid) ? mid : undefined;
    if (t > 0 && (oldestTime === 0 || t < oldestTime)) {
      oldestTime = t;
      oldestMsgIdServer = validMid;
    } else if (t > 0 && t === oldestTime) {
      oldestMsgIdServer = validMid;
    }
  }
  const hasMore = rows.length >= safeLimit && oldestTime > 0;
  const nextTime =
    hasMore && (params.endTime <= 0 || oldestTime <= params.endTime)
      ? oldestMsgIdServer
        ? Math.floor(oldestTime)
        : Math.max(0, Math.floor(oldestTime) - 1)
      : 0;
  return {
    content: {
      messageList: converted,
      nextTime,
    },
    __source: 'qchat',
    __oldestMsgIdServer: hasMore && nextTime > 0 ? oldestMsgIdServer : undefined,
    __oldestTime: oldestTime,
  };
}
const DEPTH_OPTIONS: ReadonlyArray<{ key: RoomScanDepth; label: string; hint: string }> = [
  { key: '100', label: '100条/房', hint: '每频道快速探查近 100 条 + 经验时间点直跳' },
  { key: '300', label: '300条/房', hint: '每频道中度探查近 300 条 + 经验时间点直跳' },
  { key: '1000', label: '1000条/房', hint: '每频道深度探查近 1000 条 + 经验时间点直跳' },
  { key: 'unlimited', label: '无限查', hint: '每频道持续翻页直至历史到底（随时可点「停止扫描」）' },
];

function isMemberInGroup(m: Member): boolean {
  if (m.isInGroup === false) return false;
  const st = String(m.state || '')
    .trim()
    .toLowerCase();
  if (st === 'graduated' || st === '退团' || st === '暂休') return false;
  return true;
}

function cleanNonZeroId(raw: unknown): string {
  const s = String(raw ?? '').trim();
  return s && s !== '0' && s.toLowerCase() !== 'null' && s.toLowerCase() !== 'undefined' ? s : '';
}

function itemCompositeKey(channelId: string, msgIdClient: string): string {
  return `${channelId}|${msgIdClient}`;
}

export default function RoomShareCleanupModal({ visible, onClose }: Props) {
  const palette = usePalette();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const kbHeight = useKeyboardHeight(visible);
  const members = useMemberStore((s) => s.members);
  const token = useSettingsStore((s) => s.settings.p48Token);
  const showToast = useUiStore((s) => s.showToast);

  const [mode, setMode] = useState<CleanupMode>('scan');
  const [scanScope, setScanScope] = useState<ScanScope>('all');
  const [scanDepth, setScanDepth] = useState<RoomScanDepth>('100');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [otherCardsOpen, setOtherCardsOpen] = useState(false);
  const [roomQuery, setRoomQuery] = useState('');
  const [selectedRoom, setSelectedRoom] = useState<Member | null>(null);
  const [followedIds, setFollowedIds] = useState<Set<string>>(() => peekFollowedIdsShared(token));

  // 账号身份与线索探测（纯只读）
  const [selfUid, setSelfUid] = useState('');
  const [selfAccId, setSelfAccId] = useState('');
  const [overrideUid, setOverrideUid] = useState('');
  const [customJumpTime, setCustomJumpTime] = useState('');
  const [shareTargets, setShareTargets] = useState<Area48ShareTarget[]>([]);
  const [shareExpPoints, setShareExpPoints] = useState<ShareExpTimePoint[]>([]);
  const [localHintText, setLocalHintText] = useState('');

  const [scanning, setScanning] = useState(false);
  const [scanStatus, setScanStatus] = useState('');
  const [blockedRooms, setBlockedRooms] = useState<SuspectedBlockedRoom[]>([]);
  const [foundItems, setFoundItems] = useState<ScannedShareItem[]>([]);
  const [otherShareCards, setOtherShareCards] = useState<ScannedOtherShareItem[]>([]);
  const [selectedMsgIds, setSelectedMsgIds] = useState<Set<string>>(() => new Set());
  const [deletingSelected, setDeletingSelected] = useState(false);

  const [pasteInput, setPasteInput] = useState('');
  const [batchSpecs, setBatchSpecs] = useState<
    Array<{ channelId: string; msgIdClient: string; msgTime: number }>
  >([]);
  const [directChannelId, setDirectChannelId] = useState('');
  const [directMsgId, setDirectMsgId] = useState('');
  const [directMsgTime, setDirectMsgTime] = useState('');
  const [directBusy, setDirectBusy] = useState(false);
  const [directResult, setDirectResult] = useState<{ ok: boolean; text: string } | null>(null);

  const cancelScanRef = useRef(false);
  const deletedKeysRef = useRef<Set<string>>(new Set());
  const deletingKeysRef = useRef<Set<string>>(new Set());
  const failedErrorsRef = useRef<Map<string, string>>(new Map());
  const prevTokenRef = useRef(token);

  // 账号切换或登出时：中止进行中的扫描并清空所有扫描结果、选择状态、疑似拉黑列表与账号线索
  useEffect(() => {
    if (prevTokenRef.current === token) return;
    prevTokenRef.current = token;
    cancelScanRef.current = true;
    deletedKeysRef.current.clear();
    deletingKeysRef.current.clear();
    failedErrorsRef.current.clear();
    setScanning(false);
    setScanStatus('');
    setBlockedRooms([]);
    setFoundItems([]);
    setOtherShareCards([]);
    setOtherCardsOpen(false);
    setSelectedMsgIds(new Set());
    setSelfUid('');
    setSelfAccId('');
    setOverrideUid('');
    setShareTargets([]);
    setShareExpPoints([]);
    setLocalHintText('');
    setFollowedIds(peekFollowedIdsShared(token));
    setDirectResult(null);
  }, [token]);

  // 打开弹窗时纯只读加载：当前账号真实 UID、关注列表、官方分享候选频道、经验流水「分享」时间点、本机残留日志
  useEffect(() => {
    if (!visible || !token) return;
    let alive = true;

    void (async () => {
      const [followRes, checkRes, homeRes, nimCreds, shareTargetsRes, lastRun] = await Promise.all([
        hydrateFollowedIdsShared(token).catch(() => ({ ids: [] as string[] })),
        pocketApi.loginCheckToken(token).catch(() => null),
        pocketApi.getUserHomeInfo().catch(() => null),
        (peekNimCredentials()
          ? Promise.resolve(peekNimCredentials())
          : loadNimCredentials(false)
        ).catch(() => null),
        pocketApi.getArea48ShareTargets().catch(() => null),
        loadArea48LastRun().catch(() => null),
      ]);

      if (!alive) return;
      if (followRes.ids.length > 0) setFollowedIds(new Set(followRes.ids));

      const resolvedUid =
        cleanNonZeroId(currentUserIdFrom(checkRes)) ||
        cleanNonZeroId(currentUserIdFrom(homeRes)) ||
        cleanNonZeroId(nimCreds?.userId);
      const resolvedAccId = cleanNonZeroId(nimCreds?.accid);
      setSelfUid(resolvedUid);
      setSelfAccId(resolvedAccId);

      const targets = shareTargetsRes ? extractArea48ShareTargets(shareTargetsRes) : [];
      setShareTargets(targets);

      const logHints: string[] = [];
      try {
        const entries = getLogEntries();
        for (let i = entries.length - 1; i >= 0; i -= 1) {
          const msg = String(entries[i]?.msg || '');
          if (msg.includes('[area48] 分享目标：')) {
            logHints.push(msg.replace(/^\[area48\]\s*/, ''));
            break;
          }
        }
      } catch {}
      if (lastRun?.at && lastRun.items.some((x) => x.shared)) {
        const sharedCount = lastRun.items.filter((x) => x.shared).length;
        logHints.push(
          t('本机记录：{time} 曾触发 {count} 条分享', {
            time: formatTimestamp(lastRun.at),
            count: sharedCount,
          }),
        );
      }
      setLocalHintText(logHints.join(' · '));

      const expPages: any[] = [];
      let cursor = '0';
      for (let page = 0; page < EXP_LOG_MAX_PAGES; page += 1) {
        if (!alive) return;
        const pageRes = await pocketApi.getUserExpLog(cursor, 20).catch(() => null);
        if (!pageRes) break;
        expPages.push(pageRes);
        const root = (pageRes?.content ?? pageRes?.data ?? {}) as Record<string, any>;
        const list = Array.isArray(root?.list) ? root.list : [];
        const rawNext = String(root?.next ?? '').trim();
        const lastItem = list.length ? list[list.length - 1] : null;
        const nextCandidate = rawNext || String(lastItem?.logId ?? lastItem?.id ?? '').trim();
        if (!list.length || list.length < 20 || !nextCandidate || nextCandidate === cursor) break;
        cursor = nextCandidate;
      }
      if (!alive) return;
      const points = extractShareExpTimestamps(expPages);
      if (lastRun?.at && lastRun.items.some((x) => x.shared)) {
        const hasNear = points.some((p) => Math.abs(p.timeMs - lastRun.at) < 180_000);
        if (!hasNear) {
          points.unshift({ timeMs: lastRun.at, sourceName: t('本机任务记录'), addExp: 0 });
        }
      }
      setShareExpPoints(points);
    })();

    return () => {
      alive = false;
    };
  }, [t, token, visible]);

  useEffect(() => {
    if (!visible) {
      cancelScanRef.current = true;
      setScanning(false);
    }
  }, [visible]);

  const memberRoomList = useMemo(() => {
    const out: Array<{ member: Member; followed: boolean; inGroup: boolean }> = [];
    const seen = new Set<string>();
    for (const m of members) {
      if (!m) continue;
      const cid = cleanNonZeroId(m.channelId);
      const sid = cleanNonZeroId(m.serverId);
      if (!cid || !sid || seen.has(cid)) continue;
      seen.add(cid);
      const idCandidates = [m.id, m.userId, m.memberId].map(cleanNonZeroId).filter(Boolean);
      const followed = idCandidates.some((id) => followedIds.has(id));
      out.push({ member: m, followed, inGroup: isMemberInGroup(m) });
    }
    // 轻量排序（避免 Android Hermes 上对 970 成员做 localeCompare('zh-Hans-CN') 阻塞主线程）
    out.sort((a, b) => {
      if (a.followed !== b.followed) return a.followed ? -1 : 1;
      if (a.inGroup !== b.inGroup) return a.inGroup ? -1 : 1;
      const na = String(a.member.pinyin || a.member.ownerName || '');
      const nb = String(b.member.pinyin || b.member.ownerName || '');
      return na < nb ? -1 : na > nb ? 1 : 0;
    });
    return out;
  }, [followedIds, members]);

  // 构造完整去重频道队列，并保留成员级大/小房间归属，用于精准过滤「大房通+小房403」
  const allScanTargets = useMemo<ScanTargetRoom[]>(() => {
    const out: ScanTargetRoom[] = [];
    const seen = new Set<string>();

    const metaByChannel = new Map<
      string,
      { memberKey: string; memberName: string; isSmallRoom: boolean }
    >();
    for (const { member } of memberRoomList) {
      const mKey = cleanNonZeroId(member.id || member.userId || member.channelId);
      const mName = member.ownerName || mKey;
      const cid = cleanNonZeroId(member.channelId);
      const smallId = cleanNonZeroId(member.yklzId);
      if (cid) metaByChannel.set(cid, { memberKey: mKey, memberName: mName, isSmallRoom: false });
      if (smallId && smallId !== cid) {
        metaByChannel.set(smallId, { memberKey: mKey, memberName: mName, isSmallRoom: true });
      }
    }

    for (let i = 0; i < shareTargets.length; i += 1) {
      const st = shareTargets[i];
      const cid = cleanNonZeroId(st.channelId);
      const sid = cleanNonZeroId(st.serverId);
      if (!cid || !sid || seen.has(cid)) continue;
      seen.add(cid);
      const meta = metaByChannel.get(cid);
      const baseName = st.serverName || meta?.memberName || cid;
      out.push({
        memberKey: meta?.memberKey || `share:${cid}`,
        memberName: meta?.memberName || baseName,
        channelId: cid,
        serverId: sid,
        roomName: i === 0 ? t('{name}（默认转发目标）', { name: baseName }) : baseName,
        isSmallRoom: Boolean(meta?.isSmallRoom),
        isShareTarget: true,
        followed: true,
        inGroup: true,
      });
    }

    for (const { member, followed, inGroup } of memberRoomList) {
      const mKey = cleanNonZeroId(member.id || member.userId || member.channelId);
      const mName = member.ownerName || mKey;
      const cid = cleanNonZeroId(member.channelId);
      const sid = cleanNonZeroId(member.serverId);
      if (cid && sid && !seen.has(cid)) {
        seen.add(cid);
        out.push({
          memberKey: mKey,
          memberName: mName,
          channelId: cid,
          serverId: sid,
          roomName: mName,
          isSmallRoom: false,
          isShareTarget: false,
          followed,
          inGroup,
        });
      }
      const smallId = cleanNonZeroId(member.yklzId);
      if (smallId && sid && smallId !== cid && !seen.has(smallId)) {
        seen.add(smallId);
        out.push({
          memberKey: mKey,
          memberName: mName,
          channelId: smallId,
          serverId: sid,
          roomName: t('{name}（小房间）', { name: mName }),
          isSmallRoom: true,
          isShareTarget: false,
          followed,
          inGroup,
        });
      }
    }

    return out;
  }, [memberRoomList, shareTargets, t]);

  const followedScanTargets = useMemo(
    () => allScanTargets.filter((r) => r.followed || r.isShareTarget),
    [allScanTargets],
  );

  const singleRoomCandidates = useMemo(() => {
    const kw = roomQuery.trim().toLowerCase();
    if (!kw) return memberRoomList.slice(0, 30);
    return memberRoomList.filter((r) => memberSearchText(r.member).includes(kw)).slice(0, 24);
  }, [memberRoomList, roomQuery]);

  const isProxyMode = Boolean(
    cleanNonZeroId(overrideUid) && cleanNonZeroId(overrideUid) !== selfUid,
  );

  const handleStartScan = useCallback(async () => {
    let targetRooms: ScanTargetRoom[] = [];
    if (scanScope === 'single') {
      if (!selectedRoom) {
        showToast(t('请先选择一个成员房间'));
        return;
      }
      const mKey = cleanNonZeroId(selectedRoom.id || selectedRoom.userId || selectedRoom.channelId);
      const mName = selectedRoom.ownerName || mKey;
      const sid = cleanNonZeroId(selectedRoom.serverId);
      const cid = cleanNonZeroId(selectedRoom.channelId);
      const smallId = cleanNonZeroId(selectedRoom.yklzId);
      if (cid && sid) {
        targetRooms.push({
          memberKey: mKey,
          memberName: mName,
          channelId: cid,
          serverId: sid,
          roomName: mName,
          isSmallRoom: false,
          isShareTarget: false,
          followed: true,
          inGroup: true,
        });
      }
      if (smallId && sid && smallId !== cid) {
        targetRooms.push({
          memberKey: mKey,
          memberName: mName,
          channelId: smallId,
          serverId: sid,
          roomName: t('{name}（小房间）', { name: mName }),
          isSmallRoom: true,
          isShareTarget: false,
          followed: true,
          inGroup: true,
        });
      }
    } else if (scanScope === 'followed') {
      targetRooms = followedScanTargets;
      if (!targetRooms.length) {
        showToast(t('暂无已关注房间，可切换「全团房间」'));
        return;
      }
    } else {
      targetRooms = allScanTargets;
      if (!targetRooms.length) {
        showToast(t('成员房间库为空，请先刷新成员列表'));
        return;
      }
    }

    cancelScanRef.current = false;
    deletedKeysRef.current.clear();
    deletingKeysRef.current.clear();
    failedErrorsRef.current.clear();
    setScanning(true);
    setBlockedRooms([]);
    setFoundItems([]);
    setOtherShareCards([]);
    setOtherCardsOpen(false);
    setSelectedMsgIds(new Set());
    setScanStatus(t('正在校验账号身份…'));

    try {
      let targetUid = cleanNonZeroId(overrideUid);
      let targetAccId = '';
      if (!targetUid || (selfUid && targetUid === selfUid)) {
        let resolvedUid = selfUid;
        let resolvedAccId = selfAccId;
        if (!resolvedUid || !resolvedAccId) {
          const [checkRes, homeRes, nimCreds] = await Promise.all([
            resolvedUid
              ? Promise.resolve(null)
              : pocketApi.loginCheckToken(token).catch(() => null),
            resolvedUid ? Promise.resolve(null) : pocketApi.getUserHomeInfo().catch(() => null),
            resolvedAccId
              ? Promise.resolve(null)
              : (peekNimCredentials()
                  ? Promise.resolve(peekNimCredentials())
                  : loadNimCredentials(false)
                ).catch(() => null),
          ]);
          if (cancelScanRef.current || prevTokenRef.current !== token) return;
          resolvedUid =
            resolvedUid ||
            cleanNonZeroId(currentUserIdFrom(checkRes)) ||
            cleanNonZeroId(currentUserIdFrom(homeRes)) ||
            cleanNonZeroId(nimCreds?.userId);
          resolvedAccId = resolvedAccId || cleanNonZeroId(nimCreds?.accid);
          if (resolvedUid) setSelfUid(resolvedUid);
          if (resolvedAccId) setSelfAccId(resolvedAccId);
        }
        if (!targetUid) targetUid = resolvedUid;
        targetAccId = resolvedAccId;
      }

      if (!targetUid && !targetAccId) {
        setScanStatus(t('未获取到有效数字 UID，请先重新登录口袋48或在高级排查中手动填写 UID'));
        return;
      }

      const jumpTimes: number[] = [];
      const customMs = parseFlexibleTimeMs(customJumpTime);
      if (customMs > 0) jumpTimes.push(customMs);
      for (const pt of shareExpPoints) {
        if (!jumpTimes.some((t0) => Math.abs(t0 - pt.timeMs) < 90_000)) {
          jumpTimes.push(pt.timeMs);
        }
      }

      const targetMsgLimit = getTargetMsgLimitForDepth(scanDepth);
      const isUnlimitedDepth = !Number.isFinite(targetMsgLimit);
      const totalRooms = targetRooms.length;
      let doneRooms = 0;
      let totalMsgs = 0;
      let qchatPages = 0;
      let httpFallbackPages = 0;
      let activeRoomProgress = '';
      const matched: ScannedShareItem[] = [];
      const otherShares: ScannedOtherShareItem[] = [];
      const seenMsgIds = new Set<string>();
      const seenOtherIds = new Set<string>();
      const memberAccessMap = new Map<string, MemberRoomAccessRecord>();
      let cursorIdx = 0;
      let lastUiUpdateAt = 0;

      // 预填每个成员的大小房间映射，便于扫完后精确区分「仅小房 403」vs「大小房均 403」
      for (const r of targetRooms) {
        let rec = memberAccessMap.get(r.memberKey);
        if (!rec) {
          rec = { memberKey: r.memberKey, memberName: r.memberName };
          memberAccessMap.set(r.memberKey, rec);
        }
        if (r.isSmallRoom) rec.smallChannelId = r.channelId;
        else rec.bigChannelId = r.channelId;
      }

      const computeBlocked = () =>
        filterSuspectedBlacklistedRooms(Array.from(memberAccessMap.values()));

      const flushProgress = (force = false) => {
        const now = Date.now();
        if (!force && now - lastUiUpdateAt < 180) return;
        lastUiUpdateAt = now;
        const suspected = computeBlocked();
        const extraParts: string[] = [];
        if (suspected.length) extraParts.push(t('疑似拉黑 {count}', { count: suspected.length }));
        if (httpFallbackPages > 0) {
          extraParts.push(
            t('QChat {qchat} 页 / HTTP回退 {http} 页', {
              qchat: qchatPages,
              http: httpFallbackPages,
            }),
          );
        } else if (qchatPages > 0) {
          extraParts.push(t('QChat {qchat} 页', { qchat: qchatPages }));
        }
        if (activeRoomProgress) extraParts.push(activeRoomProgress);
        const extra = extraParts.length ? ` · ${extraParts.join(' · ')}` : '';
        setScanStatus(
          t(
            '[UID {uid}] 探查 {done}/{total} 频道（已扫 {msgs} 条 · 命中本人 {mine} · 他人转发卡 {other}{extra}）',
            {
              uid: targetUid || '-',
              done: doneRooms,
              total: totalRooms,
              msgs: totalMsgs,
              mine: matched.length,
              other: otherShares.length,
              extra,
            },
          ),
        );
      };

      const ingestMessages = (
        room: ScanTargetRoom,
        rawList: RoomMessageWire[],
      ): { oldestTime: number; addedMine: boolean; addedOther: boolean } => {
        let oldestTime = 0;
        let addedMine = false;
        let addedOther = false;
        for (const msg of rawList) {
          const ms = extractRoomMessageTimeMs(msg);
          if (ms > 0 && (oldestTime === 0 || ms < oldestTime)) {
            oldestTime = ms;
          }
          if (!isSharePostRoomMessage(msg)) continue;
          const spec = extractRoomDeleteSpec(msg, room.channelId, room.serverId);
          if (!spec) continue;

          const itemKey = itemCompositeKey(spec.channelId, spec.msgIdClient);
          if (isOwnRoomMessage(msg, { userId: targetUid, accId: targetAccId })) {
            if (seenMsgIds.has(itemKey)) continue;
            seenMsgIds.add(itemKey);
            matched.push({
              ...spec,
              roomName: room.roomName,
              status: 'pending',
            });
            addedMine = true;
          } else if (otherShares.length < MAX_OTHER_SHARE_CARDS && !seenOtherIds.has(itemKey)) {
            seenOtherIds.add(itemKey);
            otherShares.push({
              ...spec,
              roomName: room.roomName,
              senderUid: extractRoomSenderUserId(msg),
              senderName: extractRoomSenderName(msg),
            });
            addedOther = true;
          }
        }
        return { oldestTime, addedMine, addedOther };
      };

      const mergeWithLiveStatuses = (list: ScannedShareItem[]): ScannedShareItem[] =>
        list
          .map((item) => {
            const key = itemCompositeKey(item.channelId, item.msgIdClient);
            if (deletedKeysRef.current.has(key)) {
              return { ...item, status: 'deleted' as const, error: '' };
            }
            if (deletingKeysRef.current.has(key)) {
              return { ...item, status: 'deleting' as const, error: '' };
            }
            if (failedErrorsRef.current.has(key)) {
              return {
                ...item,
                status: 'failed' as const,
                error: failedErrorsRef.current.get(key) || '',
              };
            }
            return item;
          })
          .sort((a, b) => b.msgTime - a.msgTime);

      const pushMineSnapshot = () => {
        const snapshot = mergeWithLiveStatuses(matched);
        setFoundItems((prev) => {
          const prevStatusByKey = new Map<
            string,
            { status: ScannedShareItem['status']; error?: string }
          >();
          for (const p of prev) {
            prevStatusByKey.set(itemCompositeKey(p.channelId, p.msgIdClient), {
              status: p.status,
              error: p.error,
            });
          }
          return snapshot.map((item) => {
            const key = itemCompositeKey(item.channelId, item.msgIdClient);
            const prevState = prevStatusByKey.get(key);
            if (prevState?.status === 'deleted' || deletedKeysRef.current.has(key)) {
              return { ...item, status: 'deleted', error: '' };
            }
            if (prevState?.status === 'deleting' || deletingKeysRef.current.has(key)) {
              return { ...item, status: 'deleting', error: '' };
            }
            return item;
          });
        });
        setSelectedMsgIds((prev) => {
          const next = new Set(prev);
          for (const item of snapshot) {
            const key = itemCompositeKey(item.channelId, item.msgIdClient);
            if (item.status === 'pending' && !deletedKeysRef.current.has(key)) {
              next.add(key);
            } else if (item.status === 'deleted' || deletedKeysRef.current.has(key)) {
              next.delete(key);
            }
          }
          return next;
        });
      };

      const markAccess = (
        room: ScanTargetRoom,
        status: 'ok' | '403' | 'other',
        reason?: string,
      ) => {
        const rec = memberAccessMap.get(room.memberKey);
        if (!rec) return;
        if (room.isSmallRoom) rec.smallStatus = status;
        else rec.bigStatus = status;
        if (status === '403' && reason && !rec.reason) rec.reason = reason;
      };

      const fetchStrictOrQChatPage = async (params: {
        channelId: string;
        serverId: string;
        nextTime: number;
        limit: number;
        excludeMsgId?: string;
      }): Promise<any> => {
        const canQChat =
          QCHAT_POSITIVE_ID_RE.test(params.serverId) && QCHAT_POSITIVE_ID_RE.test(params.channelId);

        if (canQChat) {
          try {
            const qres = await fetchQChatRoomPage({
              serverId: params.serverId,
              channelId: params.channelId,
              endTime: params.nextTime,
              excludeMsgId: params.excludeMsgId,
              limit: params.limit,
            });
            qchatPages += 1;
            return qres;
          } catch (qErr) {
            if (isQChatPermissionDeniedError(qErr) || isQChatChannelMissingError(qErr)) {
              throw qErr;
            }
            // QChat 不可用或非权限类异常时回退 HTTP
          }
        }

        try {
          const httpRes = await pocketApi.getRoomAllMessagesStrict({
            channelId: params.channelId,
            serverId: params.serverId,
            nextTime: params.nextTime,
            limit: params.limit,
          });
          httpFallbackPages += 1;
          return httpRes;
        } catch (pageErr: any) {
          if (isQChatPermissionDeniedError(pageErr) || isQChatChannelMissingError(pageErr)) {
            throw pageErr;
          }
          if (cancelScanRef.current) throw pageErr;

          await new Promise((r) => setTimeout(r, 350));
          const retryRes = await pocketApi.getRoomAllMessagesStrict({
            channelId: params.channelId,
            serverId: params.serverId,
            nextTime: params.nextTime,
            limit: params.limit,
          });
          httpFallbackPages += 1;
          return retryRes;
        }
      };

      const scanOneRoom = async (room: ScanTargetRoom) => {
        const { channelId, serverId } = room;
        if (!channelId || !serverId) return;
        let nextTime = 0;
        let qchatExcludeMsgId: string | undefined;
        let earliestScannedTime = Number.MAX_SAFE_INTEGER;
        let roomFailedAuth = false;
        let roomMsgsScanned = 0;
        let reachedRoomEnd = false;
        const seenCursors = new Set<number>();
        const visitedQChatCursors = new Set<string>();
        const seenRoomMsgKeys = new Set<string>();

        try {
          let page = 0;
          while (roomMsgsScanned < targetMsgLimit) {
            if (cancelScanRef.current) break;
            page += 1;

            const res = await fetchStrictOrQChatPage({
              channelId,
              serverId,
              nextTime,
              limit: PAGE_LIMIT,
              excludeMsgId: qchatExcludeMsgId,
            });

            markAccess(room, 'ok');
            const rawList = unwrapList(res) as RoomMessageWire[];
            if (!rawList.length) {
              reachedRoomEnd = true;
              break;
            }

            let newInPage = 0;
            for (const msg of rawList) {
              const r = msg as Record<string, any>;
              const k = String(
                r.msgidClient ??
                  r.msgIdClient ??
                  r.msgidServer ??
                  r.msgId ??
                  `${extractRoomMessageTimeMs(msg)}:${r.bodys ?? ''}`,
              );
              if (!seenRoomMsgKeys.has(k)) {
                seenRoomMsgKeys.add(k);
                newInPage += 1;
              }
            }

            roomMsgsScanned += newInPage > 0 ? newInPage : rawList.length;
            totalMsgs += newInPage > 0 ? newInPage : rawList.length;
            const { oldestTime, addedMine, addedOther } = ingestMessages(room, rawList);
            if (oldestTime > 0 && oldestTime < earliestScannedTime) {
              earliestScannedTime = oldestTime;
            }
            if (addedMine) pushMineSnapshot();
            if (addedOther) {
              setOtherShareCards([...otherShares].sort((a, b) => b.msgTime - a.msgTime));
            }

            if (page > 1 || scanScope === 'single' || isUnlimitedDepth) {
              activeRoomProgress = t('当前 {name} 第{page}页({count}条)', {
                name: room.roomName,
                page,
                count: roomMsgsScanned,
              });
              flushProgress(false);
            }

            if (roomMsgsScanned >= targetMsgLimit) break;
            if (newInPage === 0 && page > 1) {
              reachedRoomEnd = true;
              break;
            }

            if (res?.__source === 'qchat') {
              const qNextTime = Number(res?.content?.nextTime || 0);
              const qExcludeRaw = String(res?.__oldestMsgIdServer || '').trim();
              const qExclude = QCHAT_POSITIVE_ID_RE.test(qExcludeRaw) ? qExcludeRaw : undefined;
              const qOldestTime = Number(res?.__oldestTime || oldestTime || 0);
              if (qNextTime <= 0 || qOldestTime <= 0) {
                reachedRoomEnd = true;
                break;
              }
              const visitKey = `${qOldestTime}:${qExclude || ''}`;
              if (visitedQChatCursors.has(visitKey)) {
                reachedRoomEnd = true;
                break;
              }
              visitedQChatCursors.add(visitKey);
              if (qNextTime < nextTime || nextTime === 0) {
                seenCursors.add(qNextTime);
              }
              nextTime = qNextTime;
              qchatExcludeMsgId = qExclude;
              continue;
            }
            qchatExcludeMsgId = undefined;

            const content = (res && (res.content || res.data)) || {};
            const respNextRaw =
              content?.nextTime ?? content?.data?.nextTime ?? (res as any)?.nextTime;
            const candidateNext = resolveNextRoomScanCursor({
              prevNextTime: nextTime,
              respNextTime: respNextRaw,
              oldestMsgTime: oldestTime,
              pageCount: rawList.length,
              seenCursors,
            });
            if (!candidateNext) {
              reachedRoomEnd = true;
              break;
            }
            seenCursors.add(candidateNext);
            nextTime = candidateNext;
          }

          if (!reachedRoomEnd) {
            const jumpQuota =
              scanScope === 'single' || room.isShareTarget || room.followed
                ? 6
                : scanDepth !== '100'
                  ? 2
                  : 1;
            const activeJumps = jumpTimes.slice(0, jumpQuota);
            for (const targetTs of activeJumps) {
              if (cancelScanRef.current || roomFailedAuth) break;
              if (
                earliestScannedTime !== Number.MAX_SAFE_INTEGER &&
                earliestScannedTime <= targetTs - 60_000
              ) {
                continue;
              }
              try {
                const res = await fetchStrictOrQChatPage({
                  channelId,
                  serverId,
                  nextTime: targetTs + EXP_JUMP_BUFFER_MS,
                  limit: PAGE_LIMIT,
                });
                const rawList = unwrapList(res) as RoomMessageWire[];
                if (!rawList.length) continue;
                totalMsgs += rawList.length;
                const { addedMine, addedOther } = ingestMessages(room, rawList);
                if (addedMine) pushMineSnapshot();
                if (addedOther) {
                  setOtherShareCards([...otherShares].sort((a, b) => b.msgTime - a.msgTime));
                }
              } catch {
                // 经验时间点直跳失败不得覆盖已标记为 ok 的房间访问状态，避免误报 403/拉黑
              }
            }
          }
        } catch (err: any) {
          roomFailedAuth = true;
          if (isQChatPermissionDeniedError(err)) {
            markAccess(room, '403', errorMessage(err));
          } else {
            markAccess(room, 'other');
          }
        } finally {
          doneRooms += 1;
          if (doneRooms >= totalRooms) activeRoomProgress = '';
          flushProgress(false);
        }
      };

      const concurrency = scanScope === 'single' ? 1 : Math.min(MULTI_ROOM_CONCURRENCY, totalRooms);
      const workers = Array.from({ length: concurrency }, async () => {
        while (!cancelScanRef.current) {
          const idx = cursorIdx;
          cursorIdx += 1;
          if (idx >= targetRooms.length) break;
          await scanOneRoom(targetRooms[idx]);
        }
      });

      await Promise.all(workers);

      const finalItems = mergeWithLiveStatuses(matched);
      const finalOthers = [...otherShares].sort((a, b) => b.msgTime - a.msgTime);
      const finalBlocked = computeBlocked();
      if (prevTokenRef.current === token) {
        setFoundItems(finalItems);
        setOtherShareCards(finalOthers);
        setBlockedRooms(finalBlocked);
        const prefix = cancelScanRef.current ? t('已停止探查') : t('探查完成');
        const extraParts: string[] = [];
        if (finalOthers.length) {
          extraParts.push(t('全房他人转发卡 {count} 条', { count: finalOthers.length }));
        }
        extraParts.push(
          finalBlocked.length
            ? t('疑似拉黑 {count} 位成员', { count: finalBlocked.length })
            : t('无大小房均 403 成员'),
        );
        if (httpFallbackPages > 0) {
          extraParts.push(
            t('QChat {qchat} 页 / HTTP回退 {http} 页', {
              qchat: qchatPages,
              http: httpFallbackPages,
            }),
          );
        } else if (qchatPages > 0) {
          extraParts.push(t('QChat {qchat} 页', { qchat: qchatPages }));
        }
        const extra = extraParts.length ? ` · ${extraParts.join(' · ')}` : '';
        setScanStatus(
          t(
            '{prefix}（UID {uid}）：共扫 {done}/{total} 频道（{msgs} 条消息），命中本人转发 {mine} 条{extra}',
            {
              prefix,
              uid: targetUid || '-',
              done: doneRooms,
              total: totalRooms,
              msgs: totalMsgs,
              mine: finalItems.length,
              extra,
            },
          ),
        );
      }
    } catch (err: any) {
      setScanStatus(t('探查失败：{msg}', { msg: errorMessage(err) }));
    } finally {
      setScanning(false);
    }
  }, [
    allScanTargets,
    customJumpTime,
    followedScanTargets,
    overrideUid,
    scanDepth,
    scanScope,
    selectedRoom,
    selfAccId,
    selfUid,
    shareExpPoints,
    showToast,
    t,
    token,
  ]);

  const toggleSelectItem = useCallback((channelId: string, msgIdClient: string) => {
    const key = itemCompositeKey(channelId, msgIdClient);
    setSelectedMsgIds((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const selectableItems = useMemo(
    () => foundItems.filter((x) => x.status === 'pending' || x.status === 'failed'),
    [foundItems],
  );

  const selectedTargets = useMemo(
    () =>
      selectableItems.filter((x) =>
        selectedMsgIds.has(itemCompositeKey(x.channelId, x.msgIdClient)),
      ),
    [selectableItems, selectedMsgIds],
  );

  const allSelected =
    selectableItems.length > 0 && selectedTargets.length === selectableItems.length;

  const handleToggleSelectAll = useCallback(() => {
    if (allSelected) {
      setSelectedMsgIds(new Set());
    } else {
      setSelectedMsgIds(
        new Set(selectableItems.map((x) => itemCompositeKey(x.channelId, x.msgIdClient))),
      );
    }
  }, [allSelected, selectableItems]);

  const handleCopySelectedSpecs = useCallback(() => {
    if (!selectedTargets.length) return;
    const text = formatDeleteSpecBatch(selectedTargets);
    Clipboard.setString(text);
    showToast(
      t('已复制 {count} 条删帖参数，可切回原号在「按参数直删」粘贴批量删除', {
        count: selectedTargets.length,
      }),
    );
  }, [selectedTargets, showToast, t]);

  const deleteSingleItem = useCallback(async (item: ScannedShareItem): Promise<boolean> => {
    const key = itemCompositeKey(item.channelId, item.msgIdClient);
    deletingKeysRef.current.add(key);
    failedErrorsRef.current.delete(key);
    setFoundItems((prev) =>
      prev.map((x) =>
        itemCompositeKey(x.channelId, x.msgIdClient) === key
          ? { ...x, status: 'deleting', error: '' }
          : x,
      ),
    );
    try {
      await deleteRoomMessage({
        channelId: item.channelId,
        msgIdClient: item.msgIdClient,
        msgTime: item.msgTime,
      });
      deletingKeysRef.current.delete(key);
      deletedKeysRef.current.add(key);
      setFoundItems((prev) =>
        prev.map((x) =>
          itemCompositeKey(x.channelId, x.msgIdClient) === key
            ? { ...x, status: 'deleted', error: '' }
            : x,
        ),
      );
      setSelectedMsgIds((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
      return true;
    } catch (err: any) {
      const msg = errorMessage(err);
      deletingKeysRef.current.delete(key);
      failedErrorsRef.current.set(key, msg);
      setFoundItems((prev) =>
        prev.map((x) =>
          itemCompositeKey(x.channelId, x.msgIdClient) === key
            ? { ...x, status: 'failed', error: msg }
            : x,
        ),
      );
      return false;
    }
  }, []);

  const handleDeleteSelected = useCallback(() => {
    if (!selectedTargets.length || deletingSelected) return;
    const targetsSnapshot = [...selectedTargets];
    showDialog(
      t('删除所选转发'),
      t('确定撤回并删除选中的 {count} 条转发消息吗？', { count: targetsSnapshot.length }),
      [
        { text: t('取消'), style: 'cancel' },
        {
          text: t('删除'),
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setDeletingSelected(true);
              let okCount = 0;
              let failCount = 0;
              try {
                for (const item of targetsSnapshot) {
                  const ok = await deleteSingleItem(item);
                  if (ok) okCount += 1;
                  else failCount += 1;
                }
                showToast(
                  failCount === 0
                    ? t('已删除所选 {count} 条转发消息', { count: okCount })
                    : t('删除完成：成功 {ok} 条，失败 {fail} 条', {
                        ok: okCount,
                        fail: failCount,
                      }),
                );
              } finally {
                setDeletingSelected(false);
              }
            })();
          },
        },
      ],
    );
  }, [deleteSingleItem, deletingSelected, selectedTargets, showToast, t]);

  const applyPastedSpec = useCallback(
    (raw: string) => {
      setPasteInput(raw);
      const batch = parseDeleteSpecBatch(raw);
      setBatchSpecs(batch);
      const first = batch[0] || parseDeleteSpecToken(raw);
      if (first) {
        setDirectChannelId(first.channelId);
        setDirectMsgId(first.msgIdClient);
        setDirectMsgTime(String(first.msgTime));
        setDirectResult(null);
        showToast(
          batch.length > 1
            ? t('已自动识别 {count} 条删帖参数，可直接批量尝试删除', { count: batch.length })
            : t('已自动识别并填入删帖参数'),
        );
      }
    },
    [showToast, t],
  );

  const handlePasteFromClipboard = useCallback(async () => {
    try {
      const text = await Clipboard.getString();
      if (!text.trim()) {
        showToast(t('剪贴板为空'));
        return;
      }
      applyPastedSpec(text);
    } catch {
      showToast(t('读取剪贴板失败'));
    }
  }, [applyPastedSpec, showToast, t]);

  const handleDirectDelete = useCallback(async () => {
    if (directBusy) return;
    if (batchSpecs.length > 1) {
      setDirectBusy(true);
      setDirectResult(null);
      let okCount = 0;
      const failLines: string[] = [];
      try {
        for (const spec of batchSpecs) {
          try {
            await deleteRoomMessage(spec);
            okCount += 1;
          } catch (err: any) {
            failLines.push(`${spec.channelId}: ${errorMessage(err)}`);
          }
        }
        setDirectResult({
          ok: failLines.length === 0,
          text:
            failLines.length === 0
              ? t('批量删除完成：{count} 条全部成功。', { count: okCount })
              : t('批量完成：成功 {ok} 条，失败 {fail} 条。\n{lines}', {
                  ok: okCount,
                  fail: failLines.length,
                  lines: failLines.slice(0, 5).join('\n'),
                }),
        });
      } finally {
        setDirectBusy(false);
      }
      return;
    }

    const cid = directChannelId.trim();
    const mid = directMsgId.trim();
    const ms = parseFlexibleTimeMs(directMsgTime);
    if (!/^\d+$/.test(cid)) {
      showToast(t('请填写正确的数字 channelId'));
      return;
    }
    if (!mid) {
      showToast(t('请填写消息 ID（msgIdClient）'));
      return;
    }
    if (!ms) {
      showToast(t('请填写消息时间（毫秒时间戳或 YYYY-MM-DD HH:mm:ss）'));
      return;
    }

    setDirectBusy(true);
    setDirectResult(null);
    try {
      await deleteRoomMessage({
        channelId: cid,
        msgIdClient: mid,
        msgTime: ms,
      });
      setDirectResult({ ok: true, text: t('服务端已返回成功，该转发消息已删除。') });
      showToast(t('已删除'));
    } catch (err: any) {
      setDirectResult({
        ok: false,
        text: t('服务端拒绝删除：{msg}', { msg: errorMessage(err) }),
      });
    } finally {
      setDirectBusy(false);
    }
  }, [batchSpecs, directBusy, directChannelId, directMsgId, directMsgTime, showToast, t]);

  const modeOptions = useMemo(
    () => [
      { key: 'scan' as const, label: t('全团探查清理') },
      { key: 'direct' as const, label: t('按参数直删') },
    ],
    [t],
  );

  const scopeOptions = useMemo(
    () => [
      { key: 'all' as const, label: `${t('全团房间')} (${allScanTargets.length})` },
      { key: 'followed' as const, label: `${t('已关注')} (${followedScanTargets.length})` },
      { key: 'single' as const, label: t('单房间') },
    ],
    [allScanTargets.length, followedScanTargets.length, t],
  );

  return (
    <AppleBottomSheet
      visible={visible}
      onClose={onClose}
      backdropColor="rgba(0,0,0,0.48)"
      radius={24}
      sheetStyle={[
        styles.sheet,
        {
          backgroundColor: palette.surface,
          borderColor: palette.innerStroke,
          paddingBottom: kbHeight > 0 ? kbHeight + 12 : Math.max(24, insets.bottom + 12),
        },
      ]}
    >
      <View style={styles.header}>
        <Text style={[styles.title, { color: palette.label }]}>{t('清理房间转发消息')}</Text>
        <ScalePressable
          pressedScale={0.92}
          onPress={onClose}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          style={[styles.closeBtn, { backgroundColor: palette.fill2 }]}
        >
          <MaterialCommunityIcons name="close" size={18} color={palette.labelSecondary} />
        </ScalePressable>
      </View>

      <Text style={[styles.desc, { color: palette.labelSecondary }]}>
        {t('仅筛选你本人发送的转发卡片（帖子 / 直播回放），勾选后选择删除，不影响普通发言')}
      </Text>

      <GlassSegmented
        options={modeOptions}
        value={mode}
        onChange={setMode}
        height={36}
        frostedOnly
      />

      <ScrollView
        style={styles.body}
        contentContainerStyle={styles.bodyContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {mode === 'scan' ? (
          <>
            <GlassSurface
              radius={14}
              role="card"
              frostedOnly
              style={[styles.clueCard, { backgroundColor: palette.fill2 }]}
            >
              <View style={styles.clueRow}>
                <Text style={[styles.clueText, { color: palette.label }]}>
                  {t('当前账号 UID：{uid}', { uid: selfUid || t('获取中…') })}
                </Text>
                {selfUid ? (
                  <ScalePressable
                    pressedScale={0.95}
                    onPress={() => {
                      Clipboard.setString(selfUid);
                      showToast(t('已复制 UID：{uid}', { uid: selfUid }));
                    }}
                    style={[styles.miniPill, { backgroundColor: palette.tintSoft }]}
                  >
                    <Text style={[styles.miniPillText, { color: palette.tint }]}>
                      {t('复制 UID')}
                    </Text>
                  </ScalePressable>
                ) : null}
              </View>
              {shareTargets.length > 0 ? (
                <Text style={[styles.clueSub, { color: palette.tint }]}>
                  {t('旧版默认转发频道：{name}（已置顶优先探查，共 {count} 个官方分享频道）', {
                    name: shareTargets[0].serverName || shareTargets[0].channelId,
                    count: shareTargets.length,
                  })}
                </Text>
              ) : null}
              {shareExpPoints.length > 0 ? (
                <Text style={[styles.clueSub, { color: palette.labelSecondary }]}>
                  {t(
                    '经验流水检测到 {count} 个分享时间点（最近：{times}），探查时将自动直跳这些时间窗口。',
                    {
                      count: shareExpPoints.length,
                      times: shareExpPoints
                        .slice(0, 3)
                        .map((p) => formatTimestamp(p.timeMs))
                        .join(', '),
                    },
                  )}
                </Text>
              ) : (
                <Text style={[styles.clueSub, { color: palette.labelTertiary }]}>
                  {t(
                    '纯只读查询历史消息（绝不往房间发消息）；大房通小房 403 自动略过，仅展示大小房均 403 的疑似拉黑成员。',
                  )}
                </Text>
              )}
              {localHintText ? (
                <Text style={[styles.clueSub, { color: palette.labelSecondary }]}>
                  {localHintText}
                </Text>
              ) : null}
            </GlassSurface>

            <GlassSegmentedScroll
              options={scopeOptions}
              value={scanScope}
              onChange={(nextScope) => {
                setScanScope(nextScope);
                if (nextScope === 'single' && scanDepth === '100') {
                  setScanDepth('1000');
                }
              }}
              height={32}
              labelFontSize={12}
              cellPaddingHorizontal={12}
              frostedOnly
            />

            {/* 折叠式高级选项：各占整行，彻底避免小屏输入提示文字截断 */}
            <ScalePressable
              pressedScale={0.98}
              activeOpacity={0.78}
              onPress={() => setAdvancedOpen((v) => !v)}
              style={[styles.advancedToggle, { backgroundColor: palette.fill2 }]}
            >
              <MaterialCommunityIcons
                name="tune-variant"
                size={15}
                color={overrideUid || customJumpTime ? palette.tint : palette.labelSecondary}
              />
              <Text
                style={[
                  styles.advancedToggleText,
                  { color: overrideUid || customJumpTime ? palette.tint : palette.labelSecondary },
                ]}
              >
                {overrideUid || customJumpTime
                  ? t('高级排查已启用（{details}）', {
                      details: [
                        overrideUid ? t('代查 {uid}', { uid: overrideUid }) : '',
                        customJumpTime ? t('直跳 {time}', { time: customJumpTime }) : '',
                      ]
                        .filter(Boolean)
                        .join(' · '),
                    })
                  : t('高级排查：小号代查大号 / 指定历史时间直跳')}
              </Text>
              <MaterialCommunityIcons
                name={advancedOpen ? 'chevron-up' : 'chevron-down'}
                size={17}
                color={palette.labelTertiary}
              />
            </ScalePressable>

            {advancedOpen ? (
              <View style={styles.advancedBox}>
                <View
                  style={[
                    styles.inputBox,
                    { backgroundColor: palette.fill2, borderColor: palette.hairline },
                  ]}
                >
                  <TextInput
                    value={overrideUid}
                    onChangeText={setOverrideUid}
                    placeholder={t('代查大号 UID（小号查拉黑房用）')}
                    placeholderTextColor={palette.labelTertiary}
                    style={[styles.textInput, { color: palette.label }]}
                    keyboardType="number-pad"
                    keyboardAppearance={palette.name}
                    inputAccessoryViewID={Platform.OS === 'ios' ? IOS_MODAL_KB_DONE_ID : undefined}
                  />
                  {overrideUid ? (
                    <ScalePressable pressedScale={0.9} onPress={() => setOverrideUid('')}>
                      <MaterialCommunityIcons
                        name="close-circle"
                        size={15}
                        color={palette.labelTertiary}
                      />
                    </ScalePressable>
                  ) : null}
                </View>
                <View
                  style={[
                    styles.inputBox,
                    { backgroundColor: palette.fill2, borderColor: palette.hairline },
                  ]}
                >
                  <TextInput
                    value={customJumpTime}
                    onChangeText={setCustomJumpTime}
                    placeholder={t('直跳时间 2026-12-18 10:55')}
                    placeholderTextColor={palette.labelTertiary}
                    style={[styles.textInput, { color: palette.label }]}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                  {customJumpTime ? (
                    <ScalePressable pressedScale={0.9} onPress={() => setCustomJumpTime('')}>
                      <MaterialCommunityIcons
                        name="close-circle"
                        size={15}
                        color={palette.labelTertiary}
                      />
                    </ScalePressable>
                  ) : null}
                </View>
              </View>
            ) : null}

            <View style={styles.depthSection}>
              <View style={styles.depthPillsRow}>
                {DEPTH_OPTIONS.map((opt) => {
                  const active = scanDepth === opt.key;
                  return (
                    <ScalePressable
                      key={opt.key}
                      pressedScale={0.95}
                      onPress={() => setScanDepth(opt.key)}
                      style={[
                        styles.depthPill,
                        { backgroundColor: active ? palette.tintSoft : palette.fill2 },
                      ]}
                    >
                      <Text
                        style={[
                          styles.depthPillText,
                          { color: active ? palette.tint : palette.labelSecondary },
                        ]}
                      >
                        {t(opt.label)}
                      </Text>
                    </ScalePressable>
                  );
                })}
              </View>
              <Text style={[styles.depthHint, { color: palette.labelTertiary }]}>
                {t(DEPTH_OPTIONS.find((o) => o.key === scanDepth)?.hint || '')}
              </Text>
            </View>

            {scanScope === 'single' ? (
              <>
                <View
                  style={[
                    styles.inputBox,
                    { backgroundColor: palette.fill2, borderColor: palette.hairline },
                  ]}
                >
                  <MaterialCommunityIcons name="magnify" size={16} color={palette.labelTertiary} />
                  <TextInput
                    value={roomQuery}
                    onChangeText={setRoomQuery}
                    placeholder={t('搜索要扫描的成员房间（支持拼音首字母）')}
                    placeholderTextColor={palette.labelTertiary}
                    style={[styles.textInput, { color: palette.label }]}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                  {roomQuery ? (
                    <ScalePressable pressedScale={0.9} onPress={() => setRoomQuery('')}>
                      <MaterialCommunityIcons
                        name="close-circle"
                        size={15}
                        color={palette.labelTertiary}
                      />
                    </ScalePressable>
                  ) : null}
                </View>

                <View style={styles.roomChipsWrap}>
                  {singleRoomCandidates.map(({ member }) => {
                    const active = selectedRoom?.channelId === member.channelId;
                    return (
                      <ScalePressable
                        key={String(member.channelId)}
                        pressedScale={0.95}
                        onPress={() => {
                          setSelectedRoom(member);
                          setDirectChannelId(String(member.channelId || ''));
                        }}
                        style={[
                          styles.roomChip,
                          { backgroundColor: active ? palette.tint : palette.fill2 },
                        ]}
                      >
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.roomChipText,
                            { color: active ? palette.onTint : palette.label },
                          ]}
                        >
                          {member.ownerName}
                        </Text>
                      </ScalePressable>
                    );
                  })}
                </View>
              </>
            ) : null}

            <View style={styles.actionRow}>
              <Button
                title={scanning ? t('停止扫描') : t('开始探查')}
                variant={scanning ? 'tinted' : 'filled'}
                onPress={() => {
                  if (scanning) {
                    cancelScanRef.current = true;
                  } else {
                    void handleStartScan();
                  }
                }}
                style={styles.actionBtnFlex}
              />
              {selectableItems.length > 0 ? (
                isProxyMode ? (
                  <Button
                    title={t('复制删帖参数 ({count})', { count: selectedTargets.length })}
                    variant="tinted"
                    disabled={selectedTargets.length === 0}
                    onPress={handleCopySelectedSpecs}
                    style={styles.actionBtnFlex}
                  />
                ) : (
                  <Button
                    title={t('删除已选 ({count})', { count: selectedTargets.length })}
                    variant="tinted"
                    loading={deletingSelected}
                    disabled={selectedTargets.length === 0}
                    onPress={handleDeleteSelected}
                    style={styles.actionBtnFlex}
                  />
                )
              ) : null}
            </View>

            {scanStatus ? (
              <Text style={[styles.statusLine, { color: palette.labelSecondary }]}>
                {scanStatus}
              </Text>
            ) : null}

            {blockedRooms.length > 0 ? (
              <GlassSurface
                radius={14}
                role="card"
                frostedOnly
                style={[styles.hintCard, { backgroundColor: palette.warningSoft }]}
              >
                <Text style={[styles.hintCardText, { color: palette.warning }]}>
                  {t(
                    '检测到 {count} 位成员大小房间均返回 403（已自动过滤仅小房无权限的成员）。可切未拉黑的小号登录，在「高级排查」填入大号 UID {uid} 扫出后复制删帖参数再切回原号直删：',
                    { count: blockedRooms.length, uid: selfUid || '' },
                  )}
                </Text>
                <View style={styles.roomChipsWrap}>
                  {blockedRooms.slice(0, 30).map((b) => (
                    <ScalePressable
                      key={b.channelId}
                      pressedScale={0.95}
                      onPress={() => {
                        setDirectChannelId(b.channelId);
                        setMode('direct');
                      }}
                      style={[styles.blockedChip, { backgroundColor: palette.surface }]}
                    >
                      <Text
                        numberOfLines={1}
                        style={[styles.blockedChipText, { color: palette.warning }]}
                      >
                        {b.roomName} · {b.channelId}
                      </Text>
                    </ScalePressable>
                  ))}
                </View>
              </GlassSurface>
            ) : null}

            {otherShareCards.length > 0 ? (
              <GlassSurface
                radius={14}
                role="card"
                frostedOnly
                style={[styles.otherCardsBox, { backgroundColor: palette.fill2 }]}
              >
                <ScalePressable
                  pressedScale={0.98}
                  activeOpacity={0.78}
                  onPress={() => setOtherCardsOpen((v) => !v)}
                  style={styles.otherCardsHeader}
                >
                  <Text style={[styles.otherCardsTitle, { color: palette.label }]}>
                    {t('全房扫到其他账号转发卡（{count} 条）· 点击查看是谁发的', {
                      count: otherShareCards.length,
                    })}
                  </Text>
                  <MaterialCommunityIcons
                    name={otherCardsOpen ? 'chevron-up' : 'chevron-down'}
                    size={17}
                    color={palette.labelSecondary}
                  />
                </ScalePressable>
                {otherCardsOpen ? (
                  <View style={styles.otherCardsList}>
                    {otherShareCards.map((card) => (
                      <View
                        key={`${card.channelId}:${card.msgIdClient}`}
                        style={[styles.otherCardRow, { borderTopColor: palette.hairline }]}
                      >
                        <View style={styles.itemMain}>
                          <Text style={[styles.otherCardMeta, { color: palette.labelSecondary }]}>
                            {t('{room} · {time} · 发件人：{sender}{uidInfo}', {
                              room: card.roomName,
                              time: formatTimestamp(card.msgTime),
                              sender: card.senderName || t('未知'),
                              uidInfo: card.senderUid
                                ? t(' (UID {uid})', { uid: card.senderUid })
                                : t(' (UID未携带)'),
                            })}
                          </Text>
                          <Text
                            numberOfLines={2}
                            style={[styles.otherCardSummary, { color: palette.label }]}
                          >
                            {card.summary}
                          </Text>
                        </View>
                        <ScalePressable
                          pressedScale={0.94}
                          onPress={() => {
                            Clipboard.setString(formatDeleteSpecBatch([card]));
                            showToast(t('已复制该条参数'));
                          }}
                          style={[styles.miniPill, { backgroundColor: palette.surface }]}
                        >
                          <Text style={[styles.miniPillText, { color: palette.tint }]}>
                            {t('复制参数')}
                          </Text>
                        </ScalePressable>
                      </View>
                    ))}
                  </View>
                ) : null}
              </GlassSurface>
            ) : null}

            {selectableItems.length > 0 ? (
              <View style={styles.selectBar}>
                <ScalePressable
                  pressedScale={0.96}
                  onPress={handleToggleSelectAll}
                  style={styles.selectAllBtn}
                  activeOpacity={0.75}
                >
                  <MaterialCommunityIcons
                    name={allSelected ? 'checkbox-marked' : 'checkbox-blank-outline'}
                    size={18}
                    color={allSelected ? palette.tint : palette.labelTertiary}
                  />
                  <Text style={[styles.selectAllText, { color: palette.label }]}>
                    {allSelected ? t('取消全选') : t('全选')}
                  </Text>
                </ScalePressable>
                <View style={styles.selectRightRow}>
                  {!isProxyMode && selectedTargets.length > 0 ? (
                    <ScalePressable
                      pressedScale={0.95}
                      onPress={handleCopySelectedSpecs}
                      activeOpacity={0.75}
                    >
                      <Text style={[styles.copyParamLink, { color: palette.tint }]}>
                        {t('复制参数')}
                      </Text>
                    </ScalePressable>
                  ) : null}
                  <Text style={[styles.selectCountText, { color: palette.labelTertiary }]}>
                    {t('已选 {selected} / {total} 条', {
                      selected: selectedTargets.length,
                      total: selectableItems.length,
                    })}
                  </Text>
                </View>
              </View>
            ) : null}

            {foundItems.map((item) => {
              const isSelectable = item.status === 'pending' || item.status === 'failed';
              const itemKey = itemCompositeKey(item.channelId, item.msgIdClient);
              const checked = isSelectable && selectedMsgIds.has(itemKey);
              const isLiveCard = item.shareKind === 'SHARE_LIVE';
              return (
                <GlassSurface
                  key={`${item.channelId}:${item.msgIdClient}`}
                  radius={16}
                  role="card"
                  frostedOnly
                  style={styles.itemCard}
                >
                  <ScalePressable
                    pressedScale={0.92}
                    disabled={!isSelectable}
                    onPress={() => toggleSelectItem(item.channelId, item.msgIdClient)}
                    style={styles.itemCheckWrap}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <MaterialCommunityIcons
                      name={
                        item.status === 'deleted'
                          ? 'check-circle'
                          : checked
                            ? 'checkbox-marked'
                            : 'checkbox-blank-outline'
                      }
                      size={20}
                      color={
                        item.status === 'deleted'
                          ? palette.success
                          : checked
                            ? palette.tint
                            : palette.labelTertiary
                      }
                    />
                  </ScalePressable>
                  <Pressable
                    style={styles.itemMain}
                    disabled={!isSelectable}
                    onPress={() => toggleSelectItem(item.channelId, item.msgIdClient)}
                  >
                    <View style={styles.itemHeadRow}>
                      <View style={[styles.roomTag, { backgroundColor: palette.tintSoft }]}>
                        <Text
                          numberOfLines={1}
                          style={[styles.roomTagText, { color: palette.tint }]}
                        >
                          {item.roomName}
                        </Text>
                      </View>
                      <View
                        style={[
                          styles.kindPill,
                          {
                            backgroundColor: isLiveCard ? palette.warningSoft : palette.fill2,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.kindPillText,
                            {
                              color: isLiveCard ? palette.warning : palette.labelSecondary,
                            },
                          ]}
                        >
                          {isLiveCard ? t('直播/回放') : t('帖子')}
                        </Text>
                      </View>
                      <Text style={[styles.itemMeta, { color: palette.labelTertiary }]}>
                        {formatTimestamp(item.msgTime)}
                      </Text>
                    </View>
                    <Text numberOfLines={2} style={[styles.itemSummary, { color: palette.label }]}>
                      {item.summary}
                    </Text>
                    {item.error ? (
                      <Text style={[styles.itemError, { color: palette.danger }]}>
                        {item.error}
                      </Text>
                    ) : null}
                  </Pressable>
                  {isProxyMode ? (
                    <ScalePressable
                      pressedScale={0.94}
                      onPress={() => {
                        Clipboard.setString(formatDeleteSpecBatch([item]));
                        showToast(t('已复制该条删帖参数'));
                      }}
                      style={[styles.itemBtn, { backgroundColor: palette.tintSoft }]}
                    >
                      <Text style={[styles.itemBtnText, { color: palette.tint }]}>{t('复制')}</Text>
                    </ScalePressable>
                  ) : (
                    <ScalePressable
                      pressedScale={0.94}
                      disabled={item.status === 'deleting' || item.status === 'deleted'}
                      onPress={() => void deleteSingleItem(item)}
                      style={[
                        styles.itemBtn,
                        {
                          backgroundColor:
                            item.status === 'deleted' ? palette.successSoft : palette.dangerSoft,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.itemBtnText,
                          {
                            color: item.status === 'deleted' ? palette.success : palette.danger,
                          },
                        ]}
                      >
                        {item.status === 'deleted'
                          ? t('已删')
                          : item.status === 'deleting'
                            ? t('删除中')
                            : t('删除')}
                      </Text>
                    </ScalePressable>
                  )}
                </GlassSurface>
              );
            })}
          </>
        ) : (
          <>
            <View style={styles.pasteRow}>
              <View
                style={[
                  styles.inputBox,
                  styles.pasteInputFlex,
                  { backgroundColor: palette.fill2, borderColor: palette.hairline },
                ]}
              >
                <TextInput
                  value={pasteInput}
                  onChangeText={applyPastedSpec}
                  placeholder={t('粘贴小号复制的删帖参数（自动填入）')}
                  placeholderTextColor={palette.labelTertiary}
                  style={[styles.textInput, { color: palette.label }]}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
              </View>
              <ScalePressable
                pressedScale={0.95}
                onPress={() => void handlePasteFromClipboard()}
                style={[styles.pasteBtn, { backgroundColor: palette.tintSoft }]}
              >
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.82}
                  style={[styles.pasteBtnText, { color: palette.tint }]}
                >
                  {t('从剪贴板粘贴')}
                </Text>
              </ScalePressable>
            </View>

            {batchSpecs.length > 1 ? (
              <View style={[styles.resultBox, { backgroundColor: palette.tintSoft }]}>
                <Text style={[styles.resultText, { color: palette.tint }]}>
                  {t('已识别 {count} 条删帖参数，点击下方按钮将逐条尝试删除。', {
                    count: batchSpecs.length,
                  })}
                </Text>
              </View>
            ) : null}

            <Text style={[styles.fieldLabel, { color: palette.labelSecondary }]}>
              {t('房间 channelId')}
            </Text>
            <View
              style={[
                styles.inputBox,
                { backgroundColor: palette.fill2, borderColor: palette.hairline },
              ]}
            >
              <TextInput
                value={directChannelId}
                onChangeText={(v) => {
                  setDirectChannelId(v);
                  setBatchSpecs([]);
                }}
                placeholder={t('例如：12345678')}
                placeholderTextColor={palette.labelTertiary}
                style={[styles.textInput, { color: palette.label }]}
                keyboardType="number-pad"
                keyboardAppearance={palette.name}
                inputAccessoryViewID={Platform.OS === 'ios' ? IOS_MODAL_KB_DONE_ID : undefined}
              />
            </View>

            <Text style={[styles.fieldLabel, { color: palette.labelSecondary }]}>
              {t('消息 ID（msgIdClient）')}
            </Text>
            <View
              style={[
                styles.inputBox,
                { backgroundColor: palette.fill2, borderColor: palette.hairline },
              ]}
            >
              <TextInput
                value={directMsgId}
                onChangeText={(v) => {
                  setDirectMsgId(v);
                  setBatchSpecs([]);
                }}
                placeholder={t('转发消息的 msgidClient / uuid')}
                placeholderTextColor={palette.labelTertiary}
                style={[styles.textInput, { color: palette.label }]}
                autoCapitalize="none"
                autoCorrect={false}
              />
            </View>

            <Text style={[styles.fieldLabel, { color: palette.labelSecondary }]}>
              {t('消息时间（毫秒时间戳或 YYYY-MM-DD HH:mm:ss）')}
            </Text>
            <View
              style={[
                styles.inputBox,
                { backgroundColor: palette.fill2, borderColor: palette.hairline },
              ]}
            >
              <TextInput
                value={directMsgTime}
                onChangeText={(v) => {
                  setDirectMsgTime(v);
                  setBatchSpecs([]);
                }}
                placeholder={t('例如：1797504057000')}
                placeholderTextColor={palette.labelTertiary}
                style={[styles.textInput, { color: palette.label }]}
                autoCapitalize="none"
                autoCorrect={false}
              />
            </View>

            <Button
              title={
                batchSpecs.length > 1
                  ? t('批量尝试删除 ({count})', { count: batchSpecs.length })
                  : t('尝试删除该转发消息')
              }
              variant="filled"
              loading={directBusy}
              onPress={() => void handleDirectDelete()}
            />

            {directResult ? (
              <View
                style={[
                  styles.resultBox,
                  {
                    backgroundColor: directResult.ok ? palette.successSoft : palette.dangerSoft,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.resultText,
                    { color: directResult.ok ? palette.success : palette.danger },
                  ]}
                >
                  {directResult.text}
                </Text>
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </AppleBottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: {
    maxHeight: '88%',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    gap: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    fontSize: 17,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  desc: {
    fontSize: 12,
    lineHeight: 17,
    fontFamily: fontFamily.system,
  },
  body: {
    maxHeight: 520,
  },
  bodyContent: {
    gap: 10,
    paddingBottom: 18,
  },
  clueCard: {
    padding: 11,
    gap: 5,
  },
  clueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  clueText: {
    flex: 1,
    minWidth: 0,
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  clueSub: {
    fontSize: 11.5,
    lineHeight: 16,
    fontFamily: fontFamily.system,
  },
  miniPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    flexShrink: 0,
  },
  miniPillText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  advancedToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 12,
    borderCurve: 'continuous',
  },
  advancedToggleText: {
    flex: 1,
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  advancedBox: {
    gap: 8,
  },
  depthSection: {
    gap: 5,
  },
  depthPillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  depthHint: {
    fontSize: 11.5,
    lineHeight: 16,
    fontFamily: fontFamily.system,
  },
  depthPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  depthPillText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  inputBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 38,
    paddingHorizontal: 11,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  textInput: {
    flex: 1,
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    paddingVertical: 0,
  },
  roomChipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  roomChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    maxWidth: 160,
  },
  roomChipText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  actionBtnFlex: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 136,
  },
  statusLine: {
    fontSize: 12,
    lineHeight: 17,
    fontFamily: fontFamily.system,
  },
  hintCard: {
    padding: 12,
    gap: 8,
  },
  hintCardText: {
    fontSize: 12,
    lineHeight: 18,
    fontFamily: fontFamily.system,
  },
  blockedChip: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    maxWidth: 240,
  },
  blockedChipText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  otherCardsBox: {
    padding: 11,
    gap: 8,
  },
  otherCardsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  otherCardsTitle: {
    flex: 1,
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  otherCardsList: {
    gap: 6,
  },
  otherCardRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  otherCardMeta: {
    fontSize: 11,
    lineHeight: 15,
    fontFamily: fontFamily.system,
  },
  otherCardSummary: {
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  selectBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 2,
  },
  selectAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  selectAllText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  selectRightRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  copyParamLink: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  selectCountText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
  },
  itemCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    padding: 10,
  },
  itemCheckWrap: {
    padding: 2,
  },
  itemMain: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  itemHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  roomTag: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderCurve: 'continuous',
    maxWidth: 150,
  },
  roomTagText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  kindPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderCurve: 'continuous',
    flexShrink: 0,
  },
  kindPillText: {
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  itemSummary: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  itemMeta: {
    fontSize: 11,
    fontFamily: fontFamily.system,
  },
  itemError: {
    fontSize: 11,
    fontFamily: fontFamily.system,
  },
  itemBtn: {
    paddingHorizontal: 10,
    height: 30,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemBtnText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  pasteRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  pasteInputFlex: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 160,
  },
  pasteBtn: {
    height: 38,
    paddingHorizontal: 11,
    borderRadius: 12,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  pasteBtnText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  fieldLabel: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  resultBox: {
    padding: 12,
    borderRadius: 12,
    borderCurve: 'continuous',
  },
  resultText: {
    fontSize: 12.5,
    lineHeight: 18,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
});

import React, { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { showDialog } from '../components/AppDialog';
import { AppRefreshControl } from '../components/AppRefreshControl';
import { PerfFlatList } from '../components/PerfFlatList';
import { Chat } from '@kesha-antonov/react-native-chat';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { usePocketAccountSummary } from '../hooks/usePocketAccountSummary';
import { useSystemInsets } from '../hooks/useSafeAreaInsets';
import { getComposerBottomInset, getScreenBottomPadding } from '../utils/safeAreaLayout';

import {
  ActivityIndicator,
  AppState,
  FlatList,
  Image,
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { useFocusedBackHandler } from '../hooks/useFocusedBackHandler';
import { useIosSwipeBackGuard } from '../hooks/useIosSwipeBackGuard';
import { IosEdgeSwipeBack } from '../components/IosEdgeSwipeBack';
import Reanimated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import * as ImagePicker from 'expo-image-picker';
import Clipboard from '@react-native-clipboard/clipboard';
import PlayerScreen, { buildPocketHeaders } from '../player';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import { StackNavigationProp } from '@react-navigation/stack';
import { RootStackParamList } from '../navigation/types';
import { useMemberStore, useSettingsStore, useUiStore } from '../store';
import { FadeInView, ScalePressable, SpringDisclosure } from '../components/Motion';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { CenterSpinner } from '../components/Loaders';
import { EmptyState, ErrorState } from '../components/StateViews';
import { LoginPrompt } from '../components/LoginPrompt';
import ScreenHeader from '../components/ScreenHeader';
import { HeaderAction } from '../components/HeaderAction';
import { formatTimestamp, toMs } from '../utils/format';
import {
  errorMessage,
  isHiddenControlMessage,
  messagePayload,
  messageText,
  normalizeUrl,
  pickText,
  unwrapList,
} from '../utils/data';
import pocketApi from '../api/pocket48';
import { usePalette, getPageBackground, fontFamily, radii } from '../theme';
import { useResolvedTheme } from '../hooks/useAppTheme';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { translate, useI18n } from '../i18n';
import { GlassSurface } from '../components/GlassSurface';
import { GlassSegmented } from '../components/GlassSegmented';
import { RichEmojiText } from '../components/RichEmojiText';
import {
  clearConversationUnread,
  getConversationUnreadCount,
  resolvePrivateUnreadCount,
  sumPrivateConversationUnread,
} from '../utils/privateUnread';
import { syncPmUnreadNow } from '../services/pmUnreadSync';
import { markFlipQuestionsSeen } from '../services/flipUnread';
import { AVATAR_THUMB_WIDTH } from '../utils/imageThumb';
import { NetworkImage } from '../components/NetworkImage';
import ZoomImageModal from '../components/ZoomImageModal';
import { AppleBottomSheet, AppleModalCard } from '../components/AppleSheet';
import { IOS_KB_DONE_ID } from '../components/IosKeyboardDoneAccessory';
import { hapticSelection } from '../utils/haptics';
import { runWhenIdle } from '../utils/idle';
import { recordFlipRecentTarget } from '../services/flipRecentTargets';
import { readFlipCache } from '../services/flipCache';
import { notifyRealtimePushFlipSubmitted } from '../services/realtimePush';
import {
  peekFlipSyncEntries,
  readFlipSyncEntries,
  recordSyncedFlipOperation,
  subscribeFlipSync,
} from '../services/flipOperationSync';
import { appendFlipPage, extractFlipMemberId } from '../utils/flipCacheMerge';
import {
  extractFlipItemTimeMs,
  extractPmFlipQuestionMeta,
  isPrivateFlipQuestionMessage,
  PM_FLIP_MATCH_WINDOW_MS,
  type PmFlipCoverage,
  resolvePmFlipStates,
  type ResolvedPmFlipMatch,
  type SyncedFlipEntry,
} from '../utils/flipPmSync';
import { VoiceMessageBar } from '../components/VoiceMessageBar';
import { useVoiceAsrStore } from '../services/voiceAsr';
import {
  useStarredMessagesStore,
  buildChatExportMarkdown,
  exportMarkdownFile,
  parseVoiceDurationSeconds,
} from '../services/starredMessages';
import { enqueueDownload } from '../services/downloads';
import { buildMediaDownloadName } from '../utils/hlsParse';
import { shareRemoteImage } from '../services/shareImage';
import { UserProfileSheet, type UserProfileTarget } from '../components/UserProfileSheet';
import { resolvePrivateAvatar } from '../utils/mediaUrl';
import { tokenHash } from '../utils/tokenHash';
import {
  extractVideoThumbnail,
  invalidateVideoThumbnail,
  peekVideoThumbnail,
} from '../native/VideoSnapshot';
import {
  extractPrivateFlipCard,
  formatPrivateConversationPreview,
  formatPrivateMessageSummary,
  isMediaPlaceholderText,
  messageTypeOf,
  privateMessageMedia,
  privateMessageText,
  normalizePrivateFlipPrices,
  type FlipPriceRow,
  type PrivateFlipCard,
  type PrivateMediaInfo,
} from '../utils/privateMessageParser';
import type {
  MemberSummary,
  PrivateConversationWire,
  PrivateMessageWire,
  WireRecord,
} from '../types';

function normalizeFlipList(res: any): any[] {
  return unwrapList(res, [
    'content.questions',
    'content.questionList',
    'content.list',
    'content.data',
    'data.questions',
    'data.questionList',
    'data.list',
    'questions',
    'list',
  ]);
}

const EMPTY_FLIP_COVERAGE: PmFlipCoverage = {
  loaded: false,
  exhausted: false,
  oldestTimeMs: 0,
};

function isServerFlipPageExhausted(listLength: number, reqLimit: number): boolean {
  return (
    listLength === 0 ||
    listLength < 20 ||
    (listLength !== 20 && listLength !== 50 && listLength < reqLimit)
  );
}

function minPositiveFlipTimeMs(prevOldest: number, list: any[]): number {
  let next = prevOldest;
  for (const item of list) {
    const tMs = extractFlipItemTimeMs(item);
    if (tMs > 0 && (next === 0 || tMs < next)) {
      next = tMs;
    }
  }
  return next;
}

function convTargetId(conv: PrivateConversationWire | null | undefined): string {
  return String(conv?.targetUserId || conv?.user?.userId || conv?.userId || '');
}
function convTimeNumber(conv: PrivateConversationWire | null | undefined): number {
  return Number(
    conv?.lastTime ||
      conv?.newestMessagetime ||
      conv?.msgTime ||
      (conv as any)?.updateTime ||
      (conv as any)?.ctime ||
      (conv as any)?.time ||
      0,
  );
}
function convName(conv: PrivateConversationWire): string {
  return pickText(
    conv,
    [
      'user.nickname',
      'user.nickName',
      'user.starName',
      'user.realNickName',
      'nickname',
      'starName',
    ],
    convTargetId(conv) || translate('私信'),
  );
}

function peerAvatarUrl(
  conv: PrivateConversationWire | null,
  member?: MemberSummary | null,
  message?: PrivateMessageWire | null,
): string {
  return resolvePrivateAvatar(message?.user, conv, member);
}

function realServerMsgId(msg: PrivateMessageWire): string | null {
  const direct = msg.messageId || msg.msgId || msg.id || msg.clientMsgId || msg.uuid;
  return direct ? String(direct) : null;
}

function msgId(msg: PrivateMessageWire): string {
  const direct = msg.messageId || msg.msgId || msg.id || msg.clientMsgId || msg.uuid;
  if (direct) return String(direct);

  const time = msgTimeNumber(msg);
  const from = msgFromId(msg);
  const body = messageText(msg);
  return String(`${time}-${from}-${body || JSON.stringify(msg).slice(0, 80)}`);
}
function msgTimeNumber(msg: PrivateMessageWire): number {
  const v = Number(
    msg.timestamp || msg.msgTime || msg.ctime || msg.time || msg.createTime || msg.sendTime || 0,
  );
  return Number.isFinite(v) ? v : 0;
}
function msgFromId(msg: PrivateMessageWire): string {
  return String(
    msg.user?.userId ||
      msg.user?.id ||
      msg.fromUserId ||
      msg.senderUserId ||
      msg.senderId ||
      msg.userId ||
      msg.fromAccount ||
      '',
  );
}
function msgToId(msg: PrivateMessageWire): string {
  return String(msg.toUserId || msg.targetUserId || msg.receiverUserId || msg.receiveUserId || '');
}
function isMineMessage(msg: PrivateMessageWire, targetId: string, currentUserId = ''): boolean {
  if (msg.isSelf === true || msg.self === true || msg.isMe === true) return true;
  if (msg.isSelf === false || msg.self === false || msg.isMe === false) return false;
  const from = msgFromId(msg);
  const to = msgToId(msg);
  if (currentUserId && from === currentUserId) return true;
  if (currentUserId && to === currentUserId) return false;
  if (targetId && String(msg.user?.userId || msg.user?.id || '') === String(targetId)) return false;
  if (targetId && from && from === targetId) return false;
  if (to && targetId && to === targetId) return true;
  if (messageTypeOf(msg, msg?.content) === 'FLIPCARD_QUESTION') return true;
  const d = String(msg.direct || msg.direction || msg.messageDirection || '').toLowerCase();
  if (['out', 'outgoing', 'send', 'sent', '1'].includes(d)) return true;
  if (['in', 'incoming', 'receive', 'received', '0'].includes(d)) return false;
  return false;
}

function parseRecordMaybe(raw: unknown): WireRecord | null {
  if (!raw) return null;
  if (typeof raw === 'object') return raw as WireRecord;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') return parsed as WireRecord;
      } catch {}
    }
  }
  return null;
}

function extractAnsweredFlipQuestionIds(
  items: PrivateMessageWire[],
  targetId: string,
  currentUid: string,
): string[] {
  const ids = new Set<string>();
  for (const item of items) {
    if (!item || isPrivateFlipQuestionMessage(item)) continue;
    const mine = isMineMessage(item, targetId, currentUid);
    const flipCard = extractPrivateFlipCard(item, privateMessageMedia(item), mine);
    if (!flipCard) continue;
    const content = parseRecordMaybe(item.content);
    const payload = parseRecordMaybe(messagePayload(item));
    const extInfo = parseRecordMaybe(
      (item as WireRecord).extInfo ?? content?.extInfo ?? payload?.extInfo,
    );
    const containers: WireRecord[] = [item as WireRecord];
    if (content) containers.push(content);
    if (payload) containers.push(payload);
    if (extInfo) containers.push(extInfo);
    for (const box of [...containers]) {
      for (const key of [
        'flipCardInfo',
        'filpCardInfo',
        'flipCardAudioInfo',
        'filpCardAudioInfo',
        'flipCardVideoInfo',
        'filpCardVideoInfo',
        'flipCard',
        'flipcard',
        'qa',
        'questionInfo',
        'answerInfo',
        'body',
      ]) {
        const nested = parseRecordMaybe(box[key]);
        if (nested) containers.push(nested);
      }
    }
    let foundId = '';
    for (const box of containers) {
      for (const raw of [box.questionId, box.qid]) {
        const id = raw !== undefined && raw !== null ? String(raw).trim() : '';
        if (id && id !== '0' && id !== 'null' && id !== 'undefined') {
          foundId = id;
          break;
        }
      }
      if (foundId) {
        ids.add(foundId);
        break;
      }
    }
  }
  return Array.from(ids);
}

type MediaInfo = PrivateMediaInfo;

type PrivateChatIM = {
  _id: string;
  text: string;
  createdAt: Date;
  user: { _id: string; avatar?: string; name?: string };
  original: PrivateMessageWire;
  groupStart: boolean;
  isMine: boolean;
  timeHeaderLabel: string;
  exactTimeLabel: string;
  media: MediaInfo;
  flipCard: PrivateFlipCard | null;
  flipMatch?: ResolvedPmFlipMatch;
  image?: string;
  video?: string;
  audio?: string;
  [key: string]: unknown;
};

function formatDur(seconds: number): string {
  if (!seconds || seconds <= 0) return '';
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function imageBox(width?: number, height?: number) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w <= 0 || h <= 0) return { width: 200, height: 200 };
  const maxW = 200;
  const maxH = 260;
  const minSide = 72;
  let scale = Math.min(maxW / w, maxH / h);
  let outW = w * scale;
  let outH = h * scale;
  if (outW < minSide && outH < minSide) {
    scale = Math.min(maxW / w, maxH / h, Math.max(minSide / w, minSide / h));
    outW = w * scale;
    outH = h * scale;
  }
  return {
    width: Math.max(48, Math.min(maxW, Math.round(outW))),
    height: Math.max(48, Math.min(maxH, Math.round(outH))),
  };
}

const PrivateVideoCoverCard = React.memo(function PrivateVideoCoverCard({
  url,
  cover,
  duration,
  title,
  mine,
  palette,
  onPress,
  onLongPress,
}: {
  url: string;
  cover?: string;
  duration?: number;
  title: string;
  mine: boolean;
  palette: ReturnType<typeof usePalette>;
  onPress: (resolvedCover: string) => void;
  onLongPress: () => void;
}) {
  const [coverError, setCoverError] = useState(false);
  const [thumbRetry, setThumbRetry] = useState(0);
  const [extractedUri, setExtractedUri] = useState<string>(
    () => peekVideoThumbnail(url)?.uri || '',
  );

  useEffect(() => {
    setCoverError(false);
    setThumbRetry(0);
  }, [cover, url]);

  useEffect(() => {
    if (cover && !coverError) {
      setExtractedUri('');
      return undefined;
    }
    const clean = String(url || '').trim();
    if (!clean) {
      setExtractedUri('');
      return undefined;
    }
    const peeked = peekVideoThumbnail(clean);
    if (peeked?.uri) {
      setExtractedUri(peeked.uri);
      return undefined;
    }
    setExtractedUri('');
    let alive = true;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    void extractVideoThumbnail(clean, { force: thumbRetry > 0 }).then((res) => {
      if (!alive) return;
      if (res?.uri) {
        setExtractedUri(res.uri);
      } else if (thumbRetry < 1) {
        retryTimer = setTimeout(() => {
          if (alive) setThumbRetry((n) => n + 1);
        }, 3500);
      }
    });
    return () => {
      alive = false;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [cover, coverError, thumbRetry, url]);

  const remoteCover = cover && !coverError ? cover : '';
  const localCover = !remoteCover ? extractedUri : '';
  const activeCover = remoteCover || localCover;

  return (
    <ScalePressable
      pressedScale={0.97}
      onPress={() => onPress(activeCover)}
      onLongPress={onLongPress}
      style={[
        styles.videoCoverCard,
        {
          backgroundColor: palette.fill2,
          borderColor: mine ? 'rgba(255,255,255,0.28)' : palette.innerStroke,
        },
      ]}
    >
      {remoteCover ? (
        <NetworkImage
          source={{ uri: remoteCover }}
          style={styles.videoCoverImg}
          resizeMode="cover"
          thumbnail={500}
          fallback={false}
          onError={() => setCoverError(true)}
        />
      ) : localCover ? (
        <Image
          source={{ uri: localCover }}
          style={styles.videoCoverImg}
          resizeMode="cover"
          fadeDuration={0}
          onError={() => {
            invalidateVideoThumbnail(url);
            setExtractedUri('');
            if (thumbRetry < 2) setThumbRetry((n) => n + 1);
          }}
        />
      ) : null}
      <View style={styles.videoCoverShade} pointerEvents="none" />
      <View style={styles.videoCoverPlay} pointerEvents="none">
        <MaterialCommunityIcons name="play" size={22} color="#FFFFFF" />
      </View>
      <View style={styles.videoCoverFooter} pointerEvents="none">
        <View style={styles.videoCoverTag}>
          <MaterialCommunityIcons name="video-outline" size={11} color="#FFFFFF" />
          <Text style={styles.videoCoverTagText}>{title}</Text>
        </View>
        {duration ? (
          <View style={styles.videoCoverTag}>
            <Text style={styles.videoCoverDur}>{formatDur(duration)}</Text>
          </View>
        ) : null}
      </View>
    </ScalePressable>
  );
});

function oldestFirst<T>(list: T[], timeOf: (item: T) => number): T[] {
  return list.slice().sort((a, b) => timeOf(a) - timeOf(b));
}

function flipTypeName(value: unknown) {
  const id = Number(value);
  if (id === 1) return translate('文字');
  if (id === 2) return translate('语音');
  if (id === 3) return translate('视频');
  return translate('类型{value}', { value: String(value ?? '') });
}

function formatPrivateTimelineLabel(ts: number): string {
  const ms = toMs(ts);
  if (!ms) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86400000;
  if (ms >= startToday) return time;
  if (ms >= startYesterday) return translate('昨天 {time}', { time });
  if (d.getFullYear() === now.getFullYear()) {
    return translate('{m}月{d}日 {time}', { m: d.getMonth() + 1, d: d.getDate(), time });
  }
  return translate('{y}年{m}月{d}日 {time}', {
    y: d.getFullYear(),
    m: d.getMonth() + 1,
    d: d.getDate(),
    time,
  });
}

function localDayKey(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function renderRichEmojiText(
  content: string,
  textStyle: React.ComponentProps<typeof Text>['style'],
) {
  return <RichEmojiText text={content} style={textStyle} emojiSize={19} />;
}

const DM_LIST_CONTENT_STYLE = { flexGrow: 1, paddingTop: 18, paddingBottom: 8 } as const;

const DM_LIST_PROPS = {
  contentContainerStyle: DM_LIST_CONTENT_STYLE,
  keyboardDismissMode: 'on-drag' as const,
  keyboardShouldPersistTaps: 'handled' as const,
  initialNumToRender: 10,
  maxToRenderPerBatch: 8,
  updateCellsBatchingPeriod: 40,
  windowSize: 9,
};

function flipTypeIconName(value: unknown): string {
  const id = Number(value);
  if (id === 1) return 'message-text-outline';
  if (id === 2) return 'microphone-outline';
  if (id === 3) return 'video-outline';
  return 'cards-outline';
}

const PrivateComposerBar = React.memo(function PrivateComposerBar({
  isMember,
  loading,
  prices,
  flipType,
  onSelectFlipType,
  money,
  activeFlipCost,
  composerTint,
  composerBorder,
  onRecharge,
  onPickImage,
  onSendText,
  onBelowMinCost,
}: {
  isMember: boolean;
  loading: boolean;
  prices: FlipPriceRow[];
  flipType: number;
  onSelectFlipType: (t: number) => void;
  money: string;
  activeFlipCost: number;
  composerTint: string;
  composerBorder: string;
  onRecharge: () => void;
  onPickImage: () => void;
  onSendText: (text: string, customCost?: number) => Promise<boolean>;
  onBelowMinCost: (minCost: number) => void;
}) {
  const palette = usePalette();
  const { t } = useI18n();
  const [draft, setDraft] = useState('');
  const [costText, setCostText] = useState(() =>
    activeFlipCost > 0 ? String(activeFlipCost) : '',
  );

  const submitting = useRef(false);

  useEffect(() => {
    setCostText(activeFlipCost > 0 ? String(activeFlipCost) : '');
  }, [activeFlipCost, flipType]);

  const parsedCost = parseInt(costText.replace(/[^0-9]/g, ''), 10) || 0;
  const effectiveCost =
    activeFlipCost > 0 ? Math.max(activeFlipCost, parsedCost || activeFlipCost) : 0;
  const extraCost =
    activeFlipCost > 0 && effectiveCost > activeFlipCost ? effectiveCost - activeFlipCost : 0;
  const canDecrement = activeFlipCost > 0 && effectiveCost > activeFlipCost;
  const stepUnit = activeFlipCost >= 100 ? 20 : 10;
  const boostAccent = palette.name === 'dark' ? '#FFB340' : '#B45309';
  const boostBg = palette.name === 'dark' ? 'rgba(255, 179, 64, 0.16)' : 'rgba(180, 83, 9, 0.10)';
  const boostBorder =
    palette.name === 'dark' ? 'rgba(255, 179, 64, 0.34)' : 'rgba(180, 83, 9, 0.24)';

  const bumpCost = useCallback(
    (delta: number) => {
      if (activeFlipCost <= 0 || loading) return;
      hapticSelection();
      const base = parsedCost > 0 ? Math.max(activeFlipCost, parsedCost) : activeFlipCost;
      const next = Math.min(999999, Math.max(activeFlipCost, base + delta));
      setCostText(String(next));
    },
    [activeFlipCost, loading, parsedCost],
  );

  const resetCost = useCallback(() => {
    if (activeFlipCost <= 0 || loading) return;
    hapticSelection();
    setCostText(String(activeFlipCost));
  }, [activeFlipCost, loading]);

  const trimmed = draft.trim();
  const memberSendDisabled = loading || !trimmed || activeFlipCost <= 0;
  const dmSendDisabled = loading || !trimmed;

  const submit = async () => {
    if (submitting.current || (isMember ? memberSendDisabled : dmSendDisabled)) return;
    if (
      isMember &&
      activeFlipCost > 0 &&
      costText.trim().length > 0 &&
      parsedCost < activeFlipCost
    ) {
      setCostText(String(activeFlipCost));
      onBelowMinCost(activeFlipCost);
      return;
    }
    submitting.current = true;
    try {
      const ok = await onSendText(draft, isMember ? effectiveCost : undefined);
      if (ok) {
        setDraft((current) => (current === draft ? '' : current));
        if (isMember && activeFlipCost > 0) {
          setCostText(String(activeFlipCost));
        }
      }
    } finally {
      submitting.current = false;
    }
  };

  if (isMember) {
    return (
      <GlassSurface
        role="bar"
        radius={24}
        frostedOnly
        tintColor={composerTint}
        style={[
          styles.memberComposerCard,
          {
            backgroundColor: 'transparent',
            borderColor: composerBorder,
            borderWidth: StyleSheet.hairlineWidth,
          },
        ]}
      >
        <View style={styles.flipTierBar}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            style={styles.flipTierScroll}
            contentContainerStyle={styles.flipTierGroup}
          >
            {prices.length > 0 ? (
              prices.map((p) => {
                const costVal = Number(p.privateCost);
                const open = costVal > 0;
                const active = open && flipType === p.answerType;
                return (
                  <ScalePressable
                    key={p.answerType}
                    disabled={!open || loading}
                    hitSlop={{ top: 7, bottom: 7, left: 2, right: 2 }}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: active, disabled: !open || loading }}
                    pressedScale={0.94}
                    style={[
                      styles.flipTierChip,
                      active
                        ? { backgroundColor: palette.tint }
                        : {
                            backgroundColor: open ? palette.fill2 : palette.fill3,
                            opacity: open ? 1 : 0.48,
                          },
                    ]}
                    onPress={() => {
                      if (!open) return;
                      hapticSelection();
                      onSelectFlipType(Number(p.answerType) || 0);
                    }}
                  >
                    <MaterialCommunityIcons
                      name={flipTypeIconName(p.answerType)}
                      size={12}
                      color={active ? palette.onTint : palette.labelSecondary}
                    />
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.flipTierText,
                        { color: active ? palette.onTint : palette.labelSecondary },
                      ]}
                    >
                      {flipTypeName(p.answerType)}·{open ? costVal : t('未开放')}
                    </Text>
                  </ScalePressable>
                );
              })
            ) : (
              <Text
                numberOfLines={1}
                style={[styles.flipEmptyText, { color: palette.labelSecondary }]}
              >
                {t('该成员暂未开放私密翻牌')}
              </Text>
            )}
          </ScrollView>
          <ScalePressable
            hitSlop={{ top: 7, bottom: 7, left: 2, right: 2 }}
            pressedScale={0.94}
            onPress={() => {
              hapticSelection();
              onRecharge();
            }}
            style={[styles.flipRechargePill, { backgroundColor: palette.tintSoft }]}
            accessibilityRole="button"
            accessibilityLabel={t('充值')}
          >
            <Text
              numberOfLines={1}
              ellipsizeMode="middle"
              style={[styles.flipRechargeText, { color: palette.tint }]}
            >
              {money ? `${t('余额 {money}', { money })} · ` : ''}
              {t('充值')}
            </Text>
          </ScalePressable>
        </View>

        {activeFlipCost > 0 ? (
          <View style={styles.flipPriceBar}>
            <View style={styles.flipPriceMeta}>
              <Text
                numberOfLines={1}
                style={[styles.flipPriceLabel, { color: palette.labelSecondary }]}
              >
                {t('鸡腿数')}
              </Text>
              {extraCost > 0 ? (
                <View style={styles.flipBoostWrap}>
                  <View
                    style={[
                      styles.flipBoostBadge,
                      { backgroundColor: boostBg, borderColor: boostBorder },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[styles.flipBoostBadgeText, { color: boostAccent }]}
                    >
                      +{extraCost}
                    </Text>
                  </View>
                  <ScalePressable
                    hitSlop={{ top: 9, bottom: 9, left: 6, right: 6 }}
                    pressedScale={0.92}
                    onPress={resetCost}
                    disabled={loading}
                    accessibilityRole="button"
                    accessibilityLabel={t('恢复默认')}
                    style={[styles.flipResetBtn, { backgroundColor: palette.fill2 }]}
                  >
                    <MaterialCommunityIcons
                      name="restore"
                      size={13}
                      color={palette.labelSecondary}
                    />
                  </ScalePressable>
                </View>
              ) : (
                <Text
                  numberOfLines={1}
                  style={[styles.flipFloorHint, { color: palette.labelTertiary }]}
                >
                  {t('最低 {min}', { min: activeFlipCost })}
                </Text>
              )}
            </View>

            <View style={styles.flipPriceControls}>
              <View
                style={[
                  styles.flipStepper,
                  {
                    backgroundColor: palette.fill2,
                    borderColor: extraCost > 0 ? boostBorder : composerBorder,
                  },
                ]}
              >
                <ScalePressable
                  hitSlop={{ top: 7, bottom: 7, left: 4, right: 2 }}
                  pressedScale={0.9}
                  disabled={!canDecrement || loading}
                  onPress={() => bumpCost(-stepUnit)}
                  accessibilityRole="button"
                  accessibilityLabel={`-${stepUnit}`}
                  style={[styles.flipStepperBtn, !canDecrement && styles.flipStepperBtnDisabled]}
                >
                  <MaterialCommunityIcons
                    name="minus"
                    size={14}
                    color={canDecrement ? palette.label : palette.labelTertiary}
                  />
                </ScalePressable>
                <TextInput
                  style={[
                    styles.flipStepperInput,
                    { color: extraCost > 0 ? boostAccent : palette.label },
                  ]}
                  keyboardType="number-pad"
                  keyboardAppearance={palette.name}
                  inputAccessoryViewID={Platform.OS === 'ios' ? IOS_KB_DONE_ID : undefined}
                  value={costText}
                  onChangeText={(txt) => setCostText(txt.replace(/[^0-9]/g, '').slice(0, 6))}
                  onBlur={() => {
                    if (!parsedCost || parsedCost < activeFlipCost) {
                      setCostText(String(activeFlipCost));
                    }
                  }}
                  selectTextOnFocus
                  maxLength={6}
                  editable={!loading}
                  accessibilityLabel={t('鸡腿数')}
                />
                <ScalePressable
                  hitSlop={{ top: 7, bottom: 7, left: 2, right: 4 }}
                  pressedScale={0.9}
                  disabled={loading}
                  onPress={() => bumpCost(stepUnit)}
                  accessibilityRole="button"
                  accessibilityLabel={`+${stepUnit}`}
                  style={styles.flipStepperBtn}
                >
                  <MaterialCommunityIcons name="plus" size={14} color={palette.tint} />
                </ScalePressable>
              </View>

              {[10, 50].map((delta) => (
                <ScalePressable
                  key={delta}
                  hitSlop={{ top: 8, bottom: 8, left: 2, right: 2 }}
                  pressedScale={0.92}
                  disabled={loading}
                  onPress={() => bumpCost(delta)}
                  accessibilityRole="button"
                  accessibilityLabel={`+${delta}`}
                  style={[styles.flipQuickBump, { backgroundColor: palette.tintSoft }]}
                >
                  <Text
                    numberOfLines={1}
                    style={[styles.flipQuickBumpText, { color: palette.tint }]}
                  >
                    +{delta}
                  </Text>
                </ScalePressable>
              ))}
            </View>
          </View>
        ) : null}

        <View style={[styles.composerDivider, { backgroundColor: composerBorder }]} />

        <View style={styles.memberInputRow}>
          <TextInput
            style={[styles.composerInput, { color: palette.label }]}
            placeholder={t('输入你想提问的内容...')}
            placeholderTextColor={palette.labelTertiary}
            value={draft}
            onChangeText={setDraft}
            multiline
            maxLength={200}
          />
          <View style={styles.memberSendCol}>
            <Text
              style={[styles.charCountText, { color: palette.labelSecondary }]}
              allowFontScaling={false}
            >
              {draft.length}/200
            </Text>
            <ScalePressable
              style={[
                styles.memberSendBtn,
                { backgroundColor: memberSendDisabled ? palette.fill3 : palette.tint },
              ]}
              onPress={() => {
                hapticSelection();
                void submit();
              }}
              disabled={memberSendDisabled}
              pressedScale={0.95}
              accessibilityRole="button"
              accessibilityLabel={effectiveCost > 0 ? `${effectiveCost} ${t('翻牌')}` : t('翻牌')}
            >
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
                style={[
                  styles.composerSendText,
                  { color: memberSendDisabled ? palette.labelTertiary : palette.onTint },
                ]}
              >
                {loading
                  ? t('发送中')
                  : effectiveCost > 0
                    ? `${effectiveCost} ${t('翻牌')}`
                    : t('翻牌')}
              </Text>
            </ScalePressable>
          </View>
        </View>
      </GlassSurface>
    );
  }

  return (
    <GlassSurface
      role="bar"
      radius={25}
      frostedOnly
      tintColor={composerTint}
      style={[
        styles.dmComposerPill,
        {
          backgroundColor: 'transparent',
          borderColor: composerBorder,
          borderWidth: StyleSheet.hairlineWidth,
        },
      ]}
    >
      <ScalePressable
        style={[styles.imgPickerBtn, { backgroundColor: palette.tintSoft }]}
        onPress={() => {
          hapticSelection();
          onPickImage();
        }}
        disabled={loading}
        pressedScale={0.92}
        accessibilityLabel={t('图片')}
      >
        <MaterialCommunityIcons name="image-plus" size={20} color={palette.tint} />
      </ScalePressable>
      <TextInput
        style={[styles.composerInput, styles.dmComposerInput, { color: palette.label }]}
        placeholder={t('输入内容...')}
        placeholderTextColor={palette.labelTertiary}
        value={draft}
        onChangeText={setDraft}
        multiline
      />
      <ScalePressable
        style={[
          styles.dmSendBtn,
          { backgroundColor: dmSendDisabled ? palette.fill3 : palette.tint },
        ]}
        onPress={() => {
          hapticSelection();
          void submit();
        }}
        disabled={dmSendDisabled}
        pressedScale={0.95}
      >
        <Text
          style={[
            styles.composerSendText,
            { color: dmSendDisabled ? palette.labelTertiary : palette.onTint },
          ]}
        >
          {loading ? t('发送中') : t('发送')}
        </Text>
      </ScalePressable>
    </GlassSurface>
  );
});

function buildPrivateIms(
  msgs: PrivateMessageWire[],
  targetId: string,
  uid: string,
  peerName: string,
  peerAvatar: string,
  flipItems: any[],
  syncEntries: SyncedFlipEntry[],
  memberIds?: string[],
  flipCoverage?: PmFlipCoverage,
): PrivateChatIM[] {
  const dayOf = (ts: number) => {
    const ms = toMs(ts);
    if (!ms) return '';
    const d = new Date(ms);
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  };

  const visibleMsgs = (Array.isArray(msgs) ? msgs : []).filter(
    (item) => !isHiddenControlMessage(item),
  );
  const sortedOldest = oldestFirst(visibleMsgs, msgTimeNumber);
  const rawEntries = sortedOldest.map((item) => ({
    msgKey: `m-${msgId(item)}`,
    item,
    isMine: isMineMessage(item, targetId, uid),
  }));
  const flipStates = resolvePmFlipStates({
    messages: rawEntries,
    memberId: targetId,
    memberIds,
    flipItems,
    syncEntries,
    flipCoverage,
  });

  const out: PrivateChatIM[] = [];
  let prevMine: boolean | null = null;
  let prevMs = 0;
  let prevDay = '';

  rawEntries.forEach(({ msgKey, item, isMine: mine }) => {
    const flipMatch = flipStates.get(msgKey);
    if (flipMatch?.hiddenDeleted) return;

    const ts = msgTimeNumber(item);
    const curMs = toMs(ts);
    const day = dayOf(ts);
    const dayChanged = Boolean(day && day !== prevDay);
    const showTimeHeader =
      curMs > 0 && (prevMs <= 0 || dayChanged || Math.abs(curMs - prevMs) >= 5 * 60 * 1000);
    const groupStart =
      showTimeHeader ||
      prevMine === null ||
      prevMine !== mine ||
      Math.abs(curMs - prevMs) > 3 * 60 * 1000;

    if (day) prevDay = day;
    if (curMs > 0) prevMs = curMs;
    prevMine = mine;

    const senderAvatar = peerAvatarUrl(null, null, item) || peerAvatar;
    const media = privateMessageMedia(item);
    const flipCard = extractPrivateFlipCard(item, media, mine);

    out.push({
      _id: msgKey,
      text: privateMessageText(item, media) || '',
      createdAt: new Date(curMs || Date.now()),
      user: {
        _id: mine ? 'SELF' : String(targetId || 'peer'),
        ...(mine ? {} : { avatar: senderAvatar, name: peerName }),
      },
      original: item,
      groupStart,
      isMine: mine,
      timeHeaderLabel: showTimeHeader ? formatPrivateTimelineLabel(ts) : '',
      exactTimeLabel: curMs > 0 ? formatTimestamp(ts) : '',
      media,
      flipCard,
      flipMatch,
      ...(media ? { [media.type]: media.url } : {}),
    });
  });

  return out.reverse();
}

export default function PrivateMessagesScreen() {
  const navigation = useNavigation<StackNavigationProp<RootStackParamList>>();
  const palette = usePalette();
  const { width: screenWidth } = useWindowDimensions();
  const { reduceMotion } = useAccessibilityPrefs();
  const reduceMotionRef = useRef(reduceMotion);
  reduceMotionRef.current = reduceMotion;
  const reduceMotionSV = useSharedValue(reduceMotion);
  const slideWidthSV = useSharedValue(Math.max(320, screenWidth));
  useEffect(() => {
    reduceMotionSV.value = reduceMotion;
  }, [reduceMotion, reduceMotionSV]);
  useEffect(() => {
    slideWidthSV.value = Math.max(320, screenWidth);
  }, [screenWidth, slideWidthSV]);
  const resolvedTheme = useResolvedTheme();
  const { t } = useI18n();
  const members = useMemberStore((s) => s.members);

  const memberById = useMemo(() => {
    const map = new Map<string, MemberSummary>();
    for (const item of members as MemberSummary[]) {
      for (const field of ['id', 'userId', 'memberId']) {
        const key = String(item?.[field] ?? '').trim();
        if (key) map.set(key, item);
      }
    }
    return map;
  }, [members]);
  const showToast = useUiStore((s) => s.showToast);
  const setPmUnread = useUiStore((s) => s.setPmUnread);
  const [convs, setConvs] = useState<PrivateConversationWire[]>([]);
  const convsRef = useRef<PrivateConversationWire[]>(convs);
  convsRef.current = convs;
  const convsLoadedOnceRef = useRef(false);
  const serverUnreadFloorRef = useRef(0);
  const unreadFloorEpochRef = useRef(0);
  const clearedUnreadIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!convsLoadedOnceRef.current) return;
    if (useSettingsStore.getState().settings.yaya_pm_unread_badge === false) {
      setPmUnread(0);
      return;
    }
    const listTotal = sumPrivateConversationUnread(convs);
    if (listTotal !== null) {
      setPmUnread(Math.max(listTotal, serverUnreadFloorRef.current));
    }
  }, [convs, setPmUnread]);
  const [hasMoreConvs, setHasMoreConvs] = useState(false);
  const convCursorRef = useRef(0);
  const convLoadingRef = useRef(false);

  const [pinnedConvs, setPinnedConvs] = useState<string[]>([]);
  useEffect(() => {
    AsyncStorage.getItem('yaya_pinned_convs').then((v) => {
      if (v) {
        try {
          setPinnedConvs(JSON.parse(v));
        } catch {
          setPinnedConvs([]);
        }
      }
    });
  }, []);
  const persistPinned = async (next: string[]) => {
    setPinnedConvs(next);
    try {
      await AsyncStorage.setItem('yaya_pinned_convs', JSON.stringify(next));
    } catch (error) {
      showToast(t('置顶保存失败：{msg}', { msg: errorMessage(error) }));
    }
  };
  const togglePinConv = (conv: PrivateConversationWire) => {
    const id = convTargetId(conv);
    if (!id) return;
    const next = pinnedConvs.includes(id)
      ? pinnedConvs.filter((x) => x !== id)
      : [...pinnedConvs, id];
    persistPinned(next);
  };
  const movePinConv = (id: string, dir: -1 | 1) => {
    const idx = pinnedConvs.indexOf(id);
    const to = idx + dir;
    if (idx < 0 || to < 0 || to >= pinnedConvs.length) return;
    const next = [...pinnedConvs];
    [next[idx], next[to]] = [next[to], next[idx]];
    persistPinned(next);
  };

  const [todayStr, setTodayStr] = useState(() => localDayKey(Date.now()));
  const [yesterdayStr, setYesterdayStr] = useState(() => localDayKey(Date.now() - 86400000));
  useEffect(() => {
    const refreshDayKeys = () => {
      const now = Date.now();
      setTodayStr((prev) => {
        const next = localDayKey(now);
        return prev === next ? prev : next;
      });
      setYesterdayStr((prev) => {
        const next = localDayKey(now - 86400000);
        return prev === next ? prev : next;
      });
    };
    // 跨午夜/长时间后台回到前台时刷新“今天/昨天”分组
    let timer: ReturnType<typeof setInterval> | null = null;
    const stopTimer = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };
    const startTimer = () => {
      if (!timer && AppState.currentState === 'active') {
        timer = setInterval(refreshDayKeys, 60_000);
      }
    };
    startTimer();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refreshDayKeys();
        startTimer();
      } else {
        stopTimer();
      }
    });
    return () => {
      stopTimer();
      sub.remove();
    };
  }, []);
  const [convFilter, setConvFilter] = useState<'all' | 'pinned' | 'unread'>('all');
  const [convSearch, setConvSearch] = useState('');
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState('');
  const starredItems = useStarredMessagesStore((s) => s.items);
  const starredIdSet = useMemo(() => new Set(starredItems.map((it) => it.id)), [starredItems]);
  const asrTranscripts = useVoiceAsrStore((s) => s.transcriptsByUrl);
  useEffect(() => {
    void useStarredMessagesStore.getState().hydrate();
    void useVoiceAsrStore.getState().hydrate();
  }, []);

  const convRows = useMemo(() => {
    const groups: { key: string; title: string; items: PrivateConversationWire[] }[] = [
      { key: 'today', title: t('今天'), items: [] },
      { key: 'yesterday', title: t('昨天'), items: [] },
      { key: 'more', title: t('更早'), items: [] },
    ];
    const idxOf: Record<string, number> = { today: 0, yesterday: 1, more: 2 };
    const groupOf = (ts: number): string => {
      if (!ts) return 'more';
      const d = new Date(toMs(ts));
      const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
      const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      if (key === todayStr) return 'today';
      return key === yesterdayStr ? 'yesterday' : 'more';
    };
    const pinnedSet = new Set(pinnedConvs);
    const q = convSearch.trim().toLowerCase();
    const visibleConvs = convs.filter((c) => {
      const target = convTargetId(c);
      if (convFilter === 'pinned' && (!target || !pinnedSet.has(target))) return false;
      if (convFilter === 'unread' && !(getConversationUnreadCount(c) > 0)) return false;
      if (!q) return true;
      const m = target ? memberById.get(target) : undefined;
      const hay = `${convName(c)} ${m?.team || ''} ${m?.groupName || ''} ${target}`.toLowerCase();
      return hay.includes(q);
    });
    const pinnedItems: PrivateConversationWire[] = [];
    const rest: PrivateConversationWire[] = [];
    for (const c of visibleConvs) {
      const target = convTargetId(c);
      if (target && pinnedSet.has(target)) pinnedItems.push(c);
      else rest.push(c);
    }

    const pinnedOrdered = pinnedItems
      .slice()
      .sort((a, b) => pinnedConvs.indexOf(convTargetId(a)) - pinnedConvs.indexOf(convTargetId(b)));
    const flat: ConvRow[] = [];
    if (pinnedOrdered.length) {
      flat.push({ type: 'header', key: 'h-pinned', title: t('置顶') });
      pinnedOrdered.forEach((it, i) =>
        flat.push({ type: 'item', key: `i-pinned-${String(convTargetId(it) || i)}`, item: it }),
      );
    }
    for (const c of rest) {
      groups[idxOf[groupOf(convTimeNumber(c))]].items.push(c);
    }
    groups.forEach((g) => {
      if (!g.items.length) return;
      flat.push({ type: 'header', key: `h-${g.key}`, title: g.title });
      g.items.forEach((it, i) =>
        flat.push({ type: 'item', key: `i-${g.key}-${String(convTargetId(it) || i)}`, item: it }),
      );
    });
    return flat;
  }, [convs, todayStr, yesterdayStr, t, pinnedConvs, convFilter, convSearch, memberById]);
  const unreadConvCount = useMemo(
    () => convs.reduce((sum, c) => sum + (getConversationUnreadCount(c) > 0 ? 1 : 0), 0),
    [convs],
  );
  const [sel, setSel] = useState<PrivateConversationWire | null>(null);
  const selRef = useRef<PrivateConversationWire | null>(null);
  selRef.current = sel;
  const convClosingRef = useRef(false);
  const convCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const convEnterRafRef = useRef<number | null>(null);
  const convEnterPendingRef = useRef(false);
  const convCloseSeqRef = useRef(0);
  const postCloseRefreshIdleRef = useRef<ReturnType<typeof runWhenIdle> | null>(null);
  const convEnter = useSharedValue(0);
  const convEnterStyle = useAnimatedStyle(() => {
    if (reduceMotionSV.value) {
      return { opacity: convEnter.value };
    }
    return {
      opacity: Math.min(1, convEnter.value * 1.35),
      transform: [{ translateX: (1 - convEnter.value) * Math.round(slideWidthSV.value * 0.28) }],
    };
  });
  const convListStyle = useAnimatedStyle(() => {
    if (reduceMotionSV.value) {
      return { opacity: 1 - convEnter.value };
    }
    return {
      opacity: Math.max(0, 1 - convEnter.value * 1.45),
      transform: [{ translateX: -convEnter.value * Math.round(slideWidthSV.value * 0.12) }],
    };
  });
  useEffect(() => {
    if (!sel || !convEnterPendingRef.current) return;
    convEnterPendingRef.current = false;
    if (convEnterRafRef.current !== null) cancelAnimationFrame(convEnterRafRef.current);
    cancelAnimation(convEnter);
    if (reduceMotion) {
      convEnter.value = 1;
      return;
    }
    convEnterRafRef.current = requestAnimationFrame(() => {
      convEnterRafRef.current = null;
      if (!convClosingRef.current) {
        convEnter.value = withTiming(1, {
          duration: 220,
          easing: Easing.out(Easing.cubic),
        });
      }
    });
  }, [sel, convEnter, reduceMotion]);

  const keyboardHeight = useKeyboardHeight(Boolean(sel));
  const { navMode, ...insets } = useSystemInsets();

  const inputBarSafeBottom = getComposerBottomInset(insets, navMode, Platform.OS);
  const convListBottomPadding = getScreenBottomPadding(insets, 24);
  const [msgs, setMsgs] = useState<PrivateMessageWire[]>([]);
  const msgsRef = useRef<PrivateMessageWire[]>([]);
  msgsRef.current = msgs;
  const [uid, setUid] = useState('');
  const token = useSettingsStore((s) => s.settings.p48Token);
  const myAccount = usePocketAccountSummary(token);
  const [myAvatarFallback, setMyAvatarFallback] = useState('');
  const myAvatarUri = myAccount?.avatar || myAvatarFallback;
  const effectiveUid = uid || myAccount?.userId || '';
  const msgCursorRef = useRef(0);
  const msgLoadMoreRef = useRef(false);
  const msgLoadMoreSeqRef = useRef(0);
  const [hasMoreMsgs, setHasMoreMsgs] = useState(false);
  const [loadingEarlierMsgs, setLoadingEarlierMsgs] = useState(false);

  const prevTokenRef = useRef(token);
  const [richPreviews, setRichPreviews] = useState<Record<string, { time: number; text: string }>>(
    {},
  );
  const richPreviewsRef = useRef(richPreviews);
  richPreviewsRef.current = richPreviews;
  const richPreviewTokenRef = useRef(token);
  useEffect(() => {
    setUid('');
    setMyAvatarFallback('');
    const tokenChanged = richPreviewTokenRef.current !== token;
    richPreviewTokenRef.current = token;
    if (tokenChanged) {
      // 换账号时先清空旧账号的预览，避免异步加载新缓存前短暂串号
      richPreviewsRef.current = {};
      setRichPreviews({});
    }
    const trimmed = String(token || '').trim();
    if (!trimmed) {
      richPreviewsRef.current = {};
      setRichPreviews({});
      return;
    }
    let alive = true;
    const key = `yaya_pm_rich_previews_v1_${tokenHash(trimmed)}`;
    AsyncStorage.getItem(key)
      .then((raw) => {
        if (!alive || !raw) return;
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            richPreviewsRef.current = parsed;
            setRichPreviews(parsed);
          }
        } catch {}
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [token]);

  const saveRichPreview = useCallback(
    (targetId: string, timeMs: number, summary: string) => {
      const cleanId = String(targetId || '').trim();
      const cleanText = String(summary || '').trim();
      if (!cleanId || !cleanText) return;
      const cur = richPreviewsRef.current;
      const prevEntry = cur[cleanId];
      if (
        prevEntry &&
        prevEntry.text === cleanText &&
        Math.abs((prevEntry.time || 0) - timeMs) < 1000
      ) {
        return;
      }
      const nextMap: Record<string, { time: number; text: string }> = {
        ...cur,
        [cleanId]: { time: timeMs, text: cleanText },
      };
      const entries = Object.entries(nextMap);
      if (entries.length > 80) {
        entries.sort((a, b) => (b[1]?.time || 0) - (a[1]?.time || 0));
      }
      const trimmedMap = Object.fromEntries(entries.slice(0, 80));
      richPreviewsRef.current = trimmedMap;
      setRichPreviews(trimmedMap);
      const activeToken = String(token || '').trim();
      if (activeToken) {
        AsyncStorage.setItem(
          `yaya_pm_rich_previews_v1_${tokenHash(activeToken)}`,
          JSON.stringify(trimmedMap),
        ).catch(() => {});
      }
    },
    [token],
  );
  const [pricing, setPricing] = useState<{ memberId: string; rows: FlipPriceRow[] } | null>(null);
  const [money, setMoney] = useState('');
  const [flipType, setFlipType] = useState(0);
  const [loading, setLoading] = useState(false);

  const [convLoading, setConvLoading] = useState(false);
  const [convRefreshing, setConvRefreshing] = useState(false);
  const [convLoadingMore, setConvLoadingMore] = useState(false);
  const [convError, setConvError] = useState('');
  const flatRef = useRef<FlatList>(null);
  const [zoomPreview, setZoomPreview] = useState<{
    url: string;
    images: string[];
    index: number;
  } | null>(null);
  const [videoModal, setVideoModal] = useState<{
    url: string;
    kind: 'audio' | 'vod';
    cover?: string;
    title?: string;
  } | null>(null);
  const [pendingImageSend, setPendingImageSend] = useState<{
    asset: ImagePicker.ImagePickerAsset;
    mime: string;
    conv: PrivateConversationWire;
    targetId: string;
    requestId: number;
  } | null>(null);
  const lastPendingImageSendRef = useRef(pendingImageSend);
  const [pendingImageExitActive, setPendingImageExitActive] = useState(Boolean(pendingImageSend));
  useEffect(() => {
    if (pendingImageSend) {
      lastPendingImageSendRef.current = pendingImageSend;
      setPendingImageExitActive(true);
      return;
    }
    if (!lastPendingImageSendRef.current) return;
    const timer = setTimeout(() => {
      lastPendingImageSendRef.current = null;
      setPendingImageExitActive(false);
    }, 260);
    return () => clearTimeout(timer);
  }, [pendingImageSend]);
  const shownPendingImageSend =
    pendingImageSend ?? (pendingImageExitActive ? lastPendingImageSendRef.current : null);
  const [sendingPendingImage, setSendingPendingImage] = useState(false);
  const [actionMsg, setActionMsg] = useState<PrivateChatIM | null>(null);
  const [memberFlips, setMemberFlips] = useState<any[]>([]);
  const memberFlipsRef = useRef<any[]>([]);
  memberFlipsRef.current = memberFlips;
  const [flipCoverage, setFlipCoverage] = useState<PmFlipCoverage>(EMPTY_FLIP_COVERAGE);
  const flipCoverageRef = useRef<PmFlipCoverage>(flipCoverage);
  flipCoverageRef.current = flipCoverage;
  const flipNextBeginRef = useRef(0);
  const flipFetchBusyRef = useRef(false);
  const [flipSyncEntries, setFlipSyncEntries] = useState<SyncedFlipEntry[]>(() =>
    peekFlipSyncEntries(useSettingsStore.getState().settings.p48Token),
  );
  const flipSyncEntriesRef = useRef<SyncedFlipEntry[]>(flipSyncEntries);
  flipSyncEntriesRef.current = flipSyncEntries;
  const flipProbeSeqRef = useRef(0);
  const pendingMinCoverTimeRef = useRef(0);
  const fetchedFlipTargetKeyRef = useRef('');
  const [actionSheetFlipLoading, setActionSheetFlipLoading] = useState(false);
  const actionMsgProbeSeqRef = useRef(0);
  const operatingPmFlipRef = useRef(false);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const mountedRef = useRef(true);

  const [profileTarget, setProfileTarget] = useState<UserProfileTarget | null>(null);
  const [actionConv, setActionConv] = useState<PrivateConversationWire | null>(null);
  const requestIdRef = useRef(0);

  const convRequestIdRef = useRef(0);

  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
      if (convCloseTimerRef.current) clearTimeout(convCloseTimerRef.current);
      if (convEnterRafRef.current !== null) {
        cancelAnimationFrame(convEnterRafRef.current);
        convEnterRafRef.current = null;
      }
      postCloseRefreshIdleRef.current?.cancel();
      postCloseRefreshIdleRef.current = null;
      cancelAnimation(convEnter);
    };
  }, [convEnter]);

  const selTargetId = String(sel ? convTargetId(sel) : '').trim();
  const selTargetIdRef = useRef('');
  selTargetIdRef.current = selTargetId;
  const member = useMemo(() => {
    if (!selTargetId) return null;
    return (
      members.find((m) =>
        [m?.id, m?.userId, m?.memberId].some((v) => {
          const s = String(v ?? '').trim();
          return !!s && s === selTargetId;
        }),
      ) || null
    );
  }, [members, selTargetId]);
  const memberId = member ? String(member.id) : '';
  const prices = pricing?.memberId === memberId ? pricing.rows : [];
  const hasFlipMessages = useMemo(
    () =>
      msgs.some(
        (m) =>
          isPrivateFlipQuestionMessage(m) ||
          Boolean(extractPrivateFlipCard(m, privateMessageMedia(m), false)),
      ),
    [msgs],
  );

  const loadConvsRef = useRef<(initial?: boolean, refreshing?: boolean) => Promise<void>>(() =>
    Promise.resolve(),
  );
  useEffect(() => {
    void loadConvsRef.current();
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || !navigation.isFocused()) return;
      const activeToken = String(tokenRef.current || '').trim();
      if (!activeToken) return;
      if (!selRef.current && !convClosingRef.current) {
        void loadConvsRef.current(true);
        void syncPmUnreadNow();
      }
    });
    return () => sub.remove();
  }, [navigation]);

  useEffect(() => {
    const trimmed = String(token || '').trim();
    setFlipSyncEntries(peekFlipSyncEntries(trimmed));
    if (!trimmed) return;
    let alive = true;
    const offSync = subscribeFlipSync(trimmed, (entries) => {
      if (alive && String(tokenRef.current || '').trim() === trimmed) {
        setFlipSyncEntries(entries);
      }
    });
    void readFlipSyncEntries(trimmed).then((entries) => {
      if (alive && String(tokenRef.current || '').trim() === trimmed) {
        setFlipSyncEntries(entries);
      }
    });
    return () => {
      alive = false;
      offSync();
    };
  }, [token]);

  useEffect(() => {
    if (prevTokenRef.current === token) return;
    prevTokenRef.current = token;
    requestIdRef.current += 1;
    convRequestIdRef.current += 1;
    flipProbeSeqRef.current += 1;
    pendingMinCoverTimeRef.current = 0;
    actionMsgProbeSeqRef.current += 1;
    fetchedFlipTargetKeyRef.current = '';
    flipNextBeginRef.current = 0;
    flipFetchBusyRef.current = false;
    convCloseSeqRef.current += 1;
    convClosingRef.current = false;
    convsLoadedOnceRef.current = false;
    serverUnreadFloorRef.current = 0;
    unreadFloorEpochRef.current += 1;
    clearedUnreadIdsRef.current.clear();
    convCursorRef.current = 0;
    convLoadingRef.current = false;
    msgCursorRef.current = 0;
    msgLoadMoreRef.current = false;
    setLoading(false);
    setConvLoading(false);
    setConvRefreshing(false);
    setConvLoadingMore(false);
    setConvError('');
    setHasMoreConvs(false);
    setHasMoreMsgs(false);
    setLoadingEarlierMsgs(false);
    setSel(null);
    setMsgs([]);
    setConvs([]);
    setMemberFlips([]);
    flipCoverageRef.current = EMPTY_FLIP_COVERAGE;
    setFlipCoverage(EMPTY_FLIP_COVERAGE);
    setActionMsg(null);
    setActionSheetFlipLoading(false);
    setPricing(null);
    setMoney('');
    if (token) {
      void loadConvsRef.current(true);
    }
  }, [token]);

  const loadMemberFlips = useCallback(
    async (
      targetMemberId: string,
      opts?: { force?: boolean; minCoverTimeMs?: number; maxPages?: number },
    ) => {
      const cleanMemberId = String(targetMemberId || '').trim();
      const startToken = String(tokenRef.current || '').trim();
      if (!cleanMemberId || !startToken) return;
      const cacheKey = `${startToken}:${cleanMemberId}`;
      const isInitial = Boolean(opts?.force) || fetchedFlipTargetKeyRef.current !== cacheKey;
      const requestedCoverMs = Number(opts?.minCoverTimeMs) || 0;
      const curCov = flipCoverageRef.current;

      if (!isInitial) {
        if (flipFetchBusyRef.current) {
          if (
            requestedCoverMs > 0 &&
            (!pendingMinCoverTimeRef.current || requestedCoverMs < pendingMinCoverTimeRef.current)
          ) {
            pendingMinCoverTimeRef.current = requestedCoverMs;
          }
          return;
        }
        if (curCov.exhausted) return;
        const alreadyCovered =
          curCov.loaded &&
          requestedCoverMs > 0 &&
          curCov.oldestTimeMs > 0 &&
          curCov.oldestTimeMs < requestedCoverMs - PM_FLIP_MATCH_WINDOW_MS;
        if (alreadyCovered) return;
      }

      if (isInitial) {
        pendingMinCoverTimeRef.current = 0;
        fetchedFlipTargetKeyRef.current = cacheKey;
        flipNextBeginRef.current = 0;
        flipCoverageRef.current = EMPTY_FLIP_COVERAGE;
        setFlipCoverage(EMPTY_FLIP_COVERAGE);
      }
      const seq = ++flipProbeSeqRef.current;
      flipFetchBusyRef.current = true;

      try {
        if (isInitial) {
          try {
            const cached = await readFlipCache(startToken);
            if (
              !mountedRef.current ||
              flipProbeSeqRef.current !== seq ||
              selTargetIdRef.current !== cleanMemberId ||
              String(tokenRef.current || '').trim() !== startToken
            ) {
              return;
            }
            if (cached?.items?.length) {
              const matchingCached = cached.items.filter((item) => {
                const fMember = extractFlipMemberId(item);
                return !fMember || fMember === cleanMemberId;
              });
              if (matchingCached.length > 0) {
                setMemberFlips((prev) => appendFlipPage(prev, matchingCached));
              }
            }
          } catch {}
        }

        let merged = opts?.force ? [] : memberFlipsRef.current;
        let beginLimit = opts?.force ? 0 : flipNextBeginRef.current;
        let oldestTimeMs = opts?.force ? 0 : flipCoverageRef.current.oldestTimeMs;
        const maxPages = Math.max(1, opts?.maxPages ?? 5);

        for (let page = 0; page < maxPages; page += 1) {
          const res = await pocketApi.getFlipList(beginLimit, 100, cleanMemberId, 0);
          if (
            !mountedRef.current ||
            flipProbeSeqRef.current !== seq ||
            selTargetIdRef.current !== cleanMemberId ||
            String(tokenRef.current || '').trim() !== startToken
          ) {
            return;
          }
          const list = normalizeFlipList(res);
          const prevLen = merged.length;
          merged = list.length > 0 ? appendFlipPage(merged, list) : merged;
          const repeatedPage = beginLimit > 0 && list.length > 0 && merged.length === prevLen;
          const exhausted = repeatedPage || isServerFlipPageExhausted(list.length, 100);
          oldestTimeMs = minPositiveFlipTimeMs(oldestTimeMs, list);
          if (!repeatedPage) {
            beginLimit += list.length;
          }
          flipNextBeginRef.current = beginLimit;
          const nextCoverage: PmFlipCoverage = {
            loaded: true,
            exhausted,
            oldestTimeMs,
          };
          flipCoverageRef.current = nextCoverage;
          setMemberFlips(merged);
          setFlipCoverage(nextCoverage);

          if (exhausted) break;

          let targetOldestMsgMs = requestedCoverMs;
          if (!targetOldestMsgMs) {
            for (const m of msgsRef.current) {
              const meta = extractPmFlipQuestionMeta(m);
              if (
                meta &&
                meta.timeMs > 0 &&
                (!targetOldestMsgMs || meta.timeMs < targetOldestMsgMs)
              ) {
                targetOldestMsgMs = meta.timeMs;
              }
            }
          }
          if (
            targetOldestMsgMs > 0 &&
            oldestTimeMs > 0 &&
            oldestTimeMs < targetOldestMsgMs - PM_FLIP_MATCH_WINDOW_MS
          ) {
            break;
          }
        }
      } catch {
      } finally {
        if (flipProbeSeqRef.current === seq) {
          flipFetchBusyRef.current = false;
          const pendingCoverMs = pendingMinCoverTimeRef.current;
          pendingMinCoverTimeRef.current = 0;
          const latestCov = flipCoverageRef.current;
          const stillUncovered =
            pendingCoverMs > 0 &&
            !latestCov.exhausted &&
            (!latestCov.loaded ||
              latestCov.oldestTimeMs <= 0 ||
              latestCov.oldestTimeMs >= pendingCoverMs - PM_FLIP_MATCH_WINDOW_MS);
          if (
            stillUncovered &&
            mountedRef.current &&
            selTargetIdRef.current === cleanMemberId &&
            String(tokenRef.current || '').trim() === startToken
          ) {
            void loadMemberFlipsRef.current?.(cleanMemberId, {
              minCoverTimeMs: pendingCoverMs,
              maxPages: 6,
            });
          }
        }
      }
    },
    [],
  );
  const loadMemberFlipsRef = useRef(loadMemberFlips);
  loadMemberFlipsRef.current = loadMemberFlips;

  useEffect(() => {
    if (!selTargetId) {
      fetchedFlipTargetKeyRef.current = '';
      flipNextBeginRef.current = 0;
      flipFetchBusyRef.current = false;
      pendingMinCoverTimeRef.current = 0;
      setMemberFlips([]);
      setFlipCoverage(EMPTY_FLIP_COVERAGE);
      setActionSheetFlipLoading(false);
      return;
    }
    let minQuestionMs = 0;
    for (const m of msgs) {
      const meta = extractPmFlipQuestionMeta(m);
      if (meta && meta.timeMs > 0 && (!minQuestionMs || meta.timeMs < minQuestionMs)) {
        minQuestionMs = meta.timeMs;
      }
    }
    if (member || hasFlipMessages) {
      void loadMemberFlips(selTargetId, {
        minCoverTimeMs: minQuestionMs,
        maxPages: minQuestionMs > 0 ? 6 : 3,
      });
    }
  }, [hasFlipMessages, loadMemberFlips, member, msgs, selTargetId, token]);

  useEffect(() => {
    if (!memberId) {
      setPricing(null);
      setMoney('');
      return;
    }
    let a = true;
    (async () => {
      try {
        const [pr, mr] = await Promise.all([
          pocketApi.getFlipPrices(memberId),
          pocketApi.getUserMoney().catch(() => null),
        ]);
        if (!a) return;
        const list = unwrapList(pr, [
          'content.customs',
          'content.list',
          'data.customs',
          'customs',
          'list',
        ]);
        const normalizedPrices = normalizePrivateFlipPrices(list);
        setPricing({ memberId, rows: normalizedPrices });
        const firstOpen = normalizedPrices.find(
          (row: FlipPriceRow) => Number(row?.privateCost) > 0,
        );
        setFlipType(firstOpen ? Number(firstOpen.answerType) : 0);
        setMoney(
          pickText(mr, [
            'content.moneyTotal',
            'content.total',
            'content.money',
            'content.balance',
            'data.moneyTotal',
            'data.money',
            'money',
            'balance',
          ]) || '',
        );
      } catch {
        if (a) setPricing(null);
      }
    })();
    return () => {
      a = false;
    };
  }, [memberId, token]);

  const loadConvs = async (initial = true, refreshing = false) => {
    if (!initial && convLoadingRef.current) return;
    const requestId = ++requestIdRef.current;
    const floorEpoch = unreadFloorEpochRef.current;
    if (initial && refreshing) {
      clearedUnreadIdsRef.current.clear();
    }
    convLoadingRef.current = true;
    if (initial) {
      setConvLoading(true);
      setConvLoadingMore(false);
      if (refreshing) setConvRefreshing(true);
    } else {
      setConvLoadingMore(true);
    }
    setConvError('');
    try {
      const numPromise = initial
        ? pocketApi.getUnreadMessageCount().catch(() => null)
        : Promise.resolve(null);
      let cursor = initial ? 0 : convCursorRef.current || 0;
      let all: PrivateConversationWire[] = [];
      let loops = 0;
      const maxLoops = initial ? 5 : 10;
      while (loops < maxLoops) {
        const res = await pocketApi.getPrivateMessageList(cursor, 20);
        if (requestId !== requestIdRef.current) return;
        const list = unwrapList(res, [
          'content.userMessageList',
          'content.list',
          'content.data',
          'data.userMessageList',
          'userMessageList',
          'list',
        ]);
        const incoming = Array.isArray(list) ? list : [];
        all = all.concat(
          incoming.filter(
            (it: PrivateConversationWire) =>
              !all.find(
                (a: PrivateConversationWire) =>
                  (convTargetId(a) || a.userMessageId) === (convTargetId(it) || it.userMessageId),
              ),
          ),
        );
        const nextCursor = Number(res?.content?.lastTime || res?.data?.lastTime || 0);
        if (!nextCursor || !incoming.length || (cursor > 0 && nextCursor === cursor)) break;
        cursor = nextCursor;
        loops += 1;
      }
      const numRes = await numPromise;
      if (requestId !== requestIdRef.current) return;
      const clearedSet = clearedUnreadIdsRef.current;
      const sanitizedAll =
        clearedSet.size > 0
          ? all.map((item) =>
              clearedSet.has(convTargetId(item)) ? clearConversationUnread(item) : item,
            )
          : all;
      if (initial && floorEpoch === unreadFloorEpochRef.current) {
        const serverUnread = resolvePrivateUnreadCount(null, numRes);
        if (serverUnread !== null) {
          serverUnreadFloorRef.current = Math.max(0, serverUnread);
        } else if (refreshing || sumPrivateConversationUnread(sanitizedAll) === 0) {
          serverUnreadFloorRef.current = 0;
        }
      }
      convCursorRef.current = cursor;
      convsLoadedOnceRef.current = true;
      setConvs((prev) => {
        const merged = initial ? sanitizedAll : [...prev, ...sanitizedAll];
        const seen = new Set<string>();
        return merged
          .filter((it) => {
            const key = convTargetId(it) || String(it.userMessageId ?? '');
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
          })
          .sort((a, b) => convTimeNumber(b) - convTimeNumber(a));
      });

      setHasMoreConvs(loops >= maxLoops && cursor > 0);
    } catch (e) {
      if (requestId !== requestIdRef.current) return;
      setConvError(errorMessage(e));
      showToast(t('加载失败：{msg}', { msg: errorMessage(e) }));
    } finally {
      if (requestId === requestIdRef.current) {
        convLoadingRef.current = false;
        setConvLoading(false);
        setConvRefreshing(false);
        setConvLoadingMore(false);
      }
    }
  };
  loadConvsRef.current = loadConvs;

  const finalizeCloseConv = useCallback(
    (tokenId: number) => {
      if (tokenId !== convCloseSeqRef.current) return;
      if (convCloseTimerRef.current) {
        clearTimeout(convCloseTimerRef.current);
        convCloseTimerRef.current = null;
      }
      convClosingRef.current = false;
      convEnterPendingRef.current = false;
      convEnter.value = 0;
      msgCursorRef.current = 0;
      msgLoadMoreRef.current = false;
      msgLoadMoreSeqRef.current += 1;
      setHasMoreMsgs(false);
      setLoadingEarlierMsgs(false);
      setLoading(false);
      setSel(null);
      setMsgs([]);
      setChatSearchOpen(false);
      setChatSearchQuery('');
      setMemberFlips([]);
      flipCoverageRef.current = EMPTY_FLIP_COVERAGE;
      setFlipCoverage(EMPTY_FLIP_COVERAGE);
      fetchedFlipTargetKeyRef.current = '';
      flipNextBeginRef.current = 0;
      flipFetchBusyRef.current = false;
      flipProbeSeqRef.current += 1;
      pendingMinCoverTimeRef.current = 0;
      actionMsgProbeSeqRef.current += 1;
      setZoomPreview(null);
      setVideoModal(null);
      setPendingImageSend(null);
      setSendingPendingImage(false);
      setActionMsg(null);
      setActionSheetFlipLoading(false);
      const closeEpoch = ++unreadFloorEpochRef.current;
      void syncPmUnreadNow({ force: true }).then((synced) => {
        if (mountedRef.current && synced !== null && unreadFloorEpochRef.current === closeEpoch) {
          serverUnreadFloorRef.current = synced;
        }
      });
      postCloseRefreshIdleRef.current?.cancel();
      postCloseRefreshIdleRef.current = runWhenIdle(() => {
        postCloseRefreshIdleRef.current = null;
        if (!selRef.current) {
          clearedUnreadIdsRef.current.clear();
          void loadConvsRef.current(true);
        }
      });
    },
    [convEnter],
  );

  const openConv = async (c: PrivateConversationWire, opts?: { silent?: boolean }) => {
    const silent = opts?.silent === true;
    const requestId = ++convRequestIdRef.current;
    if (!silent) {
      const shouldAnimateEnter = !selRef.current || convClosingRef.current;
      const isSameSel = selRef.current === c;
      if (convCloseTimerRef.current) {
        clearTimeout(convCloseTimerRef.current);
        convCloseTimerRef.current = null;
      }
      if (convEnterRafRef.current !== null) {
        cancelAnimationFrame(convEnterRafRef.current);
        convEnterRafRef.current = null;
      }
      postCloseRefreshIdleRef.current?.cancel();
      postCloseRefreshIdleRef.current = null;
      convCloseSeqRef.current += 1;
      convClosingRef.current = false;
      if (isSameSel) {
        convEnterPendingRef.current = false;
        cancelAnimation(convEnter);
        convEnter.value = reduceMotionRef.current
          ? 1
          : withTiming(1, {
              duration: 220,
              easing: Easing.out(Easing.cubic),
            });
      } else if (shouldAnimateEnter) {
        convEnter.value = 0;
        convEnterPendingRef.current = true;
      }
      msgCursorRef.current = 0;
      msgLoadMoreRef.current = false;
      msgLoadMoreSeqRef.current += 1;
      setHasMoreMsgs(false);
      setLoadingEarlierMsgs(false);
      setSel(c);
      setMsgs([]);
      setChatSearchOpen(false);
      setChatSearchQuery('');
      setMemberFlips([]);
      setFlipCoverage(EMPTY_FLIP_COVERAGE);
      fetchedFlipTargetKeyRef.current = '';
      flipNextBeginRef.current = 0;
      flipFetchBusyRef.current = false;
      flipProbeSeqRef.current += 1;
      flipCoverageRef.current = EMPTY_FLIP_COVERAGE;
      pendingMinCoverTimeRef.current = 0;
      actionMsgProbeSeqRef.current += 1;
      setFlipType(0);
      setZoomPreview(null);
      setVideoModal(null);
      setPendingImageSend(null);
      setSendingPendingImage(false);
      setActionMsg(null);
      setActionSheetFlipLoading(false);
      setLoading(true);
      if (scrollTimerRef.current) {
        clearTimeout(scrollTimerRef.current);
        scrollTimerRef.current = null;
      }
    } else {
      setSel(c);
    }
    try {
      let resolvedUid = effectiveUid;
      if (!uid || !myAvatarFallback) {
        const info = await pocketApi.getNimLoginInfo().catch(() => null);
        const id = pickText(info, ['content.userInfo.userId', 'content.userId', 'id', 'userId']);
        const av = normalizeUrl(
          pickText(info, [
            'content.userInfo.avatar',
            'content.avatar',
            'userInfo.avatar',
            'avatar',
          ]),
        );
        if (id && requestId === convRequestIdRef.current) {
          resolvedUid = String(id);
          setUid(String(id));
        }
        if (av && requestId === convRequestIdRef.current) setMyAvatarFallback(av);
      }
      const targetId = convTargetId(c);
      const res = await pocketApi.getPrivateMessageDetail(targetId, 0);
      if (requestId !== convRequestIdRef.current) return;
      const list = unwrapList(res, [
        'content.messageList',
        'content.messages',
        'content.list',
        'messageList',
        'list',
      ]);
      const nextCursor = Number(
        res?.content?.lastTime ?? res?.content?.nextTime ?? res?.data?.lastTime ?? 0,
      );
      if (targetId) {
        clearedUnreadIdsRef.current.add(targetId);
      }
      const openEpoch = ++unreadFloorEpochRef.current;
      const matchedConvs = convsRef.current.filter((item) => convTargetId(item) === targetId);
      if (matchedConvs.length > 0) {
        const clearedUnread = matchedConvs.reduce(
          (sum, item) => sum + getConversationUnreadCount(item),
          0,
        );
        if (clearedUnread > 0) {
          serverUnreadFloorRef.current = Math.max(0, serverUnreadFloorRef.current - clearedUnread);
        }
      } else {
        serverUnreadFloorRef.current = 0;
      }
      setConvs((prev) =>
        prev.map((item) =>
          convTargetId(item) === targetId ? clearConversationUnread(item) : item,
        ),
      );
      void syncPmUnreadNow({ force: true }).then((synced) => {
        if (mountedRef.current && synced !== null && unreadFloorEpochRef.current === openEpoch) {
          serverUnreadFloorRef.current = synced;
        }
      });
      const visibleList = list.filter((item) => Boolean(item) && !isHiddenControlMessage(item));
      const activeToken = String(tokenRef.current || '').trim();
      if (activeToken) {
        const answeredFlipQids = extractAnsweredFlipQuestionIds(
          visibleList,
          targetId,
          String(resolvedUid || effectiveUid),
        );
        if (answeredFlipQids.length > 0) {
          void markFlipQuestionsSeen(activeToken, answeredFlipQids).catch(() => {});
        }
      }
      let latestVisible: PrivateMessageWire | null = null;
      for (const item of visibleList) {
        if (!latestVisible || msgTimeNumber(item) >= msgTimeNumber(latestVisible)) {
          latestVisible = item;
        }
      }
      if (latestVisible) {
        const latestSummary = formatPrivateMessageSummary(
          latestVisible,
          isMineMessage(latestVisible, targetId, String(resolvedUid || effectiveUid)),
        );
        if (latestSummary) {
          saveRichPreview(targetId, msgTimeNumber(latestVisible), latestSummary);
        }
      }
      if (!silent) {
        msgCursorRef.current = Number.isFinite(nextCursor) && nextCursor > 0 ? nextCursor : 0;
        setHasMoreMsgs(list.length > 0 && msgCursorRef.current > 0);
      }
      startTransition(() => {
        setMsgs((prev) => {
          if (!silent || !prev.length) return oldestFirst(visibleList, msgTimeNumber);
          const mergedMap = new Map<string, PrivateMessageWire>();
          for (const item of prev) mergedMap.set(msgId(item), item);
          for (const item of visibleList) mergedMap.set(msgId(item), item);
          return oldestFirst(Array.from(mergedMap.values()), msgTimeNumber);
        });
      });
      if (!silent) {
        scrollTimerRef.current = setTimeout(
          () => flatRef.current?.scrollToOffset?.({ offset: 0, animated: false }),
          150,
        );
      }
    } catch (e) {
      if (requestId !== convRequestIdRef.current) return;
      showToast(t('加载失败：{msg}', { msg: errorMessage(e) }));
    } finally {
      if (requestId === convRequestIdRef.current) setLoading(false);
    }
  };

  const loadEarlierMsgs = useCallback(async () => {
    const activeConv = selRef.current;
    const sentCursor = msgCursorRef.current;
    if (!activeConv || msgLoadMoreRef.current || !hasMoreMsgs || !sentCursor) return;
    const loadEarlierSeq = ++msgLoadMoreSeqRef.current;
    const targetId = convTargetId(activeConv);
    msgLoadMoreRef.current = true;
    setLoadingEarlierMsgs(true);
    try {
      const res = await pocketApi.getPrivateMessageDetail(targetId, sentCursor);
      if (loadEarlierSeq !== msgLoadMoreSeqRef.current || convTargetId(selRef.current) !== targetId)
        return;
      const list = unwrapList(res, [
        'content.messageList',
        'content.messages',
        'content.list',
        'messageList',
        'list',
      ]);
      const nextCursor = Number(
        res?.content?.lastTime ?? res?.content?.nextTime ?? res?.data?.lastTime ?? 0,
      );
      const validNext = Number.isFinite(nextCursor) && nextCursor > 0 ? nextCursor : 0;
      const visibleList = list.filter((item) => Boolean(item) && !isHiddenControlMessage(item));
      setMsgs((prev) => {
        if (!visibleList.length) return prev;
        const mergedMap = new Map<string, PrivateMessageWire>();
        for (const item of prev) mergedMap.set(msgId(item), item);
        for (const item of visibleList) mergedMap.set(msgId(item), item);
        return oldestFirst(Array.from(mergedMap.values()), msgTimeNumber);
      });
      const advanced = validNext > 0 && validNext !== sentCursor;
      msgCursorRef.current = advanced ? validNext : 0;
      setHasMoreMsgs(list.length > 0 && advanced);
    } catch (e) {
      if (
        loadEarlierSeq === msgLoadMoreSeqRef.current &&
        convTargetId(selRef.current) === targetId
      ) {
        showToast(t('加载失败：{msg}', { msg: errorMessage(e) }));
      }
    } finally {
      if (loadEarlierSeq === msgLoadMoreSeqRef.current) {
        msgLoadMoreRef.current = false;
        setLoadingEarlierMsgs(false);
      }
    }
  }, [hasMoreMsgs, showToast, t]);

  const closeConv = useCallback(() => {
    if (convClosingRef.current || !selRef.current) return;
    convEnterPendingRef.current = false;
    if (convEnterRafRef.current !== null) {
      cancelAnimationFrame(convEnterRafRef.current);
      convEnterRafRef.current = null;
    }
    if (convCloseTimerRef.current) {
      clearTimeout(convCloseTimerRef.current);
      convCloseTimerRef.current = null;
    }
    Keyboard.dismiss();
    ++convRequestIdRef.current;
    msgLoadMoreSeqRef.current += 1;
    const closeToken = ++convCloseSeqRef.current;
    convClosingRef.current = true;
    cancelAnimation(convEnter);
    if (reduceMotionRef.current) {
      convEnter.value = 0;
      finalizeCloseConv(closeToken);
      return;
    }
    convCloseTimerRef.current = setTimeout(() => {
      finalizeCloseConv(closeToken);
    }, 320);
    convEnter.value = withTiming(
      0,
      { duration: 220, easing: Easing.out(Easing.cubic) },
      (finished) => {
        if (finished) {
          scheduleOnRN(finalizeCloseConv, closeToken);
        }
      },
    );
  }, [convEnter, finalizeCloseConv]);

  useIosSwipeBackGuard(Boolean(sel));

  useFocusedBackHandler(() => {
    if (selRef.current) {
      if (!convClosingRef.current) {
        closeConv();
      }
      return true;
    }
    return false;
  });

  const route = useRoute<RouteProp<RootStackParamList, 'PrivateMessagesScreen'>>();
  const initialRouteTargetRef = useRef('');
  const routeTargetId = String(route?.params?.targetUserId || '').trim();
  const routeTargetName = String(route?.params?.targetName || '');
  const routeTargetNonce = route?.params?.nonce ?? '';
  useEffect(() => {
    if (!routeTargetId) return;
    const targetKey = `${routeTargetId}:${routeTargetNonce}`;
    if (initialRouteTargetRef.current === targetKey) return;
    initialRouteTargetRef.current = targetKey;
    void openConv({
      targetUserId: routeTargetId,
      user: { userId: routeTargetId, nickname: routeTargetName },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeTargetId, routeTargetNonce]);

  const pickAndSendImage = async () => {
    if (!sel) return;
    const selectedConv = sel;
    const requestId = convRequestIdRef.current;

    if (member) {
      showToast(t('成员私信不支持发送图片'));
      return;
    }
    if (flipType > 0) {
      showToast(t('翻牌模式不能发送图片'));
      return;
    }
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        showToast(t('需要相册权限才能发图片'));
        return;
      }
      const picked = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        quality: 0.9,
      });
      if (picked.canceled || !picked.assets?.length) return;
      const asset = picked.assets[0];
      const mime = String(asset.mimeType || 'image/jpeg').toLowerCase();
      if (!['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'].includes(mime)) {
        showToast(t('请选择 JPG、PNG、WEBP 或 GIF 图片'));
        return;
      }
      if (Number(asset.fileSize || 0) > 20 * 1024 * 1024) {
        showToast(t('图片不能超过 20MB'));
        return;
      }
      const targetId = convTargetId(selectedConv);
      if (!targetId) return;
      if (requestId !== convRequestIdRef.current) return;
      setPendingImageSend({
        asset,
        mime,
        conv: selectedConv,
        targetId,
        requestId,
      });
    } catch (e) {
      if (requestId === convRequestIdRef.current)
        showToast(t('发送图片失败：{msg}', { msg: errorMessage(e) }));
    }
  };

  const confirmSendPendingImage = async () => {
    const draft = pendingImageSend;
    if (!draft || sendingPendingImage) return;
    const { asset, mime, conv: selectedConv, targetId, requestId } = draft;
    setSendingPendingImage(true);
    setLoading(true);
    try {
      const uploaded: WireRecord = await pocketApi.uploadPocketImage({
        uri: asset.uri,
        fileName: asset.fileName || `private-message-${Date.now()}.jpg`,
        mimeType: mime,
      });
      const uploadedItem: WireRecord = uploaded?.content || {};

      const pickerW = Number(asset.width || 0) || 0;
      const pickerH = Number(asset.height || 0) || 0;
      const localSize =
        pickerW > 0 && pickerH > 0
          ? { width: pickerW, height: pickerH }
          : await new Promise<{ width: number; height: number }>((resolve) => {
              Image.getSize(
                asset.uri,
                (width, height) => resolve({ width, height }),
                () => resolve({ width: 0, height: 0 }),
              );
            });
      await pocketApi.sendPrivateImageMessage(targetId, {
        imgUrl: uploaded.path,
        imgWidth: Number(uploadedItem.width) || localSize.width || 0,
        imgHeight: Number(uploadedItem.height) || localSize.height || 0,
        imgSize: Number(uploadedItem.size) || Number(asset.fileSize || 0) || 0,
      });
      if (requestId !== convRequestIdRef.current) return;
      setPendingImageSend(null);
      showToast(t('已发送'));
      await openConv(selectedConv, { silent: true });
    } catch (e) {
      if (requestId === convRequestIdRef.current)
        showToast(t('发送图片失败：{msg}', { msg: errorMessage(e) }));
    } finally {
      if (requestId === convRequestIdRef.current) {
        setSendingPendingImage(false);
        setLoading(false);
      }
    }
  };

  const confirmDeletePrivateMessage = useCallback(
    (item: PrivateMessageWire) => {
      const realId = realServerMsgId(item);
      if (!realId) {
        showToast(t('该消息缺少服务器标识，不支持删除'));
        return;
      }
      const localId = msgId(item);
      showDialog(t('删除消息'), t('删除这条私信？'), [
        { text: t('取消'), style: 'cancel' },
        {
          text: t('删除'),
          style: 'destructive',
          onPress: () => {
            void pocketApi
              .deletePrivateMessage(realId)
              .then(() => {
                setMsgs((prev) => prev.filter((m) => msgId(m) !== localId));
                showToast(t('已删除'));
              })
              .catch((e) => showToast(t('删除失败：{msg}', { msg: errorMessage(e) })));
          },
        },
      ]);
    },
    [showToast, t],
  );

  const doSend = async (rawText: string, customCost?: number): Promise<boolean> => {
    const txt = String(rawText || '').trim();
    if (!txt || !sel || loading || convClosingRef.current) return false;
    const selectedConv = sel;
    const requestId = convRequestIdRef.current;
    setLoading(true);
    try {
      if (member) {
        const p = prices.find((x) => x.answerType === flipType);
        const minCost = p ? Number(p.privateCost) || 0 : 0;
        if (!p || minCost <= 0) {
          showToast(t('该成员暂未开放私密翻牌'));
          setLoading(false);
          return false;
        }
        const rawCost =
          customCost !== undefined && Number.isFinite(customCost)
            ? Math.floor(customCost)
            : minCost;
        if (rawCost < minCost) {
          showToast(t('鸡腿数不能低于官方底价 {min}', { min: minCost }));
          setLoading(false);
          return false;
        }
        const cost = rawCost;
        const submitToken = String(useSettingsStore.getState().settings.p48Token || '').trim();
        await pocketApi.sendFlipQuestion({
          memberId: parseInt(String(member.id), 10) || 0,
          content: txt,
          type: 2,
          cost,
          answerType: flipType,
        });
        notifyRealtimePushFlipSubmitted();
        if (
          submitToken &&
          String(useSettingsStore.getState().settings.p48Token || '').trim() === submitToken
        ) {
          void recordFlipRecentTarget(submitToken, member);
        }
        if (requestId !== convRequestIdRef.current) return true;
        showToast(t('翻牌已提交'));
        void pocketApi
          .getUserMoney()
          .then((mr) => {
            if (
              !mountedRef.current ||
              String(tokenRef.current || '').trim() !== submitToken ||
              selTargetIdRef.current !== convTargetId(selectedConv)
            )
              return;
            const nextMoney = pickText(mr, [
              'content.moneyTotal',
              'content.total',
              'content.money',
              'content.balance',
              'data.moneyTotal',
              'data.money',
              'money',
              'balance',
            ]);
            if (nextMoney) setMoney(nextMoney);
          })
          .catch(() => {});
        await openConv(selectedConv, { silent: true });
        if (
          mountedRef.current &&
          String(tokenRef.current || '').trim() === submitToken &&
          selTargetIdRef.current === convTargetId(selectedConv)
        ) {
          void loadMemberFlips(convTargetId(selectedConv), { force: true });
        }
      } else {
        await pocketApi.sendPrivateMessageReply(convTargetId(selectedConv), txt);
        if (requestId !== convRequestIdRef.current) return true;
        showToast(t('已发送'));
        await openConv(selectedConv, { silent: true });
      }
      return true;
    } catch (e) {
      if (requestId === convRequestIdRef.current)
        showToast(t('发送失败：{msg}', { msg: errorMessage(e) }));
      return false;
    } finally {
      if (requestId === convRequestIdRef.current) setLoading(false);
    }
  };
  const doSendRef = useRef(doSend);
  doSendRef.current = doSend;
  const handleSendText = useCallback(
    (rawText: string, customCost?: number) => doSendRef.current(rawText, customCost),
    [],
  );
  const handleBelowMinCost = useCallback(
    (minCost: number) => {
      showToast(t('鸡腿数不能低于官方底价 {min}', { min: minCost }));
    },
    [showToast, t],
  );
  const handleChatSend = useCallback((sentMsgs: any[]) => {
    const outgoing = String(sentMsgs?.[0]?.text ?? '').trim();
    if (outgoing) void doSendRef.current(outgoing);
  }, []);
  const pickAndSendImageRef = useRef(pickAndSendImage);
  pickAndSendImageRef.current = pickAndSendImage;
  const handlePickImage = useCallback(() => {
    void pickAndSendImageRef.current();
  }, []);
  const handleRecharge = useCallback(() => {
    navigation.navigate('RechargeScreen');
  }, [navigation]);

  const memberFlipIds = useMemo(
    () =>
      Array.from(
        new Set(
          [selTargetId, member?.id, member?.userId, member?.memberId]
            .map((x) => String(x ?? '').trim())
            .filter(Boolean),
        ),
      ),
    [member, selTargetId],
  );
  const memberFlipIdsRef = useRef<string[]>(memberFlipIds);
  memberFlipIdsRef.current = memberFlipIds;

  const dmIms = useMemo(
    () =>
      sel
        ? buildPrivateIms(
            msgs,
            convTargetId(sel),
            effectiveUid,
            convName(sel),
            peerAvatarUrl(sel, member),
            memberFlips,
            flipSyncEntries,
            memberFlipIds,
            flipCoverage,
          )
        : [],
    [msgs, sel, effectiveUid, member, memberFlips, flipSyncEntries, memberFlipIds, flipCoverage],
  );

  const isMemberThread = useMemo(
    () =>
      Boolean(member) ||
      dmIms.some((m) => Boolean(m.flipCard) || isPrivateFlipQuestionMessage(m.original)),
    [dmIms, member],
  );

  const activeActionMsg = useMemo(() => {
    if (!actionMsg) return null;
    return dmIms.find((m) => m._id === actionMsg._id) || actionMsg;
  }, [actionMsg, dmIms]);
  const lastActionMsgRef = useRef(activeActionMsg);
  const [actionMsgExitActive, setActionMsgExitActive] = useState(Boolean(activeActionMsg));
  useEffect(() => {
    if (activeActionMsg) {
      lastActionMsgRef.current = activeActionMsg;
      setActionMsgExitActive(true);
      return;
    }
    if (!lastActionMsgRef.current) return;
    const timer = setTimeout(() => {
      lastActionMsgRef.current = null;
      setActionMsgExitActive(false);
    }, 260);
    return () => clearTimeout(timer);
  }, [activeActionMsg]);
  const shownActionMsg = activeActionMsg ?? (actionMsgExitActive ? lastActionMsgRef.current : null);
  const shownActionFlipMatch = shownActionMsg?.flipMatch || null;

  const dmTargetId = sel ? convTargetId(sel) : '';
  const dmPeerName = sel ? convName(sel) : '';
  const dmPeerAvatar = sel ? peerAvatarUrl(sel, member) : '';
  const openPeerProfile = useCallback(() => {
    if (!dmTargetId) return;
    setProfileTarget({ userId: dmTargetId, nick: dmPeerName, avatar: dmPeerAvatar });
  }, [dmTargetId, dmPeerName, dmPeerAvatar]);

  const filteredDmIms = useMemo(() => {
    const q = chatSearchQuery.trim().toLowerCase();
    if (!chatSearchOpen || !q) return dmIms;
    return dmIms.filter((im) => {
      if (
        String(im.text || '')
          .toLowerCase()
          .includes(q)
      )
        return true;
      const flipQ = String(im.flipCard?.question || '').toLowerCase();
      const flipA = String(im.flipCard?.answerText || '').toLowerCase();
      if (flipQ.includes(q) || flipA.includes(q)) return true;
      const mediaUrl =
        im.media?.type === 'audio'
          ? String(im.media.url || '')
          : im.flipCard?.media?.type === 'audio'
            ? String(im.flipCard.media.url || '')
            : '';
      const audioUrl = String(im.audio || mediaUrl || '').trim();
      if (audioUrl) {
        const transcript = asrTranscripts[audioUrl]?.text;
        if (typeof transcript === 'string' && transcript.toLowerCase().includes(q)) return true;
      }
      return false;
    });
  }, [asrTranscripts, chatSearchOpen, chatSearchQuery, dmIms]);

  const handleToggleStarPmMsg = useCallback(
    (target: PrivateChatIM) => {
      const mType = target.media?.type || target.flipCard?.media?.type;
      const audioUrl =
        mType === 'audio'
          ? String(target.media?.url || target.flipCard?.media?.url || target.audio || '').trim()
          : '';
      const voiceDuration =
        mType === 'audio'
          ? parseVoiceDurationSeconds(target.media?.duration ?? target.flipCard?.media?.duration)
          : undefined;
      const transcript = audioUrl ? asrTranscripts[audioUrl]?.text : undefined;
      const rawText = target.flipCard
        ? [
            target.flipCard.question ? `${t('问')}：${target.flipCard.question}` : '',
            target.flipCard.answerText ? `${t('答')}：${target.flipCard.answerText}` : '',
          ]
            .filter(Boolean)
            .join('\n')
        : isMediaPlaceholderText(target.text)
          ? ''
          : String(target.text || '').trim();
      const starId = `pm:${dmTargetId}:${target._id}`;
      void useStarredMessagesStore
        .getState()
        .toggleStar({
          id: starId,
          source: 'pm',
          roomId: dmTargetId,
          roomName: dmPeerName || t('私信'),
          senderName: target.isMine ? t('我') : target.user?.name || dmPeerName || t('成员'),
          senderAvatar: target.user?.avatar || dmPeerAvatar || undefined,
          text: rawText,
          voiceUrl: audioUrl || undefined,
          voiceDuration,
          voiceTranscript: transcript || undefined,
          imageUrl:
            mType === 'image' ? target.media?.url || target.flipCard?.media?.url : undefined,
          videoUrl:
            mType === 'video' ? target.media?.url || target.flipCard?.media?.url : undefined,
          createdAt: target.createdAt instanceof Date ? target.createdAt.getTime() : Date.now(),
        })
        .then((added) => {
          showToast(added ? t('已加入收藏夹') : t('已取消收藏'));
        });
    },
    [asrTranscripts, dmPeerAvatar, dmPeerName, dmTargetId, showToast, t],
  );

  const handleExportPmChat = useCallback(() => {
    const sourceList = filteredDmIms.length ? filteredDmIms : dmIms;
    if (!sourceList.length || !dmPeerName) {
      showToast(t('暂无可导出的私信记录'));
      return;
    }
    const ordered = [...sourceList].reverse();
    const md = buildChatExportMarkdown({
      title: `${dmPeerName} · ${t('私信记录')}`,
      subtitle: t('导出 {count} 条已加载消息', { count: ordered.length }),
      items: ordered.map((im) => {
        const mType = im.media?.type || im.flipCard?.media?.type;
        const audioUrl =
          mType === 'audio'
            ? String(im.media?.url || im.flipCard?.media?.url || im.audio || '').trim()
            : '';
        const transcript = audioUrl ? asrTranscripts[audioUrl]?.text : undefined;
        const rawText = im.flipCard
          ? [
              im.flipCard.question ? `${t('问')}：${im.flipCard.question}` : '',
              im.flipCard.answerText ? `${t('答')}：${im.flipCard.answerText}` : '',
            ]
              .filter(Boolean)
              .join('\n')
          : isMediaPlaceholderText(im.text)
            ? ''
            : String(im.text || '').trim();
        return {
          sender: im.isMine ? t('我') : im.user?.name || dmPeerName,
          time: im.exactTimeLabel || formatTimestamp(im.createdAt.getTime()),
          text: rawText,
          transcript,
          mediaLabel:
            mType === 'image'
              ? t('图片')
              : mType === 'video'
                ? t('视频')
                : audioUrl
                  ? t('语音')
                  : undefined,
        };
      }),
    });
    void exportMarkdownFile(`pm-${dmPeerName}`, md)
      .then((res) => {
        if (res === 'copied') showToast(t('已复制私信记录 Markdown 到剪贴板'));
      })
      .catch(() => showToast(t('导出失败')));
  }, [asrTranscripts, dmIms, dmPeerName, filteredDmIms, showToast, t]);

  const dmImageGallery = useMemo(() => {
    const urls: string[] = [];
    const seen = new Set<string>();
    for (let i = dmIms.length - 1; i >= 0; i -= 1) {
      const media = dmIms[i]?.media;
      if (media?.type === 'image' && media.url && !seen.has(media.url)) {
        seen.add(media.url);
        urls.push(media.url);
      }
    }
    return urls;
  }, [dmIms]);

  const openImagePreview = useCallback(
    (imageUrl: string) => {
      if (!imageUrl) return;
      const idx = dmImageGallery.indexOf(imageUrl);
      if (idx >= 0) {
        setZoomPreview({ url: imageUrl, images: dmImageGallery, index: idx });
      } else {
        setZoomPreview({ url: imageUrl, images: [imageUrl], index: 0 });
      }
    },
    [dmImageGallery],
  );

  const closeActionSheet = useCallback(() => {
    actionMsgProbeSeqRef.current += 1;
    setActionSheetFlipLoading(false);
    setActionMsg(null);
  }, []);

  const probeMemberFlipsForMessage = useCallback(
    async (targetId: string, targetMsg: PrivateChatIM) => {
      const startToken = String(tokenRef.current || '').trim();
      if (!targetId || !startToken) return;
      const probeSeq = ++actionMsgProbeSeqRef.current;
      const targetMeta = extractPmFlipQuestionMeta(targetMsg.original);
      setActionSheetFlipLoading(true);
      try {
        let merged = memberFlipsRef.current;
        let beginLimit = flipCoverageRef.current.loaded ? flipNextBeginRef.current : 0;
        let oldestTimeMs = flipCoverageRef.current.loaded
          ? flipCoverageRef.current.oldestTimeMs
          : 0;
        let exhausted = flipCoverageRef.current.loaded ? flipCoverageRef.current.exhausted : false;

        for (let page = 0; page < 20 && !exhausted; page += 1) {
          const res = await pocketApi.getFlipList(beginLimit, 100, targetId, 0);
          if (
            !mountedRef.current ||
            actionMsgProbeSeqRef.current !== probeSeq ||
            selTargetIdRef.current !== targetId ||
            String(tokenRef.current || '').trim() !== startToken
          ) {
            return;
          }
          const list = normalizeFlipList(res);
          const prevLen = merged.length;
          merged = list.length > 0 ? appendFlipPage(merged, list) : merged;
          const repeatedPage = beginLimit > 0 && list.length > 0 && merged.length === prevLen;
          exhausted = repeatedPage || isServerFlipPageExhausted(list.length, 100);
          oldestTimeMs = minPositiveFlipTimeMs(oldestTimeMs, list);
          if (!repeatedPage) {
            beginLimit += list.length;
          }
          flipNextBeginRef.current = beginLimit;
          const nextCoverage: PmFlipCoverage = {
            loaded: true,
            exhausted,
            oldestTimeMs,
          };
          flipCoverageRef.current = nextCoverage;
          setMemberFlips(merged);
          setFlipCoverage(nextCoverage);

          const resolved = resolvePmFlipStates({
            messages: [
              { msgKey: targetMsg._id, item: targetMsg.original, isMine: targetMsg.isMine },
            ],
            memberId: targetId,
            memberIds: memberFlipIdsRef.current,
            flipItems: merged,
            syncEntries: flipSyncEntriesRef.current,
            flipCoverage: nextCoverage,
          }).get(targetMsg._id);
          if (resolved?.actionMode || resolved?.statusKind || exhausted) break;
          if (
            targetMeta &&
            targetMeta.timeMs > 0 &&
            oldestTimeMs > 0 &&
            oldestTimeMs < targetMeta.timeMs - PM_FLIP_MATCH_WINDOW_MS
          ) {
            break;
          }
        }
      } catch {
      } finally {
        if (mountedRef.current && actionMsgProbeSeqRef.current === probeSeq) {
          setActionSheetFlipLoading(false);
        }
      }
    },
    [],
  );

  const openActionSheet = useCallback(
    (msg: PrivateChatIM) => {
      Keyboard.dismiss();
      actionMsgProbeSeqRef.current += 1;
      setActionSheetFlipLoading(false);
      setActionMsg(msg);
      const match = msg.flipMatch;
      if (
        msg.isMine &&
        isPrivateFlipQuestionMessage(msg.original) &&
        !match?.hiddenDeleted &&
        !match?.actionMode &&
        !match?.statusKind
      ) {
        void probeMemberFlipsForMessage(selTargetIdRef.current, msg);
      }
    },
    [probeMemberFlipsForMessage],
  );

  const confirmWithdrawPmFlip = useCallback(
    (chatMsg: PrivateChatIM, match: ResolvedPmFlipMatch) => {
      if (operatingPmFlipRef.current) return;
      const qid = String(match.questionId || '').trim();
      if (!qid) {
        showToast(t('该翻牌缺少服务器标识，暂不支持操作'));
        return;
      }
      const targetMember = String(match.memberId || selTargetIdRef.current || '').trim();
      const serverMsgId = realServerMsgId(chatMsg.original) || '';
      showDialog(t('撤回翻牌'), t('确定要撤回这条提问吗？撤回后鸡腿将退回到您的账户。'), [
        { text: t('取消'), style: 'cancel' },
        {
          text: t('撤回'),
          style: 'destructive',
          onPress: async () => {
            if (operatingPmFlipRef.current) return;
            const runToken = String(tokenRef.current || '').trim();
            if (!runToken) {
              showToast(t('请先登录账号'));
              return;
            }
            operatingPmFlipRef.current = true;
            try {
              await pocketApi.operateFlipQuestion(qid, 1, targetMember);
              await recordSyncedFlipOperation({
                token: runToken,
                state: 'withdrawn',
                questionId: qid,
                memberId: targetMember,
                questionText: match.questionText,
                qtimeMs: match.qtimeMs,
                ...(serverMsgId ? { msgId: serverMsgId } : {}),
              });
              void pocketApi
                .getUserMoney()
                .then((mr) => {
                  if (!mountedRef.current || String(tokenRef.current || '').trim() !== runToken) {
                    return;
                  }
                  const nextMoney = pickText(mr, [
                    'content.moneyTotal',
                    'content.total',
                    'content.money',
                    'content.balance',
                    'data.moneyTotal',
                    'data.money',
                    'money',
                    'balance',
                  ]);
                  if (nextMoney) setMoney(nextMoney);
                })
                .catch(() => {});
              showToast(t('撤回成功，鸡腿将退回您的账户'));
            } catch (error) {
              if (mountedRef.current && String(tokenRef.current || '').trim() === runToken) {
                showToast(t('撤回失败：{msg}', { msg: errorMessage(error) }));
              }
            } finally {
              operatingPmFlipRef.current = false;
            }
          },
        },
      ]);
    },
    [showToast, t],
  );

  const confirmDeletePmFlip = useCallback(
    (chatMsg: PrivateChatIM, match: ResolvedPmFlipMatch) => {
      if (operatingPmFlipRef.current) return;
      const serverMsgId = realServerMsgId(chatMsg.original);
      const localKey = msgId(chatMsg.original);
      const qid = String(match.questionId || '').trim();
      const targetMember = String(match.memberId || selTargetIdRef.current || '').trim();
      showDialog(
        t('删除消息'),
        t('确定要删除这条翻牌记录吗？删除后翻牌页与私信将同步移除，不可恢复。'),
        [
          { text: t('取消'), style: 'cancel' },
          {
            text: t('删除'),
            style: 'destructive',
            onPress: async () => {
              if (operatingPmFlipRef.current) return;
              const runToken = String(tokenRef.current || '').trim();
              if (!runToken) {
                showToast(t('请先登录账号'));
                return;
              }
              operatingPmFlipRef.current = true;
              try {
                if (match.hasServerFlipRecord && qid) {
                  await pocketApi.operateFlipQuestion(qid, 2, targetMember);
                }
                if (serverMsgId && !serverMsgId.startsWith('local-')) {
                  await pocketApi.deletePrivateMessage(serverMsgId);
                }
                if (mountedRef.current && String(tokenRef.current || '').trim() === runToken) {
                  setMsgs((prev) => prev.filter((m) => msgId(m) !== localKey));
                }
                await recordSyncedFlipOperation({
                  token: runToken,
                  state: 'deleted',
                  questionId: qid,
                  memberId: targetMember,
                  questionText: match.questionText,
                  qtimeMs: match.qtimeMs,
                  ...(serverMsgId ? { msgId: serverMsgId } : {}),
                });
                showToast(t('已删除'));
              } catch (error) {
                if (mountedRef.current && String(tokenRef.current || '').trim() === runToken) {
                  showToast(t('删除失败：{msg}', { msg: errorMessage(error) }));
                }
              } finally {
                operatingPmFlipRef.current = false;
              }
            },
          },
        ],
      );
    },
    [showToast, t],
  );

  const copyActionMsgText = useCallback(
    (msg: PrivateChatIM) => {
      const fc = msg.flipCard;
      const textToCopy = fc
        ? [fc.question ? `${t('问')}: ${fc.question}` : '', fc.answerText]
            .filter(Boolean)
            .join('\n')
        : !isMediaPlaceholderText(msg.text)
          ? msg.text
          : '';
      if (!textToCopy) {
        showToast(t('暂无可复制文字'));
        return;
      }
      Clipboard.setString(textToCopy);
      showToast(t('已复制'));
    },
    [showToast, t],
  );

  const downloadActionMsgMedia = useCallback(
    (msg: PrivateChatIM) => {
      const media = msg.media;
      if (!media?.url) return;
      const dlType = media.type === 'audio' ? 'voice' : media.type === 'video' ? 'video' : 'image';
      const isFlip = Boolean(msg.flipCard);
      const msgTs =
        msgTimeNumber(msg.original) ||
        msg.createdAt?.getTime?.() ||
        msg.flipMatch?.qtimeMs ||
        Date.now();
      const kindLabel =
        dlType === 'voice'
          ? isFlip
            ? t('语音翻牌')
            : t('语音')
          : dlType === 'video'
            ? isFlip
              ? t('视频翻牌')
              : t('视频')
            : t('图片');
      const snippet = msg.flipCard?.question || '';
      const avatar = msg.user?.avatar || dmPeerAvatar || undefined;
      void enqueueDownload({
        url: media.url,
        type: dlType,
        name: buildMediaDownloadName({
          date: msgTs,
          nickname: dmPeerName || undefined,
          kind: kindLabel,
          snippet,
          fallbackPrefix: isFlip ? 'flip' : 'dm',
        }),
        replayMeta: {
          nickname: dmPeerName || undefined,
          avatar,
          startTime: msgTs,
          durationSec: Number(media.duration) || undefined,
        },
      })
        .then(() => showToast(t('已加入下载管理')))
        .catch((e) => showToast(t('下载失败：{msg}', { msg: errorMessage(e) })));
    },
    [dmPeerAvatar, dmPeerName, showToast, t],
  );

  const renderPrivateMessageRow = useCallback(
    ({ currentMessage }: { currentMessage?: PrivateChatIM }) => {
      const msg = currentMessage;
      if (!msg) return <View />;
      const mine = msg.isMine;
      const item = msg.original;
      const media = msg.media;
      const flip = msg.flipCard;
      const avatarUri = msg.user?.avatar || dmPeerAvatar;
      const selfAvatarUri = mine
        ? normalizeUrl(pickText(item, ['user.avatar', 'avatar'])) || myAvatarUri
        : '';
      const hasText = !flip && !isMediaPlaceholderText(msg.text);

      const videoTitle = flip ? t('视频回复') : t('视频消息');
      const videoCardNode =
        media && media.type === 'video' ? (
          <PrivateVideoCoverCard
            url={media.url}
            cover={media.cover}
            duration={media.duration}
            title={videoTitle}
            mine={mine}
            palette={palette}
            onPress={(resolvedCover) =>
              setVideoModal({
                url: media.url,
                kind: 'vod',
                cover: resolvedCover || media.cover,
                title: videoTitle,
              })
            }
            onLongPress={() => openActionSheet(msg)}
          />
        ) : null;

      let bubbleContent: React.ReactNode;
      if (flip) {
        const flipBadgeText =
          flip.answerType === 2
            ? t('私密翻牌 · 语音回复')
            : flip.answerType === 3
              ? t('私密翻牌 · 视频回复')
              : flip.answerText
                ? t('私密翻牌 · 文字回复')
                : t('私密翻牌');
        const hasFlipMedia = Boolean(media);
        bubbleContent = (
          <GlassSurface
            role="chip"
            radius={18}
            frostedOnly
            tintColor={mine ? palette.tint : undefined}
            onPress={() => openActionSheet(msg)}
            onLongPress={() => openActionSheet(msg)}
            style={styles.flipCardBubble}
          >
            <View style={styles.flipBadgeRow}>
              <View
                style={[
                  styles.flipTypeBadge,
                  { backgroundColor: mine ? 'rgba(255,255,255,0.2)' : palette.tintSoft },
                ]}
              >
                <MaterialCommunityIcons
                  name={
                    flip.answerType === 2
                      ? 'microphone-outline'
                      : flip.answerType === 3
                        ? 'video-outline'
                        : 'card-text-outline'
                  }
                  size={12}
                  color={mine ? palette.onTint : palette.tint}
                />
                <Text
                  style={[
                    styles.flipTypeBadgeText,
                    { color: mine ? palette.onTint : palette.tint },
                  ]}
                >
                  {flipBadgeText}
                </Text>
              </View>
              {flip.cost ? (
                <Text
                  style={[
                    styles.flipCostBadge,
                    { color: mine ? palette.onTint : palette.labelSecondary },
                  ]}
                >
                  {t('{cost} 鸡腿', { cost: flip.cost })}
                </Text>
              ) : null}
            </View>

            {flip.question ? (
              <View
                style={[
                  styles.flipQuoteBox,
                  !flip.answerText && !hasFlipMedia && styles.flipQuoteOnlyBox,
                  {
                    backgroundColor: mine ? 'rgba(255,255,255,0.16)' : palette.fill2,
                    borderLeftColor: mine ? '#FFFFFF' : palette.tint,
                  },
                ]}
              >
                {renderRichEmojiText(flip.question, [
                  styles.flipQuoteText,
                  { color: mine ? palette.onTint : palette.labelSecondary },
                ])}
              </View>
            ) : null}

            {flip.answerText
              ? renderRichEmojiText(flip.answerText, [
                  styles.ellipseText,
                  { color: mine ? palette.onTint : palette.label },
                ])
              : null}

            {media?.type === 'audio' ? (
              <VoiceMessageBar
                url={media.url}
                duration={media.duration}
                onTint={mine}
                fullWidth
                asrScene="pm"
                onLongPress={() => openActionSheet(msg)}
                onFallbackPlay={() =>
                  setVideoModal({ url: media.url, kind: 'audio', title: t('语音回复') })
                }
                style={flip.answerText ? styles.mediaTopGap : undefined}
              />
            ) : media?.type === 'image' ? (
              <ScalePressable
                onPress={() => openImagePreview(media.url)}
                onLongPress={() => openActionSheet(msg)}
                accessibilityLabel={t('图片')}
                style={flip.answerText ? styles.mediaTopGap : undefined}
              >
                <NetworkImage
                  source={{ uri: media.url }}
                  style={[
                    styles.inlineImg,
                    imageBox(media.width, media.height),
                    { backgroundColor: palette.fill2 },
                  ]}
                  resizeMode="cover"
                  thumbnail={450}
                  fallbackIcon="image-off-outline"
                />
              </ScalePressable>
            ) : videoCardNode ? (
              <View style={flip.answerText ? styles.mediaTopGap : undefined}>{videoCardNode}</View>
            ) : null}
          </GlassSurface>
        );
      } else if (!hasText && media?.type === 'image') {
        bubbleContent = (
          <ScalePressable
            pressedScale={0.97}
            onPress={() => openImagePreview(media.url)}
            onLongPress={() => openActionSheet(msg)}
            accessibilityLabel={t('图片')}
            style={[
              styles.pureImageCard,
              imageBox(media.width, media.height),
              {
                backgroundColor: palette.fill2,
                borderColor: palette.innerStroke,
              },
            ]}
          >
            <NetworkImage
              source={{ uri: media.url }}
              style={styles.pureImageFill}
              resizeMode="cover"
              thumbnail={500}
              fallbackIcon="image-off-outline"
            />
          </ScalePressable>
        );
      } else if (!hasText && media?.type === 'video' && media.cover && videoCardNode) {
        bubbleContent = videoCardNode;
      } else if (!hasText && media?.type === 'audio') {
        bubbleContent = (
          <VoiceMessageBar
            url={media.url}
            duration={media.duration}
            solid={mine}
            asrScene="pm"
            onLongPress={() => openActionSheet(msg)}
            onFallbackPlay={() =>
              setVideoModal({ url: media.url, kind: 'audio', title: t('语音消息') })
            }
          />
        );
      } else {
        const pmFlipKind =
          mine && isPrivateFlipQuestionMessage(item) ? msg.flipMatch?.statusKind || null : null;
        bubbleContent = (
          <GlassSurface
            role="chip"
            radius={18}
            frostedOnly
            tintColor={mine ? palette.tint : undefined}
            onPress={() => openActionSheet(msg)}
            onLongPress={() => openActionSheet(msg)}
            style={styles.ellipseBubble}
          >
            {pmFlipKind ? (
              <View style={styles.pmFlipStatusRow}>
                <View
                  style={[
                    styles.flipTypeBadge,
                    {
                      backgroundColor:
                        pmFlipKind === 'withdrawn' || pmFlipKind === 'refunded'
                          ? 'rgba(255,255,255,0.18)'
                          : 'rgba(255,255,255,0.22)',
                    },
                  ]}
                >
                  <MaterialCommunityIcons
                    name={
                      pmFlipKind === 'withdrawn'
                        ? 'undo-variant'
                        : pmFlipKind === 'refunded'
                          ? 'cash-refund'
                          : pmFlipKind === 'answered'
                            ? 'check-circle-outline'
                            : 'card-text-outline'
                    }
                    size={12}
                    color={mine ? palette.onTint : palette.tint}
                  />
                  <Text
                    style={[
                      styles.flipTypeBadgeText,
                      { color: mine ? palette.onTint : palette.tint },
                    ]}
                  >
                    {pmFlipKind === 'withdrawn'
                      ? t('私密翻牌 · 已撤回')
                      : pmFlipKind === 'refunded'
                        ? t('私密翻牌 · 已退款')
                        : pmFlipKind === 'processing'
                          ? t('私密翻牌 · 翻牌中')
                          : pmFlipKind === 'answered'
                            ? t('私密翻牌 · 已回复')
                            : t('私密翻牌 · 待回复')}
                  </Text>
                </View>
              </View>
            ) : null}
            {hasText ? (
              renderRichEmojiText(msg.text, [
                styles.ellipseText,
                { color: mine ? palette.onTint : palette.label },
              ])
            ) : !media ? (
              <Text style={[styles.ellipseText, { color: mine ? palette.onTint : palette.label }]}>
                {t('[空消息]')}
              </Text>
            ) : null}
            {media?.type === 'image' ? (
              <ScalePressable
                onPress={() => openImagePreview(media.url)}
                onLongPress={() => openActionSheet(msg)}
                accessibilityLabel={t('图片')}
                style={hasText ? styles.mediaTopGap : undefined}
              >
                <NetworkImage
                  source={{ uri: media.url }}
                  style={[
                    styles.inlineImg,
                    imageBox(media.width, media.height),
                    { backgroundColor: palette.fill2 },
                  ]}
                  resizeMode="cover"
                  thumbnail={450}
                  fallbackIcon="image-off-outline"
                />
              </ScalePressable>
            ) : null}
            {media?.type === 'audio' ? (
              <VoiceMessageBar
                url={media.url}
                duration={media.duration}
                onTint={mine}
                asrScene="pm"
                onLongPress={() => openActionSheet(msg)}
                onFallbackPlay={() => setVideoModal({ url: media.url, kind: 'audio' })}
                style={hasText ? styles.mediaTopGap : undefined}
              />
            ) : null}
            {videoCardNode ? (
              <View style={hasText ? styles.mediaTopGap : undefined}>{videoCardNode}</View>
            ) : null}
          </GlassSurface>
        );
      }

      return (
        <View key={item ? msgId(item) : msg._id}>
          {msg.timeHeaderLabel ? (
            <View style={styles.timelineWrap}>
              <View style={[styles.timelinePill, { backgroundColor: palette.fill2 }]}>
                <Text style={[styles.timelineText, { color: palette.labelSecondary }]}>
                  {msg.timeHeaderLabel}
                </Text>
              </View>
            </View>
          ) : null}
          <View
            style={[
              styles.msgRow,
              mine ? styles.msgRowMine : styles.msgRowPeer,
              msg.groupStart
                ? msg.timeHeaderLabel
                  ? styles.msgRowAfterTimeline
                  : styles.msgRowGroupStart
                : styles.msgRowGroupItem,
            ]}
          >
            {!mine ? (
              msg.groupStart ? (
                <ScalePressable
                  onPress={openPeerProfile}
                  accessibilityLabel={t('查看资料')}
                  style={styles.msgAvatarTouch}
                >
                  {avatarUri ? (
                    <NetworkImage
                      source={{ uri: avatarUri }}
                      style={[styles.msgAvatar, { backgroundColor: palette.fill2 }]}
                      resizeMode="cover"
                      thumbnail={160}
                      fallbackIcon="account"
                    />
                  ) : (
                    <View style={[styles.msgAvatar, { backgroundColor: palette.fill2 }]}>
                      <MaterialCommunityIcons
                        name="account"
                        size={18}
                        color={palette.labelTertiary}
                      />
                    </View>
                  )}
                </ScalePressable>
              ) : (
                <View style={styles.msgAvatarSpacer} />
              )
            ) : null}

            <View style={[styles.msgBubbleWrap, mine && styles.msgBubbleWrapMine]}>
              {bubbleContent}
            </View>

            {mine ? (
              msg.groupStart ? (
                <View style={styles.msgAvatarTouch}>
                  {selfAvatarUri ? (
                    <NetworkImage
                      source={{ uri: selfAvatarUri }}
                      style={[styles.msgAvatar, { backgroundColor: palette.fill2 }]}
                      resizeMode="cover"
                      thumbnail={160}
                      fallbackIcon="account"
                    />
                  ) : (
                    <View style={[styles.msgAvatar, { backgroundColor: palette.fill2 }]}>
                      <MaterialCommunityIcons
                        name="account"
                        size={18}
                        color={palette.labelTertiary}
                      />
                    </View>
                  )}
                </View>
              ) : (
                <View style={styles.msgAvatarSpacer} />
              )
            ) : null}
          </View>
        </View>
      );
    },
    [dmPeerAvatar, myAvatarUri, openPeerProfile, openActionSheet, openImagePreview, palette, t],
  );

  const dmLoadEarlierWrapperStyle = useMemo(
    () => ({
      backgroundColor: palette.fill2,
      borderColor: palette.hairline,
      borderWidth: StyleSheet.hairlineWidth,
    }),
    [palette],
  );
  const dmLoadEarlierTextStyle = useMemo(
    () => ({
      color: palette.labelSecondary,
      fontFamily: fontFamily.system,
      fontWeight: '600' as const,
    }),
    [palette],
  );
  const dmLoadEarlierProps = useMemo(
    () => ({
      isAvailable: hasMoreMsgs,
      isLoading: loadingEarlierMsgs,
      onPress: () => {
        void loadEarlierMsgs();
      },
      label: t('上滑加载更多'),
      activityIndicatorColor: palette.tint,
      wrapperStyle: dmLoadEarlierWrapperStyle,
      textStyle: dmLoadEarlierTextStyle,
      isInfiniteScrollEnabled: true,
    }),
    [
      hasMoreMsgs,
      loadingEarlierMsgs,
      loadEarlierMsgs,
      t,
      palette.tint,
      dmLoadEarlierWrapperStyle,
      dmLoadEarlierTextStyle,
    ],
  );
  const activePriceRow = member ? prices.find((x) => x.answerType === flipType) : undefined;
  const activeFlipCost = activePriceRow ? Number(activePriceRow.privateCost) || 0 : 0;
  const listCardBg = resolvedTheme === 'dark' ? 'rgba(28,28,36,0.78)' : 'rgba(255,255,255,0.82)';
  const composerTint = resolvedTheme === 'dark' ? 'rgba(24,24,30,0.86)' : 'rgba(244,245,251,0.90)';
  const composerBorder =
    resolvedTheme === 'dark' ? 'rgba(255,255,255,0.14)' : 'rgba(18,22,36,0.08)';
  const lastActionConvRef = useRef(actionConv);
  const [actionConvExitActive, setActionConvExitActive] = useState(Boolean(actionConv));
  useEffect(() => {
    if (actionConv) {
      lastActionConvRef.current = actionConv;
      setActionConvExitActive(true);
      return;
    }
    if (!lastActionConvRef.current) return;
    const timer = setTimeout(() => {
      lastActionConvRef.current = null;
      setActionConvExitActive(false);
    }, 260);
    return () => clearTimeout(timer);
  }, [actionConv]);
  const shownActionConv = actionConv ?? (actionConvExitActive ? lastActionConvRef.current : null);
  const actionTargetId = shownActionConv ? convTargetId(shownActionConv) : '';
  const actionPinnedIdx = actionTargetId ? pinnedConvs.indexOf(actionTargetId) : -1;
  const actionIsPinned = actionPinnedIdx >= 0;
  const actionMember = actionTargetId ? memberById.get(actionTargetId) : undefined;
  const actionAvatar = shownActionConv ? peerAvatarUrl(shownActionConv, actionMember) : '';
  const actionName = shownActionConv ? convName(shownActionConv) : '';

  const openConvRef = useRef(openConv);
  openConvRef.current = openConv;
  const handleOpenConv = useCallback((conv: PrivateConversationWire) => {
    hapticSelection();
    void openConvRef.current(conv);
  }, []);
  const handleLongPressConv = useCallback((conv: PrivateConversationWire) => {
    setActionConv(conv);
  }, []);
  const handleOpenConvProfile = useCallback((target: UserProfileTarget) => {
    setProfileTarget(target);
  }, []);
  const pinnedConvSet = useMemo(() => new Set(pinnedConvs), [pinnedConvs]);
  const renderConvItem = useCallback(
    ({ item }: { item: ConvRow }) => {
      if (item.type === 'header') {
        return (
          <Text style={[styles.groupTitle, { color: palette.labelTertiary }]}>{item.title}</Text>
        );
      }
      const conv = item.item;
      if (!conv) return null;
      const name = convName(conv);
      const unread = getConversationUnreadCount(conv);
      const latestTime = convTimeNumber(conv);
      const convTarget = String(convTargetId(conv));
      const isPinned = pinnedConvSet.has(convTarget);
      const convMember = memberById.get(convTarget);
      const convAvatarUrl = peerAvatarUrl(conv, convMember);
      const timeText = latestTime > 0 ? formatTimestamp(latestTime).slice(5, 16) : '';
      const preview = formatPrivateConversationPreview(
        conv,
        richPreviews[convTarget] || null,
        latestTime,
      );
      return (
        <ConversationRowCard
          conv={conv}
          convTarget={convTarget}
          name={name}
          isPinned={isPinned}
          timeText={timeText}
          preview={preview}
          unread={unread}
          avatarUrl={convAvatarUrl}
          cardBg={listCardBg}
          palette={palette}
          avatarLabel={t('头像')}
          onOpen={handleOpenConv}
          onLongPress={handleLongPressConv}
          onOpenProfile={handleOpenConvProfile}
        />
      );
    },
    [
      handleLongPressConv,
      handleOpenConv,
      handleOpenConvProfile,
      listCardBg,
      memberById,
      palette,
      pinnedConvSet,
      richPreviews,
      t,
    ],
  );
  const convListFooter = useMemo(
    () =>
      convLoadingMore ? (
        <FadeInView duration={160} distance={4}>
          <CenterSpinner text={t('加载更多会话…')} />
        </FadeInView>
      ) : null,
    [convLoadingMore, t],
  );

  if (!String(token || '').trim()) {
    return (
      <View style={[styles.screen, { backgroundColor: getPageBackground() }]}>
        <ScreenHeader title={t('私信列表')} />
        <LoginPrompt />
      </View>
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: getPageBackground() }]}>
      <Reanimated.View
        style={[styles.screen, convListStyle]}
        pointerEvents={sel ? 'none' : 'auto'}
        importantForAccessibility={sel ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={!!sel}
      >
        <ScreenHeader
          title={t('私信列表')}
          right={
            <HeaderAction
              label={t('刷新')}
              onPress={() => {
                hapticSelection();
                void loadConvs(true, true);
              }}
            />
          }
        />
        <View style={styles.convToolbar}>
          <View
            style={[
              styles.convSearchBox,
              { backgroundColor: listCardBg, borderColor: palette.innerStroke },
            ]}
          >
            <MaterialCommunityIcons name="magnify" size={16} color={palette.labelTertiary} />
            <TextInput
              value={convSearch}
              onChangeText={setConvSearch}
              placeholder={t('搜索成员昵称 / 队伍…')}
              placeholderTextColor={palette.labelTertiary}
              style={[styles.convSearchInput, { color: palette.label }]}
            />
            {convSearch ? (
              <ScalePressable
                pressedScale={0.92}
                activeOpacity={0.75}
                hitSlop={12}
                accessibilityRole="button"
                accessibilityLabel={t('清除搜索')}
                onPress={() => {
                  hapticSelection();
                  setConvSearch('');
                }}
              >
                <MaterialCommunityIcons
                  name="close-circle"
                  size={15}
                  color={palette.labelTertiary}
                />
              </ScalePressable>
            ) : null}
          </View>
          <GlassSegmented
            role="chip"
            frostedOnly
            height={34}
            labelFontSize={12}
            options={[
              { key: 'all', label: t('全部') },
              { key: 'pinned', label: t('置顶') },
              {
                key: 'unread',
                label:
                  unreadConvCount > 0 ? t('未读 ({count})', { count: unreadConvCount }) : t('未读'),
              },
            ]}
            value={convFilter}
            onChange={(k) => setConvFilter(k as 'all' | 'pinned' | 'unread')}
          />
        </View>
        <View style={{ flex: 1 }}>
          <PerfFlatList
            data={convRows}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
            keyExtractor={convRowKeyExtractor}
            initialNumToRender={12}
            maxToRenderPerBatch={12}
            windowSize={7}
            contentContainerStyle={[styles.convList, { paddingBottom: convListBottomPadding }]}
            refreshControl={
              <AppRefreshControl
                refreshing={convRefreshing}
                onRefresh={() => {
                  void loadConvs(true, true);
                }}
              />
            }
            renderItem={renderConvItem}
            ListEmptyComponent={
              convLoading ? (
                <FadeInView duration={180} distance={4}>
                  <CenterSpinner text={t('正在加载会话…')} />
                </FadeInView>
              ) : convError ? (
                <ErrorState title={t('加载失败')} hint={convError} onAction={() => loadConvs()} />
              ) : convs.length > 0 && (convFilter !== 'all' || convSearch.trim()) ? (
                <EmptyState
                  icon="filter-off-outline"
                  title={t('当前筛选暂无私信')}
                  actionLabel={t('查看全部')}
                  onAction={() => {
                    hapticSelection();
                    setConvFilter('all');
                    setConvSearch('');
                  }}
                />
              ) : (
                <EmptyState icon="message-outline" title={t('暂无私信')} />
              )
            }
            onEndReached={() => {
              if (hasMoreConvs && !convLoadingRef.current) void loadConvs(false);
            }}
            onEndReachedThreshold={0.4}
            ListFooterComponent={convListFooter}
          />
        </View>
      </Reanimated.View>

      {sel ? (
        <Reanimated.View
          pointerEvents="auto"
          style={[
            StyleSheet.absoluteFill,
            styles.screenContainer,
            { backgroundColor: getPageBackground() },
            convEnterStyle,
          ]}
        >
          <IosEdgeSwipeBack enabled={Boolean(sel)} onBack={closeConv} style={{ flex: 1 }}>
            <View
              style={[
                styles.screen,
                {
                  paddingBottom: keyboardHeight > 0 ? keyboardHeight + 6 : inputBarSafeBottom,
                },
              ]}
            >
              <ScreenHeader
                title={dmPeerName}
                onBack={closeConv}
                leading={
                  dmPeerAvatar ? (
                    <NetworkImage
                      source={{ uri: dmPeerAvatar }}
                      style={styles.headerAvatar}
                      resizeMode="cover"
                      thumbnail={120}
                      fallbackIcon="account"
                    />
                  ) : (
                    <View
                      style={[
                        styles.headerAvatar,
                        styles.headerAvatarFallback,
                        { backgroundColor: palette.fill2 },
                      ]}
                    >
                      <MaterialCommunityIcons
                        name="account"
                        size={18}
                        color={palette.labelTertiary}
                      />
                    </View>
                  )
                }
                right={
                  <View style={styles.chatHeaderRight}>
                    <ScalePressable
                      pressedScale={0.92}
                      hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                      accessibilityRole="button"
                      onPress={() => {
                        hapticSelection();
                        setChatSearchOpen((prev) => {
                          if (prev) setChatSearchQuery('');
                          return !prev;
                        });
                      }}
                      style={[
                        styles.headerIconBtn,
                        chatSearchOpen ? { backgroundColor: palette.tintSoft } : null,
                      ]}
                      accessibilityLabel={t('搜索聊天记录')}
                    >
                      <MaterialCommunityIcons
                        name="magnify"
                        size={19}
                        color={chatSearchOpen ? palette.tint : palette.label}
                      />
                    </ScalePressable>
                    <ScalePressable
                      pressedScale={0.92}
                      hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                      accessibilityRole="button"
                      onPress={() => {
                        hapticSelection();
                        handleExportPmChat();
                      }}
                      style={styles.headerIconBtn}
                      accessibilityLabel={t('导出私信记录')}
                    >
                      <MaterialCommunityIcons
                        name="file-export-outline"
                        size={19}
                        color={palette.label}
                      />
                    </ScalePressable>
                    <ScalePressable
                      pressedScale={0.92}
                      hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                      accessibilityRole="button"
                      onPress={openPeerProfile}
                      style={styles.headerIconBtn}
                      accessibilityLabel={t('查看资料')}
                    >
                      <MaterialCommunityIcons
                        name="account-circle-outline"
                        size={20}
                        color={palette.label}
                      />
                    </ScalePressable>
                  </View>
                }
              />

              {chatSearchOpen ? (
                <SpringDisclosure
                  style={[
                    styles.chatSearchBar,
                    { backgroundColor: palette.fill2, borderColor: palette.innerStroke },
                  ]}
                >
                  <MaterialCommunityIcons name="magnify" size={16} color={palette.labelTertiary} />
                  <TextInput
                    value={chatSearchQuery}
                    onChangeText={setChatSearchQuery}
                    placeholder={t('搜私信内容或已转写语音…')}
                    placeholderTextColor={palette.labelTertiary}
                    autoFocus
                    style={[styles.convSearchInput, { color: palette.label }]}
                  />
                  {chatSearchQuery.trim() ? (
                    <Text style={[styles.chatSearchCount, { color: palette.tint }]}>
                      {t('{count} 条', { count: filteredDmIms.length })}
                    </Text>
                  ) : null}
                  {chatSearchQuery ? (
                    <ScalePressable
                      pressedScale={0.92}
                      activeOpacity={0.75}
                      hitSlop={12}
                      accessibilityRole="button"
                      accessibilityLabel={t('清除搜索')}
                      onPress={() => {
                        hapticSelection();
                        setChatSearchQuery('');
                      }}
                    >
                      <MaterialCommunityIcons
                        name="close-circle"
                        size={15}
                        color={palette.labelTertiary}
                      />
                    </ScalePressable>
                  ) : null}
                </SpringDisclosure>
              ) : null}

              <View style={styles.screen}>
                {chatSearchOpen && chatSearchQuery.trim() && filteredDmIms.length === 0 ? (
                  <EmptyState
                    icon="magnify"
                    title={t('未找到匹配私信')}
                    actionLabel={t('清除搜索')}
                    onAction={() => {
                      hapticSelection();
                      setChatSearchQuery('');
                    }}
                  />
                ) : (
                  <>
                    <Chat
                      messages={filteredDmIms}
                      theme={DM_CHAT_THEME as any}
                      darkTheme={DM_CHAT_THEME as any}
                      locale="zh"
                      messagesContainerRef={flatRef as any}
                      renderMessage={renderPrivateMessageRow as any}
                      isScrollToBottomEnabled
                      scrollToBottomOffset={80}
                      renderDay={DM_NO_DAY}
                      isDayAnimationEnabled={false}
                      user={DM_CHAT_USER as any}
                      onSend={handleChatSend}
                      renderInputToolbar={DM_NO_INPUT_TOOLBAR}
                      loadEarlierMessagesProps={dmLoadEarlierProps}
                      listProps={DM_LIST_PROPS}
                    />
                    {loading && filteredDmIms.length === 0 && !loadingEarlierMsgs ? (
                      <FadeInView
                        duration={180}
                        distance={4}
                        pointerEvents="none"
                        style={styles.dmStateOverlay}
                      >
                        <CenterSpinner />
                      </FadeInView>
                    ) : null}
                  </>
                )}
              </View>

              <PrivateComposerBar
                key={dmTargetId}
                isMember={Boolean(member)}
                loading={loading}
                prices={prices}
                flipType={flipType}
                onSelectFlipType={setFlipType}
                money={money}
                activeFlipCost={activeFlipCost}
                composerTint={composerTint}
                composerBorder={composerBorder}
                onRecharge={handleRecharge}
                onPickImage={handlePickImage}
                onSendText={handleSendText}
                onBelowMinCost={handleBelowMinCost}
              />
            </View>
            <ZoomImageModal
              url={zoomPreview?.url || ''}
              images={zoomPreview?.images}
              initialIndex={zoomPreview?.index ?? 0}
              onClose={() => setZoomPreview(null)}
              onDownload={(activeUrl) => {
                const target = activeUrl || zoomPreview?.url;
                if (!target) return;
                return enqueueDownload({
                  url: target,
                  type: 'image',
                  name: `dm-${dmPeerName || 'image'}-${Date.now()}.jpg`,
                })
                  .then(() => showToast(t('下载完成')))
                  .catch((e) => {
                    showToast(t('下载失败：{msg}', { msg: errorMessage(e) }));
                    throw e;
                  });
              }}
              onShare={(activeUrl) => {
                const target = activeUrl || zoomPreview?.url;
                if (!target) return;
                void shareRemoteImage(target).catch(() => showToast(t('分享失败')));
              }}
            />

            <AppleModalCard
              visible={Boolean(pendingImageSend)}
              onClose={() => {
                if (!sendingPendingImage) setPendingImageSend(null);
              }}
              backdropColor="rgba(0,0,0,0.56)"
              cardStyle={[
                styles.imageConfirmCard,
                {
                  backgroundColor: palette.surfaceElevated,
                  borderColor: palette.innerStroke,
                },
              ]}
            >
              {shownPendingImageSend ? (
                <>
                  <View style={styles.imageConfirmHead}>
                    <Text style={[styles.imageConfirmTitle, { color: palette.label }]}>
                      {t('发送图片')}
                    </Text>
                    {shownPendingImageSend.asset.fileSize ? (
                      <Text
                        style={[styles.imageConfirmMeta, { color: palette.labelSecondary }]}
                        numberOfLines={1}
                      >
                        {shownPendingImageSend.asset.width && shownPendingImageSend.asset.height
                          ? `${shownPendingImageSend.asset.width}×${shownPendingImageSend.asset.height} · `
                          : ''}
                        {shownPendingImageSend.asset.fileSize >= 1024 * 1024
                          ? `${(shownPendingImageSend.asset.fileSize / (1024 * 1024)).toFixed(1)} MB`
                          : `${Math.max(1, Math.round(shownPendingImageSend.asset.fileSize / 1024))} KB`}
                      </Text>
                    ) : null}
                  </View>

                  <View
                    style={[
                      styles.imageConfirmPreviewBox,
                      { backgroundColor: palette.fill2, borderColor: palette.hairline },
                    ]}
                  >
                    <Image
                      source={{ uri: shownPendingImageSend.asset.uri }}
                      style={styles.imageConfirmPreview}
                      resizeMode="contain"
                    />
                  </View>

                  <View style={styles.imageConfirmActions}>
                    <ScalePressable
                      pressedScale={0.95}
                      disabled={!pendingImageSend || sendingPendingImage}
                      onPress={() => {
                        if (!pendingImageSend || sendingPendingImage) return;
                        hapticSelection();
                        setPendingImageSend(null);
                      }}
                      style={[
                        styles.imageConfirmBtn,
                        { backgroundColor: palette.fill2 },
                        sendingPendingImage ? { opacity: 0.5 } : null,
                      ]}
                    >
                      <Text style={[styles.imageConfirmBtnText, { color: palette.labelSecondary }]}>
                        {t('取消')}
                      </Text>
                    </ScalePressable>
                    <ScalePressable
                      pressedScale={0.95}
                      disabled={!pendingImageSend || sendingPendingImage}
                      onPress={() => {
                        if (!pendingImageSend || sendingPendingImage) return;
                        hapticSelection();
                        setPendingImageSend(null);
                        void pickAndSendImageRef.current();
                      }}
                      style={[
                        styles.imageConfirmBtn,
                        { backgroundColor: palette.tintSoft },
                        sendingPendingImage ? { opacity: 0.5 } : null,
                      ]}
                    >
                      <Text style={[styles.imageConfirmBtnText, { color: palette.tint }]}>
                        {t('重新选择')}
                      </Text>
                    </ScalePressable>
                    <ScalePressable
                      pressedScale={0.95}
                      disabled={!pendingImageSend || sendingPendingImage}
                      onPress={() => {
                        if (!pendingImageSend || sendingPendingImage) return;
                        hapticSelection();
                        void confirmSendPendingImage();
                      }}
                      style={[
                        styles.imageConfirmBtnPrimary,
                        { backgroundColor: palette.tint },
                        sendingPendingImage ? { opacity: 0.72 } : null,
                      ]}
                    >
                      {sendingPendingImage ? (
                        <ActivityIndicator size="small" color={palette.onTint} />
                      ) : (
                        <Text style={[styles.imageConfirmBtnText, { color: palette.onTint }]}>
                          {t('确认发送')}
                        </Text>
                      )}
                    </ScalePressable>
                  </View>
                </>
              ) : null}
            </AppleModalCard>

            <AppleModalCard
              visible={Boolean(videoModal)}
              onClose={() => setVideoModal(null)}
              backdropColor="rgba(0,0,0,0.88)"
              cardStyle={styles.videoModalCard}
            >
              {videoModal ? (
                <PlayerScreen
                  source={{
                    kind: videoModal.kind,
                    url: videoModal.url,
                    audioOnly: videoModal.kind === 'audio',
                    headers: buildPocketHeaders(),
                  }}
                  meta={{
                    title: videoModal.title || t('消息媒体'),
                    ...(videoModal.cover ? { cover: videoModal.cover } : {}),
                  }}
                  features={{ kernelSwitch: true, rate: true }}
                  onClose={() => setVideoModal(null)}
                />
              ) : null}
            </AppleModalCard>

            <AppleBottomSheet
              visible={Boolean(activeActionMsg)}
              onClose={closeActionSheet}
              radius={24}
              backdropColor="rgba(0,0,0,0.48)"
              sheetStyle={[
                styles.actionSheetPanel,
                {
                  backgroundColor: palette.surfaceElevated,
                  borderTopLeftRadius: 24,
                  borderTopRightRadius: 24,
                  borderCurve: 'continuous',
                  paddingTop: 2,
                  paddingBottom: Math.max(20, insets.bottom + 12),
                },
              ]}
            >
              {shownActionMsg ? (
                <>
                  <View style={[styles.msgTimeMetaCard, { backgroundColor: palette.fill2 }]}>
                    <View style={styles.msgTimeMetaRow}>
                      <Text style={[styles.msgTimeMetaLabel, { color: palette.labelSecondary }]}>
                        {t('发送时间')}
                      </Text>
                      <Text style={[styles.msgTimeMetaValue, { color: palette.label }]}>
                        {shownActionMsg.exactTimeLabel || t('未知时间')}
                      </Text>
                    </View>
                    {shownActionMsg.flipCard?.question ||
                    shownActionMsg.flipCard?.answerText ||
                    !isMediaPlaceholderText(shownActionMsg.text) ? (
                      <Text
                        style={[styles.msgSnippetText, { color: palette.labelSecondary }]}
                        numberOfLines={2}
                      >
                        {shownActionMsg.flipCard
                          ? shownActionMsg.flipCard.question || shownActionMsg.flipCard.answerText
                          : shownActionMsg.text}
                      </Text>
                    ) : null}
                  </View>

                  {(
                    shownActionMsg.flipCard
                      ? Boolean(
                          shownActionMsg.flipCard.question || shownActionMsg.flipCard.answerText,
                        )
                      : !isMediaPlaceholderText(shownActionMsg.text)
                  ) ? (
                    <ScalePressable
                      pressedScale={0.98}
                      style={[styles.actionItem, { backgroundColor: palette.fill2 }]}
                      onPress={() => {
                        if (!activeActionMsg) return;
                        hapticSelection();
                        const target = activeActionMsg;
                        closeActionSheet();
                        copyActionMsgText(target);
                      }}
                    >
                      <MaterialCommunityIcons name="content-copy" size={18} color={palette.label} />
                      <Text style={[styles.actionItemText, { color: palette.label }]}>
                        {t('复制文字')}
                      </Text>
                    </ScalePressable>
                  ) : null}

                  {shownActionMsg.media?.url ? (
                    <ScalePressable
                      pressedScale={0.98}
                      style={[styles.actionItem, { backgroundColor: palette.fill2 }]}
                      onPress={() => {
                        if (!activeActionMsg) return;
                        hapticSelection();
                        const target = activeActionMsg;
                        closeActionSheet();
                        downloadActionMsgMedia(target);
                      }}
                    >
                      <MaterialCommunityIcons
                        name="download-outline"
                        size={18}
                        color={palette.tint}
                      />
                      <Text style={[styles.actionItemText, { color: palette.label }]}>
                        {shownActionMsg.media.type === 'image' ? t('保存图片') : t('下载媒体')}
                      </Text>
                    </ScalePressable>
                  ) : null}

                  <ScalePressable
                    pressedScale={0.98}
                    style={[styles.actionItem, { backgroundColor: palette.fill2 }]}
                    onPress={() => {
                      if (!activeActionMsg) return;
                      hapticSelection();
                      const target = activeActionMsg;
                      closeActionSheet();
                      handleToggleStarPmMsg(target);
                    }}
                  >
                    <MaterialCommunityIcons
                      name={
                        starredIdSet.has(`pm:${dmTargetId}:${shownActionMsg._id}`)
                          ? 'star'
                          : 'star-outline'
                      }
                      size={18}
                      color={
                        starredIdSet.has(`pm:${dmTargetId}:${shownActionMsg._id}`)
                          ? '#F59E0B'
                          : palette.tint
                      }
                    />
                    <Text style={[styles.actionItemText, { color: palette.label }]}>
                      {starredIdSet.has(`pm:${dmTargetId}:${shownActionMsg._id}`)
                        ? t('取消收藏')
                        : t('收藏')}
                    </Text>
                  </ScalePressable>

                  {!isMemberThread ? (
                    shownActionMsg.isMine && realServerMsgId(shownActionMsg.original) ? (
                      <ScalePressable
                        pressedScale={0.98}
                        style={[styles.actionItem, { backgroundColor: 'rgba(255,59,48,0.12)' }]}
                        onPress={() => {
                          if (!activeActionMsg) return;
                          hapticSelection();
                          const target = activeActionMsg.original;
                          closeActionSheet();
                          confirmDeletePrivateMessage(target);
                        }}
                      >
                        <MaterialCommunityIcons
                          name="trash-can-outline"
                          size={18}
                          color={palette.danger}
                        />
                        <Text style={[styles.actionItemText, { color: palette.danger }]}>
                          {t('删除消息')}
                        </Text>
                      </ScalePressable>
                    ) : null
                  ) : shownActionMsg.isMine &&
                    isPrivateFlipQuestionMessage(shownActionMsg.original) ? (
                    shownActionFlipMatch?.actionMode === 'withdraw' ? (
                      <ScalePressable
                        pressedScale={0.98}
                        style={[styles.actionItem, { backgroundColor: 'rgba(255,59,48,0.12)' }]}
                        onPress={() => {
                          if (!activeActionMsg || !shownActionFlipMatch) return;
                          hapticSelection();
                          const target = activeActionMsg;
                          const match = shownActionFlipMatch;
                          closeActionSheet();
                          confirmWithdrawPmFlip(target, match);
                        }}
                      >
                        <MaterialCommunityIcons
                          name="undo-variant"
                          size={18}
                          color={palette.danger}
                        />
                        <Text style={[styles.actionItemText, { color: palette.danger }]}>
                          {t('撤回翻牌')}
                        </Text>
                      </ScalePressable>
                    ) : shownActionFlipMatch?.actionMode === 'delete' ? (
                      <ScalePressable
                        pressedScale={0.98}
                        style={[styles.actionItem, { backgroundColor: 'rgba(255,59,48,0.12)' }]}
                        onPress={() => {
                          if (!activeActionMsg || !shownActionFlipMatch) return;
                          hapticSelection();
                          const target = activeActionMsg;
                          const match = shownActionFlipMatch;
                          closeActionSheet();
                          confirmDeletePmFlip(target, match);
                        }}
                      >
                        <MaterialCommunityIcons
                          name="trash-can-outline"
                          size={18}
                          color={palette.danger}
                        />
                        <Text style={[styles.actionItemText, { color: palette.danger }]}>
                          {t('删除消息')}
                        </Text>
                      </ScalePressable>
                    ) : actionSheetFlipLoading ? (
                      <View style={[styles.actionItem, { backgroundColor: palette.fill2 }]}>
                        <ActivityIndicator size="small" color={palette.labelSecondary} />
                        <Text style={[styles.actionItemText, { color: palette.labelSecondary }]}>
                          {t('正在查询翻牌状态...')}
                        </Text>
                      </View>
                    ) : null
                  ) : null}
                </>
              ) : null}
            </AppleBottomSheet>
          </IosEdgeSwipeBack>
        </Reanimated.View>
      ) : null}

      <AppleBottomSheet
        visible={Boolean(actionConv)}
        onClose={() => setActionConv(null)}
        radius={24}
        backdropColor="rgba(0,0,0,0.48)"
        sheetStyle={[
          styles.actionSheetPanel,
          {
            backgroundColor: palette.surfaceElevated,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            borderCurve: 'continuous',
            paddingTop: 2,
            paddingBottom: Math.max(20, insets.bottom + 12),
          },
        ]}
      >
        {shownActionConv ? (
          <>
            <View style={styles.actionHeaderRow}>
              <View style={[styles.actionAvatar, { backgroundColor: palette.fill2 }]}>
                {actionAvatar ? (
                  <NetworkImage
                    source={{ uri: actionAvatar }}
                    style={styles.actionAvatarImg}
                    resizeMode="cover"
                    thumbnail={120}
                    fallbackIcon="account"
                  />
                ) : (
                  <MaterialCommunityIcons name="account" size={20} color={palette.labelTertiary} />
                )}
              </View>
              <Text style={[styles.actionTitle, { color: palette.label }]} numberOfLines={1}>
                {actionName}
              </Text>
            </View>
            <ScalePressable
              pressedScale={0.98}
              style={[styles.actionItem, { backgroundColor: palette.fill2 }]}
              onPress={() => {
                if (!actionConv) return;
                hapticSelection();
                const c = actionConv;
                setActionConv(null);
                togglePinConv(c);
              }}
            >
              <MaterialCommunityIcons
                name={actionIsPinned ? 'pin-off-outline' : 'pin-outline'}
                size={18}
                color={palette.tint}
              />
              <Text style={[styles.actionItemText, { color: palette.label }]}>
                {actionIsPinned ? t('取消置顶') : t('置顶')}
              </Text>
            </ScalePressable>
            {actionIsPinned && pinnedConvs.length > 1 ? (
              <View style={styles.actionReorderRow}>
                <ScalePressable
                  pressedScale={0.98}
                  disabled={actionPinnedIdx === 0}
                  style={[
                    styles.actionHalfBtn,
                    {
                      backgroundColor: palette.fill2,
                      opacity: actionPinnedIdx === 0 ? 0.45 : 1,
                    },
                  ]}
                  onPress={() => {
                    if (!actionConv) return;
                    hapticSelection();
                    if (actionTargetId) movePinConv(actionTargetId, -1);
                    setActionConv(null);
                  }}
                >
                  <MaterialCommunityIcons name="chevron-up" size={18} color={palette.label} />
                  <Text style={[styles.actionItemText, { color: palette.label }]}>
                    {t('置顶上移')}
                  </Text>
                </ScalePressable>
                <ScalePressable
                  pressedScale={0.98}
                  disabled={actionPinnedIdx === pinnedConvs.length - 1}
                  style={[
                    styles.actionHalfBtn,
                    {
                      backgroundColor: palette.fill2,
                      opacity: actionPinnedIdx === pinnedConvs.length - 1 ? 0.45 : 1,
                    },
                  ]}
                  onPress={() => {
                    if (!actionConv) return;
                    hapticSelection();
                    if (actionTargetId) movePinConv(actionTargetId, 1);
                    setActionConv(null);
                  }}
                >
                  <MaterialCommunityIcons name="chevron-down" size={18} color={palette.label} />
                  <Text style={[styles.actionItemText, { color: palette.label }]}>
                    {t('置顶下移')}
                  </Text>
                </ScalePressable>
              </View>
            ) : null}
            <ScalePressable
              pressedScale={0.98}
              style={[styles.actionItem, { backgroundColor: palette.fill2 }]}
              onPress={() => {
                if (!actionConv) return;
                hapticSelection();
                setActionConv(null);
                if (actionTargetId) {
                  setProfileTarget({
                    userId: actionTargetId,
                    nick: actionName,
                    avatar: actionAvatar,
                  });
                }
              }}
            >
              <MaterialCommunityIcons
                name="account-circle-outline"
                size={18}
                color={palette.labelSecondary}
              />
              <Text style={[styles.actionItemText, { color: palette.label }]}>{t('查看资料')}</Text>
            </ScalePressable>
          </>
        ) : null}
      </AppleBottomSheet>

      <UserProfileSheet
        visible={!!profileTarget}
        target={profileTarget}
        onClose={() => setProfileTarget(null)}
        onOpenChat={({ id }) => {
          setProfileTarget(null);
          const conv = convs.find((c) => convTargetId(c) === String(id));
          if (conv) openConv(conv);
        }}
      />
    </View>
  );
}

interface ConvRow {
  type: 'header' | 'item';
  key: string;
  title?: string;
  item?: PrivateConversationWire;
}

const convRowKeyExtractor = (item: ConvRow) => item.key;

const ConversationRowCard = React.memo(function ConversationRowCard({
  conv,
  convTarget,
  name,
  isPinned,
  timeText,
  preview,
  unread,
  avatarUrl,
  cardBg,
  palette,
  avatarLabel,
  onOpen,
  onLongPress,
  onOpenProfile,
}: {
  conv: PrivateConversationWire;
  convTarget: string;
  name: string;
  isPinned: boolean;
  timeText: string;
  preview: string;
  unread: number;
  avatarUrl: string;
  cardBg: string;
  palette: ReturnType<typeof usePalette>;
  avatarLabel: string;
  onOpen: (conv: PrivateConversationWire) => void;
  onLongPress: (conv: PrivateConversationWire) => void;
  onOpenProfile: (target: UserProfileTarget) => void;
}) {
  return (
    <ScalePressable
      onPress={() => onOpen(conv)}
      onLongPress={() => onLongPress(conv)}
      pressedScale={0.985}
      activeOpacity={0.86}
      style={styles.convItemOuter}
    >
      <View
        style={[
          styles.convCard,
          {
            backgroundColor: cardBg,
            borderColor: palette.innerStroke,
          },
        ]}
      >
        <ScalePressable
          style={[styles.convAvatar, { backgroundColor: palette.fill2 }]}
          onPress={() =>
            onOpenProfile({
              userId: convTarget,
              nick: name,
              avatar: avatarUrl,
            })
          }
          accessibilityLabel={avatarLabel}
        >
          {avatarUrl ? (
            <NetworkImage
              source={{ uri: avatarUrl }}
              style={styles.convAvatarImg}
              resizeMode="cover"
              thumbnail={AVATAR_THUMB_WIDTH}
              fallbackIcon="account"
            />
          ) : (
            <MaterialCommunityIcons name="account" size={22} color={palette.labelTertiary} />
          )}
        </ScalePressable>
        <View style={styles.convInfo}>
          <View style={styles.convTitleRow}>
            <View style={styles.convTitleLeft}>
              <Text style={[styles.convName, { color: palette.label }]} numberOfLines={1}>
                {name}
              </Text>
              {isPinned ? (
                <View style={[styles.pinTag, { backgroundColor: palette.tintSoft }]}>
                  <MaterialCommunityIcons name="pin" size={11} color={palette.tint} />
                </View>
              ) : null}
            </View>
            {timeText ? (
              <Text style={[styles.convTime, { color: palette.labelSecondary }]} numberOfLines={1}>
                {timeText}
              </Text>
            ) : null}
          </View>
          <View style={styles.convMetaRow}>
            <Text style={[styles.convPrev, { color: palette.labelSecondary }]} numberOfLines={1}>
              {preview}
            </Text>
            {unread > 0 ? (
              <View style={[styles.badge, { backgroundColor: palette.danger }]}>
                <Text allowFontScaling={false} style={[styles.badgeT, { color: '#FFFFFF' }]}>
                  {unread > 99 ? '99+' : unread}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
      </View>
    </ScalePressable>
  );
});

const DM_CHAT_THEME = { colors: { background: 'transparent' } } as const;
const DM_CHAT_USER = { _id: 'SELF' } as const;
const DM_NO_INPUT_TOOLBAR = () => null;
const DM_NO_DAY = () => null;

const styles = StyleSheet.create({
  screen: { flex: 1 },
  dmStateOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  screenContainer: { flex: 1, zIndex: 20 },
  convList: { paddingHorizontal: 14, paddingTop: 4 },
  groupTitle: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    marginTop: 12,
    marginBottom: 6,
    paddingLeft: 4,
  },
  convItemOuter: { marginBottom: 8 },
  convCard: {
    borderRadius: radii.lg,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
  },
  convAvatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  convAvatarImg: { width: 48, height: 48, borderRadius: 24, borderCurve: 'continuous' },

  msgAvatarTouch: { flexShrink: 0 },
  msgAvatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  msgAvatarSpacer: { width: 36, height: 1, flexShrink: 0 },
  headerAvatar: { width: 34, height: 34, borderRadius: 17, borderCurve: 'continuous' },
  headerAvatarFallback: { alignItems: 'center', justifyContent: 'center' },
  headerIconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  convInfo: { flex: 1, minWidth: 0, marginLeft: 12 },
  convTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  convTitleLeft: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 },
  convName: {
    fontSize: 15,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    flexShrink: 1,
  },
  pinTag: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  convTime: { fontSize: 11, fontFamily: fontFamily.system, flexShrink: 0 },
  convMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
    gap: 8,
  },
  convPrev: { fontSize: 13, fontFamily: fontFamily.system, flex: 1 },
  badge: {
    borderRadius: 999,
    borderCurve: 'continuous',
    minWidth: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  badgeT: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },

  timelineWrap: {
    alignItems: 'center',
    marginTop: 14,
    marginBottom: 4,
  },
  timelinePill: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  timelineText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  msgRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: 12,
    gap: 8,
  },
  msgRowMine: { justifyContent: 'flex-end' },
  msgRowPeer: { justifyContent: 'flex-start' },
  msgRowAfterTimeline: { marginTop: 6 },
  msgRowGroupStart: { marginTop: 12 },
  msgRowGroupItem: { marginTop: 4 },
  msgBubbleWrap: {
    flex: 1,
    alignItems: 'flex-start',
    minWidth: 0,
  },
  msgBubbleWrapMine: {
    alignItems: 'flex-end',
  },

  ellipseBubble: {
    paddingVertical: 9,
    paddingHorizontal: 14,
    maxWidth: '82%',
  },
  ellipseText: {
    fontSize: 15,
    lineHeight: 21,
    fontFamily: fontFamily.system,
  },
  flipCardBubble: {
    padding: 12,
    maxWidth: '84%',
    minWidth: 210,
  },
  flipBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 8,
  },
  flipTypeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  pmFlipStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 6,
  },
  flipTypeBadgeText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },
  flipCostBadge: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  flipQuoteBox: {
    borderLeftWidth: 3,
    borderRadius: 8,
    borderCurve: 'continuous',
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginBottom: 9,
  },
  flipQuoteOnlyBox: {
    marginBottom: 0,
  },
  flipQuoteText: {
    fontSize: 13,
    lineHeight: 19,
    fontFamily: fontFamily.system,
  },
  mediaTopGap: { marginTop: 8 },
  inlineImg: { borderRadius: 14, borderCurve: 'continuous' },
  pureImageCard: {
    borderRadius: 18,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  pureImageFill: { width: '100%', height: '100%' },
  videoCoverCard: {
    width: 212,
    height: 136,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    position: 'relative',
    justifyContent: 'center',
    alignItems: 'center',
  },
  videoCoverImg: {
    ...StyleSheet.absoluteFillObject,
  },
  videoCoverShade: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.28)',
  },
  videoCoverPlay: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(0,0,0,0.56)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoCoverFooter: {
    position: 'absolute',
    left: 8,
    right: 8,
    bottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  videoCoverTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 999,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(0,0,0,0.58)',
  },
  videoCoverTagText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  videoCoverDur: {
    color: '#FFFFFF',
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },

  memberComposerCard: {
    marginHorizontal: 12,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingTop: 8,
    paddingBottom: 8,
    gap: 7,
  },
  flipTierBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  flipTierScroll: { flex: 1, minWidth: 0 },
  flipTierGroup: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  flipTierChip: {
    height: 30,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 10,
    borderRadius: 15,
    borderCurve: 'continuous',
  },
  flipTierText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  flipEmptyText: { fontSize: 12, fontFamily: fontFamily.system },
  flipRechargePill: {
    maxWidth: '46%',
    height: 30,
    justifyContent: 'center',
    flexShrink: 0,
    paddingHorizontal: 10,
    borderRadius: 15,
    borderCurve: 'continuous',
  },
  flipRechargeText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  flipPriceBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  flipPriceMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
    minWidth: 0,
  },
  flipPriceLabel: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },
  flipFloorHint: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
    includeFontPadding: false,
  },
  flipBoostWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  flipBoostBadge: {
    height: 22,
    paddingHorizontal: 6,
    borderRadius: 999,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  flipBoostBadgeText: {
    fontSize: 10.5,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  flipResetBtn: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  flipPriceControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexShrink: 0,
  },
  flipStepper: {
    height: 30,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 15,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 2,
  },
  flipStepperBtn: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  flipStepperBtnDisabled: {
    opacity: 0.4,
  },
  flipStepperInput: {
    minWidth: 42,
    maxWidth: 66,
    paddingHorizontal: 4,
    paddingVertical: 0,
    textAlign: 'center',
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  flipQuickBump: {
    height: 28,
    paddingHorizontal: 8,
    borderRadius: 14,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  flipQuickBumpText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  composerDivider: { height: StyleSheet.hairlineWidth, marginHorizontal: 2 },
  memberInputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingLeft: 4 },
  memberSendCol: { alignItems: 'flex-end', gap: 4 },
  charCountText: {
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
    paddingRight: 4,
  },
  memberSendBtn: {
    height: 36,
    minWidth: 76,
    maxWidth: 114,
    paddingHorizontal: 13,
    borderRadius: 18,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },

  dmComposerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 50,
    marginHorizontal: 12,
    paddingHorizontal: 6,
    paddingVertical: 6,
    borderRadius: 25,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  imgPickerBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  composerInput: {
    flex: 1,
    minHeight: 38,
    maxHeight: 96,
    paddingHorizontal: 6,
    paddingVertical: 6,
    fontSize: 15,
    lineHeight: 20,
    fontFamily: fontFamily.system,
    textAlignVertical: 'center',
    includeFontPadding: false,
  },
  dmComposerInput: { paddingVertical: 6 },
  dmSendBtn: {
    height: 38,
    minWidth: 62,
    paddingHorizontal: 16,
    borderRadius: 19,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  composerSendText: {
    fontSize: 13,
    lineHeight: 17,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
    textAlignVertical: 'center',
    ...Platform.select({ android: { paddingTop: 1 }, default: null }),
  },

  actionSheetPanel: {
    paddingHorizontal: 16,
    gap: 8,
  },
  actionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingBottom: 6,
  },
  actionAvatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  actionAvatarImg: { width: 36, height: 36, borderRadius: 18, borderCurve: 'continuous' },
  actionTitle: { fontSize: 16, fontFamily: fontFamily.system, fontWeight: '700', flex: 1 },
  msgTimeMetaCard: {
    borderRadius: 14,
    borderCurve: 'continuous',
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 4,
  },
  msgTimeMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  msgTimeMetaLabel: { fontSize: 12, fontFamily: fontFamily.system, fontWeight: '600' },
  msgTimeMetaValue: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  msgSnippetText: { fontSize: 12, fontFamily: fontFamily.system, lineHeight: 17 },
  actionItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderRadius: 14,
    borderCurve: 'continuous',
  },
  actionItemText: { fontSize: 14, fontFamily: fontFamily.system, fontWeight: '600' },
  actionReorderRow: { flexDirection: 'row', gap: 8 },
  actionHalfBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 12,
    borderRadius: 14,
    borderCurve: 'continuous',
  },
  convToolbar: {
    paddingHorizontal: 14,
    paddingTop: 4,
    paddingBottom: 8,
    gap: 8,
  },
  convSearchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 36,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  convSearchInput: {
    flex: 1,
    fontSize: 13,
    fontFamily: fontFamily.system,
    paddingVertical: 0,
    includeFontPadding: false,
    textAlignVertical: 'center',
  },
  chatHeaderRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  chatSearchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 36,
    marginHorizontal: 14,
    marginBottom: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  chatSearchCount: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  imageConfirmCard: {
    width: '90%',
    maxWidth: 380,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    padding: 16,
    gap: 12,
  },
  imageConfirmHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  imageConfirmTitle: {
    fontSize: 16,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  imageConfirmMeta: {
    fontSize: 12,
    fontFamily: fontFamily.system,
  },
  imageConfirmPreviewBox: {
    width: '100%',
    height: 300,
    borderRadius: 16,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  imageConfirmPreview: {
    width: '100%',
    height: '100%',
  },
  imageConfirmActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  imageConfirmBtn: {
    flex: 1,
    height: 40,
    borderRadius: 12,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  imageConfirmBtnPrimary: {
    flex: 1.3,
    height: 40,
    borderRadius: 12,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  imageConfirmBtnText: {
    fontSize: 13.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  videoModalCard: {
    width: '100%',
    height: '100%',
    borderRadius: 0,
    backgroundColor: '#000',
    overflow: 'hidden',
  },
});

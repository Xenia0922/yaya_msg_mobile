import React, {
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AppState,
  DeviceEventEmitter,
  Keyboard,
  Platform,
  Pressable,
  useWindowDimensions,
} from 'react-native';
import Reanimated, {
  Easing,
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { USER_AGENT } from '../constants';
import { showDialog } from '../components/AppDialog';
import { PerfFlatList } from '../components/PerfFlatList';
import { Chat } from '@kesha-antonov/react-native-chat';
import { setLiveImmersiveMode } from '../native/LivePlayer';
import {
  deleteRoomMessage,
  fetchQChatRoomHistory,
  getQChatSelfAccount,
  isQChatConnected,
  observeRoomMessages,
  onQChatConnected,
  sendRoomSticker,
  sendRoomTextMessage,
  subscribeRoomChannel,
  subscribeRoomChannelsBatch,
  type RoomSticker,
} from '../services/pocketNim/qchat';
import {
  isScoringGift,
  resolveGiftUnitCost,
  subscribeGiftPriceCatalog,
} from '../services/giftPriceCatalog';
import { getNimSessionEpoch, subscribeNimSession } from '../services/pocketNim/session';
import { PkScoreOverlay } from '../components/PkScoreOverlay';
import { LiveBarrageBoard } from '../components/LiveBarrageBoard';
import { NetworkImage } from '../components/NetworkImage';
import { useLiveBarrage } from '../hooks/useLiveBarrage';
import DanmakuListSheet, { type DanmakuListEntry } from '../components/DanmakuListSheet';
import {
  enrichReplayDanmaku,
  parseDanmaku,
  replayBarrageToDanmaku,
  type DanmakuItem,
} from '../utils/danmaku';
import { fetchMemberRadioStream } from '../services/radio';
import { usePalette, fontFamily } from '../theme';
import { styles } from './followedRooms/styles';
import type { Palette } from '../theme/colors';
import { useResolvedTheme } from '../hooks/useAppTheme';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { useDualPane } from '../hooks/useDualPane';
import { usePocketAccountSummary } from '../hooks/usePocketAccountSummary';
import {
  type MediaType,
  pickPlayableUrls,
  extractLiveIdFromText,
  isPlayableMediaUrl,
  streamNeedsProxy,
  isLiveStreamUrl,
  collectUrls,
  classifyMedia,
  diagDurationFields,
} from './followedRooms/mediaUtils';
import {
  capText,
  extraInfo,
  messageBody,
  firstTextFrom,
  deepFindText,
  getMessageTime,
  getNextTime,
  diagnoseUndefined,
  sortMessagesNewestFirst,
  qchatToRoomMessage,
  findLastMessage,
  findSmallLastMessage,
  isFanOrNonOwnerPreview,
  roomChannelId,
  type RoomMode,
} from './followedRooms/messageUtils';
import {
  shortName,
  senderProfile,
  resolveMemberDisplayName,
  isIdolMessage,
  isSelfRoomMessage,
  currentUserIdFrom,
  messageRole,
  buildMemberIdSet,
  userCardFromUserRes,
  messageKey,
  mergeMessages,
  buildRoomMetaSearchHaystack,
  roomGiftInfo,
  mediaLabel,
  __diagStamp,
  firstFrameFrom,
  findFrameUrl,
  normalizeLiveRank,
  avatarInitial,
  collectRoomMessageIds,
  filterVisibleRoomMessages,
  matchesDeletedMessageId,
  type LiveRankItem,
} from './followedRooms/roomDomain';
import { extractRoomVoiceUrl, messageMatchesSearchQuery } from './followedRooms/voiceSearch';
import {
  buildRoomVideoFeed,
  findRoomVideoIndex,
  stepRoomVideoIndex,
  type RoomVideoFeedItem,
} from './followedRooms/roomVideoFeed';
import { RoomVideoSwipeDeck } from './followedRooms/RoomVideoSwipeDeck';
import { RoomFilterPanel } from './followedRooms/RoomFilterPanel';
import {
  RoomEssenceOverlay,
  RoomGiftOverlay,
  RoomRankOverlay,
  type GiftRow,
} from './followedRooms/RoomOverlays';

import {
  ActivityIndicator,
  Image,
  Linking,
  ScrollView,
  View,
  Text,
  TextInput,
  StyleSheet,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useFocusedBackHandler } from '../hooks/useFocusedBackHandler';
import { IosEdgeSwipeBack } from '../components/IosEdgeSwipeBack';
import { BlurView } from 'expo-blur';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ScreenOrientation from 'expo-screen-orientation';
import { useFocusEffect, useNavigation, useScrollToTop } from '@react-navigation/native';
import { useGlobalFeedBridge } from './followedRooms/useGlobalFeedBridge';
import { StackNavigationProp } from '@react-navigation/stack';
import { RootStackParamList } from '../navigation/types';
import { useSystemInsets } from '../hooks/useSafeAreaInsets';
import { getComposerBottomInset } from '../utils/safeAreaLayout';
import { shareRemoteImage } from '../services/shareImage';
import { useSettingsStore, useMemberStore, useUiStore } from '../store';
import { CenterSpinner } from '../components/Loaders';
import { EmptyState, ErrorState } from '../components/StateViews';
import { FadeInView, ScalePressable, SpringDisclosure } from '../components/Motion';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { AppRefreshControl } from '../components/AppRefreshControl';
import {
  FLOATING_BAR_HEIGHT,
  FLOATING_SUB_BAR_HEIGHT,
  FloatingHeaderAction,
  FloatingTabHeader,
  getFloatingHeaderOffset,
  getFloatingTwoTabSegmentWidth,
  getTabScrollHeaderOffset,
} from '../components/FloatingTabHeader';
import { type Member, type RoomMessage, type RoomMessageWire, type WireRecord } from '../types';
import { formatTimestamp } from '../utils/format';
import { fetchLiveEndSummary, type LiveEndSummary } from '../utils/liveSummary';
import { findMediaDurationSeconds } from '../utils/mediaDuration';
import { computeBoundedMediaSize, extractMediaDimensions } from '../utils/mediaAspect';
import {
  extractVideoThumbnail,
  invalidateVideoThumbnail,
  peekVideoThumbnail,
} from '../native/VideoSnapshot';
import { normalizePrivateMediaUrl } from '../utils/mediaUrl';
import { normalizeGiftList } from '../utils/giftList';
import {
  ROOM_AT_BOTTOM_OFFSET,
  ROOM_REFRESH_LIMIT,
  ROOM_SEARCH_DEBOUNCE_MS,
  ROOM_LOAD_MORE_COOLDOWN_MS,
  ROOM_SEARCH_BURST_PAGES,
  ROOM_SEARCH_PAGE_DELAY_MS,
  ROOM_SEARCH_MAX_CONSECUTIVE_ERRORS,
  computeHistoryCursorAdvance,
  shouldAutoLoadMoreOnScroll,
  shouldSearchAutoContinue,
  splitByFreezeAnchor,
} from '../services/roomLivePolicy';
import { useMiniPlayerStore } from '../store/miniPlayerStore';
import { usePlayerStore } from '../player/store/playerStore';
import { isOnMicStreamFresh, useOnMicStore, type OnMicEntry } from '../store/onMicStore';
import { getTaskBudget, notifyTransitionStart, waitForIdleSlot } from '../services/perfScheduler';
import { useDiscoveredLivesStore } from '../store/discoveredLivesStore';
import { parseVoiceEvent } from '../services/pocketNim/voiceEvent';
import {
  errorMessage,
  extractDeletedMessageIds,
  messagePayload,
  humanizeRawMessageText,
  isDeletedMessage,
  isHiddenControlMessage,
  messagePreviewText,
  messageText,
  normalizeUrl,
  unwrapList,
} from '../utils/data';
import { UserDecorRow, AvatarWithFrame, TeamLogoImage } from '../components/UserDecor';
import { t, useI18n } from '../i18n';
import { logInfo, logWarn } from '../utils/runtimeLog';
import pocketApi, { isPocketAuthError } from '../api/pocket48';
import PlayerScreen from '../player';
import Clipboard from '@react-native-clipboard/clipboard';
import DanmakuSettingsSheet from '../components/DanmakuSettingsSheet';
import {
  clearGiftEffectQueue,
  isGiftEffectSupported,
  playGiftEffect,
} from '../services/giftEffect';
import ZoomImageModal from '../components/ZoomImageModal';
import { VoiceMessageBar } from '../components/VoiceMessageBar';
import { StarredMessagesModal } from '../components/StarredMessagesModal';
import { RoomGroupsModal } from '../components/RoomGroupsModal';
import { useVoiceAsrStore } from '../services/voiceAsr';
import {
  useVoiceAsrBatchStore,
  startBatchTranscribe,
  cancelBatchTranscribe,
} from '../services/voiceAsrBatch';
import {
  useStarredMessagesStore,
  buildChatExportMarkdown,
  exportMarkdownFile,
  parseVoiceDurationSeconds,
} from '../services/starredMessages';
import {
  canonicalMemberGroupId,
  collectMemberCandidateIds,
  memberMatchesGroupIds,
  useRoomGroupsStore,
} from '../services/roomGroups';
import {
  getMemberPushWatchState,
  setRealtimePushActiveLive,
  setRealtimePushActiveRoom,
  toggleMemberRoomPush,
} from '../services/realtimePush';
import { RoomGateCard } from '../components/RoomGateCard';
import { RoomDateJumpModal } from '../components/RoomDateJumpModal';
import { AppleBottomSheet } from '../components/AppleSheet';
import { hapticSelection, hapticSuccess } from '../utils/haptics';
import { runWhenIdle } from '../utils/idle';
import { enqueueDownload } from '../services/downloads';
import { extractLiveIdFromReplayUrl, fetchReplayDanmakuItems } from '../services/replayDanmaku';
import { buildMediaDownloadName } from '../utils/hlsParse';
import {
  extractRoomDeleteSpec,
  formatDeleteSpecToken,
  isSharePostRoomMessage,
} from '../utils/roomShareCleanup';
import { memberSearchText, isRoomMember, resolveOfficialTeamLogo } from '../utils/members';
import {
  type CatalogMember,
  type MemberCatalogScope,
  catalogGroupKey,
  catalogMemberUniqueKey,
  catalogTeamKey,
  filterCatalogMembers,
  filterMembersByScope,
  hasCatalogRoomChannel,
  memberFollowKey,
  searchUnfollowedCatalogMembers,
  summarizeMemberGroups,
  summarizeMemberTeams,
} from '../utils/memberCatalog';
import { ensureMemberData, updateMemberData } from '../services/memberData';
import {
  ensureBgCached,
  getBgDisplayUri,
  initRoomBgCache,
  invalidateBgCache,
  normalizeBgUrl,
  warmRoomBgs,
} from '../services/roomBgCache';
import {
  getRoomMetaCached,
  loadRoomMetaCache,
  mergeRoomMetaCached,
  type RoomMeta,
} from '../services/roomMetaCache';
import { readFollowedRoomsSnapshot, writeFollowedRoomsSnapshot } from '../services/followedIds';
import {
  computeRoomMessageTypeCounts,
  formatLocalDateKey,
  getIndexedRoomMessageDateKey,
  getRoomDateFilterFloorMs,
  matchesRoomDateFilter,
  matchesRoomMessageTypeFilters,
  type RoomMessageDateFilter,
  type RoomMessageNonAllType,
  type RoomMessageTypeFilter,
} from '../utils/roomTimeline';
import {
  fetchFollowedIdsShared,
  fetchLiveListShared,
  hydrateFollowedIdsShared,
  mutateFollowedIdShared,
  subscribeFollowedIds,
} from '../services/pocketSharedData';
import { refreshMemberRoomMapping, seedRoomMapFromMembers } from '../services/roomMapCache';
import { thumbUrl, AVATAR_THUMB_WIDTH } from '../utils/imageThumb';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { GlassSurface } from '../components/GlassSurface';
import { SearchBar } from '../components/SearchBar';
import RoomStickerPanel from '../components/RoomStickerPanel';
import RoomFlipQuestion from '../components/RoomFlipQuestion';
import { RichEmojiText } from '../components/RichEmojiText';
import { getRoomFlipInfo } from '../utils/roomFlip';
import {
  clearRoomCache,
  readCachedRoomMessages,
  readRoomCachePreviews,
  removeCachedRoomMessages,
  writeCachedRoomMessages,
} from '../services/roomMessageCache';
import {
  mergeIncrementalRoomMessages,
  stripPollutedSmallRoomMessages,
} from '../utils/roomCacheLogic';
import { markQChatCacheDeleted } from '../services/qchatRoomCache';
import { subscribeGlobalFeedRoomCached } from '../services/globalFeedRoomCacher';
import {
  isPollutedSmallPreview,
  isRoomChannelMissingError,
  isRoomPermissionDeniedError,
  type RoomGateInfo,
} from '../utils/roomGate';
import { buildChronologicalVoiceQueue } from '../utils/voicePlaylist';
import { useVoicePlayerStore } from '../store/voicePlayerStore';

const USE_FROSTED_TOOLBAR = Platform.OS === 'android';

const EMPTY_ROOM_TYPE_COUNTS: Record<RoomMessageTypeFilter, number> = {
  all: 0,
  text: 0,
  image: 0,
  voice: 0,
  video: 0,
  flip: 0,
  live: 0,
  gift: 0,
};
const EMPTY_DATE_COUNT_MAP = new Map<string, number>();
const EMPTY_AVAILABLE_DATES: Array<{ key: string; label: string; count: number }> = [];
const EMPTY_ROOM_VIDEO_FEED: Array<RoomVideoFeedItem<RoomMedia>> = [];
const QUICK_FILTER_AUTO_TARGET_HITS = 24;
const QUICK_FILTER_AUTO_MAX_PAGES = 12;
const QUICK_FILTER_SCAN_DEBOUNCE_MS = 280;
const SEARCH_BURST_COMMIT_INTERVAL_MS = 450;

const ToolbarShell = (USE_FROSTED_TOOLBAR ? View : BlurView) as unknown as React.ComponentType<
  React.ComponentProps<typeof BlurView>
>;
import { useBlurTarget } from '../components/BlurTarget';
import { GlassSegmented, GlassSegmentedScroll } from '../components/GlassSegmented';
import { setPipPlaying } from '../utils/pip';
import { ListBottomSpacer } from '../components/ListBottomSpacer';

const ROOMS_LIST_FOOTER = <ListBottomSpacer routeName="Rooms" />;
const EMPTY_ONMIC: Record<string, OnMicEntry> = {};
const EMPTY_VOICEROOMS: Record<string, boolean> = {};
const EMPTY_MEMBERS: Member[] = [];
type FollowedRoom = {
  memberId: string;
  member?: Member;
  lastMessage?: RoomMessageWire | null;

  lastSmallMessage?: RoomMessageWire | null;
};

type RoomListFilter = 'all' | 'pinned';
type QuickSearchRow =
  | { kind: 'section'; key: string; title: string; count: number }
  | { kind: 'room'; key: string; room: FollowedRoom }
  | { kind: 'catalog'; key: string; member: CatalogMember; showDivider: boolean }
  | { kind: 'dbCta'; key: string };

function extractLiveItemsFromRes(res: unknown): WireRecord[] {
  return unwrapList(res, [
    'content.liveList',
    'content.list',
    'data.liveList',
    'liveList',
    'list',
    'data',
  ]) as WireRecord[];
}

function collectLiveNowSets(liveItems: WireRecord[]): { ids: Set<string>; names: Set<string> } {
  const ids = new Set<string>();
  const names = new Set<string>();
  liveItems.forEach((it) => {
    const owner = String(
      it.userId ||
        it.ownerId ||
        it.memberId ||
        it.userInfo?.userId ||
        it.userInfo?.id ||
        it.user?.userId ||
        it.owner?.userId ||
        it.memberInfo?.userId ||
        it.hostId ||
        it.account ||
        '',
    );
    if (owner) ids.add(owner);
    const lr = String(it.liveRoomId || it.roomId || '');
    if (lr) ids.add(lr);
    const nick = String(
      it.nickname || it.nickName || it.userInfo?.nickname || it.userInfo?.starName || '',
    )
      .replace(/^(SNH48|GNZ48|BEJ48|CKG48|CGT48)-/i, '')
      .trim()
      .toLowerCase();
    if (nick) names.add(nick);
  });
  return { ids, names };
}

function resolveFollowedLiveFlags(
  member: Member | undefined,
  memberId: string,
  liveNow: { ids: Set<string>; names: Set<string> },
  onMicMap: Record<string, unknown>,
  voiceRooms: Record<string, unknown>,
) {
  const mid = String(member?.id || memberId);
  const mroom = String(member?.liveRoomId || '');
  const macct = String(member?.account || '');
  const mnick = String(member?.ownerName || '')
    .replace(/^(SNH48|GNZ48|BEJ48|CKG48|CGT48)-/i, '')
    .trim()
    .toLowerCase();
  const isLiveNow =
    liveNow.ids.has(mid) ||
    (!!mroom && liveNow.ids.has(mroom)) ||
    (!!macct && liveNow.ids.has(macct)) ||
    (!!mnick && liveNow.names.has(mnick));
  const isOnMic = !isLiveNow && !!onMicMap[mid];
  const roomKey = `${String(member?.serverId || '')}:${String(member?.channelId || '')}`;
  const isVoiceRoom = !isLiveNow && !isOnMic && !!voiceRooms[roomKey];
  return {
    isLiveNow,
    isOnMic,
    isVoiceRoom,
    isActiveLive: isLiveNow || isOnMic || isVoiceRoom,
  };
}

function resolveRoomMemberTeamLogo(member?: Member): { teamLogo: string; teamLabel: string } {
  const teamLabel = String(member?.team || member?.groupName || '').trim();

  const dbLogo = String(member?.teamLogo || resolveOfficialTeamLogo(member) || '').trim();
  return { teamLogo: dbLogo, teamLabel };
}

const ROOM_LAST_TIME_CACHE_KEY = 'yaya_room_last_time_v2';
const MIN_VALID_ROOM_TIME_MS = 946684800000;
const MAX_ROOM_TIME_CACHE_ENTRIES = 400;
const ROOM_TIME_HYDRATE_CONCURRENCY = 4;
const ROOM_TIME_VER_FLUSH_MS = 120;
const ROOM_TIME_HYDRATE_START_DELAY_MS = 450;

type RoomLastTimeEntry = {
  timeMs: number;
  preview?: string;
};

function sanitizeRoomPreview(
  msg: RoomMessageWire | null | undefined,
  member?: Member | null,
): RoomMessageWire | null {
  if (!msg || !member) return null;
  return isFanOrNonOwnerPreview(msg, member) ? null : msg;
}

function confirmUnfollowMember(
  member: Member,
  memberId: string,
  translate: (key: string, vars?: Record<string, string | number>) => string,
  onConfirm: () => void,
) {
  showDialog(
    translate('取消关注'),
    translate('确定不再关注 {name} 吗？', {
      name: shortName(member, memberId),
    }),
    [
      { text: translate('保留'), style: 'cancel' },
      {
        text: translate('取消关注'),
        style: 'destructive',
        onPress: onConfirm,
      },
    ],
  );
}

function resolveRoomPreviewTimeMs(
  directMs: number,
  channelId: string,
  previewText: string,
  cache: Record<string, RoomLastTimeEntry>,
): number {
  if (directMs > 0) return directMs;
  if (!channelId || channelId === '0') return 0;
  const cached = cache[channelId];
  if (!cached || cached.timeMs <= 0) return 0;
  const cleanPreview = previewText.trim();
  if (cached.preview && cleanPreview && cached.preview !== cleanPreview) return 0;
  return cached.timeMs;
}

function formatRoomPreviewTime(ms: number, yesterdayLabel: string): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86400000;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (ms >= startOfToday) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (ms >= startOfYesterday) return yesterdayLabel;
  if (d.getFullYear() === now.getFullYear()) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `${String(d.getFullYear()).slice(2)}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
}

type ChatRow = {
  type: 'date' | 'msg';
  key: string;
  label?: string;
  item?: RoomMessageWire;
  index?: number;
  groupStart?: boolean;
};

type RoomChatIM = {
  _id: string;
  __row: ChatRow;
  text: string;
  createdAt: Date;
  user: { _id: string; avatar?: string; name?: string };
};

type RoomMedia = {
  type: MediaType;
  url: string;
  title: string;
  duration?: string;
  liveId?: string;
  isLive?: boolean;
  needsVlc?: boolean;
  cover?: string;

  liveType?: number;

  urls?: string[];

  replayHint?: boolean;

  width?: number;
  height?: number;
};

function RoomPlayerDanmakuSheet({
  entries,
  live,
  loading,
  onClose,
  onOpenProfile,
}: {
  entries: DanmakuListEntry[];
  live: boolean;
  loading: boolean;
  onClose: () => void;
  onOpenProfile?: (_entry: DanmakuListEntry) => void;
}) {
  const position = usePlayerStore((state) => state.position);
  return (
    <DanmakuListSheet
      visible
      onClose={onClose}
      entries={entries}
      live={live}
      loading={loading}
      currentTime={live ? undefined : position}
      onSeek={live ? undefined : (time) => usePlayerStore.getState().setSeekTarget(time)}
      onOpenProfile={onOpenProfile}
    />
  );
}

function roomTapIsVod(next: RoomMedia): boolean {
  if (next.replayHint) return true;
  const u = String(next.url || '').toLowerCase();
  if (u.startsWith('rtmp://') || u.includes('.flv')) return false;
  return !next.isLive;
}

const LIVE_LIST_CACHE_TTL = 40 * 1000;
const liveListCache: Record<string, { t: number; res: unknown }> = {};
async function cachedLiveList(record: boolean, page = 0, next = 0): Promise<unknown> {
  const key = `r:${record ? 1 : 0}:p:${page}:n:${next}`;
  const hit = liveListCache[key];
  if (hit && Date.now() - hit.t < LIVE_LIST_CACHE_TTL) return hit.res;
  const res = await pocketApi.getLiveList({ record, debug: true, page, next });
  liveListCache[key] = { t: Date.now(), res };
  return res;
}

function detailLiveState(detail: unknown): 'live' | 'replay' | 'unknown' {
  const root = (detail || {}) as WireRecord;
  const d = (root.content || root.data || root) as WireRecord;
  if (d.isLiving === true || d.living === true || d.isLive === true) return 'live';

  if (d.review === true || d.type === 2 || d.type === 3 || d.isRecord === 1 || d.isRecord === true)
    return 'replay';
  if (d.type === 1 || d.liveType === 1 || d.liveType === 2) return 'live';
  if (
    d.isLiving === false ||
    d.living === false ||
    d.isLive === false ||
    d.isEnd === true ||
    d.isEnded === true ||
    d.isFinished === true ||
    d.isRecord === 1 ||
    d.isRecord === true ||
    d.record === 1 ||
    d.record === true ||
    d.isReplay === 1 ||
    d.isReplay === true ||
    d.isPlayback === true ||
    Boolean(d.msgFilePath) ||
    Boolean(d.lrcUrl)
  )
    return 'replay';
  return 'unknown';
}

function findLiveItem(listRes: unknown, liveId: string) {
  const list = unwrapList(listRes, [
    'content.liveList',
    'content.list',
    'content.data',
    'data.liveList',
    'data.list',
    'liveList',
    'list',
  ]);
  return list.find((entry) => {
    const row = entry as WireRecord;
    return String(row.liveId || row.id || row.live_id || '') === String(liveId);
  });
}

async function resolveRoomLiveMedia(media: RoomMedia): Promise<RoomMedia> {
  const liveId = String(media.liveId || extractLiveIdFromText(media) || '');
  const title = media.title || t('直播 / 录播');

  const ownUrl = isPlayableMediaUrl(media.url) ? media.url : '';
  if (ownUrl) {
    const lower = ownUrl.toLowerCase();
    const isRtmp = lower.startsWith('rtmp://') || lower.includes('.flv');
    if (isRtmp) {
      return {
        ...media,
        liveId,
        title,
        url: ownUrl,
        urls: [ownUrl],
        isLive: true,
        needsVlc: streamNeedsProxy(ownUrl),
      };
    }
    if (media.replayHint) {
      return {
        ...media,
        liveId,
        title,
        url: ownUrl,
        isLive: false,
        needsVlc: streamNeedsProxy(ownUrl),
      };
    }

    let isLive = false;
    if (liveId) {
      try {
        const found = await findLiveItem(await cachedLiveList(false, 0, 0), liveId);
        isLive = !!found;
      } catch {
        isLive = false;
      }
    }
    return { ...media, liveId, title, url: ownUrl, isLive, needsVlc: streamNeedsProxy(ownUrl) };
  }
  const attempts: Array<{ label: 'live' | 'replay' | 'detail'; run: () => Promise<unknown> }> = [];
  if (liveId) {
    attempts.push({ label: 'detail', run: () => pocketApi.getLiveOne(liveId) });
    attempts.push({ label: 'detail', run: () => pocketApi.getOpenLiveOne(liveId) });
    attempts.push({
      label: 'live',
      run: async () => findLiveItem(await cachedLiveList(false, 0, 0), liveId),
    });
    attempts.push({
      label: 'replay',
      run: async () => findLiveItem(await cachedLiveList(true, 0, 0), liveId),
    });
    attempts.push({
      label: 'replay',
      run: async () =>
        findLiveItem(await pocketApi.getOpenLivePublicList({ record: true, next: 0 }), liveId),
    });
  }

  const ATTEMPT_TIMEOUT = 4000;
  const settled = await Promise.allSettled(
    attempts.map((attempt) =>
      Promise.race([
        attempt.run(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), ATTEMPT_TIMEOUT)),
      ]),
    ),
  );

  const rank = (i: number): number => {
    if (attempts[i].label === 'replay') return 2;
    const result = settled[i];
    if (result.status !== 'fulfilled' || !result.value) return 3;
    return detailLiveState(result.value) === 'live' ? 0 : 1;
  };
  const order = attempts.map((_, i) => i).sort((a, b) => rank(a) - rank(b));
  {
    for (const i of order) {
      const result = settled[i];
      if (result.status !== 'fulfilled' || !result.value) continue;
      const detail = result.value as WireRecord;
      const urls = pickPlayableUrls(detail, true).filter(isPlayableMediaUrl);
      if (urls[0]) {
        const d = detail?.content || detail?.data || detail || {};
        const cover =
          normalizeUrl(
            d.liveCover ||
              d.coverPath ||
              d.cover ||
              d.coverUrl ||
              d.picPath ||
              d.liveRoomCover ||
              '',
          ) || media.cover;
        let isLive: boolean;
        if (attempts[i].label === 'replay') {
          isLive = false;
        } else if (attempts[i].label === 'live') {
          isLive = true;
        } else {
          const state = detailLiveState(detail);
          if (state === 'replay') isLive = false;
          else if (state === 'live') isLive = true;
          else {
            const u0 = String(urls[0] || '').toLowerCase();
            isLive = u0.startsWith('rtmp://') || u0.includes('.flv');
          }
        }
        return {
          ...media,
          type: 'live',
          liveId,
          title,
          url: urls[0],
          urls,
          cover,
          isLive,
          needsVlc: streamNeedsProxy(urls[0]),
        };
      }
    }
  }
  return {
    ...media,
    liveId,
    title,
    url: ownUrl,
    isLive: isLiveStreamUrl(ownUrl),
    needsVlc: streamNeedsProxy(ownUrl),
  };
}

async function resolveRoomLiveMediaWithRetry(media: RoomMedia): Promise<RoomMedia> {
  const started = Date.now();
  const first = await resolveRoomLiveMedia(media);
  if (first.url) return first;
  if (Date.now() - started > 2500) return first;
  await new Promise((resolve) => setTimeout(resolve, 400));
  return resolveRoomLiveMedia(media);
}

function roomCachePersistSig(
  channelId: string,
  scope: 'idol' | 'all',
  messages: RoomMessage[],
  nextTime: number,
  hasMore: boolean,
): string {
  const firstKey = messages.length ? messageKey(messages[0]) : '';
  const lastKey = messages.length ? messageKey(messages[messages.length - 1]) : '';
  return `${channelId}|${scope}|${messages.length}|${firstKey}|${lastKey}|${nextTime}|${hasMore ? 1 : 0}`;
}

function tagMessagesChannel<T extends RoomMessage>(list: T[], channelId: string): T[] {
  const cid = String(channelId || '').trim();
  if (!cid || !Array.isArray(list) || !list.length) return list;
  let dirty = false;
  const out = list.map((msg) => {
    if (!msg || typeof msg !== 'object') return msg;
    const rawCid = String((msg as Record<string, unknown>).channelId ?? '').trim();
    if (rawCid && rawCid !== '0') return msg;
    dirty = true;
    return { ...msg, channelId: cid };
  });
  return dirty ? out : list;
}

function computeRoomMedia(item: RoomMessageWire): RoomMedia | null {
  if (!item) return null;
  const body = messageBody(item);
  const ext = extraInfo(item);
  const text = messageText(item);
  const msgType = String(
    item.msgType || item.extMsgType || body.msgType || body.extMsgType || body.messageType || '',
  ).toUpperCase();

  const isReplyOrGiftReply =
    msgType === 'GIFTREPLY' ||
    msgType === 'AUDIO_GIFT_REPLY' ||
    msgType === 'AUDIO_REPLY' ||
    msgType === 'REPLY' ||
    msgType.endsWith('_REPLY') ||
    msgType.includes('REPLY') ||
    msgType.includes('FLIPCARD') ||
    Boolean(
      body?.replyInfo ||
      body?.giftReplyInfo ||
      body?.reply ||
      body?.replay ||
      body?.replyGiftInfo ||
      ext?.replyInfo ||
      ext?.giftReplyInfo,
    );

  if (!isReplyOrGiftReply && msgType.includes('GIFT')) {
    return null;
  }

  const exprInfo = (body?.expressImgInfo || ext?.expressImgInfo) as WireRecord | undefined;
  const bodyMsgType = String(body?.messageType || body?.msgType || '').toUpperCase();
  if (
    msgType === 'EXPRESSIMAGE' ||
    msgType === 'EXPRESS' ||
    bodyMsgType === 'EXPRESSIMAGE' ||
    bodyMsgType === 'EXPRESS' ||
    Boolean(exprInfo)
  ) {
    const exprUrl = normalizeUrl(
      String(exprInfo?.emotionRemote || exprInfo?.emotionPattern || body?.url || ''),
    );
    if (exprUrl) return { type: 'image' as const, url: exprUrl, title: t('表情') };
  }

  const replyInfo = (body?.replyInfo ||
    body?.giftReplyInfo ||
    body?.reply ||
    body?.replay ||
    body?.replyGiftInfo ||
    ext?.replyInfo ||
    ext?.giftReplyInfo) as WireRecord | undefined;

  const hasVoicePayload = Boolean(
    /VOICE|AUDIO/.test(msgType) ||
    body?.voiceInfo ||
    body?.audioInfo ||
    body?.voice ||
    body?.giftReplyInfo?.voiceInfo ||
    body?.giftReplyInfo?.audioInfo ||
    ext?.voiceInfo ||
    ext?.audioInfo ||
    replyInfo?.voiceInfo ||
    replyInfo?.audioInfo ||
    replyInfo?.replyGiftInfo?.voiceInfo ||
    replyInfo?.replyGiftInfo?.audioInfo ||
    replyInfo?.replyGiftInfo?.voiceUrl ||
    replyInfo?.replyGiftInfo?.audioUrl,
  );
  const explicitVoiceCandidate = hasVoicePayload
    ? firstTextFrom(
        [
          replyInfo,
          replyInfo?.replyGiftInfo,
          replyInfo?.voiceInfo,
          replyInfo?.audioInfo,
          body,
          body?.giftReplyInfo,
          body?.voiceInfo,
          body?.audioInfo,
          body?.voice,
          body?.attachment,
          ext?.voiceInfo,
          ext?.audioInfo,
          item,
        ],
        [
          'voiceUrl',
          'audioUrl',
          'url',
          'path',
          'mediaUrl',
          'voicePath',
          'audioPath',
          'fileUrl',
          'streamPath',
          'voiceInfo.voiceUrl',
          'voiceInfo.url',
          'audioInfo.audioUrl',
          'audioInfo.url',
          'voice.url',
          'attach.url',
          'attachment.url',
        ],
      )
    : '';

  const shareTypeUpper = String(body?.shareType || ext?.shareType || item?.shareType || '')
    .trim()
    .toUpperCase();
  const jumpPathLower = String(body?.jumpPath || ext?.jumpPath || body?.shareInfo?.jumpPath || '')
    .trim()
    .toLowerCase();
  const isNonLiveShare =
    msgType === 'SHARE_POSTS' ||
    msgType === 'POST' ||
    msgType === 'VOTE' ||
    msgType.includes('VOTE') ||
    shareTypeUpper === 'SHARE_POSTS' ||
    shareTypeUpper === 'POST' ||
    shareTypeUpper === 'VOTE' ||
    jumpPathLower.startsWith('post/') ||
    jumpPathLower.startsWith('vote/') ||
    jumpPathLower.startsWith('vote://');

  const liveId = isNonLiveShare
    ? ''
    : firstTextFrom(
        [item, ext, body, replyInfo],
        [
          'liveId',
          'liveid',
          'live_id',
          'message.liveId',
          'msg.liveId',
          'content.liveId',
          'data.liveId',
        ],
      ) ||
      deepFindText([item, ext, body, replyInfo], ['liveId', 'liveid', 'live_id']) ||
      extractLiveIdFromText([item, ext, body, replyInfo, text]);

  let url = '';
  let type: MediaType = 'link';

  if (explicitVoiceCandidate) {
    url = normalizePrivateMediaUrl(explicitVoiceCandidate, 'mp4');
    type = 'audio';
  }

  if (!url) {
    const urls = pickPlayableUrls(
      [item, ext, body, replyInfo],
      !!liveId || (!isNonLiveShare && msgType.includes('LIVE')),
    );
    url = urls[0] || '';

    if (!url && !liveId) {
      const collectedUrls: string[] = [];
      collectUrls(ext, collectedUrls);
      collectUrls(body, collectedUrls);
      if (replyInfo) collectUrls(replyInfo, collectedUrls);
      url = collectedUrls.find((u) => u && /^https?:\/\//i.test(u)) || '';
      if (!url) {
        const textMatch = String(text || '').match(/(https?:\/\/[^\s"'<>，。！？、]+)/i);
        if (textMatch) url = textMatch[1];
      }
    }

    if (!url && !liveId) {
      const t = String(text || '').toLowerCase();
      if (
        t.includes('[图片]') ||
        t.includes('[语音]') ||
        t.includes('[视频]') ||
        t.includes('[链接]') ||
        t.includes('[直播]')
      ) {
        return null;
      }
    }

    const senderTeamLogo = String(extraInfo(item)?.user?.teamLogo || '').trim();
    if (url && senderTeamLogo && url === senderTeamLogo) return null;
    if (!url && !liveId) return null;
    type = liveId ? 'live' : classifyMedia(url, msgType, text, body);
    if (isNonLiveShare && type === 'live') type = 'link';
  }

  const durationSec = [replyInfo, body?.voiceInfo, replyInfo?.voiceInfo, body, ext, item].reduce(
    (best, src) => best || findMediaDurationSeconds(src),
    0,
  );
  const duration = durationSec > 0 ? String(Math.round(durationSec)) : '';

  if ((type === 'audio' || type === 'video') && !duration) {
    diagDurationFields(type, [replyInfo, body, ext, item]);
  }

  const title =
    type === 'audio'
      ? t('语音')
      : type === 'video'
        ? t('视频')
        : type === 'live'
          ? t('直播 / 录播')
          : type === 'image'
            ? t('图片')
            : text && !text.startsWith('[') && text !== url
              ? text
              : t('链接');

  const rawCover =
    firstTextFrom(
      [item, ext, body],
      [
        'thumbPath',
        'coverUrl',
        'coverPath',
        'cover',
        'liveCover',
        'picPath',
        'picturePath',
        'imageUrl',
        'poster',
        'videoCover',
        'videoPoster',
        'videoImg',
        'firstFrame',
        'vframe',
        'snapshot',
        'thumbnail',
        'thumbUrl',
        'message.coverUrl',
        'message.cover',
        'content.coverUrl',
        'data.coverUrl',
      ],
    ) ||
    deepFindText(
      [item, ext, body],
      [
        'thumbPath',
        'coverUrl',
        'cover',
        'liveCover',
        'picPath',
        'coverPath',
        'imageUrl',
        'poster',
        'thumb',
      ],
    ) ||
    '';
  let cover = '';
  if (rawCover) {
    const s = String(rawCover).trim();
    if (/^https?:\/\//i.test(s)) cover = normalizeUrl(s);
    else if (s.startsWith('/')) cover = `https://source.48.cn${s}`;
    else if (!s.startsWith('[')) cover = normalizeUrl(s);
  }

  const replayHint = !!(
    msgType.match(/RECORD|PLAYBACK|VOD|REPLAY|回放/) ||
    /(回放|录播|replay|playback)/i.test(
      `${String(text || '')} ${String(body?.title || '')} ${String(body?.content || '')} ${String(body?.desc || '')} ${String(item?.title || '')}`,
    ) ||
    /(replayUrl|playbackUrl|recordUrl|\/replay\/|\/record\/|\/playback\/)/i.test(
      `${url} ${String(body?.replayUrl || '')} ${String(body?.playbackUrl || '')} ${String(body?.recordUrl || '')}`,
    )
  );
  const dims = extractMediaDimensions([body, ext, item]);
  const mediaResult = {
    type,
    url,
    title,
    duration,
    liveId,
    cover,
    replayHint,
    width: dims.width,
    height: dims.height,
  };
  return mediaResult;
}

const roomMediaCache = new WeakMap<object, { lang: string; value: RoomMedia | null }>();

function roomMedia(item: RoomMessageWire): RoomMedia | null {
  if (!item || typeof item !== 'object') return null;
  const lang = t('图片');
  const cached = roomMediaCache.get(item);
  if (cached && cached.lang === lang) return cached.value;
  const value = computeRoomMedia(item);
  roomMediaCache.set(item, { lang, value });
  return value;
}

const ROOM_IMAGE_PREFETCH_MAX_CACHE = 160;
const ROOM_IMAGE_PREFETCH_BATCH = 12;
const ROOM_IMAGE_PREFETCH_CONCURRENCY = 3;
const prefetchedRoomImageSet = new Set<string>();
const pendingRoomImageQueue: string[] = [];
let activeRoomImagePrefetches = 0;

function markRoomImagePrefetched(url: string): boolean {
  if (prefetchedRoomImageSet.has(url)) {
    prefetchedRoomImageSet.delete(url);
    prefetchedRoomImageSet.add(url);
    return false;
  }
  if (prefetchedRoomImageSet.size >= ROOM_IMAGE_PREFETCH_MAX_CACHE) {
    const oldest = prefetchedRoomImageSet.values().next().value;
    if (oldest !== undefined) prefetchedRoomImageSet.delete(oldest);
  }
  prefetchedRoomImageSet.add(url);
  return true;
}

function pumpRoomImagePrefetchQueue(): void {
  while (
    activeRoomImagePrefetches < ROOM_IMAGE_PREFETCH_CONCURRENCY &&
    pendingRoomImageQueue.length > 0
  ) {
    const url = pendingRoomImageQueue.shift()!;
    activeRoomImagePrefetches += 1;
    void Image.prefetch(url)
      .catch(() => {})
      .finally(() => {
        activeRoomImagePrefetches = Math.max(0, activeRoomImagePrefetches - 1);
        pumpRoomImagePrefetchQueue();
      });
  }
}

function prefetchRecentRoomImages(messages: ReadonlyArray<RoomMessageWire>): void {
  if (!messages.length || typeof Image.prefetch !== 'function') return;
  let queued = 0;
  for (let i = 0; i < messages.length && queued < ROOM_IMAGE_PREFETCH_BATCH; i += 1) {
    const item = messages[i];
    if (!item) continue;
    const media = roomMedia(item);
    if (!media || media.type !== 'image') continue;
    const rawUrl = String(media.url || '').trim();
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) continue;
    const isSticker = media.title === t('表情');
    const url = thumbUrl(rawUrl, isSticker ? 400 : 700) || rawUrl;
    if (!/^https?:\/\//i.test(url)) continue;
    if (!markRoomImagePrefetched(url)) continue;
    pendingRoomImageQueue.push(url);
    queued += 1;
  }
  if (queued > 0) {
    pumpRoomImagePrefetchQueue();
  }
}

let roomImagePrefetchIdleHandle: ReturnType<typeof runWhenIdle> | null = null;

function scheduleRoomImagePrefetch(messages: ReadonlyArray<RoomMessageWire>): void {
  if (!messages.length) return;
  roomImagePrefetchIdleHandle?.cancel();
  roomImagePrefetchIdleHandle = runWhenIdle(() => {
    roomImagePrefetchIdleHandle = null;
    prefetchRecentRoomImages(messages);
  });
}

function cancelRoomImagePrefetch(): void {
  roomImagePrefetchIdleHandle?.cancel();
  roomImagePrefetchIdleHandle = null;
}

const roomImageDimsCache = new Map<string, { w: number; h: number }>();

function cacheRoomImageDims(url: string, w: number, h: number): void {
  if (!url || w < 16 || h < 16) return;
  if (roomImageDimsCache.size >= 400 && !roomImageDimsCache.has(url)) {
    const oldest = roomImageDimsCache.keys().next().value;
    if (oldest) roomImageDimsCache.delete(oldest);
  }
  roomImageDimsCache.set(url, { w, h });
}

const RoomImageBubble = React.memo(function RoomImageBubble({
  media,
  isSticker,
  hasTopSpacing,
  onPress,
  onLongPress,
}: {
  media: RoomMedia;
  isSticker: boolean;
  hasTopSpacing: boolean;
  onPress: () => void;
  onLongPress: () => void;
}) {
  const { t } = useI18n();
  const initialDims = useMemo(() => {
    if (media.width && media.height) return { w: media.width, h: media.height };
    return roomImageDimsCache.get(media.url) || null;
  }, [media.height, media.url, media.width]);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(initialDims);

  useEffect(() => {
    setDims(initialDims);
  }, [initialDims]);

  const box = useMemo(
    () =>
      isSticker
        ? { width: 120, height: 120, isLongImage: false }
        : computeBoundedMediaSize(dims?.w, dims?.h),
    [dims?.h, dims?.w, isSticker],
  );

  const handleLoad = useCallback(
    (e: any) => {
      if (isSticker) return;
      const src = e?.source || e?.nativeEvent?.source;
      const w = Number(src?.width || 0);
      const h = Number(src?.height || 0);
      if (w >= 16 && h >= 16) {
        cacheRoomImageDims(media.url, w, h);
        setDims((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }));
      }
    },
    [isSticker, media.url],
  );

  return (
    <ScalePressable
      style={[
        styles.inlineImageWrap,
        isSticker ? styles.inlineStickerWrap : { width: box.width },
        hasTopSpacing && { marginTop: 8 },
      ]}
      onPress={onPress}
      onLongPress={onLongPress}
      pressedScale={0.97}
      activeOpacity={0.9}
      accessibilityLabel={isSticker ? t('表情') : t('图片')}
    >
      <NetworkImage
        source={{ uri: media.url }}
        style={
          isSticker
            ? styles.inlineSticker
            : [styles.inlineImage, { width: box.width, height: box.height }]
        }
        resizeMode="cover"
        thumbnail={isSticker ? 400 : 700}
        onLoad={handleLoad}
      />
      {!isSticker && box.isLongImage ? (
        <View style={styles.longImageBadge} pointerEvents="none">
          <Text style={styles.longImageBadgeText}>{t('长图')}</Text>
        </View>
      ) : null}
    </ScalePressable>
  );
});

function VideoCoverCard({
  media,
  onPress,
  onLongPress,
}: {
  media: RoomMedia;
  onPress: () => void;
  onLongPress: () => void;
}) {
  const palette = usePalette();
  const { t } = useI18n();

  const resolvedDur = media.duration || '';
  const [coverError, setCoverError] = useState(false);
  const [thumbRetry, setThumbRetry] = useState(0);
  const cachedThumb = useMemo(() => peekVideoThumbnail(media.url), [media.url]);
  const [extractedThumb, setExtractedThumb] = useState<{
    uri: string;
    width: number;
    height: number;
  } | null>(() => (cachedThumb ? cachedThumb : null));

  useEffect(() => {
    setCoverError(false);
    setThumbRetry(0);
  }, [media.cover, media.url]);

  useEffect(() => {
    if (media.cover && !coverError) {
      setExtractedThumb(null);
      return undefined;
    }
    const peeked = peekVideoThumbnail(media.url);
    if (peeked) {
      setExtractedThumb(peeked);
      return undefined;
    }
    setExtractedThumb(null);
    if (!media.url) return undefined;
    let alive = true;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    void extractVideoThumbnail(media.url, { force: thumbRetry > 0 }).then((res) => {
      if (!alive) return;
      if (res?.uri) {
        setExtractedThumb(res);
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
  }, [coverError, media.cover, media.url, thumbRetry]);

  const rawW = media.width || extractedThumb?.width || 0;
  const rawH = media.height || extractedThumb?.height || 0;
  const box = useMemo(
    () => computeBoundedMediaSize(rawW, rawH, { defaultSize: 204 }),
    [rawH, rawW],
  );
  const remoteCover = media.cover && !coverError ? media.cover : '';
  const localThumbUri = !remoteCover && extractedThumb?.uri ? extractedThumb.uri : '';

  return (
    <ScalePressable
      style={[styles.videoCoverWrap as any, { width: box.width, height: box.height }]}
      onPress={onPress}
      onLongPress={onLongPress}
      pressedScale={0.97}
      activeOpacity={0.9}
      accessibilityLabel={t('视频')}
    >
      {remoteCover ? (
        <NetworkImage
          source={{ uri: remoteCover }}
          style={[styles.videoCoverImg as any, { width: box.width, height: box.height }]}
          resizeMode="cover"
          thumbnail={700}
          fallback={false}
          onError={() => setCoverError(true)}
        />
      ) : localThumbUri ? (
        <Image
          source={{ uri: localThumbUri }}
          style={[styles.videoCoverImg as any, { width: box.width, height: box.height }]}
          resizeMode="cover"
          fadeDuration={0}
          onError={() => {
            invalidateVideoThumbnail(media.url);
            setExtractedThumb(null);
            if (thumbRetry < 2) setThumbRetry((n) => n + 1);
          }}
        />
      ) : (
        <View
          style={[
            styles.videoCoverImg as any,
            {
              width: box.width,
              height: box.height,
              backgroundColor: palette.fill2,
            },
          ]}
        />
      )}
      <View style={styles.videoCoverOverlay}>
        <View style={styles.livePlayCircle}>
          <MaterialCommunityIcons name="play" size={22} color="#FFFFFF" style={{ marginLeft: 3 }} />
        </View>
      </View>
      {resolvedDur ? (
        <View style={styles.videoCoverDuration}>
          <Text style={styles.videoCoverDurationText}>{resolvedDur}s</Text>
        </View>
      ) : null}
    </ScalePressable>
  );
}

function LiveCoverImage({ uri, palette }: { uri: string; palette: Palette }) {
  const [err, setErr] = useState(false);
  if (err) {
    return (
      <View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: palette.fill2, alignItems: 'center', justifyContent: 'center' },
        ]}
      >
        <MaterialCommunityIcons
          name="play-circle-outline"
          size={34}
          color={palette.labelTertiary}
        />
      </View>
    );
  }
  return (
    <NetworkImage
      source={{ uri }}
      style={styles.liveCardImg}
      resizeMode="cover"
      onError={() => setErr(true)}
      thumbnail={700}
    />
  );
}

function AudioMediaCard({
  media,
  mine = false,
  onPlay,
  onLongPress,
  onBeforePlay,
}: {
  media: RoomMedia;
  mine?: boolean;
  onPlay: () => void;
  onLongPress: () => void;
  onBeforePlay?: () => void;
}) {
  return (
    <VoiceMessageBar
      url={media.url}
      duration={Number(media.duration) || 0}
      onTint={mine}
      asrScene="room"
      onBeforePlay={onBeforePlay}
      onLongPress={onLongPress}
      onFallbackPlay={onPlay}
    />
  );
}

const USER_CARD_AVATAR_SIZE = 64;

const ROOM_AVATAR_SIZE = 40;

type RoomChatListScrollEvent =
  | NativeSyntheticEvent<NativeScrollEvent>
  | {
      readonly eventName?: string;
      readonly contentOffset?: { readonly y?: number };
      readonly contentSize?: { readonly height?: number };
      readonly layoutMeasurement?: { readonly height?: number };
    };

const QCHAT_POSITIVE_ID_RE = /^[1-9]\d{0,18}$/;

function isValidQChatIdPair(serverId: unknown, channelId: unknown): boolean {
  return (
    QCHAT_POSITIVE_ID_RE.test(String(serverId ?? '').trim()) &&
    QCHAT_POSITIVE_ID_RE.test(String(channelId ?? '').trim())
  );
}

function resolveRoomMessageRole(
  item: RoomMessageWire,
  room: Member,
  includeFans: boolean,
  currentUserId: string,
  memberIds?: Set<string>,
): 'mine' | 'idol' | 'fan' {
  const selfAcc = getQChatSelfAccount();
  return messageRole(item, room, includeFans, currentUserId, memberIds, selfAcc);
}

function isQChatMemberMessage(
  msg: RoomMessageWire,
  room: Member,
  memberIds: Set<string>,
  includeSelf = false,
  currentUserId = '',
): boolean {
  if (includeSelf && isSelfRoomMessage(msg, room, currentUserId, getQChatSelfAccount())) {
    return true;
  }
  const ownerIds = [room.id, room.userId, room.memberId, room.accId, room.account]
    .map((v) => String(v || '').trim())
    .filter((v) => v && v !== '0');
  const profile = senderProfile(msg, room);
  const senderId = String(profile.id || '').trim();
  if (senderId && ownerIds.includes(senderId)) return true;
  const extUser = extraInfo(msg)?.user;
  const roleId = Number(extUser?.roleId ?? (msg as WireRecord)?.roleId ?? 0) || 0;
  if (roleId > 1) return true;
  if (senderId && memberIds.has(senderId)) return true;
  return false;
}

interface RoomChatRowProps {
  row: ChatRow;
  room: Member;
  showFanMessages: boolean;
  currentUserId: string;
  selfAvatar: string;
  selfName: string;
  memberIdSet: Set<string>;
  token: string;
  palette: Palette;
  isMediaPlaying: boolean;
  highlightQuery: string;
  giftPriceVer: number;
  memberLookupRef: React.MutableRefObject<Map<string, Member>>;
  t: (key: string, vars?: Record<string, string | number>) => string;
  onOpenProfile: (opts: {
    id: string;
    name: string;
    avatar: string;
    member?: Member | null;
    userIds?: string[];
    missingIdMessage?: string;
  }) => void;
  onOpenActions: (
    item: RoomMessageWire,
    mine: boolean,
    senderName: string,
    media?: RoomMedia | null,
  ) => void;
  onPlayMedia: (media: RoomMedia) => void;
  onPreviewImage: (url: string) => void;
  onBeforePlayVoice?: () => void;
}

const RoomBubbleText = React.memo(function RoomBubbleText({
  text,
  qLower,
  mine,
  idol,
  labelColor,
  onTintColor,
  tintSoftColor,
  tintColor,
}: {
  text: string;
  qLower: string;
  mine: boolean;
  idol: boolean;
  labelColor: string;
  onTintColor: string;
  tintSoftColor: string;
  tintColor: string;
}) {
  const highlightStyle = useMemo(
    () => ({
      backgroundColor: mine ? 'rgba(255,255,255,0.28)' : tintSoftColor,
      color: mine ? onTintColor : tintColor,
      fontWeight: '700' as const,
    }),
    [mine, onTintColor, tintColor, tintSoftColor],
  );
  const textStyle = useMemo(
    () => [styles.msgBody, (mine || idol) && styles.msgBodyHighlight, { color: labelColor }],
    [mine, idol, labelColor],
  );
  return (
    <RichEmojiText
      text={text}
      style={textStyle}
      highlightQuery={qLower}
      highlightStyle={highlightStyle}
      emojiSize={20}
    />
  );
});

const RoomChatRow = React.memo(function RoomChatRow({
  row,
  room,
  showFanMessages,
  currentUserId,
  selfAvatar,
  selfName,
  memberIdSet,
  token,
  palette,
  isMediaPlaying,
  highlightQuery,
  giftPriceVer: _giftPriceVer,
  memberLookupRef,
  t,
  onOpenProfile,
  onOpenActions,
  onPlayMedia,
  onPreviewImage,
  onBeforePlayVoice,
}: RoomChatRowProps) {
  const item = row.item;
  if (!item) return <View />;

  const role = resolveRoomMessageRole(item, room, showFanMessages, currentUserId, memberIdSet);
  const mine = role === 'mine';
  const idol = role === 'idol';
  const msgProfile = senderProfile(item, room);
  const isRoomOwner = !mine && isIdolMessage(item, room, showFanMessages, msgProfile);

  const senderId = String(msgProfile.id || '').trim();
  const senderMember = senderId ? memberLookupRef.current.get(senderId) : undefined;
  const isMemberSender = !!senderMember || (Number(extraInfo(item)?.user?.roleId ?? 0) || 0) > 1;

  const profile = senderMember
    ? {
        id: senderMember.id,
        name: resolveMemberDisplayName(msgProfile.name, senderId, senderMember.ownerName),
        avatar: msgProfile.avatar || senderMember.avatar,
      }
    : isRoomOwner
      ? {
          id: room.id,
          name: resolveMemberDisplayName(msgProfile.name, senderId, shortName(room)),
          avatar: msgProfile.avatar || room.avatar,
        }
      : msgProfile;

  const tagSource: Member | undefined = senderMember || (isRoomOwner ? room : undefined);
  const teamLogo = String(tagSource?.teamLogo || '').trim();
  const media = roomMedia(item);
  const gift = roomGiftInfo(item);
  const payload = messagePayload(item);
  const extPayload = extraInfo(item);
  const rawGiftInfo: WireRecord | null = gift
    ? ((payload?.giftInfo ||
        payload?.giftReplyInfo?.giftInfo ||
        payload?.giftReplyInfo?.replyGiftInfo ||
        extPayload?.giftInfo ||
        (item as WireRecord)?.giftInfo ||
        (payload?.giftName || payload?.giftId || payload?.giftNum
          ? payload
          : null)) as WireRecord | null)
    : null;
  const giftCostLabel = (() => {
    if (!gift) return '';
    if (rawGiftInfo && isScoringGift(rawGiftInfo)) return '';
    const lookup = {
      giftId: rawGiftInfo?.giftId ?? rawGiftInfo?.id,
      id: rawGiftInfo?.id,
      giftName: rawGiftInfo?.giftName ?? gift.name,
      name: gift.name,
    };
    if (isScoringGift(lookup)) return '';
    if (gift.total) return gift.total;
    const unitCost = resolveGiftUnitCost(lookup);
    if (unitCost !== null && unitCost > 0) {
      return t('{count} 鸡腿', { count: unitCost * gift.num });
    }
    return '';
  })();
  const flipInfo = getRoomFlipInfo(payload, String(item?.msgType || item?.extMsgType || ''));
  const replyInfo =
    payload?.replyInfo ||
    payload?.giftReplyInfo ||
    payload?.reply ||
    payload?.replay ||
    payload?.replyGiftInfo ||
    extPayload?.replyInfo ||
    extPayload?.giftReplyInfo;
  const replyName = replyInfo?.replyName || '';
  const replyQuoted = humanizeRawMessageText(String(replyInfo?.replyText || ''));
  const msgTypeUpper = String(
    item?.msgType || item?.extMsgType || payload?.msgType || payload?.messageType || '',
  ).toUpperCase();
  const isGiftReply = Boolean(
    payload?.giftReplyInfo ||
    extPayload?.giftReplyInfo ||
    payload?.replay?.mReplyGiftInfo ||
    payload?.replyGiftInfo ||
    msgTypeUpper === 'GIFTREPLY' ||
    msgTypeUpper === 'AUDIO_GIFT_REPLY',
  );
  const body = messageText(item);
  let giftReplyText = '';
  if (gift) {
    const gr = (payload?.giftReplyInfo ||
      extPayload?.giftReplyInfo ||
      payload?.replay ||
      payload?.replyGiftInfo ||
      payload?.replyInfo ||
      {}) as WireRecord;

    const rawText =
      gr.text ||
      payload.text ||
      (typeof payload.body === 'string' && !payload.body.startsWith('{') ? payload.body : '');
    if (typeof rawText === 'string') giftReplyText = rawText.trim();
  }

  const flipAnswerRaw = firstTextFrom(
    [payload, item, body],
    ['answerContent', 'answer', 'answerText', 'replyContent'],
  );
  let flipAnswer = '';
  if (flipAnswerRaw) {
    try {
      const j = typeof flipAnswerRaw === 'string' ? JSON.parse(flipAnswerRaw) : flipAnswerRaw;
      flipAnswer =
        j && typeof j === 'object'
          ? String((j as WireRecord).text || (j as WireRecord).content || '')
          : String(flipAnswerRaw);
    } catch {
      flipAnswer = String(flipAnswerRaw);
    }
  }
  const baseText = flipInfo ? flipInfo.answerText : flipAnswer || body;
  const isMediaLabel = /^\[(语音|图片|视频|链接|直播)\]/.test(baseText);
  const looksLikeFile =
    (!media && /^https?:\/\//i.test(String(baseText || ''))) ||
    /\.(amr|mp3|m4a|aac|mp4|mov|jpg|jpeg|png|gif|webp)(\?|$)/i.test(String(baseText || ''));
  const bubbleText = gift
    ? giftReplyText
    : media
      ? !isMediaLabel
        ? baseText
        : ''
      : looksLikeFile
        ? ''
        : baseText;
  const mediaA11yLabel = media
    ? media.type === 'image'
      ? media.title === t('表情')
        ? t('表情')
        : t('图片')
      : media.type === 'video'
        ? t('视频')
        : media.title || t('播放')
    : '';

  const avatarMember: Member | null = senderMember || (isRoomOwner ? room : null);
  const extUser: WireRecord = extraInfo(item)?.user || payload?.user || {};
  const extUserId = String(extUser?.userId ?? extUser?.user_id ?? extUser?.id ?? '').trim();
  const ownAvatarUri = mine ? profile.avatar || selfAvatar : '';
  const syntheticSelfName = senderId ? t('用户 {id}', { id: senderId }) : '';
  const hasRealMsgName =
    Boolean((profile.name || '').trim()) &&
    profile.name !== t('未知用户') &&
    profile.name !== syntheticSelfName;
  const ownDisplayName = mine
    ? hasRealMsgName
      ? profile.name
      : selfName || t('我')
    : profile.name;
  const senderLabel = mine ? ownDisplayName : profile.name;
  const canOpenProfile = mine
    ? Boolean(senderId || extUserId || currentUserId)
    : !!avatarMember || !!senderId || !!extUserId;
  const senderFrameUrl = firstFrameFrom(extUser);
  const qLower = highlightQuery.trim().toLowerCase();

  return (
    <View
      style={[styles.chatRow, mine && styles.chatRowMine, !row.groupStart && styles.chatRowTight]}
    >
      {!mine ? (
        row.groupStart ? (
          <ScalePressable
            style={styles.avatarTouch}
            activeOpacity={0.8}
            disabled={!canOpenProfile}
            accessibilityLabel={t('头像')}
            onPress={() =>
              onOpenProfile({
                id: senderId,
                name: profile.name,
                avatar: profile.avatar,
                member: avatarMember,
                userIds: [extUserId],
              })
            }
          >
            <AvatarWithFrame
              avatarUri={profile.avatar ? thumbUrl(profile.avatar, AVATAR_THUMB_WIDTH) : ''}
              frameUri={senderFrameUrl}
              size={ROOM_AVATAR_SIZE}
              fallbackText={avatarInitial(profile.name)}
              fallbackColor={palette.tint}
              fallbackBg={palette.fill2}
            />
          </ScalePressable>
        ) : (
          <View style={styles.avatarPlaceholder} />
        )
      ) : null}
      <View style={[styles.msgBlock, mine && styles.msgBlockMine]}>
        {row.groupStart ? (
          <View style={[styles.msgMetaLine, mine && styles.msgMetaLineMine]}>
            <View style={[styles.msgSenderRow, mine && styles.msgSenderRowMine]}>
              {isRoomOwner ? (
                <MaterialCommunityIcons name="crown" size={11} color={palette.tint} />
              ) : null}
              <Text
                style={[
                  styles.msgSender,
                  {
                    color:
                      isRoomOwner || isMemberSender
                        ? palette.tint
                        : mine
                          ? palette.tint
                          : palette.labelSecondary,
                  },
                ]}
                numberOfLines={1}
              >
                {senderLabel}
              </Text>
              <UserDecorRow
                decor={{
                  isStar: isRoomOwner || isMemberSender,
                  roleId: isMemberSender ? 2 : Number(extUser?.roleId ?? extUser?.userRole ?? 0),
                  teamLogo: String(extUser?.teamLogo || teamLogo || ''),
                  pfUrl: String(extUser?.pfUrl || ''),
                  vip: !!extUser?.vip,
                  level: extUser?.level ?? extUser?.userLevel ?? extUser?.grade,
                }}
                size={11}
              />
            </View>
            <Text
              style={[
                styles.msgTime,
                mine && styles.msgTimeMine,
                { color: palette.labelSecondary },
              ]}
              allowFontScaling={false}
            >
              {formatTimestamp(getMessageTime(item)).slice(11, 16)}
            </Text>
          </View>
        ) : null}

        <GlassSurface
          role="chip"
          radius={18}
          frostedOnly
          onLongPress={() => onOpenActions(item, mine, (senderLabel || '').trim() || t('未知用户'))}
          tintColor={mine ? palette.tint : undefined}
          accessibilityLabel={mediaA11yLabel || undefined}
          style={[styles.msgBubble, { alignSelf: mine ? 'flex-end' : 'flex-start' }]}
        >
          {flipInfo ? (
            <RoomFlipQuestion
              question={flipInfo.question}
              questionId={flipInfo.questionId}
              answerId={flipInfo.answerId}
              token={token || ''}
              mine={mine}
              onOpenProfile={onOpenProfile}
            />
          ) : null}
          {replyName || replyQuoted ? (
            <View
              style={[
                styles.replyCard,
                {
                  backgroundColor: mine
                    ? 'rgba(255,255,255,0.18)'
                    : idol
                      ? palette.tintSoft
                      : palette.fill2,
                  borderLeftColor: mine ? 'rgba(255,255,255,0.85)' : palette.tint,
                },
              ]}
            >
              {replyName ? (
                <Text
                  style={[styles.replyName, { color: mine ? palette.onTint : palette.tint }]}
                  numberOfLines={1}
                >
                  {replyName}
                </Text>
              ) : null}
              {replyQuoted ? (
                <Text
                  style={[
                    styles.replyText,
                    { color: mine ? 'rgba(255,255,255,0.85)' : palette.labelSecondary },
                  ]}
                  numberOfLines={3}
                >
                  {replyQuoted}
                </Text>
              ) : null}
            </View>
          ) : null}
          {bubbleText ? (
            <RoomBubbleText
              text={bubbleText}
              qLower={qLower}
              mine={mine}
              idol={idol}
              labelColor={mine ? palette.onTint : idol ? palette.label : palette.labelSecondary}
              onTintColor={palette.onTint}
              tintSoftColor={palette.tintSoft}
              tintColor={palette.tint}
            />
          ) : null}
          {gift && !giftReplyText && !isGiftReply && !replyName && !replyQuoted ? (
            <View
              style={[
                styles.giftCard,
                { backgroundColor: palette.fill2, borderColor: palette.tintSoft },
              ]}
            >
              {gift.image ? (
                <NetworkImage
                  source={{ uri: gift.image }}
                  style={[styles.giftImage, { backgroundColor: palette.surfaceGlassStrong }]}
                  thumbnail={180}
                />
              ) : (
                <View style={[styles.giftImageFallback, { backgroundColor: palette.tint }]}>
                  <MaterialCommunityIcons name="gift" size={16} color={palette.onTint} />
                </View>
              )}
              <View style={styles.giftTextWrap}>
                <Text style={[styles.giftName, { color: palette.label }]} numberOfLines={1}>
                  {isRoomOwner ? t('感谢礼物') : t('送出礼物')}：{gift.name}
                </Text>
                <Text style={[styles.giftMeta, { color: palette.labelSecondary }]}>
                  {t('数量')} x{gift.num}
                  {giftCostLabel ? ` · ${giftCostLabel}` : ''}
                </Text>
              </View>
            </View>
          ) : null}
          {media ? (
            media.type === 'image' && media.url ? (
              <RoomImageBubble
                media={media}
                isSticker={media.title === t('表情')}
                hasTopSpacing={Boolean(bubbleText || replyName || replyQuoted)}
                onPress={() => onPreviewImage(media.url)}
                onLongPress={() =>
                  onOpenActions(item, mine, (profile.name || '').trim() || t('未知用户'), media)
                }
              />
            ) : media.type === 'live' && media.cover ? (
              <ScalePressable
                style={styles.liveCardWrap}
                onPress={() => onPlayMedia(media)}
                onLongPress={() =>
                  onOpenActions(item, mine, (profile.name || '').trim() || t('未知用户'), media)
                }
                activeOpacity={0.9}
                accessibilityLabel={media.title || t('播放')}
              >
                <LiveCoverImage uri={media.cover} palette={palette} />
                <View style={styles.liveCardOverlay}>
                  <View style={styles.livePlayCircle}>
                    <MaterialCommunityIcons
                      name="play"
                      size={22}
                      color="#FFFFFF"
                      style={{ marginLeft: 3 }}
                    />
                  </View>
                </View>
                <View style={styles.liveCardTitleBar}>
                  <Text style={styles.liveCardTitle} numberOfLines={1}>
                    {media.title}
                  </Text>
                </View>
              </ScalePressable>
            ) : media.type === 'video' && media.url ? (
              <VideoCoverCard
                media={media}
                onPress={() => onPlayMedia(media)}
                onLongPress={() =>
                  onOpenActions(item, mine, (profile.name || '').trim() || t('未知用户'), media)
                }
              />
            ) : media.type === 'audio' ? (
              <View style={bubbleText || replyName || replyQuoted ? { marginTop: 8 } : null}>
                <AudioMediaCard
                  media={media}
                  mine={mine}
                  onBeforePlay={onBeforePlayVoice}
                  onPlay={() => onPlayMedia(media)}
                  onLongPress={() =>
                    onOpenActions(item, mine, (profile.name || '').trim() || t('未知用户'), media)
                  }
                />
              </View>
            ) : (
              <ScalePressable
                style={[
                  styles.mediaCard,
                  {
                    backgroundColor: idol || mine ? palette.tint : palette.surfaceGlass,
                    borderColor: idol || mine ? 'rgba(255,255,255,0.38)' : palette.innerStroke,
                    borderWidth: StyleSheet.hairlineWidth,
                  },
                ]}
                activeOpacity={0.92}
                onLongPress={() =>
                  onOpenActions(item, mine, (profile.name || '').trim() || t('未知用户'), media)
                }
              >
                {media.cover ? (
                  <NetworkImage
                    source={{ uri: media.cover }}
                    style={styles.liveCover}
                    resizeMode="cover"
                    thumbnail={700}
                  />
                ) : null}
                <View style={styles.mediaMeta}>
                  <Text
                    style={[
                      styles.mediaIcon,
                      idol || mine ? { color: palette.onTint } : { color: palette.tint },
                    ]}
                  >
                    {t(mediaLabel(media.type))}
                  </Text>
                  {media.type !== 'video' && media.title ? (
                    <Text
                      style={[
                        styles.mediaTitle,
                        idol || mine ? { color: palette.onTint } : { color: palette.label },
                      ]}
                      numberOfLines={2}
                    >
                      {media.title}
                    </Text>
                  ) : null}
                  {media.duration ? (
                    <Text
                      style={[
                        styles.mediaDuration,
                        idol || mine
                          ? { color: palette.onTint }
                          : { color: palette.labelSecondary },
                      ]}
                    >
                      {media.duration}s
                    </Text>
                  ) : null}
                </View>
                <ScalePressable
                  style={[
                    styles.mediaPlayBtn,
                    {
                      backgroundColor: idol || mine ? 'rgba(255,255,255,0.22)' : palette.tint,
                      borderWidth: idol || mine ? StyleSheet.hairlineWidth : 0,
                      borderColor: idol || mine ? 'rgba(255,255,255,0.42)' : 'transparent',
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 4,
                    },
                  ]}
                  onPress={() => onPlayMedia(media)}
                  activeOpacity={0.85}
                >
                  <MaterialCommunityIcons
                    name={media.type === 'link' ? 'open-in-new' : isMediaPlaying ? 'pause' : 'play'}
                    size={14}
                    color={palette.onTint}
                  />
                  <Text style={[styles.mediaPlayText, { color: palette.onTint }]}>
                    {media.type === 'link'
                      ? t('打开')
                      : isMediaPlaying
                        ? t('暂停')
                        : media.duration
                          ? `${media.duration}s`
                          : t('播放')}
                  </Text>
                </ScalePressable>
              </ScalePressable>
            )
          ) : !bubbleText && !gift ? (
            <Text
              style={[
                styles.msgBody,
                (idol || mine) && styles.msgBodyHighlight,
                mine ? { color: palette.onTint } : { color: palette.labelSecondary },
              ]}
            >
              {t('[空消息]')}
            </Text>
          ) : null}
          {media?.url && isMediaPlaying && media.type === 'link' ? (
            <ScalePressable
              style={styles.openLinkBtn}
              onPress={() => Linking.openURL(media.url).catch(() => {})}
              activeOpacity={0.85}
            >
              <Text
                style={[styles.openLinkText, { color: mine ? palette.onTint : palette.tint }]}
                numberOfLines={1}
              >
                {media.url}
              </Text>
            </ScalePressable>
          ) : null}
        </GlassSurface>
      </View>
      {mine ? (
        row.groupStart ? (
          <ScalePressable
            style={styles.avatarTouchMine}
            activeOpacity={0.8}
            disabled={!canOpenProfile}
            accessibilityLabel={t('头像')}
            onPress={() =>
              onOpenProfile({
                id: senderId || currentUserId,
                name: ownDisplayName,
                avatar: ownAvatarUri,
                userIds: [extUserId, currentUserId].filter(Boolean),
              })
            }
          >
            <AvatarWithFrame
              avatarUri={ownAvatarUri ? thumbUrl(ownAvatarUri, AVATAR_THUMB_WIDTH) : ''}
              frameUri={senderFrameUrl}
              size={ROOM_AVATAR_SIZE}
              fallbackText={avatarInitial(ownDisplayName)}
              fallbackColor={palette.tint}
              fallbackBg={palette.fill2}
            />
          </ScalePressable>
        ) : (
          <View style={styles.avatarPlaceholderMine} />
        )
      ) : null}
    </View>
  );
});

const ROOM_CHAT_THEME = { colors: { background: 'transparent' } } as const;
const ROOM_CHAT_USER = { _id: 'SELF' } as const;
const ROOM_CHAT_MESSAGES_CONTAINER_STYLE = { backgroundColor: 'transparent' } as const;
const ROOM_CHAT_NO_INPUT_TOOLBAR = () => null;
const ROOM_CHAT_NOOP_SEND = () => {};

const RoomChatListPane = React.memo(function RoomChatListPane({
  messages,
  listRef,
  listProps,
  renderMessage,
  renderDay,
  loadEarlierProps,
  showJumpBtn,
  pendingCount,
  onJumpOut,
  emptyOverlay,
  loading = false,
  palette,
  t,
}: {
  messages: RoomChatIM[];
  listRef: React.RefObject<any>;
  listProps: any;
  renderMessage: (props: { currentMessage?: { __row?: ChatRow } }) => React.ReactElement | null;
  renderDay: (props: {
    date?: Date | number | string;
    createdAt?: Date | number | string;
  }) => React.ReactElement | null;
  loadEarlierProps: any;
  showJumpBtn: boolean;
  pendingCount: number;
  onJumpOut: () => void;
  emptyOverlay?: React.ReactNode;
  loading?: boolean;
  palette: Palette;
  t: (k: string, p?: any) => string;
}) {
  return (
    <View style={{ flex: 1, overflow: 'hidden' }}>
      <Chat
        messages={messages}
        theme={ROOM_CHAT_THEME as any}
        darkTheme={ROOM_CHAT_THEME as any}
        messagesContainerStyle={ROOM_CHAT_MESSAGES_CONTAINER_STYLE as any}
        isScrollToBottomEnabled={false}
        messagesContainerRef={listRef}
        listProps={listProps}
        locale="zh"
        renderMessage={renderMessage as any}
        renderDay={renderDay}
        isDayAnimationEnabled={false}
        user={ROOM_CHAT_USER as any}
        onSend={ROOM_CHAT_NOOP_SEND}
        renderInputToolbar={ROOM_CHAT_NO_INPUT_TOOLBAR}
        loadEarlierMessagesProps={loadEarlierProps}
      />
      {loading && messages.length === 0 ? (
        <FadeInView
          duration={180}
          distance={4}
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFillObject,
            { alignItems: 'center', justifyContent: 'center' },
          ]}
        >
          <CenterSpinner text={t('加载中…')} />
        </FadeInView>
      ) : null}
      {emptyOverlay}

      {showJumpBtn ? (
        <ScalePressable
          onPress={() => {
            hapticSelection();
            onJumpOut();
          }}
          pressedScale={0.92}
          activeOpacity={0.9}
          hitSlop={{ top: 12, bottom: 12, left: 16, right: 16 }}
          style={[
            styles.roomJumpBtn,
            {
              backgroundColor: palette.surfaceGlassStrong,
              borderColor: palette.hairline,
            },
          ]}
        >
          <MaterialCommunityIcons name="chevron-down" size={15} color={palette.tint} />
          <Text style={[styles.roomJumpText, { color: palette.tint }]}>
            {pendingCount > 0 ? t('{count} 条新消息', { count: pendingCount }) : t('回到底部')}
          </Text>
        </ScalePressable>
      ) : null}
    </View>
  );
});

const RoomComposerBar = React.memo(function RoomComposerBar({
  resetKey,
  inputRef,
  replyTarget,
  onClearReply,
  sendHint,
  onClearSendHint,
  sending,
  onSendText,
  onSendSticker,
  onOpenGift,
  channelId,
  memberId,
  roomKeyboardHeight,
  bottomInset,
  stickerBottomInset,
  resolvedTheme,
  palette,
  t,
}: {
  resetKey: string;
  inputRef: React.RefObject<TextInput | null>;
  replyTarget: { replyMessageId: string; replyName: string; replyText: string } | null;
  onClearReply: () => void;
  sendHint: string;
  onClearSendHint: () => void;
  sending: boolean;
  onSendText: (text: string) => Promise<boolean>;
  onSendSticker: (sticker: RoomSticker) => Promise<void>;
  onOpenGift: () => void;
  channelId: string;
  memberId: string;
  roomKeyboardHeight: number;
  bottomInset: number;
  stickerBottomInset: number;
  resolvedTheme: string;
  palette: Palette;
  t: (k: string, p?: any) => string;
}) {
  const [draft, setDraft] = useState('');
  const [stickerOpen, setStickerOpen] = useState(false);

  useEffect(() => {
    setDraft('');
    setStickerOpen(false);
  }, [resetKey]);

  const handleSubmit = useCallback(async () => {
    const ok = await onSendText(draft);
    if (ok) setDraft('');
  }, [draft, onSendText]);

  const trimmed = draft.trim();
  return (
    <>
      {replyTarget ? (
        <View style={[styles.replyBar, { borderLeftColor: palette.tint }]}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[styles.replyBarName, { color: palette.tint }]} numberOfLines={1}>
              {t('回复 {name}', { name: replyTarget.replyName })}
            </Text>
            <Text
              style={[styles.replyBarText, { color: palette.labelSecondary }]}
              numberOfLines={1}
            >
              {replyTarget.replyText}
            </Text>
          </View>
          <ScalePressable onPress={onClearReply} hitSlop={10}>
            <MaterialCommunityIcons name="close" size={18} color={palette.labelTertiary} />
          </ScalePressable>
        </View>
      ) : null}
      {sendHint ? (
        <Text style={[styles.roomSendHint, { color: palette.tint }]} numberOfLines={2}>
          {sendHint}
        </Text>
      ) : null}
      <GlassSurface
        role="bar"
        radius={25}
        frostedOnly
        tintColor={resolvedTheme === 'dark' ? 'rgba(24,24,30,0.84)' : 'rgba(244,245,251,0.88)'}
        style={[
          styles.roomInputBar,
          {
            backgroundColor: 'transparent',
            borderColor:
              resolvedTheme === 'dark' ? 'rgba(255,255,255,0.14)' : 'rgba(18,22,36,0.08)',
            borderWidth: StyleSheet.hairlineWidth,
            marginBottom: stickerOpen || roomKeyboardHeight ? 8 : bottomInset,
          },
        ]}
      >
        <ScalePressable
          onPress={() => {
            hapticSelection();
            onOpenGift();
          }}
          activeOpacity={0.85}
          style={[styles.roomGiftBtn, { backgroundColor: palette.tintSoft }]}
          accessibilityLabel={t('礼物')}
        >
          <MaterialCommunityIcons name="gift-outline" size={20} color={palette.tint} />
        </ScalePressable>
        <TextInput
          ref={inputRef}
          style={[styles.roomInput, { color: palette.label }]}
          value={draft}
          onChangeText={(next) => {
            setDraft(next);
            if (sendHint) onClearSendHint();
          }}
          onFocus={() => setStickerOpen(false)}
          placeholder={t('说点什么…')}
          placeholderTextColor={palette.labelTertiary}
          maxLength={200}
          returnKeyType="send"
          onSubmitEditing={() => void handleSubmit()}
        />
        <ScalePressable
          onPress={() => {
            hapticSelection();
            Keyboard.dismiss();
            setStickerOpen((open) => !open);
          }}
          style={styles.roomEmojiBtn}
          accessibilityLabel={t('表情包')}
        >
          <MaterialCommunityIcons name="emoticon-outline" size={21} color={palette.tint} />
        </ScalePressable>
        <ScalePressable
          onPress={() => {
            hapticSelection();
            void handleSubmit();
          }}
          disabled={sending || !trimmed}
          activeOpacity={0.85}
          style={[styles.roomSendBtn, { backgroundColor: trimmed ? palette.tint : palette.fill3 }]}
        >
          <Text
            style={[
              styles.roomSendBtnText,
              { color: trimmed ? palette.onTint : palette.labelTertiary },
            ]}
          >
            {sending ? '··' : t('发送')}
          </Text>
        </ScalePressable>
      </GlassSurface>
      {stickerOpen ? (
        <View style={{ paddingBottom: stickerBottomInset }}>
          <RoomStickerPanel
            channelId={channelId}
            ownerId={memberId}
            disabled={sending}
            onEmoji={(tag) => setDraft((d) => (d + tag).slice(0, 200))}
            onSticker={onSendSticker}
          />
        </View>
      ) : null}
    </>
  );
});

const RoomBatchAsrBanner = React.memo(function RoomBatchAsrBanner({
  activeChannelId,
  resolvedTheme,
  palette,
  t,
  showToast,
}: {
  activeChannelId: string;
  resolvedTheme: 'light' | 'dark';
  palette: ReturnType<typeof usePalette>;
  t: (key: string, params?: Record<string, string | number>) => string;
  showToast: (msg: string) => void;
}) {
  const running = useVoiceAsrBatchStore((s) => s.running);
  const roomId = useVoiceAsrBatchStore((s) => s.roomId);
  const done = useVoiceAsrBatchStore((s) => s.done);
  const total = useVoiceAsrBatchStore((s) => s.total);
  if (!running || !roomId || roomId !== activeChannelId) return null;
  return (
    <View
      style={[
        styles.batchAsrBanner,
        {
          backgroundColor:
            resolvedTheme === 'dark' ? 'rgba(28,28,34,0.88)' : 'rgba(255,255,255,0.92)',
          borderColor: palette.tint,
        },
      ]}
    >
      <ActivityIndicator size="small" color={palette.tint} />
      <Text style={[styles.batchAsrBannerText, { color: palette.label }]} numberOfLines={1}>
        {t('正在批量转写语音 {done}/{total}', {
          done,
          total,
        })}
      </Text>
      <ScalePressable
        pressedScale={0.94}
        onPress={() => {
          cancelBatchTranscribe();
          showToast(t('正在停止批量转写…'));
        }}
        style={[styles.batchAsrStopBtn, { backgroundColor: palette.tintSoft }]}
      >
        <Text style={[styles.batchAsrStopText, { color: palette.tint }]}>{t('停止')}</Text>
      </ScalePressable>
    </View>
  );
});

export default function FollowedRoomsScreen() {
  const { navMode, ...insets } = useSystemInsets();
  const palette = usePalette();
  const { reduceMotion } = useAccessibilityPrefs();
  const reduceMotionRef = useRef(reduceMotion);
  reduceMotionRef.current = reduceMotion;

  const blurTarget = useBlurTarget();
  const resolvedTheme = useResolvedTheme();
  const { t } = useI18n();
  const token = useSettingsStore((state) => state.settings.p48Token);
  const showRoomListTime = useSettingsStore(
    (state) => state.settings.yaya_room_list_time !== false,
  );
  const smallRoomQuestionEnabled = useSettingsStore(
    (state) => state.settings.yaya_small_room_question_enabled === true,
  );
  const smallRoomQuestionEnabledRef = useRef(smallRoomQuestionEnabled);
  smallRoomQuestionEnabledRef.current = smallRoomQuestionEnabled;
  const [giftPriceVer, setGiftPriceVer] = useState(0);
  useEffect(() => subscribeGiftPriceCatalog(() => setGiftPriceVer((v) => v + 1)), []);
  const qchatHistoryCursorRef = useRef<{
    channelId: string;
    includeFans: boolean;
    time: number;
    excludeMsgId?: string;
    active: boolean;
  } | null>(null);
  const roomCacheLimitMb = useSettingsStore((state) =>
    Number(state.settings.yaya_room_cache_limit_mb ?? 50),
  );
  const roomCacheLimitRef = useRef(roomCacheLimitMb);
  roomCacheLimitRef.current = roomCacheLimitMb;
  const sendBubbleId = useSettingsStore((state) => state.settings.yaya_send_bubble_id);
  const setDockHidden = useUiStore((state) => state.setTabBarHidden);
  const setTabBarHidden = useCallback(
    (hidden: boolean) => setDockHidden(hidden, 'Rooms'),
    [setDockHidden],
  );
  const showToast = useUiStore((state) => state.showToast);
  const setScreenBackdrop = useUiStore((state) => state.setScreenBackdrop);
  const navigation = useNavigation<StackNavigationProp<RootStackParamList>>();
  const roomBackdropAppliedRef = useRef(false);
  const roomOrientationTouchedRef = useRef(false);
  const members = useMemberStore((state) => state.members);

  const memberIdSet = useMemo(() => buildMemberIdSet(members), [members]);

  const memberLookupMap = useMemo(() => {
    const map = new Map<string, Member>();
    for (const item of members) {
      for (const rawId of [item?.id, item?.userId, item?.memberId, item?.account, item?.accId]) {
        const key = String(rawId ?? '').trim();
        if (key && key !== '0' && !map.has(key)) map.set(key, item);
      }
    }
    return map;
  }, [members]);
  const memberLookupRef = useRef(memberLookupMap);
  memberLookupRef.current = memberLookupMap;
  const channelMemberMap = useMemo(() => {
    const map = new Map<string, Member>();
    for (const m of members) {
      const ch = String(m.channelId || '');
      if (ch && !map.has(ch)) map.set(ch, m);
      const yk = String(m.yklzId || '');
      if (yk && !map.has(yk)) map.set(yk, m);
    }
    return map;
  }, [members]);
  const channelMemberRef = useRef(channelMemberMap);
  channelMemberRef.current = channelMemberMap;
  const lastRoomsLoadedAtRef = useRef(0);
  const smallRoomProbedRef = useRef<Set<string>>(new Set());
  const inaccessibleSmallChannelsRef = useRef<Set<string>>(new Set());
  const roomMetaRevalidatedRef = useRef<Set<string>>(new Set());
  const onMicStartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const roomEnterRafRef = useRef<number | null>(null);
  const roomEnterPendingRef = useRef(false);
  const closeSeqRef = useRef(0);
  const sendFollowupTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const clearSendFollowupTimers = useCallback(() => {
    for (const timer of sendFollowupTimersRef.current) {
      clearTimeout(timer);
    }
    sendFollowupTimersRef.current = [];
  }, []);
  const scheduleSendFollowupRefresh = useCallback(
    (expectedChannelId: string) => {
      clearSendFollowupTimers();
      for (const delay of [500, 1500]) {
        const timer = setTimeout(() => {
          sendFollowupTimersRef.current = sendFollowupTimersRef.current.filter((t) => t !== timer);
          if (activeRoomRef.current.channelId !== expectedChannelId) return;
          refreshRoomMessagesRef.current?.();
        }, delay);
        sendFollowupTimersRef.current.push(timer);
      }
    },
    [clearSendFollowupTimers],
  );
  useEffect(
    () => () => {
      if (onMicStartTimerRef.current) {
        clearTimeout(onMicStartTimerRef.current);
        onMicStartTimerRef.current = null;
      }
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      clearSendFollowupTimers();
      if (roomEnterRafRef.current !== null) {
        cancelAnimationFrame(roomEnterRafRef.current);
        roomEnterRafRef.current = null;
      }
    },
    [clearSendFollowupTimers],
  );
  const [selectedRoom, setSelectedRoom] = useState<Member | null>(null);
  const selectedRoomRef = useRef<Member | null>(null);
  selectedRoomRef.current = selectedRoom;
  useEffect(() => {
    setSelectedRoom((prev) => {
      if (!prev) return prev;
      const latest = memberLookupMap.get(String(prev.id || '').trim());
      if (!latest) return prev;
      const nextCid =
        latest.channelId && latest.channelId !== '0' ? latest.channelId : prev.channelId;
      const nextYkid = latest.yklzId && latest.yklzId !== '0' ? latest.yklzId : prev.yklzId;
      const nextSid = latest.serverId && latest.serverId !== '0' ? latest.serverId : prev.serverId;
      if (
        String(nextCid || '') === String(prev.channelId || '') &&
        String(nextYkid || '') === String(prev.yklzId || '') &&
        String(nextSid || '') === String(prev.serverId || '')
      ) {
        return prev;
      }
      return { ...prev, channelId: nextCid, yklzId: nextYkid, serverId: nextSid };
    });
  }, [memberLookupMap]);
  const isRoomsFocusedRef = useRef(navigation.isFocused());
  const onMicDirtyRef = useRef(false);
  const roomTimeDirtyRef = useRef(false);
  const pendingQChatByChannelRef = useRef<Map<string, RoomMessageWire>>(new Map());
  const activeRoomKey = selectedRoom ? String(selectedRoom.id || selectedRoom.userId || '') : '';
  const hasActiveRoomOnMic = useOnMicStore((state) =>
    activeRoomKey ? Boolean(state.onMic[activeRoomKey]) : false,
  );
  const [onMicState, setOnMicState] = useState<Record<string, OnMicEntry>>(
    () => useOnMicStore.getState().onMic,
  );
  const [voiceRoomsState, setVoiceRoomsState] = useState<Record<string, boolean>>(
    () => useOnMicStore.getState().voiceRooms,
  );
  const onMicMap = selectedRoom ? EMPTY_ONMIC : onMicState;
  const voiceRooms = selectedRoom ? EMPTY_VOICEROOMS : voiceRoomsState;
  const [followed, setFollowed] = useState<FollowedRoom[]>([]);
  const followedRef = useRef<FollowedRoom[]>([]);
  followedRef.current = followed;
  const followedChannelOwnerMap = useMemo(() => {
    const map = new Map<string, Member>();
    for (const entry of followed) {
      if (!entry.member) continue;
      const bigCid = String(entry.member.channelId || '').trim();
      const smallCid = String(entry.member.yklzId || '').trim();
      if (bigCid) map.set(bigCid, entry.member);
      if (smallCid && smallCid !== '0') map.set(smallCid, entry.member);
    }
    return map;
  }, [followed]);
  const followedChannelOwnerMapRef = useRef(followedChannelOwnerMap);
  followedChannelOwnerMapRef.current = followedChannelOwnerMap;
  const [followedLoading, setFollowedLoading] = useState(false);
  const [listRefreshing, setListRefreshing] = useState(false);

  const [liveNow, setLiveNow] = useState<{ ids: Set<string>; names: Set<string> }>({
    ids: new Set(),
    names: new Set(),
  });

  const liveNowRef = useRef<{ ids: Set<string>; names: Set<string> }>({
    ids: new Set(),
    names: new Set(),
  });
  liveNowRef.current = liveNow;
  const liveEmptyTicksRef = useRef(0);
  const discoveredLives = useDiscoveredLivesStore((s) => s.items);
  const effectiveLiveNow = useMemo(() => {
    if (!discoveredLives.length) return liveNow;
    const ids = new Set(liveNow.ids);
    const names = new Set(liveNow.names);
    for (const it of discoveredLives) {
      if (it.userId) ids.add(String(it.userId));
      const nick = String(it.nickname || '')
        .replace(/^(SNH48|GNZ48|BEJ48|CKG48|CGT48)-/i, '')
        .trim()
        .toLowerCase();
      if (nick) names.add(nick);
    }
    return { ids, names };
  }, [liveNow, discoveredLives]);
  const [pinned, setPinned] = useState<string[]>([]);

  const pinnedRef = useRef<string[]>([]);
  const pinnedDirtyRef = useRef(false);
  const pinnedWriteRef = useRef<Promise<void>>(Promise.resolve());
  const [roomClosing, setRoomClosing] = useState(false);
  const roomClosingRef = useRef(false);

  const roomEnter = useSharedValue(0);
  const roomEnterStyle = useAnimatedStyle(() => ({
    opacity: roomEnter.value,
  }));
  useEffect(() => {
    if (!selectedRoom || !roomEnterPendingRef.current) return;
    roomEnterPendingRef.current = false;
    if (roomEnterRafRef.current !== null) cancelAnimationFrame(roomEnterRafRef.current);
    if (reduceMotion) {
      roomEnter.value = 1;
      return;
    }
    roomEnterRafRef.current = requestAnimationFrame(() => {
      roomEnterRafRef.current = null;
      if (!roomClosingRef.current) {
        roomEnter.value = withTiming(1, {
          duration: 160,
          easing: Easing.bezier(0.22, 1, 0.36, 1),
        });
      }
    });
  }, [selectedRoom, roomEnter, reduceMotion]);
  const [roomMessages, setRoomMessages] = useState<RoomMessage[]>([]);

  const roomMessagesCache = useRef<
    Record<
      string,
      {
        messages: RoomMessage[];
        nextTime: number;
        hasMore: boolean;
        contiguousNewestMs?: number;
      }
    >
  >({});
  const contiguousSyncedNewestRef = useRef<Record<string, number>>({});
  const lastPersistedCacheSigRef = useRef<Record<string, string>>({});
  const roomMessagesChannelRef = useRef<string>('');

  const deletedRoomMsgIdsRef = useRef<Set<string>>(new Set());
  const rememberDeletedMsgIds = useCallback((ids: string[]) => {
    if (!ids.length) return;
    const store = deletedRoomMsgIdsRef.current;
    for (let i = 0; i < ids.length; i += 1) {
      const id = String(ids[i] || '').trim();
      if (!id) continue;
      if (store.has(id)) store.delete(id);
      store.add(id);
    }
    while (store.size > 300) {
      const oldest = store.values().next().value;
      if (!oldest) break;
      store.delete(oldest);
    }
  }, []);

  const roomMessagesRef = useRef<RoomMessage[]>([]);
  roomMessagesRef.current = roomMessages;

  const lastRoomPushAtRef = useRef(0);

  const roomPushCountRef = useRef(0);

  const roomKeyboardHeight = useKeyboardHeight(Boolean(selectedRoom));
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false);
  loadingRef.current = loading;

  const [roomLoadedOnce, setRoomLoadedOnce] = useState(false);

  const [followedError, setFollowedError] = useState('');
  const [roomMsgError, setRoomMsgError] = useState('');
  const [roomGate, setRoomGate] = useState<Exclude<RoomGateInfo, { kind: 'open' }> | null>(null);
  const roomGateRef = useRef<Exclude<RoomGateInfo, { kind: 'open' }> | null>(null);
  roomGateRef.current = roomGate;
  const [roomGateAnswer, setRoomGateAnswer] = useState('');
  const [roomGateSubmitting, setRoomGateSubmitting] = useState(false);
  const [roomGateError, setRoomGateError] = useState('');
  const smallMissingRetriedRef = useRef<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [memberBrowseOpen, setMemberBrowseOpen] = useState(false);
  const [dbScope, setDbScope] = useState<MemberCatalogScope>('in');
  const [dbGroup, setDbGroup] = useState<string>('ALL');
  const [dbTeam, setDbTeam] = useState<string>('ALL');
  const [dbQuery, setDbQuery] = useState('');
  const [dbUnfollowedOnly, setDbUnfollowedOnly] = useState(false);
  const [dbSyncing, setDbSyncing] = useState(false);
  const dbSyncingRef = useRef(false);
  const roomTimeCacheRef = useRef<Record<string, RoomLastTimeEntry>>({});
  const [roomTimeCacheVer, setRoomTimeCacheVer] = useState(0);
  const [roomTimeCacheLoaded, setRoomTimeCacheLoaded] = useState(false);
  const roomTimePersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const roomTimeVerFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hydratedPreviewKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let alive = true;
    AsyncStorage.getItem(ROOM_LAST_TIME_CACHE_KEY)
      .then((raw) => {
        if (!alive || !raw) return;
        const parsed = JSON.parse(raw) as Record<string, RoomLastTimeEntry>;
        if (!parsed || typeof parsed !== 'object') return;
        const merged: Record<string, RoomLastTimeEntry> = { ...roomTimeCacheRef.current };
        for (const [cid, entry] of Object.entries(parsed)) {
          if (!cid || !entry || typeof entry.timeMs !== 'number') continue;
          if (entry.timeMs < MIN_VALID_ROOM_TIME_MS) continue;
          if (!merged[cid] || entry.timeMs >= merged[cid].timeMs) {
            merged[cid] = {
              timeMs: entry.timeMs,
              ...(entry.preview ? { preview: String(entry.preview) } : {}),
            };
          }
        }
        roomTimeCacheRef.current = merged;
        setRoomTimeCacheVer((v) => v + 1);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setRoomTimeCacheLoaded(true);
      });
    return () => {
      alive = false;
      if (roomTimePersistTimerRef.current) {
        clearTimeout(roomTimePersistTimerRef.current);
        roomTimePersistTimerRef.current = null;
      }
      if (roomTimeVerFlushTimerRef.current) {
        clearTimeout(roomTimeVerFlushTimerRef.current);
        roomTimeVerFlushTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    let focusSyncTimer: ReturnType<typeof setTimeout> | null = null;
    const syncFromStore = () => {
      onMicDirtyRef.current = false;
      const st = useOnMicStore.getState();
      setOnMicState(st.onMic);
      setVoiceRoomsState(st.voiceRooms);
    };
    const offStore = useOnMicStore.subscribe((state, prev) => {
      if (state.onMic === prev.onMic && state.voiceRooms === prev.voiceRooms) return;
      if (!isRoomsFocusedRef.current || selectedRoomRef.current) {
        onMicDirtyRef.current = true;
        return;
      }
      onMicDirtyRef.current = false;
      setOnMicState(state.onMic);
      setVoiceRoomsState(state.voiceRooms);
    });
    const offFocus = navigation.addListener('focus', () => {
      isRoomsFocusedRef.current = true;
      if (focusSyncTimer) clearTimeout(focusSyncTimer);
      focusSyncTimer = setTimeout(() => {
        focusSyncTimer = null;
        if (!isRoomsFocusedRef.current) return;
        startTransition(() => {
          if (onMicDirtyRef.current) syncFromStore();
          if (roomTimeDirtyRef.current) {
            roomTimeDirtyRef.current = false;
            setRoomTimeCacheVer((v) => v + 1);
          }
          if (pendingQChatByChannelRef.current.size > 0) {
            const batch = new Map(pendingQChatByChannelRef.current);
            pendingQChatByChannelRef.current.clear();
            setFollowed((prev) => {
              let changed = false;
              const next = prev.map((entry) => {
                const bigCid = String(entry.member?.channelId || '').trim();
                const smallCid = String(entry.member?.yklzId || '').trim();
                const rawBigMsg = bigCid ? batch.get(bigCid) : undefined;
                const rawSmallMsg = smallCid ? batch.get(smallCid) : undefined;
                const bigMsg =
                  rawBigMsg &&
                  (!entry.lastMessage ||
                    getMessageTime(rawBigMsg) >= getMessageTime(entry.lastMessage))
                    ? rawBigMsg
                    : undefined;
                const smallMsg =
                  rawSmallMsg &&
                  (!entry.lastSmallMessage ||
                    getMessageTime(rawSmallMsg) >= getMessageTime(entry.lastSmallMessage))
                    ? rawSmallMsg
                    : undefined;
                if (!bigMsg && !smallMsg) return entry;
                changed = true;
                return {
                  ...entry,
                  ...(bigMsg ? { lastMessage: bigMsg as unknown as RoomMessageWire } : null),
                  ...(smallMsg
                    ? { lastSmallMessage: smallMsg as unknown as RoomMessageWire }
                    : null),
                };
              });
              return changed ? next : prev;
            });
          }
        });
      }, 120);
    });
    const offBlur = navigation.addListener('blur', () => {
      isRoomsFocusedRef.current = false;
      if (focusSyncTimer) {
        clearTimeout(focusSyncTimer);
        focusSyncTimer = null;
      }
    });
    return () => {
      if (focusSyncTimer) clearTimeout(focusSyncTimer);
      offStore();
      offFocus();
      offBlur();
    };
  }, [navigation]);

  useEffect(() => {
    if (selectedRoom || !onMicDirtyRef.current || !isRoomsFocusedRef.current) return;
    onMicDirtyRef.current = false;
    const st = useOnMicStore.getState();
    startTransition(() => {
      setOnMicState(st.onMic);
      setVoiceRoomsState(st.voiceRooms);
    });
  }, [selectedRoom]);

  const recordRoomPreviewTime = useCallback(
    (channelId: string | number | undefined, timeMs: number, preview?: string) => {
      const cid = String(channelId || '').trim();
      if (!cid || cid === '0') return;
      if (!Number.isFinite(timeMs) || timeMs < MIN_VALID_ROOM_TIME_MS) return;
      const cleanPreview = preview ? String(preview).trim() : undefined;
      const prev = roomTimeCacheRef.current[cid];
      if (prev && prev.timeMs === timeMs && (!cleanPreview || prev.preview === cleanPreview)) {
        return;
      }
      const next: Record<string, RoomLastTimeEntry> = {
        ...roomTimeCacheRef.current,
        [cid]: {
          timeMs:
            prev &&
            prev.timeMs > timeMs &&
            (!cleanPreview || !prev.preview || prev.preview === cleanPreview)
              ? prev.timeMs
              : timeMs,
          ...(cleanPreview || prev?.preview ? { preview: cleanPreview || prev?.preview } : {}),
        },
      };
      const keys = Object.keys(next);
      if (keys.length > MAX_ROOM_TIME_CACHE_ENTRIES) {
        keys.sort((a, b) => (next[b]?.timeMs || 0) - (next[a]?.timeMs || 0));
        const trimmed: Record<string, RoomLastTimeEntry> = {};
        for (const k of keys.slice(0, MAX_ROOM_TIME_CACHE_ENTRIES)) {
          trimmed[k] = next[k];
        }
        roomTimeCacheRef.current = trimmed;
      } else {
        roomTimeCacheRef.current = next;
      }

      if (!isRoomsFocusedRef.current || selectedRoomRef.current) {
        roomTimeDirtyRef.current = true;
      } else if (!roomTimeVerFlushTimerRef.current) {
        roomTimeVerFlushTimerRef.current = setTimeout(() => {
          roomTimeVerFlushTimerRef.current = null;
          setRoomTimeCacheVer((v) => v + 1);
        }, ROOM_TIME_VER_FLUSH_MS);
      }
      if (roomTimePersistTimerRef.current) clearTimeout(roomTimePersistTimerRef.current);
      roomTimePersistTimerRef.current = setTimeout(() => {
        roomTimePersistTimerRef.current = null;
        AsyncStorage.setItem(
          ROOM_LAST_TIME_CACHE_KEY,
          JSON.stringify(roomTimeCacheRef.current),
        ).catch(() => {});
      }, 600);
    },
    [],
  );

  const recordPreviewTimesFromList = useCallback(
    (items: FollowedRoom[]) => {
      for (const item of items) {
        const bigCid = String(item.member?.channelId || '');
        if (bigCid && item.lastMessage) {
          const ms = getMessageTime(item.lastMessage);
          if (ms > 0) recordRoomPreviewTime(bigCid, ms, messagePreviewText(item.lastMessage));
        }
        const smallCid = String(item.member?.yklzId || '');
        if (smallCid && smallCid !== '0' && item.lastSmallMessage) {
          const ms = getMessageTime(item.lastSmallMessage);
          if (ms > 0)
            recordRoomPreviewTime(smallCid, ms, messagePreviewText(item.lastSmallMessage));
        }
      }
    },
    [recordRoomPreviewTime],
  );
  const [roomFilter, setRoomFilter] = useState<RoomListFilter>('all');
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const roomsFollowedListRef = useRef<any>(null);
  const memberDbListRef = useRef<any>(null);
  const roomsScrollToTopRef = useRef<{
    scrollToOffset: (options: { offset: number; animated?: boolean }) => void;
  }>({
    scrollToOffset: (options) => {
      if (!selectedRoomRef.current) {
        roomsFollowedListRef.current?.scrollToOffset?.(options);
      }
    },
  });
  useScrollToTop(roomsScrollToTopRef);
  const [groupsModalState, setGroupsModalState] = useState<{
    visible: boolean;
    memberId?: string;
    memberName?: string;
    memberAliasIds?: string[];
  }>({ visible: false });
  const [starredOpen, setStarredOpen] = useState(false);
  const roomGroups = useRoomGroupsStore((s) => s.groups);
  const realtimePushEnabled = useSettingsStore((s) =>
    Boolean(s.settings.yaya_realtime_push_enabled),
  );
  const realtimePushRoom = useSettingsStore((s) => Boolean(s.settings.yaya_realtime_push_room));
  const realtimePushRoomIds = useSettingsStore((s) => s.settings.yaya_realtime_push_room_ids);
  const realtimePushGroupIds = useSettingsStore((s) => s.settings.yaya_realtime_push_group_ids);
  const selectedRoomPushState = useMemo(
    () =>
      getMemberPushWatchState(
        selectedRoom,
        {
          yaya_realtime_push_enabled: realtimePushEnabled,
          yaya_realtime_push_room: realtimePushRoom,
          yaya_realtime_push_room_ids: realtimePushRoomIds,
          yaya_realtime_push_group_ids: realtimePushGroupIds,
        },
        roomGroups,
      ),
    [
      selectedRoom,
      realtimePushEnabled,
      realtimePushRoom,
      realtimePushRoomIds,
      realtimePushGroupIds,
      roomGroups,
    ],
  );
  const handleToggleMemberPush = useCallback(
    async (target: Member) => {
      const name = String(target.ownerName || shortName(target) || '该成员').trim();
      const res = await toggleMemberRoomPush(target, { autoEnable: true });
      if (res.action === 'enabled') {
        showToast(
          res.masterAutoEnabled
            ? `已开启 ${name} 实时提醒（只推本人），可在「设置-使用偏好」完成后台白名单体检`
            : `已开启 ${name} 实时提醒（只推本人）`,
        );
      } else if (res.action === 'disabled') {
        showToast(`已关闭 ${name} 实时提醒`);
      } else if (res.action === 'covered_by_group') {
        showToast(`${name} 已包含在提醒分组「${res.groupName}」中，可在实时提醒页调整`);
      } else if (res.action === 'permission_denied') {
        showToast('请先允许系统通知权限后再开启实时提醒');
      }
    },
    [showToast],
  );
  const starredItems = useStarredMessagesStore((s) => s.items);
  const starredIdSet = useMemo(() => new Set(starredItems.map((it) => it.id)), [starredItems]);
  const asrTranscripts = useVoiceAsrStore((s) => s.transcriptsByUrl);
  useEffect(() => {
    void useVoiceAsrStore.getState().hydrate();
    void useRoomGroupsStore.getState().hydrate();
    void useStarredMessagesStore.getState().hydrate();
  }, []);
  const [roomSearchQuery, setRoomSearchQuery] = useState('');
  const [debouncedRoomSearch, setDebouncedRoomSearch] = useState('');
  const debouncedRoomSearchRef = useRef('');
  debouncedRoomSearchRef.current = debouncedRoomSearch;
  const [roomSearchOpen, setRoomSearchOpen] = useState(false);
  const [searchScanState, setSearchScanState] = useState<{
    scanning: boolean;
    scannedCount: number;
    pausedAtLimit: boolean;
    pausedByUser: boolean;
  }>({ scanning: false, scannedCount: 0, pausedAtLimit: false, pausedByUser: false });
  const searchScanSeqRef = useRef(0);
  const searchBurstPromiseRef = useRef<Promise<void> | null>(null);
  const searchPausedByUserRef = useRef(false);
  const roomSearchInputRef = useRef<TextInput>(null);
  const roomChatInputRef = useRef<TextInput>(null);
  const [roomMode, setRoomMode] = useState<RoomMode>('big');
  const roomModeRef = useRef<RoomMode>('big');
  roomModeRef.current = roomMode;
  const [showFanMessages, setShowFanMessages] = useState(false);
  const showFanMessagesRef = useRef(false);
  showFanMessagesRef.current = showFanMessages;
  const [roomMsgTypeFilters, setRoomMsgTypeFilters] = useState<RoomMessageNonAllType[]>([]);
  const roomMsgTypeFiltersRef = useRef<RoomMessageNonAllType[]>([]);
  roomMsgTypeFiltersRef.current = roomMsgTypeFilters;
  const [roomDateFilter, setRoomDateFilter] = useState<RoomMessageDateFilter>('all');
  const roomDateFilterRef = useRef<RoomMessageDateFilter>('all');
  roomDateFilterRef.current = roomDateFilter;
  const [roomFilterOpen, setRoomFilterOpen] = useState(false);
  const [dateJumpOpen, setDateJumpOpen] = useState(false);
  const [roomToolsSheetOpen, setRoomToolsSheetOpen] = useState(false);
  const [playingMedia, setPlayingMedia] = useState<RoomMedia | null>(null);
  const [roomNextTime, setRoomNextTime] = useState(0);
  const roomNextTimeRef = useRef(0);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const hasMoreMessagesRef = useRef(false);
  const lastLoadMoreAtRef = useRef(0);
  const historyInFlightRef = useRef<{
    channelId: string;
    seq: number;
    promise: Promise<{
      added: number;
      fetched: number;
      hasMore: boolean;
      newItems?: RoomMessage[];
      merged?: RoomMessage[];
      error?: boolean;
      errorMessage?: string;
    }>;
  } | null>(null);

  useEffect(() => {
    const trimmed = roomSearchQuery.trim();
    if (!roomSearchOpen || !trimmed) {
      setDebouncedRoomSearch('');
      if (roomMsgTypeFiltersRef.current.length === 0 && roomDateFilterRef.current === 'all') {
        searchScanSeqRef.current += 1;
        searchPausedByUserRef.current = false;
        setSearchScanState({
          scanning: false,
          scannedCount: 0,
          pausedAtLimit: false,
          pausedByUser: false,
        });
      }
      return undefined;
    }
    const timer = setTimeout(() => {
      searchPausedByUserRef.current = false;
      setDebouncedRoomSearch(trimmed);
    }, ROOM_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [roomSearchQuery, roomSearchOpen]);

  useEffect(() => {
    const cid = activeChannelRef.current;
    if (
      !cid ||
      roomMessagesChannelRef.current !== cid ||
      (!roomMessages.length && !roomLoadedOnce)
    ) {
      return;
    }
    const scope = showFanMessages ? 'all' : 'idol';
    const cacheKey = `${cid}_${scope}`;
    const contigMs =
      contiguousSyncedNewestRef.current[cacheKey] ||
      roomMessagesCache.current[cacheKey]?.contiguousNewestMs ||
      0;
    roomMessagesCache.current[cacheKey] = {
      messages: roomMessages,
      nextTime: roomNextTimeRef.current,
      hasMore: hasMoreMessagesRef.current,
      contiguousNewestMs: contigMs > 0 ? contigMs : undefined,
    };
    const tk = tokenRef.current;
    const limitMb = roomCacheLimitRef.current;
    if (!tk || limitMb <= 0 || !roomLoadedOnce) return;
    const sig = `${roomCachePersistSig(
      cid,
      scope,
      roomMessages,
      roomNextTimeRef.current,
      hasMoreMessagesRef.current,
    )}|c:${contigMs}`;
    if (lastPersistedCacheSigRef.current[cacheKey] === sig) return;
    const memberId = String(selectedRoomRef.current?.id || '');
    const nxt = roomNextTimeRef.current;
    const more = hasMoreMessagesRef.current;
    const msgsSnapshot = roomMessages;
    const activeRoomObj = selectedRoomRef.current;
    let idleTask: ReturnType<typeof runWhenIdle> | null = null;
    const timer = setTimeout(() => {
      idleTask = runWhenIdle(() => {
        idleTask = null;
        lastPersistedCacheSigRef.current[cacheKey] = sig;
        const idolPreviewMsg = activeRoomObj
          ? msgsSnapshot.find((m) => isIdolMessage(m, activeRoomObj, true)) || null
          : scope === 'idol'
            ? msgsSnapshot[0] || null
            : null;
        void writeCachedRoomMessages(
          tk,
          cid,
          scope,
          {
            memberId,
            nextTime: nxt,
            hasMore: more,
            contiguousNewestMs: contigMs > 0 ? contigMs : undefined,
            messages: msgsSnapshot,
            previewMsg: idolPreviewMsg,
            previewIsIdol: Boolean(idolPreviewMsg),
          },
          limitMb,
        );
      });
    }, 1500);
    return () => {
      clearTimeout(timer);
      idleTask?.cancel();
    };
  }, [roomMessages, showFanMessages, roomNextTime, hasMoreMessages, roomLoadedOnce]);

  const [roomAtBottom, setRoomAtBottom] = useState(true);

  const [roomFreezeKey, setRoomFreezeKey] = useState<string | null>(null);
  const roomLatestImsRef = useRef<RoomChatIM[]>([]);
  const roomAtBottomRef = useRef(true);
  const lastRoomScrollRef = useRef({ y: 0, contentH: 0, layoutH: 0 });
  const fetchSingleOlderPageRef = useRef<
    | ((options?: { silent?: boolean; suppressErrorToast?: boolean }) => Promise<{
        added: number;
        fetched: number;
        hasMore: boolean;
        newItems?: RoomMessage[];
        merged?: RoomMessage[];
        error?: boolean;
        errorMessage?: string;
      }>)
    | null
  >(null);

  const roomListRef = useRef<any>(null);
  const pendingScrollMsgIdRef = useRef<string | null>(null);
  const pendingScrollMsgTimeRef = useRef<number | null>(null);
  const roomScrollGuardUntilRef = useRef(0);
  const scrollToIndexRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollToIndexRetryCountRef = useRef(0);

  useEffect(() => {
    return () => {
      if (scrollToIndexRetryTimerRef.current) {
        clearTimeout(scrollToIndexRetryTimerRef.current);
        scrollToIndexRetryTimerRef.current = null;
      }
    };
  }, []);

  const [roomMeta, setRoomMeta] = useState<RoomMeta>({ name: '', bg: '' });
  const roomMetaInflightRef = useRef<Map<string, Promise<{ meta: RoomMeta | null; ok: boolean }>>>(
    new Map(),
  );
  const warmedBgUrlsRef = useRef<Set<string>>(new Set());
  const roomBgWarmSeqRef = useRef(0);

  type BgLayerState = { canonical: string; uri: string; source: { uri: string }; seq: number };
  const bgBaseOpacity = useSharedValue(1);
  const bgOverlayOpacity = useSharedValue(0);
  const bgBaseAnimStyle = useAnimatedStyle(() => ({
    opacity: bgBaseOpacity.value,
  }));
  const bgOverlayAnimStyle = useAnimatedStyle(() => ({
    opacity: bgOverlayOpacity.value,
  }));
  const [bgBase, setBgBase] = useState<BgLayerState | null>(null);
  const [bgOverlay, setBgOverlay] = useState<BgLayerState | null>(null);

  const bgBaseRef = useRef<BgLayerState | null>(null);
  const bgOverlayRef = useRef<BgLayerState | null>(null);
  const bgTargetCanonicalRef = useRef('');
  const bgSeqRef = useRef(0);
  const bgCommittedSeqRef = useRef(0);
  const bgPromoteClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bgPendingPromoteSeqRef = useRef(0);

  const clearBgTimers = useCallback(() => {
    if (bgPromoteClearTimerRef.current) {
      clearTimeout(bgPromoteClearTimerRef.current);
      bgPromoteClearTimerRef.current = null;
    }
    bgPendingPromoteSeqRef.current = 0;
  }, []);

  useEffect(
    () => () => {
      clearBgTimers();
      cancelRoomImagePrefetch();
      cancelAnimation(bgBaseOpacity);
      cancelAnimation(bgOverlayOpacity);
    },
    [bgBaseOpacity, bgOverlayOpacity, clearBgTimers],
  );

  const resetBgLayers = useCallback(() => {
    clearBgTimers();
    bgSeqRef.current += 1;
    bgCommittedSeqRef.current = 0;
    cancelAnimation(bgBaseOpacity);
    cancelAnimation(bgOverlayOpacity);
    bgBaseOpacity.value = 1;
    bgOverlayOpacity.value = 0;
    bgTargetCanonicalRef.current = '';
    bgBaseRef.current = null;
    bgOverlayRef.current = null;
    setBgBase(null);
    setBgOverlay(null);
  }, [bgBaseOpacity, bgOverlayOpacity, clearBgTimers]);

  const clearBgBaseIfCurrent = useCallback(
    (seq: number) => {
      if (bgSeqRef.current !== seq) return;
      bgBaseRef.current = null;
      setBgBase(null);
      bgBaseOpacity.value = 1;
    },
    [bgBaseOpacity],
  );

  const commitOverlayToBase = useCallback(
    (layer: BgLayerState) => {
      if (bgSeqRef.current !== layer.seq || bgCommittedSeqRef.current === layer.seq) return;
      bgCommittedSeqRef.current = layer.seq;
      clearBgTimers();
      cancelAnimation(bgOverlayOpacity);
      bgOverlayOpacity.value = 1;
      cancelAnimation(bgBaseOpacity);
      bgBaseOpacity.value = 1;
      bgPendingPromoteSeqRef.current = layer.seq;
      bgBaseRef.current = layer;
      setBgBase(layer);
      bgPromoteClearTimerRef.current = setTimeout(() => {
        bgPromoteClearTimerRef.current = null;
        if (bgPendingPromoteSeqRef.current === layer.seq) {
          bgPendingPromoteSeqRef.current = 0;
          if (bgOverlayRef.current?.seq === layer.seq) {
            bgOverlayOpacity.value = 0;
            bgOverlayRef.current = null;
            setBgOverlay(null);
          }
        }
      }, 90);
    },
    [bgBaseOpacity, bgOverlayOpacity, clearBgTimers],
  );

  const commitOverlaySeq = useCallback(
    (seq: number) => {
      const layer = bgOverlayRef.current;
      if (!layer || layer.seq !== seq) return;
      commitOverlayToBase(layer);
    },
    [commitOverlayToBase],
  );

  useEffect(() => {
    const canonical = normalizeBgUrl(roomMeta.bg);
    if (canonical === bgTargetCanonicalRef.current) return;
    bgTargetCanonicalRef.current = canonical;

    if (!canonical) {
      clearBgTimers();
      const seq = ++bgSeqRef.current;
      bgCommittedSeqRef.current = 0;
      cancelAnimation(bgOverlayOpacity);
      bgOverlayOpacity.value = 0;
      bgOverlayRef.current = null;
      setBgOverlay(null);
      if (!bgBaseRef.current) return;
      cancelAnimation(bgBaseOpacity);
      if (reduceMotionRef.current) {
        bgBaseRef.current = null;
        setBgBase(null);
        bgBaseOpacity.value = 1;
        return;
      }
      bgBaseOpacity.value = withTiming(
        0,
        { duration: 160, easing: Easing.out(Easing.cubic) },
        (finished) => {
          if (finished) {
            scheduleOnRN(clearBgBaseIfCurrent, seq);
          }
        },
      );
      return;
    }

    const uri = getBgDisplayUri(canonical);
    if (
      bgBaseRef.current?.canonical === canonical &&
      bgBaseRef.current?.uri === uri &&
      !bgOverlayRef.current
    ) {
      cancelAnimation(bgBaseOpacity);
      bgBaseOpacity.value = 1;
      return;
    }

    clearBgTimers();
    const seq = ++bgSeqRef.current;
    cancelAnimation(bgOverlayOpacity);
    bgOverlayOpacity.value = 0;
    const nextLayer: BgLayerState = { canonical, uri, source: { uri }, seq };
    bgOverlayRef.current = nextLayer;
    setBgOverlay(nextLayer);
  }, [roomMeta.bg, bgBaseOpacity, bgOverlayOpacity, clearBgBaseIfCurrent, clearBgTimers]);

  const onBgBaseLoad = useCallback(
    (seq: number) => {
      if (bgPendingPromoteSeqRef.current === seq) {
        bgPendingPromoteSeqRef.current = 0;
        if (bgPromoteClearTimerRef.current) {
          clearTimeout(bgPromoteClearTimerRef.current);
          bgPromoteClearTimerRef.current = null;
        }
        if (bgOverlayRef.current?.seq === seq) {
          cancelAnimation(bgOverlayOpacity);
          bgOverlayOpacity.value = 0;
          bgOverlayRef.current = null;
          setBgOverlay(null);
        }
      }
    },
    [bgOverlayOpacity],
  );

  const onBgOverlayLoad = useCallback(
    (layer: BgLayerState) => {
      if (bgSeqRef.current !== layer.seq || bgOverlayRef.current?.seq !== layer.seq) return;
      if (reduceMotionRef.current) {
        commitOverlayToBase(layer);
        return;
      }
      const fast = layer.uri.startsWith('file://') && !bgBaseRef.current;
      const duration = fast ? 120 : 180;
      const seq = layer.seq;
      cancelAnimation(bgOverlayOpacity);
      bgOverlayOpacity.value = withTiming(
        1,
        { duration, easing: Easing.out(Easing.cubic) },
        (finished) => {
          if (finished) {
            scheduleOnRN(commitOverlaySeq, seq);
          }
        },
      );
    },
    [bgOverlayOpacity, commitOverlaySeq, commitOverlayToBase],
  );

  const onBgOverlayError = useCallback(
    (layer: BgLayerState) => {
      if (bgCommittedSeqRef.current === layer.seq) return;
      if (layer.uri.startsWith('file://')) {
        void invalidateBgCache(layer.canonical);
        void ensureBgCached(layer.canonical);
        if (bgSeqRef.current === layer.seq && bgTargetCanonicalRef.current === layer.canonical) {
          const remoteUri = layer.canonical;
          const retryLayer: BgLayerState = {
            canonical: layer.canonical,
            uri: remoteUri,
            source: { uri: remoteUri },
            seq: layer.seq,
          };
          cancelAnimation(bgOverlayOpacity);
          bgOverlayOpacity.value = 0;
          bgOverlayRef.current = retryLayer;
          setBgOverlay(retryLayer);
        }
      }
    },
    [bgOverlayOpacity],
  );

  const onBgBaseError = useCallback((layer: BgLayerState) => {
    if (layer.uri.startsWith('file://')) {
      void invalidateBgCache(layer.canonical);
      void ensureBgCached(layer.canonical);
      if (
        bgBaseRef.current?.canonical === layer.canonical &&
        bgBaseRef.current?.uri === layer.uri
      ) {
        const remoteUri = layer.canonical;
        const fallbackLayer: BgLayerState = {
          canonical: layer.canonical,
          uri: remoteUri,
          source: { uri: remoteUri },
          seq: layer.seq,
        };
        bgBaseRef.current = fallbackLayer;
        setBgBase(fallbackLayer);
      }
    }
  }, []);

  const fetchAndCacheRoomMeta = useCallback(
    async (
      cid: string,
      fallbackChannelId?: string,
      serverId?: string | number,
    ): Promise<{ meta: RoomMeta | null; ok: boolean }> => {
      const existing = roomMetaInflightRef.current.get(cid);
      if (existing) return existing;
      const task = (async () => {
        try {
          await Promise.all([loadRoomMetaCache(), initRoomBgCache()]).catch(() => {});
          const res = await pocketApi.getRoomMeta(cid, fallbackChannelId, serverId);
          for (const [sibCid, sibMeta] of Object.entries(res.siblings || {})) {
            if (sibCid === cid) continue;
            const mergedSib = mergeRoomMetaCached(sibCid, sibMeta, { allowClearBg: false });
            if (mergedSib.bg) void ensureBgCached(mergedSib.bg);
          }
          if (!res.ok) {
            return { meta: getRoomMetaCached(cid) ?? null, ok: false };
          }
          const saved = mergeRoomMetaCached(
            cid,
            { name: res.name, bg: res.bg },
            { allowClearBg: res.bgAuthoritative },
          );
          if (res.bgAuthoritative || Boolean(saved.bg)) {
            roomMetaRevalidatedRef.current.add(cid);
          }
          if (saved.bg) void ensureBgCached(saved.bg);
          return { meta: saved, ok: true };
        } catch {
          return { meta: getRoomMetaCached(cid) ?? null, ok: false };
        }
      })();
      roomMetaInflightRef.current.set(cid, task);
      try {
        return await task;
      } finally {
        if (roomMetaInflightRef.current.get(cid) === task) {
          roomMetaInflightRef.current.delete(cid);
        }
      }
    },
    [],
  );

  const activeChannelRef = useRef('');

  useEffect(() => {
    let alive = true;
    Promise.all([loadRoomMetaCache(), initRoomBgCache()])
      .then(() => {
        if (!alive) return;
        const curCid = activeChannelRef.current;
        if (!curCid) return;
        const hit = getRoomMetaCached(curCid);
        if (!hit) return;
        setRoomMeta((prev) => {
          const normBg = normalizeBgUrl(hit.bg);
          const nextName = prev.name || hit.name;
          const nextBg = prev.bg || normBg;
          if (nextName === prev.name && nextBg === prev.bg) return prev;
          return { name: nextName, bg: nextBg };
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const followedWarmKey = useMemo(
    () =>
      followed
        .map((item) => item.memberId)
        .filter(Boolean)
        .sort()
        .join(','),
    [followed],
  );

  useEffect(() => {
    const list = followedRef.current;
    if (!followedWarmKey || !list.length) return undefined;
    const seq = ++roomBgWarmSeqRef.current;
    const task = runWhenIdle(() => {
      if (seq !== roomBgWarmSeqRef.current || selectedRoomRef.current) return;
      void (async () => {
        await Promise.all([loadRoomMetaCache(), initRoomBgCache()]).catch(() => {});
        if (seq !== roomBgWarmSeqRef.current || selectedRoomRef.current) return;
        const curList = followedRef.current;
        const toWarm: string[] = [];
        const missingMetaRooms: Array<{ channelId: string; serverId?: string }> = [];
        for (let i = 0; i < curList.length; i += 1) {
          const m = curList[i]?.member;
          if (!m) continue;
          const bigCid = String(m.channelId || '').trim();
          for (const cid of [bigCid, m.yklzId]) {
            const s = String(cid || '').trim();
            if (!s || s === '0' || s === 'undefined') continue;
            const bg = getRoomMetaCached(s)?.bg;
            if (bg && !warmedBgUrlsRef.current.has(bg)) {
              warmedBgUrlsRef.current.add(bg);
              toWarm.push(bg);
            }
          }
          if (
            bigCid &&
            bigCid !== '0' &&
            missingMetaRooms.length < 10 &&
            !roomMetaRevalidatedRef.current.has(bigCid) &&
            !getRoomMetaCached(bigCid)?.bg
          ) {
            missingMetaRooms.push({
              channelId: bigCid,
              serverId: String(m.serverId || '').trim() || undefined,
            });
          }
        }
        if (toWarm.length) void warmRoomBgs(toWarm);
        for (const item of missingMetaRooms) {
          const ok = await waitForIdleSlot(
            'background',
            () => seq === roomBgWarmSeqRef.current && !selectedRoomRef.current,
          );
          if (!ok) break;
          await fetchAndCacheRoomMeta(item.channelId, undefined, item.serverId);
          if (seq !== roomBgWarmSeqRef.current || selectedRoomRef.current) break;
          const gap = getTaskBudget('Rooms', 'roomBg').focused ? 160 : 320;
          await new Promise((r) => setTimeout(r, gap));
        }
      })();
    });
    return () => {
      roomBgWarmSeqRef.current += 1;
      task.cancel();
    };
  }, [fetchAndCacheRoomMeta, followedWarmKey]);

  const activeRoomRef = useRef<{ channelId: string; serverId: string; memberId: string }>({
    channelId: '',
    serverId: '',
    memberId: '',
  });
  const roomSeqRef = useRef(0);

  const scrollPosCache = useRef<Record<string, number>>({});

  const [loadingMoreMessages, setLoadingMoreMessages] = useState(false);
  const loadingMoreMessagesRef = useRef(false);
  const memberIdSetRef = useRef(memberIdSet);
  memberIdSetRef.current = memberIdSet;

  const refreshingRef = useRef(false);
  const tokenTrimmed = String(token || '').trim();
  const myAccount = usePocketAccountSummary(tokenTrimmed);
  const [nimEpoch, setNimEpoch] = useState(getNimSessionEpoch);
  const tokenRef = useRef(tokenTrimmed);
  tokenRef.current = tokenTrimmed;
  const nimEpochRef = useRef(nimEpoch);
  nimEpochRef.current = nimEpoch;

  const [selfFallback, setSelfFallback] = useState<{
    token: string;
    epoch: number;
    userId: string;
    avatar: string;
    name: string;
  }>({ token: '', epoch: -1, userId: '', avatar: '', name: '' });

  const applySelfFallback = useCallback(
    (
      reqToken: string,
      reqEpoch: number,
      patch: { userId?: string; avatar?: string; name?: string },
    ) => {
      if (!reqToken || reqToken !== tokenRef.current || reqEpoch !== nimEpochRef.current) return;
      setSelfFallback((prev) => {
        const sameScope = prev.token === reqToken && prev.epoch === reqEpoch;
        const nextUserId = patch.userId || (sameScope ? prev.userId : '');
        const nextAvatar = patch.avatar || (sameScope ? prev.avatar : '');
        const nextName = patch.name || (sameScope ? prev.name : '');
        if (
          sameScope &&
          nextUserId === prev.userId &&
          nextAvatar === prev.avatar &&
          nextName === prev.name
        ) {
          return prev;
        }
        return {
          token: reqToken,
          epoch: reqEpoch,
          userId: nextUserId,
          avatar: nextAvatar,
          name: nextName,
        };
      });
    },
    [],
  );

  const extractNimSelfPatch = useCallback((res: unknown) => {
    const root = res as WireRecord | null | undefined;
    const content = (root?.content || root?.data || root || {}) as WireRecord;
    const userInfo = (content?.userInfo || content?.user || content || {}) as WireRecord;
    const baseInfo = (userInfo?.baseUserInfo || {}) as WireRecord;
    const id = currentUserIdFrom(res);
    const av = normalizeUrl(
      String(
        baseInfo?.avatar ||
          baseInfo?.faceImage ||
          userInfo?.avatar ||
          userInfo?.headImg ||
          content?.avatar ||
          '',
      ),
    );
    const nm = String(
      baseInfo?.nickname ||
        userInfo?.nickName ||
        userInfo?.nickname ||
        userInfo?.userName ||
        content?.nickName ||
        content?.nickname ||
        '',
    ).trim();
    return {
      ...(id ? { userId: id } : null),
      ...(av ? { avatar: av } : null),
      ...(nm ? { name: nm } : null),
    };
  }, []);

  const scopedSelfFallback =
    tokenTrimmed && selfFallback.token === tokenTrimmed && selfFallback.epoch === nimEpoch
      ? selfFallback
      : null;
  const currentUserId = myAccount?.userId || scopedSelfFallback?.userId || '';
  const selfAvatar = myAccount?.avatar || scopedSelfFallback?.avatar || '';
  const selfName = myAccount?.name || scopedSelfFallback?.name || '';
  const currentUserIdRef = useRef('');
  currentUserIdRef.current = currentUserId;

  useEffect(
    () =>
      subscribeNimSession((epoch) => {
        setNimEpoch(epoch);
        setSelfFallback({ token: '', epoch: -1, userId: '', avatar: '', name: '' });
      }),
    [],
  );

  useEffect(() => {
    setSelfFallback({ token: '', epoch: -1, userId: '', avatar: '', name: '' });
  }, [tokenTrimmed]);

  useEffect(() => {
    if (!selectedRoom || !tokenTrimmed || (currentUserId && selfAvatar && selfName)) return;
    let alive = true;
    const reqToken = tokenTrimmed;
    const reqEpoch = nimEpoch;
    pocketApi
      .getNimLoginInfo()
      .then((res: unknown) => {
        if (!alive) return;
        applySelfFallback(reqToken, reqEpoch, extractNimSelfPatch(res));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [
    selectedRoom,
    tokenTrimmed,
    nimEpoch,
    currentUserId,
    selfAvatar,
    selfName,
    applySelfFallback,
    extractNimSelfPatch,
  ]);
  const [imagePreview, setImagePreview] = useState<{
    url: string;
    images: string[];
    index: number;
  } | null>(null);
  const [roomPlayer, setRoomPlayer] = useState<RoomMedia | null>(null);
  const roomPlayerRef = useRef(roomPlayer);
  roomPlayerRef.current = roomPlayer;
  const hidePlayerEffects = usePlayerStore((s) =>
    roomPlayer ? s.hideEffects || s.cleanScreen : false,
  );
  const playerCleanScreen = usePlayerStore((s) => (roomPlayer ? s.cleanScreen : false));
  const playerStoreFullscreen = usePlayerStore((s) => (roomPlayer ? s.fullscreen : false));
  const playerControlsVisible = usePlayerStore((s) => (roomPlayer ? s.controlsVisible : true));
  const roomPlaybackState = usePlayerStore((s) => (roomPlayer ? s.state : 'idle'));

  const roomVideoAspectRef = useRef<{ w: number; h: number } | null>(null);
  const [roomPlayerFullscreen, setRoomPlayerFullscreen] = useState(false);
  const roomPlayerFullscreenRef = useRef(false);
  useEffect(() => {
    roomPlayerFullscreenRef.current = roomPlayerFullscreen;
  }, [roomPlayerFullscreen]);

  useFocusEffect(
    useCallback(() => {
      if (Platform.OS === 'android') return;
      let cancelled = false;
      const timer = setTimeout(() => {
        if (cancelled) return;
        const nextBackdrop =
          selectedRoom && roomMeta.bg
            ? {
                uri: getBgDisplayUri(roomMeta.bg),
                scrim: resolvedTheme === 'dark' ? 'rgba(0,0,0,0.5)' : 'rgba(255,255,255,0.42)',
              }
            : null;
        if (nextBackdrop) {
          roomBackdropAppliedRef.current = true;
          setScreenBackdrop(nextBackdrop);
        } else if (roomBackdropAppliedRef.current) {
          roomBackdropAppliedRef.current = false;
          setScreenBackdrop(null);
        }
      }, 240);
      return () => {
        cancelled = true;
        clearTimeout(timer);
        if (roomBackdropAppliedRef.current) {
          roomBackdropAppliedRef.current = false;
          setScreenBackdrop(null);
        }
      };
    }, [selectedRoom, roomMeta.bg, resolvedTheme, setScreenBackdrop]),
  );

  const roomBarrageLiveId =
    roomPlayer?.isLive && roomPlayer.liveId ? String(roomPlayer.liveId) : '';
  const showPkScores = usePlayerStore((s) => s.showPkScores);
  const roomBarrage = useLiveBarrage({
    showPkScores,
    liveId: roomBarrageLiveId,
    enabled: !!roomBarrageLiveId,
    module: 'live',
  });
  const [roomLiveEnded, setRoomLiveEnded] = useState(false);
  const [roomLiveSummary, setRoomLiveSummary] = useState<LiveEndSummary | null>(null);
  useEffect(() => {
    setRoomLiveEnded(false);
    setRoomLiveSummary(null);
  }, [roomPlayer?.liveId, roomPlayer?.url]);
  useEffect(() => {
    if (!roomBarrage.liveEnded && !roomLiveEnded) return;
    if (!roomPlayer?.isLive) return;
    setRoomLiveEnded(true);
    const liveId = String(roomPlayer.liveId || '');
    if (!liveId) return;
    useDiscoveredLivesStore.getState().removeDiscoveredLive(liveId);
    let active = true;
    void fetchLiveEndSummary({
      liveId,
      fallbackTitle: roomPlayer.title,
      fallbackMember:
        roomBarrage.liveInfo.hostName || selectedRoom?.ownerName || roomPlayer.title || '',
    }).then((summary) => {
      if (active) setRoomLiveSummary(summary);
    });
    return () => {
      active = false;
    };
  }, [
    roomBarrage.liveEnded,
    roomLiveEnded,
    roomPlayer?.isLive,
    roomPlayer?.liveId,
    roomPlayer?.title,
    roomBarrage.liveInfo.hostName,
    selectedRoom?.ownerName,
  ]);
  const [roomReplayDanmaku, setRoomReplayDanmaku] = useState<DanmakuItem[]>([]);
  useEffect(() => {
    let active = true;
    setRoomReplayDanmaku([]);
    if (roomPlayer && !roomPlayer.isLive && roomPlayer.liveId) {
      const liveId = String(roomPlayer.liveId);
      Promise.all([pocketApi.getLiveLrc(liveId), pocketApi.getLiveBarrage(liveId)])
        .then(([text, rows]) => {
          if (!active) return;
          const lrc = parseDanmaku(text || '');
          if (lrc.length) {
            setRoomReplayDanmaku(enrichReplayDanmaku(lrc, rows));
          } else {
            setRoomReplayDanmaku(replayBarrageToDanmaku(rows));
          }
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [roomPlayer, roomPlayer?.liveId, roomPlayer?.isLive]);

  const roomLivePipEligibleRef = useRef(false);
  const roomLivePipUrl = roomPlayer?.isLive && roomPlayer?.url ? String(roomPlayer.url) : '';
  useEffect(() => {
    roomLivePipEligibleRef.current = false;
  }, [roomLivePipUrl]);

  const [inRoomSystemPip, setInRoomSystemPip] = useState(false);

  const roomLivePipActive = (() => {
    if (!roomLivePipUrl) return false;
    if (roomPlaybackState === 'idle' || roomPlaybackState === 'error') return false;
    if (
      roomPlaybackState === 'playing' ||
      roomPlaybackState === 'loading' ||
      (roomPlaybackState as string) === 'buffering'
    ) {
      roomLivePipEligibleRef.current = true;
      return true;
    }
    // Keep pipPlaying alive during transient paused transitions when backgrounding or in PiP.
    return (
      roomLivePipEligibleRef.current && (inRoomSystemPip || AppState.currentState !== 'active')
    );
  })();
  useEffect(() => {
    if (!roomLivePipActive) return;
    setPipPlaying(true, 'roomlive');
    return () => setPipPlaying(false, 'roomlive');
  }, [roomLivePipActive]);

  const roomActiveLiveId =
    roomPlayer?.isLive && roomPlayer?.url ? String(roomPlayer.liveId || '').trim() : '';
  const roomActiveLiveMemberId =
    roomPlayer?.isLive && roomPlayer?.url
      ? String(
          roomBarrage.liveInfo.hostId ||
            selectedRoom?.userId ||
            (/^\d+$/.test(String(selectedRoom?.id || '').trim()) ? selectedRoom?.id : '') ||
            '',
        ).trim()
      : '';
  useEffect(() => {
    if (!roomActiveLiveId && !roomActiveLiveMemberId) return;
    setRealtimePushActiveLive(
      { liveId: roomActiveLiveId, memberId: roomActiveLiveMemberId },
      'followed-rooms',
    );
    return () => setRealtimePushActiveLive(null, 'followed-rooms');
  }, [roomActiveLiveId, roomActiveLiveMemberId]);

  const [showRoomDanmakuList, setShowRoomDanmakuList] = useState(false);
  const [showRoomDanmakuSettings, setShowRoomDanmakuSettings] = useState(false);
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('PipEnteredChanged', (entered: boolean) => {
      setInRoomSystemPip(!!entered);
      if (!entered) setRoomPlayerFullscreen((v) => v);
    });
    return () => sub.remove();
  }, []);

  const roomPlayedEffectsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!isGiftEffectSupported()) return;
    const items = roomBarrage.items;
    if (!items.length) return;
    for (const item of items) {
      const zip = item.gift?.zipPath;
      if (!zip || roomPlayedEffectsRef.current.has(item.id)) continue;
      roomPlayedEffectsRef.current.add(item.id);
      if (!hidePlayerEffects)
        playGiftEffect({ zipPath: zip, zipMd5: item.gift?.zipMd5, giftName: item.gift?.giftName });
    }
    if (roomPlayedEffectsRef.current.size > 200) roomPlayedEffectsRef.current.clear();
  }, [roomBarrage.items, hidePlayerEffects]);
  useEffect(
    () => () => {
      clearGiftEffectQueue();
    },
    [],
  );

  const roomDanmakuEntries = useMemo<DanmakuListEntry[]>(
    () =>
      roomPlayer?.isLive
        ? roomBarrage.items.map((item) => ({
            id: item.id,
            time: 0,
            nick: item.nick || '',
            text: item.text || '',
            kind: item.kind,
            userId: item.userId || undefined,
            avatar: item.avatar || undefined,
            isMemberStar: item.isMemberStar,
            starTeam: item.starTeam,
            starTeamColor: item.starTeamColor,
          }))
        : roomReplayDanmaku.map((item, index) => ({
            id: `replay-${index}`,
            time: item.time,
            nick: item.nick || '',
            text: item.text,
            userId: item.userId,
            avatar: item.avatar,
          })),
    [roomBarrage.items, roomPlayer?.isLive, roomReplayDanmaku],
  );

  const [replyTarget, setReplyTarget] = useState<{
    replyMessageId: string;
    replyName: string;
    replyText: string;
  } | null>(null);
  const clearReplyTarget = useCallback(() => setReplyTarget(null), []);
  const clearRoomSendHint = useCallback(() => setRoomSendHint(''), []);

  const [roomEssences, setRoomEssences] = useState<RoomMessageWire[]>([]);

  const [msgMenu, setMsgMenu] = useState<{
    item: RoomMessageWire;
    mine: boolean;
    name: string;
    text: string;
    media: RoomMedia | null;
  } | null>(null);
  const lastMsgMenuRef = useRef(msgMenu);
  useEffect(() => {
    if (msgMenu) lastMsgMenuRef.current = msgMenu;
  }, [msgMenu]);
  const shownMsgMenu = msgMenu ?? lastMsgMenuRef.current;
  const msgReplyRef = useRef<{ replyMessageId: string; senderName: string; text: string } | null>(
    null,
  );
  const [essenceSheetOpen, setEssenceSheetOpen] = useState(false);
  const [essenceLoading, setEssenceLoading] = useState(false);
  const [composerResetSeq, setComposerResetSeq] = useState(0);
  const [roomSending, setRoomSending] = useState(false);
  const roomSendingRef = useRef(false);
  roomSendingRef.current = roomSending;
  const [roomSendHint, setRoomSendHint] = useState('');
  const { width: roomWidth, height: roomHeight } = useWindowDimensions();

  const { dual } = useDualPane();
  const roomNavigationInset = getComposerBottomInset(insets, navMode, Platform.OS);

  const [liveResolve, setLiveResolve] = useState<null | {
    key: string;
    error: string;
    media: RoomMedia;
  }>(null);
  const liveResolveToken = useRef(0);

  const [rankVisible, setRankVisible] = useState(false);

  const [giftVisible, setGiftVisible] = useState(false);
  const [giftStatus, setGiftStatus] = useState('');
  const [giftBalance, setGiftBalance] = useState('');
  const [giftList, setGiftList] = useState<GiftRow[]>([]);
  const [giftSel, setGiftSel] = useState<GiftRow | null>(null);
  const [giftNum, setGiftNum] = useState(1);

  const [giftMode, setGiftMode] = useState<'live' | 'room'>('live');

  const [giftTarget, setGiftTarget] = useState<null | {
    serverId: string;
    channelId: string;
    memberId: string;
    memberName: string;
  }>(null);
  const [rankRows, setRankRows] = useState<LiveRankItem[]>([]);
  const [rankStatus, setRankStatus] = useState('');

  const [rankLoading, setRankLoading] = useState(false);

  const [userCard, setUserCard] = useState<null | {
    id: string;
    name: string;
    avatar: string;
    loading: boolean;
    error: string;

    following: boolean;

    mutual: boolean;
    followBusy: boolean;

    isMember: boolean;

    memberDbId: string;

    frameUrl: string;
    detail: {
      name: string;
      avatar: string;
      level: string;
      signature: string;
      team: string;
      period: string;
      isStar: boolean;
    };
  }>(null);
  const lastUserCardRef = useRef(userCard);
  useEffect(() => {
    if (userCard) lastUserCardRef.current = userCard;
  }, [userCard]);
  const shownUserCard = userCard ?? lastUserCardRef.current;

  const userCardSeqRef = useRef(0);
  const [followedIds, setFollowedIds] = useState<Set<string>>(new Set());
  const [followBusy, setFollowBusy] = useState<Set<string>>(new Set());

  const followedIdsRef = useRef(followedIds);
  const followBusyRef = useRef(followBusy);
  followedIdsRef.current = followedIds;
  followBusyRef.current = followBusy;

  const loadFollowedRef = useRef<(silent?: boolean, fromPull?: boolean) => void>(() => {});

  const loadFollowedSeqRef = useRef(0);

  useEffect(() => {
    setTabBarHidden((!!selectedRoom && !roomClosing) || !!roomPlayer);
  }, [roomPlayer, selectedRoom, roomClosing, setTabBarHidden]);

  useFocusEffect(
    useCallback(() => {
      if (selectedRoom && !roomClosing) {
        const activeCid =
          roomMode === 'small'
            ? String(selectedRoom.yklzId || selectedRoom.channelId || '').trim()
            : String(selectedRoom.channelId || '').trim();
        setRealtimePushActiveRoom(
          {
            memberId: String(selectedRoom.id || selectedRoom.memberId || '').trim(),
            ownerId: String(selectedRoom.userId || selectedRoom.id || '').trim(),
            serverId: String(selectedRoom.serverId || '').trim(),
            channelId: activeCid,
          },
          AppState.currentState === 'active',
        );
      } else {
        setRealtimePushActiveRoom(null, AppState.currentState === 'active');
      }
      return () => {
        setRealtimePushActiveRoom(null);
      };
    }, [roomClosing, roomMode, selectedRoom]),
  );

  useEffect(() => {
    return () => {
      if (selectedRoomRef.current) {
        useVoicePlayerStore.getState().stop();
      }
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      return () => {
        if (roomOrientationTouchedRef.current || roomPlayerRef.current) {
          roomOrientationTouchedRef.current = false;
          setLiveImmersiveMode(false);
          ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(
            () => {},
          );
        }
      };
    }, []),
  );

  useEffect(() => {
    if (!selectedRoom) {
      setRoomPlayer(null);
      setRoomPlayerFullscreen(false);
      if (roomOrientationTouchedRef.current) {
        roomOrientationTouchedRef.current = false;
        setLiveImmersiveMode(false);
        ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
      }
    }
    return () => {
      if (roomOrientationTouchedRef.current) {
        roomOrientationTouchedRef.current = false;
        setLiveImmersiveMode(false);
        ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
      }
    };
  }, [selectedRoom]);

  const isWideTablet = Math.min(roomWidth, roomHeight) >= 600;
  const isRoomShortVideoActive = Boolean(
    roomPlayer && roomPlayer.type === 'video' && !roomPlayer.isLive && !roomPlayer.liveId,
  );
  useEffect(() => {
    setLiveImmersiveMode(!!roomPlayer && (roomPlayerFullscreen || playerStoreFullscreen));
    if (roomPlayerFullscreen) {
      roomOrientationTouchedRef.current = true;
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => {});
    } else if (playerStoreFullscreen) {
      roomOrientationTouchedRef.current = true;
    } else if (isRoomShortVideoActive) {
      roomOrientationTouchedRef.current = true;
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    } else if (isWideTablet && selectedRoom) {
      roomOrientationTouchedRef.current = true;
      ScreenOrientation.unlockAsync().catch(() => {});
    } else if (roomOrientationTouchedRef.current) {
      roomOrientationTouchedRef.current = false;
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    }
    return () => setLiveImmersiveMode(false);
  }, [
    roomPlayer,
    roomPlayerFullscreen,
    playerStoreFullscreen,
    isRoomShortVideoActive,
    isWideTablet,
    selectedRoom,
  ]);

  const closeRoomRef = useRef<() => void>(() => {});
  const liveResolveRef = useRef(liveResolve);
  liveResolveRef.current = liveResolve;
  const cancelLiveResolveRef = useRef<() => void>(() => {});
  const roomSearchOpenRef = useRef(roomSearchOpen);
  roomSearchOpenRef.current = roomSearchOpen;
  const roomFilterOpenRef = useRef(roomFilterOpen);
  roomFilterOpenRef.current = roomFilterOpen;
  const roomToolsSheetOpenRef = useRef(roomToolsSheetOpen);
  roomToolsSheetOpenRef.current = roomToolsSheetOpen;
  const searchOpenRef = useRef(searchOpen);
  searchOpenRef.current = searchOpen;
  const memberBrowseOpenRef = useRef(memberBrowseOpen);
  memberBrowseOpenRef.current = memberBrowseOpen;
  const closeRoomPlayerRef = useRef<() => void>(() => {});

  useFocusedBackHandler(() => {
    if (roomToolsSheetOpenRef.current) {
      setRoomToolsSheetOpen(false);
      return true;
    }
    if (liveResolveRef.current) {
      cancelLiveResolveRef.current();
      return true;
    }
    if (roomPlayerFullscreenRef.current) {
      setRoomPlayerFullscreen(false);
      setLiveImmersiveMode(false);
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
      setTabBarHidden(!!selectedRoomRef.current && !roomClosingRef.current);
      return true;
    }
    if (roomPlayerRef.current) {
      closeRoomPlayerRef.current();
      return true;
    }
    if (roomSearchOpenRef.current) {
      setRoomSearchOpen(false);
      setRoomSearchQuery('');
      return true;
    }
    if (roomFilterOpenRef.current) {
      setRoomFilterOpen(false);
      return true;
    }
    if (selectedRoomRef.current) {
      if (!roomClosingRef.current) {
        closeRoomRef.current();
      }
      return true;
    }
    if (searchOpenRef.current || memberBrowseOpenRef.current) {
      setSearchOpen(false);
      setMemberBrowseOpen(false);
      setSearchQuery('');
      setDbQuery('');
      return true;
    }
    return false;
  });

  const closeRoomPlayer = useCallback(() => {
    setRoomLiveEnded(false);
    setRoomLiveSummary(null);
    setShowRoomDanmakuList(false);
    setShowRoomDanmakuSettings(false);
    setRoomPlayer(null);
    setRoomPlayerFullscreen(false);
    setLiveImmersiveMode(false);
    ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    setTabBarHidden(!!selectedRoomRef.current && !roomClosingRef.current);
  }, [setTabBarHidden]);
  closeRoomPlayerRef.current = closeRoomPlayer;

  const openRoomGiftPanel = useCallback(async () => {
    const liveId = String(roomPlayer?.liveId || '');
    setGiftVisible(true);
    setGiftStatus('');
    setGiftSel(null);
    setGiftNum(1);
    setGiftTarget(null);

    if (!liveId) {
      setGiftMode('room');
      try {
        const target = activeRoomRef.current;
        const channelId = String(target.channelId || '');
        let serverId = String(target.serverId || '');

        if (!serverId || serverId === '0') {
          serverId = await pocketApi.resolveRoomServerId(channelId).catch(() => '');
        }

        const targetMember =
          (selectedRoom?.id ? selectedRoom : null) ||
          useMemberStore
            .getState()
            .members.find((m) => String(m.id) === String(target.memberId || ''));
        const ctx = await pocketApi.getMemberRoomGiftContext({
          serverId,
          channelId,
          bigChannelId: String(targetMember?.channelId || '') || channelId,
          memberId: String(target.memberId || targetMember?.id || ''),
        });
        setGiftTarget(ctx.target);
        let giftsAll: GiftRow[] = (ctx.gifts || []) as GiftRow[];
        try {
          const memberIdForGift = String(targetMember?.id || target.memberId || '');
          if (memberIdForGift) {
            const scoreRes = await pocketApi
              .getScoreGiftListByMember(memberIdForGift)
              .catch(() => null);
            const scoreGifts = normalizeGiftList(scoreRes) as GiftRow[];
            if (scoreGifts.length) {
              const seen = new Set(giftsAll.map((g) => String(g.giftId || g.id)));
              giftsAll = giftsAll.concat(
                scoreGifts.filter((g) => !seen.has(String(g.giftId || g.id))),
              );
            }
          }
        } catch {}
        setGiftList(giftsAll);
        setGiftBalance(ctx.balance != null ? String(ctx.balance) : '');
        setGiftStatus(
          ctx.gifts.length
            ? t('已加载 {count} 个礼物', { count: ctx.gifts.length })
            : t('礼物列表为空'),
        );
      } catch (err) {
        setGiftList([]);
        setGiftStatus(errorMessage(err));
      }
      return;
    }
    setGiftMode('live');
    try {
      const giftMemberId = String(
        selectedRoom?.id || (roomPlayer as unknown as { memberId?: string } | null)?.memberId || '',
      );

      const liveSceneRes = giftMemberId
        ? await pocketApi.getLiveGiftList(liveId, giftMemberId).catch(() => null)
        : null;
      let giftsAll: GiftRow[] = normalizeGiftList(liveSceneRes) as GiftRow[];
      const moneyResPromise = pocketApi.getUserMoney().catch(() => null);
      if (!giftsAll.length) {
        const giftRes = await pocketApi.getGiftList(liveId).catch(() => null);
        giftsAll = normalizeGiftList(giftRes) as GiftRow[];
      }
      const moneyRes = await moneyResPromise;

      try {
        if (giftMemberId) {
          const scoreRes = await pocketApi.getScoreGiftListByMember(giftMemberId).catch(() => null);
          const scoreGifts = normalizeGiftList(scoreRes) as GiftRow[];
          if (scoreGifts.length) {
            const seen = new Set(giftsAll.map((g) => String(g.giftId || g.id)));
            giftsAll = giftsAll.concat(
              scoreGifts.filter((g) => !seen.has(String(g.giftId || g.id))),
            );
          }
        }
      } catch {}
      try {
        const qin = giftsAll.filter((g) => String(g.giftName || g.name || '').includes('琴音生花'));
        if (qin.length) giftsAll = [...qin, ...giftsAll.filter((g) => !qin.includes(g))];
      } catch {}
      const gifts = giftsAll;
      setGiftList(gifts);
      try {
        const names = gifts.map((g) => String(g.giftName || g.name || '')).filter(Boolean);
        logInfo(
          `[gift.list] room count=${gifts.length} hasQinYin=${names.some((n) => n.includes('琴音生花')) ? 'yes' : 'no'} names=${names.slice(0, 40).join('|')}`,
          'gift',
        );
      } catch {}
      const money = moneyRes?.content?.moneyTotal ?? moneyRes?.data?.moneyTotal ?? '';
      if (money !== '' && money !== undefined && money !== null) setGiftBalance(String(money));
      setGiftStatus(
        gifts.length ? t('已加载 {count} 个礼物', { count: gifts.length }) : t('礼物列表为空'),
      );
    } catch (err) {
      setGiftList([]);
      setGiftStatus(t('加载礼物失败：{error}', { error: errorMessage(err) }));
    }
  }, [roomPlayer, selectedRoom, t]);

  const sendRoomGift = useCallback(async () => {
    if (!giftSel) {
      setGiftStatus(t('请先选择礼物'));
      return;
    }
    const num = Math.max(1, Math.floor(Number(giftNum) || 1));

    if (giftMode === 'room' && giftTarget) {
      setGiftStatus(t('正在发送...'));
      try {
        const out = await pocketApi.sendMemberRoomGift({
          serverId: giftTarget.serverId,
          channelId: giftTarget.channelId,
          giftId: String(giftSel.giftId || giftSel.id || ''),
          giftNum: num,
          isPocketGift: Number(giftSel.isPocketGift || 0),
          unitPrice: Number(giftSel.money || giftSel.cost || giftSel.price || 0),
          acceptUserId: giftTarget.memberId,
        });
        setGiftStatus(
          t('已送出 {num} 个 {giftName}', {
            num,
            giftName: String(giftSel.giftName || giftSel.name || ''),
          }),
        );
        if (out.balance != null) setGiftBalance(String(out.balance));
      } catch (err) {
        setGiftStatus(t('送礼失败：{error}', { error: errorMessage(err) }));
      }
      return;
    }
    if (!roomPlayer) {
      setGiftStatus(t('请先选择礼物'));
      return;
    }
    const ownerId = String(selectedRoom?.id || '');
    const liveId = String(roomPlayer.liveId || '');
    setGiftStatus(t('正在发送...'));
    try {
      let crm = '';
      try {
        const one = await pocketApi.getLiveOne(liveId);
        crm = String(one?.content?.crm || '');
      } catch {}
      const giftNameText = String(giftSel.giftName || giftSel.name || '');
      const preferredCode = Number(roomPlayer.liveType) === 5 ? 7 : 0;
      const codes = Array.from(
        new Set([preferredCode, ...(giftNameText.includes('琴音生花') ? [5] : [])]),
      );
      let sent = false;
      let lastErr: unknown = null;
      for (const code of codes) {
        try {
          await pocketApi.sendGift({
            giftId: String(giftSel.giftId || giftSel.id),
            liveId,
            acceptUserId: ownerId,
            giftNum: num,
            crm,
            businessCode: code,
          });
          sent = true;
          break;
        } catch (e) {
          lastErr = e;
        }
      }
      if (!sent) throw lastErr || new Error(t('送礼失败'));
      setGiftStatus(t('已送出 {num} 个 {giftName}', { num, giftName: giftNameText }));
      const money = await pocketApi.getUserMoney().catch(() => null);
      if (money?.content?.moneyTotal !== undefined)
        setGiftBalance(String(money.content.moneyTotal));
    } catch (err) {
      setGiftStatus(t('送礼失败：{error}', { error: errorMessage(err) }));
    }
  }, [roomPlayer, selectedRoom, giftSel, giftNum, giftMode, giftTarget, t]);

  const loadRoomEssences = useCallback(async (channelId: string) => {
    if (!channelId || (roomGateRef.current && smallRoomQuestionEnabledRef.current)) {
      setRoomEssences([]);
      return;
    }
    setEssenceLoading(true);
    try {
      const res = await pocketApi.getEssenceMessages({ channelId });
      if (roomGateRef.current && smallRoomQuestionEnabledRef.current) {
        setRoomEssences([]);
        return;
      }
      const list = unwrapList(res, [
        'content.essenceMessageList',
        'content.messageList',
        'content.list',
        'content.data',
        'data.essenceMessageList',
        'data.messageList',
        'list',
        'data',
      ]);
      setRoomEssences(list as RoomMessageWire[]);
    } catch {
      setRoomEssences([]);
    } finally {
      setEssenceLoading(false);
    }
  }, []);

  const essenceChannelId = selectedRoom ? roomChannelId(selectedRoom, roomMode) : '';
  const isRoomGated = Boolean(roomGate && smallRoomQuestionEnabled);
  useEffect(() => {
    if (selectedRoomRef.current && roomModeRef.current === 'small') {
      qchatHistoryCursorRef.current = null;
    }
    if (!smallRoomQuestionEnabled && roomGateRef.current) {
      setRoomGate(null);
      setRoomGateError('');
    }
  }, [smallRoomQuestionEnabled]);
  useEffect(() => {
    if (isRoomGated) {
      setRoomEssences([]);
      return;
    }
    void loadRoomEssences(essenceChannelId);
  }, [essenceChannelId, isRoomGated, loadRoomEssences]);

  const handleSendRoomSticker = useCallback(
    async (sticker: RoomSticker) => {
      if (roomSendingRef.current) return;
      const followId = String(selectedRoom?.id || selectedRoom?.userId || '');
      if (followId && !followedIdsRef.current.has(followId)) {
        setRoomSendHint(t('关注后才能发房间消息'));
        return;
      }
      const target = { ...activeRoomRef.current };
      if (!target.channelId) {
        setRoomSendHint(t('房间未就绪'));
        return;
      }
      roomSendingRef.current = true;
      setRoomSending(true);
      setRoomSendHint('');
      try {
        const serverId =
          target.serverId && target.serverId !== '0'
            ? target.serverId
            : await pocketApi.resolveRoomServerId(target.channelId);
        if (!serverId || serverId === '0') throw new Error(t('缺少房间 serverId，无法发言'));
        if (activeRoomRef.current.channelId !== target.channelId) return;
        await sendRoomSticker(
          { serverId, channelId: target.channelId, bubbleId: sendBubbleId },
          sticker,
        );
        if (activeRoomRef.current.channelId !== target.channelId) return;

        roomAtBottomRef.current = true;
        setRoomAtBottom(true);
        setRoomFreezeKey(null);
        scheduleSendFollowupRefresh(target.channelId);
      } catch (err) {
        setRoomSendHint(errorMessage(err));
      } finally {
        roomSendingRef.current = false;
        setRoomSending(false);
      }
    },
    [sendBubbleId, t, selectedRoom?.id, selectedRoom?.userId, scheduleSendFollowupRefresh],
  );

  const handleSendRoomMessage = useCallback(
    async (rawText: string): Promise<boolean> => {
      const text = rawText.trim();
      if (!text || roomSendingRef.current) return false;

      const followId = String(selectedRoom?.id || selectedRoom?.userId || '');
      if (followId && !followedIdsRef.current.has(followId)) {
        setRoomSendHint(t('关注后才能发房间消息'));
        return false;
      }

      const target = activeRoomRef.current;
      const channelId = target.channelId;
      if (!channelId) {
        setRoomSendHint(t('房间未就绪'));
        return false;
      }
      roomSendingRef.current = true;
      setRoomSending(true);
      setRoomSendHint('');
      try {
        let serverId = target.serverId;
        if (!serverId || serverId === '0') {
          serverId = await pocketApi.resolveRoomServerId(channelId).catch(() => '');
        }
        if (!serverId || serverId === '0') {
          throw new Error(t('缺少房间 serverId，无法发言'));
        }
        if (activeRoomRef.current.channelId !== channelId) return false;
        const cleanReplyTarget = replyTarget
          ? {
              ...replyTarget,
              replyText: humanizeRawMessageText(String(replyTarget.replyText || '')),
            }
          : null;
        const sentMsgId = await sendRoomTextMessage(
          { serverId, channelId, bubbleId: sendBubbleId },
          text,
          cleanReplyTarget,
        );
        if (activeRoomRef.current.channelId !== channelId) return false;
        const sentAt = Date.now();
        const selfId = Number(currentUserId || currentUserIdRef.current) || 0;
        const optimisticMsgType = cleanReplyTarget ? 'REPLY' : 'TEXT';
        const optimisticReplyInfo = cleanReplyTarget
          ? {
              replyMessageId: String(cleanReplyTarget.replyMessageId),
              replyName: String(cleanReplyTarget.replyName || ''),
              replyText: String(cleanReplyTarget.replyText || ''),
              text,
            }
          : null;
        const selfAcc = getQChatSelfAccount();
        const optimistic: RoomMessageWire = {
          uuid: sentMsgId,
          msgId: sentMsgId,
          msgIdClient: sentMsgId,
          msgidClient: sentMsgId,
          ...(selfAcc ? { fromAccount: selfAcc } : {}),
          __selfSent: true,
          msgTime: sentAt,
          time: sentAt,
          msgType: optimisticMsgType,
          bodys: {
            text,
            messageType: optimisticMsgType,
            ...(optimisticReplyInfo ? { replyInfo: optimisticReplyInfo } : {}),
            user: { userId: selfId, nickName: selfName, avatar: selfAvatar },
          },
          extInfo: {
            messageType: optimisticMsgType,
            user: { userId: selfId, nickName: selfName, avatar: selfAvatar },
          },
          fromUserId: selfId,
          senderUserId: selfId,
          senderName: selfName,
          nickName: selfName,
          userAvatar: selfAvatar,
          channelId: Number(channelId) || 0,
          serverId: Number(serverId) || 0,
          __live: true,
        };
        setRoomMessages((prev) => {
          const merged = mergeMessages(prev, [optimistic]);
          roomMessagesRef.current = merged;
          return merged;
        });
        for (const sc of ['idol', 'all'] as const) {
          const k = `${channelId}_${sc}`;
          const existing = roomMessagesCache.current[k];
          if (existing) {
            roomMessagesCache.current[k] = {
              ...existing,
              messages: mergeMessages(existing.messages, [optimistic]),
            };
          }
        }
        setReplyTarget(null);
        roomAtBottomRef.current = true;
        setRoomAtBottom(true);
        setRoomFreezeKey(null);

        scheduleSendFollowupRefresh(channelId);
        return true;
      } catch (err) {
        setRoomSendHint(errorMessage(err));
        return false;
      } finally {
        roomSendingRef.current = false;
        setRoomSending(false);
      }
    },
    [
      currentUserId,
      selfAvatar,
      selfName,
      t,
      replyTarget,
      sendBubbleId,
      selectedRoom?.id,
      selectedRoom?.userId,
      scheduleSendFollowupRefresh,
    ],
  );

  const handleRoomMiniPlayer = useCallback(() => {
    const cur = roomPlayer;
    if (!cur?.url) return;

    let pos = 0;
    if (!cur.isLive) {
      try {
        const pst = usePlayerStore.getState();
        if (
          pst.source &&
          pst.source.url === cur.url &&
          (pst.state === 'playing' || pst.state === 'paused')
        ) {
          pos = Math.max(0, Number(pst.position) || 0);
        }
      } catch {}
    }
    const pst = usePlayerStore.getState();
    useMiniPlayerStore.getState().open({
      url: cur.url,
      title: cur.title,
      cover: cur.cover,
      isLive: !!cur.isLive,

      audioOnly: cur.type === 'audio',
      position: pos,

      aspectW: pst.detectedAspect?.w || roomVideoAspectRef.current?.w,
      aspectH: pst.detectedAspect?.h || roomVideoAspectRef.current?.h,
      isLandscape: pst.detectedAspect ? pst.detectedLandscape : undefined,

      backTo: {
        mode: cur.isLive ? 'live' : 'vod',
        playUrl: cur.url,
        playLiveId: cur.liveId ? String(cur.liveId) : undefined,
        playTitle: cur.title,
        playCover: cur.cover,
        playPosition: pos,
      },
    });
    closeRoomPlayer();
  }, [roomPlayer, closeRoomPlayer]);

  const [roomAnnouncement, setRoomAnnouncement] = useState('');
  const [roomAnnounceOpen, setRoomAnnounceOpen] = useState(false);
  useEffect(() => {
    const lid = roomPlayer?.isLive ? String(roomPlayer?.liveId || '') : '';
    if (!lid) {
      setRoomAnnouncement('');
      setRoomAnnounceOpen(false);
      return;
    }
    let alive = true;
    (async () => {
      const d = await pocketApi.getLiveOne(lid).catch(() => null);
      if (!alive) return;
      const c = (d?.content || d?.data || d || {}) as WireRecord;
      const ann = String(c?.announcement || '').trim();
      setRoomAnnouncement(ann);
      setRoomAnnounceOpen(!!ann);
    })();
    return () => {
      alive = false;
    };
  }, [roomPlayer?.isLive, roomPlayer?.liveId]);

  const finalizeCloseRoom = useCallback(
    (token: number) => {
      if (token !== closeSeqRef.current) return;
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      clearSendFollowupTimers();
      roomClosingRef.current = false;
      setRoomClosing(false);
      roomEnterPendingRef.current = false;
      searchScanSeqRef.current += 1;
      searchPausedByUserRef.current = false;
      useVoicePlayerStore.getState().stop();
      setTabBarHidden(false);
      setRoomSearchOpen(false);
      setRoomSearchQuery('');
      setDebouncedRoomSearch('');
      setRoomMsgTypeFilters([]);
      setRoomDateFilter('all');
      showFanMessagesRef.current = false;
      setShowFanMessages(false);
      setRoomFilterOpen(false);
      setDateJumpOpen(false);
      pendingScrollMsgIdRef.current = null;
      pendingScrollMsgTimeRef.current = null;
      setRoomToolsSheetOpen(false);
      loadingMoreMessagesRef.current = false;
      setLoadingMoreMessages(false);
      setSearchScanState({
        scanning: false,
        scannedCount: 0,
        pausedAtLimit: false,
        pausedByUser: false,
      });
      setSelectedRoom(null);
      startTransition(() => {
        setRoomPlayer(null);
        setRoomPlayerFullscreen(false);
        setShowRoomDanmakuList(false);
        setShowRoomDanmakuSettings(false);
        setPlayingMedia(null);
        setImagePreview(null);
        setScreenBackdrop(null);
        resetBgLayers();
        setRoomMeta({ name: '', bg: '' });
        setComposerResetSeq((v) => v + 1);
        setRoomSendHint('');
        setRoomGate(null);
        setRoomGateAnswer('');
        setRoomGateError('');
        setRoomGateSubmitting(false);
        roomMessagesChannelRef.current = '';
        setRoomMessages([]);
      });
    },
    [clearSendFollowupTimers, resetBgLayers, setScreenBackdrop, setTabBarHidden],
  );

  const returnToGlobalFeedRef = useRef(false);

  const closeRoom = useCallback(() => {
    if (roomClosingRef.current || !selectedRoomRef.current) return;
    const shouldReturnToGlobalFeed = returnToGlobalFeedRef.current;
    returnToGlobalFeedRef.current = false;
    notifyTransitionStart('room-overlay', 200);
    roomEnterPendingRef.current = false;
    if (roomEnterRafRef.current !== null) {
      cancelAnimationFrame(roomEnterRafRef.current);
      roomEnterRafRef.current = null;
    }
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    roomSearchInputRef.current?.blur();
    roomChatInputRef.current?.blur();
    Keyboard.dismiss();
    roomSeqRef.current += 1;
    searchScanSeqRef.current += 1;
    const closeToken = ++closeSeqRef.current;
    useVoicePlayerStore.getState().stop();
    activeChannelRef.current = '';
    roomMessagesChannelRef.current = '';
    activeRoomRef.current = { channelId: '', serverId: '', memberId: '' };
    if (roomPlayerRef.current || roomOrientationTouchedRef.current) {
      setLiveImmersiveMode(false);
    }
    if (roomOrientationTouchedRef.current) {
      roomOrientationTouchedRef.current = false;
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    }
    if (shouldReturnToGlobalFeed) {
      roomClosingRef.current = true;
      (navigation as any).navigate('GlobalFeedScreen');
      closeTimerRef.current = setTimeout(() => {
        roomEnter.value = 0;
        finalizeCloseRoom(closeToken);
      }, 220);
      return;
    }
    roomClosingRef.current = true;
    setRoomClosing(true);
    setTabBarHidden(false);
    if (reduceMotionRef.current) {
      roomEnter.value = 0;
      finalizeCloseRoom(closeToken);
      return;
    }
    closeTimerRef.current = setTimeout(() => {
      finalizeCloseRoom(closeToken);
    }, 200);
    roomEnter.value = withTiming(
      0,
      { duration: 145, easing: Easing.out(Easing.cubic) },
      (finished) => {
        if (finished) {
          runOnJS(finalizeCloseRoom)(closeToken);
        }
      },
    );
  }, [finalizeCloseRoom, navigation, roomEnter, setTabBarHidden]);
  closeRoomRef.current = closeRoom;

  const persistPinned = useCallback(
    (next: string[]) => {
      pinnedDirtyRef.current = true;
      pinnedRef.current = next;
      setPinned(next);
      pinnedWriteRef.current = pinnedWriteRef.current.then(async () => {
        try {
          await AsyncStorage.setItem('yaya_pinned_rooms', JSON.stringify(next));
        } catch (error: unknown) {
          showToast(t('置顶保存失败：{msg}', { msg: errorMessage(error) }));
        }
      });
    },
    [showToast, t],
  );

  const togglePin = useCallback(
    (memberId: string) => {
      const cur = pinnedRef.current;
      const willPin = !cur.includes(memberId);
      if (willPin) hapticSuccess();
      else hapticSelection();
      const next = willPin ? [...cur, memberId] : cur.filter((id) => id !== memberId);
      persistPinned(next);
    },
    [persistPinned],
  );

  const movePin = useCallback(
    (memberId: string, dir: -1 | 1) => {
      const cur = pinnedRef.current;
      const idx = cur.indexOf(memberId);
      const to = idx + dir;
      if (idx < 0 || to < 0 || to >= cur.length) return;
      hapticSelection();
      const next = [...cur];
      [next[idx], next[to]] = [next[to], next[idx]];
      persistPinned(next);
    },
    [persistPinned],
  );

  const toggleFollow = useCallback(
    async (member: Member) => {
      if (!token) {
        showToast(t('请先登录后再关注成员'));
        return;
      }
      const id = String(member.id || member.userId || '');
      if (!id || id === '0') {
        showToast(t('该成员缺少可关注的 ID'));
        return;
      }
      if (followBusyRef.current.has(id)) return;

      const isFollowing = followedIdsRef.current.has(id);
      const nextFollowedIds = new Set(followedIdsRef.current);
      if (isFollowing) nextFollowedIds.delete(id);
      else nextFollowedIds.add(id);
      followedIdsRef.current = nextFollowedIds;
      setFollowedIds(nextFollowedIds);
      mutateFollowedIdShared(token, id, !isFollowing);
      setFollowBusy((prev) => {
        const b = new Set(prev);
        b.add(id);
        return b;
      });
      try {
        if (isFollowing) await pocketApi.unfollowMember(id);
        else {
          await pocketApi.followMember(id);
          hapticSuccess();
        }
        showToast(
          isFollowing
            ? t('已取消关注 {name}', { name: member.ownerName })
            : t('已关注 {name}', { name: member.ownerName }),
        );

        setFollowed((prev) => {
          const exists = prev.some((p) => String(p.memberId) === id);
          const nextList = isFollowing
            ? prev.filter((p) => String(p.memberId) !== id)
            : exists
              ? prev
              : [{ memberId: id, member }, ...prev];
          void writeFollowedRoomsSnapshot(token, nextList);
          return nextList;
        });
        setTimeout(() => {
          loadFollowedRef.current(true);
        }, 600);
      } catch (e) {
        const revertedIds = new Set(followedIdsRef.current);
        if (isFollowing) revertedIds.add(id);
        else revertedIds.delete(id);
        followedIdsRef.current = revertedIds;
        setFollowedIds(revertedIds);
        mutateFollowedIdShared(token, id, isFollowing);
        showToast(t('操作失败：{msg}', { msg: errorMessage(e) }));
      } finally {
        setFollowBusy((prev) => {
          const b = new Set(prev);
          b.delete(id);
          return b;
        });
      }
    },
    [showToast, t, token],
  );

  useEffect(() => {
    AsyncStorage.getItem('yaya_pinned_rooms')
      .then((v) => {
        if (!v || pinnedDirtyRef.current) return;
        try {
          const parsed = JSON.parse(v);
          const next = Array.isArray(parsed) ? parsed.map(String) : [];
          pinnedRef.current = next;
          setPinned(next);
        } catch {
          if (pinnedDirtyRef.current) return;
          pinnedRef.current = [];
          setPinned([]);
        }
      })
      .catch(() => {});
  }, []);

  const loadFollowed = useCallback(
    async (silent = false, fromPull = false) => {
      const seq = ++loadFollowedSeqRef.current;
      if (!token) {
        setFollowed([]);
        setFollowedLoading(false);
        setListRefreshing(false);
        return;
      }
      if (!silent || followedRef.current.length === 0) setFollowedLoading(true);
      if (fromPull) setListRefreshing(true);
      if (!silent) inaccessibleSmallChannelsRef.current.clear();
      try {
        const livePromise = fetchLiveListShared({ force: !silent }).catch(() => null);
        const idsArr = await fetchFollowedIdsShared(token, { force: !silent });
        if (seq !== loadFollowedSeqRef.current) return;
        setFollowedIds(new Set(idsArr));
        const followedMembers = idsArr
          .map((id: string) => {
            const member = memberLookupRef.current.get(id.trim());
            return { memberId: id, member };
          })
          .filter((item): item is { memberId: string; member: Member } => !!item.member?.channelId);
        if (followedRef.current.length === 0 && followedMembers.length > 0) {
          setFollowed(followedMembers.map((item) => ({ ...item })));
        }
        const serverIds = Array.from(
          new Set(
            followedMembers
              .map((item) => Number(item.member?.serverId || 0))
              .filter((id: number) => id > 0),
          ),
        );
        const lastMsgsRes = serverIds.length ? await pocketApi.getLastMessages(serverIds) : null;
        if (seq !== loadFollowedSeqRef.current) return;
        const lastMsgs = unwrapList(lastMsgsRes, [
          'content.lastMsgList',
          'content.data',
          'data',
          'lastMsgList',
        ]);
        const prevByMember = new Map<string, FollowedRoom>();
        for (const prevItem of followedRef.current) {
          prevByMember.set(prevItem.memberId, prevItem);
        }
        const diskPreviews = await readRoomCachePreviews(token).catch(
          () => ({}) as Record<string, RoomMessageWire>,
        );
        if (seq !== loadFollowedSeqRef.current) return;
        const mappedFollowed = followedMembers.map((item) => {
          const prevEntry = prevByMember.get(item.memberId);
          const bigCid = String(item.member?.channelId || '').trim();
          const smallCid = String(item.member?.yklzId || '').trim();
          const resolvedBigMsg =
            sanitizeRoomPreview(findLastMessage(lastMsgs, item.member), item.member) ||
            sanitizeRoomPreview(prevEntry?.lastMessage, item.member) ||
            sanitizeRoomPreview(bigCid ? diskPreviews[bigCid] : null, item.member) ||
            null;
          const rawSmallMsg =
            sanitizeRoomPreview(findSmallLastMessage(lastMsgs, item.member), item.member) ||
            sanitizeRoomPreview(prevEntry?.lastSmallMessage, item.member) ||
            sanitizeRoomPreview(
              smallCid && smallCid !== '0' ? diskPreviews[smallCid] : null,
              item.member,
            ) ||
            null;
          const resolvedSmallMsg =
            rawSmallMsg && !isPollutedSmallPreview(rawSmallMsg, resolvedBigMsg, bigCid, smallCid)
              ? rawSmallMsg
              : null;
          return {
            ...item,
            lastMessage: resolvedBigMsg,
            lastSmallMessage: resolvedSmallMsg,
          };
        });
        recordPreviewTimesFromList(mappedFollowed);
        setFollowed(mappedFollowed);
        void writeFollowedRoomsSnapshot(token, mappedFollowed);
        lastRoomsLoadedAtRef.current = Date.now();

        const smallProbeCandidates = followedMembers.filter((item) => {
          const sid = String(item.member?.serverId || '').trim();
          if (!sid || sid === '0') return false;
          if (!silent) return true;
          return !smallRoomProbedRef.current.has(sid);
        });
        if (smallProbeCandidates.length) {
          setTimeout(() => {
            if (seq !== loadFollowedSeqRef.current) return;
            void (async () => {
              const discovered = new Map<
                string,
                { bigCid: string; smallCid: string; serverId: string; yklzChanged: boolean }
              >();
              const bgUrlsToWarm: string[] = [];
              let cursor = 0;
              const worker = async () => {
                while (cursor < smallProbeCandidates.length) {
                  if (seq !== loadFollowedSeqRef.current) return;
                  const target = smallProbeCandidates[cursor++];
                  const sid = String(target.member.serverId || '').trim();
                  if (!sid || sid === '0') continue;
                  smallRoomProbedRef.current.add(sid);
                  try {
                    const prevBig = String(target.member.channelId || '').trim();
                    const prevSmall = String(target.member.yklzId || '').trim();
                    const res = await refreshMemberRoomMapping(target.member, {
                      force: !silent,
                      ttlMs: 15 * 60 * 1000,
                    });
                    if (!res) continue;
                    for (const cid of [res.channelId, res.yklzId]) {
                      const bg = cid ? getRoomMetaCached(cid)?.bg : '';
                      if (bg) bgUrlsToWarm.push(bg);
                    }
                    const yklzChanged = Boolean(res.yklzId && res.yklzId !== prevSmall);
                    const bigChanged = Boolean(res.channelId && res.channelId !== prevBig);
                    if (res.changed || yklzChanged || bigChanged || (!prevSmall && res.yklzId)) {
                      discovered.set(target.memberId, {
                        bigCid: res.channelId || prevBig,
                        smallCid: res.yklzId || prevSmall,
                        serverId: res.serverId || sid,
                        yklzChanged,
                      });
                    }
                  } catch {}
                }
              };
              await Promise.all(
                Array.from({ length: Math.min(4, smallProbeCandidates.length) }, () => worker()),
              );
              if (bgUrlsToWarm.length) void warmRoomBgs(bgUrlsToWarm);
              if (!discovered.size || seq !== loadFollowedSeqRef.current) return;
              const smallQueryIds = Array.from(
                new Set(
                  Array.from(discovered.values())
                    .map(({ serverId }) => Number(serverId))
                    .filter((n) => n > 0),
                ),
              );
              const smallRes = smallQueryIds.length
                ? await pocketApi.getLastMessages(smallQueryIds).catch(() => null)
                : null;
              if (seq !== loadFollowedSeqRef.current) return;
              const smallMsgs = unwrapList(smallRes, [
                'content.lastMsgList',
                'content.data',
                'data',
                'lastMsgList',
              ]);
              setFollowed((prev) => {
                const next = prev.map((entry) => {
                  const hit = discovered.get(entry.memberId);
                  if (!hit || !entry.member) return entry;
                  const patchedMember: Member = {
                    ...entry.member,
                    ...(hit.bigCid ? { channelId: hit.bigCid } : {}),
                    ...(hit.smallCid ? { yklzId: hit.smallCid } : {}),
                    ...(hit.serverId ? { serverId: hit.serverId } : {}),
                  };
                  const resolvedBigMsg = sanitizeRoomPreview(entry.lastMessage, patchedMember);
                  const freshSmallPreview = hit.smallCid
                    ? sanitizeRoomPreview(
                        findSmallLastMessage(smallMsgs, patchedMember),
                        patchedMember,
                      )
                    : null;
                  const rawFallbackSmall = hit.yklzChanged
                    ? null
                    : sanitizeRoomPreview(entry.lastSmallMessage, patchedMember);
                  const candSmall = freshSmallPreview || rawFallbackSmall;
                  const safeSmall =
                    candSmall &&
                    !isPollutedSmallPreview(candSmall, resolvedBigMsg, hit.bigCid, hit.smallCid)
                      ? candSmall
                      : null;
                  return {
                    ...entry,
                    member: patchedMember,
                    lastSmallMessage: safeSmall,
                  };
                });
                recordPreviewTimesFromList(next);
                void writeFollowedRoomsSnapshot(token, next);
                return next;
              });
            })();
          }, 1200);
        }

        const onMicInputs = followedMembers
          .map((item) => ({
            memberId: item.memberId,
            name: String(
              item.member?.ownerName ||
                (item.member as (Member & { name?: string }) | undefined)?.name ||
                item.memberId,
            ),
            channelId: String(item.member?.channelId || ''),
            serverId: String(item.member?.serverId || ''),
            smallChannelId: String(item.member?.yklzId || ''),
            state: String(item.member?.state || ''),
          }))
          .filter((m) => m.channelId);

        if (onMicStartTimerRef.current) {
          clearTimeout(onMicStartTimerRef.current);
          onMicStartTimerRef.current = null;
        }
        if (onMicInputs.length && navigation.isFocused()) {
          onMicStartTimerRef.current = setTimeout(() => {
            onMicStartTimerRef.current = null;
            if (navigation.isFocused() && AppState.currentState === 'active') {
              useOnMicStore
                .getState()
                .scan(onMicInputs, { source: 'rooms', priorityIds: followedIdsRef.current });
            }
          }, 1100);
        }

        livePromise.then((res) => {
          if (!res || seq !== loadFollowedSeqRef.current) return;
          const liveItems = extractLiveItemsFromRes(res);
          if (!liveItems.length && liveNowRef.current.ids.size > 0) {
            liveEmptyTicksRef.current += 1;
            if (liveEmptyTicksRef.current < 2) return;
          } else {
            liveEmptyTicksRef.current = 0;
          }
          const nextLiveNow = collectLiveNowSets(liveItems);
          liveNowRef.current = nextLiveNow;
          setLiveNow(nextLiveNow);
        });
        if (!silent) showToast(t('已加载 {count} 个房间', { count: followedMembers.length }));
        setFollowedError('');
      } catch (e) {
        if (seq !== loadFollowedSeqRef.current) return;
        setFollowedError(errorMessage(e));
        if (!silent) showToast(t('加载失败：{msg}', { msg: errorMessage(e) }));
      } finally {
        if (seq === loadFollowedSeqRef.current) {
          setFollowedLoading(false);
          setListRefreshing(false);
        }
      }
    },
    [navigation, recordPreviewTimesFromList, showToast, t, token],
  );
  loadFollowedRef.current = loadFollowed;

  useEffect(() => {
    if (selectedRoom) return;
    let active = true;
    const refreshLiveAndMic = () => {
      if (!active) return;
      fetchLiveListShared()
        .then((res) => {
          if (!active) return;
          const liveItems = extractLiveItemsFromRes(res);
          if (!liveItems.length && liveNowRef.current.ids.size > 0) {
            liveEmptyTicksRef.current += 1;
            if (liveEmptyTicksRef.current < 2) return;
          } else {
            liveEmptyTicksRef.current = 0;
          }
          const nextLiveNow = collectLiveNowSets(liveItems);
          liveNowRef.current = nextLiveNow;
          setLiveNow(nextLiveNow);
        })
        .catch(() => {});
      const cur = followedRef.current;
      if (cur.length) {
        const onMicInputs = cur
          .map((item) => ({
            memberId: item.memberId,
            name: String(
              item.member?.ownerName ||
                (item.member as (Member & { name?: string }) | undefined)?.name ||
                item.memberId,
            ),
            channelId: String(item.member?.channelId || ''),
            serverId: String(item.member?.serverId || ''),
            smallChannelId: String(item.member?.yklzId || ''),
            state: String(item.member?.state || ''),
          }))
          .filter((m) => m.channelId);
        if (onMicInputs.length && navigation.isFocused()) {
          useOnMicStore
            .getState()
            .scan(onMicInputs, { source: 'rooms', priorityIds: followedIdsRef.current });
        }
      }
    };
    const refreshLastMessages = () => {
      if (!active) return;
      const cur = followedRef.current;
      if (!cur.length) return;
      const serverIds = Array.from(
        new Set(
          cur.map((item) => Number(item.member?.serverId || 0)).filter((id: number) => id > 0),
        ),
      );
      if (!serverIds.length) return;
      pocketApi
        .getLastMessages(serverIds)
        .then((res: unknown) => {
          if (!active) return;
          const lastMsgs = unwrapList(res, [
            'content.lastMsgList',
            'content.data',
            'data',
            'lastMsgList',
          ]);
          setFollowed((prev) => {
            const nextFollowed = prev.map((f) => {
              const bigCid = String(f.member?.channelId || '').trim();
              const smallCid = String(f.member?.yklzId || '').trim();
              const resolvedBig =
                sanitizeRoomPreview(findLastMessage(lastMsgs, f.member), f.member) ||
                sanitizeRoomPreview(f.lastMessage, f.member);
              const candSmall =
                sanitizeRoomPreview(findSmallLastMessage(lastMsgs, f.member), f.member) ||
                sanitizeRoomPreview(f.lastSmallMessage, f.member);
              return {
                ...f,
                lastMessage: resolvedBig,
                lastSmallMessage:
                  candSmall && !isPollutedSmallPreview(candSmall, resolvedBig, bigCid, smallCid)
                    ? candSmall
                    : null,
              };
            });
            recordPreviewTimesFromList(nextFollowed);
            return nextFollowed;
          });
        })
        .catch(() => {});
    };
    let lastTickAt = 0;
    let focusTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelFocusTimer = () => {
      if (focusTimer) {
        clearTimeout(focusTimer);
        focusTimer = null;
      }
    };
    const tick = () => {
      if (AppState.currentState !== 'active') return;
      if (!navigation.isFocused()) return;
      lastTickAt = Date.now();
      refreshLiveAndMic();
      refreshLastMessages();
    };
    const scheduleTickIfStale = () => {
      if (Date.now() - Math.max(lastTickAt, lastRoomsLoadedAtRef.current) < 20000) return;
      cancelFocusTimer();
      focusTimer = setTimeout(() => {
        focusTimer = null;
        if (active && navigation.isFocused()) tick();
      }, 950);
    };
    if (navigation.isFocused() && AppState.currentState === 'active') {
      scheduleTickIfStale();
    }
    const offFocus = navigation.addListener('focus', scheduleTickIfStale);
    const offBlur = navigation.addListener('blur', () => {
      cancelFocusTimer();
      if (onMicStartTimerRef.current) {
        clearTimeout(onMicStartTimerRef.current);
        onMicStartTimerRef.current = null;
      }
    });
    const appSub = AppState.addEventListener('change', (next) => {
      if (next === 'active' && navigation.isFocused()) scheduleTickIfStale();
      else cancelFocusTimer();
    });
    return () => {
      active = false;
      cancelFocusTimer();
      offFocus();
      offBlur();
      appSub.remove();
    };
  }, [navigation, recordPreviewTimesFromList, selectedRoom]);

  useEffect(() => {
    const curFollowed = followedRef.current;
    if (
      !token ||
      !showRoomListTime ||
      !roomTimeCacheLoaded ||
      selectedRoom ||
      !curFollowed.length
    ) {
      return;
    }
    type HydrateTarget = {
      channelId: string;
      serverId: string;
      preview: string;
      sig: string;
      isSmall: boolean;
      room?: Member;
    };
    const MESSAGE_LIST_PATHS = [
      'content.messageList',
      'content.message',
      'content.messages',
      'content.list',
      'data.messageList',
      'data.message',
      'messageList',
      'message',
      'messages',
      'list',
    ];
    let alive = false;
    let startTimer: ReturnType<typeof setTimeout> | null = null;
    const stopHydrate = () => {
      alive = false;
      if (startTimer) {
        clearTimeout(startTimer);
        startTimer = null;
      }
    };
    const startHydrate = () => {
      stopHydrate();
      const bigQueue: HydrateTarget[] = [];
      const smallQueue: HydrateTarget[] = [];
      for (const item of followedRef.current) {
        const m = item.member;
        const srv = String(m?.serverId || '');
        const bigCid = String(m?.channelId || '');
        const bigPreview = item.lastMessage ? messagePreviewText(item.lastMessage).trim() : '';
        if (bigCid && bigCid !== '0' && item.lastMessage && bigPreview) {
          const directMs = getMessageTime(item.lastMessage);
          const cached = roomTimeCacheRef.current[bigCid];
          const sig = `${bigCid}|${bigPreview}`;
          if (
            directMs <= 0 &&
            !(cached && cached.timeMs > 0 && cached.preview === bigPreview) &&
            !hydratedPreviewKeysRef.current.has(sig)
          ) {
            hydratedPreviewKeysRef.current.add(sig);
            bigQueue.push({
              channelId: bigCid,
              serverId: srv,
              preview: bigPreview,
              sig,
              isSmall: false,
              room: m,
            });
          }
        }
        const smallCid = String(m?.yklzId || '');
        const smallPreview = item.lastSmallMessage
          ? messagePreviewText(item.lastSmallMessage).trim()
          : '';
        if (
          smallCid &&
          smallCid !== '0' &&
          !inaccessibleSmallChannelsRef.current.has(smallCid) &&
          item.lastSmallMessage &&
          smallPreview
        ) {
          const directMs = getMessageTime(item.lastSmallMessage);
          const cached = roomTimeCacheRef.current[smallCid];
          const sig = `${smallCid}|${smallPreview}`;
          if (
            directMs <= 0 &&
            !(cached && cached.timeMs > 0 && cached.preview === smallPreview) &&
            !hydratedPreviewKeysRef.current.has(sig)
          ) {
            hydratedPreviewKeysRef.current.add(sig);
            smallQueue.push({
              channelId: smallCid,
              serverId: srv,
              preview: smallPreview,
              sig,
              isSmall: true,
              room: m,
            });
          }
        }
      }
      const queue = [...bigQueue, ...smallQueue];
      if (!queue.length) return;
      alive = true;
      let cursor = 0;
      const fetchLatestTime = async (target: HydrateTarget): Promise<number> => {
        if (target.room && isValidQChatIdPair(target.serverId, target.channelId)) {
          try {
            const rawList = await fetchQChatRoomHistory({
              serverId: target.serverId,
              channelId: target.channelId,
              beginTime: 0,
              endTime: 0,
              limit: 20,
              reverse: false,
            });
            if (!alive) return 0;
            const mapped = rawList.map((raw) => qchatToRoomMessage(raw, { live: false }));
            const { visible } = filterVisibleRoomMessages(mapped as RoomMessage[]);
            const memberMsgs = sortMessagesNewestFirst(
              visible.filter((m) => isQChatMemberMessage(m, target.room!, memberIdSetRef.current)),
            );
            return memberMsgs.length ? getMessageTime(memberMsgs[0]) : 0;
          } catch (err) {
            if (
              target.isSmall &&
              (isRoomPermissionDeniedError(err) || isRoomChannelMissingError(err))
            ) {
              throw err;
            }
            // QChat 不可用时回退 HTTP
          }
        }
        const ownerRes = await pocketApi.getLatestRoomMessage({
          channelId: target.channelId,
          serverId: target.serverId,
          fetchAll: false,
          timeout: target.isSmall ? 3000 : 4500,
        });
        if (!alive) return 0;
        const ownerList = sortMessagesNewestFirst(
          unwrapList(ownerRes, MESSAGE_LIST_PATHS).filter(
            (msg) => Boolean(msg) && !isHiddenControlMessage(msg),
          ),
        );
        const ownerTs = ownerList.length ? getMessageTime(ownerList[0]) : 0;
        if (ownerTs > 0 || target.isSmall) return ownerTs;

        const allRes = await pocketApi.getLatestRoomMessage({
          channelId: target.channelId,
          serverId: target.serverId,
          fetchAll: true,
          timeout: 4000,
        });
        if (!alive) return 0;
        const allList = sortMessagesNewestFirst(
          unwrapList(allRes, MESSAGE_LIST_PATHS).filter(
            (msg) => Boolean(msg) && !isHiddenControlMessage(msg),
          ),
        );
        const roomMember = target.room;
        if (!roomMember) return 0;
        const latestIdol = allList.find((msg) => isIdolMessage(msg, roomMember, true));
        return latestIdol ? getMessageTime(latestIdol) : 0;
      };
      const worker = async (workerIdx: number) => {
        while (alive && cursor < queue.length) {
          const ok = await waitForIdleSlot('background', () => alive);
          if (!ok || !alive || cursor >= queue.length) break;
          const budget = getTaskBudget('Rooms', 'roomTime');
          if (workerIdx >= budget.concurrency) {
            await new Promise<void>((r) => setTimeout(r, 260));
            continue;
          }
          const idx = cursor++;
          if (idx >= queue.length) break;
          const target = queue[idx];
          try {
            const ts = await fetchLatestTime(target);
            if (!alive) break;
            if (ts > 0) {
              recordRoomPreviewTime(target.channelId, ts, target.preview);
            }
          } catch (err) {
            if (
              target.isSmall &&
              (isRoomPermissionDeniedError(err) || isRoomChannelMissingError(err))
            ) {
              inaccessibleSmallChannelsRef.current.add(target.channelId);
            } else if (!target.isSmall && !alive) {
              hydratedPreviewKeysRef.current.delete(target.sig);
            }
          }
          if (alive && cursor < queue.length) {
            const gap = getTaskBudget('Rooms', 'roomTime').gapMs;
            if (gap > 0) await new Promise<void>((r) => setTimeout(r, gap));
          }
        }
      };
      startTimer = setTimeout(() => {
        startTimer = null;
        if (!alive) return;
        const workerCount = Math.min(ROOM_TIME_HYDRATE_CONCURRENCY, queue.length);
        for (let i = 0; i < workerCount; i += 1) {
          void worker(i);
        }
      }, ROOM_TIME_HYDRATE_START_DELAY_MS);
    };
    startHydrate();
    return () => {
      stopHydrate();
    };
  }, [
    followedWarmKey,
    recordRoomPreviewTime,
    roomTimeCacheLoaded,
    selectedRoom,
    showRoomListTime,
    token,
  ]);

  const followedFetchedRef = useRef(false);
  const followedMatchedMembersRef = useRef<Member[] | null>(null);
  const followedTokenRef = useRef(token);
  const hydratedSnapshotTokenRef = useRef('');

  useEffect(() => {
    if (followedTokenRef.current === token) return;
    followedTokenRef.current = token;
    followedFetchedRef.current = false;
    followedMatchedMembersRef.current = null;
    hydratedSnapshotTokenRef.current = '';
    hydratedPreviewKeysRef.current.clear();
    smallRoomProbedRef.current.clear();
    inaccessibleSmallChannelsRef.current.clear();
    roomMetaRevalidatedRef.current.clear();
    smallMissingRetriedRef.current.clear();
    roomMessagesCache.current = {};
    contiguousSyncedNewestRef.current = {};
    deletedRoomMsgIdsRef.current.clear();
    setFollowedError('');
    setRoomMsgError('');
    setRoomGate(null);
    setRoomGateAnswer('');
    setRoomGateError('');
    setRoomGateSubmitting(false);
    followedIdsRef.current = new Set();
    setFollowedIds(new Set());
    setFollowed([]);
    if (selectedRoomRef.current) {
      finalizeCloseRoom(++closeSeqRef.current);
    }
    if (members.length) loadFollowed(true);
  }, [token, members.length, loadFollowed, finalizeCloseRoom]);

  useEffect(() => {
    const trimmed = String(token || '').trim();
    if (!trimmed) return undefined;
    return subscribeFollowedIds((ids, tk) => {
      if (tk !== trimmed) return;
      followedIdsRef.current = ids;
      setFollowedIds(ids);
      setFollowed((prev) => {
        if (!prev.length && !followedFetchedRef.current) return prev;
        const filtered = prev.filter((item) => ids.has(String(item.memberId)));
        const existing = new Set(filtered.map((item) => String(item.memberId)));
        let changed = filtered.length !== prev.length;
        const additions: FollowedRoom[] = [];
        ids.forEach((id) => {
          if (existing.has(id)) return;
          const m = memberLookupRef.current.get(id.trim());
          if (m?.channelId) {
            additions.push({ memberId: id, member: m });
            changed = true;
          }
        });
        if (!changed) return prev;
        const nextList = additions.length ? [...additions, ...filtered] : filtered;
        void writeFollowedRoomsSnapshot(trimmed, nextList);
        return nextList;
      });
    });
  }, [token]);

  useEffect(() => {
    if (!token) {
      hydratedSnapshotTokenRef.current = '';
      return;
    }
    if (!members.length || hydratedSnapshotTokenRef.current === token) return;
    hydratedSnapshotTokenRef.current = token;
    let alive = true;
    void Promise.all([
      readFollowedRoomsSnapshot(token),
      hydrateFollowedIdsShared(token),
      readRoomCachePreviews(token).catch(() => ({}) as Record<string, RoomMessageWire>),
    ])
      .then(([snapRes, idsRes, diskPreviews]) => {
        if (!alive || followedTokenRef.current !== token) return;
        const snapMap = new Map(snapRes.entries.map((e) => [e.memberId, e]));
        const ids = idsRes.ids.length ? idsRes.ids : snapRes.entries.map((e) => e.memberId);
        if (!ids.length) return;
        setFollowedIds((prev) => (prev.size > 0 ? prev : new Set(ids)));
        if (followedRef.current.length > 0) return;
        const hydratedFollowed = ids
          .map((id) => {
            const member = memberLookupRef.current.get(id.trim());
            if (!member?.channelId) return null;
            const snap = snapMap.get(id);
            const bigCid = String(member.channelId || '').trim();
            const smallCid = String(member.yklzId || '').trim();
            const resolvedBigMsg =
              sanitizeRoomPreview(snap?.lastMessage as RoomMessageWire | undefined, member) ||
              sanitizeRoomPreview(bigCid ? diskPreviews[bigCid] : undefined, member) ||
              null;
            const rawSmallMsg =
              sanitizeRoomPreview(snap?.lastSmallMessage as RoomMessageWire | undefined, member) ||
              sanitizeRoomPreview(
                smallCid && smallCid !== '0' ? diskPreviews[smallCid] : undefined,
                member,
              ) ||
              null;
            const resolvedSmallMsg =
              rawSmallMsg && !isPollutedSmallPreview(rawSmallMsg, resolvedBigMsg, bigCid, smallCid)
                ? rawSmallMsg
                : null;
            return {
              memberId: id,
              member,
              lastMessage: resolvedBigMsg,
              lastSmallMessage: resolvedSmallMsg,
            } as FollowedRoom;
          })
          .filter((item): item is FollowedRoom => Boolean(item));
        if (!hydratedFollowed.length) return;
        recordPreviewTimesFromList(hydratedFollowed);
        setFollowed((prev) => (prev.length > 0 ? prev : hydratedFollowed));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [token, members, recordPreviewTimesFromList]);

  useEffect(() => {
    if (!members.length) return;
    if (followedFetchedRef.current && followedMatchedMembersRef.current === members) return;
    const firstFetch = !followedFetchedRef.current;
    followedFetchedRef.current = true;
    followedMatchedMembersRef.current = members;
    if (!firstFetch && followedRef.current.length > 0) {
      setFollowed((prev) =>
        prev.map((entry) => {
          const updated = memberLookupRef.current.get(String(entry.memberId).trim());
          if (!updated) return entry;
          const prevYklz = String(entry.member?.yklzId || '').trim();
          const nextYklz = String(updated.yklzId || '').trim();
          return prevYklz && prevYklz !== nextYklz
            ? { ...entry, member: updated, lastSmallMessage: null }
            : { ...entry, member: updated };
        }),
      );
      if (Date.now() - lastRoomsLoadedAtRef.current < 15000) return;
    }
    loadFollowed(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [members]);

  const syncRoomMappingToLocalState = useCallback(
    (
      targetId: string,
      res: {
        channelId: string;
        yklzId: string;
        serverId: string;
        changed?: boolean;
        clearedYklz?: boolean;
      },
    ) => {
      if (!targetId) return;
      const applyPatchToMember = (base: Member): Member => ({
        ...base,
        serverId: res.serverId || base.serverId,
        channelId: res.channelId || base.channelId,
        yklzId: res.clearedYklz ? '' : res.yklzId || base.yklzId,
      });
      if (String(selectedRoomRef.current?.id || '').trim() === targetId) {
        setSelectedRoom((prev) =>
          prev && String(prev.id || '').trim() === targetId ? applyPatchToMember(prev) : prev,
        );
      }
      setFollowed((prev) => {
        let didUpdate = false;
        const next = prev.map((entry) => {
          if (entry.memberId !== targetId || !entry.member) return entry;
          const nextYklzVal = res.clearedYklz
            ? ''
            : res.yklzId || String(entry.member.yklzId || '');
          const yklzChanged = String(entry.member.yklzId || '') !== nextYklzVal;
          if (
            String(entry.member.channelId || '') === (res.channelId || '') &&
            !yklzChanged &&
            String(entry.member.serverId || '') === (res.serverId || '')
          ) {
            return entry;
          }
          didUpdate = true;
          return {
            ...entry,
            member: applyPatchToMember(entry.member),
            ...(yklzChanged ? { lastSmallMessage: null } : null),
          };
        });
        const tkNow = tokenRef.current;
        if (didUpdate && tkNow) void writeFollowedRoomsSnapshot(tkNow, next);
        return didUpdate ? next : prev;
      });
    },
    [],
  );

  const handleSmallRoomAccessError = useCallback(
    async (params: {
      error: unknown;
      room: Member;
      channelId: string;
      seq: number;
      includeFans: boolean;
    }): Promise<boolean> => {
      const { error, room, channelId, seq, includeFans } = params;
      if (seq !== roomSeqRef.current || activeChannelRef.current !== channelId) {
        return false;
      }
      const isMissingErr = isRoomChannelMissingError(error);
      const isDeniedErr = isRoomPermissionDeniedError(error);
      if (!isMissingErr && !isDeniedErr) return false;
      if (!smallRoomQuestionEnabledRef.current && !isMissingErr) return false;

      inaccessibleSmallChannelsRef.current.add(channelId);
      roomNextTimeRef.current = 0;
      hasMoreMessagesRef.current = false;
      setRoomNextTime(0);
      setHasMoreMessages(false);

      const tryRefreshMissingSmall = async (): Promise<boolean> => {
        const targetId = String(room.id || '').trim();
        const retryKey = `${targetId}:${channelId}`;
        if (!targetId || smallMissingRetriedRef.current.has(retryKey)) {
          return false;
        }
        smallMissingRetriedRef.current.add(retryKey);
        const probed = await refreshMemberRoomMapping(room, {
          force: true,
          droppedYklzId: channelId,
        }).catch(() => null);
        if (seq !== roomSeqRef.current) return true;
        if (probed && (probed.changed || probed.clearedYklz)) {
          syncRoomMappingToLocalState(targetId, probed);
        }
        if (probed?.yklzId && probed.yklzId !== channelId) {
          void openRoomRef.current(
            {
              ...room,
              serverId: probed.serverId || room.serverId,
              channelId: probed.channelId || room.channelId,
              yklzId: probed.yklzId,
            },
            'small',
            includeFans,
            'internal',
          );
          return true;
        }
        return false;
      };

      const applyGate = (gate: Exclude<RoomGateInfo, { kind: 'open' }>) => {
        setRoomSearchOpen(false);
        setRoomSearchQuery('');
        setDebouncedRoomSearch('');
        setRoomFilterOpen(false);
        setRoomGate(gate);
        setRoomMsgError('');
      };

      if (isMissingErr) {
        if (await tryRefreshMissingSmall()) return true;
        if (seq !== roomSeqRef.current || activeChannelRef.current !== channelId) return true;
        applyGate({ kind: 'missing', message: errorMessage(error), status: 500 });
        return true;
      }

      const gate = await pocketApi.getRoomGateInfo(channelId).catch(() => ({
        kind: 'forbidden' as const,
        message: errorMessage(error),
        status: 403,
      }));
      if (seq !== roomSeqRef.current || activeChannelRef.current !== channelId) return true;
      if (gate.kind === 'missing') {
        if (await tryRefreshMissingSmall()) return true;
        if (seq !== roomSeqRef.current || activeChannelRef.current !== channelId) return true;
        applyGate(gate);
      } else if (gate.kind !== 'open') {
        applyGate(gate);
      } else {
        applyGate({ kind: 'forbidden', message: errorMessage(error), status: 403 });
      }
      return true;
    },
    [syncRoomMappingToLocalState],
  );

  const fetchQChatRoomHistoryPage = useCallback(
    async (params: {
      room: Member;
      channelId: string;
      includeFans: boolean;
      beginTime?: number;
      endTime?: number;
      excludeMsgId?: string;
      limit?: number;
      maxPages?: number;
    }) => {
      const {
        room,
        channelId,
        includeFans,
        beginTime = 0,
        endTime = 0,
        excludeMsgId,
        limit = 100,
        maxPages,
      } = params;
      const serverId = String(room.serverId || '').trim();
      const safeBeginTime = beginTime > 0 ? Math.trunc(beginTime) : 0;
      const effectiveMaxPages = Math.max(
        1,
        maxPages ?? (safeBeginTime > 0 ? 4 : includeFans ? 1 : 4),
      );
      const TARGET_MEMBER_MSGS = 12;

      const visited = new Set<string>();
      const seenMsgKeys = new Set<string>();
      const accumulated: RoomMessage[] = [];
      const deletedIdsToRemember = new Set<string>();
      const effectiveMemberIdSet =
        memberIdSetRef.current.size > 0
          ? memberIdSetRef.current
          : buildMemberIdSet(useMemberStore.getState().members);
      let curEndTime = endTime > 0 ? Math.trunc(endTime) : 0;
      let curExclude =
        excludeMsgId && QCHAT_POSITIVE_ID_RE.test(excludeMsgId) ? excludeMsgId : undefined;
      let pagesRead = 0;
      let totalRawCount = 0;
      let lastNextTime = 0;
      let lastOldestRawTime = 0;
      let lastExcludeMsgId: string | undefined;
      let lastHasMore = false;

      while (pagesRead < effectiveMaxPages) {
        if (curEndTime > 0 && safeBeginTime > curEndTime) {
          lastHasMore = false;
          break;
        }
        const rawList = await fetchQChatRoomHistory({
          serverId,
          channelId,
          beginTime: safeBeginTime,
          endTime: curEndTime,
          excludeMsgId: curExclude,
          limit,
          reverse: false,
        });
        pagesRead += 1;
        totalRawCount += rawList.length;

        const mapped = rawList.map((raw) => qchatToRoomMessage(raw, { live: false }));
        const { visible: rawVisible, deletedIdsFound } = filterVisibleRoomMessages(
          mapped as RoomMessage[],
          deletedRoomMsgIdsRef.current,
        );
        for (const id of deletedIdsFound) deletedIdsToRemember.add(id);
        const filtered = includeFans
          ? rawVisible
          : rawVisible.filter((m) =>
              isQChatMemberMessage(m, room, effectiveMemberIdSet, true, currentUserIdRef.current),
            );
        for (const msg of filtered) {
          const key = messageKey(msg);
          if (seenMsgKeys.has(key)) continue;
          seenMsgKeys.add(key);
          accumulated.push(msg);
        }

        const oldest = rawList.length > 0 ? rawList[rawList.length - 1] : null;
        const oldestTime = oldest ? Number(oldest.time) || 0 : 0;
        const rawOldestExclude = String(oldest?.msgIdServer || '').trim();
        const nextExcludeMsgId = QCHAT_POSITIVE_ID_RE.test(rawOldestExclude)
          ? rawOldestExclude
          : undefined;
        const nextCursorTime = nextExcludeMsgId
          ? oldestTime
          : oldestTime > 0
            ? Math.max(1, oldestTime - 1)
            : 0;
        lastNextTime = nextCursorTime;
        if (oldestTime > 0) lastOldestRawTime = oldestTime;
        lastExcludeMsgId = nextExcludeMsgId;
        lastHasMore = rawList.length >= limit && oldestTime > 0;

        if (!lastHasMore) break;
        const visitKey = `${oldestTime}:${rawOldestExclude}`;
        if (visited.has(visitKey)) {
          lastHasMore = false;
          break;
        }
        visited.add(visitKey);

        if (safeBeginTime > 0) {
          if (oldestTime <= safeBeginTime) break;
        } else if (includeFans || accumulated.length >= TARGET_MEMBER_MSGS) {
          break;
        }

        curEndTime = nextCursorTime;
        curExclude = nextExcludeMsgId;
      }

      if (deletedIdsToRemember.size) {
        rememberDeletedMsgIds(Array.from(deletedIdsToRemember));
      }
      const sorted = tagMessagesChannel(sortMessagesNewestFirst(accumulated), channelId);
      return {
        list: sorted,
        rawCount: totalRawCount,
        nextTime: lastNextTime,
        oldestRawTime: lastOldestRawTime,
        excludeMsgId: lastExcludeMsgId,
        hasMore: lastHasMore,
      };
    },
    [rememberDeletedMsgIds],
  );

  const openRoom = useCallback(
    async (
      inputRoom: Member,
      nextMode: RoomMode = 'big',
      includeFans = false,
      mode: 'internal' | 'enter' = 'enter',
      fromGlobalFeed = false,
      targetMsg?: { msgId?: string; msgTime?: number },
    ) => {
      if (mode === 'enter') {
        returnToGlobalFeedRef.current = Boolean(fromGlobalFeed);
        Keyboard.dismiss();
        setSearchOpen((prev) => (prev ? false : prev));
        setMemberBrowseOpen((prev) => (prev ? false : prev));
        setSearchQuery((prev) => (prev ? '' : prev));
      }

      const roomOpenStart = Date.now();
      let room: Member = inputRoom;
      const matched = memberLookupRef.current.get(String(room.id || '').trim());
      if (matched) {
        room = {
          ...room,
          channelId:
            matched.channelId && matched.channelId !== '0' ? matched.channelId : room.channelId,
          yklzId: matched.yklzId && matched.yklzId !== '0' ? matched.yklzId : room.yklzId,
          serverId: matched.serverId && matched.serverId !== '0' ? matched.serverId : room.serverId,
        };
      }
      if (nextMode === 'small' && !roomChannelId(room, 'small')) {
        const preSeq = roomSeqRef.current;
        const probed = await refreshMemberRoomMapping(room, { force: true }).catch(() => null);
        if (roomSeqRef.current !== preSeq) return;
        if (probed?.yklzId) {
          room = {
            ...room,
            channelId: probed.channelId || room.channelId,
            yklzId: probed.yklzId,
            serverId: probed.serverId || room.serverId,
          };
        }
      }
      const channelId = roomChannelId(room, nextMode);
      if (!channelId) {
        showToast(
          nextMode === 'small'
            ? t('这个成员缺少小房间 channelId，无法打开小房间。')
            : t('这个成员缺少大房间 channelId，无法打开房间。'),
        );
        return;
      }
      clearSendFollowupTimers();
      if (mode === 'enter') {
        notifyTransitionStart('room-overlay', 200);
        const shouldAnimateEnter = !selectedRoomRef.current || roomClosingRef.current;
        if (closeTimerRef.current) {
          clearTimeout(closeTimerRef.current);
          closeTimerRef.current = null;
        }
        if (roomEnterRafRef.current !== null) {
          cancelAnimationFrame(roomEnterRafRef.current);
          roomEnterRafRef.current = null;
        }
        closeSeqRef.current += 1;
        roomClosingRef.current = false;
        setRoomClosing(false);
        if (fromGlobalFeed) {
          roomEnterPendingRef.current = false;
          roomEnter.value = 1;
        } else if (shouldAnimateEnter) {
          roomEnter.value = 0;
          roomEnterPendingRef.current = true;
        }
      }
      setSelectedRoom(room);
      lastRoomPushAtRef.current = 0;
      roomPushCountRef.current = 0;
      const openSeq = ++roomSeqRef.current;
      searchScanSeqRef.current += 1;
      historyInFlightRef.current = null;
      loadingMoreMessagesRef.current = false;
      setLoadingMoreMessages(false);
      const prevChannel = activeChannelRef.current;
      const prevVisibleMsgs =
        prevChannel && prevChannel !== channelId && roomMessagesChannelRef.current === prevChannel
          ? roomMessagesRef.current
          : [];
      const channelChanged = prevChannel !== channelId;
      const scopeChanged = showFanMessagesRef.current !== includeFans;
      showFanMessagesRef.current = includeFans;
      if (scrollToIndexRetryTimerRef.current) {
        clearTimeout(scrollToIndexRetryTimerRef.current);
        scrollToIndexRetryTimerRef.current = null;
      }
      scrollToIndexRetryCountRef.current = 0;
      if (channelChanged || scopeChanged || mode === 'internal') {
        lastRoomScrollRef.current = { y: 0, contentH: 0, layoutH: 0 };
        roomScrollGuardUntilRef.current = Date.now() + 500;
      }
      if ((prevChannel || mode === 'enter') && channelChanged) {
        useVoicePlayerStore.getState().stop();
      }
      activeChannelRef.current = channelId;

      activeRoomRef.current = {
        channelId,
        serverId: String(room.serverId || ''),
        memberId: String(room.id || ''),
      };

      {
        const sidStr = String(room.serverId || '').trim();
        const cidStr = String(channelId || '').trim();
        if (sidStr && sidStr !== '0' && cidStr && cidStr !== '0') {
          void subscribeRoomChannel(sidStr, cidStr).then((ok) => {
            if (!ok) {
              if (!isQChatConnected()) {
                logInfo(`[qchat] joinChannel 已排队等待 QChat 连接 sid=${sidStr} cid=${cidStr}`);
              } else {
                logWarn(`[qchat] joinChannel 未成功 sid=${sidStr} cid=${cidStr}`);
              }
            }
          });
        }
      }

      if (channelChanged) {
        const earlyMeta = getRoomMetaCached(channelId);
        if (mode === 'internal') {
          if (earlyMeta?.bg) {
            setRoomMeta({
              name: earlyMeta.name || room.ownerName || '',
              bg: normalizeBgUrl(earlyMeta.bg),
            });
          } else if (earlyMeta && roomMetaRevalidatedRef.current.has(channelId)) {
            setRoomMeta({
              name: earlyMeta.name || room.ownerName || '',
              bg: '',
            });
          } else {
            setRoomMeta((prev) => ({
              name: earlyMeta?.name || room.ownerName || '',
              bg: prev.bg,
            }));
          }
        } else {
          setRoomMeta(
            earlyMeta
              ? {
                  name: earlyMeta.name || room.ownerName || '',
                  bg: normalizeBgUrl(earlyMeta.bg),
                }
              : { name: room.ownerName || '', bg: '' },
          );
          setComposerResetSeq((v) => v + 1);
          setRoomSendHint('');
        }
      }
      searchPausedByUserRef.current = false;
      setRoomSearchQuery('');
      setDebouncedRoomSearch('');
      if (channelChanged) {
        setRoomMsgTypeFilters([]);
        setRoomDateFilter('all');
        setRoomFilterOpen(false);
        setDateJumpOpen(false);
        pendingScrollMsgIdRef.current = null;
        pendingScrollMsgTimeRef.current = null;
        setRoomToolsSheetOpen(false);
      } else if (scopeChanged && !targetMsg?.msgId && !targetMsg?.msgTime) {
        pendingScrollMsgIdRef.current = null;
        pendingScrollMsgTimeRef.current = null;
      }
      if (targetMsg?.msgId || targetMsg?.msgTime) {
        pendingScrollMsgIdRef.current = targetMsg.msgId ? String(targetMsg.msgId).trim() : null;
        pendingScrollMsgTimeRef.current =
          typeof targetMsg.msgTime === 'number' && Number.isFinite(targetMsg.msgTime)
            ? targetMsg.msgTime
            : null;
      }
      setSearchScanState({
        scanning: false,
        scannedCount: 0,
        pausedAtLimit: false,
        pausedByUser: false,
      });
      setPlayingMedia(null);
      setImagePreview(null);
      const bigCidForPolluteCheck = nextMode === 'small' ? String(room.channelId || '').trim() : '';
      const memBigMsgs =
        bigCidForPolluteCheck && bigCidForPolluteCheck !== channelId
          ? [
              ...prevVisibleMsgs,
              ...(roomMessagesCache.current[`${bigCidForPolluteCheck}_idol`]?.messages || []),
              ...(roomMessagesCache.current[`${bigCidForPolluteCheck}_all`]?.messages || []),
            ]
          : [];
      const cacheKey = `${channelId}_${includeFans ? 'all' : 'idol'}`;
      const cached = roomMessagesCache.current[cacheKey];
      const siblingScopeMsgs = !includeFans
        ? [
            ...(!channelChanged && roomMessagesChannelRef.current === channelId
              ? roomMessagesRef.current
              : []),
            ...(roomMessagesCache.current[`${channelId}_all`]?.messages || []),
          ].filter(
            (m) =>
              Boolean(m) &&
              !isHiddenControlMessage(m) &&
              !matchesDeletedMessageId(m, deletedRoomMsgIdsRef.current) &&
              resolveRoomMessageRole(
                m,
                room,
                false,
                currentUserIdRef.current,
                memberIdSetRef.current,
              ) !== 'fan',
          )
        : [];
      const rawCachedList =
        cached && cached.messages.length > 0
          ? siblingScopeMsgs.length > 0
            ? mergeMessages(cached.messages, siblingScopeMsgs)
            : cached.messages
          : siblingScopeMsgs;
      let cachedVisible =
        rawCachedList.length > 0
          ? mergeMessages(
              [] as RoomMessage[],
              filterVisibleRoomMessages(rawCachedList, deletedRoomMsgIdsRef.current).visible,
            )
          : [];
      if (
        nextMode === 'small' &&
        bigCidForPolluteCheck &&
        bigCidForPolluteCheck !== channelId &&
        cachedVisible.length > 0
      ) {
        const strippedMem = stripPollutedSmallRoomMessages(cachedVisible, {
          smallChannelId: channelId,
          bigChannelId: bigCidForPolluteCheck,
          bigMessages: memBigMsgs,
        });
        if (strippedMem.removedCount > 0) {
          cachedVisible = strippedMem.cleaned;
          if (strippedMem.cleaned.length === 0) {
            delete roomMessagesCache.current[cacheKey];
            delete lastPersistedCacheSigRef.current[cacheKey];
            if (tokenRef.current) void clearRoomCache(tokenRef.current, channelId);
          } else if (roomMessagesCache.current[cacheKey]) {
            roomMessagesCache.current[cacheKey] = {
              ...roomMessagesCache.current[cacheKey],
              messages: strippedMem.cleaned,
            };
          }
        }
      }

      if (mode === 'internal') {
        roomMessagesChannelRef.current = channelId;
        if (cachedVisible.length > 0) {
          roomMessagesRef.current = cachedVisible;
          setRoomMessages(cachedVisible);
          scheduleRoomImagePrefetch(cachedVisible);
          setRoomLoadedOnce(true);
          setLoading(false);
          roomNextTimeRef.current = cached?.nextTime ?? 0;
          hasMoreMessagesRef.current = Boolean(cached?.hasMore);
          setRoomNextTime(cached?.nextTime ?? 0);
          setHasMoreMessages(Boolean(cached?.hasMore));
        } else {
          roomMessagesRef.current = [];
          setRoomMessages([]);
          setRoomLoadedOnce(false);
          setLoading(true);
          roomNextTimeRef.current = 0;
          hasMoreMessagesRef.current = false;
          setRoomNextTime(0);
          setHasMoreMessages(false);
        }
      } else if (channelChanged || scopeChanged) {
        roomMessagesChannelRef.current = channelId;
        if (cachedVisible.length > 0) {
          roomMessagesRef.current = cachedVisible;
          setRoomMessages(cachedVisible);
          scheduleRoomImagePrefetch(cachedVisible);
          setRoomLoadedOnce(true);
          setLoading(false);
          roomNextTimeRef.current = cached?.nextTime ?? 0;
          hasMoreMessagesRef.current = Boolean(cached?.hasMore);
          setRoomNextTime(cached?.nextTime ?? 0);
          setHasMoreMessages(Boolean(cached?.hasMore));
        } else {
          roomMessagesRef.current = [];
          setRoomMessages([]);
          setLoading(true);
          setRoomLoadedOnce(false);
          roomNextTimeRef.current = 0;
          hasMoreMessagesRef.current = false;
          setRoomNextTime(0);
          setHasMoreMessages(false);
        }
      }
      setRoomMsgError('');
      setRoomGate(null);
      setRoomGateAnswer('');
      setRoomGateError('');
      setRoomGateSubmitting(false);
      qchatHistoryCursorRef.current = null;

      roomAtBottomRef.current = true;
      setRoomAtBottom(true);
      setRoomFreezeKey(null);
      setRoomMode(nextMode);
      setShowFanMessages(includeFans);

      const fallbackCid = nextMode === 'small' ? room.channelId : undefined;
      const siblingCid = nextMode === 'big' ? room.yklzId : room.channelId;
      const cleanSiblingCid =
        siblingCid && String(siblingCid) !== '0' && String(siblingCid) !== 'undefined'
          ? String(siblingCid)
          : '';
      const cachedMeta = getRoomMetaCached(channelId);
      if (cachedMeta?.bg) void ensureBgCached(cachedMeta.bg);

      if (!cachedMeta || !roomMetaRevalidatedRef.current.has(channelId)) {
        void fetchAndCacheRoomMeta(channelId, fallbackCid, room.serverId).then(({ meta }) => {
          if (!meta) return;
          if (activeChannelRef.current !== channelId) return;
          setRoomMeta({
            name: meta.name || room.ownerName || '',
            bg: normalizeBgUrl(meta.bg),
          });
        });
      }

      if (cleanSiblingCid && cleanSiblingCid !== channelId) {
        const sibCached = getRoomMetaCached(cleanSiblingCid);
        if (sibCached?.bg) void ensureBgCached(sibCached.bg);
        if (!roomMetaRevalidatedRef.current.has(cleanSiblingCid)) {
          const targetMemberId = String(room.id || '');
          setTimeout(() => {
            if (activeRoomRef.current.memberId !== targetMemberId) return;
            void fetchAndCacheRoomMeta(
              cleanSiblingCid,
              nextMode === 'big' ? channelId : undefined,
              room.serverId,
            );
          }, 120);
        }
      }

      if (String(room.id || '').trim()) {
        const roomSnapshot = room;
        void refreshMemberRoomMapping(roomSnapshot, {
          force: false,
          ttlMs: nextMode === 'small' ? 60_000 : 5 * 60_000,
        }).then((res) => {
          if (!res || !res.changed) return;
          const targetId = String(roomSnapshot.id || '').trim();
          const patchedRoom: Member = {
            ...roomSnapshot,
            serverId: res.serverId || roomSnapshot.serverId,
            channelId: res.channelId || roomSnapshot.channelId,
            yklzId: res.yklzId || roomSnapshot.yklzId,
          };
          syncRoomMappingToLocalState(targetId, res);
          if (
            activeRoomRef.current.memberId === targetId &&
            roomModeRef.current === 'small' &&
            res.yklzId &&
            activeChannelRef.current !== res.yklzId
          ) {
            void openRoomRef.current(patchedRoom, 'small', showFanMessagesRef.current, 'internal');
          }
        });
      }

      let networkResolved = false;
      let triedQChatInOpen = false;
      try {
        const openToken = tokenRef.current;
        const openEpoch = nimEpochRef.current;
        const diskPromise =
          !cachedVisible.length && roomCacheLimitRef.current > 0 && openToken
            ? readCachedRoomMessages(openToken, channelId, includeFans ? 'all' : 'idol')
                .then(async (diskPayload) => {
                  if (!diskPayload?.messages?.length) return diskPayload;
                  let resolvedPayload = diskPayload;
                  let diskVisible = mergeMessages(
                    [] as RoomMessage[],
                    filterVisibleRoomMessages(
                      diskPayload.messages as RoomMessage[],
                      deletedRoomMsgIdsRef.current,
                    ).visible,
                  );
                  if (
                    nextMode === 'small' &&
                    bigCidForPolluteCheck &&
                    bigCidForPolluteCheck !== channelId &&
                    diskVisible.length > 0
                  ) {
                    let bigMsgsForCheck: RoomMessageWire[] = memBigMsgs;
                    if (bigMsgsForCheck.length === 0) {
                      const [bigIdolDisk, bigAllDisk] = await Promise.all([
                        readCachedRoomMessages(openToken, bigCidForPolluteCheck, 'idol').catch(
                          () => null,
                        ),
                        readCachedRoomMessages(openToken, bigCidForPolluteCheck, 'all').catch(
                          () => null,
                        ),
                      ]);
                      bigMsgsForCheck = [
                        ...(bigIdolDisk?.messages || []),
                        ...(bigAllDisk?.messages || []),
                      ];
                    }
                    const strippedDisk = stripPollutedSmallRoomMessages(diskVisible, {
                      smallChannelId: channelId,
                      bigChannelId: bigCidForPolluteCheck,
                      bigMessages: bigMsgsForCheck,
                    });
                    if (strippedDisk.removedCount > 0) {
                      diskVisible = strippedDisk.cleaned;
                      delete lastPersistedCacheSigRef.current[cacheKey];
                      if (diskVisible.length === 0) {
                        void clearRoomCache(openToken, channelId);
                        return null;
                      }
                      resolvedPayload = {
                        ...diskPayload,
                        messages: diskVisible as RoomMessageWire[],
                      };
                      const limitNow = roomCacheLimitRef.current;
                      if (limitNow > 0) {
                        void writeCachedRoomMessages(
                          openToken,
                          channelId,
                          diskPayload.scope,
                          {
                            memberId: diskPayload.memberId,
                            nextTime: diskPayload.nextTime,
                            hasMore: diskPayload.hasMore,
                            messages: diskVisible as RoomMessageWire[],
                          },
                          limitNow,
                        );
                      }
                    }
                  }
                  if (
                    !networkResolved &&
                    openSeq === roomSeqRef.current &&
                    activeChannelRef.current === channelId &&
                    diskVisible.length > 0 &&
                    roomMessagesRef.current.length === 0
                  ) {
                    const diskContigMs = Number(resolvedPayload.contiguousNewestMs || 0);
                    if (diskContigMs > 0) {
                      contiguousSyncedNewestRef.current[cacheKey] = diskContigMs;
                    }
                    lastPersistedCacheSigRef.current[cacheKey] = `${roomCachePersistSig(
                      channelId,
                      includeFans ? 'all' : 'idol',
                      diskVisible,
                      resolvedPayload.nextTime || 0,
                      resolvedPayload.hasMore,
                    )}|c:${diskContigMs}`;
                    roomMessagesChannelRef.current = channelId;
                    roomMessagesRef.current = diskVisible;
                    roomNextTimeRef.current = resolvedPayload.nextTime || 0;
                    hasMoreMessagesRef.current = resolvedPayload.hasMore;
                    setRoomMessages(diskVisible);
                    scheduleRoomImagePrefetch(diskVisible);
                    setRoomNextTime(resolvedPayload.nextTime || 0);
                    setHasMoreMessages(resolvedPayload.hasMore);
                    setRoomLoadedOnce(true);
                    setLoading(false);
                    roomMessagesCache.current[cacheKey] = {
                      messages: diskVisible,
                      nextTime: resolvedPayload.nextTime || 0,
                      hasMore: resolvedPayload.hasMore,
                      contiguousNewestMs: diskContigMs > 0 ? diskContigMs : undefined,
                    };
                  }
                  return resolvedPayload;
                })
                .catch(() => null)
            : Promise.resolve(null);
        const userInfoPromise = !currentUserIdRef.current
          ? pocketApi.getNimLoginInfo().catch(() => null)
          : Promise.resolve(null);
        const canUseQChat = isValidQChatIdPair(room.serverId, channelId);
        // 「只看成员」优先走口袋官方 /homeowner 服务端直滤接口（避免热闹大房 QChat 被粉丝消息刷屏截断），
        // HTTP 异常时再自动降级 QChat；「含粉丝」模式优先走 QChat 完整流。
        const useQChatDirect =
          canUseQChat &&
          includeFans &&
          !(nextMode === 'small' && smallRoomQuestionEnabledRef.current);
        let usedQChatSource = false;
        let qchatMeta: {
          nextTime: number;
          excludeMsgId?: string;
          hasMore: boolean;
          oldestRawTime: number;
        } | null = null;
        let list: unknown[] = [];
        let res: unknown = null;

        const selfQChatSupplementPromise =
          !includeFans &&
          canUseQChat &&
          !(nextMode === 'small' && smallRoomQuestionEnabledRef.current)
            ? fetchQChatRoomHistory({
                serverId: String(room.serverId || '').trim(),
                channelId,
                beginTime: 0,
                endTime: 0,
                limit: 30,
                reverse: false,
              })
                .then((rawList) => {
                  const mapped = rawList.map((raw) => qchatToRoomMessage(raw, { live: false }));
                  const { visible } = filterVisibleRoomMessages(
                    mapped as RoomMessage[],
                    deletedRoomMsgIdsRef.current,
                  );
                  return tagMessagesChannel(visible, channelId);
                })
                .catch(() => [] as RoomMessage[])
            : Promise.resolve([] as RoomMessage[]);

        const [userInfo, fetched, diskPayload, selfQChatMsgs] = await Promise.all([
          userInfoPromise,
          (async () => {
            if (useQChatDirect) {
              try {
                const qc = await fetchQChatRoomHistoryPage({
                  room,
                  channelId,
                  includeFans,
                  endTime: 0,
                  limit: 100,
                });
                triedQChatInOpen = true;
                const openCachedContig =
                  cached?.contiguousNewestMs || contiguousSyncedNewestRef.current[cacheKey] || 0;
                const qchatSparseOrUnbridged =
                  !includeFans &&
                  qc.hasMore &&
                  (qc.list.length < 12 ||
                    (openCachedContig > 0 && qc.oldestRawTime > openCachedContig));
                if (
                  !qchatSparseOrUnbridged &&
                  (includeFans ? qc.rawCount > 0 : qc.list.length > 0)
                ) {
                  return { source: 'qchat' as const, qc };
                }
              } catch {
                triedQChatInOpen = true;
                // QChat 不可用时回退 HTTP
              }
            }
            const httpRes = await pocketApi.getRoomMessages({
              channelId,
              serverId: room.serverId,
              nextTime: 0,
              fetchAll: includeFans,
            });
            return { source: 'http' as const, res: httpRes };
          })(),
          diskPromise,
          selfQChatSupplementPromise,
        ]);
        networkResolved = true;
        if (userInfo) {
          applySelfFallback(openToken, openEpoch, extractNimSelfPatch(userInfo));
        }
        let sorted: RoomMessage[];
        if (fetched.source === 'qchat') {
          usedQChatSource = true;
          qchatMeta = {
            nextTime: fetched.qc.nextTime,
            excludeMsgId: fetched.qc.excludeMsgId,
            hasMore: fetched.qc.hasMore,
            oldestRawTime: fetched.qc.oldestRawTime,
          };
          list = fetched.qc.list;
          sorted = fetched.qc.list;
        } else {
          res = fetched.res;
          list = unwrapList(res, [
            'content.messageList',
            'content.message',
            'content.messages',
            'content.list',
            'data.messageList',
            'data.message',
            'messageList',
            'message',
            'messages',
            'list',
          ]);
          const { visible, deletedIdsFound } = filterVisibleRoomMessages(
            list.filter(Boolean) as RoomMessage[],
            deletedRoomMsgIdsRef.current,
          );
          if (deletedIdsFound.length) rememberDeletedMsgIds(deletedIdsFound);
          sorted = tagMessagesChannel(sortMessagesNewestFirst(visible), channelId);
        }
        const selfUidNow =
          currentUserIdRef.current || (userInfo ? extractNimSelfPatch(userInfo).userId || '' : '');
        const selfAccNow = getQChatSelfAccount();
        const preservedSelfMsgs = !includeFans
          ? mergeMessages(
              selfQChatMsgs.filter((m) => isSelfRoomMessage(m, room, selfUidNow, selfAccNow)),
              siblingScopeMsgs.filter((m) => isSelfRoomMessage(m, room, selfUidNow, selfAccNow)),
            )
          : [];
        if (preservedSelfMsgs.length > 0) {
          sorted = mergeMessages(sorted, preservedSelfMsgs);
        }
        diagnoseUndefined(sorted, 'OPEN');

        if (openSeq !== roomSeqRef.current) return;
        if (usedQChatSource && qchatMeta) {
          qchatHistoryCursorRef.current = {
            channelId,
            includeFans,
            time: qchatMeta.nextTime,
            excludeMsgId: qchatMeta.excludeMsgId,
            active: true,
          };
        } else {
          qchatHistoryCursorRef.current = null;
        }
        if (nextMode === 'small') inaccessibleSmallChannelsRef.current.delete(channelId);
        if (sorted.length > 0) {
          const latestIdolMsg = sorted.find((m) => isIdolMessage(m, room, true));
          if (latestIdolMsg) {
            const latestTs = getMessageTime(latestIdolMsg);
            if (latestTs > 0) {
              recordRoomPreviewTime(channelId, latestTs, messagePreviewText(latestIdolMsg));
            }
          }

          if (nextMode === 'small' && room.channelId && channelId !== String(room.channelId)) {
            if (String(room.yklzId || '') !== channelId) {
              useMemberStore.getState().updateMemberRoomIds(String(room.channelId), {
                yklzId: channelId,
              });
              seedRoomMapFromMembers(useMemberStore.getState().members);
            }
          }
          if (latestIdolMsg) {
            setFollowed((prev) => {
              let changed = false;
              const next = prev.map((entry) => {
                const matchMember =
                  entry.memberId === String(room.id) ||
                  (room.channelId &&
                    String(entry.member?.channelId || '') === String(room.channelId));
                if (!matchMember) return entry;
                if (
                  nextMode === 'small' &&
                  room.channelId &&
                  channelId !== String(room.channelId)
                ) {
                  changed = true;
                  const patchedMember =
                    entry.member && String(entry.member.yklzId || '') !== channelId
                      ? { ...entry.member, yklzId: channelId }
                      : entry.member;
                  return {
                    ...entry,
                    member: patchedMember,
                    lastSmallMessage: latestIdolMsg as unknown as RoomMessageWire,
                  };
                }
                if (nextMode === 'big') {
                  const prevTs = entry.lastMessage ? getMessageTime(entry.lastMessage) : 0;
                  const nextTs = getMessageTime(latestIdolMsg);
                  if (!entry.lastMessage || nextTs >= prevTs) {
                    changed = true;
                    return {
                      ...entry,
                      lastMessage: latestIdolMsg as unknown as RoomMessageWire,
                    };
                  }
                }
                return entry;
              });
              if (changed && token) void writeFollowedRoomsSnapshot(token, next);
              return changed ? next : prev;
            });
          }
        }
        const rawNextTime =
          usedQChatSource && qchatMeta ? qchatMeta.nextTime : getNextTime(res, list);
        const freshNextTime =
          usedQChatSource && qchatMeta
            ? qchatMeta.hasMore
              ? qchatMeta.nextTime
              : 0
            : rawNextTime > 0 && list.length > 0
              ? rawNextTime
              : 0;
        const freshHasMore = usedQChatSource && qchatMeta ? qchatMeta.hasMore : freshNextTime > 0;
        let finalMessages = sorted;
        let finalNextTime = freshNextTime;
        let finalHasMore = freshHasMore;
        const effectiveCacheSource =
          cached && cached.messages.length > 0
            ? cached
            : diskPayload && diskPayload.messages.length > 0
              ? {
                  messages: diskPayload.messages as RoomMessage[],
                  nextTime: diskPayload.nextTime || 0,
                  hasMore: diskPayload.hasMore,
                  contiguousNewestMs: diskPayload.contiguousNewestMs,
                }
              : null;
        const freshCachedVisible =
          effectiveCacheSource && effectiveCacheSource.messages.length > 0
            ? filterVisibleRoomMessages(effectiveCacheSource.messages, deletedRoomMsgIdsRef.current)
                .visible
            : [];
        let mergedHadGap = false;
        if (freshCachedVisible.length > 0 && sorted.length > 0) {
          const mergedInc = mergeIncrementalRoomMessages(
            freshCachedVisible as RoomMessageWire[],
            sorted as RoomMessageWire[],
            {
              deletedIds: deletedRoomMsgIdsRef.current,
              isTopRefresh: true,
              pageLimit: 20,
              sourceTruncated: usedQChatSource ? Boolean(qchatMeta?.hasMore) : freshNextTime > 0,
              incomingWindowOldestMs:
                usedQChatSource && qchatMeta?.oldestRawTime ? qchatMeta.oldestRawTime : undefined,
              cachedContiguousNewestMs: effectiveCacheSource?.contiguousNewestMs,
              maxPerRoom: 400,
            },
          );
          mergedHadGap = mergedInc.hasGap;
          if (!mergedInc.hasGap) {
            finalMessages = mergedInc.messages as RoomMessage[];
            if (
              effectiveCacheSource &&
              effectiveCacheSource.nextTime > 0 &&
              (!freshNextTime || effectiveCacheSource.nextTime < freshNextTime)
            ) {
              finalNextTime = effectiveCacheSource.nextTime;
              finalHasMore = effectiveCacheSource.hasMore;
              qchatHistoryCursorRef.current = null;
            }
          }
        }
        finalMessages = mergeMessages([] as RoomMessage[], finalMessages);
        const fetchedNewestMs = sorted.length ? getMessageTime(sorted[0]) : 0;
        const prevContigMs = Number(effectiveCacheSource?.contiguousNewestMs || 0);
        const nextContigMs =
          fetchedNewestMs > 0
            ? Math.max(mergedHadGap ? 0 : prevContigMs, fetchedNewestMs)
            : prevContigMs;
        if (nextContigMs > 0) {
          contiguousSyncedNewestRef.current[cacheKey] = nextContigMs;
        }
        roomMessagesChannelRef.current = channelId;
        roomMessagesRef.current = finalMessages;
        roomNextTimeRef.current = finalNextTime;
        hasMoreMessagesRef.current = finalHasMore;
        setRoomMessages(finalMessages);
        scheduleRoomImagePrefetch(finalMessages);
        roomMessagesCache.current[cacheKey] = {
          messages: finalMessages,
          nextTime: finalNextTime,
          hasMore: finalHasMore,
          contiguousNewestMs: nextContigMs > 0 ? nextContigMs : undefined,
        };

        setRoomLoadedOnce(true);
        setRoomMsgError('');
        if (!usedQChatSource) {
          setFollowedError((prev) => (isPocketAuthError(prev) ? '' : prev));
        }
        setRoomGate(null);
        setRoomGateAnswer('');
        setRoomGateError('');
        setRoomGateSubmitting(false);
        logInfo(
          `[room] 进房 ${room.ownerName || channelId} ${nextMode} 消息加载耗时 ${Date.now() - roomOpenStart}ms (${finalMessages.length}条)`,
          'room',
        );
        setRoomNextTime(finalNextTime);
        setHasMoreMessages(finalHasMore);

        const initialVisibleCount = finalMessages.filter(
          (m) =>
            !isHiddenControlMessage(m) &&
            (includeFans ||
              messageRole(m, room, false, currentUserIdRef.current, memberIdSetRef.current) !==
                'fan'),
        ).length;
        const shouldPrefetchOnOpen =
          initialVisibleCount < 24 &&
          finalHasMore &&
          finalNextTime > 0 &&
          !roomSearchOpenRef.current &&
          roomMsgTypeFiltersRef.current.length === 0 &&
          roomDateFilterRef.current === 'all';

        if (roomChannelId(room, nextMode)) {
          void useOnMicStore.getState().probeMember({
            memberId: String(room.id || ''),
            name: String(room.ownerName || room.id || ''),
            channelId: String(room.channelId || ''),
            serverId: String(room.serverId || ''),
            smallChannelId: String(room.yklzId || ''),
          });
        }
        if (shouldPrefetchOnOpen) {
          void (async () => {
            for (let page = 0; page < 2; page += 1) {
              if (
                openSeq !== roomSeqRef.current ||
                activeChannelRef.current !== channelId ||
                loadingMoreMessagesRef.current ||
                !hasMoreMessagesRef.current ||
                roomNextTimeRef.current <= 0 ||
                roomSearchOpenRef.current ||
                roomMsgTypeFiltersRef.current.length > 0 ||
                roomDateFilterRef.current !== 'all'
              ) {
                break;
              }
              const step = await fetchSingleOlderPageRef.current?.({
                silent: false,
                suppressErrorToast: true,
              });
              if (!step || step.error || !step.hasMore) break;
            }
          })();
        }
      } catch (error) {
        networkResolved = true;
        if (openSeq !== roomSeqRef.current || activeChannelRef.current !== channelId) return;
        const isGateErr = isRoomPermissionDeniedError(error) || isRoomChannelMissingError(error);
        const allowQChatFallback =
          !triedQChatInOpen &&
          isValidQChatIdPair(room.serverId, channelId) &&
          (nextMode !== 'small' || !smallRoomQuestionEnabledRef.current || !isGateErr);
        if (allowQChatFallback) {
          try {
            const qc = await fetchQChatRoomHistoryPage({
              room,
              channelId,
              includeFans,
              endTime: 0,
              limit: 100,
            });
            if (openSeq !== roomSeqRef.current || activeChannelRef.current !== channelId) return;
            qchatHistoryCursorRef.current = {
              channelId,
              includeFans,
              time: qc.nextTime,
              excludeMsgId: qc.excludeMsgId,
              active: true,
            };
            const mergedFallback = mergeMessages([] as RoomMessage[], qc.list);
            const fbNext = qc.hasMore ? qc.nextTime : 0;
            const fbContigMs = mergedFallback.length ? getMessageTime(mergedFallback[0]) : 0;
            if (fbContigMs > 0) contiguousSyncedNewestRef.current[cacheKey] = fbContigMs;
            roomMessagesChannelRef.current = channelId;
            roomMessagesRef.current = mergedFallback;
            roomNextTimeRef.current = fbNext;
            hasMoreMessagesRef.current = qc.hasMore;
            setRoomMessages(mergedFallback);
            scheduleRoomImagePrefetch(mergedFallback);
            setRoomNextTime(fbNext);
            setHasMoreMessages(qc.hasMore);
            roomMessagesCache.current[cacheKey] = {
              messages: mergedFallback,
              nextTime: fbNext,
              hasMore: qc.hasMore,
              contiguousNewestMs: fbContigMs > 0 ? fbContigMs : undefined,
            };
            setRoomLoadedOnce(true);
            setRoomMsgError('');
            setRoomGate(null);
            setRoomGateAnswer('');
            setRoomGateError('');
            setRoomGateSubmitting(false);
            if (nextMode !== 'small' || smallRoomQuestionEnabledRef.current) {
              showToast(t('口袋接口异常，已切换云信历史消息'));
            }
            return;
          } catch {
            // QChat 回退也失败，继续走原有错误处理
          }
        }
        if (
          nextMode === 'small' &&
          smallRoomQuestionEnabledRef.current &&
          (await handleSmallRoomAccessError({
            error,
            room,
            channelId,
            seq: openSeq,
            includeFans,
          }))
        ) {
          return;
        }

        showToast(t('加载失败：{msg}', { msg: errorMessage(error) }));
        if (!roomMessagesCache.current[cacheKey]?.messages?.length) setRoomMessages([]);
        setRoomMsgError(errorMessage(error));
      } finally {
        if (openSeq === roomSeqRef.current) setLoading(false);
      }
    },
    [
      applySelfFallback,
      clearSendFollowupTimers,
      extractNimSelfPatch,
      fetchAndCacheRoomMeta,
      fetchQChatRoomHistoryPage,
      handleSmallRoomAccessError,
      recordRoomPreviewTime,
      rememberDeletedMsgIds,
      roomEnter,
      showToast,
      syncRoomMappingToLocalState,
      t,
      token,
    ],
  );

  const countSearchMatches = useCallback(
    (
      messages: RoomMessage[],
      qLower: string,
      typeFilters: ReadonlyArray<RoomMessageNonAllType>,
      dateFilter: RoomMessageDateFilter,
      room: Member | null,
      includeFans: boolean,
    ) => {
      if (!room || (!qLower && typeFilters.length === 0 && dateFilter === 'all')) {
        return messages.length;
      }
      const roomMetaLower = qLower ? buildRoomMetaSearchHaystack(room) : '';
      const roomMatchesAll = Boolean(qLower && roomMetaLower.includes(qLower));
      const uid = currentUserIdRef.current;
      const mids = memberIdSetRef.current;
      let count = 0;
      for (let i = 0; i < messages.length; i++) {
        const item = messages[i];
        if (!item) continue;
        if (!includeFans && resolveRoomMessageRole(item, room, false, uid, mids) === 'fan')
          continue;
        if (dateFilter !== 'all' && !matchesRoomDateFilter(item, dateFilter)) continue;
        if (typeFilters.length > 0 && !matchesRoomMessageTypeFilters(item, typeFilters)) continue;
        if (
          qLower &&
          !roomMatchesAll &&
          !messageMatchesSearchQuery(
            item,
            room,
            qLower,
            useVoiceAsrStore.getState().transcriptsByUrl,
          )
        ) {
          continue;
        }
        count += 1;
      }
      return count;
    },
    [],
  );

  const fetchSingleOlderPage = useCallback(
    async (options?: { silent?: boolean; suppressErrorToast?: boolean }) => {
      const room = selectedRoomRef.current;
      const modeNow = roomModeRef.current;
      const includeFans = showFanMessagesRef.current;
      const prevCursor = roomNextTimeRef.current;
      const silent = options?.silent === true;
      const suppressErrorToast = options?.suppressErrorToast === true;
      if (!room || !hasMoreMessagesRef.current || prevCursor <= 0) {
        return { added: 0, fetched: 0, hasMore: false, newItems: [] as RoomMessage[] };
      }
      const channelId = roomChannelId(room, modeNow);
      if (!channelId) {
        return { added: 0, fetched: 0, hasMore: false, newItems: [] as RoomMessage[] };
      }
      const seq = roomSeqRef.current;
      if (
        historyInFlightRef.current &&
        historyInFlightRef.current.channelId === channelId &&
        historyInFlightRef.current.seq === seq
      ) {
        return historyInFlightRef.current.promise;
      }

      let promise: Promise<{
        added: number;
        fetched: number;
        hasMore: boolean;
        newItems?: RoomMessage[];
        merged?: RoomMessage[];
        error?: boolean;
        errorMessage?: string;
      }> | null = null;
      promise = (async () => {
        const canUseQChat = isValidQChatIdPair(room.serverId, channelId);
        const qcCur =
          qchatHistoryCursorRef.current?.channelId === channelId &&
          qchatHistoryCursorRef.current?.includeFans === includeFans
            ? qchatHistoryCursorRef.current
            : null;
        const useQChatPaging =
          canUseQChat &&
          includeFans &&
          !(modeNow === 'small' && smallRoomQuestionEnabledRef.current);

        const commitPage = (
          visible: RoomMessage[],
          rawCount: number,
          rawNextTime: number,
          fromQChat: boolean,
          qcHasMore?: boolean,
          qcExclude?: string,
        ) => {
          const prevMsgs = roomMessagesRef.current;
          const prevKeys = new Set(prevMsgs.map((m) => messageKey(m)));
          const merged = mergeMessages(prevMsgs, tagMessagesChannel(visible, channelId));
          const newItems = merged.filter((m) => !prevKeys.has(messageKey(m)));
          const added = Math.max(newItems.length, merged.length - prevMsgs.length);
          const qcCanAdvance =
            Boolean(qcHasMore) &&
            rawNextTime > 0 &&
            (prevCursor <= 0 ||
              rawNextTime < prevCursor ||
              (rawNextTime === prevCursor &&
                (Boolean(qcExclude && qcExclude !== qcCur?.excludeMsgId) || added > 0)));
          const qcStalled =
            Boolean(qcHasMore) &&
            rawNextTime > 0 &&
            prevCursor > 0 &&
            rawNextTime >= prevCursor &&
            !qcCanAdvance;
          const advance = fromQChat
            ? qcCanAdvance
              ? { nextTime: rawNextTime, hasMore: true, stalled: false }
              : { nextTime: 0, hasMore: false, stalled: qcStalled }
            : computeHistoryCursorAdvance(prevCursor, rawNextTime, rawCount, added);
          if (fromQChat && advance.hasMore) {
            qchatHistoryCursorRef.current = {
              channelId,
              includeFans,
              time: rawNextTime,
              excludeMsgId: qcExclude,
              active: true,
            };
          } else if (qchatHistoryCursorRef.current?.channelId === channelId) {
            qchatHistoryCursorRef.current = null;
          }
          roomNextTimeRef.current = advance.nextTime;
          hasMoreMessagesRef.current = advance.hasMore;
          setRoomNextTime(advance.nextTime);
          setHasMoreMessages(advance.hasMore);
          if (merged !== prevMsgs) {
            diagnoseUndefined(merged, 'LOADMORE');
            roomMessagesChannelRef.current = channelId;
            roomMessagesRef.current = merged;
            if (!silent) {
              setRoomMessages(merged);
              scheduleRoomImagePrefetch(newItems.length > 0 ? newItems : merged);
            }
            const cacheKey = `${channelId}_${includeFans ? 'all' : 'idol'}`;
            const preservedContig =
              contiguousSyncedNewestRef.current[cacheKey] ||
              roomMessagesCache.current[cacheKey]?.contiguousNewestMs ||
              0;
            roomMessagesCache.current[cacheKey] = {
              messages: merged,
              nextTime: advance.nextTime,
              hasMore: advance.hasMore,
              contiguousNewestMs: preservedContig > 0 ? preservedContig : undefined,
            };
          }
          return {
            added,
            fetched: rawCount,
            hasMore: advance.hasMore,
            newItems,
            merged,
          };
        };

        try {
          if (useQChatPaging) {
            try {
              const qc = await fetchQChatRoomHistoryPage({
                room,
                channelId,
                includeFans,
                endTime: qcCur?.time || prevCursor,
                excludeMsgId: qcCur?.excludeMsgId,
                limit: 100,
              });
              if (seq !== roomSeqRef.current || activeChannelRef.current !== channelId) {
                return {
                  added: 0,
                  fetched: 0,
                  hasMore: hasMoreMessagesRef.current,
                  newItems: [] as RoomMessage[],
                };
              }
              if (!includeFans && qc.list.length === 0 && qc.hasMore) {
                // QChat 原始页全是粉丝刷屏（过滤后 0 条成员发言）时，回退 HTTP /homeowner 直接拉取更早的成员发言
              } else {
                return commitPage(
                  qc.list,
                  qc.rawCount,
                  qc.nextTime,
                  true,
                  qc.hasMore,
                  qc.excludeMsgId,
                );
              }
            } catch {
              // QChat 不可用时回退 HTTP
            }
          }

          const res = await pocketApi.getRoomMessages({
            channelId,
            serverId: room.serverId,
            nextTime: prevCursor,
            fetchAll: includeFans,
          });
          if (seq !== roomSeqRef.current || activeChannelRef.current !== channelId) {
            return {
              added: 0,
              fetched: 0,
              hasMore: hasMoreMessagesRef.current,
              newItems: [] as RoomMessage[],
            };
          }
          const list = unwrapList(res, [
            'content.messageList',
            'content.message',
            'content.messages',
            'content.list',
            'data.messageList',
            'data.message',
            'messageList',
            'message',
            'messages',
            'list',
          ]);
          const rawNextTime = getNextTime(res, list);
          const { visible, deletedIdsFound } = filterVisibleRoomMessages(
            list.filter(Boolean) as RoomMessage[],
            deletedRoomMsgIdsRef.current,
          );
          if (deletedIdsFound.length) rememberDeletedMsgIds(deletedIdsFound);
          return commitPage(visible, list.length, rawNextTime, false);
        } catch (error) {
          const errMsg = errorMessage(error);
          const isGateErr = isRoomPermissionDeniedError(error) || isRoomChannelMissingError(error);
          if (
            canUseQChat &&
            !useQChatPaging &&
            (modeNow !== 'small' || !smallRoomQuestionEnabledRef.current || !isGateErr)
          ) {
            try {
              const qc = await fetchQChatRoomHistoryPage({
                room,
                channelId,
                includeFans,
                endTime: prevCursor,
                limit: 100,
              });
              if (seq !== roomSeqRef.current || activeChannelRef.current !== channelId) {
                return {
                  added: 0,
                  fetched: 0,
                  hasMore: hasMoreMessagesRef.current,
                  newItems: [] as RoomMessage[],
                };
              }
              return commitPage(
                qc.list,
                qc.rawCount,
                qc.nextTime,
                true,
                qc.hasMore,
                qc.excludeMsgId,
              );
            } catch {
              // QChat 回退失败，走原错误路径
            }
          }
          if (modeNow === 'small' && smallRoomQuestionEnabledRef.current && isGateErr) {
            hasMoreMessagesRef.current = false;
            setHasMoreMessages(false);
            void handleSmallRoomAccessError({
              error,
              room,
              channelId,
              seq,
              includeFans,
            });
            return {
              added: 0,
              fetched: 0,
              hasMore: false,
              newItems: [] as RoomMessage[],
              error: true,
              errorMessage: errMsg,
            };
          }
          if (
            !suppressErrorToast &&
            seq === roomSeqRef.current &&
            activeChannelRef.current === channelId
          ) {
            showToast(t('继续加载失败：{msg}', { msg: errMsg }));
          }
          return {
            added: 0,
            fetched: 0,
            hasMore: hasMoreMessagesRef.current,
            newItems: [] as RoomMessage[],
            error: true,
            errorMessage: errMsg,
          };
        } finally {
          if (historyInFlightRef.current?.promise === promise) {
            historyInFlightRef.current = null;
          }
        }
      })();

      historyInFlightRef.current = { channelId, seq, promise };
      return promise;
    },
    [fetchQChatRoomHistoryPage, handleSmallRoomAccessError, rememberDeletedMsgIds, showToast, t],
  );
  fetchSingleOlderPageRef.current = fetchSingleOlderPage;

  const runSearchHistoryBurst = useCallback(
    async (
      qRaw: string,
      typeFilters: ReadonlyArray<RoomMessageNonAllType>,
      dateFilter: RoomMessageDateFilter,
      targetMatches: number,
      scanToken: number,
      maxPagesPerBurst: number = ROOM_SEARCH_BURST_PAGES,
    ) => {
      const qLower = qRaw.trim().toLowerCase();
      const typesKey = typeFilters.slice().sort().join(',');
      const dateFloorMs = getRoomDateFilterFloorMs(dateFilter);
      const policyQuery =
        qLower ||
        (typesKey ? `__types:${typesKey}` : '') ||
        (dateFilter !== 'all' ? `__date:${dateFilter}` : '');
      const room = selectedRoomRef.current;
      const roomToken = roomSeqRef.current;
      const channelId = activeChannelRef.current;
      const includeFans = showFanMessagesRef.current;
      if (!policyQuery || !room || !channelId) return;

      const isBeyondDateFloor = () => {
        const rawCursor = roomNextTimeRef.current;
        if (dateFloorMs <= 0 || rawCursor <= 0) return false;
        const cursorMs = rawCursor < 1e12 ? rawCursor * 1000 : rawCursor;
        return cursorMs < dateFloorMs;
      };

      const isStillRelevant = () => {
        const currentQ = roomSearchOpenRef.current
          ? debouncedRoomSearchRef.current.trim().toLowerCase()
          : '';
        const currentTypesKey = roomMsgTypeFiltersRef.current.slice().sort().join(',');
        return (
          scanToken === searchScanSeqRef.current &&
          roomToken === roomSeqRef.current &&
          activeChannelRef.current === channelId &&
          currentQ === qLower &&
          currentTypesKey === typesKey &&
          roomDateFilterRef.current === dateFilter &&
          !searchPausedByUserRef.current
        );
      };

      while (searchBurstPromiseRef.current) {
        await searchBurstPromiseRef.current.catch(() => undefined);
        if (!isStillRelevant()) return;
      }
      if (
        historyInFlightRef.current &&
        historyInFlightRef.current.channelId === channelId &&
        historyInFlightRef.current.seq === roomToken
      ) {
        await historyInFlightRef.current.promise.catch(() => undefined);
      }
      if (!isStillRelevant() || loadingMoreMessagesRef.current) return;

      let matchCount = countSearchMatches(
        roomMessagesRef.current,
        qLower,
        typeFilters,
        dateFilter,
        room,
        includeFans,
      );
      if (
        isBeyondDateFloor() ||
        !shouldSearchAutoContinue({
          query: policyQuery,
          matchCount,
          targetMatchCount: targetMatches,
          pagesScannedInBurst: 0,
          maxPagesPerBurst,
          hasMore: hasMoreMessagesRef.current,
          nextTime: roomNextTimeRef.current,
          pausedByUser: searchPausedByUserRef.current,
        })
      ) {
        setSearchScanState({
          scanning: false,
          scannedCount: roomMessagesRef.current.length,
          pausedAtLimit: false,
          pausedByUser: searchPausedByUserRef.current,
        });
        return;
      }

      const roomMetaMatches = Boolean(qLower && buildRoomMetaSearchHaystack(room).includes(qLower));
      const uid = currentUserIdRef.current;
      const mids = memberIdSetRef.current;
      let hasUncommittedMerged = false;
      let pendingHitCommit = false;
      let lastCommitAt = Date.now();
      let lastStatusUpdateAt = Date.now();

      const burstPromise = (async () => {
        loadingMoreMessagesRef.current = true;
        setLoadingMoreMessages(true);
        setSearchScanState({
          scanning: true,
          scannedCount: roomMessagesRef.current.length,
          pausedAtLimit: false,
          pausedByUser: false,
        });

        let burstPages = 0;
        let hitError = false;
        let consecutiveErrors = 0;
        try {
          while (
            !isBeyondDateFloor() &&
            shouldSearchAutoContinue({
              query: policyQuery,
              matchCount,
              targetMatchCount: targetMatches,
              pagesScannedInBurst: burstPages,
              maxPagesPerBurst,
              hasMore: hasMoreMessagesRef.current,
              nextTime: roomNextTimeRef.current,
              pausedByUser: searchPausedByUserRef.current,
            })
          ) {
            if (!isStillRelevant()) return;
            const stepRes = await fetchSingleOlderPage({
              silent: true,
              suppressErrorToast: true,
            });
            if (!isStillRelevant()) {
              if (stepRes.added > 0) hasUncommittedMerged = true;
              return;
            }

            if (stepRes.error) {
              consecutiveErrors += 1;
              if (consecutiveErrors <= ROOM_SEARCH_MAX_CONSECUTIVE_ERRORS) {
                await new Promise<void>((resolve) => setTimeout(resolve, 700 * consecutiveErrors));
                if (!isStillRelevant()) return;
                continue;
              }
              showToast(t('继续加载失败：{msg}', { msg: stepRes.errorMessage || 'network error' }));
              hitError = true;
              break;
            }
            consecutiveErrors = 0;
            burstPages += 1;

            let newHits = 0;
            const newItems = stepRes.newItems || [];
            for (let i = 0; i < newItems.length; i += 1) {
              const msgItem = newItems[i];
              if (!msgItem) continue;
              if (!includeFans && resolveRoomMessageRole(msgItem, room, false, uid, mids) === 'fan')
                continue;
              if (dateFilter !== 'all' && !matchesRoomDateFilter(msgItem, dateFilter)) continue;
              if (typeFilters.length > 0 && !matchesRoomMessageTypeFilters(msgItem, typeFilters)) {
                continue;
              }
              if (
                !qLower ||
                roomMetaMatches ||
                messageMatchesSearchQuery(
                  msgItem,
                  room,
                  qLower,
                  useVoiceAsrStore.getState().transcriptsByUrl,
                )
              ) {
                newHits += 1;
              }
            }
            matchCount += newHits;

            const now = Date.now();
            if (stepRes.added > 0) {
              hasUncommittedMerged = true;
              if (newHits > 0) pendingHitCommit = true;
              if (pendingHitCommit && now - lastCommitAt >= SEARCH_BURST_COMMIT_INTERVAL_MS) {
                lastCommitAt = now;
                const snapshot = stepRes.merged || roomMessagesRef.current;
                startTransition(() => {
                  setRoomMessages((prev) => mergeMessages(prev, snapshot));
                });
                hasUncommittedMerged = false;
                pendingHitCommit = false;
              }
            }

            if (now - lastStatusUpdateAt >= SEARCH_BURST_COMMIT_INTERVAL_MS) {
              lastStatusUpdateAt = now;
              const scannedNow = roomMessagesRef.current.length;
              startTransition(() => {
                setSearchScanState({
                  scanning: true,
                  scannedCount: scannedNow,
                  pausedAtLimit: false,
                  pausedByUser: false,
                });
              });
            }

            if (
              !isBeyondDateFloor() &&
              shouldSearchAutoContinue({
                query: policyQuery,
                matchCount,
                targetMatchCount: targetMatches,
                pagesScannedInBurst: burstPages,
                maxPagesPerBurst,
                hasMore: hasMoreMessagesRef.current,
                nextTime: roomNextTimeRef.current,
                pausedByUser: searchPausedByUserRef.current,
              })
            ) {
              await new Promise<void>((resolve) => setTimeout(resolve, ROOM_SEARCH_PAGE_DELAY_MS));
            }
          }
        } finally {
          if (roomToken === roomSeqRef.current && activeChannelRef.current === channelId) {
            loadingMoreMessagesRef.current = false;
            setLoadingMoreMessages(false);
          }
          if (
            hasUncommittedMerged &&
            roomToken === roomSeqRef.current &&
            activeChannelRef.current === channelId
          ) {
            const snapshot = roomMessagesRef.current;
            startTransition(() => {
              setRoomMessages((prev) => mergeMessages(prev, snapshot));
            });
          }
          const currentQ = roomSearchOpenRef.current
            ? debouncedRoomSearchRef.current.trim().toLowerCase()
            : '';
          const currentTypesKey = roomMsgTypeFiltersRef.current.slice().sort().join(',');
          if (
            scanToken === searchScanSeqRef.current &&
            roomToken === roomSeqRef.current &&
            activeChannelRef.current === channelId &&
            currentQ === qLower &&
            currentTypesKey === typesKey &&
            roomDateFilterRef.current === dateFilter
          ) {
            const pausedAtLimit =
              !searchPausedByUserRef.current &&
              hasMoreMessagesRef.current &&
              !isBeyondDateFloor() &&
              (hitError ||
                (Number.isFinite(targetMatches) && targetMatches > 0
                  ? matchCount < targetMatches
                  : burstPages >= maxPagesPerBurst));
            setSearchScanState({
              scanning: false,
              scannedCount: roomMessagesRef.current.length,
              pausedAtLimit,
              pausedByUser: searchPausedByUserRef.current,
            });
          }
        }
      })();
      searchBurstPromiseRef.current = burstPromise;
      try {
        await burstPromise;
      } finally {
        if (searchBurstPromiseRef.current === burstPromise) {
          searchBurstPromiseRef.current = null;
        }
      }
    },
    [countSearchMatches, fetchSingleOlderPage, showToast, t],
  );

  const selectedRoomId = selectedRoom?.id;
  useEffect(() => {
    const q = roomSearchOpen ? debouncedRoomSearch.trim().toLowerCase() : '';
    const activeTypes = roomMsgTypeFilters;
    const activeDate = roomDateFilter;
    if (!selectedRoomId || loading || (!q && activeTypes.length === 0 && activeDate === 'all')) {
      if (!q && activeTypes.length === 0 && activeDate === 'all') {
        searchScanSeqRef.current += 1;
        searchPausedByUserRef.current = false;
        setSearchScanState((prev) =>
          !prev.scanning && prev.scannedCount === 0 && !prev.pausedAtLimit && !prev.pausedByUser
            ? prev
            : {
                scanning: false,
                scannedCount: 0,
                pausedAtLimit: false,
                pausedByUser: false,
              },
        );
      }
      return undefined;
    }
    if (searchPausedByUserRef.current) return undefined;
    const scanToken = ++searchScanSeqRef.current;
    const isSpecificDate = /^\d{4}-\d{2}-\d{2}$/.test(activeDate);
    const isQuickFilter = !q && !isSpecificDate;
    const targetHits = isQuickFilter ? QUICK_FILTER_AUTO_TARGET_HITS : Number.POSITIVE_INFINITY;
    const maxPages = isQuickFilter ? QUICK_FILTER_AUTO_MAX_PAGES : ROOM_SEARCH_BURST_PAGES;
    if (isQuickFilter) {
      const timer = setTimeout(() => {
        if (scanToken !== searchScanSeqRef.current) return;
        void runSearchHistoryBurst(q, activeTypes, activeDate, targetHits, scanToken, maxPages);
      }, QUICK_FILTER_SCAN_DEBOUNCE_MS);
      return () => clearTimeout(timer);
    }
    void runSearchHistoryBurst(q, activeTypes, activeDate, targetHits, scanToken, maxPages);
    return undefined;
  }, [
    debouncedRoomSearch,
    roomSearchOpen,
    roomMsgTypeFilters,
    roomDateFilter,
    selectedRoomId,
    loading,
    roomMode,
    showFanMessages,
    runSearchHistoryBurst,
  ]);

  const refreshRoomMessagesRef = useRef<(() => void) | null>(null);
  const loadMoreRoomMessages = useCallback(async () => {
    const now = Date.now();
    if (
      !selectedRoomRef.current ||
      loadingRef.current ||
      loadingMoreMessagesRef.current ||
      !hasMoreMessagesRef.current ||
      roomNextTimeRef.current <= 0 ||
      now < roomScrollGuardUntilRef.current ||
      now - lastLoadMoreAtRef.current < ROOM_LOAD_MORE_COOLDOWN_MS
    ) {
      return;
    }
    lastLoadMoreAtRef.current = now;
    const q = roomSearchOpenRef.current ? debouncedRoomSearchRef.current.trim().toLowerCase() : '';
    const activeTypes = roomMsgTypeFiltersRef.current;
    const activeDate = roomDateFilterRef.current;
    if (q || activeTypes.length > 0 || activeDate !== 'all') {
      const floorMs = getRoomDateFilterFloorMs(activeDate);
      const rawCur = roomNextTimeRef.current;
      const curMs = rawCur > 0 && rawCur < 1e12 ? rawCur * 1000 : rawCur;
      if (floorMs > 0 && curMs > 0 && curMs < floorMs) {
        return;
      }
      searchPausedByUserRef.current = false;
      const scanToken = ++searchScanSeqRef.current;
      await runSearchHistoryBurst(q, activeTypes, activeDate, Number.POSITIVE_INFINITY, scanToken);
      return;
    }

    const reqSeq = roomSeqRef.current;
    const reqCid = activeChannelRef.current;
    loadingMoreMessagesRef.current = true;
    setLoadingMoreMessages(true);
    let fetchedHasMore = false;
    try {
      const stepRes = await fetchSingleOlderPage();
      fetchedHasMore = Boolean(stepRes?.hasMore);
    } finally {
      if (reqSeq === roomSeqRef.current && reqCid === activeChannelRef.current) {
        loadingMoreMessagesRef.current = false;
        setLoadingMoreMessages(false);
      }
    }
    const scrollNow = lastRoomScrollRef.current;
    const remainingNow = Math.max(0, scrollNow.contentH - scrollNow.layoutH - scrollNow.y);
    const nearTopNow =
      scrollNow.contentH <= scrollNow.layoutH ||
      (scrollNow.y > 20 && remainingNow <= Math.max(520, scrollNow.layoutH * 1.1));
    if (
      fetchedHasMore &&
      nearTopNow &&
      reqSeq === roomSeqRef.current &&
      reqCid === activeChannelRef.current &&
      !roomSearchOpenRef.current &&
      roomMsgTypeFiltersRef.current.length === 0 &&
      roomDateFilterRef.current === 'all' &&
      !loadingRef.current
    ) {
      setTimeout(() => {
        if (
          reqSeq === roomSeqRef.current &&
          reqCid === activeChannelRef.current &&
          hasMoreMessagesRef.current &&
          !loadingMoreMessagesRef.current &&
          !roomSearchOpenRef.current &&
          roomMsgTypeFiltersRef.current.length === 0 &&
          roomDateFilterRef.current === 'all'
        ) {
          void loadMoreRoomMessagesRef.current();
        }
      }, ROOM_LOAD_MORE_COOLDOWN_MS + 40);
    }
  }, [fetchSingleOlderPage, runSearchHistoryBurst]);
  const loadMoreRoomMessagesRef = useRef(loadMoreRoomMessages);
  loadMoreRoomMessagesRef.current = loadMoreRoomMessages;

  const refreshRoomMessages = useCallback(async () => {
    if (
      !selectedRoom ||
      refreshingRef.current ||
      (roomGateRef.current && smallRoomQuestionEnabledRef.current)
    ) {
      return;
    }
    const channelId = roomChannelId(selectedRoom, roomMode);
    if (!channelId) return;
    const seq = roomSeqRef.current;
    const canUseQChat = isValidQChatIdPair(selectedRoom.serverId, channelId);
    const useQChatRefresh =
      canUseQChat &&
      showFanMessages &&
      !(roomMode === 'small' && smallRoomQuestionEnabledRef.current);
    refreshingRef.current = true;
    try {
      const cacheKey = `${channelId}_${showFanMessages ? 'all' : 'idol'}`;
      const isInRefreshScope = (m: RoomMessage) =>
        !isHiddenControlMessage(m) &&
        (showFanMessages ||
          isQChatMemberMessage(
            m,
            selectedRoom,
            memberIdSetRef.current,
            true,
            currentUserIdRef.current,
          ) ||
          resolveRoomMessageRole(
            m,
            selectedRoom,
            false,
            currentUserIdRef.current,
            memberIdSetRef.current,
          ) !== 'fan');
      const cachedContiguousMs =
        contiguousSyncedNewestRef.current[cacheKey] ||
        roomMessagesCache.current[cacheKey]?.contiguousNewestMs ||
        0;
      const incBeginTime = cachedContiguousMs > 1000 ? cachedContiguousMs - 1000 : 0;
      let sorted: RoomMessage[] = [];
      let usedQChatRefresh = false;
      let refreshSourceTruncated = false;
      let refreshWindowOldestMs = 0;
      let refreshNextTime = 0;
      let refreshHasMore = false;
      let refreshQChatMeta: {
        nextTime: number;
        excludeMsgId?: string;
        hasMore: boolean;
      } | null = null;
      if (useQChatRefresh) {
        try {
          const qc = await fetchQChatRoomHistoryPage({
            room: selectedRoom,
            channelId,
            includeFans: showFanMessages,
            beginTime: incBeginTime,
            endTime: 0,
            limit: Math.max(ROOM_REFRESH_LIMIT, 40),
          });
          // 只看成员模式下若 4 页原始 QChat 被粉丝消息截断且未触达 incBeginTime，回退口袋官方房主接口避免漏消息
          const fanFloodTruncated =
            !showFanMessages &&
            qc.hasMore &&
            (incBeginTime === 0 || qc.oldestRawTime > incBeginTime);
          if (!fanFloodTruncated) {
            sorted = qc.list;
            usedQChatRefresh = true;
            refreshSourceTruncated = qc.hasMore;
            refreshWindowOldestMs = qc.oldestRawTime;
            refreshNextTime = qc.hasMore ? qc.nextTime : 0;
            refreshHasMore = qc.hasMore;
            refreshQChatMeta = {
              nextTime: qc.nextTime,
              excludeMsgId: qc.excludeMsgId,
              hasMore: qc.hasMore,
            };
          }
        } catch {
          // QChat 不可用时回退 HTTP
        }
      }
      if (!usedQChatRefresh) {
        const selfRefreshPromise =
          !showFanMessages &&
          canUseQChat &&
          !(roomMode === 'small' && smallRoomQuestionEnabledRef.current)
            ? fetchQChatRoomHistory({
                serverId: String(selectedRoom.serverId || '').trim(),
                channelId,
                beginTime: 0,
                endTime: 0,
                limit: 20,
                reverse: false,
              })
                .then((rawList) => {
                  const mapped = rawList.map((raw) => qchatToRoomMessage(raw, { live: false }));
                  const { visible } = filterVisibleRoomMessages(
                    mapped as RoomMessage[],
                    deletedRoomMsgIdsRef.current,
                  );
                  return tagMessagesChannel(
                    visible.filter((m) =>
                      isSelfRoomMessage(
                        m,
                        selectedRoom,
                        currentUserIdRef.current,
                        getQChatSelfAccount(),
                      ),
                    ),
                    channelId,
                  );
                })
                .catch(() => [] as RoomMessage[])
            : Promise.resolve([] as RoomMessage[]);
        const [res, selfRefreshMsgs] = await Promise.all([
          pocketApi.getRoomMessages({
            channelId,
            serverId: selectedRoom.serverId,
            nextTime: 0,
            limit: ROOM_REFRESH_LIMIT,
            fetchAll: showFanMessages,
          }),
          selfRefreshPromise,
        ]);
        const list = unwrapList(res, [
          'content.messageList',
          'content.message',
          'content.messages',
          'content.list',
          'data.messageList',
          'data.message',
          'messageList',
          'message',
          'messages',
          'list',
        ]);
        setRoomMsgError('');
        setFollowedError((prev) => (isPocketAuthError(prev) ? '' : prev));
        if ((!list || list.length === 0) && selfRefreshMsgs.length === 0) return;
        const { visible, deletedIdsFound } = filterVisibleRoomMessages(
          (list || []).filter(Boolean) as RoomMessage[],
          deletedRoomMsgIdsRef.current,
        );
        if (deletedIdsFound.length) rememberDeletedMsgIds(deletedIdsFound);
        sorted = tagMessagesChannel(sortMessagesNewestFirst(visible), channelId);
        if (selfRefreshMsgs.length > 0) {
          sorted = mergeMessages(sorted, selfRefreshMsgs);
        }
        refreshNextTime = getNextTime(res, list);
        refreshHasMore = refreshNextTime > 0;
        refreshSourceTruncated = refreshNextTime > 0;
        refreshWindowOldestMs = 0;
        refreshQChatMeta = null;
      } else {
        setRoomMsgError('');
      }
      if (!sorted.length) return;

      if (seq !== roomSeqRef.current || activeChannelRef.current !== channelId) return;
      const prevMsgs = roomMessagesRef.current;
      const cleanedPrevNow = prevMsgs.filter(
        (m) =>
          !isHiddenControlMessage(m) && !matchesDeletedMessageId(m, deletedRoomMsgIdsRef.current),
      );
      const refreshMerge = mergeIncrementalRoomMessages(
        cleanedPrevNow as RoomMessageWire[],
        sorted as RoomMessageWire[],
        {
          deletedIds: deletedRoomMsgIdsRef.current,
          isTopRefresh: true,
          pageLimit: usedQChatRefresh ? Math.max(ROOM_REFRESH_LIMIT, 40) : ROOM_REFRESH_LIMIT,
          sourceTruncated: refreshSourceTruncated,
          incomingWindowOldestMs:
            usedQChatRefresh && refreshWindowOldestMs > 0 ? refreshWindowOldestMs : undefined,
          cachedContiguousNewestMs: cachedContiguousMs > 0 ? cachedContiguousMs : undefined,
          maxPerRoom: 400,
        },
      );
      const refreshedNewestMs = getMessageTime(sorted[0]);
      if (refreshedNewestMs > 0) {
        contiguousSyncedNewestRef.current[cacheKey] = refreshMerge.hasGap
          ? refreshedNewestMs
          : Math.max(cachedContiguousMs, refreshedNewestMs);
      }

      const prevScopeMsgs = prevMsgs.filter(isInRefreshScope);
      const prevOldest = prevScopeMsgs.length
        ? getMessageTime(prevScopeMsgs[prevScopeMsgs.length - 1])
        : 0;

      const prevKeys = new Set<string>();
      for (const m of prevMsgs) {
        prevKeys.add(messageKey(m));
        for (const id of collectRoomMessageIds(m)) prevKeys.add(id);
      }
      const hasFresh = sorted.some((m) => {
        if (prevScopeMsgs.length >= ROOM_REFRESH_LIMIT && prevOldest > 0) {
          if (getMessageTime(m) < prevOldest) return false;
        }
        if (prevKeys.has(messageKey(m))) return false;
        return !collectRoomMessageIds(m).some((id) => prevKeys.has(id));
      });
      const prevHasDeleted = prevMsgs.some(
        (m) =>
          isHiddenControlMessage(m) || matchesDeletedMessageId(m, deletedRoomMsgIdsRef.current),
      );
      const prevHasLive = prevMsgs
        .slice(0, 30)
        .some((m) => Boolean((m as RoomMessageWire)?.__live));
      if (!refreshMerge.hasGap && !hasFresh && !prevHasDeleted && !prevHasLive) return;

      if (sorted.length > 0) {
        const latestIdolMsg = sorted.find((m) => isIdolMessage(m, selectedRoom, true));
        if (latestIdolMsg) {
          const latestTs = getMessageTime(latestIdolMsg);
          if (latestTs > 0) {
            recordRoomPreviewTime(channelId, latestTs, messagePreviewText(latestIdolMsg));
          }
        }
      }

      if (refreshMerge.hasGap) {
        roomNextTimeRef.current = refreshNextTime;
        hasMoreMessagesRef.current = refreshHasMore;
        setRoomNextTime(refreshNextTime);
        setHasMoreMessages(refreshHasMore);
        qchatHistoryCursorRef.current =
          usedQChatRefresh && refreshQChatMeta
            ? {
                channelId,
                includeFans: showFanMessages,
                time: refreshQChatMeta.nextTime,
                excludeMsgId: refreshQChatMeta.excludeMsgId,
                active: true,
              }
            : null;
      }

      setRoomMessages((prev) => {
        if (activeChannelRef.current !== channelId) return prev;
        roomMessagesChannelRef.current = channelId;
        const cleanedPrev = prev.filter(
          (m) =>
            !isHiddenControlMessage(m) && !matchesDeletedMessageId(m, deletedRoomMsgIdsRef.current),
        );
        const merged = refreshMerge.hasGap
          ? mergeMessages([] as RoomMessage[], refreshMerge.messages as RoomMessage[])
          : sorted.length
            ? mergeMessages(cleanedPrev, sorted)
            : mergeMessages(cleanedPrev, []);
        if (merged === cleanedPrev && cleanedPrev.length === prev.length) return prev;
        diagnoseUndefined(merged, 'REFRESH');
        roomMessagesRef.current = merged;
        return merged;
      });
    } catch (err) {
      const isGateErr = isRoomPermissionDeniedError(err) || isRoomChannelMissingError(err);
      if (
        canUseQChat &&
        !useQChatRefresh &&
        (roomMode !== 'small' || !smallRoomQuestionEnabledRef.current || !isGateErr)
      ) {
        try {
          const qc = await fetchQChatRoomHistoryPage({
            room: selectedRoom,
            channelId,
            includeFans: showFanMessages,
            endTime: 0,
            limit: Math.max(ROOM_REFRESH_LIMIT, 40),
          });
          if (
            qc.list.length > 0 &&
            seq === roomSeqRef.current &&
            activeChannelRef.current === channelId
          ) {
            setRoomMsgError('');
            setRoomMessages((prev) => {
              if (activeChannelRef.current !== channelId) return prev;
              const merged = mergeMessages(prev, qc.list);
              if (merged === prev) return prev;
              roomMessagesRef.current = merged;
              return merged;
            });
          }
          return;
        } catch {
          // ignore
        }
      }
      if (
        roomMode === 'small' &&
        smallRoomQuestionEnabledRef.current &&
        selectedRoom &&
        isGateErr
      ) {
        void handleSmallRoomAccessError({
          error: err,
          room: selectedRoom,
          channelId,
          seq,
          includeFans: showFanMessages,
        });
      } else if (isPocketAuthError(err)) {
        setRoomMsgError(errorMessage(err));
      }
    } finally {
      refreshingRef.current = false;
    }
  }, [
    fetchQChatRoomHistoryPage,
    handleSmallRoomAccessError,
    recordRoomPreviewTime,
    rememberDeletedMsgIds,
    roomMode,
    selectedRoom,
    showFanMessages,
  ]);
  refreshRoomMessagesRef.current = refreshRoomMessages;

  const rejoinActiveChannel = useCallback(() => {
    const target = activeRoomRef.current;
    const sid = String(target?.serverId || '').trim();
    const cid = String(target?.channelId || '').trim();
    if (sid && sid !== '0' && cid && cid !== '0') {
      void subscribeRoomChannel(sid, cid).then((ok) => {
        if (!ok && __DEV__) logWarn(`[qchat] rejoin 未成功 sid=${sid} cid=${cid}`);
      });
    }
  }, []);

  const followedServerIdsKey = useMemo(
    () =>
      Array.from(
        new Set(
          followed
            .map((item) => String(item.member?.serverId || '').trim())
            .filter((sid) => sid && sid !== '0'),
        ),
      )
        .sort()
        .join(','),
    [followed],
  );
  useEffect(() => {
    if (!followedServerIdsKey || !tokenTrimmed) return;
    void subscribeRoomChannelsBatch(followedServerIdsKey.split(','));
  }, [followedServerIdsKey, nimEpoch, tokenTrimmed]);

  useEffect(() => {
    if (!selectedRoom) return undefined;
    const canRefresh = () => navigation.isFocused() && AppState.currentState === 'active';
    const syncOnce = () => {
      rejoinActiveChannel();
      if (canRefresh()) void refreshRoomMessages();
    };
    const offConnected = onQChatConnected(() => {
      setRoomSendHint((prev) => (/连接|断开|QChat|尚未就绪|发送失败/i.test(prev) ? '' : prev));
      syncOnce();
    });
    const appStateSub = AppState.addEventListener('change', (next) => {
      if (next === 'active') syncOnce();
    });
    let focusSyncTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelFocusSync = () => {
      if (focusSyncTimer) {
        clearTimeout(focusSyncTimer);
        focusSyncTimer = null;
      }
    };
    const focusSub = navigation.addListener('focus', () => {
      cancelFocusSync();
      focusSyncTimer = setTimeout(() => {
        focusSyncTimer = null;
        syncOnce();
      }, 240);
    });
    const blurSub = navigation.addListener('blur', cancelFocusSync);
    return () => {
      cancelFocusSync();
      offConnected();
      appStateSub.remove();
      focusSub();
      blurSub();
    };
  }, [selectedRoom, refreshRoomMessages, navigation, rejoinActiveChannel]);

  useEffect(() => {
    if (!tokenTrimmed) return undefined;
    let disposed = false;
    let unsubscribe: (() => void) | null = null;
    observeRoomMessages((messages) => {
      if (disposed || !messages.length) return;
      const cid = activeChannelRef.current;
      const mappedPairs = messages.map((raw) => ({
        raw,
        mapped: qchatToRoomMessage(raw),
      }));
      const channelOwnerMap = followedChannelOwnerMapRef.current;
      const byChannel = new Map<string, RoomMessageWire>();
      const deletedByChannel = new Map<string, Set<string>>();
      const deletedInActiveChannel = new Set<string>();
      const visibleFresh: RoomMessageWire[] = [];
      for (const { raw, mapped } of mappedPairs) {
        const voiceEvent = parseVoiceEvent(raw);
        if (voiceEvent) {
          useOnMicStore.getState().applyVoiceEvent(voiceEvent);
          continue;
        }
        const msgCid = String(raw.channelId || '').trim();
        if (isDeletedMessage(raw) || isDeletedMessage(mapped)) {
          const delIds = Array.from(
            new Set([...extractDeletedMessageIds(raw), ...extractDeletedMessageIds(mapped)]),
          );
          if (delIds.length) {
            rememberDeletedMsgIds(delIds);
            markQChatCacheDeleted(delIds);
            if (msgCid) {
              let chDel = deletedByChannel.get(msgCid);
              if (!chDel) {
                chDel = new Set<string>();
                deletedByChannel.set(msgCid, chDel);
              }
              delIds.forEach((id) => chDel!.add(id));
            }
          }
          if (cid && msgCid === String(cid)) {
            delIds.forEach((id) => deletedInActiveChannel.add(id));
          }
          continue;
        }
        if (isHiddenControlMessage(mapped)) continue;
        if (
          cid &&
          selectedRoomRef.current &&
          msgCid === String(cid) &&
          !matchesDeletedMessageId(mapped, deletedRoomMsgIdsRef.current) &&
          (showFanMessagesRef.current ||
            isIdolMessage(mapped, selectedRoomRef.current, true) ||
            isSelfRoomMessage(
              mapped,
              selectedRoomRef.current,
              currentUserIdRef.current,
              getQChatSelfAccount(),
            ))
        ) {
          visibleFresh.push(mapped);
        }
        if (!msgCid) continue;
        const roomOwner = channelOwnerMap.get(msgCid) || channelMemberRef.current.get(msgCid);

        if (!roomOwner || !isIdolMessage(mapped, roomOwner, true)) continue;
        const msgTs = getMessageTime(mapped);
        const existing = byChannel.get(msgCid);
        if (!existing || msgTs >= getMessageTime(existing)) {
          byChannel.set(msgCid, mapped);
        }
        if (msgTs > 0) recordRoomPreviewTime(msgCid, msgTs, messagePreviewText(mapped));
      }
      if (deletedByChannel.size > 0) {
        const tk = tokenRef.current;
        const limitMb = roomCacheLimitRef.current;
        let timeCacheChanged = false;
        let scheduledTimeCacheFlush = false;
        deletedByChannel.forEach((delSet, delCid) => {
          const delArr = Array.from(delSet);
          if (!delArr.length) return;
          const pending = pendingQChatByChannelRef.current.get(delCid);
          if (pending && matchesDeletedMessageId(pending, delSet)) {
            pendingQChatByChannelRef.current.delete(delCid);
          }
          for (const scope of ['idol', 'all'] as const) {
            const key = `${delCid}_${scope}`;
            const entry = roomMessagesCache.current[key];
            if (entry) {
              const filtered = entry.messages.filter((m) => !matchesDeletedMessageId(m, delSet));
              if (filtered.length !== entry.messages.length) {
                roomMessagesCache.current[key] = { ...entry, messages: filtered };
                delete lastPersistedCacheSigRef.current[key];
              }
            }
          }
          if (tk) {
            void removeCachedRoomMessages(tk, delCid, delArr, limitMb);
          }
        });
        setFollowed((prev) => {
          let changed = false;
          const next = prev.map((entry) => {
            const bigCid = String(entry.member?.channelId || '').trim();
            const smallCid = String(entry.member?.yklzId || '').trim();
            const bigDel = bigCid ? deletedByChannel.get(bigCid) : undefined;
            const smallDel = smallCid ? deletedByChannel.get(smallCid) : undefined;
            const bigRecalled = Boolean(
              bigDel && entry.lastMessage && matchesDeletedMessageId(entry.lastMessage, bigDel),
            );
            const smallRecalled = Boolean(
              smallDel &&
              entry.lastSmallMessage &&
              matchesDeletedMessageId(entry.lastSmallMessage, smallDel),
            );
            if (!bigRecalled && !smallRecalled) return entry;
            changed = true;
            const bigFallback = bigRecalled
              ? ((roomMessagesCache.current[`${bigCid}_idol`]?.messages?.[0] as
                  RoomMessageWire | undefined) ?? null)
              : undefined;
            const smallFallback = smallRecalled
              ? ((roomMessagesCache.current[`${smallCid}_idol`]?.messages?.[0] as
                  RoomMessageWire | undefined) ?? null)
              : undefined;
            if (bigRecalled && bigCid) {
              const fbTs = bigFallback ? getMessageTime(bigFallback) : 0;
              if (bigFallback && fbTs > 0) {
                roomTimeCacheRef.current[bigCid] = {
                  timeMs: fbTs,
                  preview: messagePreviewText(bigFallback),
                };
              } else {
                delete roomTimeCacheRef.current[bigCid];
              }
              timeCacheChanged = true;
            }
            if (smallRecalled && smallCid) {
              const fbTs = smallFallback ? getMessageTime(smallFallback) : 0;
              if (smallFallback && fbTs > 0) {
                roomTimeCacheRef.current[smallCid] = {
                  timeMs: fbTs,
                  preview: messagePreviewText(smallFallback),
                };
              } else {
                delete roomTimeCacheRef.current[smallCid];
              }
              timeCacheChanged = true;
            }
            return {
              ...entry,
              ...(bigRecalled ? { lastMessage: bigFallback } : null),
              ...(smallRecalled ? { lastSmallMessage: smallFallback } : null),
            };
          });
          if (timeCacheChanged && !scheduledTimeCacheFlush) {
            scheduledTimeCacheFlush = true;
            setTimeout(() => {
              AsyncStorage.setItem(
                ROOM_LAST_TIME_CACHE_KEY,
                JSON.stringify(roomTimeCacheRef.current),
              ).catch(() => {});
              setRoomTimeCacheVer((v) => v + 1);
            }, 0);
          }
          return changed ? next : prev;
        });
      }
      if (byChannel.size > 0) {
        if (!isRoomsFocusedRef.current && !selectedRoomRef.current) {
          byChannel.forEach((msg, chId) => {
            const prevPending = pendingQChatByChannelRef.current.get(chId);
            if (!prevPending || getMessageTime(msg) >= getMessageTime(prevPending)) {
              pendingQChatByChannelRef.current.set(chId, msg);
            }
          });
        } else {
          setFollowed((prev) => {
            let changed = false;
            const next = prev.map((entry) => {
              const bigCid = String(entry.member?.channelId || '').trim();
              const smallCid = String(entry.member?.yklzId || '').trim();
              const rawBigMsg = bigCid ? byChannel.get(bigCid) : undefined;
              const rawSmallMsg = smallCid ? byChannel.get(smallCid) : undefined;
              const bigMsg =
                rawBigMsg &&
                (!entry.lastMessage ||
                  getMessageTime(rawBigMsg) >= getMessageTime(entry.lastMessage))
                  ? rawBigMsg
                  : undefined;
              const smallMsg =
                rawSmallMsg &&
                (!entry.lastSmallMessage ||
                  getMessageTime(rawSmallMsg) >= getMessageTime(entry.lastSmallMessage))
                  ? rawSmallMsg
                  : undefined;
              if (!bigMsg && !smallMsg) return entry;
              changed = true;
              return {
                ...entry,
                ...(bigMsg ? { lastMessage: bigMsg as unknown as RoomMessageWire } : null),
                ...(smallMsg ? { lastSmallMessage: smallMsg as unknown as RoomMessageWire } : null),
              };
            });
            return changed ? next : prev;
          });
        }
      }
      if (!cid || !selectedRoomRef.current) return;
      if (__DEV__) {
        logWarn(
          `[qchat] recv=${messages.length} matched=${visibleFresh.length} del=${deletedInActiveChannel.size}`,
        );
      }
      if (!visibleFresh.length && deletedInActiveChannel.size === 0) return;
      if (visibleFresh.length > 0) {
        lastRoomPushAtRef.current = Date.now();
        roomPushCountRef.current += 1;
        if (roomPushCountRef.current <= 3) {
          logInfo(
            `[qchat] 实时推送到达 ${visibleFresh.length} 条（本房间第 ${roomPushCountRef.current} 次）`,
            'room.live',
          );
        }
      }
      setRoomMessages((prev) => {
        if (activeChannelRef.current !== cid) return prev;
        roomMessagesChannelRef.current = cid;
        const cleanedPrev =
          deletedInActiveChannel.size > 0
            ? prev.filter(
                (m) =>
                  !matchesDeletedMessageId(m, deletedInActiveChannel) && !isHiddenControlMessage(m),
              )
            : prev;
        const merged =
          visibleFresh.length > 0 ? mergeMessages(cleanedPrev, visibleFresh) : cleanedPrev;
        diagnoseUndefined(merged, 'QCHAT');
        roomMessagesRef.current = merged;
        return merged;
      });
    })
      .then((unsub) => {
        if (disposed) {
          unsub();
          return;
        }
        unsubscribe = unsub;
        if (selectedRoomRef.current) rejoinActiveChannel();
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      if (unsubscribe) unsubscribe();
    };
  }, [nimEpoch, tokenTrimmed, recordRoomPreviewTime, rejoinActiveChannel, rememberDeletedMsgIds]);

  useEffect(() => {
    if (!tokenTrimmed) return;
    return subscribeGlobalFeedRoomCached((ev) => {
      if (String(ev.token || '').trim() !== tokenTrimmed) return;
      const cid = String(ev.channelId || '').trim();
      const latestMsg = ev.latestMsg;
      if (!cid || !latestMsg) return;
      const latestTs = getMessageTime(latestMsg);
      if (latestTs <= 0) return;
      const previewText = messagePreviewText(latestMsg);
      const prevCachedTime = roomTimeCacheRef.current[cid]?.timeMs || 0;
      if (latestTs >= prevCachedTime) {
        recordRoomPreviewTime(cid, latestTs, previewText);
      }

      const evMemberId = String(ev.memberId || '').trim();
      const evServerId = String(ev.serverId || '').trim();
      setFollowed((prev) => {
        let changed = false;
        const next = prev.map((entry) => {
          const bigCid = String(entry.member?.channelId || '').trim();
          const smallCid = String(entry.member?.yklzId || '').trim();
          const isBigMatch = Boolean(bigCid && bigCid === cid);
          const isSmallMatch = Boolean(smallCid && smallCid !== '0' && smallCid === cid);
          const isDiscoveredSmallMatch =
            !isBigMatch &&
            !isSmallMatch &&
            Boolean(bigCid && bigCid !== '0' && bigCid !== cid) &&
            ((evMemberId &&
              (entry.memberId === evMemberId ||
                String(entry.member?.id || '') === evMemberId ||
                String(entry.member?.userId || '') === evMemberId ||
                String(entry.member?.memberId || '') === evMemberId)) ||
              (evServerId && String(entry.member?.serverId || '').trim() === evServerId));

          if (!isBigMatch && !isSmallMatch && !isDiscoveredSmallMatch) return entry;

          const safeMsg = sanitizeRoomPreview(latestMsg, entry.member);
          if (!safeMsg) return entry;

          if (isBigMatch) {
            const prevTs = entry.lastMessage ? getMessageTime(entry.lastMessage) : 0;
            if (!entry.lastMessage || latestTs >= prevTs) {
              changed = true;
              return {
                ...entry,
                lastMessage: safeMsg,
              };
            }
            return entry;
          }

          const prevSmallTs = entry.lastSmallMessage ? getMessageTime(entry.lastSmallMessage) : 0;
          if (!entry.lastSmallMessage || latestTs >= prevSmallTs) {
            changed = true;
            const patchedMember =
              isDiscoveredSmallMatch && entry.member && String(entry.member.yklzId || '') !== cid
                ? { ...entry.member, yklzId: cid }
                : entry.member;
            return {
              ...entry,
              member: patchedMember,
              lastSmallMessage: safeMsg,
            };
          }
          return entry;
        });
        if (changed) void writeFollowedRoomsSnapshot(tokenTrimmed, next);
        return changed ? next : prev;
      });
    });
  }, [tokenTrimmed, recordRoomPreviewTime]);

  const resolveLiveAndOpen = useCallback(
    async (media: RoomMedia) => {
      const key = String(media.liveId || media.url || 'live');

      if (liveResolve?.key === key && !liveResolve.error) return;
      const token = ++liveResolveToken.current;
      setLiveResolve({ key, error: '', media });
      try {
        const resolved = await resolveRoomLiveMediaWithRetry(media);
        if (token !== liveResolveToken.current) return;
        if (!resolved.url) {
          setLiveResolve({ key, error: t('解析直播地址失败，请检查网络后重试'), media });
          return;
        }
        setLiveResolve(null);

        const isVod = roomTapIsVod(resolved);
        const liveUrl = resolved.url;
        setRoomPlayer({
          ...resolved,
          isLive: !isVod,
          needsVlc: resolved.needsVlc || streamNeedsProxy(liveUrl),
        });
        if (!isVod && resolved.liveId) {
          const rm = selectedRoomRef.current;
          useDiscoveredLivesStore.getState().addDiscoveredLive({
            liveId: String(resolved.liveId),
            title: resolved.title || rm?.ownerName || '',
            liveRoomTitle: resolved.title || '',
            screenDirection: 0,
            liveType: resolved.type === 'audio' ? 2 : 1,
            startTime: Date.now(),
            endTime: 0,
            playUrl: liveUrl,
            playPath: liveUrl,
            liveCover: resolved.cover || rm?.avatar || '',
            coverPath: resolved.cover || rm?.avatar || '',
            nickname: rm?.ownerName || resolved.title || '',
            isRecording: false,
            clubId: '',
            groupId: 0,
            userId: rm?.userId ? String(rm.userId) : rm?.id ? String(rm.id) : '',
          });
        }

        setRoomPlayerFullscreen(false);
      } catch (e) {
        if (token === liveResolveToken.current) {
          setLiveResolve({
            key,
            error: errorMessage(e) || t('解析直播地址失败，请检查网络后重试'),
            media,
          });
        }
      }
    },
    [liveResolve, t],
  );

  const cancelLiveResolve = useCallback(() => {
    liveResolveToken.current += 1;
    setLiveResolve(null);
  }, []);
  cancelLiveResolveRef.current = cancelLiveResolve;

  const playMedia = useCallback(
    async (media: RoomMedia) => {
      if (media.type === 'link') {
        const url = media.url || media.title;
        if (url) Linking.openURL(url).catch(() => showToast(t('这个链接无法直接打开。')));
        return;
      }
      if (playingMedia?.url && playingMedia.url === media.url) {
        setPlayingMedia(null);
        return;
      }
      const next = media;
      try {
        if (media.type === 'live' || media.liveId) {
          if (media.url) {
            const isVod = roomTapIsVod(media);
            setRoomPlayer({
              ...media,
              isLive: !isVod,
              needsVlc: media.needsVlc || streamNeedsProxy(media.url),
            });
            setRoomPlayerFullscreen(false);
            return;
          }
          if (!media.liveId) {
            showToast(t('无法解析直播地址，请重试'));
            return;
          }

          resolveLiveAndOpen(media);
          return;
        }
        if (next.type === 'video' || next.type === 'audio') {
          const playerStore = usePlayerStore.getState();
          if (playerStore.fullscreen) playerStore.setFullscreen(false);
          if (playerStore.rotateDeg !== 0) playerStore.setRotateDeg(0);
          ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(
            () => {},
          );
          setRoomPlayer({
            ...next,
            isLive: false,
            needsVlc: streamNeedsProxy(next.url),
          });
          setRoomPlayerFullscreen(false);
          return;
        }
        setPlayingMedia(next);
      } catch (error) {
        showDialog(t('播放失败'), errorMessage(error));
      }
    },
    [playingMedia, showToast, t, resolveLiveAndOpen],
  );

  const openRoomRankPanel = useCallback(async () => {
    if (!roomPlayer?.liveId) {
      setRankRows([]);
      setRankLoading(false);
      setRankStatus(t('该直播来源暂不支持贡献榜（如快捷开播/分享卡）'));
      setRankVisible(true);
      return;
    }
    setRankVisible(true);
    setRankStatus('');
    setRankRows([]);
    setRankLoading(true);
    try {
      const res = await pocketApi.getLiveRank(String(roomPlayer.liveId));
      const rows = normalizeLiveRank(res);
      setRankRows(rows);
      setRankStatus(
        rows.length ? t('已加载 {count} 位贡献用户', { count: rows.length }) : t('贡献榜为空'),
      );
    } catch (error) {
      setRankRows([]);
      setRankStatus(t('贡献榜加载失败：{msg}', { msg: errorMessage(error) }));
    } finally {
      setRankLoading(false);
    }
  }, [roomPlayer, t]);

  const downloadMedia = useCallback(
    async (media: RoomMedia, sourceItem?: RoomMessageWire | null, senderName?: string) => {
      try {
        let next = media;
        if ((media.type === 'live' || media.liveId) && !media.url) {
          next = await resolveRoomLiveMedia(media);
        }
        const url = next.url || media.url;
        if (!url) {
          showToast(t('没有可下载地址'));
          return;
        }
        const dlType =
          next.type === 'live'
            ? 'replay'
            : next.type === 'audio'
              ? 'voice'
              : next.type === 'image'
                ? 'image'
                : next.type === 'video'
                  ? 'video'
                  : 'file';
        const room = selectedRoomRef.current;
        const msgTs =
          Number(
            sourceItem?.msgTime ||
              sourceItem?.time ||
              sourceItem?.ctime ||
              sourceItem?.sendTime ||
              sourceItem?.timestamp ||
              sourceItem?.createTime ||
              0,
          ) || undefined;
        const payload = sourceItem ? messagePayload(sourceItem) : null;
        const flipInfo =
          sourceItem && payload
            ? getRoomFlipInfo(payload, String(sourceItem?.msgType || sourceItem?.extMsgType || ''))
            : null;
        const nick = String(senderName || (room ? shortName(room) : '') || '').trim();
        const kindLabel = flipInfo
          ? next.type === 'audio'
            ? t('语音翻牌')
            : next.type === 'video'
              ? t('视频翻牌')
              : t('翻牌')
          : next.title;
        const builtName =
          dlType === 'voice' || dlType === 'video' || dlType === 'image'
            ? buildMediaDownloadName({
                date: msgTs,
                nickname: nick || undefined,
                kind: kindLabel,
                snippet: flipInfo?.question || '',
                fallbackPrefix: flipInfo ? 'flip' : dlType,
              })
            : next.title;
        const resolvedReplayLiveId =
          dlType === 'replay'
            ? String(next.liveId || media.liveId || extractLiveIdFromReplayUrl(url) || '').trim() ||
              undefined
            : undefined;
        await enqueueDownload({
          url,
          type: dlType,
          name: builtName,
          replayMeta: {
            liveId: resolvedReplayLiveId,
            title: next.title || undefined,
            cover: next.cover || media.cover || undefined,
            nickname: nick || undefined,
            avatar: room?.avatar || undefined,
            startTime: msgTs,
            durationSec: Number(next.duration) || undefined,
          },
          resolveDanmaku: resolvedReplayLiveId
            ? () => fetchReplayDanmakuItems({ liveId: resolvedReplayLiveId })
            : undefined,
        });
        showToast(t('已加入下载管理'));
      } catch (error) {
        showToast(t('下载失败：{msg}', { msg: errorMessage(error) }));
      }
    },
    [showToast, t],
  );

  const liveMemberMap = useMemo(() => {
    const map = new Map<string, Member>();
    followed.forEach((item) => {
      const matched = memberLookupMap.get(String(item.memberId || '').trim());
      if (matched) map.set(item.memberId, matched);
    });
    return map;
  }, [followed, memberLookupMap]);

  const visibleFollowedRooms = useMemo(
    () =>
      followed.filter((item) => {
        const m = liveMemberMap.get(item.memberId) || item.member;
        return !m || isRoomMember(m);
      }),
    [followed, liveMemberMap],
  );

  const followedMembers = useMemo(() => {
    const out: Array<{
      memberId: string;
      name: string;
      team: string;
      aliasIds: string[];
    }> = [];
    const seen = new Set<string>();
    for (const item of visibleFollowedRooms) {
      const m = liveMemberMap.get(item.memberId) || item.member;
      const cid = canonicalMemberGroupId(item.memberId, m);
      if (!cid || seen.has(cid)) continue;
      seen.add(cid);
      out.push({
        memberId: cid,
        name: shortName(m, item.memberId),
        team: m?.team || '',
        aliasIds: collectMemberCandidateIds(item.memberId, m),
      });
    }
    return out;
  }, [visibleFollowedRooms, liveMemberMap]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let list = visibleFollowedRooms;
    const pinnedIds = new Set(pinned);
    if (q) {
      list = list.filter((item) => {
        const member = liveMemberMap.get(item.memberId) || item.member;
        if (!member) return false;
        return memberSearchText(member).includes(q);
      });
    } else if (roomFilter === 'pinned') {
      list = list.filter((item) => pinnedIds.has(item.memberId));
    }
    if (activeGroupId) {
      const grp = roomGroups.find((g) => g.id === activeGroupId);
      if (grp) {
        list = list.filter((item) =>
          memberMatchesGroupIds(
            grp.memberIds,
            item.memberId,
            liveMemberMap.get(item.memberId) || item.member,
          ),
        );
      }
    }

    const pinRank = new Map<string, number>();
    pinned.forEach((id, idx) => pinRank.set(id, idx));
    return [...list].sort((a, b) => {
      const pa = pinRank.get(a.memberId) ?? Number.MAX_SAFE_INTEGER;
      const pb = pinRank.get(b.memberId) ?? Number.MAX_SAFE_INTEGER;
      if (pa !== pb) return pa - pb;
      return 0;
    });
  }, [
    visibleFollowedRooms,
    liveMemberMap,
    searchQuery,
    pinned,
    roomFilter,
    activeGroupId,
    roomGroups,
  ]);

  useEffect(() => {
    if (activeGroupId && !roomGroups.some((g) => g.id === activeGroupId)) {
      setActiveGroupId(null);
    }
  }, [activeGroupId, roomGroups]);

  const prevListFilterRef = useRef<{ groupId: string | null; roomFilter: RoomListFilter }>({
    groupId: activeGroupId,
    roomFilter,
  });
  useEffect(() => {
    const prev = prevListFilterRef.current;
    if (prev.groupId !== activeGroupId || prev.roomFilter !== roomFilter) {
      prevListFilterRef.current = { groupId: activeGroupId, roomFilter };
      if (!selectedRoom && !searchOpen && !memberBrowseOpen) {
        roomsFollowedListRef.current?.scrollToOffset?.({ offset: 0, animated: false });
      }
    }
  }, [activeGroupId, roomFilter, selectedRoom, searchOpen, memberBrowseOpen]);

  const roomsGroupHeader = useMemo(() => {
    const authBanner =
      token && followedError && isPocketAuthError(followedError) ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            marginHorizontal: 14,
            marginBottom: 8,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: 14,
            borderCurve: 'continuous',
            backgroundColor: palette.dangerSoft,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: palette.danger,
          }}
        >
          <MaterialCommunityIcons name="alert-circle-outline" size={16} color={palette.danger} />
          <Text
            numberOfLines={2}
            style={{
              fontSize: 12,
              fontFamily: fontFamily.system,
              fontWeight: '600',
              color: palette.label,
              flex: 1,
            }}
          >
            {t('口袋登录已失效，请重新登录以恢复消息')}
          </Text>
          <ScalePressable
            activeOpacity={0.75}
            hitSlop={{ top: 6, bottom: 6, left: 4, right: 6 }}
            onPress={() => {
              hapticSelection();
              navigation.navigate('LoginScreen');
            }}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 12,
              borderCurve: 'continuous',
              backgroundColor: palette.danger,
            }}
          >
            <Text
              style={{
                fontSize: 11,
                fontFamily: fontFamily.system,
                fontWeight: '700',
                color: palette.onTint,
              }}
            >
              {t('重新登录')}
            </Text>
          </ScalePressable>
        </View>
      ) : null;
    if (!token || visibleFollowedRooms.length === 0) return authBanner;
    if (roomGroups.length === 0) {
      return (
        <>
          {authBanner}
          <View style={styles.groupStripWrap}>
            <ScalePressable
              pressedScale={0.94}
              onPress={() => {
                hapticSelection();
                setGroupsModalState({ visible: true });
              }}
              accessibilityRole="button"
              accessibilityLabel={t('创建分组')}
              hitSlop={6}
            >
              <GlassSurface
                role="chip"
                radius={17}
                frostedOnly
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 5,
                  height: 34,
                  paddingHorizontal: 12,
                  borderColor:
                    palette.name === 'dark' ? 'rgba(255,255,255,0.12)' : 'rgba(18,22,36,0.07)',
                }}
              >
                <MaterialCommunityIcons name="folder-plus-outline" size={16} color={palette.tint} />
                <Text style={{ fontSize: 12, fontWeight: '600', color: palette.tint }}>
                  {t('分组')}
                </Text>
              </GlassSurface>
            </ScalePressable>
          </View>
        </>
      );
    }
    const groupOptions = [
      { key: '__all__', label: t('全部分组') },
      ...roomGroups.map((grp) => {
        const activeCount = visibleFollowedRooms.filter((item) =>
          memberMatchesGroupIds(
            grp.memberIds,
            item.memberId,
            liveMemberMap.get(item.memberId) || item.member,
          ),
        ).length;
        return { key: grp.id, label: `${grp.name} (${activeCount})` };
      }),
    ];
    return (
      <>
        {authBanner}
        <View style={styles.groupStripWrap}>
          <View style={styles.groupStripSegWrap}>
            <GlassSegmentedScroll
              role="chip"
              frostedOnly
              height={FLOATING_SUB_BAR_HEIGHT}
              labelFontSize={12}
              cellPaddingHorizontal={11}
              options={groupOptions}
              value={activeGroupId || '__all__'}
              onChange={(k) => startTransition(() => setActiveGroupId(k === '__all__' ? null : k))}
            />
          </View>
          <ScalePressable
            pressedScale={0.92}
            onPress={() => {
              hapticSelection();
              setGroupsModalState({ visible: true });
            }}
            accessibilityRole="button"
            accessibilityLabel={t('管理分组')}
            hitSlop={6}
          >
            <GlassSurface
              role="chip"
              radius={FLOATING_SUB_BAR_HEIGHT / 2}
              frostedOnly
              style={[
                styles.groupManageBtn,
                {
                  borderColor:
                    palette.name === 'dark' ? 'rgba(255,255,255,0.12)' : 'rgba(18,22,36,0.07)',
                },
              ]}
            >
              <MaterialCommunityIcons name="folder-cog-outline" size={17} color={palette.tint} />
            </GlassSurface>
          </ScalePressable>
        </View>
      </>
    );
  }, [
    token,
    followedError,
    visibleFollowedRooms,
    liveMemberMap,
    activeGroupId,
    roomGroups,
    navigation,
    palette.danger,
    palette.dangerSoft,
    palette.label,
    palette.name,
    palette.onTint,
    palette.tint,
    t,
  ]);

  const roomsHeaderSegStyle = useMemo(
    () => ({
      width: getFloatingTwoTabSegmentWidth(roomWidth),
      alignSelf: 'auto' as const,
    }),
    [roomWidth],
  );
  const roomsHeaderSegFontSize = roomWidth < 360 ? 11 : 12.5;

  const roomsHeaderLeft = useMemo(
    () => (
      <GlassSegmented
        key="rooms-filter-seg"
        role="bar"
        bare
        options={[
          { key: 'all', label: t('全部') },
          { key: 'pinned', label: t('置顶') },
        ]}
        value={roomFilter}
        onChange={(k) => startTransition(() => setRoomFilter(k as RoomListFilter))}
        height={FLOATING_BAR_HEIGHT}
        labelFontSize={roomsHeaderSegFontSize}
        frostedOnly={!!selectedRoom && !roomClosing}
        style={roomsHeaderSegStyle}
      />
    ),
    [roomClosing, roomFilter, roomsHeaderSegFontSize, roomsHeaderSegStyle, selectedRoom, t],
  );

  const openMemberDatabase = useCallback((initialQuery = '') => {
    Keyboard.dismiss();
    startTransition(() => {
      setSearchOpen(false);
      setSearchQuery('');
      setDbScope('in');
      setDbGroup('ALL');
      setDbTeam('ALL');
      setDbUnfollowedOnly(false);
      setDbQuery(initialQuery);
      setMemberBrowseOpen(true);
    });
    if (useMemberStore.getState().members.length === 0) {
      void ensureMemberData().catch(() => {});
    }
  }, []);

  const handleSyncMemberDb = useCallback(async () => {
    if (dbSyncingRef.current) return;
    dbSyncingRef.current = true;
    setDbSyncing(true);
    try {
      const res = await updateMemberData();
      showToast(
        res?.detail ? t('更新成功：{detail}', { detail: res.detail }) : t('成员数据已更新'),
      );
    } catch (e) {
      showToast(t('更新失败：{msg}（已保留本地数据）', { msg: errorMessage(e) }));
    } finally {
      dbSyncingRef.current = false;
      setDbSyncing(false);
    }
  }, [showToast, t]);

  const roomsHeaderRight = useMemo(
    () => (
      <>
        <FloatingHeaderAction
          icon={memberBrowseOpen ? 'close' : 'account-plus-outline'}
          active={memberBrowseOpen}
          accessibilityLabel={memberBrowseOpen ? t('关闭') : t('成员数据库')}
          onPress={() => {
            if (memberBrowseOpen) {
              Keyboard.dismiss();
              startTransition(() => {
                setMemberBrowseOpen(false);
                setDbQuery('');
              });
            } else {
              openMemberDatabase('');
            }
          }}
        />
        <FloatingHeaderAction
          icon={searchOpen ? 'close' : 'magnify'}
          active={searchOpen}
          accessibilityLabel={searchOpen ? t('关闭搜索') : t('搜索')}
          onPress={() => {
            if (searchOpen) {
              Keyboard.dismiss();
              startTransition(() => {
                setSearchOpen(false);
                setSearchQuery('');
              });
            } else {
              Keyboard.dismiss();
              startTransition(() => {
                setMemberBrowseOpen(false);
                setDbQuery('');
                setSearchQuery('');
                setSearchOpen(true);
              });
            }
          }}
        />
        <FloatingHeaderAction
          icon="refresh"
          accessibilityLabel={t('刷新')}
          onPress={() => {
            smallRoomProbedRef.current.clear();
            inaccessibleSmallChannelsRef.current.clear();
            loadFollowed();
            if (memberBrowseOpen) {
              void handleSyncMemberDb();
            }
          }}
        />
      </>
    ),
    [handleSyncMemberDb, loadFollowed, memberBrowseOpen, openMemberDatabase, searchOpen, t],
  );

  // 数据库模式：所有统计与过滤均直接从实时 members store 派生，确保成员库更新后立即同步呈现。
  const dbScopeTotal = useMemo(
    () => (memberBrowseOpen ? filterMembersByScope(members, dbScope).length : 0),
    [members, dbScope, memberBrowseOpen],
  );

  const dbGroupSummaries = useMemo(
    () => (memberBrowseOpen ? summarizeMemberGroups(members, dbScope) : []),
    [members, dbScope, memberBrowseOpen],
  );

  const effectiveDbGroup = useMemo(() => {
    if (dbGroup === 'ALL') return 'ALL';
    return dbGroupSummaries.some((item) => item.group === dbGroup) ? dbGroup : 'ALL';
  }, [dbGroup, dbGroupSummaries]);

  const dbTeamSummaries = useMemo(
    () => (memberBrowseOpen ? summarizeMemberTeams(members, dbScope, effectiveDbGroup) : []),
    [members, dbScope, effectiveDbGroup, memberBrowseOpen],
  );

  const effectiveDbTeam = useMemo(() => {
    if (dbTeam === 'ALL') return 'ALL';
    return dbTeamSummaries.some((item) => item.team === dbTeam) ? dbTeam : 'ALL';
  }, [dbTeam, dbTeamSummaries]);

  useEffect(() => {
    if (effectiveDbGroup !== dbGroup) setDbGroup(effectiveDbGroup);
  }, [dbGroup, effectiveDbGroup]);

  useEffect(() => {
    if (effectiveDbTeam !== dbTeam) setDbTeam(effectiveDbTeam);
  }, [dbTeam, effectiveDbTeam]);

  const prevDbFilterRef = useRef<{
    scope: MemberCatalogScope;
    group: string;
    team: string;
    unfollowedOnly: boolean;
  }>({
    scope: dbScope,
    group: effectiveDbGroup,
    team: effectiveDbTeam,
    unfollowedOnly: dbUnfollowedOnly,
  });
  useEffect(() => {
    const prev = prevDbFilterRef.current;
    if (
      prev.scope !== dbScope ||
      prev.group !== effectiveDbGroup ||
      prev.team !== effectiveDbTeam ||
      prev.unfollowedOnly !== dbUnfollowedOnly
    ) {
      prevDbFilterRef.current = {
        scope: dbScope,
        group: effectiveDbGroup,
        team: effectiveDbTeam,
        unfollowedOnly: dbUnfollowedOnly,
      };
      if (memberBrowseOpen && !selectedRoom) {
        memberDbListRef.current?.scrollToOffset?.({ offset: 0, animated: false });
      }
    }
  }, [
    dbScope,
    effectiveDbGroup,
    effectiveDbTeam,
    dbUnfollowedOnly,
    memberBrowseOpen,
    selectedRoom,
  ]);

  const dbGroupOptions = useMemo(
    () => [
      { key: 'ALL', label: `${t('全部')} ${dbScopeTotal}` },
      ...dbGroupSummaries.map((item) => ({
        key: item.group,
        label: `${item.group} ${item.count}`,
      })),
    ],
    [dbGroupSummaries, dbScopeTotal, t],
  );

  const dbTeamOptions = useMemo(
    () => [
      { key: 'ALL', label: t('全部队伍') },
      ...dbTeamSummaries.map((item) => ({
        key: item.team,
        label: `${item.team} ${item.count}`,
      })),
    ],
    [dbTeamSummaries, t],
  );

  const dbMembers = useMemo(
    () =>
      memberBrowseOpen
        ? filterCatalogMembers(members, {
            scope: dbScope,
            group: effectiveDbGroup,
            team: effectiveDbTeam,
            query: dbQuery,
            unfollowedOnly: dbUnfollowedOnly,
            followedIds,
          })
        : EMPTY_MEMBERS,
    [
      members,
      dbScope,
      effectiveDbGroup,
      effectiveDbTeam,
      dbQuery,
      dbUnfollowedOnly,
      followedIds,
      memberBrowseOpen,
    ],
  );

  const searchCatalogHits = useMemo(() => {
    const q = searchQuery.trim();
    if (!searchOpen || memberBrowseOpen || !q) return EMPTY_MEMBERS;
    return searchUnfollowedCatalogMembers(members, q, followedIds, 30);
  }, [members, searchOpen, memberBrowseOpen, searchQuery, followedIds]);

  const quickSearchRows = useMemo((): QuickSearchRow[] => {
    const q = searchQuery.trim();
    if (!searchOpen || memberBrowseOpen || !q) return [];
    const rows: QuickSearchRow[] = [];
    if (filtered.length > 0) {
      rows.push({
        kind: 'section',
        key: 'sec-rooms',
        title: t('已关注房间'),
        count: filtered.length,
      });
      for (const room of filtered) {
        rows.push({ kind: 'room', key: `room:${room.memberId}`, room });
      }
    }
    if (searchCatalogHits.length > 0) {
      rows.push({
        kind: 'section',
        key: 'sec-catalog',
        title: t('成员库更多结果'),
        count: searchCatalogHits.length,
      });
      searchCatalogHits.forEach((member, idx) => {
        rows.push({
          kind: 'catalog',
          key: `cat:${catalogMemberUniqueKey(member)}`,
          member,
          showDivider: idx > 0,
        });
      });
    }
    if (rows.length > 0) {
      rows.push({ kind: 'dbCta', key: 'db-cta' });
    }
    return rows;
  }, [filtered, memberBrowseOpen, searchCatalogHits, searchOpen, searchQuery, t]);

  const roomsExtraData = useMemo(
    () => ({ showRoomListTime, roomTimeCacheVer, followedIds, followBusy }),
    [showRoomListTime, roomTimeCacheVer, followedIds, followBusy],
  );

  const roomBaseMessages = useMemo(() => {
    const clean = roomMessages.filter(
      (item) =>
        Boolean(item) &&
        !isHiddenControlMessage(item) &&
        !matchesDeletedMessageId(item, deletedRoomMsgIdsRef.current),
    );
    if (!selectedRoom) return clean;
    return showFanMessages
      ? clean
      : clean.filter(
          (item) =>
            resolveRoomMessageRole(item, selectedRoom, false, currentUserId, memberIdSet) !== 'fan',
        );
  }, [roomMessages, selectedRoom, showFanMessages, currentUserId, memberIdSet]);

  const hasActiveRoomFilters = roomMsgTypeFilters.length > 0 || roomDateFilter !== 'all';
  const deferredMsgTypeFilters = useDeferredValue(roomMsgTypeFilters);
  const deferredDateFilter = useDeferredValue(roomDateFilter);
  const filterMetaNeeded = roomFilterOpen || dateJumpOpen || hasActiveRoomFilters;

  const roomDateFilteredBaseMessages = useMemo(
    () =>
      deferredDateFilter === 'all'
        ? roomBaseMessages
        : roomBaseMessages.filter((item) => matchesRoomDateFilter(item, deferredDateFilter)),
    [roomBaseMessages, deferredDateFilter],
  );

  const roomTypeCounts = useMemo(() => {
    if (!filterMetaNeeded) return EMPTY_ROOM_TYPE_COUNTS;
    return computeRoomMessageTypeCounts(roomDateFilteredBaseMessages);
  }, [filterMetaNeeded, roomDateFilteredBaseMessages]);

  const roomDateCountMap = useMemo(() => {
    if (!filterMetaNeeded) return EMPTY_DATE_COUNT_MAP;
    const counts = new Map<string, number>();
    for (let i = 0; i < roomBaseMessages.length; i += 1) {
      const key = getIndexedRoomMessageDateKey(roomBaseMessages[i]);
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }, [filterMetaNeeded, roomBaseMessages]);

  const roomAvailableDates = useMemo(() => {
    if (!filterMetaNeeded || roomDateCountMap.size === 0) return EMPTY_AVAILABLE_DATES;
    const todayKey = formatLocalDateKey(Date.now());
    const currentYear = String(new Date().getFullYear());
    return Array.from(roomDateCountMap.entries())
      .filter(([key]) => key !== todayKey)
      .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
      .slice(0, 10)
      .map(([key, count]) => ({
        key,
        label: key.startsWith(`${currentYear}-`) ? key.slice(5) : key.slice(2),
        count,
      }));
  }, [filterMetaNeeded, roomDateCountMap]);

  const roomTypeFilterOptions = useMemo<Array<{ key: RoomMessageTypeFilter; label: string }>>(
    () => [
      { key: 'all', label: t('全部') },
      { key: 'text', label: t('文字') },
      { key: 'image', label: t('图片') },
      { key: 'voice', label: t('语音') },
      { key: 'video', label: t('视频') },
      { key: 'flip', label: t('翻牌') },
      { key: 'live', label: t('直播') },
      { key: 'gift', label: t('礼物') },
    ],
    [t],
  );

  const roomDateFilterOptions = useMemo<Array<{ key: RoomMessageDateFilter; label: string }>>(
    () => [
      { key: 'all', label: t('不限时间') },
      { key: 'today', label: t('今天') },
      { key: '7d', label: t('近7天') },
      { key: '30d', label: t('近30天') },
    ],
    [t],
  );

  const toggleRoomMsgTypeFilter = useCallback((next: RoomMessageTypeFilter) => {
    hapticSelection();
    searchPausedByUserRef.current = false;
    if (next === 'all') {
      setRoomMsgTypeFilters([]);
      return;
    }
    setRoomMsgTypeFilters((prev) =>
      prev.includes(next) ? prev.filter((item) => item !== next) : [...prev, next],
    );
  }, []);

  const selectRoomDateFilter = useCallback((next: RoomMessageDateFilter) => {
    hapticSelection();
    searchPausedByUserRef.current = false;
    setRoomDateFilter((prev) => (prev === next && next !== 'all' ? 'all' : next));
  }, []);

  const handleSelectCalendarDate = useCallback((next: RoomMessageDateFilter) => {
    hapticSelection();
    searchPausedByUserRef.current = false;
    setRoomDateFilter(next);
    setDateJumpOpen(false);
  }, []);

  const activeFilterSummary = useMemo(() => {
    const parts: string[] = [];
    if (roomMsgTypeFilters.length > 0) {
      const labelMap = new Map(roomTypeFilterOptions.map((o) => [o.key, o.label]));
      parts.push(roomMsgTypeFilters.map((k) => labelMap.get(k) || k).join('+'));
    }
    if (roomDateFilter !== 'all') {
      const presetLabel = roomDateFilterOptions.find((o) => o.key === roomDateFilter)?.label;
      const dateLabel =
        presetLabel ||
        roomAvailableDates.find((d) => d.key === roomDateFilter)?.label ||
        roomDateFilter;
      if (dateLabel) parts.push(dateLabel);
    }
    return parts.join(' · ');
  }, [
    roomMsgTypeFilters,
    roomTypeFilterOptions,
    roomDateFilter,
    roomDateFilterOptions,
    roomAvailableDates,
  ]);

  const dateFloorMs = getRoomDateFilterFloorMs(roomDateFilter);
  const normalizedNextTimeMs =
    roomNextTime > 0 && roomNextTime < 1e12 ? roomNextTime * 1000 : roomNextTime;
  const beyondDateFloor =
    dateFloorMs > 0 && normalizedNextTimeMs > 0 && normalizedNextTimeMs < dateFloorMs;
  const canScanEarlier = hasMoreMessages && !beyondDateFloor;

  const resetRoomFilters = useCallback(() => {
    hapticSelection();
    searchScanSeqRef.current += 1;
    searchPausedByUserRef.current = false;
    setRoomMsgTypeFilters([]);
    setRoomDateFilter('all');
    setRoomFilterOpen(false);
    setDateJumpOpen(false);
    pendingScrollMsgIdRef.current = null;
    setRoomSearchOpen(false);
    setRoomSearchQuery('');
    setDebouncedRoomSearch('');
    setSearchScanState({
      scanning: false,
      scannedCount: 0,
      pausedAtLimit: false,
      pausedByUser: false,
    });
  }, []);

  const filteredRoomMessages = useMemo(() => {
    const typed =
      deferredMsgTypeFilters.length === 0
        ? roomDateFilteredBaseMessages
        : roomDateFilteredBaseMessages.filter((item) =>
            matchesRoomMessageTypeFilters(item, deferredMsgTypeFilters),
          );
    if (!selectedRoom) return typed;
    const q = debouncedRoomSearch.trim().toLowerCase();
    if (!q) return typed;
    const roomMetaLower = buildRoomMetaSearchHaystack(selectedRoom);
    if (roomMetaLower.includes(q)) return typed;
    return typed.filter((item) => messageMatchesSearchQuery(item, selectedRoom, q, asrTranscripts));
  }, [
    roomDateFilteredBaseMessages,
    deferredMsgTypeFilters,
    debouncedRoomSearch,
    selectedRoom,
    asrTranscripts,
  ]);
  const filteredRoomMessagesRef = useRef(filteredRoomMessages);
  filteredRoomMessagesRef.current = filteredRoomMessages;

  const isSpecificDateActive = /^\d{4}-\d{2}-\d{2}$/.test(roomDateFilter);
  const customDateChipLabel = isSpecificDateActive
    ? roomDateFilter.startsWith(`${new Date().getFullYear()}-`)
      ? roomDateFilter.slice(5)
      : roomDateFilter.slice(2)
    : t('指定日期');

  const handleJumpToDateContext = useCallback(() => {
    const anchor = filteredRoomMessages[0];
    if (!anchor) return;
    pendingScrollMsgIdRef.current = messageKey(anchor);
    searchScanSeqRef.current += 1;
    searchPausedByUserRef.current = false;
    setRoomDateFilter('all');
    setRoomMsgTypeFilters([]);
    setRoomFilterOpen(false);
    setRoomSearchOpen(false);
    setRoomSearchQuery('');
    setDebouncedRoomSearch('');
  }, [filteredRoomMessages]);

  const roomVideoFeed = useMemo<Array<RoomVideoFeedItem<RoomMedia>>>(() => {
    if (!selectedRoom || !isRoomShortVideoActive) return EMPTY_ROOM_VIDEO_FEED;
    const videoPlaceholder = mediaLabel('video');
    return buildRoomVideoFeed<RoomMessageWire, RoomMedia>(filteredRoomMessages, (msgItem) => {
      const m = roomMedia(msgItem);
      if (!m || m.type !== 'video' || m.isLive || m.liveId || !m.url) return null;
      const role = resolveRoomMessageRole(
        msgItem,
        selectedRoom,
        showFanMessages,
        currentUserId,
        memberIdSet,
      );
      const mine = role === 'mine';
      const prof = senderProfile(msgItem, selectedRoom);
      const rawCaption = String(messageText(msgItem) || '').trim();
      const caption =
        rawCaption === videoPlaceholder ||
        rawCaption === '[视频]' ||
        rawCaption === '视频' ||
        rawCaption === m.title
          ? ''
          : rawCaption;
      return {
        key: messageKey(msgItem),
        media: m,
        senderName: mine
          ? selfName || selectedRoom.ownerName || ''
          : String(prof?.name || selectedRoom.ownerName || ''),
        senderAvatar: mine ? selfAvatar || '' : String(prof?.avatar || selectedRoom.avatar || ''),
        timeMs: getMessageTime(msgItem),
        caption,
      };
    });
  }, [
    isRoomShortVideoActive,
    filteredRoomMessages,
    selectedRoom,
    showFanMessages,
    currentUserId,
    memberIdSet,
    selfName,
    selfAvatar,
  ]);
  const roomVideoFeedRef = useRef(roomVideoFeed);
  roomVideoFeedRef.current = roomVideoFeed;

  const activeRoomVideoIndex = isRoomShortVideoActive
    ? findRoomVideoIndex(roomVideoFeed, roomPlayer?.url)
    : -1;
  const activeRoomVideoItem =
    activeRoomVideoIndex >= 0 ? roomVideoFeed[activeRoomVideoIndex] : null;
  const prevRoomVideoItem =
    activeRoomVideoIndex > 0 ? roomVideoFeed[activeRoomVideoIndex - 1] : null;
  const nextRoomVideoItem =
    activeRoomVideoIndex >= 0 && activeRoomVideoIndex + 1 < roomVideoFeed.length
      ? roomVideoFeed[activeRoomVideoIndex + 1]
      : null;

  useEffect(() => {
    if (!isRoomShortVideoActive) return;
    if (activeRoomVideoIndex < 0 || activeRoomVideoIndex > 1) return;
    if (!hasMoreMessagesRef.current || loadingMoreMessagesRef.current) return;
    void loadMoreRoomMessagesRef.current();
  }, [isRoomShortVideoActive, activeRoomVideoIndex]);

  const stepRoomVideo = useCallback(
    (direction: 'next' | 'prev') => {
      const current = roomPlayerRef.current;
      const feed = roomVideoFeedRef.current;
      if (!current || !feed.length) return;
      const idx = findRoomVideoIndex(feed, current.url);
      const { nextIndex, boundary } = stepRoomVideoIndex(idx, feed.length, direction);
      if (boundary) {
        if (boundary === 'start' && hasMoreMessagesRef.current && !loadingMoreMessagesRef.current) {
          void loadMoreRoomMessagesRef.current();
          return;
        }
        showToast(t(boundary === 'start' ? '已是第一个视频' : '已是最后一个视频'));
        return;
      }
      const target = feed[nextIndex];
      if (!target) return;
      const playerStore = usePlayerStore.getState();
      if (playerStore.fullscreen) playerStore.setFullscreen(false);
      if (playerStore.rotateDeg !== 0) playerStore.setRotateDeg(0);
      setRoomPlayerFullscreen(false);
      setRoomPlayer({
        ...target.media,
        isLive: false,
        needsVlc: streamNeedsProxy(target.media.url),
      });
    },
    [showToast, t],
  );

  const handleRoomVideoBoundary = useCallback(
    (edge: 'start' | 'end') => {
      if (edge === 'start' && hasMoreMessagesRef.current && !loadingMoreMessagesRef.current) {
        void loadMoreRoomMessagesRef.current();
        return;
      }
      showToast(t(edge === 'start' ? '已是第一个视频' : '已是最后一个视频'));
    },
    [showToast, t],
  );

  const openRoomImagePreview = useCallback(
    (url: string) => {
      if (!url) return;
      const msgs = filteredRoomMessagesRef.current;
      const list: string[] = [];
      const seen = new Set<string>();
      const stickerTitle = t('表情');
      for (let i = msgs.length - 1; i >= 0; i -= 1) {
        const msgItem = msgs[i];
        if (!msgItem) continue;
        const m = roomMedia(msgItem);
        if (m?.type === 'image' && m.url && m.title !== stickerTitle && !seen.has(m.url)) {
          seen.add(m.url);
          list.push(m.url);
        }
      }
      const idx = list.indexOf(url);
      if (idx >= 0) {
        setImagePreview({ url, images: list, index: idx });
      } else {
        setImagePreview({ url, images: [url], index: 0 });
      }
    },
    [t],
  );

  const imagePreviewRef = useRef<{ url: string; images?: string[]; index?: number } | null>(null);
  imagePreviewRef.current = imagePreview;

  const handleToggleRoomFilterOpen = useCallback(() => {
    hapticSelection();
    setRoomFilterOpen((v) => !v);
  }, []);

  const handleOpenDateJump = useCallback(() => {
    hapticSelection();
    setDateJumpOpen(true);
  }, []);

  const roomFilterEmptyOverlay = useMemo(() => {
    if (
      loading ||
      filteredRoomMessages.length > 0 ||
      (!hasActiveRoomFilters && !(roomSearchOpen && !!debouncedRoomSearch))
    ) {
      return null;
    }
    return (
      <View style={styles.roomFilterEmptyWrap} pointerEvents="box-none">
        <FadeInView duration={160} distance={5}>
          <View
            style={[
              styles.roomFilterEmptyCard,
              {
                backgroundColor: palette.surface,
                borderColor: palette.hairline,
              },
            ]}
          >
            <MaterialCommunityIcons
              name={searchScanState.scanning ? 'radar' : 'filter-off-outline'}
              size={22}
              color={palette.labelSecondary}
            />
            <Text style={[styles.roomFilterEmptyTitle, { color: palette.label }]}>
              {searchScanState.scanning
                ? t('正在深搜历史 · 已查 {scanned} 条', {
                    scanned: Math.max(roomMessages.length, searchScanState.scannedCount),
                  })
                : canScanEarlier
                  ? t('已加载消息中暂无匹配，可继续搜更早消息')
                  : beyondDateFloor
                    ? t('该时间范围内暂无匹配消息')
                    : t('已搜全部 {scanned} 条历史，暂无匹配消息', {
                        scanned: roomMessages.length,
                      })}
            </Text>
            <View style={styles.roomFilterEmptyActions}>
              {canScanEarlier ? (
                <ScalePressable
                  activeOpacity={0.78}
                  disabled={searchScanState.scanning}
                  onPress={() => {
                    hapticSelection();
                    void loadMoreRoomMessages();
                  }}
                  style={[
                    styles.roomFilterEmptyBtn,
                    {
                      backgroundColor: palette.tint,
                      borderColor: palette.tint,
                      opacity: searchScanState.scanning ? 0.65 : 1,
                    },
                  ]}
                >
                  {searchScanState.scanning ? (
                    <ActivityIndicator size="small" color={palette.onTint} />
                  ) : null}
                  <Text style={[styles.roomFilterEmptyBtnText, { color: palette.onTint }]}>
                    {t('继续搜更早消息')}
                  </Text>
                </ScalePressable>
              ) : null}
              <ScalePressable
                activeOpacity={0.78}
                onPress={resetRoomFilters}
                style={[
                  styles.roomFilterEmptyBtn,
                  {
                    backgroundColor: palette.surface,
                    borderColor: palette.innerStroke,
                  },
                ]}
              >
                <Text style={[styles.roomFilterEmptyBtnText, { color: palette.label }]}>
                  {t('重置筛选')}
                </Text>
              </ScalePressable>
            </View>
          </View>
        </FadeInView>
      </View>
    );
  }, [
    beyondDateFloor,
    canScanEarlier,
    debouncedRoomSearch,
    filteredRoomMessages.length,
    hasActiveRoomFilters,
    loadMoreRoomMessages,
    loading,
    palette,
    resetRoomFilters,
    roomMessages.length,
    roomSearchOpen,
    searchScanState.scannedCount,
    searchScanState.scanning,
    t,
  ]);

  const handleCloseImagePreview = useCallback(() => {
    setImagePreview(null);
  }, []);

  const handleDownloadPreviewImage = useCallback(
    async (activeUrl?: string) => {
      const target = activeUrl || imagePreviewRef.current?.url;
      if (!target) return;
      try {
        await enqueueDownload({
          url: target,
          type: 'image',
          name: `image-${Date.now()}.jpg`,
        });
        showToast(t('下载完成'));
      } catch (err) {
        showToast(errorMessage(err));
        throw err;
      }
    },
    [showToast, t],
  );

  const handleSharePreviewImage = useCallback(
    (activeUrl?: string) => {
      const target = activeUrl || imagePreviewRef.current?.url;
      if (!target) return;
      void shareRemoteImage(target).catch(() => showToast(t('分享失败')));
    },
    [showToast, t],
  );

  const essenceGalleryUrls = useMemo(() => {
    const urls: string[] = [];
    const seen = new Set<string>();
    const stickerTitle = t('表情');
    for (let i = 0; i < roomEssences.length; i += 1) {
      const msgItem = roomEssences[i];
      if (!msgItem) continue;
      const m = roomMedia(msgItem);
      if (m?.type === 'image' && m.url && m.title !== stickerTitle && !seen.has(m.url)) {
        seen.add(m.url);
        urls.push(m.url);
      }
    }
    return urls;
  }, [roomEssences, t]);

  const openEssenceImagePreview = useCallback(
    (url: string) => {
      if (!url) return;
      const idx = essenceGalleryUrls.indexOf(url);
      if (idx >= 0) {
        setImagePreview({ url, images: essenceGalleryUrls, index: idx });
      } else {
        setImagePreview({ url, images: [url], index: 0 });
      }
    },
    [essenceGalleryUrls],
  );

  const handleCloseRank = useCallback(() => setRankVisible(false), []);
  const handleCloseGift = useCallback(() => setGiftVisible(false), []);
  const handleSelectGift = useCallback((g: GiftRow) => {
    setGiftSel(g);
    setGiftNum(1);
  }, []);
  const handleChangeGiftNum = useCallback((num: number) => setGiftNum(num), []);
  const handleOpenRecharge = useCallback(() => {
    setGiftVisible(false);
    navigation.navigate('RechargeScreen');
  }, [navigation]);
  const handleCloseEssence = useCallback(() => setEssenceSheetOpen(false), []);

  const chatRows = useMemo(() => {
    if (!selectedRoom) return [];
    const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
    const fmt = (ms: number) => {
      const d = new Date(ms);
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    };
    const now = new Date();
    const todayStr = fmt(now.getTime());
    const yestStr = fmt(now.getTime() - 86400000);
    const rows: ChatRow[] = [];
    let lastDay = '';
    filteredRoomMessages.filter(Boolean).forEach((item, index) => {
      const day = fmt(getMessageTime(item));
      if (day !== lastDay) {
        lastDay = day;
        const label =
          day === todayStr
            ? t('今天')
            : day === yestStr
              ? t('昨天')
              : `${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`;
        rows.push({ type: 'date', key: `d-${day}`, label });
      }

      rows.push({ type: 'msg', key: messageKey(item), item, index, groupStart: true });
    });
    return rows;
  }, [filteredRoomMessages, selectedRoom, t]);

  const renderDayLabel = useCallback(
    ({
      date,
      createdAt,
    }: {
      date?: Date | number | string;
      createdAt?: Date | number | string;
    }) => {
      const d = new Date(createdAt ?? date ?? 0);
      if (Number.isNaN(d.getTime())) return null;
      const p2 = (n: number) => (n < 10 ? `0${n}` : String(n));
      const dayStr = `${d.getFullYear()}/${p2(d.getMonth() + 1)}/${p2(d.getDate())}`;
      const now = new Date();
      const todayStr = `${now.getFullYear()}/${p2(now.getMonth() + 1)}/${p2(now.getDate())}`;
      const yest = new Date(now.getTime() - 86400000);
      const yestStr = `${yest.getFullYear()}/${p2(yest.getMonth() + 1)}/${p2(yest.getDate())}`;
      const label =
        dayStr === todayStr
          ? '今天'
          : dayStr === yestStr
            ? '昨天'
            : `${d.getMonth() + 1}月${d.getDate()}日`;

      return <Text style={[styles.daySepText, { color: palette.labelSecondary }]}>{label}</Text>;
    },
    [palette],
  );

  const roomImsCacheRef = useRef<Map<string, { sig: string; im: RoomChatIM }>>(new Map());
  useEffect(() => {
    roomImsCacheRef.current.clear();
  }, [tokenTrimmed, nimEpoch]);

  const chatIms = useMemo(() => {
    if (!selectedRoom) return [];
    const cache = roomImsCacheRef.current;
    const nextCache = new Map<string, { sig: string; im: RoomChatIM }>();
    const result = chatRows
      .filter((row) => row.type === 'msg' && row.item)
      .map((row) => {
        const item = row.item as RoomMessageWire;
        const room = selectedRoom as Member;
        const role = resolveRoomMessageRole(
          item,
          room,
          showFanMessages,
          currentUserId,
          memberIdSet,
        );
        const mine = role === 'mine';
        const sec = Number(item?.msgTime || item?.ctime || item?.timestamp || 0);
        const ms = sec > 1e12 ? sec : sec * 1000;
        const senderId = String(
          item?.user?.userId ||
            item?.user?.id ||
            item?.senderUserId ||
            item?.senderId ||
            item?.fromUserId ||
            item?.userId ||
            senderProfile(item, room)?.id ||
            (mine ? currentUserId : 'peer'),
        );
        const prof = senderProfile(item, room);
        const text = messageText(item) || '';
        const avatar = mine ? '' : String(prof?.avatar || room?.avatar || '');
        const name = mine ? '' : String(prof?.name || '');
        const ownSig = mine ? `${selfName}\u0001${selfAvatar}` : '';
        const key = String(row.key);
        const sig = `${text}\u0001${senderId}\u0001${ms}\u0001${avatar}\u0001${name}\u0001${ownSig}\u0001${mine ? 1 : 0}\u0001${row.groupStart ? 1 : 0}`;
        const hit = cache.get(key);
        if (hit && hit.sig === sig) {
          nextCache.set(key, hit);
          return hit.im;
        }
        const im = {
          _id: key,

          __row: row,
          text,
          createdAt: new Date(ms),
          user: {
            _id: mine ? 'SELF' : senderId,
            ...(mine ? {} : { avatar, name }),
          },
        };
        nextCache.set(key, { sig, im });
        return im;
      });
    roomImsCacheRef.current = nextCache;
    return result;
  }, [chatRows, selectedRoom, showFanMessages, currentUserId, memberIdSet, selfName, selfAvatar]);

  roomLatestImsRef.current = chatIms;

  const handleRoomListScrollBeginDrag = useCallback(() => {
    roomScrollGuardUntilRef.current = 0;
  }, []);

  const handleRoomListScroll = useCallback((event: RoomChatListScrollEvent) => {
    if (Date.now() < roomScrollGuardUntilRef.current) return;
    const src: any = 'nativeEvent' in event && event.nativeEvent ? event.nativeEvent : event;
    const y = Number(src?.contentOffset?.y) || 0;
    const contentH = Number(src?.contentSize?.height) || 0;
    const layoutH = Number(src?.layoutMeasurement?.height) || 0;
    lastRoomScrollRef.current = { y, contentH, layoutH };
    const nearBottom = y <= ROOM_AT_BOTTOM_OFFSET;
    if (nearBottom !== roomAtBottomRef.current) {
      roomAtBottomRef.current = nearBottom;
      setRoomAtBottom(nearBottom);
    }
    if (!debouncedRoomSearchRef.current && activeChannelRef.current) {
      scrollPosCache.current[activeChannelRef.current] = y;
    }
    const isFilteringOrSearching = Boolean(
      debouncedRoomSearchRef.current ||
      roomMsgTypeFiltersRef.current.length > 0 ||
      roomDateFilterRef.current !== 'all',
    );
    if (
      shouldAutoLoadMoreOnScroll({
        offsetY: y,
        contentHeight: contentH,
        layoutHeight: layoutH,
        hasMore: hasMoreMessagesRef.current,
        loading: loadingRef.current,
        loadingMore: loadingMoreMessagesRef.current,
        pausedAtSearchLimit: Boolean(isFilteringOrSearching && searchPausedByUserRef.current),
      }) &&
      Date.now() - lastLoadMoreAtRef.current >= ROOM_LOAD_MORE_COOLDOWN_MS
    ) {
      void loadMoreRoomMessagesRef.current();
    }
  }, []);

  const roomJumpOut = useCallback(() => {
    roomAtBottomRef.current = true;
    setRoomAtBottom(true);
    setRoomFreezeKey(null);
    try {
      roomListRef.current?.scrollToOffset?.({ offset: 0, animated: true });
    } catch {}
  }, []);

  const loadEarlierWrapperStyle = useMemo(
    () => ({
      backgroundColor: palette.fill2,
      borderColor: palette.hairline,
      borderWidth: StyleSheet.hairlineWidth,
    }),
    [palette],
  );
  const loadEarlierTextStyle = useMemo(
    () => ({
      color: palette.labelSecondary,
      fontFamily: fontFamily.system,
      fontWeight: '600' as const,
    }),
    [palette],
  );

  const roomLoadEarlierProps = useMemo(
    () => ({
      isAvailable: canScanEarlier,
      onPress: loadMoreRoomMessages,
      isLoading: loadingMoreMessages,
      label: hasActiveRoomFilters || debouncedRoomSearch ? t('继续搜更早消息') : t('上滑加载更多'),
      activityIndicatorColor: palette.tint,
      wrapperStyle: loadEarlierWrapperStyle,
      textStyle: loadEarlierTextStyle,
      isInfiniteScrollEnabled: true,
    }),
    [
      canScanEarlier,
      loadMoreRoomMessages,
      loadingMoreMessages,
      hasActiveRoomFilters,
      debouncedRoomSearch,
      t,
      palette.tint,
      loadEarlierWrapperStyle,
      loadEarlierTextStyle,
    ],
  );

  const handleRoomScrollToIndexFailed = useCallback(
    (info: { index: number; averageItemLength: number }) => {
      if (scrollToIndexRetryTimerRef.current) {
        clearTimeout(scrollToIndexRetryTimerRef.current);
        scrollToIndexRetryTimerRef.current = null;
      }
      const listLen = roomListImsRef.current.length;
      if (info.index < 0 || info.index >= listLen || scrollToIndexRetryCountRef.current >= 2) {
        scrollToIndexRetryCountRef.current = 0;
        return;
      }
      scrollToIndexRetryCountRef.current += 1;
      const reqSeq = roomSeqRef.current;
      const reqScope = showFanMessagesRef.current;
      const offset = Math.max(0, info.averageItemLength * info.index);
      try {
        roomListRef.current?.scrollToOffset?.({ offset, animated: false });
      } catch {}
      scrollToIndexRetryTimerRef.current = setTimeout(() => {
        scrollToIndexRetryTimerRef.current = null;
        if (
          reqSeq !== roomSeqRef.current ||
          reqScope !== showFanMessagesRef.current ||
          info.index >= roomListImsRef.current.length
        ) {
          scrollToIndexRetryCountRef.current = 0;
          return;
        }
        try {
          roomListRef.current?.scrollToIndex?.({
            index: info.index,
            animated: true,
            viewPosition: 0.5,
          });
        } catch {}
      }, 80);
    },
    [],
  );

  const roomChatListProps = useMemo(
    () => ({
      style: { flex: 1, backgroundColor: 'transparent' },

      contentContainerStyle: ROOM_CHAT_LIST_CONTENT_STYLE,

      scrollEventThrottle: 80,
      onEndReachedThreshold: 0.9,
      onScroll: handleRoomListScroll,
      onScrollBeginDrag: handleRoomListScrollBeginDrag,

      onScrollEndDrag: handleRoomListScroll,
      onMomentumScrollEnd: handleRoomListScroll,
      onScrollToIndexFailed: handleRoomScrollToIndexFailed,

      keyboardDismissMode: 'on-drag' as const,
      keyboardShouldPersistTaps: 'handled' as const,
      removeClippedSubviews: false,
      initialNumToRender: 10,
      maxToRenderPerBatch: 8,
      updateCellsBatchingPeriod: 40,
      windowSize: 9,
    }),
    [handleRoomListScroll, handleRoomListScrollBeginDrag, handleRoomScrollToIndexFailed],
  );

  useEffect(() => {
    if (
      roomAtBottom ||
      debouncedRoomSearch ||
      roomMsgTypeFilters.length > 0 ||
      roomDateFilter !== 'all'
    ) {
      setRoomFreezeKey(null);
    } else {
      setRoomFreezeKey((prev) => prev ?? roomLatestImsRef.current[0]?._id ?? null);
    }
  }, [roomAtBottom, debouncedRoomSearch, roomMsgTypeFilters, roomDateFilter]);

  const roomListImsRef = useRef<RoomChatIM[]>([]);
  const { list: roomListIms, pending: roomPendingCount } = useMemo(() => {
    const sliced = splitByFreezeAnchor(chatIms, roomFreezeKey);
    const nextList = sliced.list;
    const prev = roomListImsRef.current;
    const same =
      prev.length === nextList.length && prev.every((item, idx) => item === nextList[idx]);
    const list = same ? prev : nextList;
    roomListImsRef.current = list;
    return { list, pending: sliced.pending };
  }, [chatIms, roomFreezeKey]);

  useEffect(() => {
    const targetId = pendingScrollMsgIdRef.current;
    const targetTime = pendingScrollMsgTimeRef.current;
    if (
      (!targetId && !targetTime) ||
      deferredDateFilter !== 'all' ||
      deferredMsgTypeFilters.length > 0
    ) {
      return;
    }
    let idx = targetId ? roomListIms.findIndex((m) => String(m._id) === targetId) : -1;
    if (idx < 0 && targetTime && targetTime > 0) {
      let bestDelta = 4000;
      for (let i = 0; i < roomListIms.length; i += 1) {
        const rawT = roomListIms[i]?.createdAt;
        const ms = rawT instanceof Date ? rawT.getTime() : typeof rawT === 'number' ? rawT : 0;
        if (!ms) continue;
        const delta = Math.abs(ms - targetTime);
        if (delta <= bestDelta) {
          bestDelta = delta;
          idx = i;
        }
      }
    }
    if (idx < 0) return;
    pendingScrollMsgIdRef.current = null;
    pendingScrollMsgTimeRef.current = null;
    scrollToIndexRetryCountRef.current = 0;
    const timer = setTimeout(() => {
      try {
        roomListRef.current?.scrollToIndex?.({
          index: idx,
          animated: true,
          viewPosition: 0.5,
        });
      } catch {}
    }, 60);
    return () => clearTimeout(timer);
  }, [roomListIms, deferredDateFilter, deferredMsgTypeFilters]);

  const playRoomRadioInline = useCallback(async () => {
    const room = selectedRoom;
    if (!room) return;
    const key = String(room.id || room.userId || '');
    const entry = useOnMicStore.getState().onMic[key];
    const preferredMode: 'big' | 'small' =
      entry?.smallVoice && !entry?.bigVoice
        ? 'small'
        : entry?.bigVoice && !entry?.smallVoice
          ? 'big'
          : roomMode;
    let resolvedMode: 'big' | 'small' = preferredMode;
    let url = '';
    let radioErr: unknown = null;
    const entryModeMatches =
      preferredMode === 'small'
        ? Boolean(entry?.smallVoice)
        : Boolean(entry?.bigVoice ?? !entry?.smallVoice);
    if (isOnMicStreamFresh(entry) && entryModeMatches && entry?.streamUrl) {
      url = String(entry.streamUrl);
    }
    if (!url) {
      try {
        const res = await fetchMemberRadioStream(room as Member, preferredMode, {
          allowFallbackMode: true,
        });
        url = res.url || '';
        resolvedMode = res.mode;
      } catch (err) {
        radioErr = err;
        url = '';
      }
    }
    if (!url) {
      showToast(
        radioErr && isRoomPermissionDeniedError(radioErr)
          ? t('该小房间需要验证权限后才能收听连麦')
          : t('该房间当前没有开启语音电台'),
      );
      return;
    }

    const title = `${shortName(room, key)} · ${t('上麦')}`;
    useMiniPlayerStore.getState().open({
      url,
      title,
      cover: room.avatar,
      isLive: true,
      audioOnly: true,
      radioRefresh: { member: room as Member, mode: resolvedMode },
      backTo: {
        screen: 'RoomRadioScreen',
        mode: 'live',
        playUrl: url,
        playTitle: title,
        playCover: room.avatar,
        radioMember: room as Member,
        radioMode: resolvedMode,
      },
    });
  }, [roomMode, selectedRoom, showToast, t]);

  const openSenderProfile = useCallback(
    (opts: {
      id: string;
      name: string;
      avatar: string;
      member?: Member | null;
      userIds?: string[];
      missingIdMessage?: string;
    }) => {
      const m = opts.member || null;

      const candidates = Array.from(
        new Set(
          [...(opts.userIds || []), m ? String(m.userId || '') : '', m?.id, opts.id]
            .map((v) => String(v ?? '').trim())
            .filter((v) => /^\d+$/.test(v) && v !== '0'),
        ),
      );
      const cardId = candidates[0] || String(opts.id || '').trim();
      const seq = ++userCardSeqRef.current;
      const apply = (patch: Partial<NonNullable<typeof userCard>>) =>
        setUserCard((c) => (c && userCardSeqRef.current === seq ? { ...c, ...patch } : c));
      setUserCard({
        id: cardId,
        name: opts.name || m?.ownerName || '',
        avatar: opts.avatar || m?.avatar || '',
        loading: candidates.length > 0,
        error: '',
        following: false,
        mutual: false,
        followBusy: false,
        isMember: !!m,
        memberDbId: m ? String(m.id || '') : '',
        frameUrl: '',
        detail: {
          name: '',
          avatar: '',
          level: '',
          signature: '',
          team: m ? String(m.groupName || m.team || '') : '',
          period: '',
          isStar: !!m,
        },
      });
      if (!candidates.length) {
        apply({
          loading: false,
          error: opts.missingIdMessage || t('该用户没有可加载的口袋48资料'),
        });
        return;
      }

      void (async () => {
        for (const id of candidates) {
          try {
            const res = await pocketApi.getUserProfile(id);
            if (userCardSeqRef.current !== seq) return;
            const detail = userCardFromUserRes(res);

            setUserCard((c) =>
              c && userCardSeqRef.current === seq
                ? {
                    ...c,
                    id,
                    loading: false,
                    error: '',
                    following: detail.following,
                    mutual: detail.mutual,
                    detail: { ...c.detail, ...detail },
                  }
                : c,
            );

            pocketApi
              .getUserHomeInfo(id)
              .then((home: unknown) => {
                if (userCardSeqRef.current !== seq) return;
                const frame = findFrameUrl(home);
                if (frame) apply({ frameUrl: frame });
              })
              .catch(() => {});
            return;
          } catch {}
        }
        if (userCardSeqRef.current !== seq) return;
        apply({ loading: false, error: t('未获取到更多资料') });
      })();
    },
    [t],
  );

  const toggleFollowUser = useCallback(
    async (card: { id: string; following: boolean }) => {
      const id = String(card?.id || '').trim();
      if (!/^\d+$/.test(id)) {
        showToast(t('该用户不支持关注'));
        return;
      }
      const next = !card.following;
      setUserCard((c) => (c && c.id === id ? { ...c, followBusy: true } : c));
      try {
        if (next) await pocketApi.followMember(id);
        else await pocketApi.unfollowMember(id);
        setUserCard((c) =>
          c && c.id === id
            ? { ...c, following: next, mutual: next ? c.mutual : false, followBusy: false }
            : c,
        );
        mutateFollowedIdShared(token, id, next);
        showToast(next ? t('已关注') : t('已取消关注'));
      } catch (err) {
        setUserCard((c) => (c && c.id === id ? { ...c, followBusy: false } : c));
        showToast(t('操作失败：{msg}', { msg: errorMessage(err) }));
      }
    },
    [showToast, t, token],
  );

  const openUserPrivateMessage = useCallback(
    (card: { id: string; name: string }) => {
      const id = String(card?.id || '').trim();
      if (!id) return;
      setUserCard(null);
      navigation.navigate('PrivateMessagesScreen', {
        targetUserId: id,
        targetName: card.name || '',
        nonce: Date.now(),
      });
    },
    [navigation],
  );

  const [roomMenu, setRoomMenu] = useState<FollowedRoom | null>(null);
  const closeRoomMenu = useCallback(() => setRoomMenu(null), []);
  const roomMenuActions = useMemo(() => {
    const item = roomMenu;
    if (!item)
      return [] as {
        key: string;
        icon: string;
        label: string;
        danger?: boolean;
        onPress: () => void;
      }[];
    const member = item.member;
    const isPinned = pinned.includes(item.memberId);
    const pIdx = pinned.indexOf(item.memberId);
    const fid = String(member?.id || item.memberId);
    const isFollowing = followedIds.has(fid);
    const run = (fn: () => void) => () => {
      setRoomMenu(null);
      fn();
    };
    const rows: {
      key: string;
      icon: string;
      label: string;
      danger?: boolean;
      onPress: () => void;
    }[] = [
      {
        key: 'big',
        icon: 'home-city-outline',
        label: t('进入大房间'),
        onPress: run(() => member && openRoom(member, 'big')),
      },
      {
        key: 'small',
        icon: 'home-outline',
        label: t('进入小房间'),
        onPress: run(() => member && openRoom(member, 'small')),
      },
      {
        key: 'pin',
        icon: isPinned ? 'pin-off-outline' : 'pin-outline',
        label: isPinned ? t('取消置顶') : t('置顶'),
        onPress: run(() => togglePin(item.memberId)),
      },
    ];
    if (isPinned && pIdx > 0)
      rows.push({
        key: 'up',
        icon: 'arrow-up',
        label: t('置顶上移'),
        onPress: run(() => movePin(item.memberId, -1)),
      });
    if (isPinned && pIdx >= 0 && pIdx < pinned.length - 1)
      rows.push({
        key: 'down',
        icon: 'arrow-down',
        label: t('置顶下移'),
        onPress: run(() => movePin(item.memberId, 1)),
      });
    rows.push({
      key: 'groups',
      icon: 'folder-multiple-outline',
      label: t('加入分组'),
      onPress: run(() => {
        const targetMember = liveMemberMap.get(item.memberId) || member;
        setGroupsModalState({
          visible: true,
          memberId: canonicalMemberGroupId(item.memberId, targetMember),
          memberName: shortName(targetMember, item.memberId),
          memberAliasIds: collectMemberCandidateIds(item.memberId, targetMember),
        });
      }),
    });
    if (Platform.OS === 'android' && member) {
      const pushState = getMemberPushWatchState(
        member,
        {
          yaya_realtime_push_enabled: realtimePushEnabled,
          yaya_realtime_push_room: realtimePushRoom,
          yaya_realtime_push_room_ids: realtimePushRoomIds,
          yaya_realtime_push_group_ids: realtimePushGroupIds,
        },
        roomGroups,
      );
      const pushActive = pushState.isActive;
      rows.push({
        key: 'realtime-push',
        icon: pushActive ? 'bell-off-outline' : 'bell-ring-outline',
        label: pushActive ? '关闭实时发言提醒' : '开启实时发言提醒（只推本人）',
        onPress: run(() => {
          void handleToggleMemberPush(member);
        }),
      });
    }
    rows.push({
      key: 'follow',
      icon: isFollowing ? 'account-remove-outline' : 'account-plus-outline',
      label: isFollowing ? t('取消关注') : t('关注'),
      danger: isFollowing,
      onPress: run(() => {
        if (!member) return;
        if (isFollowing) {
          confirmUnfollowMember(member, item.memberId, t, () => void toggleFollow(member));
        } else {
          void toggleFollow(member);
        }
      }),
    });
    if (token && member?.channelId) {
      rows.push({
        key: 'clear-cache',
        icon: 'broom',
        label: t('清理该房间缓存'),
        onPress: run(() => {
          const cids = [String(member.channelId || ''), String(member.yklzId || '')].filter(
            (id) => id && id !== '0' && id !== 'undefined',
          );
          cids.forEach((cid) => {
            delete roomMessagesCache.current[`${cid}_all`];
            delete roomMessagesCache.current[`${cid}_idol`];
            delete contiguousSyncedNewestRef.current[`${cid}_all`];
            delete contiguousSyncedNewestRef.current[`${cid}_idol`];
            delete lastPersistedCacheSigRef.current[`${cid}_all`];
            delete lastPersistedCacheSigRef.current[`${cid}_idol`];
            void clearRoomCache(token, cid);
          });
          showToast(t('已清理该房间本地缓存'));
        }),
      });
    }
    return rows;
  }, [
    roomMenu,
    liveMemberMap,
    pinned,
    followedIds,
    openRoom,
    t,
    token,
    showToast,
    togglePin,
    movePin,
    toggleFollow,
    realtimePushEnabled,
    realtimePushRoom,
    realtimePushRoomIds,
    realtimePushGroupIds,
    roomGroups,
    handleToggleMemberPush,
  ]);
  const lastRoomMenuRef = useRef(roomMenu);
  const lastRoomMenuActionsRef = useRef<typeof roomMenuActions>([]);
  useEffect(() => {
    if (roomMenu) {
      lastRoomMenuRef.current = roomMenu;
      lastRoomMenuActionsRef.current = roomMenuActions;
    }
  }, [roomMenu, roomMenuActions]);
  const shownRoomMenu = roomMenu ?? lastRoomMenuRef.current;
  const shownRoomMenuActions = roomMenu ? roomMenuActions : lastRoomMenuActionsRef.current;

  const confirmDeleteMessage = useCallback(
    (item: RoomMessageWire) => {
      const msgIdClient = String(
        item?.msgidClient || item?.msgIdClient || item?.uuid || item?.msgId || '',
      );
      const msgTime = getMessageTime(item);
      const channelId = Number(item?.channelId || activeChannelRef.current || 0);
      if (!msgIdClient || !msgTime || !channelId) {
        showToast(t('该消息不支持撤回'));
        return;
      }
      const targetIds = [messageKey(item), ...collectRoomMessageIds(item)].filter(Boolean);
      const targetSet = new Set(targetIds);
      const removeLocalCopy = () => {
        rememberDeletedMsgIds(targetIds);
        markQChatCacheDeleted(targetIds);
        const activeCid = activeChannelRef.current;
        if (activeCid) {
          for (const scope of ['idol', 'all'] as const) {
            const key = `${activeCid}_${scope}`;
            const entry = roomMessagesCache.current[key];
            if (entry) {
              roomMessagesCache.current[key] = {
                ...entry,
                messages: entry.messages.filter((m) => !matchesDeletedMessageId(m, targetSet)),
              };
            }
          }
          const tk = tokenRef.current;
          if (tk) {
            void removeCachedRoomMessages(tk, activeCid, targetIds, roomCacheLimitRef.current);
          }
        }
        setRoomMessages((prev) => {
          const next = prev.filter((m) => !matchesDeletedMessageId(m, targetSet));
          roomMessagesRef.current = next;
          return next;
        });
      };
      showDialog(t('删除消息'), t('撤回并删除这条你发送的消息？'), [
        { text: t('取消'), style: 'cancel' },
        {
          text: t('删除'),
          style: 'destructive',
          onPress: () => {
            const fromAccount = String((item as WireRecord)?.fromAccount || '').trim() || undefined;
            deleteRoomMessage({ channelId, msgIdClient, msgTime, fromAccount })
              .then(() => {
                removeLocalCopy();
                showToast(t('已删除'));
              })
              .catch((err) => {
                if (roomMode === 'small') {
                  removeLocalCopy();
                  showToast(t('服务端删除失败，已从本地缓存移除'));
                } else {
                  showToast(errorMessage(err));
                }
              });
          },
        },
      ]);
    },
    [rememberDeletedMsgIds, roomMode, showToast, t],
  );

  const openMessageActions = useCallback(
    (item: RoomMessageWire, mine: boolean, senderName: string, media?: RoomMedia | null) => {
      const payload = messagePayload(item);
      const replyInfo = payload?.replyInfo || payload?.giftReplyInfo;
      const rawCandidate = String(replyInfo?.text || messageText(item) || '').trim();
      const text = humanizeRawMessageText(rawCandidate);
      const replyMessageId = String(item?.msgIdClient || item?.uuid || item?.msgId || '');
      const isMedia = !!media;
      if (!isMedia && !text && !mine && !isSharePostRoomMessage(item)) {
        showToast(t('该消息暂不支持操作'));
        return;
      }
      setMsgMenu({ item, mine, name: senderName, text, media: media || null });

      msgReplyRef.current = { replyMessageId, senderName, text };
    },
    [showToast, t],
  );

  const msgMenuReply = useCallback(() => {
    const meta = msgReplyRef.current;
    setMsgMenu(null);
    if (!meta) return;
    const cleanQuoted = humanizeRawMessageText(String(meta.text || '').trim());
    setReplyTarget({
      replyMessageId: meta.replyMessageId,
      replyName: meta.senderName,
      replyText: cleanQuoted || t('媒体消息'),
    });
  }, [t]);

  const msgMenuCopy = useCallback(() => {
    const cur = msgMenu;
    setMsgMenu(null);
    const text = cur?.text || '';
    if (!text) return;
    try {
      Clipboard.setString(text);
      showToast(t('已复制'));
    } catch {
      showToast(t('复制失败'));
    }
  }, [msgMenu, showToast, t]);

  const handleToggleStarRoomMsg = useCallback(() => {
    const cur = msgMenu;
    const room = selectedRoomRef.current;
    setMsgMenu(null);
    if (!cur?.item || !room) return;
    const voiceUrl =
      extractRoomVoiceUrl(cur.item) || (cur.media?.type === 'audio' ? cur.media.url : '');
    const voiceDuration =
      cur.media?.type === 'audio' ? parseVoiceDurationSeconds(cur.media.duration) : undefined;
    const transcript = voiceUrl ? asrTranscripts[voiceUrl]?.text : undefined;
    const id = `room:${activeChannelRef.current || room.memberId || room.id}:${messageKey(cur.item)}`;
    const imageUrl = cur.media?.type === 'image' ? cur.media.url : undefined;
    const videoUrl = cur.media?.type === 'video' ? cur.media.url : undefined;
    void useStarredMessagesStore
      .getState()
      .toggleStar({
        id,
        source: 'room',
        roomId: String(room.channelId || room.memberId || ''),
        roomName: shortName(room, room.memberId),
        senderName: cur.name || shortName(room, room.memberId),
        text: cur.text || '',
        voiceUrl: voiceUrl || undefined,
        voiceDuration,
        voiceTranscript: transcript || undefined,
        imageUrl,
        videoUrl,
        createdAt: getMessageTime(cur.item) || Date.now(),
      })
      .then((added) => {
        showToast(added ? t('已加入收藏夹') : t('已取消收藏'));
      });
  }, [asrTranscripts, msgMenu, showToast, t]);

  const handleStartBatchAsr = useCallback(() => {
    const mode = useSettingsStore.getState().settings.yaya_asr_mode || 'off';
    if (mode === 'off') {
      showToast(t('请先在「使用偏好 → 语音转文字」开启识别引擎'));
      return;
    }
    if (useVoiceAsrBatchStore.getState().running) {
      showToast(t('已有批量转写任务正在进行'));
      return;
    }
    const cid = activeChannelRef.current || '';
    const urls = filteredRoomMessages
      .map((m) => extractRoomVoiceUrl(m))
      .filter((u) => /^https?:\/\//i.test(u));
    if (!urls.length) {
      showToast(t('当前消息中没有可转写的语音'));
      return;
    }
    const cached = useVoiceAsrStore.getState().transcriptsByUrl;
    const pendingCount = new Set(urls.filter((u) => !cached[u]?.text)).size;
    if (!pendingCount) {
      showToast(t('当前筛选语音已全部转写完成'));
      return;
    }
    showToast(t('开始批量转写 {count} 条语音…', { count: pendingCount }));
    void startBatchTranscribe(cid, urls, 'room').then((res) => {
      if (!res.cancelled) {
        showToast(t('批量转写完成：成功 {done} 条', { done: res.completed }));
      }
    });
  }, [filteredRoomMessages, showToast, t]);

  const handleExportRoomHistory = useCallback(() => {
    const room = selectedRoomRef.current;
    if (!room || !filteredRoomMessages.length) {
      showToast(t('当前没有可导出的房间消息'));
      return;
    }
    const roomTitle = shortName(room, room.memberId);
    const cachedAsr = useVoiceAsrStore.getState().transcriptsByUrl;
    const ordered = [...filteredRoomMessages].reverse();
    const md = buildChatExportMarkdown({
      title: `${roomTitle} · ${roomModeRef.current === 'small' ? t('小房间') : t('大房间')}`,
      subtitle: t('导出 {count} 条当前筛选消息', { count: ordered.length }),
      items: ordered.map((m) => {
        const sender = senderProfile(m, room).name;
        const ts = getMessageTime(m);
        const text = humanizeRawMessageText(String(messageText(m) || '').trim());
        const vUrl = extractRoomVoiceUrl(m);
        const transcript = vUrl ? cachedAsr[vUrl]?.text : undefined;
        return {
          sender,
          time: ts ? formatTimestamp(ts) : '',
          text,
          transcript,
          mediaLabel: vUrl ? t('语音') : undefined,
        };
      }),
    });
    void exportMarkdownFile(`room-${roomTitle}`, md)
      .then((res) => {
        if (res === 'copied') showToast(t('已复制房间记录 Markdown 到剪贴板'));
      })
      .catch(() => showToast(t('导出失败')));
  }, [filteredRoomMessages, showToast, t]);

  const handleBeforePlayRoomVoice = useCallback(() => {
    const autoPlay = Boolean(useSettingsStore.getState().settings.yaya_voice_autoplay_next);
    if (!autoPlay) {
      useVoicePlayerStore.getState().clearPlaylist();
      return;
    }
    const queue = buildChronologicalVoiceQueue(
      filteredRoomMessagesRef.current,
      'desc',
      (msgItem) => {
        const m = roomMedia(msgItem);
        if (m?.type !== 'audio' || !m.url) return null;
        return { url: m.url, duration: Number(m.duration) || 0 };
      },
    );
    useVoicePlayerStore.getState().setPlaylist(queue);
  }, []);

  const renderChatMessage = useCallback(
    ({ currentMessage }: { currentMessage?: { __row?: ChatRow } }) => {
      const row = currentMessage?.__row;
      const item = row?.item;
      if (!row || !item || !selectedRoom) return <View />;
      const media = roomMedia(item);
      const isMediaPlaying = Boolean(
        playingMedia?.url && media?.url && playingMedia.url === media.url,
      );
      return (
        <RoomChatRow
          row={row}
          room={selectedRoom}
          showFanMessages={showFanMessages}
          currentUserId={currentUserId}
          selfAvatar={selfAvatar}
          selfName={selfName}
          memberIdSet={memberIdSet}
          token={token || ''}
          palette={palette}
          isMediaPlaying={isMediaPlaying}
          highlightQuery={debouncedRoomSearch}
          giftPriceVer={giftPriceVer}
          memberLookupRef={memberLookupRef}
          t={t}
          onOpenProfile={openSenderProfile}
          onOpenActions={openMessageActions}
          onPlayMedia={playMedia}
          onPreviewImage={openRoomImagePreview}
          onBeforePlayVoice={handleBeforePlayRoomVoice}
        />
      );
    },
    [
      selectedRoom,
      showFanMessages,
      currentUserId,
      selfAvatar,
      selfName,
      memberIdSet,
      token,
      palette,
      playingMedia?.url,
      debouncedRoomSearch,
      giftPriceVer,
      t,
      openSenderProfile,
      openMessageActions,
      playMedia,
      openRoomImagePreview,
      handleBeforePlayRoomVoice,
    ],
  );

  const openRoomRef = useRef(openRoom);
  openRoomRef.current = openRoom;
  const toggleFollowRef = useRef(toggleFollow);
  toggleFollowRef.current = toggleFollow;

  useGlobalFeedBridge({
    tokenTrimmed,
    openRoomRef,
    isRoomsFocusedRef,
    selectedRoomRef,
    pendingQChatByChannelRef,
    recordRoomPreviewTime,
    setFollowed,
  });

  const handleListOpenRoom = useCallback((member: Member, mode?: RoomMode) => {
    void openRoomRef.current(member, mode);
  }, []);

  const roomModeOptions = useMemo(
    () => [
      { key: 'big', label: t('大房间') },
      { key: 'small', label: t('小房间') },
    ],
    [t],
  );

  const handleRoomModeChange = useCallback((modeKey: string) => {
    const room = selectedRoomRef.current;
    if (!room) return;
    const matched = memberLookupRef.current.get(String(room.id || '').trim());
    const mergedRoom: Member = matched
      ? {
          ...room,
          channelId:
            matched.channelId && matched.channelId !== '0' ? matched.channelId : room.channelId,
          yklzId: matched.yklzId && matched.yklzId !== '0' ? matched.yklzId : room.yklzId,
          serverId: matched.serverId && matched.serverId !== '0' ? matched.serverId : room.serverId,
        }
      : room;
    void openRoomRef.current(
      mergedRoom,
      modeKey as 'big' | 'small',
      showFanMessagesRef.current,
      'internal',
    );
  }, []);

  const handleSubmitRoomGateAnswer = useCallback(async () => {
    const gate = roomGateRef.current;
    const room = selectedRoomRef.current;
    if (!gate || gate.kind !== 'question' || !room || roomGateSubmitting) return;
    const answer = roomGateAnswer.trim();
    if (!answer) {
      setRoomGateError(t('请先输入暗号答案'));
      return;
    }
    setRoomGateSubmitting(true);
    setRoomGateError('');
    try {
      await pocketApi.verifyRoomQuestionAnswer(gate.questionId, answer);
      Keyboard.dismiss();
      const smallCid = roomChannelId(room, 'small');
      if (smallCid) {
        inaccessibleSmallChannelsRef.current.delete(smallCid);
        roomMetaRevalidatedRef.current.delete(smallCid);
      }
      setRoomGate(null);
      setRoomGateAnswer('');
      setRoomGateError('');
      showToast(t('验证成功，正在进入小房间'));
      void openRoomRef.current(room, 'small', showFanMessagesRef.current, 'internal');
    } catch (err) {
      setRoomGateError(errorMessage(err));
    } finally {
      setRoomGateSubmitting(false);
    }
  }, [roomGateAnswer, roomGateSubmitting, showToast, t]);

  const openSelectedRoomAlbum = useCallback(() => {
    const room = selectedRoomRef.current;
    if (!room) return;
    const lookup = memberLookupRef.current;
    const matched =
      lookup.get(String(room.id || room.userId || '').trim()) ??
      lookup.get(String(room.channelId || '').trim()) ??
      lookup.get(String(room.yklzId || '').trim());
    const targetMember: Member = matched
      ? {
          ...room,
          ...matched,
          ownerName: matched.ownerName || room.ownerName,
          channelId: matched.channelId || room.channelId,
          yklzId: matched.yklzId || room.yklzId,
        }
      : room;
    navigation.navigate('RoomAlbumScreen', {
      member: targetMember,
      initialMode: roomModeRef.current,
      lockedMember: true,
    });
  }, [navigation]);

  const handleListOpenMenu = useCallback((item: FollowedRoom) => {
    setRoomMenu(item);
  }, []);

  const handleListFollowPress = useCallback(
    (member: Member, memberId: string, isFollowing: boolean) => {
      if (isFollowing) {
        confirmUnfollowMember(member, memberId, t, () => void toggleFollowRef.current(member));
      } else {
        void toggleFollowRef.current(member);
      }
    },
    [t],
  );

  const roomsKeyExtractor = useCallback((item: FollowedRoom) => String(item.memberId), []);

  const renderRoomsListItem = useCallback(
    ({ item }: { item: FollowedRoom }) => {
      const activeMember = liveMemberMap.get(item.memberId) || item.member;
      const isPinned = pinned.includes(item.memberId);
      const name = shortName(activeMember, item.memberId);
      const { teamLogo, teamLabel } = resolveRoomMemberTeamLogo(activeMember);
      const safeBigMsg = sanitizeRoomPreview(item.lastMessage, activeMember);
      const lastText = safeBigMsg ? messagePreviewText(safeBigMsg) : '';
      const bigCid = String(activeMember?.channelId || '');
      const bigDirectMs = safeBigMsg ? getMessageTime(safeBigMsg) : 0;
      const bigResolvedMs = resolveRoomPreviewTimeMs(
        bigDirectMs,
        bigCid,
        lastText,
        roomTimeCacheRef.current,
      );
      const bigTime =
        showRoomListTime && safeBigMsg ? formatRoomPreviewTime(bigResolvedMs, t('昨天')) : '';
      const { isLiveNow, isOnMic, isVoiceRoom, isActiveLive } = resolveFollowedLiveFlags(
        activeMember,
        item.memberId,
        effectiveLiveNow,
        onMicMap,
        voiceRooms,
      );
      const ykid = String(activeMember?.yklzId || '');
      const sMsg = sanitizeRoomPreview(item.lastSmallMessage, activeMember);
      const sText = sMsg ? messagePreviewText(sMsg) : '';
      const smallDirectMs = sMsg ? getMessageTime(sMsg) : 0;
      const smallResolvedMs = resolveRoomPreviewTimeMs(
        smallDirectMs,
        ykid,
        sText,
        roomTimeCacheRef.current,
      );
      const smallTime =
        showRoomListTime && sMsg ? formatRoomPreviewTime(smallResolvedMs, t('昨天')) : '';
      const followKey = String(activeMember?.id || activeMember?.userId || item.memberId);
      const isFollowing = followedIds.has(followKey);
      const followIsBusy = followBusy.has(followKey);
      const showSmallRow = !!ykid && ykid !== '0' && ykid !== 'undefined' && ykid !== bigCid;

      return (
        <FollowedRoomRowCard
          item={item}
          activeMember={activeMember}
          isPinned={isPinned}
          name={name}
          teamLogo={teamLogo}
          teamLabel={teamLabel}
          lastText={lastText}
          bigTime={bigTime}
          isLiveNow={isLiveNow}
          isOnMic={isOnMic}
          isVoiceRoom={isVoiceRoom}
          isActiveLive={isActiveLive}
          ykid={ykid}
          sText={sText}
          smallTime={smallTime}
          isFollowing={isFollowing}
          followIsBusy={followIsBusy}
          showSmallRow={showSmallRow}
          palette={palette}
          t={t}
          onOpenRoom={handleListOpenRoom}
          onOpenMenu={handleListOpenMenu}
          onFollowPress={handleListFollowPress}
        />
      );
    },
    [
      effectiveLiveNow,
      followBusy,
      followedIds,
      handleListFollowPress,
      handleListOpenMenu,
      handleListOpenRoom,
      liveMemberMap,
      onMicMap,
      palette,
      pinned,
      showRoomListTime,
      t,
      voiceRooms,
    ],
  );

  const roomsListEmptyComponent = useMemo(
    () =>
      followedLoading ? (
        <FadeInView duration={180} distance={4}>
          <CenterSpinner />
        </FadeInView>
      ) : !token ? (
        <EmptyState
          icon="account-key-outline"
          title={t('登录后可查看关注房间和最新消息')}
          actionLabel={t('去登录')}
          onAction={() => navigation.navigate('LoginScreen')}
        />
      ) : followedError ? (
        <ErrorState
          title={
            isPocketAuthError(followedError)
              ? t('口袋登录已失效，请重新登录以恢复消息')
              : t('加载失败')
          }
          hint={followedError}
          actionLabel={isPocketAuthError(followedError) ? t('重新登录') : undefined}
          onAction={() => {
            if (isPocketAuthError(followedError)) {
              navigation.navigate('LoginScreen');
            } else {
              void loadFollowed(true);
            }
          }}
        />
      ) : followed.length > 0 && activeGroupId ? (
        <EmptyState
          icon="folder-outline"
          title={t('当前分组下暂无关注房间')}
          hint={t('长按任意房间卡片点击「加入分组」即可添加成员')}
          actionLabel={t('查看全部分组')}
          onAction={() => setActiveGroupId(null)}
        />
      ) : followed.length > 0 && roomFilter === 'pinned' ? (
        <EmptyState
          icon="pin-outline"
          title={t('暂无置顶房间')}
          hint={t('长按任意房间卡片即可置顶或调整排序')}
          actionLabel={t('查看全部')}
          onAction={() => setRoomFilter('all')}
        />
      ) : (
        <EmptyState
          icon="heart-outline"
          title={t('暂无关注房间')}
          actionLabel={t('成员数据库')}
          onAction={() => openMemberDatabase('')}
        />
      ),
    [
      activeGroupId,
      followed.length,
      followedError,
      followedLoading,
      loadFollowed,
      navigation,
      openMemberDatabase,
      roomFilter,
      t,
      token,
    ],
  );

  const roomsHeaderOffset = getFloatingHeaderOffset(insets.top);
  const roomsScrollHeaderOffset = getTabScrollHeaderOffset(insets.top);
  const roomsListContentStyle = useMemo(
    () => [
      styles.listContent,
      { paddingTop: searchOpen || memberBrowseOpen ? 2 : roomsScrollHeaderOffset },
    ],
    [searchOpen, memberBrowseOpen, roomsScrollHeaderOffset],
  );

  const renderCatalogMemberItem = useCallback(
    (member: CatalogMember) => {
      const fid = memberFollowKey(member);
      const isFollowing = !!fid && followedIds.has(fid);
      const busy = !!fid && followBusy.has(fid);
      const name = shortName(member, fid || catalogMemberUniqueKey(member));
      const group = catalogGroupKey(member);
      const team = catalogTeamKey(member);
      const period = String(member.periodName || '').trim();
      const metaParts: string[] = [group];
      if (team && team !== group) metaParts.push(team);
      if (period) metaParts.push(period);
      const metaText = metaParts.join(' · ');
      const inGroup = isRoomMember(member);
      const hasRoom = hasCatalogRoomChannel(member);
      const { teamLogo } = resolveRoomMemberTeamLogo(member);

      return (
        <View style={styles.memberGridItem}>
          <ScalePressable
            style={styles.memberHitCard}
            onPress={() => {
              if (hasRoom) {
                void openRoom(member);
              } else {
                showToast(t('该成员暂无房间，可先点击右侧关注'));
              }
            }}
            pressedScale={0.985}
            activeOpacity={0.88}
          >
            <View
              style={[
                styles.memberHitAvatar,
                { backgroundColor: palette.tintSoft, borderColor: palette.hairline },
              ]}
            >
              {member.avatar ? (
                <NetworkImage
                  source={{ uri: member.avatar }}
                  style={styles.memberHitAvatarImg}
                  thumbnail={180}
                />
              ) : (
                <Text style={[styles.memberHitAvatarText, { color: palette.tint }]}>
                  {avatarInitial(name)}
                </Text>
              )}
            </View>
            <View style={styles.memberHitMeta}>
              <View style={styles.memberHitNameRow}>
                <Text style={[styles.memberHitName, { color: palette.label }]} numberOfLines={1}>
                  {name}
                </Text>
                {teamLogo ? <TeamLogoImage uri={teamLogo} size={13} /> : null}
                {!inGroup ? (
                  <View
                    style={[
                      styles.memberStatusBadge,
                      { backgroundColor: palette.fill2, borderColor: palette.hairline },
                    ]}
                  >
                    <Text style={[styles.memberStatusBadgeText, { color: palette.labelTertiary }]}>
                      {t('已离团')}
                    </Text>
                  </View>
                ) : !hasRoom ? (
                  <View
                    style={[
                      styles.memberStatusBadge,
                      { backgroundColor: palette.fill2, borderColor: palette.hairline },
                    ]}
                  >
                    <Text style={[styles.memberStatusBadgeText, { color: palette.labelTertiary }]}>
                      {t('暂无房间')}
                    </Text>
                  </View>
                ) : null}
              </View>
              <Text
                style={[styles.memberHitTeam, { color: palette.labelSecondary }]}
                numberOfLines={1}
              >
                {metaText}
              </Text>
            </View>
            <ScalePressable
              style={[
                styles.memberHitBtn,
                {
                  backgroundColor: isFollowing ? palette.fill2 : palette.tintSoft,
                  borderColor: isFollowing ? palette.hairline : 'transparent',
                },
              ]}
              disabled={busy}
              onPress={() => {
                if (isFollowing) {
                  handleListFollowPress(member, fid, true);
                } else {
                  void toggleFollow(member);
                }
              }}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              pressedScale={0.94}
              activeOpacity={0.85}
            >
              {busy ? (
                <ActivityIndicator color={palette.tint} size="small" />
              ) : (
                <Text
                  style={[
                    styles.memberHitBtnText,
                    { color: isFollowing ? palette.labelSecondary : palette.tint },
                  ]}
                >
                  {isFollowing ? t('已关注') : t('关注')}
                </Text>
              )}
            </ScalePressable>
          </ScalePressable>
        </View>
      );
    },
    [followBusy, followedIds, handleListFollowPress, openRoom, palette, showToast, t, toggleFollow],
  );

  const renderDbMemberItem = useCallback(
    ({ item }: { item: CatalogMember }) => renderCatalogMemberItem(item),
    [renderCatalogMemberItem],
  );

  const renderQuickSearchItem = useCallback(
    ({ item }: { item: QuickSearchRow }) => {
      if (item.kind === 'section') {
        return (
          <View style={[styles.memberHitsHeader, { paddingHorizontal: 18 }]}>
            <Text style={[styles.memberHitsTitle, { color: palette.label }]}>{item.title}</Text>
            <Text style={[styles.memberHitsCount, { color: palette.labelTertiary }]}>
              {t('{count} 位', { count: item.count })}
            </Text>
          </View>
        );
      }
      if (item.kind === 'room') {
        return renderRoomsListItem({ item: item.room });
      }
      if (item.kind === 'catalog') {
        return (
          <View style={{ paddingHorizontal: 14 }}>
            {item.showDivider ? (
              <View style={[styles.memberHitSeparator, { backgroundColor: palette.hairline }]} />
            ) : null}
            {renderCatalogMemberItem(item.member)}
          </View>
        );
      }
      return (
        <View style={styles.quickSearchCtaWrap}>
          <ScalePressable
            onPress={() => openMemberDatabase(searchQuery.trim())}
            style={[
              styles.quickSearchCtaBtn,
              { backgroundColor: palette.tintSoft, borderColor: palette.hairline },
            ]}
          >
            <MaterialCommunityIcons name="database-search-outline" size={16} color={palette.tint} />
            <Text style={[styles.quickSearchCtaText, { color: palette.tint }]}>
              {t('按分团和队伍浏览全部成员')}
            </Text>
          </ScalePressable>
        </View>
      );
    },
    [openMemberDatabase, palette, renderCatalogMemberItem, renderRoomsListItem, searchQuery, t],
  );

  const dbMemberKeyExtractor = useCallback(
    (member: CatalogMember) => catalogMemberUniqueKey(member),
    [],
  );

  const quickSearchKeyExtractor = useCallback((row: QuickSearchRow) => row.key, []);

  const renderMemberItemSeparator = useCallback(
    () => <View style={[styles.memberHitSeparator, { backgroundColor: palette.hairline }]} />,
    [palette.hairline],
  );

  const roomOverlayNode = (() => {
    if (!selectedRoom) return null;
    const fid = String(selectedRoom.id || '');
    const isFollowingRoom = followedIds.has(fid);
    const followBusyRoom = followBusy.has(fid);

    const headerTitle = roomMeta.name
      ? capText(roomMeta.name, 18)
      : selectedRoom.ownerName
        ? capText(selectedRoom.ownerName, 18)
        : t('房间');
    const roomScrim = resolvedTheme === 'dark' ? 'rgba(0,0,0,0.5)' : 'rgba(255,255,255,0.42)';
    const roomSolidBg = resolvedTheme === 'dark' ? '#0B0B0F' : '#ECEDF1';
    const isRoomLiveStream = Boolean(roomPlayer && (roomPlayer.isLive || roomPlayer.liveId));
    const useDualPlayerPane = Boolean(dual && isRoomLiveStream && !roomPlayerFullscreen);
    return (
      <Reanimated.View
        pointerEvents="auto"
        style={[
          StyleSheet.absoluteFill,
          styles.roomRoot,
          { backgroundColor: roomSolidBg },
          roomEnterStyle,
        ]}
      >
        <IosEdgeSwipeBack
          enabled={Boolean(selectedRoom && !roomPlayer && !roomToolsSheetOpen)}
          onBack={closeRoom}
          style={{ flex: 1 }}
        >
          {(bgBase || bgOverlay) && !roomPlayerFullscreen ? (
            <View pointerEvents="none" style={styles.roomBgLayer}>
              {bgBase ? (
                <Reanimated.View pointerEvents="none" style={[styles.roomBgLayer, bgBaseAnimStyle]}>
                  <NetworkImage
                    key={bgBase.uri}
                    source={bgBase.source}
                    resizeMode="cover"
                    style={StyleSheet.absoluteFill}
                    thumbnail={720}
                    fallback={false}
                    fadeDuration={0}
                    onLoad={() => onBgBaseLoad(bgBase.seq)}
                    onError={() => onBgBaseError(bgBase)}
                  />
                </Reanimated.View>
              ) : null}
              {bgOverlay ? (
                <Reanimated.View
                  pointerEvents="none"
                  style={[styles.roomBgLayer, bgOverlayAnimStyle]}
                >
                  <NetworkImage
                    key={bgOverlay.uri}
                    source={bgOverlay.source}
                    resizeMode="cover"
                    style={StyleSheet.absoluteFill}
                    thumbnail={720}
                    fallback={false}
                    fadeDuration={0}
                    onLoad={() => onBgOverlayLoad(bgOverlay)}
                    onError={() => onBgOverlayError(bgOverlay)}
                  />
                </Reanimated.View>
              ) : null}
              <View
                pointerEvents="none"
                style={[styles.roomBgLayer, { backgroundColor: roomScrim }]}
              />
            </View>
          ) : null}
          <View
            style={[
              styles.container,
              { paddingBottom: roomPlayer && !useDualPlayerPane ? 0 : roomKeyboardHeight },
            ]}
          >
            <View style={{ flex: 1, flexDirection: useDualPlayerPane ? 'row-reverse' : 'column' }}>
              {roomPlayer ? (
                <View
                  style={
                    useDualPlayerPane
                      ? styles.roomPlayerPaneDual
                      : [styles.roomPlayerPage, { backgroundColor: '#000' }]
                  }
                >
                  {roomPlayer.isLive &&
                  roomAnnouncement &&
                  roomAnnounceOpen &&
                  !playerCleanScreen ? (
                    <>
                      <Pressable
                        style={[StyleSheet.absoluteFillObject, { zIndex: 28 }]}
                        onPress={() => setRoomAnnounceOpen(false)}
                      />
                      <View
                        nativeID="yaya.pip.overlay"
                        collapsable={false}
                        style={[styles.roomAnnouncePanel, { top: insets.top + 52 }]}
                      >
                        <View style={styles.roomAnnounceHead}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                            <MaterialCommunityIcons name="bullhorn" size={13} color="#fff" />
                            <Text style={styles.roomAnnounceTitle}>{t('公告')}</Text>
                          </View>
                          <ScalePressable onPress={() => setRoomAnnounceOpen(false)}>
                            <Text style={styles.roomAnnounceClose}>{t('收起')}</Text>
                          </ScalePressable>
                        </View>
                        <ScrollView style={styles.roomAnnounceBody}>
                          <Text style={styles.roomAnnounceText}>{roomAnnouncement}</Text>
                        </ScrollView>
                      </View>
                    </>
                  ) : null}
                  <RoomVideoSwipeDeck
                    enabled={
                      isRoomShortVideoActive &&
                      activeRoomVideoIndex >= 0 &&
                      !playerStoreFullscreen &&
                      !inRoomSystemPip
                    }
                    currentIndex={activeRoomVideoIndex}
                    totalCount={roomVideoFeed.length}
                    currentItem={activeRoomVideoItem}
                    prevItem={prevRoomVideoItem}
                    nextItem={nextRoomVideoItem}
                    controlsVisible={playerControlsVisible}
                    cleanScreen={playerCleanScreen}
                    inPip={inRoomSystemPip}
                    topInset={insets.top}
                    bottomInset={insets.bottom}
                    onStep={stepRoomVideo}
                    onBoundary={handleRoomVideoBoundary}
                  >
                    <PlayerScreen
                      source={{
                        kind: roomPlayer.isLive ? 'live' : 'vod',
                        url: roomPlayer.url,
                        urls: roomPlayer.urls,
                        liveId: roomPlayer.liveId,
                        needsNativeExo: roomPlayer.needsVlc,

                        audioOnly: roomPlayer.type === 'audio',
                        coverPortrait: isRoomLiveStream,
                        headers: {
                          'User-Agent': USER_AGENT,
                          Referer: 'https://h5.48.cn/',
                          Origin: 'https://h5.48.cn',
                        },
                      }}
                      meta={{
                        title: isRoomShortVideoActive
                          ? activeRoomVideoItem?.senderName ||
                            selectedRoom?.ownerName ||
                            roomPlayer.title
                          : roomPlayer.title,
                        cover: roomPlayer.cover,
                      }}
                      pocket={
                        roomPlayer.type !== 'audio'
                          ? {
                              name: isRoomShortVideoActive
                                ? activeRoomVideoItem?.senderName ||
                                  selectedRoom?.ownerName ||
                                  roomPlayer.title ||
                                  ''
                                : roomBarrage.liveInfo.hostName ||
                                  selectedRoom?.ownerName ||
                                  roomPlayer.title ||
                                  '',
                              avatar: normalizeUrl(
                                isRoomShortVideoActive
                                  ? activeRoomVideoItem?.senderAvatar || selectedRoom?.avatar || ''
                                  : roomBarrage.liveInfo.hostAvatar || selectedRoom?.avatar || '',
                              ),
                              liveId: roomPlayer.liveId,
                              hostUserId: String(
                                roomBarrage.liveInfo.hostId ||
                                  selectedRoom?.userId ||
                                  selectedRoom?.id ||
                                  '',
                              ).trim(),
                              audience: roomBarrage.liveInfo.audience,
                              rankAvatars: roomBarrage.liveInfo.rankAvatars,
                              comments: roomPlayer.isLive
                                ? roomBarrage.items
                                    .slice()
                                    .reverse()
                                    .map((item) => ({
                                      id: item.id,
                                      text: item.text,
                                      nick: item.nick,
                                      level: item.level,
                                      kind: item.kind,
                                      userId: item.userId,
                                      avatar: item.avatar,
                                    }))
                                : [],
                              replayComments: roomPlayer.isLive ? undefined : roomReplayDanmaku,
                              onRankPress: isRoomLiveStream ? openRoomRankPanel : undefined,
                              onHostPress: () => {
                                const hostName = isRoomShortVideoActive
                                  ? activeRoomVideoItem?.senderName ||
                                    selectedRoom?.ownerName ||
                                    roomPlayer.title ||
                                    ''
                                  : roomBarrage.liveInfo.hostName ||
                                    selectedRoom?.ownerName ||
                                    roomPlayer.title ||
                                    '';
                                const hostAvatar = normalizeUrl(
                                  isRoomShortVideoActive
                                    ? activeRoomVideoItem?.senderAvatar ||
                                        selectedRoom?.avatar ||
                                        ''
                                    : roomBarrage.liveInfo.hostAvatar || selectedRoom?.avatar || '',
                                );
                                const hostId = String(
                                  roomBarrage.liveInfo.hostId ||
                                    selectedRoom?.userId ||
                                    selectedRoom?.id ||
                                    '',
                                ).trim();
                                const matched = members.find((m) =>
                                  [m.id, m.userId].some((v) => String(v ?? '').trim() === hostId),
                                );
                                openSenderProfile({
                                  id: hostId,
                                  name: hostName,
                                  avatar: hostAvatar,
                                  member: matched || selectedRoom,
                                  userIds: [
                                    roomBarrage.liveInfo.hostId || '',
                                    String(selectedRoom?.userId || ''),
                                    String(selectedRoom?.id || ''),
                                  ].filter(Boolean),
                                });
                              },
                              onCommentPress: (item) =>
                                openSenderProfile({
                                  id: String(item.userId || ''),
                                  name: item.nick || '',
                                  avatar: item.avatar || '',
                                  missingIdMessage: roomPlayer.isLive
                                    ? undefined
                                    : t('录播弹幕未提供用户 ID，无法加载完整资料'),
                                }),
                            }
                          : undefined
                      }
                      onVideoSize={(w, h) => {
                        if (w > 0 && h > 0) roomVideoAspectRef.current = { w, h };
                      }}
                      danmaku={
                        roomPlayer.isLive
                          ? { type: 'poll', liveId: roomBarrageLiveId }
                          : { type: 'lrc', lrcUrl: '' }
                      }
                      features={{
                        rate: !roomPlayer.isLive,
                        danmaku: isRoomLiveStream,
                        kernelSwitch: true,
                        resume: !roomPlayer.isLive,
                        autoLandscape: false,
                      }}
                      chromeHidden={inRoomSystemPip}
                      dockTopExtra={roomPlayer.isLive && roomAnnouncement ? 36 : 0}
                      topControlsSlot={
                        roomPlayer.isLive &&
                        roomAnnouncement &&
                        !roomAnnounceOpen &&
                        !inRoomSystemPip ? (
                          <ScalePressable
                            {...({ nativeID: 'yaya.pip.overlay', collapsable: false } as any)}
                            style={[styles.roomAnnounceBadge, { top: insets.top + 52 }]}
                            onPress={() => setRoomAnnounceOpen(true)}
                            activeOpacity={0.85}
                          >
                            <MaterialCommunityIcons name="bullhorn" size={14} color="#fff" />
                            <Text style={styles.roomAnnounceBadgeText}>{t('公告')}</Text>
                          </ScalePressable>
                        ) : null
                      }
                      extraActions={[
                        ...(roomPlayer.isLive
                          ? [
                              {
                                key: 'gift',
                                icon: 'gift',
                                label: t('礼物'),
                                onPress: () => openRoomGiftPanel(),
                              },
                            ]
                          : []),
                        ...(isRoomLiveStream
                          ? [
                              {
                                key: 'rank',
                                icon: 'trophy',
                                label: t('贡献榜'),
                                onPress: openRoomRankPanel,
                              },
                              {
                                key: 'danmaku',
                                icon: 'cog',
                                label: t('弹幕设置'),
                                onPress: () => setShowRoomDanmakuSettings(true),
                              },
                              {
                                key: 'danmakuList',
                                icon: 'format-list-bulleted',
                                label: t('弹幕列表'),
                                active: showRoomDanmakuList,
                                onPress: () => setShowRoomDanmakuList((v) => !v),
                              },
                            ]
                          : []),
                        ...(dual && isRoomLiveStream
                          ? [
                              {
                                key: 'dualToggle',
                                icon: roomPlayerFullscreen ? 'fullscreen-exit' : 'fullscreen',
                                label: roomPlayerFullscreen ? t('分屏') : t('全屏'),
                                onPress: () => setRoomPlayerFullscreen((v) => !v),
                              },
                            ]
                          : []),
                        ...(useDualPlayerPane
                          ? []
                          : [
                              {
                                key: 'pip',
                                icon: 'picture-in-picture-bottom-right-outline',
                                label: t('应用内小窗'),
                                onPress: handleRoomMiniPlayer,
                              },
                            ]),
                      ]}
                      barrageInput={
                        roomPlayer.isLive ? (
                          <LiveBarrageBoard
                            source={roomBarrage}
                            liveId={roomBarrageLiveId}
                            module="live"
                            inputOnly
                            variant="pocket"
                          />
                        ) : undefined
                      }
                      onClose={closeRoomPlayer}
                      liveTransitionKey={roomBarrage.streamRevision}
                      onRetry={
                        roomPlayer.isLive
                          ? () => {
                              const retryRoomLive = async () => {
                                const current = roomPlayerRef.current;
                                if (!current?.liveId) {
                                  usePlayerStore.getState().requestKernelRebuild();
                                  return;
                                }
                                const detail =
                                  (await pocketApi.getLiveOne(current.liveId).catch(() => null)) ||
                                  (await pocketApi
                                    .getOpenLiveOne(current.liveId)
                                    .catch(() => null));
                                if (roomPlayerRef.current !== current) return;
                                const rawDetail = (detail?.content ||
                                  detail?.data ||
                                  detail ||
                                  {}) as Record<string, any>;
                                const urls = pickPlayableUrls(detail, true).filter(
                                  isPlayableMediaUrl,
                                );
                                if (urls[0] && urls[0] !== current.url) {
                                  setRoomPlayer({
                                    ...current,
                                    url: urls[0],
                                    urls,
                                    needsVlc: streamNeedsProxy(urls[0]),
                                  });
                                  return;
                                }
                                if (!urls.length && Number(rawDetail.status) === 2) {
                                  useDiscoveredLivesStore
                                    .getState()
                                    .removeDiscoveredLive(current.liveId);
                                  setRoomLiveEnded(true);
                                  return;
                                }
                                usePlayerStore.getState().requestKernelRebuild();
                              };
                              void retryRoomLive();
                            }
                          : undefined
                      }
                      persistent
                    >
                      {showRoomDanmakuList ? (
                        <RoomPlayerDanmakuSheet
                          onClose={() => setShowRoomDanmakuList(false)}
                          entries={roomDanmakuEntries}
                          live={!!roomPlayer.isLive}
                          loading={
                            !!roomPlayer.isLive &&
                            (roomBarrage.status === 'connecting' ||
                              roomBarrage.status === 'resolving')
                          }
                          onOpenProfile={(entry) =>
                            openSenderProfile({
                              id: String(entry.userId || ''),
                              name: entry.nick || '',
                              avatar: entry.avatar || '',
                            })
                          }
                        />
                      ) : null}
                    </PlayerScreen>
                  </RoomVideoSwipeDeck>

                  {showPkScores &&
                  roomPlayer?.isLive &&
                  !roomLiveEnded &&
                  !playerCleanScreen &&
                  !inRoomSystemPip &&
                  roomBarrage.pkState !== null ? (
                    <PkScoreOverlay
                      top={insets.top + 58 + (roomAnnouncement ? 36 : 0)}
                      users={roomBarrage.multiMicUsers}
                      hostId={roomActiveLiveMemberId}
                      countdownMs={roomBarrage.pkCountdownMs}
                      status={
                        roomBarrage.pkState === 'start'
                          ? 'active'
                          : (roomBarrage.pkState ?? 'active')
                      }
                      topUserInfo={roomBarrage.pkResult?.topUserInfo}
                      onDismissResult={roomBarrage.dismissPkResult}
                    />
                  ) : null}
                  {roomLiveEnded && !playerCleanScreen && !inRoomSystemPip ? (
                    <View style={styles.roomLiveEndedOverlay} pointerEvents="auto">
                      <View style={styles.roomLiveEndedCard}>
                        <MaterialCommunityIcons name="broadcast-off" size={34} color="#FFFFFF" />
                        <Text style={styles.roomLiveEndedTitle}>{t('直播已结束')}</Text>
                        <Text style={styles.roomLiveEndedSub} numberOfLines={2}>
                          {roomLiveSummary?.title || roomPlayer.title}
                        </Text>
                        {roomLiveSummary ? (
                          <View style={styles.roomLiveEndedSummary}>
                            <Text style={styles.roomLiveEndedMeta} numberOfLines={1}>
                              {[
                                roomLiveSummary.member,
                                roomLiveSummary.startTime,
                                roomLiveSummary.duration,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </Text>
                            {roomLiveSummary.top.length ? (
                              <View style={styles.roomLiveEndedTop}>
                                <Text style={styles.roomLiveEndedTopTitle}>{t('贡献榜')}</Text>
                                {roomLiveSummary.top.map((row, index) => (
                                  <Text
                                    key={`${row.name}-${index}`}
                                    style={styles.roomLiveEndedTopRow}
                                  >
                                    {index + 1}. {row.name} {row.value}
                                  </Text>
                                ))}
                              </View>
                            ) : null}
                          </View>
                        ) : null}
                        <ScalePressable
                          onPress={closeRoomPlayer}
                          activeOpacity={0.85}
                          style={[styles.roomLiveEndedBtn, { backgroundColor: palette.tint }]}
                        >
                          <Text style={styles.roomLiveEndedBtnText}>{t('返回')}</Text>
                        </ScalePressable>
                      </View>
                    </View>
                  ) : null}
                  <DanmakuSettingsSheet
                    staticFeed
                    visible={showRoomDanmakuSettings}
                    onClose={() => setShowRoomDanmakuSettings(false)}
                  />
                </View>
              ) : null}

              <RoomRankOverlay
                visible={rankVisible}
                onClose={handleCloseRank}
                bottomInset={insets.bottom}
                palette={palette}
                t={t}
                rankStatus={rankStatus}
                rankLoading={rankLoading}
                rankRows={rankRows}
              />
              <RoomGiftOverlay
                visible={giftVisible}
                onClose={handleCloseGift}
                bottomInset={insets.bottom}
                palette={palette}
                t={t}
                giftMode={giftMode}
                giftTargetMemberName={giftTarget?.memberName}
                giftBalance={giftBalance}
                giftStatus={giftStatus}
                giftList={giftList}
                giftSel={giftSel}
                giftNum={giftNum}
                onSelectGift={handleSelectGift}
                onChangeGiftNum={handleChangeGiftNum}
                onSendGift={sendRoomGift}
                onOpenRecharge={handleOpenRecharge}
              />
              {liveResolve ? (
                <View style={[styles.roomPlayerPage, { backgroundColor: '#000' }]}>
                  <ScalePressable
                    style={[styles.liveResolveClose, { top: insets.top + 10 }]}
                    onPress={cancelLiveResolve}
                    activeOpacity={0.8}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <View style={styles.liveResolveCloseBtn}>
                      <MaterialCommunityIcons name="close" color="#fff" size={20} />
                    </View>
                  </ScalePressable>
                  <View style={styles.liveResolveWrap}>
                    {liveResolve.error ? (
                      <>
                        <MaterialCommunityIcons
                          name="alert-decagram-outline"
                          color={palette.tint}
                          size={46}
                        />
                        <Text style={styles.liveResolveTitle}>{t('直播地址解析失败')}</Text>
                        <Text style={styles.liveResolveText}>{liveResolve.error}</Text>
                        <View style={styles.liveResolveBtns}>
                          <ScalePressable
                            style={[styles.liveResolveBtn, { backgroundColor: palette.tint }]}
                            pressedScale={0.96}
                            activeOpacity={0.85}
                            onPress={() => resolveLiveAndOpen(liveResolve.media)}
                          >
                            <Text style={styles.liveResolveBtnText}>{t('重试')}</Text>
                          </ScalePressable>
                          <ScalePressable
                            style={[
                              styles.liveResolveBtnGhost,
                              { borderColor: 'rgba(255,255,255,0.35)' },
                            ]}
                            pressedScale={0.96}
                            activeOpacity={0.85}
                            onPress={cancelLiveResolve}
                          >
                            <Text style={styles.liveResolveBtnGhostText}>{t('关闭')}</Text>
                          </ScalePressable>
                        </View>
                      </>
                    ) : (
                      <ActivityIndicator color={palette.tint} size="large" />
                    )}
                  </View>
                </View>
              ) : null}

              <AppleBottomSheet
                visible={Boolean(userCard)}
                onClose={() => setUserCard(null)}
                radius={24}
                backdropColor="rgba(0,0,0,0.48)"
                sheetStyle={[
                  styles.userCardPanel,
                  {
                    borderTopLeftRadius: 24,
                    borderTopRightRadius: 24,
                    borderCurve: 'continuous',
                    paddingTop: 2,
                    paddingBottom: Math.max(20, insets.bottom + 14),
                  },
                ]}
              >
                {shownUserCard ? (
                  <>
                    <View style={styles.userCardHead}>
                      {(() => {
                        const cardAvatar =
                          shownUserCard.detail?.avatar || shownUserCard.avatar || '';
                        const cardName =
                          shownUserCard.detail?.name || shownUserCard.name || t('未知用户');
                        return (
                          <>
                            {cardAvatar ? (
                              <View>
                                <NetworkImage
                                  source={{ uri: cardAvatar }}
                                  style={[
                                    styles.userCardAvatar,
                                    { backgroundColor: palette.fill2 },
                                  ]}
                                  thumbnail={180}
                                />
                                {shownUserCard.frameUrl ? (
                                  <NetworkImage
                                    source={{ uri: normalizeUrl(shownUserCard.frameUrl) }}
                                    style={{
                                      position: 'absolute',
                                      width: USER_CARD_AVATAR_SIZE * 1.42,
                                      height: USER_CARD_AVATAR_SIZE * 1.42,
                                      left:
                                        (USER_CARD_AVATAR_SIZE - USER_CARD_AVATAR_SIZE * 1.42) / 2,
                                      top:
                                        (USER_CARD_AVATAR_SIZE - USER_CARD_AVATAR_SIZE * 1.42) / 2,
                                    }}
                                    resizeMode="contain"
                                    fallback={false}
                                  />
                                ) : null}
                              </View>
                            ) : (
                              <View
                                style={[
                                  styles.userCardAvatar,
                                  {
                                    backgroundColor: palette.fill2,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                  },
                                ]}
                              >
                                <MaterialCommunityIcons
                                  name="account"
                                  size={30}
                                  color={palette.labelTertiary}
                                />
                              </View>
                            )}
                            <View style={styles.userCardTitleWrap}>
                              <Text
                                style={[styles.userCardName, { color: palette.label }]}
                                numberOfLines={1}
                              >
                                {cardName}
                              </Text>
                              <Text
                                style={[styles.userCardMeta, { color: palette.labelSecondary }]}
                                numberOfLines={1}
                              >
                                {shownUserCard.id && /^\d+$/.test(shownUserCard.id)
                                  ? `${t('用户 ID')}：${shownUserCard.id}`
                                  : ''}
                                {shownUserCard.detail?.level
                                  ? ` · ${t('等级 {level}', { level: shownUserCard.detail.level })}`
                                  : ''}
                              </Text>
                              {shownUserCard.isMember ||
                              shownUserCard.detail?.team ||
                              shownUserCard.detail?.period ? (
                                <Text
                                  style={[styles.userCardMeta, { color: palette.tint }]}
                                  numberOfLines={1}
                                >
                                  {[
                                    shownUserCard.isMember ? t('成员') : '',
                                    shownUserCard.detail?.team || '',
                                    shownUserCard.detail?.period || '',
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </Text>
                              ) : null}
                            </View>
                          </>
                        );
                      })()}
                      <ScalePressable
                        onPress={() => {
                          hapticSelection();
                          setUserCard(null);
                        }}
                        pressedScale={0.92}
                        activeOpacity={0.8}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        accessibilityRole="button"
                        accessibilityLabel={t('关闭')}
                        style={[styles.userCardCloseBtn, { backgroundColor: palette.fill2 }]}
                      >
                        <MaterialCommunityIcons
                          name="close"
                          size={18}
                          color={palette.labelSecondary}
                        />
                      </ScalePressable>
                    </View>
                    {shownUserCard.error ? (
                      <View style={[styles.userCardNotice, { backgroundColor: palette.fill2 }]}>
                        <Text style={[styles.userCardTip, { color: palette.labelSecondary }]}>
                          {shownUserCard.error}
                        </Text>
                      </View>
                    ) : null}
                    {shownUserCard.detail?.signature ? (
                      <View style={[styles.userCardNotice, { backgroundColor: palette.fill2 }]}>
                        <Text style={[styles.userCardTip, { color: palette.labelSecondary }]}>
                          {shownUserCard.detail.signature}
                        </Text>
                      </View>
                    ) : null}
                    <View style={styles.userCardActions}>
                      <ScalePressable
                        style={[
                          styles.userCardBtn,
                          {
                            backgroundColor: shownUserCard.following ? palette.fill2 : palette.tint,
                          },
                        ]}
                        pressedScale={0.95}
                        activeOpacity={0.85}
                        disabled={!userCard || userCard.followBusy}
                        onPress={() => {
                          if (!userCard) return;
                          hapticSelection();
                          void toggleFollowUser(userCard);
                        }}
                      >
                        <MaterialCommunityIcons
                          name={shownUserCard.following ? 'account-check' : 'account-plus'}
                          size={14}
                          color={shownUserCard.following ? palette.labelSecondary : palette.onTint}
                        />
                        <Text
                          style={[
                            styles.userCardBtnText,
                            {
                              color: shownUserCard.following
                                ? palette.labelSecondary
                                : palette.onTint,
                            },
                          ]}
                        >
                          {shownUserCard.mutual
                            ? t('互相关注')
                            : shownUserCard.following
                              ? t('已关注')
                              : t('关注')}
                        </Text>
                      </ScalePressable>
                      <ScalePressable
                        style={[styles.userCardBtn, { backgroundColor: palette.fill2 }]}
                        pressedScale={0.95}
                        activeOpacity={0.85}
                        disabled={!userCard}
                        onPress={() => {
                          if (!userCard) return;
                          hapticSelection();
                          openUserPrivateMessage(userCard);
                        }}
                      >
                        <MaterialCommunityIcons
                          name="message-text-outline"
                          size={14}
                          color={palette.tint}
                        />
                        <Text style={[styles.userCardBtnText, { color: palette.tint }]}>
                          {t('私信')}
                        </Text>
                      </ScalePressable>

                      {shownUserCard.isMember && shownUserCard.memberDbId ? (
                        <ScalePressable
                          style={[styles.userCardBtn, { backgroundColor: palette.fill2 }]}
                          pressedScale={0.95}
                          activeOpacity={0.85}
                          disabled={!userCard}
                          onPress={() => {
                            if (!userCard) return;
                            hapticSelection();
                            const mid = userCard.memberDbId;
                            if (usePlayerStore.getState().fullscreen) {
                              usePlayerStore.getState().setFullscreen(false);
                            }
                            setUserCard(null);
                            navigation.navigate('ProfileScreen', {
                              memberId: mid,
                              nonce: Date.now(),
                            });
                          }}
                        >
                          <MaterialCommunityIcons
                            name="card-account-details-outline"
                            size={14}
                            color={palette.tint}
                          />
                          <Text
                            style={[styles.userCardBtnText, { color: palette.tint }]}
                            numberOfLines={1}
                          >
                            {t('成员档案')}
                          </Text>
                        </ScalePressable>
                      ) : null}
                    </View>
                  </>
                ) : null}
              </AppleBottomSheet>

              <AppleBottomSheet
                visible={roomToolsSheetOpen}
                onClose={() => setRoomToolsSheetOpen(false)}
                radius={24}
                backdropColor="rgba(0,0,0,0.48)"
                sheetStyle={[
                  styles.roomMenuPanel,
                  {
                    maxHeight: '78%',
                    borderTopLeftRadius: 24,
                    borderTopRightRadius: 24,
                    borderCurve: 'continuous',
                    paddingTop: 2,
                    paddingBottom: Math.max(18, insets.bottom + 12),
                  },
                ]}
              >
                <Text style={[styles.roomMenuTitle, { color: palette.label }]} numberOfLines={1}>
                  {t('房间工具')}
                </Text>

                <ScrollView showsVerticalScrollIndicator={false}>
                  {hasActiveRoomOnMic ? (
                    <ScalePressable
                      style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                      onPress={() => {
                        hapticSelection();
                        setRoomToolsSheetOpen(false);
                        void playRoomRadioInline();
                      }}
                      activeOpacity={0.72}
                    >
                      <MaterialCommunityIcons name="microphone" size={18} color={palette.tint} />
                      <Text
                        style={[styles.roomMenuItemText, { color: palette.tint }]}
                        numberOfLines={2}
                      >
                        {t('收听房间连麦')}
                      </Text>
                    </ScalePressable>
                  ) : null}

                  <ScalePressable
                    style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                    onPress={() => {
                      hapticSelection();
                      setRoomToolsSheetOpen(false);
                      setEssenceSheetOpen(true);
                      void loadRoomEssences(essenceChannelId);
                    }}
                    activeOpacity={0.72}
                  >
                    <MaterialCommunityIcons name="star-outline" size={18} color={palette.tint} />
                    <Text
                      style={[styles.roomMenuItemText, { color: palette.label }]}
                      numberOfLines={2}
                    >
                      {t('精华消息')}
                    </Text>
                    {roomEssences.length > 0 ? (
                      <View style={[styles.roomToolsBadge, { backgroundColor: palette.tintSoft }]}>
                        <Text style={[styles.roomToolsBadgeText, { color: palette.tint }]}>
                          {roomEssences.length}
                        </Text>
                      </View>
                    ) : null}
                  </ScalePressable>

                  <ScalePressable
                    style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                    onPress={() => {
                      hapticSelection();
                      setRoomToolsSheetOpen(false);
                      openSelectedRoomAlbum();
                    }}
                    activeOpacity={0.72}
                  >
                    <MaterialCommunityIcons
                      name="image-multiple-outline"
                      size={18}
                      color={palette.label}
                    />
                    <Text
                      style={[styles.roomMenuItemText, { color: palette.label }]}
                      numberOfLines={2}
                    >
                      {t('房间相册')}
                    </Text>
                  </ScalePressable>

                  <ScalePressable
                    style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                    onPress={() => {
                      hapticSelection();
                      setRoomToolsSheetOpen(false);
                      handleStartBatchAsr();
                    }}
                    activeOpacity={0.72}
                  >
                    <MaterialCommunityIcons name="text-to-speech" size={18} color={palette.label} />
                    <Text
                      style={[styles.roomMenuItemText, { color: palette.label }]}
                      numberOfLines={2}
                    >
                      {t('批量转写本房语音')}
                    </Text>
                  </ScalePressable>

                  <ScalePressable
                    style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                    onPress={() => {
                      hapticSelection();
                      setRoomToolsSheetOpen(false);
                      handleExportRoomHistory();
                    }}
                    activeOpacity={0.72}
                  >
                    <MaterialCommunityIcons
                      name="file-export-outline"
                      size={18}
                      color={palette.label}
                    />
                    <Text
                      style={[styles.roomMenuItemText, { color: palette.label }]}
                      numberOfLines={2}
                    >
                      {t('导出本房记录')}
                    </Text>
                  </ScalePressable>

                  <ScalePressable
                    style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                    onPress={() => {
                      hapticSelection();
                      setRoomToolsSheetOpen(false);
                      setStarredOpen(true);
                    }}
                    activeOpacity={0.72}
                  >
                    <MaterialCommunityIcons name="star-outline" size={18} color={palette.label} />
                    <Text
                      style={[styles.roomMenuItemText, { color: palette.label }]}
                      numberOfLines={2}
                    >
                      {t('收藏夹')}
                    </Text>
                  </ScalePressable>

                  <ScalePressable
                    style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                    onPress={() => {
                      hapticSelection();
                      setRoomToolsSheetOpen(false);
                      setRoomFilterOpen((v) => !v);
                    }}
                    activeOpacity={0.72}
                  >
                    <MaterialCommunityIcons name="filter-variant" size={18} color={palette.label} />
                    <Text
                      style={[styles.roomMenuItemText, { color: palette.label }]}
                      numberOfLines={2}
                    >
                      {roomFilterOpen ? t('收起消息筛选') : t('按类型筛选消息')}
                    </Text>
                  </ScalePressable>

                  {Platform.OS === 'android' ? (
                    <ScalePressable
                      style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                      onPress={() => {
                        hapticSelection();
                        setRoomToolsSheetOpen(false);
                        (navigation as any).navigate('RealtimeNotifyScreen');
                      }}
                      activeOpacity={0.72}
                    >
                      <MaterialCommunityIcons
                        name="bell-ring-outline"
                        size={18}
                        color={palette.label}
                      />
                      <Text
                        style={[styles.roomMenuItemText, { color: palette.label }]}
                        numberOfLines={2}
                      >
                        {t('实时提醒管理')}
                      </Text>
                    </ScalePressable>
                  ) : null}

                  <ScalePressable
                    style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                    onPress={() => {
                      hapticSelection();
                      setRoomToolsSheetOpen(false);
                      if (roomGate && smallRoomQuestionEnabled) {
                        void openRoom(selectedRoom, roomMode, showFanMessages, 'internal');
                      } else {
                        void refreshRoomMessages();
                      }
                    }}
                    activeOpacity={0.72}
                  >
                    <MaterialCommunityIcons name="refresh" size={18} color={palette.label} />
                    <Text
                      style={[styles.roomMenuItemText, { color: palette.label }]}
                      numberOfLines={2}
                    >
                      {t('刷新本房消息')}
                    </Text>
                  </ScalePressable>

                  <ScalePressable
                    style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                    onPress={() => {
                      hapticSelection();
                      setRoomToolsSheetOpen(false);
                      const cid = activeChannelRef.current;
                      const roomSnapshot = selectedRoom;
                      const modeSnapshot = roomMode;
                      const fansSnapshot = showFanMessages;
                      if (token && cid) {
                        delete roomMessagesCache.current[`${cid}_all`];
                        delete roomMessagesCache.current[`${cid}_idol`];
                        delete contiguousSyncedNewestRef.current[`${cid}_all`];
                        delete contiguousSyncedNewestRef.current[`${cid}_idol`];
                        delete lastPersistedCacheSigRef.current[`${cid}_all`];
                        delete lastPersistedCacheSigRef.current[`${cid}_idol`];
                        roomMessagesChannelRef.current = '';
                        roomMessagesRef.current = [];
                        roomNextTimeRef.current = 0;
                        hasMoreMessagesRef.current = true;
                        setRoomLoadedOnce(false);
                        setRoomMessages([]);
                        setRoomNextTime(0);
                        setHasMoreMessages(true);
                        void clearRoomCache(token, cid).then(() => {
                          showToast(t('已清除本房本地缓存'));
                          if (roomSnapshot && activeChannelRef.current === cid) {
                            void openRoom(roomSnapshot, modeSnapshot, fansSnapshot, 'internal');
                          }
                        });
                      }
                    }}
                    activeOpacity={0.72}
                  >
                    <MaterialCommunityIcons name="broom" size={18} color={palette.labelSecondary} />
                    <Text
                      style={[styles.roomMenuItemText, { color: palette.labelSecondary }]}
                      numberOfLines={2}
                    >
                      {t('清除本房本地缓存')}
                    </Text>
                  </ScalePressable>
                </ScrollView>
              </AppleBottomSheet>

              <RoomEssenceOverlay
                visible={essenceSheetOpen}
                onClose={handleCloseEssence}
                bottomInset={insets.bottom}
                palette={palette}
                t={t}
                essences={roomEssences}
                essenceLoading={essenceLoading}
                selectedRoom={selectedRoom}
                resolveMedia={roomMedia}
                onPreviewImage={openEssenceImagePreview}
              />

              <View
                nativeID="yaya.pip.overlay"
                collapsable={false}
                style={{ flex: 1, minWidth: 0, flexDirection: 'column' }}
              >
                <View style={[styles.roomTopBar, { paddingTop: insets.top + 8 }]}>
                  <ScalePressable
                    onPress={closeRoom}
                    pressedScale={0.96}
                    accessibilityRole="button"
                    accessibilityLabel={t('返回')}
                    hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    style={styles.roomHeaderPress}
                  >
                    <GlassSurface
                      role="bar"
                      radius={FLOATING_BAR_HEIGHT / 2}
                      frostedOnly
                      style={styles.roomHeaderGlass}
                    >
                      <View style={styles.roomBackIcon}>
                        <MaterialCommunityIcons name="arrow-left" size={20} color={palette.label} />
                      </View>
                      <Text
                        numberOfLines={1}
                        style={[styles.roomHeaderTitle, { color: palette.label }]}
                      >
                        {headerTitle}
                      </Text>
                    </GlassSurface>
                  </ScalePressable>

                  <View style={styles.roomHeaderActions}>
                    {hasActiveRoomOnMic ? (
                      <ScalePressable
                        onPress={() => void playRoomRadioInline()}
                        pressedScale={0.94}
                        accessibilityRole="button"
                        accessibilityLabel={t('收听房间连麦')}
                        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                      >
                        <GlassSurface
                          role="bar"
                          radius={19}
                          frostedOnly
                          tintColor={palette.tint}
                          style={styles.roomOnMicPill}
                        >
                          <MaterialCommunityIcons
                            name="microphone"
                            size={14}
                            color={palette.onTint}
                          />
                          <Text style={[styles.roomOnMicPillText, { color: palette.onTint }]}>
                            {t('连麦')}
                          </Text>
                        </GlassSurface>
                      </ScalePressable>
                    ) : null}

                    {Platform.OS === 'android' ? (
                      <ScalePressable
                        onPress={() => {
                          hapticSelection();
                          void handleToggleMemberPush(selectedRoom);
                        }}
                        onLongPress={() => (navigation as any).navigate('RealtimeNotifyScreen')}
                        delayLongPress={380}
                        pressedScale={0.94}
                        accessibilityRole="button"
                        accessibilityLabel={
                          selectedRoomPushState.isActive
                            ? '关闭实时发言提醒'
                            : '开启实时发言提醒（只推本人）'
                        }
                        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                      >
                        <GlassSurface
                          role="bar"
                          radius={19}
                          frostedOnly
                          tintColor={selectedRoomPushState.isActive ? palette.tint : undefined}
                          style={styles.roomMoreBtn}
                        >
                          <MaterialCommunityIcons
                            name={selectedRoomPushState.isActive ? 'bell-ring' : 'bell-outline'}
                            size={17}
                            color={
                              selectedRoomPushState.isActive
                                ? palette.onTint
                                : palette.labelSecondary
                            }
                          />
                        </GlassSurface>
                      </ScalePressable>
                    ) : null}

                    <ScalePressable
                      onPress={() => {
                        hapticSelection();
                        handleListFollowPress(selectedRoom, fid, isFollowingRoom);
                      }}
                      disabled={followBusyRoom}
                      pressedScale={0.94}
                      accessibilityRole="button"
                      accessibilityLabel={isFollowingRoom ? t('已关注') : t('关注')}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    >
                      <GlassSurface
                        role="bar"
                        radius={19}
                        frostedOnly
                        tintColor={isFollowingRoom ? undefined : palette.tint}
                        style={[
                          styles.roomMoreBtn,
                          !isFollowingRoom && { borderColor: palette.tint },
                        ]}
                      >
                        {followBusyRoom ? (
                          <ActivityIndicator
                            color={isFollowingRoom ? palette.tint : palette.onTint}
                            size="small"
                          />
                        ) : (
                          <MaterialCommunityIcons
                            name={isFollowingRoom ? 'heart' : 'heart-outline'}
                            size={18}
                            color={isFollowingRoom ? palette.tint : palette.onTint}
                          />
                        )}
                      </GlassSurface>
                    </ScalePressable>

                    <ScalePressable
                      onPress={() => {
                        hapticSelection();
                        setRoomToolsSheetOpen(true);
                      }}
                      activeOpacity={0.75}
                      accessibilityRole="button"
                      accessibilityLabel={t('房间工具')}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    >
                      <GlassSurface role="bar" radius={19} frostedOnly style={styles.roomMoreBtn}>
                        <MaterialCommunityIcons
                          name="dots-horizontal"
                          size={19}
                          color={palette.label}
                        />
                      </GlassSurface>
                    </ScalePressable>
                  </View>
                </View>

                <View style={{ zIndex: 10 }}>
                  <View
                    style={[
                      styles.chatToolsClip,
                      {
                        borderColor:
                          resolvedTheme === 'dark'
                            ? 'rgba(255,255,255,0.14)'
                            : 'rgba(18,22,36,0.08)',
                      },
                    ]}
                  >
                    <ToolbarShell
                      {...(USE_FROSTED_TOOLBAR
                        ? {}
                        : {
                            intensity: 36,
                            tint: resolvedTheme === 'dark' ? 'dark' : 'light',
                            blurTarget: blurTarget ?? undefined,
                            blurMethod: 'dimezisBlurViewSdk31Plus',

                            blurReductionFactor: Platform.OS === 'android' ? 6 : 4,
                          })}
                      style={[
                        styles.chatTools,
                        USE_FROSTED_TOOLBAR
                          ? {
                              backgroundColor:
                                resolvedTheme === 'dark'
                                  ? 'rgba(24,24,30,0.82)'
                                  : 'rgba(244,245,251,0.86)',
                            }
                          : {
                              backgroundColor:
                                resolvedTheme === 'dark'
                                  ? 'rgba(20,20,24,0.34)'
                                  : 'rgba(255,255,255,0.42)',
                            },
                      ]}
                    >
                      {roomSearchOpen ? (
                        <>
                          <MaterialCommunityIcons
                            name="magnify"
                            size={17}
                            color={palette.labelTertiary}
                          />
                          <TextInput
                            ref={roomSearchInputRef}
                            style={{
                              flex: 1,
                              fontSize: 14,
                              fontFamily: fontFamily.system,
                              color: palette.label,
                              padding: 0,
                              height: 36,
                              alignSelf: 'center',
                              includeFontPadding: false,
                              textAlignVertical: 'center',
                            }}
                            placeholder={t('搜索聊天记录...')}
                            placeholderTextColor={palette.labelTertiary}
                            value={roomSearchQuery}
                            onChangeText={setRoomSearchQuery}
                            autoFocus
                            returnKeyType="search"
                          />
                          {!!roomSearchQuery ? (
                            <ScalePressable
                              onPress={() => {
                                setRoomSearchQuery('');
                                setDebouncedRoomSearch('');
                                if (
                                  roomMsgTypeFiltersRef.current.length === 0 &&
                                  roomDateFilterRef.current === 'all'
                                ) {
                                  searchScanSeqRef.current += 1;
                                  searchPausedByUserRef.current = false;
                                  setSearchScanState({
                                    scanning: false,
                                    scannedCount: 0,
                                    pausedAtLimit: false,
                                    pausedByUser: false,
                                  });
                                }
                              }}
                              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                              activeOpacity={0.7}
                            >
                              <MaterialCommunityIcons
                                name="close-circle"
                                size={16}
                                color={palette.labelTertiary}
                              />
                            </ScalePressable>
                          ) : null}
                          <ScalePressable
                            onPress={() => {
                              hapticSelection();
                              roomSearchInputRef.current?.blur();
                              Keyboard.dismiss();
                              setRoomSearchOpen(false);
                              setRoomSearchQuery('');
                              setDebouncedRoomSearch('');
                            }}
                            hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                            activeOpacity={0.75}
                            style={styles.chatSearchCancelBtn}
                          >
                            <Text style={[styles.chatSearchCancelText, { color: palette.tint }]}>
                              {t('取消')}
                            </Text>
                          </ScalePressable>
                        </>
                      ) : (
                        <>
                          <GlassSegmented
                            options={roomModeOptions}
                            value={roomMode}
                            onChange={handleRoomModeChange}
                            height={36}
                            labelFontSize={12.5}
                            style={{ flex: 1, minWidth: 112, maxWidth: 168 }}
                          />
                          <View style={styles.chatToolsRight}>
                            <ScalePressable
                              style={[
                                styles.chatPerspectivePill,
                                {
                                  backgroundColor: showFanMessages
                                    ? palette.tint
                                    : resolvedTheme === 'dark'
                                      ? 'rgba(255,255,255,0.12)'
                                      : 'rgba(255,255,255,0.88)',
                                },
                              ]}
                              onPress={() => {
                                hapticSelection();
                                openRoom(selectedRoom, roomMode, !showFanMessages, 'internal');
                              }}
                              hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                              activeOpacity={0.72}
                              accessibilityLabel={showFanMessages ? t('含粉丝') : t('只看成员')}
                            >
                              <MaterialCommunityIcons
                                name={showFanMessages ? 'account-group' : 'account'}
                                size={14}
                                color={showFanMessages ? palette.onTint : palette.label}
                              />
                              <Text
                                numberOfLines={1}
                                adjustsFontSizeToFit
                                minimumFontScale={0.82}
                                ellipsizeMode="tail"
                                maxFontSizeMultiplier={1.15}
                                style={[
                                  styles.chatPerspectivePillText,
                                  { color: showFanMessages ? palette.onTint : palette.label },
                                ]}
                              >
                                {showFanMessages ? t('含粉丝') : t('只看成员')}
                              </Text>
                            </ScalePressable>
                            <ScalePressable
                              style={[
                                styles.chatToolCircle,
                                {
                                  backgroundColor:
                                    roomFilterOpen || hasActiveRoomFilters
                                      ? palette.tint
                                      : resolvedTheme === 'dark'
                                        ? 'rgba(255,255,255,0.12)'
                                        : 'rgba(255,255,255,0.88)',
                                },
                              ]}
                              onPress={handleToggleRoomFilterOpen}
                              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                              activeOpacity={0.72}
                              accessibilityLabel={t('消息类型筛选')}
                            >
                              <MaterialCommunityIcons
                                name="filter-variant"
                                size={17}
                                color={
                                  roomFilterOpen || hasActiveRoomFilters
                                    ? palette.onTint
                                    : palette.label
                                }
                              />
                            </ScalePressable>
                            <ScalePressable
                              style={[
                                styles.chatToolCircle,
                                {
                                  backgroundColor:
                                    resolvedTheme === 'dark'
                                      ? 'rgba(255,255,255,0.12)'
                                      : 'rgba(255,255,255,0.88)',
                                },
                              ]}
                              onPress={() => {
                                hapticSelection();
                                setRoomSearchOpen(true);
                              }}
                              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                              activeOpacity={0.72}
                              accessibilityLabel={t('搜索聊天记录')}
                            >
                              <MaterialCommunityIcons
                                name="magnify"
                                size={17}
                                color={palette.label}
                              />
                            </ScalePressable>
                          </View>
                        </>
                      )}
                    </ToolbarShell>
                  </View>

                  {roomFilterOpen ? (
                    <SpringDisclosure>
                      <RoomFilterPanel
                        typeOptions={roomTypeFilterOptions}
                        dateOptions={roomDateFilterOptions}
                        availableDates={roomAvailableDates}
                        selectedTypes={roomMsgTypeFilters}
                        selectedDate={roomDateFilter}
                        typeCounts={roomTypeCounts}
                        isSpecificDateActive={isSpecificDateActive}
                        customDateChipLabel={customDateChipLabel}
                        hasActiveFilters={hasActiveRoomFilters}
                        palette={palette}
                        resetLabel={t('重置')}
                        onToggleType={toggleRoomMsgTypeFilter}
                        onSelectDate={selectRoomDateFilter}
                        onOpenCalendar={handleOpenDateJump}
                        onReset={resetRoomFilters}
                      />
                    </SpringDisclosure>
                  ) : null}
                </View>

                {(roomSearchOpen && debouncedRoomSearch) || hasActiveRoomFilters ? (
                  <View
                    style={{
                      alignSelf: 'center',
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 8,
                      marginBottom: 6,
                      paddingHorizontal: 12,
                      paddingVertical: 5,
                      borderRadius: 16,
                      borderCurve: 'continuous',
                      backgroundColor:
                        resolvedTheme === 'dark' ? 'rgba(28,28,34,0.84)' : 'rgba(255,255,255,0.88)',
                      borderWidth: StyleSheet.hairlineWidth,
                      borderColor: palette.hairline,
                      maxWidth: '92%',
                    }}
                  >
                    <ScalePressable
                      disabled={searchScanState.scanning || !canScanEarlier}
                      onPress={() => {
                        if (!searchScanState.scanning && canScanEarlier) {
                          void loadMoreRoomMessages();
                        }
                      }}
                      activeOpacity={0.75}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        flexShrink: 1,
                      }}
                    >
                      {searchScanState.scanning ? (
                        <ActivityIndicator size="small" color={palette.tint} />
                      ) : (
                        <MaterialCommunityIcons
                          name={canScanEarlier ? 'history' : 'check-circle-outline'}
                          size={13}
                          color={canScanEarlier ? palette.tint : palette.labelSecondary}
                        />
                      )}
                      <Text
                        numberOfLines={1}
                        style={{
                          fontSize: 11,
                          fontFamily: fontFamily.system,
                          fontWeight: '600',
                          color: canScanEarlier ? palette.label : palette.labelSecondary,
                          flexShrink: 1,
                        }}
                      >
                        {activeFilterSummary ? `${activeFilterSummary} · ` : ''}
                        {searchScanState.scanning
                          ? t('正在深搜历史 · 已查 {scanned} 条 · 命中 {hits} 条', {
                              scanned: Math.max(roomMessages.length, searchScanState.scannedCount),
                              hits: filteredRoomMessages.length,
                            })
                          : !canScanEarlier && hasMoreMessages && beyondDateFloor
                            ? t('已搜完该时段 · 命中 {hits} 条', {
                                hits: filteredRoomMessages.length,
                              })
                            : searchScanState.pausedByUser && canScanEarlier
                              ? t('已暂停 · 已查 {scanned} 条 · 命中 {hits} 条 · 继续搜更早', {
                                  scanned: Math.max(
                                    roomMessages.length,
                                    searchScanState.scannedCount,
                                  ),
                                  hits: filteredRoomMessages.length,
                                })
                              : canScanEarlier
                                ? t('已查 {scanned} 条 · 命中 {hits} 条 · 继续搜更早', {
                                    scanned: roomMessages.length,
                                    hits: filteredRoomMessages.length,
                                  })
                                : t('已搜全部 {scanned} 条消息 · 命中 {hits} 条', {
                                    scanned: roomMessages.length,
                                    hits: filteredRoomMessages.length,
                                  })}
                      </Text>
                    </ScalePressable>
                    {searchScanState.scanning ? (
                      <ScalePressable
                        activeOpacity={0.72}
                        hitSlop={{ top: 6, bottom: 6, left: 4, right: 6 }}
                        onPress={() => {
                          searchPausedByUserRef.current = true;
                          searchScanSeqRef.current += 1;
                          setSearchScanState((prev) => ({
                            ...prev,
                            scanning: false,
                            pausedAtLimit: false,
                            pausedByUser: true,
                          }));
                        }}
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 2,
                          borderRadius: 10,
                          borderCurve: 'continuous',
                          backgroundColor: palette.tintSoft,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11,
                            fontFamily: fontFamily.system,
                            fontWeight: '700',
                            color: palette.tint,
                          }}
                        >
                          {t('暂停')}
                        </Text>
                      </ScalePressable>
                    ) : (
                      <>
                        {isSpecificDateActive && filteredRoomMessages.length > 0 ? (
                          <ScalePressable
                            activeOpacity={0.72}
                            hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                            onPress={handleJumpToDateContext}
                            style={{
                              paddingHorizontal: 8,
                              paddingVertical: 2,
                              borderRadius: 10,
                              borderCurve: 'continuous',
                              backgroundColor: palette.tint,
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 11,
                                fontFamily: fontFamily.system,
                                fontWeight: '700',
                                color: palette.onTint,
                              }}
                            >
                              {t('看上下文')}
                            </Text>
                          </ScalePressable>
                        ) : null}
                        {hasActiveRoomFilters && !roomFilterOpen ? (
                          <ScalePressable
                            activeOpacity={0.72}
                            hitSlop={{ top: 6, bottom: 6, left: 4, right: 6 }}
                            onPress={resetRoomFilters}
                            style={{
                              paddingHorizontal: 8,
                              paddingVertical: 2,
                              borderRadius: 10,
                              borderCurve: 'continuous',
                              backgroundColor: palette.tintSoft,
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 11,
                                fontFamily: fontFamily.system,
                                fontWeight: '700',
                                color: palette.tint,
                              }}
                            >
                              {t('重置')}
                            </Text>
                          </ScalePressable>
                        ) : null}
                      </>
                    )}
                  </View>
                ) : null}

                <RoomBatchAsrBanner
                  activeChannelId={activeChannelRef.current}
                  resolvedTheme={resolvedTheme}
                  palette={palette}
                  t={t}
                  showToast={showToast}
                />

                {token &&
                ((roomMsgError && isPocketAuthError(roomMsgError)) ||
                  (followedError && isPocketAuthError(followedError))) ? (
                  <View
                    style={{
                      alignSelf: 'center',
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 8,
                      marginBottom: 6,
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      borderRadius: 16,
                      borderCurve: 'continuous',
                      backgroundColor:
                        resolvedTheme === 'dark' ? 'rgba(42,20,24,0.92)' : 'rgba(255,244,244,0.95)',
                      borderWidth: StyleSheet.hairlineWidth,
                      borderColor: palette.danger,
                      maxWidth: '92%',
                    }}
                  >
                    <MaterialCommunityIcons
                      name="alert-circle-outline"
                      size={15}
                      color={palette.danger}
                    />
                    <Text
                      numberOfLines={2}
                      style={{
                        fontSize: 12,
                        fontFamily: fontFamily.system,
                        fontWeight: '600',
                        color: palette.label,
                        flexShrink: 1,
                      }}
                    >
                      {t('口袋登录已失效，请重新登录以恢复消息')}
                    </Text>
                    <ScalePressable
                      activeOpacity={0.75}
                      hitSlop={{ top: 6, bottom: 6, left: 4, right: 6 }}
                      onPress={() => {
                        hapticSelection();
                        navigation.navigate('LoginScreen');
                      }}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 4,
                        borderRadius: 12,
                        borderCurve: 'continuous',
                        backgroundColor: palette.danger,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11,
                          fontFamily: fontFamily.system,
                          fontWeight: '700',
                          color: palette.onTint,
                        }}
                      >
                        {t('重新登录')}
                      </Text>
                    </ScalePressable>
                  </View>
                ) : null}

                <RoomChatListPane
                  key={`${String(selectedRoom.id || '')}:${roomMode}:${showFanMessages ? 'all' : 'idol'}`}
                  messages={roomListIms}
                  listRef={roomListRef}
                  listProps={roomChatListProps}
                  renderMessage={renderChatMessage}
                  renderDay={renderDayLabel}
                  loadEarlierProps={roomLoadEarlierProps}
                  showJumpBtn={!roomAtBottom || roomPendingCount > 0}
                  pendingCount={roomPendingCount}
                  onJumpOut={roomJumpOut}
                  emptyOverlay={roomFilterEmptyOverlay}
                  loading={loading}
                  palette={palette}
                  t={t}
                />

                {roomPlayer?.isLive && roomPlayer.liveId ? (
                  <LiveBarrageBoard
                    source={roomBarrage}
                    liveId={roomBarrageLiveId}
                    module="live"
                    height={149}
                    hideInput
                    style={styles.roomBarrageBoard}
                  />
                ) : null}

                {roomGate && smallRoomQuestionEnabled && !loading ? (
                  <RoomGateCard
                    gate={roomGate}
                    answer={roomGateAnswer}
                    onChangeAnswer={(v) => {
                      setRoomGateAnswer(v);
                      if (roomGateError) setRoomGateError('');
                    }}
                    submitting={roomGateSubmitting}
                    error={roomGateError}
                    onSubmitAnswer={() => void handleSubmitRoomGateAnswer()}
                    onRetry={() =>
                      void openRoom(selectedRoom, 'small', showFanMessages, 'internal')
                    }
                    onBackToBig={() => handleRoomModeChange('big')}
                    scrollable={false}
                    bottomPadding={6}
                  />
                ) : null}

                <RoomComposerBar
                  resetKey={`${String(selectedRoom.id || '')}:${essenceChannelId}:${composerResetSeq}`}
                  inputRef={roomChatInputRef}
                  replyTarget={replyTarget}
                  onClearReply={clearReplyTarget}
                  sendHint={roomSendHint}
                  onClearSendHint={clearRoomSendHint}
                  sending={roomSending}
                  onSendText={handleSendRoomMessage}
                  onSendSticker={handleSendRoomSticker}
                  onOpenGift={openRoomGiftPanel}
                  channelId={activeRoomRef.current.channelId}
                  memberId={activeRoomRef.current.memberId}
                  roomKeyboardHeight={roomKeyboardHeight}
                  bottomInset={roomNavigationInset}
                  stickerBottomInset={Math.max(8, roomNavigationInset)}
                  resolvedTheme={resolvedTheme}
                  palette={palette}
                  t={t}
                />
              </View>
            </View>

            <AppleBottomSheet
              visible={Boolean(msgMenu)}
              onClose={() => setMsgMenu(null)}
              radius={24}
              backdropColor="rgba(0,0,0,0.48)"
              sheetStyle={[
                styles.roomMenuPanel,
                {
                  borderTopLeftRadius: 24,
                  borderTopRightRadius: 24,
                  borderCurve: 'continuous',
                  paddingTop: 2,
                  paddingBottom: Math.max(18, insets.bottom + 12),
                },
              ]}
            >
              {shownMsgMenu ? (
                <>
                  {shownMsgMenu.name ? (
                    <Text
                      style={[styles.roomMenuTitle, { color: palette.labelSecondary }]}
                      numberOfLines={1}
                    >
                      {shownMsgMenu.name}
                    </Text>
                  ) : null}
                  {shownMsgMenu.media ? (
                    <>
                      <ScalePressable
                        style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                        onPress={() => {
                          if (!msgMenu) return;
                          hapticSelection();
                          msgMenuReply();
                        }}
                        activeOpacity={0.72}
                      >
                        <MaterialCommunityIcons name="reply" size={18} color={palette.label} />
                        <Text
                          style={[styles.roomMenuItemText, { color: palette.label }]}
                          numberOfLines={2}
                        >
                          {t('回复')}
                        </Text>
                      </ScalePressable>
                      <ScalePressable
                        style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                        onPress={() => {
                          if (!msgMenu) return;
                          hapticSelection();
                          const m = msgMenu.media;
                          const srcItem = msgMenu.item;
                          const sender = msgMenu.name;
                          setMsgMenu(null);
                          if (m) void downloadMedia(m, srcItem, sender);
                        }}
                        activeOpacity={0.72}
                      >
                        <MaterialCommunityIcons name="download" size={18} color={palette.label} />
                        <Text
                          style={[styles.roomMenuItemText, { color: palette.label }]}
                          numberOfLines={2}
                        >
                          {t('下载')}
                        </Text>
                      </ScalePressable>
                    </>
                  ) : (
                    <>
                      <ScalePressable
                        style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                        onPress={() => {
                          if (!msgMenu) return;
                          hapticSelection();
                          msgMenuReply();
                        }}
                        activeOpacity={0.72}
                      >
                        <MaterialCommunityIcons name="reply" size={18} color={palette.label} />
                        <Text
                          style={[styles.roomMenuItemText, { color: palette.label }]}
                          numberOfLines={2}
                        >
                          {t('回复')}
                        </Text>
                      </ScalePressable>
                      {shownMsgMenu.text ? (
                        <ScalePressable
                          style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                          onPress={() => {
                            if (!msgMenu) return;
                            hapticSelection();
                            msgMenuCopy();
                          }}
                          activeOpacity={0.72}
                        >
                          <MaterialCommunityIcons
                            name="content-copy"
                            size={18}
                            color={palette.label}
                          />
                          <Text
                            style={[styles.roomMenuItemText, { color: palette.label }]}
                            numberOfLines={2}
                          >
                            {t('复制')}
                          </Text>
                        </ScalePressable>
                      ) : null}
                    </>
                  )}
                  {(() => {
                    const starId =
                      shownMsgMenu.item && selectedRoom
                        ? `room:${activeChannelRef.current || selectedRoom.memberId || selectedRoom.id}:${messageKey(shownMsgMenu.item)}`
                        : '';
                    const isMsgStarred = Boolean(starId && starredIdSet.has(starId));
                    return (
                      <ScalePressable
                        style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                        onPress={() => {
                          if (!msgMenu) return;
                          hapticSelection();
                          handleToggleStarRoomMsg();
                        }}
                        activeOpacity={0.72}
                      >
                        <MaterialCommunityIcons
                          name={isMsgStarred ? 'star-off-outline' : 'star-outline'}
                          size={18}
                          color={isMsgStarred ? palette.tint : palette.label}
                        />
                        <Text
                          style={[
                            styles.roomMenuItemText,
                            { color: isMsgStarred ? palette.tint : palette.label },
                          ]}
                          numberOfLines={2}
                        >
                          {isMsgStarred ? t('取消收藏') : t('收藏')}
                        </Text>
                      </ScalePressable>
                    );
                  })()}
                  {shownMsgMenu.item && isSharePostRoomMessage(shownMsgMenu.item) ? (
                    <ScalePressable
                      style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                      onPress={() => {
                        if (!msgMenu) return;
                        hapticSelection();
                        const it = msgMenu.item;
                        setMsgMenu(null);
                        const spec = extractRoomDeleteSpec(
                          it,
                          String(activeChannelRef.current || ''),
                        );
                        if (!spec) {
                          showToast(t('该消息不支持撤回'));
                          return;
                        }
                        Clipboard.setString(formatDeleteSpecToken(spec));
                        showToast(t('已复制删帖参数，可切回原号到成长与资产中心粘贴直删'));
                      }}
                      activeOpacity={0.72}
                    >
                      <MaterialCommunityIcons name="link-variant" size={18} color={palette.tint} />
                      <Text
                        style={[styles.roomMenuItemText, { color: palette.tint }]}
                        numberOfLines={2}
                      >
                        {t('复制删帖参数')}
                      </Text>
                    </ScalePressable>
                  ) : null}
                  {shownMsgMenu.mine ? (
                    <ScalePressable
                      style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                      onPress={() => {
                        if (!msgMenu) return;
                        hapticSelection();
                        const it = msgMenu.item;
                        setMsgMenu(null);
                        if (it) confirmDeleteMessage(it);
                      }}
                      activeOpacity={0.72}
                    >
                      <MaterialCommunityIcons
                        name="delete-outline"
                        size={18}
                        color={palette.danger}
                      />
                      <Text
                        style={[styles.roomMenuItemText, { color: palette.danger }]}
                        numberOfLines={2}
                      >
                        {t('删除')}
                      </Text>
                    </ScalePressable>
                  ) : null}
                </>
              ) : null}
            </AppleBottomSheet>
          </View>
        </IosEdgeSwipeBack>
      </Reanimated.View>
    );
  })();

  return (
    <View style={styles.container}>
      <View
        style={styles.container}
        pointerEvents={selectedRoom && !roomClosing ? 'none' : 'auto'}
        importantForAccessibility={selectedRoom && !roomClosing ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={!!selectedRoom && !roomClosing}
      >
        <FloatingTabHeader
          frostedOnly={!!selectedRoom && !roomClosing}
          hidden={!!selectedRoom && !roomClosing}
          leftFlush
          leftStyle={roomsHeaderSegStyle}
          left={roomsHeaderLeft}
          right={roomsHeaderRight}
        />

        <RoomDateJumpModal
          visible={dateJumpOpen}
          selectedDate={roomDateFilter}
          availableDateCounts={roomDateCountMap}
          onSelectDate={handleSelectCalendarDate}
          onClose={() => setDateJumpOpen(false)}
        />

        <AppleBottomSheet
          visible={Boolean(roomMenu)}
          onClose={closeRoomMenu}
          radius={24}
          backdropColor="rgba(0,0,0,0.48)"
          sheetStyle={[
            styles.roomMenuPanel,
            {
              borderTopLeftRadius: 24,
              borderTopRightRadius: 24,
              borderCurve: 'continuous',
              paddingTop: 2,
              paddingBottom: Math.max(18, insets.bottom + 12),
            },
          ]}
        >
          {shownRoomMenu ? (
            <>
              <Text style={[styles.roomMenuTitle, { color: palette.label }]} numberOfLines={1}>
                {shownRoomMenu.member
                  ? shortName(shownRoomMenu.member, shownRoomMenu.memberId)
                  : ''}
              </Text>
              <ScrollView style={styles.roomMenuList} showsVerticalScrollIndicator={false}>
                {shownRoomMenuActions.map((act) => (
                  <ScalePressable
                    key={act.key}
                    style={[styles.roomMenuItem, { borderTopColor: palette.hairline }]}
                    onPress={() => {
                      if (!roomMenu) return;
                      hapticSelection();
                      act.onPress();
                    }}
                    pressedScale={0.98}
                    activeOpacity={0.72}
                  >
                    <MaterialCommunityIcons
                      name={act.icon as any}
                      size={18}
                      color={act.danger ? palette.danger : palette.label}
                    />
                    <Text
                      style={[
                        styles.roomMenuItemText,
                        { color: act.danger ? palette.danger : palette.label },
                      ]}
                      numberOfLines={2}
                    >
                      {act.label}
                    </Text>
                  </ScalePressable>
                ))}
              </ScrollView>
            </>
          ) : null}
        </AppleBottomSheet>

        {memberBrowseOpen ? (
          <View style={[styles.dbControlsWrap, { paddingTop: roomsHeaderOffset }]}>
            <GlassSurface
              radius={18}
              role="card"
              frostedOnly
              style={[styles.dbControlCard, { borderColor: palette.hairline }]}
            >
              <View style={styles.dbTopRow}>
                <GlassSegmented
                  key="db-scope-seg"
                  role="chip"
                  frostedOnly
                  options={[
                    { key: 'in', label: t('在团') },
                    { key: 'all', label: t('全部') },
                  ]}
                  value={dbScope}
                  onChange={(k) =>
                    startTransition(() => {
                      setDbScope(k as MemberCatalogScope);
                    })
                  }
                  height={30}
                  labelFontSize={12}
                  style={styles.dbScopeSeg}
                />
                <ScalePressable
                  onPress={() => {
                    hapticSelection();
                    startTransition(() => setDbUnfollowedOnly((v) => !v));
                  }}
                  style={[
                    styles.dbUnfollowedBtn,
                    {
                      backgroundColor: dbUnfollowedOnly ? palette.tintSoft : palette.fill2,
                      borderColor: dbUnfollowedOnly ? palette.tint : palette.hairline,
                    },
                  ]}
                >
                  <MaterialCommunityIcons
                    name={dbUnfollowedOnly ? 'check-circle' : 'circle-outline'}
                    size={13}
                    color={dbUnfollowedOnly ? palette.tint : palette.labelSecondary}
                  />
                  <Text
                    style={[
                      styles.dbUnfollowedBtnText,
                      { color: dbUnfollowedOnly ? palette.tint : palette.labelSecondary },
                    ]}
                  >
                    {t('仅未关注')}
                  </Text>
                </ScalePressable>
                <View style={styles.dbTopSpacer} />
                <Text style={[styles.dbCountText, { color: palette.labelSecondary }]}>
                  {t('{count} 位', { count: dbMembers.length })}
                </Text>
                <ScalePressable
                  onPress={handleSyncMemberDb}
                  disabled={dbSyncing}
                  accessibilityRole="button"
                  accessibilityLabel={t('同步成员数据库')}
                  style={[
                    styles.dbSyncBtn,
                    { backgroundColor: palette.fill2, borderColor: palette.hairline },
                  ]}
                >
                  {dbSyncing ? (
                    <ActivityIndicator size="small" color={palette.tint} />
                  ) : (
                    <MaterialCommunityIcons
                      name="database-sync-outline"
                      size={16}
                      color={palette.label}
                    />
                  )}
                </ScalePressable>
              </View>

              <SearchBar
                value={dbQuery}
                onChangeText={setDbQuery}
                placeholder={t('筛选姓名、拼音或期数…')}
                autoFocus={false}
                style={styles.dbSearchBar}
                onClear={() => Keyboard.dismiss()}
              />

              <View style={styles.dbHierarchyRow}>
                <GlassSegmentedScroll
                  key={`db-groups-${dbScope}`}
                  role="chip"
                  height={34}
                  labelFontSize={12}
                  cellPaddingHorizontal={10}
                  options={dbGroupOptions}
                  value={effectiveDbGroup}
                  onChange={(k) =>
                    startTransition(() => {
                      setDbGroup(k);
                      setDbTeam('ALL');
                    })
                  }
                />
              </View>

              {dbTeamSummaries.length > 1 ? (
                <View style={styles.dbHierarchyRow}>
                  <GlassSegmentedScroll
                    role="chip"
                    height={30}
                    labelFontSize={12}
                    cellPaddingHorizontal={9}
                    options={dbTeamOptions}
                    value={effectiveDbTeam}
                    onChange={(k) =>
                      startTransition(() => {
                        setDbTeam(k);
                      })
                    }
                  />
                </View>
              ) : null}
            </GlassSurface>
          </View>
        ) : searchOpen ? (
          <View style={[styles.quickSearchWrap, { paddingTop: roomsHeaderOffset }]}>
            <SearchBar
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder={t('搜索已关注房间或成员…')}
              autoFocus
              onClear={() => Keyboard.dismiss()}
            />
          </View>
        ) : null}

        <View style={{ flex: 1 }}>
          {memberBrowseOpen ? (
            dbMembers.length === 0 ? (
              <EmptyState
                icon="account-search-outline"
                title={t('没有符合条件的成员')}
                actionLabel={t('查看全部')}
                onAction={() =>
                  startTransition(() => {
                    setDbScope('all');
                    setDbGroup('ALL');
                    setDbTeam('ALL');
                    setDbQuery('');
                    setDbUnfollowedOnly(false);
                  })
                }
              />
            ) : (
              <PerfFlatList
                ref={memberDbListRef}
                key="member-db-list"
                data={dbMembers}
                extraData={roomsExtraData}
                keyExtractor={dbMemberKeyExtractor}
                contentContainerStyle={styles.memberHitsListContent}
                ListFooterComponent={ROOMS_LIST_FOOTER}
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
                initialNumToRender={14}
                maxToRenderPerBatch={10}
                windowSize={5}
                ItemSeparatorComponent={renderMemberItemSeparator}
                renderItem={renderDbMemberItem}
              />
            )
          ) : searchOpen && searchQuery.trim() ? (
            quickSearchRows.length === 0 ? (
              <EmptyState
                icon="magnify"
                title={t('没有匹配的成员或房间')}
                actionLabel={t('打开成员数据库')}
                onAction={() => openMemberDatabase(searchQuery.trim())}
              />
            ) : (
              <PerfFlatList
                key="quick-search-list"
                data={quickSearchRows}
                extraData={roomsExtraData}
                keyExtractor={quickSearchKeyExtractor}
                contentContainerStyle={styles.listContent}
                ListFooterComponent={ROOMS_LIST_FOOTER}
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
                initialNumToRender={12}
                maxToRenderPerBatch={8}
                windowSize={5}
                renderItem={renderQuickSearchItem}
              />
            )
          ) : (
            <PerfFlatList
              ref={roomsFollowedListRef}
              key="rooms-list"
              data={filtered}
              extraData={roomsExtraData}
              keyExtractor={roomsKeyExtractor}
              contentContainerStyle={roomsListContentStyle}
              automaticallyAdjustContentInsets={false}
              contentInsetAdjustmentBehavior="never"
              refreshControl={
                <AppRefreshControl
                  refreshing={listRefreshing}
                  onRefresh={() => {
                    smallRoomProbedRef.current.clear();
                    inaccessibleSmallChannelsRef.current.clear();
                    void loadFollowed(false, true);
                  }}
                  colors={[palette.tint]}
                  tintColor={palette.tint}
                  progressViewOffset={searchOpen ? 0 : roomsScrollHeaderOffset}
                />
              }
              ListHeaderComponent={roomsGroupHeader}
              ListFooterComponent={ROOMS_LIST_FOOTER}
              keyboardDismissMode="on-drag"
              keyboardShouldPersistTaps="handled"
              renderItem={renderRoomsListItem}
              ListEmptyComponent={roomsListEmptyComponent}
              initialNumToRender={10}
              maxToRenderPerBatch={8}
              windowSize={5}
              removeClippedSubviews={false}
            />
          )}
        </View>
      </View>
      {roomOverlayNode}
      <ZoomImageModal
        url={imagePreview?.url || ''}
        images={imagePreview?.images}
        initialIndex={imagePreview?.index ?? 0}
        onClose={handleCloseImagePreview}
        onDownload={handleDownloadPreviewImage}
        onShare={handleSharePreviewImage}
      />
      <RoomGroupsModal
        visible={groupsModalState.visible}
        memberId={groupsModalState.memberId}
        memberName={groupsModalState.memberName}
        memberAliasIds={groupsModalState.memberAliasIds}
        followedMembers={followedMembers}
        onGroupDeleted={(gid) => {
          setActiveGroupId((prev) => (prev === gid ? null : prev));
        }}
        onClose={() => setGroupsModalState({ visible: false })}
      />
      <StarredMessagesModal visible={starredOpen} onClose={() => setStarredOpen(false)} />
    </View>
  );
}

const FollowedRoomRowCard = React.memo(function FollowedRoomRowCard({
  item,
  activeMember,
  isPinned,
  name,
  teamLogo,
  teamLabel,
  lastText,
  bigTime,
  isLiveNow,
  isOnMic,
  isVoiceRoom,
  isActiveLive,
  ykid,
  sText,
  smallTime,
  isFollowing,
  followIsBusy,
  showSmallRow,
  palette,
  t,
  onOpenRoom,
  onOpenMenu,
  onFollowPress,
}: {
  item: FollowedRoom;
  activeMember: Member | undefined;
  isPinned: boolean;
  name: string;
  teamLogo: string;
  teamLabel: string;
  lastText: string;
  bigTime: string;
  isLiveNow: boolean;
  isOnMic: boolean;
  isVoiceRoom: boolean;
  isActiveLive: boolean;
  ykid: string;
  sText: string;
  smallTime: string;
  isFollowing: boolean;
  followIsBusy: boolean;
  showSmallRow: boolean;
  palette: Palette;
  t: (key: string, vars?: Record<string, string | number>) => string;
  onOpenRoom: (member: Member, mode?: RoomMode) => void;
  onOpenMenu: (item: FollowedRoom) => void;
  onFollowPress: (member: Member, memberId: string, isFollowing: boolean) => void;
}) {
  return (
    <View style={styles.roomRow}>
      <View
        style={[
          styles.roomRowCard,
          {
            backgroundColor: palette.surfaceGlassStrong,
            borderColor: isPinned ? palette.tintSoft : palette.innerStroke,
          },
        ]}
      >
        <ScalePressable
          style={styles.roomRowMain}
          onPress={() => activeMember && onOpenRoom(activeMember)}
          onLongPress={() => onOpenMenu(item)}
          delayLongPress={400}
          pressedScale={0.985}
          activeOpacity={0.88}
        >
          <View style={styles.roomCoverWrap}>
            <View
              style={[
                styles.roomCover,
                isActiveLive && styles.roomCoverLiveRing,
                {
                  backgroundColor: palette.tintSoft,
                  borderColor: isActiveLive ? palette.tint : palette.hairline,
                },
              ]}
            >
              {activeMember?.avatar ? (
                <NetworkImage
                  source={{ uri: thumbUrl(activeMember.avatar, AVATAR_THUMB_WIDTH) }}
                  style={styles.roomCoverImg}
                />
              ) : (
                <Text style={[styles.roomCoverText, { color: palette.tint }]} numberOfLines={1}>
                  {avatarInitial(name)}
                </Text>
              )}
            </View>
            {isLiveNow ? (
              <View style={[styles.roomCoverLivePill, { backgroundColor: palette.tint }]}>
                <Text style={styles.roomCoverLivePillText}>LIVE</Text>
              </View>
            ) : null}
          </View>

          <View style={styles.roomInfo}>
            <View style={styles.roomNameRow}>
              <View style={styles.roomNameLeft}>
                <Text style={[styles.roomName, { color: palette.label }]} numberOfLines={1}>
                  {name}
                </Text>
                <TeamLogoImage
                  uri={teamLogo}
                  size={14}
                  widthRatio={2.2}
                  fallback={
                    teamLabel ? (
                      <Text
                        style={[styles.roomTeamFallback, { color: palette.labelTertiary }]}
                        numberOfLines={1}
                      >
                        {teamLabel}
                      </Text>
                    ) : null
                  }
                />
              </View>
              <View style={styles.roomRightStatus}>
                {isLiveNow ? (
                  <View style={[styles.liveBadgeChip, { backgroundColor: palette.tint }]}>
                    <MaterialCommunityIcons name="broadcast" size={10} color={palette.onTint} />
                    <Text style={styles.liveBadgeChipText}>{t('直播中')}</Text>
                  </View>
                ) : isOnMic ? (
                  <View style={[styles.liveBadgeChip, { backgroundColor: palette.tint }]}>
                    <MaterialCommunityIcons name="microphone" size={10} color={palette.onTint} />
                    <Text style={styles.liveBadgeChipText}>{t('上麦中')}</Text>
                  </View>
                ) : isVoiceRoom ? (
                  <View style={[styles.liveBadgeChip, { backgroundColor: palette.tint }]}>
                    <MaterialCommunityIcons
                      name="microphone-outline"
                      size={10}
                      color={palette.onTint}
                    />
                    <Text style={styles.liveBadgeChipText}>{t('语聊中')}</Text>
                  </View>
                ) : null}
                {isPinned ? (
                  <View style={[styles.roomPinBadge, { backgroundColor: palette.tintSoft }]}>
                    <View>
                      <MaterialCommunityIcons name="pin" size={11} color={palette.tint} />
                    </View>
                  </View>
                ) : null}
                <ScalePressable
                  style={[
                    styles.roomFollowBtn,
                    {
                      backgroundColor: isFollowing ? palette.tintSoft : palette.fill2,
                    },
                  ]}
                  disabled={followIsBusy}
                  pressedScale={0.9}
                  activeOpacity={0.75}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  accessibilityLabel={isFollowing ? t('已关注') : t('关注')}
                  onPress={(e) => {
                    e.stopPropagation?.();
                    hapticSelection();
                    const targetMember = activeMember || item.member;
                    if (targetMember) onFollowPress(targetMember, item.memberId, isFollowing);
                  }}
                >
                  {followIsBusy ? (
                    <ActivityIndicator color={palette.tint} size="small" />
                  ) : (
                    <View>
                      <MaterialCommunityIcons
                        name={isFollowing ? 'heart' : 'heart-outline'}
                        size={13}
                        color={isFollowing ? palette.tint : palette.labelTertiary}
                      />
                    </View>
                  )}
                </ScalePressable>
              </View>
            </View>

            {lastText ? (
              <View style={styles.lastRow}>
                <View style={styles.lastRowLeft}>
                  <View style={[styles.lastTag, { backgroundColor: palette.tintSoft }]}>
                    <Text style={[styles.lastTagText, { color: palette.tint }]}>{t('大')}</Text>
                  </View>
                  <Text
                    style={[styles.roomLast, { color: palette.labelSecondary }]}
                    numberOfLines={1}
                  >
                    {lastText}
                  </Text>
                </View>
                {bigTime ? (
                  <Text
                    style={[styles.lastMsgTime, { color: palette.labelTertiary }]}
                    allowFontScaling={false}
                  >
                    {bigTime}
                  </Text>
                ) : null}
              </View>
            ) : null}

            {showSmallRow ? (
              <View style={styles.lastRow}>
                <View style={styles.lastRowLeft}>
                  <ScalePressable
                    style={styles.smallMsgTap}
                    hitSlop={{ top: 6, bottom: 8, left: 6, right: 12 }}
                    onPress={() => activeMember && onOpenRoom(activeMember, 'small')}
                    onLongPress={() => onOpenMenu(item)}
                    delayLongPress={400}
                    pressedScale={0.97}
                    activeOpacity={0.75}
                  >
                    <View style={[styles.lastTag, { backgroundColor: palette.fill2 }]}>
                      <Text style={[styles.lastTagText, { color: palette.labelSecondary }]}>
                        {t('小')}
                      </Text>
                    </View>
                    <Text
                      style={[styles.roomLastInline, { color: palette.labelTertiary }]}
                      numberOfLines={1}
                    >
                      {sText || t('小房间 {id}', { id: ykid })}
                    </Text>
                  </ScalePressable>
                </View>
                {smallTime ? (
                  <Text
                    style={[styles.lastMsgTime, { color: palette.labelTertiary }]}
                    allowFontScaling={false}
                  >
                    {smallTime}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
        </ScalePressable>
      </View>
    </View>
  );
});

const ROOM_CHAT_LIST_CONTENT_STYLE = { paddingBottom: 8, paddingTop: 16 } as const;

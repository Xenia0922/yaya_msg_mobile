import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Clipboard from '@react-native-clipboard/clipboard';
import { PerfFlatList } from '../components/PerfFlatList';
import { CenterSpinner } from '../components/Loaders';

import {
  ActivityIndicator,
  AppState,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import PlayerScreen, { buildPocketHeaders, usePlayerStore } from '../player';
import { RouteProp, useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { StackNavigationProp } from '@react-navigation/stack';
import MemberPicker, { type MemberQuickSection } from '../components/MemberPicker';
import ScreenHeader, { getScreenHeaderOffset } from '../components/ScreenHeader';
import { HeaderAction } from '../components/HeaderAction';
import { Pill } from '../components/Pill';
import { Button } from '../components/Button';
import { showDialog } from '../components/AppDialog';
import { AppleBottomSheet } from '../components/AppleSheet';
import { FadeInView, ScalePressable } from '../components/Motion';
import { hapticSelection } from '../utils/haptics';
import { EmptyState, ErrorState } from '../components/StateViews';
import { LoginPrompt } from '../components/LoginPrompt';
import { RootStackParamList } from '../navigation/types';
import { useMemberStore, useSettingsStore, useUiStore } from '../store';
import { useVoicePlayerStore } from '../store/voicePlayerStore';
import pocketApi from '../api/pocket48';
import { Member } from '../types';
import { errorMessage, normalizeUrl, pickText, unwrapList } from '../utils/data';
import { formatTimestamp, toMs } from '../utils/format';
import { computeFlipDeadlineMs } from '../utils/flipDeadline';
import {
  loadFlipDrafts,
  priceFor,
  restoreFlipSelection,
  saveFlipDrafts,
  getFlipDraft,
  upsertFlipDraft,
  removeFlipDraft,
  type FlipDraftEntry,
} from '../services/flipDrafts';
import {
  notifyRealtimePushFlipSnapshot,
  notifyRealtimePushFlipSubmitted,
} from '../services/realtimePush';
import { cancelAllLocalReminders } from '../native/LocalReminder';
import {
  appendFlipPage,
  buildFlipQuickMemberGroups,
  collectDirectFlipIds,
  describeFlipRecency,
  extractFlipMemberId,
  FLIP_COMPACT_PAGE_SIZE,
  FLIP_PAGE_SIZE,
  type FlipRecentTargetEntry,
  getFlipOperationMode,
  mergeFlipPageRefresh,
  removeFlipRecordById,
  shouldProbeMoreFlips,
} from '../utils/flipCacheMerge';
import {
  filterSyncedFlips,
  findSyncedEntryForFlipItem,
  type SyncedFlipEntry,
} from '../utils/flipPmSync';
import {
  peekFlipSyncEntries,
  readFlipSyncEntries,
  recordSyncedFlipOperation,
  subscribeFlipSync,
} from '../services/flipOperationSync';
import {
  readFlipCache,
  writeFlipCache,
  clearFlipCache,
  type FlipCacheSnapshot,
} from '../services/flipCache';
import { consumeUnseenFlipIds, extractAnsweredFlipId } from '../services/flipUnread';
import {
  peekFlipRecentTargets,
  readFlipRecentTargets,
  recordFlipRecentTarget,
} from '../services/flipRecentTargets';
import {
  computeFlipFunStats,
  countFlipAnswerTypes,
  countFlipTextStats,
  type FlipStatInput,
} from '../utils/flipStats';
import { parseDurationSeconds } from '../utils/duration';
import FlipFunReportModal from '../components/FlipFunReportModal';
import { FlipPosterModal, type FlipPosterData } from '../components/FlipPosterModal';
import { usePocketAccountSummary } from '../hooks/usePocketAccountSummary';
import { useVoiceAsrStore } from '../services/voiceAsr';
import { enqueueDownload } from '../services/downloads';
import { buildMediaDownloadName } from '../utils/hlsParse';
import {
  fetchFollowedIdsShared,
  hydrateFollowedIdsShared,
  peekFollowedIdsShared,
  subscribeFollowedIds,
} from '../services/pocketSharedData';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { useDockInset } from '../hooks/useDockInset';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { usePalette, radii, radiiAlias, fontFamily } from '../theme';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useI18n } from '../i18n';
import { GlassSurface } from '../components/GlassSurface';
import { SearchBar } from '../components/SearchBar';
import { NetworkImage } from '../components/NetworkImage';
import { VoiceMessageBar } from '../components/VoiceMessageBar';
import { IOS_KB_DONE_ID } from '../components/IosKeyboardDoneAccessory';

type FlipNavProp = StackNavigationProp<RootStackParamList, 'FlipScreen'>;
type FlipRouteProp = RouteProp<RootStackParamList, 'FlipScreen'>;
type PrivacyType = '1' | '2' | '3';

interface FlipPriceConfig {
  answerType: number;
  normalCost: number;
  privateCost: number;
  anonymityCost: number;
  raw: any;
}

const PRIVACY_OPTIONS: { value: PrivacyType; label: string }[] = [
  { value: '1', label: '公开' },
  { value: '2', label: '私密' },
  { value: '3', label: '匿名' },
];

function flipDeadline(timestamp: number | string): number {
  return computeFlipDeadlineMs(timestamp);
}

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

function normalizePriceList(res: any): FlipPriceConfig[] {
  const list = unwrapList(res, [
    'content.customs',
    'content.answers',
    'content.answerList',
    'content.customAnswers',
    'content.questions',
    'content.list',
    'content.data',
    'data.customs',
    'data.answers',
    'data.list',
    'customs',
    'answers',
    'list',
  ]);

  const source = list.length ? list : res?.content?.customs ? [res.content.customs] : [];

  return source
    .flatMap((item: any) => {
      if (Array.isArray(item)) return item;
      const vals = Object.values(item);
      return vals.every((v) => v && typeof v === 'object') ? vals : [item];
    })
    .map((item: any) => {
      const fallbackCost = toNumber(item?.price ?? item?.cost ?? item?.normalCost);
      return {
        answerType: toNumber(item?.answerType ?? item?.questionType ?? item?.type),
        normalCost: toNumber(item?.normalCost ?? item?.publicCost ?? fallbackCost),
        privateCost: toNumber(item?.privateCost ?? item?.secretCost ?? fallbackCost),
        anonymityCost: toNumber(item?.anonymityCost ?? item?.anonymousCost ?? fallbackCost),
        raw: item,
      };
    })
    .filter((item) => [1, 2, 3].includes(item.answerType));
}

function toNumber(value: any): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function memberName(item: any, fallback = '成员'): string {
  return pickText(
    item,
    ['memberName', 'baseUserInfo.nickname', 'baseUserInfo.nickName', 'starName'],
    fallback,
  );
}

function answerTypeLabel(type: any): string {
  if (Number(type) === 1) return '文字';
  if (Number(type) === 2) return '语音';
  if (Number(type) === 3) return '视频';
  return '未知';
}

function privacyLabel(type: any): string {
  if (Number(type) === 1) return '公开';
  if (Number(type) === 2) return '私密';
  if (Number(type) === 3) return '匿名';
  return '未知';
}

function statusLabel(status: any): string {
  const num = Number(status);
  if (num === 1) return '等待回复中';
  if (num === 2) return '已翻牌';
  if (num === 3 || num === 4) return '已退款';
  if (num === 5) return '翻牌中';
  return '状态未知';
}

function isPendingFlipItem(item: any): boolean {
  const num = Number(item?.status);
  return num === 1 || num === 5;
}

function questionText(item: any): string {
  return pickText(item, ['content', 'questionContent', 'question', 'questionText', 'text'], '');
}

function parseMedia(raw: any): { text: string; url: string; duration: number } {
  if (!raw) return { text: '', url: '', duration: 0 };
  if (typeof raw === 'object') {
    const url = flipMediaUrl(
      pickText(raw, ['url', 'mediaUrl', 'audioUrl', 'voiceUrl', 'videoUrl', 'mp4Url', 'playUrl']),
    );
    const dur = parseDurationSeconds(
      raw?.duration || raw?.time || raw?.second || raw?.audioTime || raw?.length || 0,
    );
    return {
      url,
      text: pickText(raw, ['text', 'content', 'answerText', 'replyText'], ''),
      duration: Number.isFinite(dur) ? Math.round(dur) : 0,
    };
  }
  const str = String(raw);
  if (/^https?:\/\//i.test(str.trim())) return { text: '', url: flipMediaUrl(str), duration: 0 };
  try {
    const json = JSON.parse(str);
    return parseMedia(json);
  } catch {
    return { text: str, url: '', duration: 0 };
  }
}

function flipMediaUrl(value: any): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (raw.startsWith('//')) return `https:${raw}`;
  if (/^https?:\/\//i.test(raw)) return raw.replace(/^http:\/\//i, 'https://');
  if (raw.startsWith('/mediasource/') || raw.startsWith('/imagesource/')) {
    return `https://source.48.cn${raw}`;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || /[\s<>]/.test(raw)) return '';
  if (
    !raw.startsWith('/') &&
    !/\.(mp3|m4a|aac|amr|wav|mp4|mov|m4v|3gp|m3u8|flv)(\?|$)/i.test(raw) &&
    !/^(voice|record|video|audio|mediasource|imagesource)\//i.test(raw)
  ) {
    return '';
  }
  return `https://mp4.48.cn${raw.startsWith('/') ? '' : '/'}${raw}`;
}

function parseAnswer(
  item: any,
  voiceLabel = '语音回复',
  videoLabel = '视频回复',
): { text: string; url: string; duration: number } {
  if (Number(item?.status) !== 2) return { text: '', url: '', duration: 0 };
  const rawSource =
    item?.answerContent ?? item?.answer ?? item?.answerText ?? item?.replyContent ?? '';
  const rawStr = typeof rawSource === 'string' ? rawSource : '';
  let url = '';
  let duration = 0;
  let text = '';
  if (rawSource) {
    const m = parseMedia(rawSource);
    url = m.url;
    duration = m.duration;
    text = m.text;
  }

  if (!url) {
    url = flipMediaUrl(
      pickText(item, [
        'answerUrl',
        'ansUrl',
        'voiceUrl',
        'audioUrl',
        'videoUrl',
        'mp4Url',
        'playUrl',
        'mediaUrl',
        'answerMedia',
        'answerMediaUrl',
        'answerPath',
        'answerVoiceUrl',
        'answerVideoUrl',
      ]),
    );
  }
  if (!duration) {
    const d = parseDurationSeconds(
      pickText(item, ['answerDuration', 'answerSecond', 'duration']) || 0,
    );
    duration = Number.isFinite(d) ? Math.round(d) : 0;
  }

  if (Number(item.answerType) === 2 && !text) text = voiceLabel;
  if (Number(item.answerType) === 3 && !text) text = videoLabel;

  if (!text && !url) text = rawStr;
  else if (!text && url) text = rawStr || url;
  return { text, url, duration };
}

function formatCardDateTime(ts: number | string | null | undefined, refYear?: number): string {
  const ms = toMs(ts);
  if (!ms) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (refYear && y === refYear) {
    return `${m}-${day} ${hh}:${mm}`;
  }
  const yy = refYear ? String(y).slice(-2) : String(y);
  return `${yy}-${m}-${day} ${hh}:${mm}`;
}

function formatFlipCountSummary(
  stats: ReturnType<typeof countFlipTextStats>,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (stats.visualTotal <= 0) return '';
  const parts: string[] = [];
  if (stats.chars > 0) parts.push(t('{n}字', { n: stats.chars }));
  if (stats.punctuation > 0) parts.push(t('标点{n}', { n: stats.punctuation }));
  if (stats.emojis > 0) parts.push(t('表情{n}', { n: stats.emojis }));
  return parts.join(' · ');
}

export default function FlipScreen() {
  const navigation = useNavigation<FlipNavProp>();
  const route = useRoute<FlipRouteProp>();
  const palette = usePalette();
  const showToast = useUiStore((st) => st.showToast);
  const { t } = useI18n();
  const copyText = useCallback(
    (text: string) => {
      const trimmed = String(text || '').trim();
      if (!trimmed) return;
      hapticSelection();
      Clipboard.setString(trimmed);
      showToast(t('已复制到剪贴板'));
    },
    [showToast, t],
  );
  const mode = route.params?.mode || 'view';
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const focusedRef = useRef(false);
  const [posterData, setPosterData] = useState<FlipPosterData | null>(null);
  const asrTranscripts = useVoiceAsrStore((s) => s.transcriptsByUrl);

  const [flips, setFlips] = useState<any[]>([]);
  const flipsRef = useRef<any[]>([]);
  flipsRef.current = flips;
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const submissionRef = useRef<symbol | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const hasMoreRef = useRef<boolean>(hasMore);
  hasMoreRef.current = hasMore;
  const [status, setStatus] = useState('');

  const [statusError, setStatusError] = useState(false);

  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashStatus = useCallback((text: string, ms = 2600) => {
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    setStatusError(false);
    setStatus(text);
    statusTimerRef.current = setTimeout(() => {
      setStatus('');
      statusTimerRef.current = null;
    }, ms);
  }, []);
  useEffect(
    () => () => {
      if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    },
    [],
  );
  const pageRef = useRef(1);
  const nextOffsetRef = useRef(0);
  const loadingRef = useRef(false);
  // 每次加载递增；只有仍为当前序号的请求才允许在 finally 里清锁，避免旧请求清掉新请求的锁
  const loadingSeqRef = useRef(0);
  const pendingLoadAllRef = useRef<{ active: boolean; silent: boolean }>({
    active: false,
    silent: true,
  });
  const loadAllFlipsRef = useRef<(options?: { silent?: boolean }) => Promise<void>>(async () => {});
  const [selectedMember, setSelectedMember] = useState<Member | null>(null);
  const priceRequestRef = useRef(0);
  const [prices, setPrices] = useState<FlipPriceConfig[]>([]);
  const [answerType, setAnswerType] = useState<number | null>(null);
  const [privacyType, setPrivacyType] = useState<PrivacyType>('1');
  const [cost, setCost] = useState('');
  const [content, setContent] = useState('');
  const [balance, setBalance] = useState('');
  const [memberFilter, setMemberFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState<0 | 1 | 2 | 3>(0);
  const [unansweredOnly, setUnansweredOnly] = useState(false);
  const [newReplyIds, setNewReplyIds] = useState<Set<string>>(() => new Set());
  const [rankExpanded, setRankExpanded] = useState(false);
  const [funReportOpen, setFunReportOpen] = useState(false);
  const [loadingAllFlips, setLoadingAllFlips] = useState(false);
  const loadingAllRef = useRef(false);
  const mountedRef = useRef(true);
  const tokenRef = useRef('');
  const cacheHydrateRef = useRef<{
    token: string;
    promise: Promise<FlipCacheSnapshot | null>;
  } | null>(null);
  const [memberSheetOpen, setMemberSheetOpen] = useState(false);
  const [memberSheetQuery, setMemberSheetQuery] = useState('');
  const [followedIds, setFollowedIds] = useState<Set<string>>(() =>
    peekFollowedIdsShared(useSettingsStore.getState().settings.p48Token),
  );
  const [localRecentTargets, setLocalRecentTargets] = useState<FlipRecentTargetEntry[]>(() =>
    peekFlipRecentTargets(useSettingsStore.getState().settings.p48Token),
  );
  const [loadingSendRecent, setLoadingSendRecent] = useState(false);
  const sendRecentSeqRef = useRef(0);
  const members = useMemberStore((state) => state.members);
  const p48Token = useSettingsStore((state) => state.settings.p48Token || '');
  const accountSummary = usePocketAccountSummary(p48Token);
  tokenRef.current = p48Token;
  const prevTokenRef = useRef(p48Token);
  const loadedTokenRef = useRef('');
  const draftsRef = useRef<Record<string, FlipDraftEntry>>({});
  const draftsLoadingRef = useRef<Promise<void> | null>(null);
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [draftRestoredMemberId, setDraftRestoredMemberId] = useState('');
  const insets = useSafeAreaInsets();
  const headerOffset = getScreenHeaderOffset(insets.top);
  const kbHeight = useKeyboardHeight(mode === 'send' || memberSheetOpen);
  const { width: winWidth } = useWindowDimensions();
  const listBottomInset = useDockInset(24, false, 'FlipScreen');
  const [playingAnswerKey, setPlayingAnswerKey] = useState('');
  const [playingVideoAspect, setPlayingVideoAspect] = useState<{
    key: string;
    w: number;
    h: number;
  } | null>(null);
  const playingAnswerKeyRef = useRef('');
  playingAnswerKeyRef.current = playingAnswerKey;
  const openedInlineUrlRef = useRef('');
  const stopInlineMedia = useCallback(() => {
    if (playingAnswerKeyRef.current) {
      const pst = usePlayerStore.getState();
      if (
        pst.fullscreen &&
        openedInlineUrlRef.current &&
        pst.source?.url === openedInlineUrlRef.current
      ) {
        pst.setFullscreen(false);
      }
      openedInlineUrlRef.current = '';
      setPlayingAnswerKey('');
      setPlayingVideoAspect(null);
    }
    useVoicePlayerStore.getState().stop();
  }, []);
  const [operatingFlipId, setOperatingFlipId] = useState('');
  const operatingFlipIdRef = useRef('');
  const syncEntriesRef = useRef<SyncedFlipEntry[]>(
    peekFlipSyncEntries(useSettingsStore.getState().settings.p48Token),
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadingAllRef.current = false;
      pendingLoadAllRef.current.active = false;
      stopInlineMedia();
    };
  }, [stopInlineMedia]);

  const viewFocusEpochRef = useRef(0);

  const markViewFlipsSeen = useCallback((tok: string, items: any[]) => {
    const cleanTok = String(tok || '').trim();
    if (!cleanTok) return;
    const focusEpoch = viewFocusEpochRef.current;
    const topItems = Array.isArray(items) ? items.slice(0, FLIP_PAGE_SIZE) : [];
    void consumeUnseenFlipIds(cleanTok, topItems).then((unseen) => {
      if (
        !mountedRef.current ||
        !focusedRef.current ||
        focusEpoch !== viewFocusEpochRef.current ||
        !unseen.length
      ) {
        return;
      }
      if (String(tokenRef.current || '').trim() !== cleanTok) return;
      setNewReplyIds((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const id of unseen) {
          if (!next.has(id)) {
            next.add(id);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });
  }, []);

  useEffect(() => {
    setPlayingAnswerKey((prev) => (prev ? '' : prev));
    setPlayingVideoAspect(null);
    openedInlineUrlRef.current = '';
  }, [typeFilter, memberFilter, unansweredOnly]);

  useEffect(() => {
    let alive = true;
    const trimmed = String(p48Token || '').trim();
    setFollowedIds(peekFollowedIdsShared(trimmed));
    const offSub = subscribeFollowedIds((ids, tk) => {
      if (alive && tk === trimmed) setFollowedIds(ids);
    });
    if (trimmed) {
      void hydrateFollowedIdsShared(trimmed).then((cached) => {
        if (alive && cached.cached) setFollowedIds(new Set(cached.ids));
      });
    }
    return () => {
      alive = false;
      offSub();
    };
  }, [p48Token]);

  const selectedPrice = useMemo(
    () => prices.find((item) => item.answerType === answerType),
    [answerType, prices],
  );
  const minCost = priceFor(selectedPrice, privacyType);

  const loadFlips = useCallback(
    async (nextPage = 1, replace = false): Promise<boolean> => {
      if (loadingRef.current && !replace) return false;
      const startToken = String(tokenRef.current || '').trim();
      const seq = loadingSeqRef.current + 1;
      loadingSeqRef.current = seq;
      loadingRef.current = true;
      setLoading(true);
      if (replace) {
        loadingAllRef.current = false;
        setLoadingAllFlips(false);
        setRefreshing(true);
      }
      setStatus('');
      let shouldAutoSyncRemaining = false;
      try {
        if (replace && startToken && cacheHydrateRef.current?.token === startToken) {
          let hydrateTimer: ReturnType<typeof setTimeout> | null = null;
          await Promise.race([
            cacheHydrateRef.current.promise.catch(() => null),
            new Promise<null>((resolve) => {
              hydrateTimer = setTimeout(() => resolve(null), 3000);
            }),
          ]);
          if (hydrateTimer) clearTimeout(hydrateTimer);
        }
        const beginLimit = nextPage === 1 ? 0 : nextOffsetRef.current;
        const res = await pocketApi.getFlipList(beginLimit, FLIP_PAGE_SIZE);
        if (
          !mountedRef.current ||
          loadingSeqRef.current !== seq ||
          String(tokenRef.current || '').trim() !== startToken ||
          String(useSettingsStore.getState().settings.p48Token || '').trim() !== startToken
        ) {
          return false;
        }
        const list = normalizeFlipList(res);
        const excludeSynced = (items: any[]) => filterSyncedFlips(items, syncEntriesRef.current);
        if (replace) {
          const merged = mergeFlipPageRefresh(
            flipsRef.current,
            list,
            hasMoreRef.current,
            FLIP_PAGE_SIZE,
          );
          const filteredItems = excludeSynced(merged.items);
          flipsRef.current = filteredItems;
          hasMoreRef.current = merged.hasMore;
          pageRef.current = merged.pageCount;
          nextOffsetRef.current = merged.bridged
            ? Math.max(
                list.length,
                Math.min(filteredItems.length, merged.pageCount * FLIP_PAGE_SIZE),
              )
            : list.length;
          shouldAutoSyncRemaining = mode === 'view' && merged.hasMore && Boolean(startToken);
          loadedTokenRef.current = startToken;
          setFlips(filteredItems);
          setHasMore(merged.hasMore);
          setStatus('');
          if (startToken && focusedRef.current && mode === 'view') {
            markViewFlipsSeen(startToken, filteredItems);
          }
          if (startToken) {
            if (filteredItems.length > 0) {
              void writeFlipCache(startToken, {
                items: filteredItems,
                hasMore: merged.hasMore,
                pageCount: merged.pageCount,
              });
            } else {
              void clearFlipCache(startToken);
            }
          }
        } else {
          const beforeLen = flipsRef.current.length;
          const rawNext = appendFlipPage(flipsRef.current, list);
          const addedCount = rawNext.length - beforeLen;
          const nextItems = excludeSynced(rawNext);
          nextOffsetRef.current = beginLimit + list.length;
          const nextHasMore = addedCount > 0 && shouldProbeMoreFlips(list.length, FLIP_PAGE_SIZE);
          const nextPageCount = Math.max(
            pageRef.current,
            Math.floor(nextItems.length / FLIP_PAGE_SIZE) || nextPage,
          );
          flipsRef.current = nextItems;
          hasMoreRef.current = nextHasMore;
          pageRef.current = nextPageCount;
          loadedTokenRef.current = startToken;
          setFlips(nextItems);
          setHasMore(nextHasMore);
          if (startToken && nextItems.length > 0) {
            void writeFlipCache(startToken, {
              items: nextItems,
              hasMore: nextHasMore,
              pageCount: nextPageCount,
            });
          }
        }
        return true;
      } catch (error) {
        if (
          mountedRef.current &&
          String(tokenRef.current || '').trim() === startToken &&
          String(useSettingsStore.getState().settings.p48Token || '').trim() === startToken
        ) {
          setStatusError(true);
          setStatus(t('加载翻牌记录失败：{err}', { err: errorMessage(error) }));
        }
        return false;
      } finally {
        if (loadingSeqRef.current === seq) {
          loadingRef.current = false;
          if (mountedRef.current) {
            setLoading(false);
            if (replace) setRefreshing(false);
          }
          if (
            mountedRef.current &&
            String(tokenRef.current || '').trim() === startToken &&
            String(useSettingsStore.getState().settings.p48Token || '').trim() === startToken
          ) {
            const pending = pendingLoadAllRef.current;
            if (pending.active) {
              const silent = pending.silent;
              pendingLoadAllRef.current = { active: false, silent: true };
              if (hasMoreRef.current) {
                void loadAllFlipsRef.current({ silent });
              } else if (mountedRef.current) {
                setLoadingAllFlips(false);
              }
            } else if (shouldAutoSyncRemaining && hasMoreRef.current) {
              void loadAllFlipsRef.current({ silent: true });
            }
          }
        }
      }
    },
    [markViewFlipsSeen, mode, t],
  );

  const loadSendRecentFlips = useCallback(async () => {
    const startToken = String(tokenRef.current || '').trim();
    if (!startToken) return;
    const seq = ++sendRecentSeqRef.current;
    setLoadingSendRecent(true);
    try {
      if (cacheHydrateRef.current?.token === startToken) {
        await cacheHydrateRef.current.promise.catch(() => null);
      }
      const res = await pocketApi.getFlipList(0, FLIP_PAGE_SIZE);
      if (
        !mountedRef.current ||
        String(tokenRef.current || '').trim() !== startToken ||
        String(useSettingsStore.getState().settings.p48Token || '').trim() !== startToken ||
        sendRecentSeqRef.current !== seq
      ) {
        return;
      }
      const list = normalizeFlipList(res);
      const merged = mergeFlipPageRefresh(
        flipsRef.current,
        list,
        hasMoreRef.current,
        FLIP_PAGE_SIZE,
      );
      let items = merged.items;
      let more = merged.hasMore;
      let pageCount = merged.pageCount;

      // 若接口单页按 20 条返回且本地尚无更多历史，再轻量补拉一页以覆盖近期多次翻牌同一位成员的情况
      if (list.length === FLIP_COMPACT_PAGE_SIZE && items.length <= FLIP_COMPACT_PAGE_SIZE) {
        try {
          const nextRes = await pocketApi.getFlipList(list.length, FLIP_PAGE_SIZE);
          if (
            !mountedRef.current ||
            String(tokenRef.current || '').trim() !== startToken ||
            String(useSettingsStore.getState().settings.p48Token || '').trim() !== startToken ||
            sendRecentSeqRef.current !== seq
          ) {
            return;
          }
          const nextList = normalizeFlipList(nextRes);
          if (nextList.length > 0) {
            items = appendFlipPage(items, nextList);
            more = shouldProbeMoreFlips(nextList.length, FLIP_PAGE_SIZE);
            pageCount = Math.max(1, Math.floor(items.length / FLIP_PAGE_SIZE) || 1);
          } else {
            more = false;
          }
        } catch {}
      }

      items = filterSyncedFlips(items, syncEntriesRef.current);
      flipsRef.current = items;
      hasMoreRef.current = more;
      pageRef.current = pageCount;
      loadedTokenRef.current = startToken;
      setFlips(items);
      setHasMore(more);
      if (items.length > 0) {
        void writeFlipCache(startToken, {
          items,
          hasMore: more,
          pageCount,
        });
      } else {
        void clearFlipCache(startToken);
      }
    } catch {
      // 发送翻牌页静默读取最近翻牌，不覆盖表单提示状态
    } finally {
      if (mountedRef.current && sendRecentSeqRef.current === seq) {
        setLoadingSendRecent(false);
      }
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      const trimmed = String(tokenRef.current || '').trim();
      if (mode === 'send') {
        if (trimmed) {
          void loadSendRecentFlips();
          void fetchFollowedIdsShared(trimmed).catch(() => {});
        }
        return () => {
          focusedRef.current = false;
          stopInlineMedia();
        };
      }
      viewFocusEpochRef.current += 1;
      setNewReplyIds((prev) => (prev.size > 0 ? new Set() : prev));
      if (trimmed && flipsRef.current.length > 0) {
        markViewFlipsSeen(trimmed, flipsRef.current);
      }
      void loadFlips(1, true);
      return () => {
        focusedRef.current = false;
        viewFocusEpochRef.current += 1;
        setNewReplyIds((prev) => (prev.size > 0 ? new Set() : prev));
        stopInlineMedia();
      };
    }, [loadFlips, loadSendRecentFlips, markViewFlipsSeen, mode, stopInlineMedia]),
  );

  useEffect(() => {
    const trimmed = String(p48Token || '').trim();
    const tokenChanged = prevTokenRef.current !== p48Token;
    if (tokenChanged) {
      prevTokenRef.current = p48Token;
      loadedTokenRef.current = '';
      priceRequestRef.current += 1;
      submissionRef.current = null;
      setSending(false);
      setContent('');
      draftsRef.current = {};
      setDraftRestoredMemberId('');
      // 保留各账号按 tokenHash 隔离的本地翻牌持久化缓存，仅重置当前页面内存状态，避免切号后丢失缓存。
      // 使换号前仍在途的请求失效，旧请求不得再清 loading 锁
      loadingSeqRef.current += 1;
      sendRecentSeqRef.current += 1;
      loadingRef.current = false;
      loadingAllRef.current = false;
      pendingLoadAllRef.current = { active: false, silent: true };
      pageRef.current = 1;
      nextOffsetRef.current = 0;
      flipsRef.current = [];
      hasMoreRef.current = true;
      setLoading(false);
      setRefreshing(false);
      setLoadingAllFlips(false);
      setLoadingSendRecent(false);
      setFlips([]);
      setHasMore(true);
      setLocalRecentTargets(peekFlipRecentTargets(trimmed));
      setSelectedMember(null);
      setMemberFilter('');
      setTypeFilter(0);
      setUnansweredOnly(false);
      setNewReplyIds((prev) => (prev.size > 0 ? new Set() : prev));
      setRankExpanded(false);
      setFunReportOpen(false);
      setPrices([]);
      setAnswerType(null);
      setBalance('');
      setCost('');
      setStatus('');
      setStatusError(false);
      setPlayingAnswerKey('');
      setPlayingVideoAspect(null);
      openedInlineUrlRef.current = '';
      operatingFlipIdRef.current = '';
      syncEntriesRef.current = peekFlipSyncEntries(trimmed);
      setOperatingFlipId('');
    }
    if (!trimmed) {
      loadedTokenRef.current = '';
      cacheHydrateRef.current = null;
      syncEntriesRef.current = [];
      setLocalRecentTargets([]);
      return;
    }
    let alive = true;
    const applySyncEntries = (entries: SyncedFlipEntry[]) => {
      syncEntriesRef.current = entries;
      if (!alive || String(tokenRef.current || '').trim() !== trimmed) return;
      const filtered = filterSyncedFlips(flipsRef.current, entries);
      if (filtered !== flipsRef.current) {
        flipsRef.current = filtered;
        loadedTokenRef.current = trimmed;
        setFlips(filtered);
        if (filtered.length > 0) {
          void writeFlipCache(trimmed, {
            items: filtered,
            hasMore: hasMoreRef.current,
            pageCount: pageRef.current,
          });
        } else {
          void clearFlipCache(trimmed);
        }
      }
    };
    const offSync = subscribeFlipSync(trimmed, applySyncEntries);
    void readFlipSyncEntries(trimmed).then((entries) => {
      if (alive && String(tokenRef.current || '').trim() === trimmed) {
        applySyncEntries(entries);
      }
    });
    void readFlipRecentTargets(trimmed).then((targets) => {
      if (alive && String(tokenRef.current || '').trim() === trimmed) {
        setLocalRecentTargets(targets);
      }
    });
    if (
      !tokenChanged &&
      cacheHydrateRef.current?.token === trimmed &&
      flipsRef.current.length > 0
    ) {
      return () => {
        alive = false;
        offSync();
      };
    }
    const promise = Promise.all([readFlipCache(trimmed), readFlipSyncEntries(trimmed)]).then(
      ([cached, synced]) => {
        if (!alive || String(tokenRef.current || '').trim() !== trimmed) return null;
        syncEntriesRef.current = synced;
        if (!cached) return null;
        const filteredItems = filterSyncedFlips(cached.items, synced);
        if (flipsRef.current.length === 0 && filteredItems.length > 0) {
          flipsRef.current = filteredItems;
          hasMoreRef.current = cached.hasMore;
          pageRef.current = Math.max(1, cached.pageCount);
          nextOffsetRef.current = Math.min(filteredItems.length, pageRef.current * FLIP_PAGE_SIZE);
          loadedTokenRef.current = trimmed;
          setFlips(filteredItems);
          setHasMore(cached.hasMore);
          if (focusedRef.current && modeRef.current === 'view') {
            markViewFlipsSeen(trimmed, filteredItems);
          }
        }
        return { ...cached, items: filteredItems };
      },
    );
    cacheHydrateRef.current = { token: trimmed, promise };
    return () => {
      alive = false;
      offSync();
    };
  }, [markViewFlipsSeen, p48Token]);

  useEffect(() => {
    const trimmed = String(p48Token || '').trim();
    if (!trimmed) {
      draftsRef.current = {};
      setDraftRestoredMemberId('');
      void cancelAllLocalReminders().catch(() => {});
      return;
    }
    let alive = true;
    draftsLoadingRef.current = loadFlipDrafts(trimmed).then((map) => {
      if (alive && String(tokenRef.current || '').trim() === trimmed) {
        draftsRef.current = map;
        draftsLoadingRef.current = null;
      }
    });
    return () => {
      alive = false;
      draftsLoadingRef.current = null;
    };
  }, [p48Token]);

  // 编辑时立即更新成员草稿，只有写盘延迟。切换成员、离开页面或退到后台时立即保存。
  const flushDraft = useCallback(() => {
    if (draftTimerRef.current === null) return;
    clearTimeout(draftTimerRef.current);
    draftTimerRef.current = null;
    void saveFlipDrafts(p48Token, draftsRef.current);
  }, [p48Token]);

  useEffect(() => {
    if (mode !== 'send' || !selectedMember?.id || !p48Token) return;
    const offBlur = navigation.addListener('blur', flushDraft);
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') flushDraft();
    });
    return () => {
      offBlur();
      sub.remove();
      flushDraft();
    };
  }, [mode, selectedMember?.id, p48Token, flushDraft, navigation]);

  useEffect(() => {
    if (mode !== 'send' || !selectedMember?.id || !p48Token || draftsLoadingRef.current) return;
    const memberId = String(selectedMember.id);
    draftsRef.current = upsertFlipDraft(draftsRef.current, {
      memberId,
      content,
      answerType,
      privacyType,
      cost,
    });
    if (draftTimerRef.current !== null) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = setTimeout(flushDraft, 450);
    if (!content.trim()) setDraftRestoredMemberId('');
  }, [mode, p48Token, selectedMember?.id, content, answerType, privacyType, cost, flushDraft]);

  useEffect(() => {
    void cancelAllLocalReminders().catch(() => {});
  }, []);

  useEffect(() => {
    const trimmed = String(p48Token || '').trim();
    if (!trimmed) return;
    if (prevTokenRef.current !== p48Token || loadedTokenRef.current !== trimmed) return;
    notifyRealtimePushFlipSnapshot(flips);
  }, [flips, p48Token]);

  useEffect(() => {
    const trimmed = String(p48Token || '').trim();
    if (mode !== 'send' || !trimmed) return;
    let alive = true;
    pocketApi
      .getUserMoney()
      .then((res) => {
        if (
          !alive ||
          String(useSettingsStore.getState().settings.p48Token || '').trim() !== trimmed
        )
          return;
        const money =
          res?.content?.moneyTotal ??
          res?.data?.moneyTotal ??
          res?.content?.money ??
          res?.data?.money ??
          '';
        if (money !== '') setBalance(String(money));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [mode, p48Token]);

  const selectMemberForPrice = async (member: Member) => {
    hapticSelection();
    const requestId = ++priceRequestRef.current;
    if (draftsLoadingRef.current) await draftsLoadingRef.current;
    if (!mountedRef.current || requestId !== priceRequestRef.current) return;
    const draft = getFlipDraft(draftsRef.current, member.id);
    setSelectedMember(member);
    setPrices([]);
    setAnswerType(draft?.answerType ?? null);
    setPrivacyType(draft?.privacyType || '1');
    setCost(draft?.cost ?? '');
    setContent(draft?.content || '');
    setDraftRestoredMemberId(draft ? String(member.id) : '');
    setStatus('');
    if (!useSettingsStore.getState().settings.p48Token) {
      setStatusError(true);
      setStatus(t('未登录口袋账号，无法获取翻牌配置'));
      return;
    }
    try {
      const res = await pocketApi.getFlipPrices(member.id);
      if (requestId !== priceRequestRef.current) return;
      const list = normalizePriceList(res);
      setPrices(list);
      const restored = restoreFlipSelection(draft, list);
      setAnswerType(restored.answerType);
      setCost(restored.cost);
      if (draft && !restored.answerType && list.length) {
        flashStatus(t('请选择文字、语音或视频翻牌'));
        return;
      }
      flashStatus(
        list.length
          ? t('已加载 {count} 种回复形式', { count: list.length })
          : t('该成员暂未开放翻牌'),
      );
    } catch (error) {
      if (requestId === priceRequestRef.current) {
        setStatusError(true);
        setStatus(t('加载翻牌配置失败：{err}', { err: errorMessage(error) }));
      }
    }
  };

  const sendFlip = async () => {
    if (submissionRef.current) return;
    hapticSelection();
    const finalCost = toNumber(cost);
    if (!selectedMember) {
      flashStatus(t('请先选择成员'));
      return;
    }
    if (!answerType || !selectedPrice) {
      flashStatus(t('请选择文字、语音或视频翻牌'));
      return;
    }
    if (!content.trim()) {
      flashStatus(t('请输入翻牌内容'));
      return;
    }
    if (!minCost) {
      flashStatus(
        t('{type}翻牌的{privacy}设置暂未开放', {
          type: t(answerTypeLabel(answerType)),
          privacy: t(privacyLabel(privacyType)),
        }),
      );
      return;
    }
    if (finalCost < minCost) {
      flashStatus(t('鸡腿数不能低于官方底价 {min}', { min: minCost }));
      setCost(String(minCost));
      return;
    }

    const targetMember = selectedMember;
    const submitToken = String(tokenRef.current || '').trim();
    const submission = Symbol();
    const priceRequest = priceRequestRef.current;
    submissionRef.current = submission;
    setSending(true);
    setStatusError(false);
    setStatus(t('正在发送翻牌...'));
    try {
      await pocketApi.sendFlipQuestion({
        memberId: parseInt(targetMember.id, 10),
        content: content.trim(),
        type: Number(privacyType),
        cost: finalCost,
        answerType,
      });
      if (
        !mountedRef.current ||
        submissionRef.current !== submission ||
        String(tokenRef.current || '').trim() !== submitToken
      )
        return;
      notifyRealtimePushFlipSubmitted();
      if (priceRequestRef.current === priceRequest) {
        setContent((current) => (current === content ? '' : current));
        setDraftRestoredMemberId('');
        flashStatus(t('发送成功，已提交到口袋翻牌'));
      }
      if (submitToken && getFlipDraft(draftsRef.current, targetMember.id)?.content === content) {
        const nextDrafts = removeFlipDraft(draftsRef.current, targetMember.id);
        draftsRef.current = nextDrafts;
        void saveFlipDrafts(submitToken, nextDrafts);
      }
      if (submitToken) {
        void recordFlipRecentTarget(submitToken, targetMember).then((next) => {
          if (mountedRef.current && String(tokenRef.current || '').trim() === submitToken) {
            setLocalRecentTargets(next);
          }
        });
        const syncedImmediate = peekFlipRecentTargets(submitToken);
        if (syncedImmediate.length) setLocalRecentTargets(syncedImmediate);
        void loadSendRecentFlips();
        void pocketApi
          .getUserMoney()
          .then((mr) => {
            if (!mountedRef.current || String(tokenRef.current || '').trim() !== submitToken)
              return;
            const money =
              mr?.content?.moneyTotal ??
              mr?.data?.moneyTotal ??
              mr?.content?.money ??
              mr?.data?.money ??
              '';
            if (money !== '') setBalance(String(money));
          })
          .catch(() => {});
      }
    } catch (error) {
      if (
        mountedRef.current &&
        submissionRef.current === submission &&
        priceRequestRef.current === priceRequest
      ) {
        setStatusError(true);
        setStatus(t('发送翻牌失败：{err}', { err: errorMessage(error) }));
      }
    } finally {
      if (mountedRef.current && submissionRef.current === submission) {
        submissionRef.current = null;
        setSending(false);
      }
    }
  };

  const pageStyle = styles.container;

  const statusScopedFlips = useMemo(
    () => (unansweredOnly ? flips.filter(isPendingFlipItem) : flips),
    [flips, unansweredOnly],
  );

  const typeScopedFlips = useMemo(
    () =>
      typeFilter
        ? statusScopedFlips.filter((f: any) => Number(f?.answerType) === typeFilter)
        : statusScopedFlips,
    [statusScopedFlips, typeFilter],
  );

  const flipMemberCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const f of typeScopedFlips) {
      const n = memberName(f as any, t('成员'));
      counts.set(n, (counts.get(n) || 0) + 1);
    }
    return counts;
  }, [typeScopedFlips, t]);

  const flipMemberNames = useMemo(() => {
    const names = Array.from(flipMemberCounts.keys()).sort((a, b) => {
      const diff = (flipMemberCounts.get(b) || 0) - (flipMemberCounts.get(a) || 0);
      return diff !== 0 ? diff : a.localeCompare(b);
    });
    if (memberFilter && !flipMemberCounts.has(memberFilter)) {
      names.unshift(memberFilter);
    }
    return ['全部成员', ...names];
  }, [flipMemberCounts, memberFilter]);

  const quickMemberGroups = useMemo(
    () =>
      buildFlipQuickMemberGroups({
        members,
        flips,
        followedIds,
        localRecentTargets,
        activeOnly: true,
        recentLimit: 12,
        followLimit: 12,
      }),
    [members, flips, followedIds, localRecentTargets],
  );

  const quickMembers = quickMemberGroups.quickMembers;

  const quickSections = useMemo<MemberQuickSection[]>(() => {
    const now = Date.now();
    const sections: MemberQuickSection[] = [];
    if (quickMemberGroups.recentMembers.length > 0 || loadingSendRecent) {
      sections.push({
        key: 'recent-flips',
        title: t('最近翻牌'),
        loading: loadingSendRecent,
        loadingText:
          quickMemberGroups.recentMembers.length === 0 ? t('正在读取最近翻牌…') : undefined,
        items: quickMemberGroups.recentMembers.map(({ member, lastSentAt, count }) => {
          const recency = describeFlipRecency(lastSentAt, now);
          const when = recency
            ? recency.literal || (recency.i18nKey ? t(recency.i18nKey, recency.params) : '')
            : '';
          let subtitle = '';
          if (when && count > 1) {
            subtitle = t('{when} · {count}次', { when, count });
          } else if (when) {
            subtitle = when;
          } else if (count > 1) {
            subtitle = t('{n}次', { n: count });
          } else {
            subtitle = member.groupName || '';
          }
          return {
            member,
            subtitle,
            accentSubtitle: Boolean(when || count > 0),
          };
        }),
      });
    }
    if (quickMemberGroups.followedMembers.length > 0) {
      sections.push({
        key: 'followed',
        title: t('关注成员'),
        items: quickMemberGroups.followedMembers.map((member) => ({
          member,
          subtitle: member.groupName || member.team || undefined,
        })),
      });
    }
    return sections;
  }, [loadingSendRecent, quickMemberGroups, t]);

  const { memberAvatarByName, memberAvatarById } = useMemo(() => {
    const byName = new Map<string, string>();
    const byId = new Map<string, string>();
    for (const m of members) {
      const uri = normalizeUrl(m.avatar || '');
      if (!uri) continue;
      for (const rawId of [m.id, m.userId, m.memberId]) {
        const k = String(rawId ?? '').trim();
        if (k && !byId.has(k)) byId.set(k, uri);
      }
      const shortName = m.ownerName.split('-').pop() || m.ownerName;
      if (shortName && !byName.has(shortName)) byName.set(shortName, uri);
      if (m.ownerName && !byName.has(m.ownerName)) byName.set(m.ownerName, uri);
    }
    return { memberAvatarByName: byName, memberAvatarById: byId };
  }, [members]);

  const resolveFlipMemberAvatar = useCallback(
    (name: string, flipItem?: any) => {
      const fromFlip = flipItem
        ? normalizeUrl(
            pickText(flipItem, [
              'memberLogo',
              'memberAvatar',
              'avatar',
              'headImg',
              'baseUserInfo.avatar',
              'baseUserInfo.headImg',
            ]),
          )
        : '';
      if (fromFlip) return fromFlip;
      const mid = flipItem ? String(flipItem.memberId || flipItem.userId || '').trim() : '';
      if (mid && memberAvatarById.has(mid)) return memberAvatarById.get(mid) || '';
      const short = name.split('-').pop() || name;
      return memberAvatarByName.get(name) || memberAvatarByName.get(short) || '';
    },
    [memberAvatarById, memberAvatarByName],
  );

  const sheetMemberRows = useMemo(() => {
    const q = memberSheetQuery.trim().toLowerCase();
    return flipMemberNames.filter((name) => {
      if (name === '全部成员') return !q;
      return !q || name.toLowerCase().includes(q);
    });
  }, [flipMemberNames, memberSheetQuery]);
  const memberBaseFlips = useMemo(
    () =>
      !memberFilter || memberFilter === '全部成员'
        ? flips
        : flips.filter((f: any) => memberName(f, t('成员')) === memberFilter),
    [flips, memberFilter, t],
  );

  const unansweredCount = useMemo(
    () => memberBaseFlips.filter(isPendingFlipItem).length,
    [memberBaseFlips],
  );

  const memberScopedFlips = useMemo(
    () => (unansweredOnly ? memberBaseFlips.filter(isPendingFlipItem) : memberBaseFlips),
    [memberBaseFlips, unansweredOnly],
  );

  const filteredFlips = useMemo(
    () =>
      !typeFilter
        ? memberScopedFlips
        : memberScopedFlips.filter((f: any) => Number(f?.answerType) === typeFilter),
    [memberScopedFlips, typeFilter],
  );

  const flipRows = useMemo(() => {
    const monthOf = (ts: number): string => {
      if (!ts) return t('未知时间');
      const d = new Date(toMs(ts));
      return t('{y}年{m}月', { y: d.getFullYear(), m: d.getMonth() + 1 });
    };
    const order: string[] = [];
    const map = new Map<string, any[]>();
    for (const f of filteredFlips) {
      const key = monthOf(Number(f.qtime || f.createTime || 0));
      if (!map.has(key)) {
        map.set(key, []);
        order.push(key);
      }
      map.get(key)!.push(f);
    }
    const flat: { type: 'header' | 'item'; key: string; title?: string; item?: any }[] = [];
    const seenKeyCounts = new Map<string, number>();
    for (const k of order) {
      flat.push({ type: 'header', key: `h-${k}`, title: k });

      for (const it of map.get(k)!) {
        const rawId = String(it.questionId || it.id || '').trim();
        const baseKey = rawId ? `i-${rawId}` : `i-missing-${k}`;
        const seen = seenKeyCounts.get(baseKey) || 0;
        seenKeyCounts.set(baseKey, seen + 1);
        flat.push({
          type: 'item',
          key: seen === 0 ? baseKey : `${baseKey}-dup${seen}`,
          item: it,
        });
      }
    }
    return flat;
  }, [filteredFlips, t]);

  const flipStatsView = useMemo(() => {
    let totalCost = 0;
    let durSum = 0;
    let answered = 0;
    for (const f of filteredFlips) {
      const rec = f as any;
      const cost = Number(rec.cost) || 0;
      totalCost += cost;
      if (Number(rec.status) === 2 && (rec.qtime || rec.createTime) && rec.answerTime) {
        const qMs = toMs(rec.qtime || rec.createTime || 0);
        const aMs = toMs(rec.answerTime || 0);
        const diff = aMs && qMs ? aMs - qMs : 0;
        if (diff > 0) {
          durSum += diff;
          answered += 1;
        }
      }
    }
    const typeStats = countFlipAnswerTypes(filteredFlips);
    const availableTypeStats = countFlipAnswerTypes(memberScopedFlips);
    const memberMap = new Map<
      string,
      { name: string; count: number; cost: number; avatar: string }
    >();
    for (const f of flips) {
      const rec = f as any;
      const mn = memberName(rec, t('成员'));
      const cur = memberMap.get(mn) || {
        name: mn,
        count: 0,
        cost: 0,
        avatar: resolveFlipMemberAvatar(mn, rec),
      };
      cur.count += 1;
      cur.cost += Number(rec.cost) || 0;
      if (!cur.avatar) cur.avatar = resolveFlipMemberAvatar(mn, rec);
      memberMap.set(mn, cur);
    }
    const memberRank = [...memberMap.values()].sort((a, b) => b.cost - a.cost || b.count - a.count);
    const typeTotal = typeStats.total;
    const fmtDur = (ms: number) => {
      if (ms <= 0) return '-';
      const s = Math.floor(ms / 1000);
      const d = Math.floor(s / 86400),
        h = Math.floor((s % 86400) / 3600),
        mm = Math.floor((s % 3600) / 60);
      return d > 0 ? `${d}天${h}时` : h > 0 ? `${h}时${mm}分` : `${mm}分`;
    };
    return {
      totalCount: filteredFlips.length,
      totalCost,
      typeStats,
      availableTypeStats,
      typeTotal,
      memberRank,
      memberCostByName: new Map(memberRank.map((m) => [m.name, m.cost])),
      avgStr: fmtDur(answered > 0 ? durSum / answered : 0),
    };
  }, [filteredFlips, flips, memberScopedFlips, resolveFlipMemberAvatar, t]);

  const activeMemberAvatar = memberFilter ? resolveFlipMemberAvatar(memberFilter) : '';

  const loadAllFlips = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      if (loadingAllRef.current || !hasMoreRef.current) return;
      const startToken = tokenRef.current;
      const trimmedToken = String(startToken || '').trim();
      if (!trimmedToken) return;
      if (loadingRef.current) {
        pendingLoadAllRef.current = {
          active: true,
          silent: pendingLoadAllRef.current.active
            ? pendingLoadAllRef.current.silent && silent
            : silent,
        };
        if (mountedRef.current) setLoadingAllFlips(true);
        return;
      }
      const seq = loadingSeqRef.current + 1;
      loadingSeqRef.current = seq;
      loadingAllRef.current = true;
      loadingRef.current = true;
      setLoadingAllFlips(true);
      let curItems = flipsRef.current;
      try {
        if (cacheHydrateRef.current?.token === trimmedToken) {
          await cacheHydrateRef.current.promise.catch(() => null);
          curItems = flipsRef.current;
        }
        let beginLimit = Math.max(0, nextOffsetRef.current);
        let reqLimit = FLIP_PAGE_SIZE;
        let probedCompactLimit = false;
        let more: boolean = hasMoreRef.current;
        for (let i = 0; i < 300 && more; i += 1) {
          if (
            !mountedRef.current ||
            tokenRef.current !== startToken ||
            String(useSettingsStore.getState().settings.p48Token || '').trim() !== trimmedToken ||
            !loadingAllRef.current ||
            loadingSeqRef.current !== seq
          )
            break;
          const res = await pocketApi.getFlipList(beginLimit, reqLimit);
          if (
            !mountedRef.current ||
            tokenRef.current !== startToken ||
            String(useSettingsStore.getState().settings.p48Token || '').trim() !== trimmedToken ||
            !loadingAllRef.current ||
            loadingSeqRef.current !== seq
          )
            break;
          const list = normalizeFlipList(res);
          if (list.length === 0) {
            // 若 100 条大分页在下一页意外返回空，切回桌面版 20 条分页再探一次
            if (reqLimit > FLIP_COMPACT_PAGE_SIZE && !probedCompactLimit) {
              probedCompactLimit = true;
              reqLimit = FLIP_COMPACT_PAGE_SIZE;
              continue;
            }
            more = false;
            hasMoreRef.current = false;
            setHasMore(false);
            break;
          }
          const beforeLen = curItems.length;
          const nextRawItems = appendFlipPage(curItems, list);
          const addedCount = nextRawItems.length - beforeLen;
          if (addedCount === 0) {
            if (reqLimit > FLIP_COMPACT_PAGE_SIZE && !probedCompactLimit) {
              probedCompactLimit = true;
              reqLimit = FLIP_COMPACT_PAGE_SIZE;
              beginLimit = curItems.length;
              continue;
            }
            more = false;
            hasMoreRef.current = false;
            setHasMore(false);
            break;
          }
          curItems = nextRawItems;
          const syncedVisible = filterSyncedFlips(
            appendFlipPage(flipsRef.current, list),
            syncEntriesRef.current,
          );
          flipsRef.current = syncedVisible;
          loadedTokenRef.current = trimmedToken;
          setFlips(syncedVisible);
          beginLimit += list.length;
          nextOffsetRef.current = beginLimit;
          pageRef.current = Math.max(1, Math.floor(syncedVisible.length / FLIP_PAGE_SIZE));
          more = shouldProbeMoreFlips(list.length, reqLimit);
          hasMoreRef.current = more;
          setHasMore(more);
          if ((i + 1) % 3 === 0 && syncedVisible.length > 0) {
            void writeFlipCache(trimmedToken, {
              items: syncedVisible,
              hasMore: more,
              pageCount: pageRef.current,
            });
          }
          if (more) {
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
        }
      } catch (error) {
        if (!silent && mountedRef.current && tokenRef.current === startToken) {
          showToast(t('加载失败：{err}', { err: errorMessage(error) }));
        }
      } finally {
        const isCurrentRequest = loadingSeqRef.current === seq;
        if (
          isCurrentRequest &&
          trimmedToken &&
          flipsRef.current.length > 0 &&
          String(tokenRef.current || '').trim() === trimmedToken
        ) {
          void writeFlipCache(trimmedToken, {
            items: flipsRef.current,
            hasMore: hasMoreRef.current,
            pageCount: pageRef.current,
          });
        }
        if (isCurrentRequest) {
          loadingRef.current = false;
          loadingAllRef.current = false;
          if (mountedRef.current) setLoadingAllFlips(false);
        }
      }
    },
    [showToast, t],
  );
  loadAllFlipsRef.current = loadAllFlips;
  // 稳定回调，配合 FlipFunReportModal 的 React.memo，避免父级重渲染时连带重渲染报表
  const handleLoadAllFlips = useCallback(() => {
    hapticSelection();
    void loadAllFlips({ silent: false });
  }, [loadAllFlips]);
  const closeFunReport = useCallback(() => setFunReportOpen(false), []);

  const confirmOperateFlip = useCallback(
    (flipItem: any, answerMediaKey = '') => {
      const qid = collectDirectFlipIds(flipItem)[0] || '';
      if (!qid) {
        showToast(t('该翻牌缺少服务器标识，暂不支持操作'));
        return;
      }
      const opMode = getFlipOperationMode(flipItem?.status);
      if (!opMode) return;
      if (operatingFlipIdRef.current) return;
      const currentToken = String(tokenRef.current || '').trim();
      if (!currentToken) {
        showToast(t('请先登录账号'));
        return;
      }
      const isWithdraw = opMode === 'withdraw';
      const memberId = extractFlipMemberId(flipItem);
      const qText = questionText(flipItem);
      const qTime = toMs(flipItem?.qtime || flipItem?.createTime || flipItem?.questionTime || 0);
      showDialog(
        isWithdraw ? t('撤回翻牌') : t('删除翻牌'),
        isWithdraw
          ? t('确定要撤回这条提问吗？撤回后鸡腿将退回到您的账户。')
          : t('确定要删除这条翻牌吗？删除后不可恢复。'),
        [
          { text: t('取消'), style: 'cancel' },
          {
            text: isWithdraw ? t('撤回') : t('删除'),
            style: 'destructive',
            onPress: async () => {
              if (operatingFlipIdRef.current) return;
              const runToken = String(tokenRef.current || '').trim();
              if (!runToken) {
                showToast(t('请先登录账号'));
                return;
              }
              operatingFlipIdRef.current = qid;
              setOperatingFlipId(qid);
              try {
                await pocketApi.operateFlipQuestion(qid, isWithdraw ? 1 : 2, memberId);
                if (!mountedRef.current || String(tokenRef.current || '').trim() !== runToken) {
                  return;
                }
                const nextItems = removeFlipRecordById(flipsRef.current, qid);
                flipsRef.current = nextItems;
                nextOffsetRef.current = Math.max(0, nextOffsetRef.current - 1);
                pageRef.current = Math.max(1, Math.floor(nextItems.length / FLIP_PAGE_SIZE) || 1);
                loadedTokenRef.current = runToken;
                setFlips(nextItems);
                if (answerMediaKey) {
                  setPlayingAnswerKey((prev) => (prev === answerMediaKey ? '' : prev));
                  setPlayingVideoAspect((prev) => (prev?.key === answerMediaKey ? null : prev));
                  if (playingAnswerKeyRef.current === answerMediaKey) {
                    openedInlineUrlRef.current = '';
                  }
                }
                if (nextItems.length > 0) {
                  void writeFlipCache(runToken, {
                    items: nextItems,
                    hasMore: hasMoreRef.current,
                    pageCount: pageRef.current,
                  });
                } else {
                  void clearFlipCache(runToken);
                }
                const linkedEntry = findSyncedEntryForFlipItem(flipItem, syncEntriesRef.current);
                const linkedMsgId = linkedEntry?.msgId || '';
                const nextSyncEntries = await recordSyncedFlipOperation({
                  token: runToken,
                  state: isWithdraw ? 'withdrawn' : 'deleted',
                  questionId: qid,
                  memberId,
                  questionText: qText,
                  qtimeMs: qTime,
                  ...(linkedMsgId ? { msgId: linkedMsgId } : {}),
                  syncFlipCache: false,
                });
                syncEntriesRef.current = nextSyncEntries;
                if (!isWithdraw && linkedMsgId && !linkedMsgId.startsWith('local-')) {
                  void pocketApi.deletePrivateMessage(linkedMsgId).catch(() => {});
                }
                showToast(isWithdraw ? t('撤回成功，鸡腿将退回您的账户') : t('已删除'));
              } catch (error) {
                if (mountedRef.current && String(tokenRef.current || '').trim() === runToken) {
                  showToast(
                    isWithdraw
                      ? t('撤回失败：{msg}', { msg: errorMessage(error) })
                      : t('删除失败：{msg}', { msg: errorMessage(error) }),
                  );
                }
              } finally {
                operatingFlipIdRef.current = '';
                if (mountedRef.current) setOperatingFlipId('');
              }
            },
          },
        ],
      );
    },
    [showToast, t],
  );
  const flipFunStats = useMemo(() => {
    if (!funReportOpen) {
      return computeFlipFunStats([]);
    }
    const toStatInput = (rec: any): FlipStatInput => {
      const parsed = parseAnswer(rec);
      return {
        memberName: memberName(rec, t('成员')),
        qtimeMs: toMs(rec?.qtime || rec?.createTime || 0),
        answerTimeMs: toMs(rec?.answerTime || 0),
        status: Number(rec?.status) || 0,
        cost: Number(rec?.cost) || 0,
        answerType: Number(rec?.answerType) || 0,
        privacyType: Number(rec?.type) || 1,
        questionText: questionText(rec),
        answerText: parsed.text,
        mediaDurationSec: parsed.duration,
      };
    };
    let globalSum = 0;
    let globalCnt = 0;
    for (const raw of flips) {
      if (Number(raw?.status) === 2 && (raw?.qtime || raw?.createTime) && raw?.answerTime) {
        const qMs = toMs(raw.qtime || raw.createTime || 0);
        const aMs = toMs(raw.answerTime || 0);
        if (aMs > qMs && qMs > 0) {
          globalSum += aMs - qMs;
          globalCnt += 1;
        }
      }
    }
    const globalAvgReplyMs = globalCnt > 0 ? Math.round(globalSum / globalCnt) : 0;
    return computeFlipFunStats(filteredFlips.map(toStatInput), {
      globalAvgReplyMs,
      scopedMemberName: memberFilter || undefined,
    });
  }, [filteredFlips, flips, funReportOpen, memberFilter, t]);
  const visibleRankRows = rankExpanded
    ? flipStatsView.memberRank.slice(0, 20)
    : flipStatsView.memberRank.slice(0, 3);
  const maxRankCost = Math.max(1, flipStatsView.memberRank[0]?.cost || 0);

  const statsHeader = (
    <View style={styles.statsWrap}>
      <GlassSurface
        radius={22}
        role="card"
        frostedOnly
        style={[
          styles.statsOverviewCard,
          { backgroundColor: 'transparent', borderColor: palette.innerStroke },
        ]}
      >
        <View style={styles.statsMetricRow}>
          <View style={styles.statCell}>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              style={[styles.statValue, { color: palette.tint }]}
            >
              {flipStatsView.totalCount}
            </Text>
            <Text style={[styles.statLabel, { color: palette.labelSecondary }]}>
              {t('总翻牌数')}
            </Text>
          </View>
          <View style={[styles.statDivider, { backgroundColor: palette.hairline }]} />
          <View style={styles.statCell}>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              style={[styles.statValue, { color: palette.tint }]}
            >
              {flipStatsView.totalCost}
            </Text>
            <Text style={[styles.statLabel, { color: palette.labelSecondary }]}>{t('总鸡腿')}</Text>
          </View>
          <View style={[styles.statDivider, { backgroundColor: palette.hairline }]} />
          <View style={styles.statCell}>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              style={[styles.statValue, { color: palette.tint }]}
            >
              {flipStatsView.avgStr}
            </Text>
            <Text style={[styles.statLabel, { color: palette.labelSecondary }]}>
              {t('平均回复')}
            </Text>
          </View>
        </View>

        <View style={[styles.distDivider, { backgroundColor: palette.hairline }]} />

        <View style={styles.distSection}>
          <View style={[styles.distTrack, { backgroundColor: palette.fill2 }]}>
            {flipStatsView.typeTotal > 0 ? (
              <>
                {flipStatsView.typeStats.text > 0 ? (
                  <View
                    style={[
                      styles.distSegment,
                      {
                        flex: flipStatsView.typeStats.text,
                        backgroundColor: palette.tint,
                      },
                    ]}
                  />
                ) : null}
                {flipStatsView.typeStats.audio > 0 ? (
                  <View
                    style={[
                      styles.distSegment,
                      {
                        flex: flipStatsView.typeStats.audio,
                        backgroundColor: '#8B7CF6',
                      },
                    ]}
                  />
                ) : null}
                {flipStatsView.typeStats.video > 0 ? (
                  <View
                    style={[
                      styles.distSegment,
                      {
                        flex: flipStatsView.typeStats.video,
                        backgroundColor: palette.success,
                      },
                    ]}
                  />
                ) : null}
              </>
            ) : null}
          </View>
          <View style={styles.distLegendRow}>
            {(
              [
                {
                  key: 'text',
                  label: t('文字'),
                  count: flipStatsView.typeStats.text,
                  color: palette.tint,
                },
                {
                  key: 'audio',
                  label: t('语音'),
                  count: flipStatsView.typeStats.audio,
                  color: '#8B7CF6',
                },
                {
                  key: 'video',
                  label: t('视频'),
                  count: flipStatsView.typeStats.video,
                  color: palette.success,
                },
              ] as const
            ).map((item) => (
              <View key={item.key} style={styles.distLegendItem}>
                <View style={[styles.distDot, { backgroundColor: item.color }]} />
                <Text style={[styles.distLegendLabel, { color: palette.labelSecondary }]}>
                  {item.label}
                </Text>
                <Text style={[styles.distLegendCount, { color: palette.label }]}>{item.count}</Text>
              </View>
            ))}
          </View>
        </View>

        {flips.length > 0 ? (
          <>
            <View style={[styles.funEntryDivider, { backgroundColor: palette.hairline }]} />
            <ScalePressable
              pressedScale={0.98}
              disabled={filteredFlips.length === 0}
              onPress={() => {
                hapticSelection();
                setFunReportOpen(true);
              }}
              style={[styles.funEntryRow, { opacity: filteredFlips.length === 0 ? 0.45 : 1 }]}
            >
              <View style={styles.funEntryLeft}>
                <MaterialCommunityIcons name="chart-box-outline" size={16} color={palette.tint} />
                <Text style={[styles.funEntryTitle, { color: palette.label }]}>
                  {t('趣味档案')}
                </Text>
              </View>
              <View style={styles.funEntryRight}>
                <Text style={[styles.funEntrySub, { color: palette.labelTertiary }]}>
                  {t('翻牌之最 · 作息 · 趋势')}
                </Text>
                <MaterialCommunityIcons
                  name="chevron-right"
                  size={16}
                  color={palette.labelTertiary}
                />
              </View>
            </ScalePressable>
          </>
        ) : null}

        {flips.length > 0 && (hasMore || loadingAllFlips) ? (
          <View style={[styles.syncScopeBar, { backgroundColor: palette.fill2 }]}>
            <View style={styles.syncScopeLeft}>
              {loadingAllFlips ? <ActivityIndicator size="small" color={palette.tint} /> : null}
              <Text
                style={[styles.syncScopeText, { color: palette.labelSecondary }]}
                numberOfLines={1}
              >
                {loadingAllFlips
                  ? t('已加载 {count} 条翻牌记录', { count: flips.length })
                  : t('基于已加载的 {count} 条记录', { count: flips.length })}
              </Text>
            </View>
            {!loadingAllFlips ? (
              <ScalePressable
                pressedScale={0.94}
                onPress={handleLoadAllFlips}
                style={[styles.syncScopeBtn, { backgroundColor: palette.tintSoft }]}
              >
                <Text style={[styles.syncScopeBtnText, { color: palette.tint }]}>
                  {t('加载全部')}
                </Text>
              </ScalePressable>
            ) : null}
          </View>
        ) : null}
      </GlassSurface>

      {flipStatsView.memberRank.length > 0 ? (
        <GlassSurface
          radius={22}
          role="card"
          frostedOnly
          style={[
            styles.statsGroup,
            { backgroundColor: 'transparent', borderColor: palette.innerStroke },
          ]}
        >
          <View style={styles.rankHeadRow}>
            <Text style={[styles.groupLabel, { color: palette.label }]}>{t('成员排名')}</Text>
            {flipStatsView.memberRank.length > 3 ? (
              <ScalePressable
                pressedScale={0.94}
                onPress={() => {
                  hapticSelection();
                  setRankExpanded((v) => !v);
                }}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Text style={[styles.rankToggleText, { color: palette.tint }]}>
                  {rankExpanded
                    ? t('收起')
                    : t('展开全部 {count} 位', { count: flipStatsView.memberRank.length })}
                </Text>
              </ScalePressable>
            ) : null}
          </View>
          {visibleRankRows.map((m, idx) => {
            const active = memberFilter === m.name;
            const pct = Math.max(4, Math.min(100, Math.round((m.cost / maxRankCost) * 100)));
            return (
              <ScalePressable
                key={`${m.name}-${idx}`}
                pressedScale={0.98}
                activeOpacity={0.85}
                onPress={() => {
                  hapticSelection();
                  setMemberFilter((prev) => (prev === m.name ? '' : m.name));
                }}
                style={[styles.rankRow, active && { backgroundColor: palette.tintSoft }]}
              >
                <Text
                  style={[styles.rankNo, { color: idx < 3 ? palette.tint : palette.labelTertiary }]}
                >
                  {idx + 1}
                </Text>
                {m.avatar ? (
                  <NetworkImage
                    source={{ uri: m.avatar }}
                    style={[styles.rankAvatar, { backgroundColor: palette.fill2 }]}
                    fallbackIcon="account"
                    thumbnail={96}
                  />
                ) : (
                  <View style={[styles.rankAvatar, { backgroundColor: palette.fill2 }]}>
                    <MaterialCommunityIcons
                      name="account"
                      size={14}
                      color={palette.labelTertiary}
                    />
                  </View>
                )}
                <View style={styles.rankBody}>
                  <View style={styles.rankTopLine}>
                    <Text
                      style={[styles.rankName, { color: active ? palette.tint : palette.label }]}
                      numberOfLines={1}
                    >
                      {m.name}
                    </Text>
                    <Text style={[styles.rankMetaText, { color: palette.labelSecondary }]}>
                      {t('{cost} 鸡腿 · {count} 次', { cost: m.cost, count: m.count })}
                    </Text>
                  </View>
                  <View style={[styles.rankBarTrack, { backgroundColor: palette.fill2 }]}>
                    <View
                      style={[
                        styles.rankBarFill,
                        { width: `${pct}%`, backgroundColor: palette.tint },
                      ]}
                    />
                  </View>
                </View>
              </ScalePressable>
            );
          })}
        </GlassSurface>
      ) : null}

      <View style={styles.sectionHeaderRow}>
        <Text
          style={[styles.sectionTitleText, { color: palette.labelSecondary }]}
          numberOfLines={1}
        >
          {t('翻牌明细 · 共 {count} 条', { count: flipStatsView.totalCount })}
        </Text>
        <View style={styles.sectionFilterActions}>
          {flips.length > 0 ? (
            <ScalePressable
              pressedScale={0.95}
              activeOpacity={0.85}
              hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
              accessibilityRole="button"
              accessibilityState={{ selected: unansweredOnly }}
              accessibilityLabel={`${t('未翻牌')} ${unansweredCount}`}
              onPress={() => {
                hapticSelection();
                setUnansweredOnly((prev) => !prev);
              }}
              style={[
                styles.statusFilterPill,
                {
                  backgroundColor: unansweredOnly
                    ? palette.name === 'dark'
                      ? 'rgba(255,159,10,0.22)'
                      : 'rgba(255,149,0,0.16)'
                    : palette.surfaceGlassStrong,
                  borderColor: unansweredOnly
                    ? palette.name === 'dark'
                      ? '#FF9F0A'
                      : '#C96A00'
                    : palette.innerStroke,
                  opacity: !unansweredOnly && unansweredCount === 0 ? 0.72 : 1,
                },
              ]}
            >
              <View
                style={[
                  styles.typeFilterDot,
                  {
                    backgroundColor: unansweredOnly
                      ? palette.name === 'dark'
                        ? '#FFB340'
                        : '#B45309'
                      : '#FF9500',
                  },
                ]}
              />
              <Text
                style={[
                  styles.memberFilterBtnText,
                  {
                    color: unansweredOnly
                      ? palette.name === 'dark'
                        ? '#FFB340'
                        : '#B45309'
                      : palette.label,
                  },
                ]}
                numberOfLines={1}
              >
                {t('未翻牌')}
              </Text>
              <Text
                style={[
                  styles.typeFilterCount,
                  {
                    color: unansweredOnly
                      ? palette.name === 'dark'
                        ? '#FFB340'
                        : '#B45309'
                      : palette.labelSecondary,
                  },
                ]}
              >
                {unansweredCount}
              </Text>
            </ScalePressable>
          ) : null}
          {flipMemberNames.length > 2 || memberFilter ? (
            memberFilter ? (
              <View
                style={[
                  styles.memberFilterActiveWrap,
                  {
                    backgroundColor: palette.tintSoft,
                    borderColor: palette.tint,
                  },
                ]}
              >
                <ScalePressable
                  pressedScale={0.96}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 2 }}
                  accessibilityRole="button"
                  onPress={() => {
                    hapticSelection();
                    setMemberSheetQuery('');
                    setMemberSheetOpen(true);
                  }}
                  style={styles.memberFilterPickPart}
                >
                  {activeMemberAvatar ? (
                    <NetworkImage
                      source={{ uri: activeMemberAvatar }}
                      style={[styles.filterBtnAvatar, { backgroundColor: palette.fill2 }]}
                      fallbackIcon="account"
                      thumbnail={64}
                    />
                  ) : (
                    <View style={[styles.filterBtnAvatar, { backgroundColor: palette.fill2 }]}>
                      <MaterialCommunityIcons name="account" size={12} color={palette.tint} />
                    </View>
                  )}
                  <Text
                    style={[styles.memberFilterBtnText, { color: palette.tint }]}
                    numberOfLines={1}
                  >
                    {memberFilter}
                  </Text>
                </ScalePressable>
                <ScalePressable
                  pressedScale={0.9}
                  onPress={() => {
                    hapticSelection();
                    setMemberFilter('');
                  }}
                  hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
                  accessibilityRole="button"
                  accessibilityLabel={t('清除')}
                  style={styles.memberFilterClearBtn}
                >
                  <MaterialCommunityIcons name="close" size={14} color={palette.tint} />
                </ScalePressable>
              </View>
            ) : (
              <ScalePressable
                pressedScale={0.95}
                activeOpacity={0.85}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                accessibilityRole="button"
                onPress={() => {
                  hapticSelection();
                  setMemberSheetQuery('');
                  setMemberSheetOpen(true);
                }}
                style={[
                  styles.memberFilterPill,
                  {
                    backgroundColor: palette.surfaceGlassStrong,
                    borderColor: palette.innerStroke,
                  },
                ]}
              >
                <Text
                  style={[styles.memberFilterBtnText, { color: palette.label }]}
                  numberOfLines={1}
                >
                  {t('全部成员')}
                </Text>
                <MaterialCommunityIcons
                  name="chevron-down"
                  size={15}
                  color={palette.labelSecondary}
                />
              </ScalePressable>
            )
          ) : null}
        </View>
      </View>

      {flips.length > 0 ? (
        <View style={styles.typeFilterRow}>
          {(
            [
              { key: 0 as const, label: t('全部'), count: memberScopedFlips.length, dot: '' },
              {
                key: 1 as const,
                label: t('文字'),
                count: flipStatsView.availableTypeStats.text,
                dot: palette.tint,
              },
              {
                key: 2 as const,
                label: t('语音'),
                count: flipStatsView.availableTypeStats.audio,
                dot: '#8B7CF6',
              },
              {
                key: 3 as const,
                label: t('视频'),
                count: flipStatsView.availableTypeStats.video,
                dot: palette.success,
              },
            ] as const
          ).map((opt) => {
            const active = typeFilter === opt.key;
            return (
              <ScalePressable
                key={String(opt.key)}
                pressedScale={0.95}
                hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => {
                  hapticSelection();
                  setTypeFilter(opt.key);
                }}
                style={[
                  styles.typeFilterChip,
                  {
                    backgroundColor: active ? palette.tint : palette.surfaceGlassStrong,
                    borderColor: active ? palette.tint : palette.innerStroke,
                  },
                ]}
              >
                {opt.dot ? (
                  <View
                    style={[
                      styles.typeFilterDot,
                      { backgroundColor: active ? palette.onTint : opt.dot },
                    ]}
                  />
                ) : null}
                <Text
                  style={[
                    styles.typeFilterText,
                    { color: active ? palette.onTint : palette.label },
                  ]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.82}
                >
                  {opt.label}
                </Text>
                <Text
                  style={[
                    styles.typeFilterCount,
                    { color: active ? palette.onTint : palette.labelSecondary },
                  ]}
                >
                  {opt.count}
                </Text>
              </ScalePressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );

  const flipRowKeyExtractor = useCallback((row: { key: string }) => row.key, []);

  const renderFlipRow = useCallback(
    ({ item }: { item: { type: 'header' | 'item'; key: string; title?: string; item?: any } }) => {
      if (item.type === 'header') {
        return (
          <Text style={[styles.monthGroup, { color: palette.labelTertiary }]}>{item.title}</Text>
        );
      }
      const flip = item.item as any;
      const parsed = parseAnswer(flip, t('语音回复'), t('视频回复'));
      const answer = parsed.text;
      const answerUrl = parsed.url;
      const flipAnswerType = Number(flip.answerType);
      const answerKey = answerUrl ? `${item.key}:${answerUrl}` : '';
      const isPlayingThisCard = Boolean(answerKey && playingAnswerKey === answerKey);
      const isAudioAnswer = flipAnswerType === 2;
      const isRefundedFlip = Number(flip.status) === 3 || Number(flip.status) === 4;
      const cardInnerW = Math.max(240, winWidth - 60);
      const inlineVideoHeight =
        !isAudioAnswer &&
        playingVideoAspect?.key === answerKey &&
        playingVideoAspect.w > 0 &&
        playingVideoAspect.h > 0
          ? Math.round(
              Math.min(
                440,
                Math.max(240, cardInnerW * (playingVideoAspect.h / playingVideoAspect.w)),
              ),
            )
          : 340;
      const ansDur = parsed.duration;
      const qTime = toMs(flip.qtime || flip.createTime || 0);
      const aTime = toMs(flip.answerTime || 0);
      const deadline = flipDeadline(qTime);
      const remaining = deadline - Date.now();
      const remainingDays = Math.max(0, Math.floor(remaining / 86400000));
      const remainingHours = Math.max(0, Math.floor((remaining % 86400000) / 3600000));
      const remainingMinutes = Math.max(0, Math.floor((remaining % 3600000) / 60000));
      const isPending = Number(flip.status) === 1 || Number(flip.status) === 5;
      const remainingStr =
        isPending && qTime
          ? remaining > 0
            ? t('剩{time}', {
                time: `${remainingDays > 0 ? t('{m}天', { m: remainingDays }) : ''}${remainingHours > 0 ? t('{m}小时', { m: remainingHours }) : ''}${t('{m}分', { m: remainingMinutes })}`,
              })
            : t('已过期')
          : '';
      const elapsed = aTime && qTime ? aTime - qTime : 0;
      const elapsedDays = Math.floor(elapsed / 86400000);
      const elapsedHours = Math.floor((elapsed % 86400000) / 3600000);
      const elapsedMinutes = Math.floor((elapsed % 3600000) / 60000);
      const elapsedStr =
        elapsed > 0
          ? t('耗时 {time}', {
              time: `${elapsedDays > 0 ? t('{m}天', { m: elapsedDays }) : ''}${elapsedHours > 0 ? t('{m}小时', { m: elapsedHours }) : ''}${t('{m}分', { m: elapsedMinutes })}`,
            })
          : '';
      const cardMemberName = memberName(flip, t('成员'));
      const cardMemberAvatar = resolveFlipMemberAvatar(cardMemberName, flip);
      const durText =
        ansDur > 0 ? `${Math.floor(ansDur / 60)}:${String(ansDur % 60).padStart(2, '0')}` : '';
      const isDark = palette.name === 'dark';
      const qText = questionText(flip);
      const qYear = qTime > 0 ? new Date(qTime).getFullYear() : 0;
      const isTextFlip = flipAnswerType === 1;
      const hasVoiceAnswer = Boolean(answerUrl && flipAnswerType === 2);
      const hasAnswer = hasVoiceAnswer || Boolean(answer);
      const aCountText =
        isTextFlip && answer ? formatFlipCountSummary(countFlipTextStats(answer), t) : '';
      const rawCopyAnswer = hasVoiceAnswer
        ? answer && answer !== t('语音回复') && answer !== '语音回复' && answer !== answerUrl
          ? answer
          : ''
        : flipAnswerType === 3 &&
            (answer === t('视频回复') || answer === '视频回复' || answer === answerUrl)
          ? ''
          : answer;
      const copyableAnswer = String(rawCopyAnswer || '').trim();
      const posterAnswerText =
        copyableAnswer ||
        (hasVoiceAnswer && answerUrl ? String(asrTranscripts[answerUrl]?.text || '').trim() : '');
      const openFlipPoster = () => {
        if (!posterAnswerText) return;
        hapticSelection();
        setPosterData({
          memberName: cardMemberName,
          memberAvatar: cardMemberAvatar || undefined,
          team: String(flip.starTeamName || flip.teamName || '').trim() || undefined,
          question: qText,
          answer: posterAnswerText,
          askerName:
            String(
              flip.userNickName ||
                flip.nickName ||
                flip.userName ||
                flip.nickname ||
                accountSummary?.name ||
                '',
            ).trim() || undefined,
          askTime: qCardTime || formatTimestamp(flip.qtime || flip.createTime),
          answerTime: replyCardTime || undefined,
          flipTypeLabel: t(answerTypeLabel(flip.answerType)),
        });
      };
      const answerCardStyle = [
        styles.qaAnswerCard,
        {
          backgroundColor: isDark ? 'rgba(255, 143, 168, 0.09)' : 'rgba(255, 111, 145, 0.055)',
          borderColor: isDark ? 'rgba(255, 143, 168, 0.22)' : 'rgba(255, 111, 145, 0.18)',
        },
      ];
      const qCardTime = formatCardDateTime(flip.qtime || flip.createTime);
      const replyCardTime = flip.answerTime
        ? formatCardDateTime(flip.answerTime, qYear || undefined)
        : '';
      return (
        <GlassSurface
          radius={radiiAlias.card}
          role="card"
          frostedOnly
          style={[
            styles.card,
            {
              backgroundColor: 'transparent',
              borderColor: palette.innerStroke,
              borderWidth: StyleSheet.hairlineWidth,
            },
          ]}
        >
          <View style={styles.cardTop}>
            <View style={styles.tagRow}>
              <View style={[styles.typeTag, { backgroundColor: palette.tintSoft }]}>
                <Text style={[styles.typeTagText, { color: palette.tint }]} numberOfLines={1}>
                  {t(answerTypeLabel(flip.answerType))}
                </Text>
              </View>
              <View style={[styles.privacyTag, { backgroundColor: palette.fill3 }]}>
                <Text
                  style={[styles.privacyTagText, { color: palette.labelSecondary }]}
                  numberOfLines={1}
                >
                  {t(privacyLabel(flip.type))}
                </Text>
              </View>

              {Number(flip.status) === 1 ? (
                <View style={[styles.statusBadge, { backgroundColor: palette.tintSoft }]}>
                  <Text style={[styles.statusBadgeText, { color: palette.tint }]} numberOfLines={1}>
                    {t(statusLabel(flip.status))}
                  </Text>
                </View>
              ) : Number(flip.status) === 2 ? (
                <>
                  <View style={[styles.statusBadge, { backgroundColor: 'rgba(52,199,89,0.14)' }]}>
                    <Text
                      style={[styles.statusBadgeText, { color: palette.success }]}
                      numberOfLines={1}
                    >
                      {t(statusLabel(flip.status))}
                    </Text>
                  </View>
                  {newReplyIds.has(extractAnsweredFlipId(flip)) ? (
                    <View
                      style={[styles.newReplyBadge, { backgroundColor: 'rgba(255,59,48,0.14)' }]}
                    >
                      <View style={[styles.newReplyDot, { backgroundColor: palette.danger }]} />
                      <Text
                        style={[styles.newReplyBadgeText, { color: palette.danger }]}
                        numberOfLines={1}
                      >
                        {t('新回复')}
                      </Text>
                    </View>
                  ) : null}
                </>
              ) : Number(flip.status) === 5 ? (
                <View style={[styles.statusBadge, { backgroundColor: 'rgba(24,144,255,0.14)' }]}>
                  <Text style={[styles.statusBadgeText, { color: '#1890ff' }]} numberOfLines={1}>
                    {t(statusLabel(flip.status))}
                  </Text>
                </View>
              ) : (
                <View
                  style={[
                    styles.statusBadge,
                    {
                      backgroundColor: isRefundedFlip ? 'rgba(255,59,48,0.12)' : palette.fill3,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.statusBadgeText,
                      {
                        color: isRefundedFlip ? palette.danger : palette.labelSecondary,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {t(statusLabel(flip.status))}
                  </Text>
                </View>
              )}
            </View>
            <Text style={[styles.cardDate, { color: palette.labelTertiary }]}>
              {qCardTime || formatTimestamp(flip.qtime || flip.createTime)}
            </Text>
          </View>

          <View style={styles.cardMemberRow}>
            <Pressable
              hitSlop={{ top: 6, bottom: 6, left: 4, right: 6 }}
              accessibilityRole="button"
              accessibilityLabel={cardMemberName}
              onPress={() => {
                const rawMid = extractFlipMemberId(flip);
                const short = cardMemberName.split('-').pop() || cardMemberName;
                const matched =
                  (rawMid
                    ? members.find(
                        (m) =>
                          String(m.id || '') === rawMid ||
                          String(m.userId || '') === rawMid ||
                          String(m.memberId || '') === rawMid,
                      )
                    : undefined) ||
                  members.find(
                    (m) =>
                      m.ownerName === cardMemberName ||
                      (m.ownerName.split('-').pop() || m.ownerName) === short,
                  );
                const targetId = rawMid || matched?.id || '';
                if (!targetId && !matched) return;
                navigation.navigate('ProfileScreen', {
                  memberId: targetId || undefined,
                  member: matched,
                  nonce: Date.now(),
                });
              }}
              style={({ pressed }) => [styles.cardMemberLeft, pressed && { opacity: 0.7 }]}
            >
              {cardMemberAvatar ? (
                <NetworkImage
                  source={{ uri: cardMemberAvatar }}
                  style={[
                    styles.cardMemberAvatar,
                    { backgroundColor: palette.fill2 },
                    hasAnswer && { borderWidth: 1.5, borderColor: palette.tintSoft },
                  ]}
                  fallbackIcon="account"
                  thumbnail={64}
                />
              ) : (
                <View
                  style={[
                    styles.cardMemberAvatar,
                    { backgroundColor: palette.fill2 },
                    hasAnswer && { borderWidth: 1.5, borderColor: palette.tintSoft },
                  ]}
                >
                  <MaterialCommunityIcons name="account" size={13} color={palette.labelTertiary} />
                </View>
              )}
              <Text style={[styles.memberName, { color: palette.label }]} numberOfLines={1}>
                {cardMemberName}
              </Text>
              {hasVoiceAnswer ? (
                <View style={[styles.qaAnswerBadge, { backgroundColor: palette.tintSoft }]}>
                  <Text style={[styles.qaBadgeText, { color: palette.tint }]}>{t('答')}</Text>
                </View>
              ) : null}
            </Pressable>
            {(() => {
              const qid = collectDirectFlipIds(flip)[0] || '';
              const opMode = qid ? getFlipOperationMode(flip.status) : null;
              const isWithdraw = opMode === 'withdraw';
              const isOperatingThis = Boolean(qid && operatingFlipId === qid);
              const opColor = isWithdraw ? palette.danger : palette.labelSecondary;
              return (
                <View style={styles.cardMemberRight}>
                  {hasVoiceAnswer && posterAnswerText ? (
                    <ScalePressable
                      style={styles.copyIconBtn}
                      pressedScale={0.88}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      accessibilityLabel={t('生成海报')}
                      onPress={openFlipPoster}
                    >
                      <MaterialCommunityIcons
                        name="card-text-outline"
                        size={15}
                        color={isDark ? '#F3B4C3' : '#B54865'}
                      />
                    </ScalePressable>
                  ) : null}
                  {hasVoiceAnswer && copyableAnswer ? (
                    <ScalePressable
                      style={styles.copyIconBtn}
                      pressedScale={0.88}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      accessibilityLabel={t('复制文字')}
                      onPress={() => copyText(copyableAnswer)}
                    >
                      <MaterialCommunityIcons
                        name="content-copy"
                        size={14}
                        color={isDark ? '#F3B4C3' : '#B54865'}
                      />
                    </ScalePressable>
                  ) : null}
                  {opMode ? (
                    <ScalePressable
                      style={[
                        styles.cardOpBtn,
                        {
                          backgroundColor: isWithdraw ? 'rgba(255,59,48,0.10)' : palette.fill3,
                          opacity: operatingFlipId && !isOperatingThis ? 0.5 : 1,
                        },
                      ]}
                      pressedScale={0.94}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                      disabled={Boolean(operatingFlipId)}
                      accessibilityRole="button"
                      accessibilityLabel={isWithdraw ? t('撤回') : t('删除')}
                      onPress={() => confirmOperateFlip(flip, answerKey)}
                    >
                      {isOperatingThis ? (
                        <ActivityIndicator size="small" color={opColor} />
                      ) : (
                        <Text style={[styles.cardOpBtnText, { color: opColor }]} numberOfLines={1}>
                          {isWithdraw ? t('撤回') : t('删除')}
                        </Text>
                      )}
                    </ScalePressable>
                  ) : null}
                </View>
              );
            })()}
          </View>

          {hasVoiceAnswer ? (
            <View style={styles.voiceFlipWrap}>
              {answer &&
              answer !== t('语音回复') &&
              answer !== '语音回复' &&
              answer !== answerUrl ? (
                <Text style={[styles.voiceFlipNote, { color: palette.label }]}>{answer}</Text>
              ) : null}
              <VoiceMessageBar
                url={answerUrl}
                duration={ansDur}
                fullWidth
                asrScene="flip"
                onBeforePlay={() => {
                  if (playingAnswerKeyRef.current) {
                    const pst = usePlayerStore.getState();
                    if (
                      pst.fullscreen &&
                      openedInlineUrlRef.current &&
                      pst.source?.url === openedInlineUrlRef.current
                    ) {
                      pst.setFullscreen(false);
                    }
                    openedInlineUrlRef.current = '';
                    setPlayingAnswerKey('');
                    setPlayingVideoAspect(null);
                  }
                }}
                onFallbackPlay={() => {
                  useVoicePlayerStore.getState().stop();
                  setPlayingAnswerKey((prev) => {
                    const next = prev === answerKey ? '' : answerKey;
                    openedInlineUrlRef.current = next ? answerUrl : '';
                    return next;
                  });
                  setPlayingVideoAspect(null);
                }}
                trailingAction={
                  <ScalePressable
                    style={[styles.answerDlBtn, { backgroundColor: palette.fill2 }]}
                    pressedScale={0.95}
                    hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    accessibilityLabel={t('下载')}
                    onPress={() => {
                      const flipTs =
                        aTime ||
                        qTime ||
                        flip.answerTime ||
                        flip.qtime ||
                        flip.createTime ||
                        undefined;
                      void enqueueDownload({
                        url: answerUrl,
                        type: 'voice',
                        name: buildMediaDownloadName({
                          date: flipTs,
                          nickname: cardMemberName,
                          kind: t('语音翻牌'),
                          snippet: qText,
                          fallbackPrefix: 'flip-voice',
                        }),
                        replayMeta: {
                          nickname: cardMemberName || undefined,
                          avatar: cardMemberAvatar || undefined,
                          startTime: flipTs,
                          durationSec: ansDur || undefined,
                        },
                      })
                        .then(() => showToast(t('已加入下载管理')))
                        .catch((e) => showToast(t('下载失败：{msg}', { msg: errorMessage(e) })));
                    }}
                  >
                    <MaterialCommunityIcons
                      name="download-outline"
                      size={16}
                      color={palette.labelSecondary}
                    />
                  </ScalePressable>
                }
              />
            </View>
          ) : answer ? (
            <View style={answerCardStyle}>
              <View style={[styles.qaAnswerAccent, { backgroundColor: palette.tint }]} />
              <View style={styles.qaAnswerHeader}>
                <View style={[styles.qaAnswerBadge, { backgroundColor: palette.tintSoft }]}>
                  <Text style={[styles.qaBadgeText, { color: palette.tint }]}>{t('答')}</Text>
                </View>
                {(isTextFlip && aCountText) || copyableAnswer ? (
                  <View style={styles.cardMemberRight}>
                    {isTextFlip && aCountText ? (
                      <Text
                        style={[styles.qaCountText, { color: isDark ? '#F3B4C3' : '#B54865' }]}
                        numberOfLines={1}
                      >
                        {aCountText}
                      </Text>
                    ) : null}
                    {copyableAnswer ? (
                      <>
                        <ScalePressable
                          style={styles.copyIconBtn}
                          pressedScale={0.88}
                          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                          accessibilityLabel={t('生成海报')}
                          onPress={openFlipPoster}
                        >
                          <MaterialCommunityIcons
                            name="card-text-outline"
                            size={15}
                            color={isDark ? '#F3B4C3' : '#B54865'}
                          />
                        </ScalePressable>
                        <ScalePressable
                          style={styles.copyIconBtn}
                          pressedScale={0.88}
                          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                          accessibilityLabel={t('复制文字')}
                          onPress={() => copyText(copyableAnswer)}
                        >
                          <MaterialCommunityIcons
                            name="content-copy"
                            size={14}
                            color={isDark ? '#F3B4C3' : '#B54865'}
                          />
                        </ScalePressable>
                      </>
                    ) : null}
                  </View>
                ) : null}
              </View>
              <View style={styles.answerRow}>
                <Text style={[styles.qaAnswerText, { color: palette.label }]}>{answer}</Text>

                {answerUrl && flipAnswerType === 3 ? (
                  <View style={styles.answerActions}>
                    <ScalePressable
                      style={[styles.answerPlayPill, { backgroundColor: palette.tintSoft }]}
                      onPress={() => {
                        hapticSelection();
                        const willPlay = playingAnswerKey !== answerKey;
                        if (willPlay) {
                          useVoicePlayerStore.getState().stop();
                          openedInlineUrlRef.current = answerUrl;
                          setPlayingVideoAspect(null);
                          setPlayingAnswerKey(answerKey);
                        } else {
                          openedInlineUrlRef.current = '';
                          setPlayingVideoAspect(null);
                          setPlayingAnswerKey('');
                        }
                      }}
                      pressedScale={0.95}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    >
                      <MaterialCommunityIcons
                        name={isPlayingThisCard ? 'chevron-up' : 'play'}
                        size={16}
                        color={palette.tint}
                      />
                      {durText ? (
                        <Text style={[styles.answerPlayText, { color: palette.tint }]}>
                          {durText}
                        </Text>
                      ) : null}
                    </ScalePressable>

                    <ScalePressable
                      style={[styles.answerDlBtn, { backgroundColor: palette.fill2 }]}
                      pressedScale={0.95}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                      onPress={() => {
                        const flipTs =
                          aTime ||
                          qTime ||
                          flip.answerTime ||
                          flip.qtime ||
                          flip.createTime ||
                          undefined;
                        void enqueueDownload({
                          url: answerUrl,
                          type: 'video',
                          name: buildMediaDownloadName({
                            date: flipTs,
                            nickname: cardMemberName,
                            kind: t('视频翻牌'),
                            snippet: qText,
                            fallbackPrefix: 'flip-video',
                          }),
                          replayMeta: {
                            nickname: cardMemberName || undefined,
                            avatar: cardMemberAvatar || undefined,
                            startTime: flipTs,
                            durationSec: ansDur || undefined,
                          },
                        })
                          .then(() => showToast(t('已加入下载管理')))
                          .catch((e) => showToast(t('下载失败：{msg}', { msg: errorMessage(e) })));
                      }}
                    >
                      <MaterialCommunityIcons
                        name="download"
                        size={15}
                        color={palette.labelSecondary}
                      />
                    </ScalePressable>
                  </View>
                ) : null}
              </View>
            </View>
          ) : null}

          {isPlayingThisCard && answerUrl ? (
            <View
              style={[styles.answerMediaCard, { height: isAudioAnswer ? 72 : inlineVideoHeight }]}
            >
              <PlayerScreen
                key={answerKey}
                inline
                source={{
                  kind: isAudioAnswer ? 'audio' : 'vod',
                  url: answerUrl,
                  headers: buildPocketHeaders(),
                }}
                meta={{ title: t('翻牌答案') }}
                features={{ kernelSwitch: true, rate: true }}
                onVideoSize={
                  !isAudioAnswer
                    ? (w, h) => {
                        if (w > 0 && h > 0) {
                          setPlayingVideoAspect((prev) =>
                            prev && prev.key === answerKey && prev.w === w && prev.h === h
                              ? prev
                              : { key: answerKey, w, h },
                          );
                        }
                      }
                    : undefined
                }
                onClose={() => {
                  openedInlineUrlRef.current = '';
                  setPlayingAnswerKey('');
                  setPlayingVideoAspect(null);
                }}
              />
              {!isAudioAnswer ? (
                <ScalePressable
                  style={styles.answerFullscreenBtn}
                  pressedScale={0.9}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  accessibilityLabel={t('全屏')}
                  onPress={() => {
                    hapticSelection();
                    usePlayerStore.getState().setFullscreen(true);
                  }}
                >
                  <MaterialCommunityIcons name="fullscreen" size={18} color="#fff" />
                </ScalePressable>
              ) : null}
            </View>
          ) : null}

          <View
            style={[
              styles.qaQuestionQuote,
              {
                backgroundColor: isDark ? 'rgba(255, 255, 255, 0.055)' : palette.fill3,
                marginTop: hasAnswer ? 9 : 0,
              },
            ]}
          >
            <View style={styles.qaQuoteHeader}>
              <View
                style={[
                  styles.qaQuestionBadge,
                  {
                    backgroundColor: isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(0, 0, 0, 0.06)',
                  },
                ]}
              >
                <Text style={[styles.qaQuestionBadgeText, { color: palette.labelTertiary }]}>
                  {t('问')}
                </Text>
              </View>
              {qText.trim() ? (
                <ScalePressable
                  style={styles.copyIconBtn}
                  pressedScale={0.88}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  accessibilityLabel={t('复制文字')}
                  onPress={() => copyText(qText)}
                >
                  <MaterialCommunityIcons
                    name="content-copy"
                    size={13}
                    color={palette.labelTertiary}
                  />
                </ScalePressable>
              ) : null}
            </View>
            <Text
              style={[
                styles.qaQuestionText,
                {
                  color: hasAnswer ? palette.labelSecondary : isDark ? '#D2D4DC' : '#353841',
                },
              ]}
            >
              {qText || t('未返回问题内容')}
            </Text>
          </View>

          {!hasAnswer ? (
            <View style={[styles.qaPendingStrip, { backgroundColor: palette.fill3 }]}>
              <MaterialCommunityIcons
                name={isRefundedFlip ? 'cash-refund' : 'timer-sand'}
                size={14}
                color={
                  isRefundedFlip
                    ? palette.danger
                    : Number(flip.status) === 1 || Number(flip.status) === 5
                      ? palette.tint
                      : palette.labelSecondary
                }
              />
              <Text
                style={[
                  styles.qaPendingText,
                  {
                    color: isRefundedFlip
                      ? palette.danger
                      : Number(flip.status) === 1 || Number(flip.status) === 5
                        ? palette.tint
                        : palette.labelSecondary,
                  },
                ]}
              >
                {t(statusLabel(flip.status))}
              </Text>
            </View>
          ) : null}

          <View style={[styles.cardFooter, { borderTopColor: palette.hairline }]}>
            <Text
              style={[
                styles.cardFooterText,
                styles.cardFooterLeft,
                { color: palette.labelTertiary },
              ]}
              numberOfLines={1}
              ellipsizeMode="tail"
            >
              {t('{cost} 鸡腿', { cost: flip.cost || 0 })}
              {elapsedStr ? ` · ${elapsedStr}` : ''}
            </Text>
            {replyCardTime ? (
              <Text
                style={[
                  styles.cardFooterText,
                  styles.cardFooterRight,
                  { color: palette.labelSecondary },
                ]}
                numberOfLines={1}
              >
                {t('回复于 {time}', { time: replyCardTime })}
              </Text>
            ) : remainingStr ? (
              <Text
                style={[
                  styles.cardFooterText,
                  styles.cardFooterRight,
                  { color: remaining > 0 ? palette.labelSecondary : palette.danger },
                ]}
                numberOfLines={1}
              >
                {remainingStr}
              </Text>
            ) : isRefundedFlip ? (
              <Text
                style={[
                  styles.cardFooterText,
                  styles.cardFooterRight,
                  { color: palette.labelTertiary },
                ]}
                numberOfLines={1}
              >
                {t('鸡腿已退回')}
              </Text>
            ) : null}
          </View>
        </GlassSurface>
      );
    },
    [
      accountSummary?.name,
      asrTranscripts,
      confirmOperateFlip,
      copyText,
      members,
      navigation,
      newReplyIds,
      operatingFlipId,
      palette,
      playingAnswerKey,
      playingVideoAspect,
      resolveFlipMemberAvatar,
      showToast,
      t,
      winWidth,
    ],
  );

  if (mode === 'send') {
    return (
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={pageStyle}
      >
        <ScreenHeader floating title={t('发送翻牌')} />
        <ScrollView
          style={pageStyle}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          contentContainerStyle={{
            paddingTop: headerOffset,
            paddingBottom:
              Platform.OS === 'android' && kbHeight > 0 ? kbHeight + 24 : listBottomInset,
          }}
        >
          <FadeInView duration={220} distance={5}>
            <GlassSurface
              radius={22}
              role="card"
              frostedOnly
              style={[
                styles.sendGroup,
                { backgroundColor: 'transparent', borderColor: palette.innerStroke },
              ]}
            >
              <View style={styles.groupRowTop}>
                <View style={[styles.groupIcon, { backgroundColor: palette.tintSoft }]}>
                  <MaterialCommunityIcons
                    name="account-heart-outline"
                    size={18}
                    color={palette.tint}
                  />
                </View>
                <Text style={[styles.groupLabel, { color: palette.label }]}>{t('选择成员')}</Text>
              </View>
              <MemberPicker
                compact
                showTeams
                collapsible
                quickMembers={quickMembers}
                quickSections={quickSections}
                selectedMember={selectedMember}
                onSelect={selectMemberForPrice}
              />
            </GlassSurface>

            <GlassSurface
              radius={22}
              role="card"
              frostedOnly
              style={[
                styles.sendGroup,
                { backgroundColor: 'transparent', borderColor: palette.innerStroke },
              ]}
            >
              <View style={styles.groupRowTop}>
                <View style={[styles.groupIcon, { backgroundColor: palette.tintSoft }]}>
                  <MaterialCommunityIcons
                    name="message-reply-outline"
                    size={18}
                    color={palette.tint}
                  />
                </View>
                <Text style={[styles.groupLabel, { color: palette.label }]}>{t('回复形式')}</Text>
              </View>
              <View style={styles.optionRow}>
                {prices.map((item) => {
                  const active = answerType === item.answerType;
                  return (
                    <Pill
                      key={String(item.answerType)}
                      label={t('{type}翻牌', { type: t(answerTypeLabel(item.answerType)) })}
                      selected={active}
                      onPress={() => {
                        hapticSelection();
                        if (!active) {
                          setAnswerType(item.answerType);
                          setCost(String(priceFor(item, privacyType) || ''));
                        }
                      }}
                      style={styles.optionPill}
                    />
                  );
                })}
              </View>
              {!prices.length ? (
                <Text style={[styles.hint, { color: palette.labelTertiary }]}>
                  {t('选择成员后显示可用的文字、语音、视频翻牌')}
                </Text>
              ) : null}
            </GlassSurface>

            <GlassSurface
              radius={22}
              role="card"
              frostedOnly
              style={[
                styles.sendGroup,
                { backgroundColor: 'transparent', borderColor: palette.innerStroke },
              ]}
            >
              <View style={styles.groupRowTop}>
                <View style={[styles.groupIcon, { backgroundColor: palette.tintSoft }]}>
                  <MaterialCommunityIcons name="eye-outline" size={18} color={palette.tint} />
                </View>
                <Text style={[styles.groupLabel, { color: palette.label }]}>{t('公开设置')}</Text>
              </View>
              <View style={styles.optionRow}>
                {PRIVACY_OPTIONS.map((item) => {
                  const itemCost = priceFor(selectedPrice, item.value);
                  const active = privacyType === item.value;
                  const disabled = !selectedPrice || itemCost <= 0;
                  return (
                    <Pill
                      key={item.value}
                      label={`${t(item.label)}${selectedPrice ? ` ${itemCost || t('未开放')}` : ''}`}
                      selected={!disabled && active}
                      onPress={
                        disabled
                          ? undefined
                          : () => {
                              hapticSelection();
                              if (!active) {
                                setPrivacyType(item.value);
                                setCost(String(itemCost));
                              }
                            }
                      }
                      style={[styles.optionPill, disabled && styles.optionDisabled]}
                    />
                  );
                })}
              </View>
            </GlassSurface>

            <GlassSurface
              radius={22}
              role="card"
              frostedOnly
              style={[
                styles.sendGroup,
                { backgroundColor: 'transparent', borderColor: palette.innerStroke },
              ]}
            >
              <View style={[styles.groupRowTop, styles.draftHeading]}>
                <View style={[styles.groupIcon, { backgroundColor: palette.tintSoft }]}>
                  <MaterialCommunityIcons name="pencil-outline" size={18} color={palette.tint} />
                </View>
                <Text style={[styles.groupLabel, { color: palette.label }]}>{t('翻牌内容')}</Text>
                {selectedMember &&
                draftRestoredMemberId === String(selectedMember.id) &&
                content.trim() ? (
                  <FadeInView duration={180} distance={3} style={styles.draftRowRight}>
                    <View style={[styles.draftBadge, { backgroundColor: palette.tintSoft }]}>
                      <Text style={[styles.draftBadgeText, { color: palette.tint }]}>
                        {t('已恢复草稿')}
                      </Text>
                    </View>
                    <ScalePressable
                      accessibilityRole="button"
                      style={styles.draftClearButton}
                      onPress={() => {
                        hapticSelection();
                        setContent('');
                        setDraftRestoredMemberId('');
                        const tok = String(tokenRef.current || '').trim();
                        if (tok && selectedMember?.id) {
                          const next = removeFlipDraft(draftsRef.current, selectedMember.id);
                          draftsRef.current = next;
                          void saveFlipDrafts(tok, next);
                        }
                      }}
                    >
                      <Text style={[styles.draftClearText, { color: palette.labelTertiary }]}>
                        {t('清空草稿')}
                      </Text>
                    </ScalePressable>
                  </FadeInView>
                ) : null}
              </View>
              <TextInput
                style={[styles.textArea, { backgroundColor: palette.fill2, color: palette.label }]}
                placeholder={t('输入你想提问的内容...')}
                placeholderTextColor={palette.labelTertiary}
                multiline
                value={content}
                onChangeText={setContent}
                maxLength={200}
                textAlignVertical="top"
              />
              <View style={styles.inputMetaRow}>
                <Text style={[styles.hint, { color: palette.labelTertiary }]}>
                  {t('{len}/200', { len: content.length })}
                </Text>
                {balance ? (
                  <Text style={[styles.balanceText, { color: palette.labelSecondary }]}>
                    {t('当前余额：{balance} 鸡腿', { balance })}
                  </Text>
                ) : null}
              </View>
              {minCost
                ? (() => {
                    const parsedSendCost =
                      parseInt(String(cost || '').replace(/[^0-9]/g, ''), 10) || 0;
                    const effectiveSendCost = Math.max(minCost, parsedSendCost || minCost);
                    const sendExtra = effectiveSendCost > minCost ? effectiveSendCost - minCost : 0;
                    const sendStep = minCost >= 100 ? 20 : 10;
                    const canDec = effectiveSendCost > minCost;
                    const boostColor = palette.name === 'dark' ? '#FFB340' : '#B45309';
                    const boostSoft =
                      palette.name === 'dark'
                        ? 'rgba(255, 179, 64, 0.16)'
                        : 'rgba(180, 83, 9, 0.10)';
                    const bumpSendCost = (delta: number) => {
                      hapticSelection();
                      const base = parsedSendCost > 0 ? Math.max(minCost, parsedSendCost) : minCost;
                      setCost(String(Math.min(999999, Math.max(minCost, base + delta))));
                    };
                    return (
                      <View style={styles.costBlock}>
                        <View style={[styles.costRow, { backgroundColor: palette.tintSoft }]}>
                          <View style={styles.costLabelGroup}>
                            <Text style={[styles.costLabel, { color: palette.tint }]}>
                              {t('鸡腿数')}
                            </Text>
                            {sendExtra > 0 ? (
                              <View style={[styles.costBoostPill, { backgroundColor: boostSoft }]}>
                                <Text style={[styles.costBoostText, { color: boostColor }]}>
                                  +{sendExtra}
                                </Text>
                              </View>
                            ) : null}
                          </View>
                          <View
                            style={[
                              styles.costStepper,
                              {
                                backgroundColor: palette.surfaceElevated,
                                borderColor: palette.innerStroke,
                              },
                            ]}
                          >
                            <ScalePressable
                              hitSlop={{ top: 7, bottom: 7, left: 4, right: 2 }}
                              pressedScale={0.9}
                              disabled={!canDec}
                              onPress={() => bumpSendCost(-sendStep)}
                              accessibilityRole="button"
                              accessibilityLabel={`-${sendStep}`}
                              style={[styles.costStepBtn, !canDec && styles.costStepBtnDim]}
                            >
                              <MaterialCommunityIcons
                                name="minus"
                                size={15}
                                color={canDec ? palette.label : palette.labelTertiary}
                              />
                            </ScalePressable>
                            <TextInput
                              style={[
                                styles.costInput,
                                { color: sendExtra > 0 ? boostColor : palette.label },
                              ]}
                              keyboardType="number-pad"
                              keyboardAppearance={palette.name}
                              inputAccessoryViewID={
                                Platform.OS === 'ios' ? IOS_KB_DONE_ID : undefined
                              }
                              value={cost}
                              onChangeText={(txt) =>
                                setCost(txt.replace(/[^0-9]/g, '').slice(0, 6))
                              }
                              onBlur={() => {
                                if (!parsedSendCost || parsedSendCost < minCost) {
                                  setCost(String(minCost));
                                }
                              }}
                              selectTextOnFocus
                              maxLength={6}
                              placeholder={t('最低 {min}', { min: minCost })}
                              placeholderTextColor={palette.labelTertiary}
                            />
                            <ScalePressable
                              hitSlop={{ top: 7, bottom: 7, left: 2, right: 4 }}
                              pressedScale={0.9}
                              onPress={() => bumpSendCost(sendStep)}
                              accessibilityRole="button"
                              accessibilityLabel={`+${sendStep}`}
                              style={styles.costStepBtn}
                            >
                              <MaterialCommunityIcons name="plus" size={15} color={palette.tint} />
                            </ScalePressable>
                          </View>
                          <ScalePressable
                            style={styles.rechargeBtn}
                            onPress={() => {
                              hapticSelection();
                              navigation.navigate('RechargeScreen');
                            }}
                            activeOpacity={0.7}
                            pressedScale={0.97}
                          >
                            <MaterialCommunityIcons
                              name="credit-card-outline"
                              size={16}
                              color={palette.tint}
                            />
                            <Text style={[styles.rechargeText, { color: palette.tint }]}>
                              {t('充值')}
                            </Text>
                          </ScalePressable>
                        </View>
                        <View style={styles.costQuickRow}>
                          {[10, 50, 100].map((delta) => (
                            <ScalePressable
                              key={delta}
                              hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
                              pressedScale={0.93}
                              onPress={() => bumpSendCost(delta)}
                              accessibilityRole="button"
                              accessibilityLabel={`+${delta}`}
                              style={[styles.costQuickChip, { backgroundColor: palette.fill2 }]}
                            >
                              <Text style={[styles.costQuickText, { color: palette.tint }]}>
                                +{delta}
                              </Text>
                            </ScalePressable>
                          ))}
                          {sendExtra > 0 ? (
                            <ScalePressable
                              hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
                              pressedScale={0.93}
                              onPress={() => {
                                hapticSelection();
                                setCost(String(minCost));
                              }}
                              accessibilityRole="button"
                              accessibilityLabel={t('恢复默认')}
                              style={[styles.costQuickChip, { backgroundColor: palette.fill2 }]}
                            >
                              <MaterialCommunityIcons
                                name="restore"
                                size={12}
                                color={palette.labelSecondary}
                              />
                              <Text
                                numberOfLines={1}
                                style={[styles.costQuickText, { color: palette.labelSecondary }]}
                              >
                                {t('恢复默认')}
                              </Text>
                            </ScalePressable>
                          ) : null}
                        </View>
                      </View>
                    );
                  })()
                : null}
              <Text style={[styles.costHint, { color: palette.labelTertiary }]}>
                {t('当前最低：{min} 鸡腿', { min: minCost || 0 })}
              </Text>
            </GlassSurface>

            <View style={styles.sendFooter}>
              <Button
                title={t('发送翻牌')}
                variant="filled"
                size="lg"
                onPress={sendFlip}
                disabled={sending || loading}
                loading={sending}
                fullWidth
              />
              {status ? (
                <Text
                  style={[
                    styles.statusText,
                    { color: statusError ? palette.danger : palette.tint },
                  ]}
                >
                  {status}
                </Text>
              ) : null}
            </View>
          </FadeInView>
        </ScrollView>
      </KeyboardAvoidingView>
    );
  }

  const isFlipInitialLoading = Boolean(p48Token) && loading && flips.length === 0;

  return (
    <View style={pageStyle}>
      <ScreenHeader
        title={t('翻牌统计')}
        right={
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            {Platform.OS === 'android' ? (
              <HeaderAction
                icon="bell-outline"
                label={t('实时提醒')}
                onPress={() => navigation.navigate('RealtimeNotifyScreen')}
              />
            ) : null}
            <HeaderAction
              label={t('发送翻牌')}
              onPress={() => navigation.push('FlipScreen', { mode: 'send' })}
            />
          </View>
        }
      />
      {status ? (
        <Text style={[styles.statusText, { color: statusError ? palette.danger : palette.tint }]}>
          {status}
        </Text>
      ) : null}
      {statusError ? (
        <View style={styles.retryWrap}>
          <Button
            title={t('重试')}
            variant="filled"
            size="sm"
            onPress={() => {
              pageRef.current = 1;
              nextOffsetRef.current = 0;
              void loadFlips(1, true);
            }}
          />
        </View>
      ) : null}
      <FadeInView
        key={`flip-list-${isFlipInitialLoading ? 'loading' : 'ready'}`}
        duration={220}
        distance={4}
        style={{ flex: 1 }}
      >
        <PerfFlatList
          data={flipRows}
          keyExtractor={flipRowKeyExtractor}
          ListHeaderComponent={statsHeader}

          contentContainerStyle={{ flexGrow: 1, paddingBottom: listBottomInset }}
          keyboardDismissMode="on-drag"
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={7}
          refreshing={refreshing}
          onRefresh={() => {
            void loadFlips(1, true);
          }}
          renderItem={renderFlipRow}
          onEndReached={() => {
            if (loadingRef.current || !hasMoreRef.current) return;
            const nextPage = pageRef.current + 1;

            void loadFlips(nextPage);
          }}
          onEndReachedThreshold={0.5}
          ListEmptyComponent={
            <View style={styles.listEmptyWrap}>
              {!useSettingsStore.getState().settings.p48Token ? (
                <LoginPrompt hint={t('查看翻牌记录需要登录')} />
              ) : loading && flips.length === 0 ? (
                <FadeInView duration={180} distance={4}>
                  <CenterSpinner />
                </FadeInView>
              ) : statusError ? (
                <ErrorState
                  title={t('加载失败')}
                  hint={status}
                  onAction={() => {
                    pageRef.current = 1;
                    nextOffsetRef.current = 0;
                    void loadFlips(1, true);
                  }}
                />
              ) : flips.length > 0 && (!!memberFilter || typeFilter > 0 || unansweredOnly) ? (
                <EmptyState
                  icon="filter-off-outline"
                  title={t('当前筛选暂无翻牌记录')}
                  hint={t('可切换翻牌类型或成员筛选')}
                  actionLabel={t('重置筛选')}
                  onAction={() => {
                    hapticSelection();
                    setMemberFilter('');
                    setTypeFilter(0);
                    setUnansweredOnly(false);
                  }}
                />
              ) : (
                <EmptyState
                  icon="card-text-outline"
                  title={t('暂无翻牌记录')}
                  hint={t('去发送翻牌查询历史记录')}
                />
              )}
            </View>
          }
        />
      </FadeInView>

      <AppleBottomSheet
        visible={memberSheetOpen}
        onClose={() => setMemberSheetOpen(false)}
        backdropColor="rgba(0,0,0,0.42)"
        radius={radii.sheet}
        sheetStyle={[
          styles.sheetPanel,
          {
            backgroundColor: palette.surface,
            borderColor: palette.hairline,
            paddingBottom: kbHeight > 0 ? kbHeight + 10 : Math.max(20, insets.bottom + 10),
          },
        ]}
      >
        <View style={styles.sheetHead}>
          <Text style={[styles.groupLabel, { color: palette.label }]}>{t('筛选成员')}</Text>
          <ScalePressable
            pressedScale={0.94}
            onPress={() => setMemberSheetOpen(false)}
            style={[styles.sheetCloseBtn, { backgroundColor: palette.fill2 }]}
          >
            <MaterialCommunityIcons name="close" size={18} color={palette.labelSecondary} />
          </ScalePressable>
        </View>
        <SearchBar
          value={memberSheetQuery}
          onChangeText={setMemberSheetQuery}
          placeholder={t('搜索成员...')}
          style={styles.sheetSearch}
        />
        <ScrollView
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          overScrollMode="always"
          style={styles.sheetList}
        >
          {sheetMemberRows.map((name) => {
            const isAll = name === '全部成员';
            const active = isAll ? !memberFilter : memberFilter === name;
            const count = isAll ? typeScopedFlips.length : flipMemberCounts.get(name) || 0;
            const memberCost = isAll
              ? flipStatsView.memberRank.reduce((acc, m) => acc + m.cost, 0)
              : flipStatsView.memberCostByName.get(name) || 0;
            const avatarUri = isAll ? '' : resolveFlipMemberAvatar(name);
            return (
              <ScalePressable
                key={name}
                pressedScale={0.98}
                activeOpacity={0.8}
                onPress={() => {
                  hapticSelection();
                  setMemberFilter(isAll ? '' : name);
                  setMemberSheetOpen(false);
                }}
                style={[
                  styles.sheetRow,
                  {
                    backgroundColor: active ? palette.tintSoft : 'transparent',
                    borderBottomColor: palette.hairline,
                  },
                ]}
              >
                {avatarUri ? (
                  <NetworkImage
                    source={{ uri: avatarUri }}
                    style={[styles.sheetAvatar, { backgroundColor: palette.fill2 }]}
                    fallbackIcon="account"
                    thumbnail={96}
                  />
                ) : (
                  <View style={[styles.sheetAvatar, { backgroundColor: palette.fill2 }]}>
                    <MaterialCommunityIcons
                      name={isAll ? 'account-group-outline' : 'account'}
                      size={16}
                      color={active ? palette.tint : palette.labelTertiary}
                    />
                  </View>
                )}
                <Text
                  style={[styles.sheetRowName, { color: active ? palette.tint : palette.label }]}
                  numberOfLines={1}
                >
                  {isAll ? t(name) : name}
                </Text>
                <Text style={[styles.sheetRowCount, { color: palette.labelTertiary }]}>
                  {t('{cost} 鸡腿 · {count} 次', { cost: memberCost, count })}
                </Text>
                {active ? (
                  <MaterialCommunityIcons name="check" size={18} color={palette.tint} />
                ) : null}
              </ScalePressable>
            );
          })}
        </ScrollView>
      </AppleBottomSheet>

      <FlipFunReportModal
        visible={funReportOpen}
        stats={flipFunStats}
        scopedMemberName={memberFilter || undefined}
        scopedMemberAvatar={activeMemberAvatar || undefined}
        loadedCount={flipStatsView.totalCount}
        hasMore={hasMore}
        loadingAll={loadingAllFlips}
        onLoadAll={handleLoadAllFlips}
        onClose={closeFunReport}
      />

      <FlipPosterModal
        visible={Boolean(posterData)}
        onClose={() => setPosterData(null)}
        data={posterData}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  retryWrap: { alignItems: 'center', marginTop: 6 },

  sendGroup: {
    padding: 14,
    marginHorizontal: 16,
    marginVertical: 6,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  groupRowTop: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  groupIcon: {
    width: 32,
    height: 32,
    borderRadius: 20,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
  },
  groupLabel: { fontSize: 15, fontFamily: fontFamily.system, fontWeight: '700' },
  optionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  optionPill: { marginBottom: 0 },
  optionDisabled: { opacity: 0.45 },
  textArea: {
    minHeight: 120,
    padding: 12,
    borderRadius: radiiAlias.input,
    borderCurve: 'continuous',
    fontSize: 14,
    fontFamily: fontFamily.system,
    lineHeight: 20,
  },
  inputMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 8,
  },
  costBlock: {
    marginTop: 12,
    gap: 8,
  },
  costRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    borderRadius: radiiAlias.input,
    borderCurve: 'continuous',
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  costLabelGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexShrink: 1,
    minWidth: 0,
  },
  costLabel: { fontSize: 13, fontFamily: fontFamily.system, fontWeight: '700' },
  costBoostPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  costBoostText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  costStepper: {
    height: 34,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 17,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 3,
  },
  costStepBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  costStepBtnDim: { opacity: 0.38 },
  costInput: {
    minWidth: 52,
    maxWidth: 84,
    paddingVertical: 4,
    paddingHorizontal: 4,
    textAlign: 'center',
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  costQuickRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  costQuickChip: {
    height: 28,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 10,
    borderRadius: 14,
    borderCurve: 'continuous',
  },
  costQuickText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  costHint: { marginTop: 8, fontSize: 12 },
  rechargeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 6,
    paddingHorizontal: 8,
    minHeight: 34,
  },
  rechargeText: { fontSize: 13, fontFamily: fontFamily.system, fontWeight: '700' },
  hint: { marginTop: 8, fontSize: 12 },
  balanceText: { fontSize: 13, fontWeight: '600' },
  sendFooter: { marginTop: 16, marginHorizontal: 16 },

  statsWrap: { paddingTop: 4, paddingBottom: 6 },
  statsOverviewCard: {
    padding: 14,
    marginHorizontal: 16,
    marginVertical: 5,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  statsMetricRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  statCell: { flex: 1, alignItems: 'center', paddingHorizontal: 4 },
  statDivider: { width: StyleSheet.hairlineWidth, height: 28 },
  statValue: {
    fontSize: 18,
    fontFamily: fontFamily.system,
    fontWeight: '900',
    fontVariant: ['tabular-nums'],
  },
  statLabel: { fontSize: 11, fontFamily: fontFamily.system, marginTop: 2 },
  distDivider: { height: StyleSheet.hairlineWidth, marginVertical: 12 },
  distSection: { gap: 8 },
  distTrack: {
    height: 8,
    borderRadius: 4,
    borderCurve: 'continuous',
    flexDirection: 'row',
    overflow: 'hidden',
    gap: 2,
  },
  distSegment: { height: '100%' },
  distLegendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  distLegendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  distDot: { width: 7, height: 7, borderRadius: 3.5, borderCurve: 'continuous' },
  distLegendLabel: { fontSize: 12, fontFamily: fontFamily.system },
  distLegendCount: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  funEntryDivider: { height: StyleSheet.hairlineWidth, marginTop: 12, marginBottom: 10 },
  funEntryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 2,
  },
  funEntryLeft: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  funEntryTitle: { fontSize: 13, fontFamily: fontFamily.system, fontWeight: '700' },
  funEntryRight: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  funEntrySub: { fontSize: 11, fontFamily: fontFamily.system },
  syncScopeBar: {
    marginTop: 10,
    borderRadius: 12,
    borderCurve: 'continuous',
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  syncScopeLeft: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 },
  syncScopeText: { fontSize: 11.5, fontFamily: fontFamily.system, flexShrink: 1 },
  syncScopeBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  syncScopeBtnText: { fontSize: 11.5, fontFamily: fontFamily.system, fontWeight: '700' },
  statsGroup: {
    padding: 14,
    marginHorizontal: 16,
    marginVertical: 5,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  rankHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  rankToggleText: { fontSize: 12, fontFamily: fontFamily.system, fontWeight: '700' },
  rankRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 8,
    paddingVertical: 7,
    borderRadius: 12,
    borderCurve: 'continuous',
  },
  rankNo: {
    minWidth: 16,
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '900',
    textAlign: 'center',
  },
  rankAvatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  rankBody: { flex: 1, minWidth: 0, gap: 4 },
  rankTopLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  rankName: { fontSize: 13, fontFamily: fontFamily.system, fontWeight: '600', flex: 1 },
  rankMetaText: { fontSize: 11, fontFamily: fontFamily.system, marginLeft: 8 },
  rankBarTrack: { height: 4, borderRadius: 2, borderCurve: 'continuous', overflow: 'hidden' },
  rankBarFill: { height: '100%', borderRadius: 2, borderCurve: 'continuous' },
  sectionHeaderRow: {
    flexDirection: 'row',
    flexWrap: 'nowrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 34,
    marginHorizontal: 16,
    marginTop: 10,
    marginBottom: 6,
  },
  typeFilterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'nowrap',
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 6,
  },
  typeFilterChip: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    height: 34,
    paddingHorizontal: 6,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  typeFilterDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    borderCurve: 'continuous',
  },
  typeFilterText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },
  typeFilterCount: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  sectionTitleText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    flex: 1,
    minWidth: 0,
  },
  sectionFilterActions: {
    flexDirection: 'row',
    flexWrap: 'nowrap',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  statusFilterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 30,
    paddingHorizontal: 10,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  memberFilterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 30,
    paddingHorizontal: 12,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  memberFilterActiveWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 30,
    maxWidth: 132,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  memberFilterPickPart: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 6,
    paddingRight: 6,
    height: '100%',
    flexShrink: 1,
  },
  filterBtnAvatar: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  memberFilterBtnText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    flexShrink: 1,
  },
  memberFilterClearBtn: {
    height: '100%',
    paddingLeft: 4,
    paddingRight: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetPanel: {
    maxHeight: '72%',
    borderTopLeftRadius: radii.sheet,
    borderTopRightRadius: radii.sheet,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingTop: 0,
  },
  sheetHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  sheetCloseBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetSearch: { marginHorizontal: 0, marginBottom: 8 },
  sheetList: { maxHeight: 400, flexShrink: 1, flexGrow: 0 },
  sheetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetAvatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  sheetRowName: { flex: 1, fontSize: 14, fontFamily: fontFamily.system, fontWeight: '600' },
  sheetRowCount: { fontSize: 12, fontFamily: fontFamily.system, fontWeight: '600' },
  listEmptyWrap: {
    minHeight: 220,
    justifyContent: 'center',
  },
  statusText: { margin: 12, textAlign: 'center', fontSize: 13, fontFamily: fontFamily.system },

  card: {
    padding: 14,
    marginHorizontal: 16,
    marginVertical: 4,
    borderRadius: radiiAlias.card,
    borderCurve: 'continuous',
  },
  cardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 8,
  },
  cardDate: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
    marginLeft: 8,
  },
  tagRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, flexWrap: 'wrap' },
  typeTag: {
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.xs,
    borderCurve: 'continuous',
  },
  typeTagText: { fontSize: 11, fontWeight: '700', includeFontPadding: false },
  privacyTag: {
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.xs,
    borderCurve: 'continuous',
  },
  privacyTagText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },
  statusBadge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.xs,
    borderCurve: 'continuous',
  },
  statusBadgeText: { fontSize: 11, fontWeight: '700', includeFontPadding: false },
  newReplyBadge: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: radii.xs,
    borderCurve: 'continuous',
  },
  newReplyDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    borderCurve: 'continuous',
  },
  newReplyBadgeText: { fontSize: 11, fontWeight: '700', includeFontPadding: false },
  cardMemberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 8,
  },
  cardMemberLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flex: 1,
    minWidth: 0,
  },
  cardMemberRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  cardOpBtn: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    minHeight: 22,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardOpBtnText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },
  copyIconBtn: {
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardMemberAvatar: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  memberName: { fontSize: 13.5, fontWeight: '700', flexShrink: 1 },
  qaAnswerBadge: {
    alignSelf: 'center',
    flexShrink: 0,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    borderCurve: 'continuous',
  },
  qaBadgeText: {
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    includeFontPadding: false,
  },
  qaCountText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
    textAlign: 'right',
  },
  qaAnswerCard: {
    position: 'relative',
    overflow: 'hidden',
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: 13,
    paddingRight: 11,
    paddingTop: 8,
    paddingBottom: 10,
  },
  qaAnswerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 6,
  },
  qaAnswerAccent: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 3,
  },
  qaAnswerText: { fontSize: 14.5, fontFamily: fontFamily.system, lineHeight: 22, flex: 1 },
  qaQuestionQuote: {
    borderRadius: 10,
    borderCurve: 'continuous',
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 4,
  },
  qaQuoteHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  qaQuestionBadge: {
    alignSelf: 'center',
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    borderRadius: 4,
    borderCurve: 'continuous',
  },
  qaQuestionBadgeText: {
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },
  qaQuestionText: { fontSize: 13, fontFamily: fontFamily.system, lineHeight: 19 },
  answerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  answerActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  answerPlayPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    height: 32,
    paddingHorizontal: 10,
    borderRadius: 16,
    borderCurve: 'continuous',
  },
  answerPlayText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },
  answerDlBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceFlipWrap: { gap: 6 },
  voiceFlipNote: { fontSize: 13.5, lineHeight: 20 },
  answerMediaCard: {
    marginTop: 8,
    width: '100%',
    borderRadius: 12,
    borderCurve: 'continuous',
    overflow: 'hidden',
    backgroundColor: '#000',
  },
  answerFullscreenBtn: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 30,
    height: 30,
    borderRadius: 15,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  qaPendingStrip: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 10,
    borderCurve: 'continuous',
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  qaPendingText: { fontSize: 12, fontFamily: fontFamily.system, fontWeight: '700' },
  cardFooter: {
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardFooterText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  cardFooterLeft: { flex: 1, minWidth: 0 },
  cardFooterRight: { flexShrink: 1, maxWidth: '52%', fontWeight: '600' },
  monthGroup: {
    fontSize: 13,
    fontWeight: '700',
    marginTop: 12,
    marginBottom: 2,
    paddingHorizontal: 16,
  },
  draftHeading: { flexWrap: 'wrap' },
  draftClearButton: {
    minHeight: Platform.OS === 'android' ? 48 : 44,
    minWidth: Platform.OS === 'android' ? 48 : 44,
    justifyContent: 'center',
    alignItems: 'center',
  },
  draftRowRight: {
    flexWrap: 'wrap',
    maxWidth: '100%',
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  draftBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  draftBadgeText: {
    fontSize: 10.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  draftClearText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
  },
});

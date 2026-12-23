import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  FlatList,
  GestureResponderEvent,
  Image,
  Linking,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import * as Sharing from 'expo-sharing';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { NetworkImage } from '../../components/NetworkImage';
import { DynamicPill, SlidingNumber } from '../../components/Motion';
import { AVATAR_THUMB_WIDTH } from '../../utils/imageThumb';
import { usePlayerStore } from '../store/playerStore';
import { isRtmpUrl } from '../resolve/streamResolver';
import { PlayerFeatures, PocketComment, PocketPlayerInfo } from '../types';
import { useI18n } from '../../i18n';
import { Palettes, usePalette, fontFamily } from '../../theme';
import { formatPlayTime } from './FullscreenManager';
import { useSafeAreaInsets } from '../../hooks/useSafeAreaInsets';
import { useKeyboardHeight } from '../../hooks/useKeyboardHeight';
import {
  DownloadItem,
  enqueueDownload,
  findDownloadByUrl,
  peekDownloadByUrl,
  resolvePlayableUri,
  subscribeDownloads,
} from '../../services/downloads';
import { pickDownloadableReplayUrls } from '../../utils/hlsParse';
import { fetchReplayDanmakuItems } from '../../services/replayDanmaku';
import { showDialog } from '../../components/AppDialog';
import { useSettingsStore, useUiStore } from '../../store';
import { saveSettings } from '../../services/settings';
import { errorMessage, pickText, unwrapList } from '../../utils/data';
import { logWarn } from '../../utils/runtimeLog';
import pocketApi from '../../api/pocket48';
import { clearGiftEffectQueue } from '../../services/giftEffect';
import { DanmakuFeedHeight, useDanmakuSettings } from '../../store/danmakuSettings';
import { replayDanmakuCount } from '../../utils/danmaku';
import { getLiveUserAvatar, normalizeLiveAvatar } from '../../services/liveAvatarCache';
import {
  captureVideoFrame,
  isVideoSnapshotAvailable,
  type SnapshotResult,
} from '../../native/VideoSnapshot';
import { IosAirPlayButton, isIosAirPlayAvailable } from '../../native/IosAirPlayButton';
import {
  buildDanmakuHeatmap,
  findDanmakuPeaks,
  searchReplayDanmaku,
} from '../../utils/danmakuHeatmap';

interface Props {
  pocket?: PocketPlayerInfo;
  features?: PlayerFeatures;
  extraActions?: Array<{
    key: string;
    icon: string;
    label: string;
    active?: boolean;
    onPress: () => void;
  }>;
  onClose?: () => void;

  inline?: boolean;

  onRetry?: () => void;

  barrageInput?: React.ReactNode;

  getCaptureViewTag?: () => number;

  onTrimAbLoop?: (startSec: number, endSec: number) => void;

  dockedVideoBottom?: number;

  topControlsSlot?: React.ReactNode;
}

const CONTROLS_HIDE_MS = 3500;

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 5];
const MAX_PLAYBACK_RATE = 5;

function clampPlaybackRate(rate: unknown): number {
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.min(MAX_PLAYBACK_RATE, Math.max(0.5, n));
}

const TINT = Palettes.dark.tint;
const ON_TINT = Palettes.dark.onTint;

function RankAvatar({ uri, overlap }: { uri: string; overlap: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [uri]);
  const style = [styles.pocketRankAvatar, overlap && { marginLeft: -9 }];
  return failed || !uri ? (
    <View style={[style, styles.pocketRankAvatarFallback]}>
      <MaterialCommunityIcons name="account" size={18} color="rgba(255,255,255,0.85)" />
    </View>
  ) : (
    <NetworkImage
      source={{ uri }}
      resizeMode="cover"
      thumbnail={AVATAR_THUMB_WIDTH}
      fallback={false}
      onError={() => setFailed(true)}
      style={style}
    />
  );
}

const CommentAvatar = React.memo(function CommentAvatar({
  uri,
  userId,
}: {
  uri?: string;
  userId?: string | number;
}) {
  const normalized = normalizeLiveAvatar(uri);
  const [failed, setFailed] = useState(false);
  const [resolved, setResolved] = useState('');
  const fallbackAttempted = useRef(false);
  useEffect(() => {
    fallbackAttempted.current = false;
    setFailed(false);
    setResolved('');
  }, [normalized, userId]);
  useEffect(() => {
    let active = true;
    const id = String(userId || '');
    if ((!normalized || failed) && !fallbackAttempted.current && /^\d+$/.test(id) && id !== '0') {
      fallbackAttempted.current = true;
      void getLiveUserAvatar(id, true).then((url) => {
        if (active && url && url !== normalized) {
          setResolved(url);
          setFailed(false);
        }
      });
    }
    return () => {
      active = false;
    };
  }, [normalized, userId, failed]);
  const url = resolved || normalized;
  return url && !failed ? (
    <NetworkImage
      source={{ uri: url }}
      thumbnail={AVATAR_THUMB_WIDTH}
      fallback={false}
      onError={() => setFailed(true)}
      style={styles.pocketCommentAvatar}
    />
  ) : (
    <View style={styles.pocketCommentAvatarFallback}>
      <MaterialCommunityIcons name="account" size={13} color="rgba(255,255,255,0.85)" />
    </View>
  );
});

const pocketCommentKeyExtractor = (item: PocketComment) => item.id;

function arePocketCommentArraysEquivalent(a: PocketComment[], b: PocketComment[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  if (a.length === 0) return true;
  const last = a.length - 1;
  const mid = a.length >> 1;
  return (
    a[0]?.id === b[0]?.id &&
    a[mid]?.id === b[mid]?.id &&
    a[last]?.id === b[last]?.id &&
    a[0]?.text === b[0]?.text &&
    a[last]?.text === b[last]?.text &&
    a[0]?.avatar === b[0]?.avatar &&
    a[last]?.avatar === b[last]?.avatar
  );
}

const PocketCommentRow = React.memo(function PocketCommentRow({
  item,
  fontSize,
  canPress,
  onPress,
}: {
  item: PocketComment;
  fontSize: number;
  canPress: boolean;
  onPress?: (comment: PocketComment) => void;
}) {
  const commentFontSize = Math.max(10, Math.min(15, fontSize - 3));
  const handlePress = useCallback(() => {
    onPress?.(item);
  }, [onPress, item]);
  return (
    <TouchableOpacity
      disabled={!canPress || (!item.userId && !item.nick)}
      onPress={handlePress}
      activeOpacity={0.8}
      style={[
        styles.pocketComment,
        (item.kind === 'member' || item.kind === 'superman') && styles.pocketCommentHighlight,
      ]}
    >
      <CommentAvatar uri={item.avatar} userId={item.userId} />
      {Number(item.level) > 0 && item.kind !== 'gift' && item.kind !== 'enter' ? (
        <View style={styles.pocketCommentLevel}>
          <Text allowFontScaling={false} style={styles.pocketCommentLevelText}>
            Lv.{Math.floor(Number(item.level))}
          </Text>
        </View>
      ) : null}
      <Text
        allowFontScaling={false}
        numberOfLines={2}
        ellipsizeMode="tail"
        style={[
          styles.pocketCommentText,
          {
            fontSize: commentFontSize,
            lineHeight: Math.round(commentFontSize * 1.35),
          },
        ]}
      >
        {item.nick && item.kind !== 'gift' && item.kind !== 'enter' ? `${item.nick}：` : ''}
        {item.text}
      </Text>
    </TouchableOpacity>
  );
});

const POCKET_FEED_HEIGHTS: Record<DanmakuFeedHeight, number> = {
  compact: 115,
  normal: 160,
  tall: 235,
};

type PocketCommentFeedProps = {
  comments: PocketComment[];
  hasCommentPress: boolean;
  onCommentPress?: (comment: PocketComment) => void;
  hideEnter: boolean;
  hideGift: boolean;
  feedHeight: DanmakuFeedHeight;
  topOverride?: number;
  fontSize: number;
  opacity: number;
  bottom: number;
  left: number;
  right: number;
};

const PocketCommentFeed = React.memo(
  function PocketCommentFeed({
    comments,
    hasCommentPress,
    onCommentPress,
    hideEnter,
    hideGift,
    feedHeight,
    topOverride,
    fontSize,
    opacity,
    bottom,
    left,
    right,
  }: PocketCommentFeedProps) {
    const visibleNewestFirst = useMemo(() => {
      const out: PocketComment[] = [];
      for (let i = comments.length - 1; i >= 0; i -= 1) {
        const item = comments[i];
        if (hideEnter && item.kind === 'enter') continue;
        if (hideGift && item.kind === 'gift') continue;
        out.push(item);
      }
      return out;
    }, [comments, hideEnter, hideGift]);

    const listRef = useRef<FlatList<PocketComment>>(null);
    const atBottomRef = useRef(true);
    const [atBottom, setAtBottom] = useState(true);
    const [userScrolledUp, setUserScrolledUp] = useState(false);
    const draggingRef = useRef(false);

    useEffect(() => {
      if (!visibleNewestFirst.length) {
        atBottomRef.current = true;
        setAtBottom(true);
        setUserScrolledUp(false);
      }
    }, [visibleNewestFirst.length]);

    const updateScrollStickiness = useCallback((e: any) => {
      const offsetY = Number(e?.nativeEvent?.contentOffset?.y) || 0;
      if (offsetY <= 24) {
        if (!atBottomRef.current) {
          atBottomRef.current = true;
          setAtBottom(true);
        }
        setUserScrolledUp(false);
      } else if (draggingRef.current && offsetY > 40) {
        if (atBottomRef.current) {
          atBottomRef.current = false;
          setAtBottom(false);
        }
        setUserScrolledUp(true);
      }
    }, []);

    const handleScrollBegin = useCallback(() => {
      draggingRef.current = true;
    }, []);

    const handleScrollEnd = useCallback((e: any) => {
      draggingRef.current = false;
      const offsetY = Number(e?.nativeEvent?.contentOffset?.y) || 0;
      if (offsetY <= 24) {
        atBottomRef.current = true;
        setAtBottom(true);
        setUserScrolledUp(false);
      } else {
        atBottomRef.current = false;
        setAtBottom(false);
        setUserScrolledUp(true);
      }
    }, []);

    const renderItem = useCallback(
      ({ item }: { item: PocketComment }) => (
        <PocketCommentRow
          item={item}
          fontSize={fontSize}
          canPress={hasCommentPress}
          onPress={onCommentPress}
        />
      ),
      [fontSize, hasCommentPress, onCommentPress],
    );

    const handleScrollToBottom = useCallback(() => {
      draggingRef.current = false;
      atBottomRef.current = true;
      setAtBottom(true);
      setUserScrolledUp(false);
      listRef.current?.scrollToOffset({ offset: 0, animated: true });
    }, []);

    return (
      <View
        style={[
          styles.pocketComments,
          { opacity, bottom, left, right },
          topOverride != null ? { top: topOverride } : null,
        ]}
        pointerEvents="box-none"
      >
        <FlatList
          ref={listRef}
          data={visibleNewestFirst}
          inverted
          keyExtractor={pocketCommentKeyExtractor}
          renderItem={renderItem}
          style={[
            styles.pocketHistoryList,
            topOverride != null
              ? { flex: 1, height: undefined }
              : { height: POCKET_FEED_HEIGHTS[feedHeight] ?? 160 },
          ]}
          contentContainerStyle={styles.pocketHistoryContent}
          removeClippedSubviews={false}
          initialNumToRender={16}
          maxToRenderPerBatch={16}
          windowSize={5}
          scrollEventThrottle={100}
          onScroll={updateScrollStickiness}
          onScrollBeginDrag={handleScrollBegin}
          onScrollEndDrag={handleScrollEnd}
          onMomentumScrollEnd={handleScrollEnd}
        />
        {!atBottom && userScrolledUp ? (
          <TouchableOpacity
            style={styles.pocketScrollBottom}
            onPress={handleScrollToBottom}
            activeOpacity={0.85}
            accessibilityLabel="回到底部"
          >
            <MaterialCommunityIcons name="chevron-down" size={20} color="#FFFFFF" />
          </TouchableOpacity>
        ) : null}
      </View>
    );
  },
  (prev, next) =>
    prev.hideEnter === next.hideEnter &&
    prev.hideGift === next.hideGift &&
    prev.feedHeight === next.feedHeight &&
    prev.topOverride === next.topOverride &&
    prev.fontSize === next.fontSize &&
    prev.opacity === next.opacity &&
    prev.bottom === next.bottom &&
    prev.left === next.left &&
    prev.right === next.right &&
    prev.hasCommentPress === next.hasCommentPress &&
    prev.onCommentPress === next.onCommentPress &&
    arePocketCommentArraysEquivalent(prev.comments, next.comments),
);

export function PlayerChrome({
  pocket,
  features = {},
  extraActions = [],
  onClose,
  inline = false,
  onRetry,
  barrageInput,
  getCaptureViewTag,
  onTrimAbLoop,
  dockedVideoBottom,
  topControlsSlot,
}: Props) {
  const { t } = useI18n();
  const palette = usePalette();
  const meta = usePlayerStore((s) => s.meta);
  const state = usePlayerStore((s) => s.state);
  const position = usePlayerStore((s) => s.position);
  const duration = usePlayerStore((s) => s.duration);
  const error = usePlayerStore((s) => s.error);
  const errorMeta = usePlayerStore((s) => s.errorMeta);
  const controlsVisible = usePlayerStore((s) => s.controlsVisible);
  const cleanScreen = usePlayerStore((s) => s.cleanScreen);
  const fullscreen = usePlayerStore((s) => s.fullscreen);
  const detectedLandscape = usePlayerStore((s) => s.detectedLandscape);
  const source = usePlayerStore((s) => s.source);
  const useWebKernel = usePlayerStore((s) => s.useWebKernel);
  const danmakuOn = usePlayerStore((s) => s.danmakuOn);
  const danmakuEnabled = useDanmakuSettings((s) => s.enabled);
  const danmakuOpacity = useDanmakuSettings((s) => s.opacity);
  const danmakuFontSize = useDanmakuSettings((s) => s.fontSize);
  const danmakuHideGift = useDanmakuSettings((s) => s.hideGift);
  const danmakuFeedHeight = useDanmakuSettings((s) => s.feedHeight);
  const hideEnter = usePlayerStore((s) => s.hideEnter);
  const hideEffects = usePlayerStore((s) => s.hideEffects);
  const rate = usePlayerStore((s) => s.rate);
  const rotateDeg = usePlayerStore((s) => s.rotateDeg);
  const mirrorMode = usePlayerStore((s) => s.mirrorMode);
  const abLoopStart = usePlayerStore((s) => s.abLoopStart);
  const abLoopEnd = usePlayerStore((s) => s.abLoopEnd);
  const [speedBoostRate, setSpeedBoostRate] = useState<number | null>(null);
  const speedBoostPrevRateRef = useRef<number | null>(null);
  const longPressHandledRef = useRef(false);
  const [moreVisible, setMoreVisible] = useState(false);
  const [rateSheetVisible, setRateSheetVisible] = useState(false);
  const [danmakuSearchVisible, setDanmakuSearchVisible] = useState(false);
  const [danmakuQuery, setDanmakuQuery] = useState('');
  const [snapshotPreview, setSnapshotPreview] = useState<SnapshotResult | null>(null);
  const snapshotBusyRef = useRef(false);
  const snapshotTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shutterAnim = useRef(new Animated.Value(0)).current;
  const [rankAvatars, setRankAvatars] = useState<string[]>([]);
  const [rankRefreshNonce, setRankRefreshNonce] = useState(0);
  const pocketRef = useRef(pocket);
  pocketRef.current = pocket;
  useEffect(() => {
    let active = true;
    setRankAvatars([]);
    const liveId = pocketRef.current?.liveId;
    if (liveId && pocketRef.current?.onRankPress) {
      pocketApi
        .getLiveRank(liveId)
        .then((res: any) => {
          const rows = unwrapList(res, [
            'content.rankList',
            'content.userRankList',
            'content.userRankingList',
            'content.contributionList',
            'content.list',
            'content.data',
            'content.data.list',
            'content.data.rankList',
            'data.rankList',
            'data.userRankList',
            'data.userRankingList',
            'data.contributionList',
            'data.list',
            'rankList',
            'userRankList',
            'userRankingList',
            'contributionList',
            'list',
          ]);
          const avatars = rows.slice(0, 3).map((row: any) => {
            const avatar = pickText(row, [
              'avatar',
              'userAvatar',
              'headImg',
              'picPath',
              'userInfo.avatar',
              'userInfo.userAvatar',
              'user.avatar',
              'user.userAvatar',
              'memberInfo.avatar',
            ]);
            return normalizeLiveAvatar(avatar);
          });
          if (active) setRankAvatars(avatars);
          rows.slice(0, 3).forEach((row: any, index: number) => {
            if (avatars[index]) return;
            const userId = pickText(row, [
              'userId',
              'uid',
              'id',
              'userInfo.userId',
              'user.userId',
              'memberInfo.userId',
            ]);
            if (!userId || !active) return;
            void getLiveUserAvatar(userId).then((url) => {
              if (active && url)
                setRankAvatars((prev) => prev.map((value, i) => (i === index ? url : value)));
            });
          });
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [pocket?.liveId, rankRefreshNonce]);
  const { width: screenW, height: screenH } = useWindowDimensions();

  const dockScale = Math.max(0.82, Math.min(1, screenH / 820));

  const insets = useSafeAreaInsets();

  const kbHeight = useKeyboardHeight();
  const kbLift = kbHeight > 0 ? kbHeight + 6 : 0;

  const kbVisibleRef = useRef(false);

  const showControlsRef = useRef<(() => void) | null>(null);
  const tapRef = useRef<{ t: number; side: 'l' | 'r' } | null>(null);
  const [seekFlash, setSeekFlash] = useState<number | null>(null);
  const seekFlashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const controlsOpacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    Animated.timing(controlsOpacity, {
      toValue: controlsVisible ? 1 : 0,
      duration: 220,
      useNativeDriver: true,
    }).start();
  }, [controlsVisible, controlsOpacity]);

  const progTrackRef = useRef<View>(null);
  const progW = useRef(0);
  const progX = useRef(0);
  const dragRatioRef = useRef<number | null>(null);

  const dragLockRef = useRef(false);

  const [dragRatio, setDragRatio] = useState<number | null>(null);

  const progCtl = useRef<{ down: (x: number) => void; move: (x: number) => void; up: () => void }>({
    down: () => {},
    move: () => {},
    up: () => {},
  });
  const progPan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e: GestureResponderEvent) => {
        try {
          dragLockRef.current = true;
          progCtl.current.down(e.nativeEvent.pageX);
        } catch (err) {
          logWarn(`[PlayerChrome] prog grant err ${String(err)}`, 'player.chrome');
        }
      },
      onPanResponderMove: (e: GestureResponderEvent) => {
        try {
          progCtl.current.move(e.nativeEvent.pageX);
        } catch (err) {
          logWarn(`[PlayerChrome] prog move err ${String(err)}`, 'player.chrome');
        }
      },
      onPanResponderRelease: () => {
        try {
          dragLockRef.current = false;
          progCtl.current.up();
        } catch (err) {
          logWarn(`[PlayerChrome] prog up err ${String(err)}`, 'player.chrome');
        }
      },
      onPanResponderTerminate: () => {
        try {
          dragLockRef.current = false;
          progCtl.current.up();
        } catch (err) {
          logWarn(`[PlayerChrome] prog terminate err ${String(err)}`, 'player.chrome');
        }
      },
    }),
  ).current;

  const showControls = useCallback(() => {
    usePlayerStore.getState().toggleControls(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      if (kbVisibleRef.current) {
        showControls();
        return;
      }

      if (dragLockRef.current) {
        showControls();
        return;
      }
      const s = usePlayerStore.getState();
      if (s.state === 'playing' && !(pocketRef.current && s.source?.kind === 'live'))
        s.toggleControls(false);
    }, CONTROLS_HIDE_MS);
  }, []);
  showControlsRef.current = showControls;

  useEffect(() => {
    if (kbHeight > 0) {
      kbVisibleRef.current = true;
      if (hideTimer.current) clearTimeout(hideTimer.current);
      usePlayerStore.getState().toggleControls(true);
    } else if (kbVisibleRef.current) {
      kbVisibleRef.current = false;
      showControlsRef.current?.();
    }
  }, [kbHeight]);

  useEffect(() => {
    showControls();
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);

      if (seekFlashTimer.current) clearTimeout(seekFlashTimer.current);
      if (tapTimer.current) clearTimeout(tapTimer.current);
      if (progRaf.current) cancelAnimationFrame(progRaf.current);
      if (speedBoostPrevRateRef.current != null) {
        usePlayerStore.getState().setRate(speedBoostPrevRateRef.current);
        speedBoostPrevRateRef.current = null;
        setSpeedBoostRate(null);
      }
      longPressHandledRef.current = false;
    };
  }, [showControls, source?.url]);

  const onVideoTap = useCallback(
    (side: 'l' | 'r') => {
      const now = Date.now();
      const prev = tapRef.current;
      if (prev && now - prev.t < 320 && prev.side === side) {
        tapRef.current = null;
        const s = usePlayerStore.getState();
        if (
          s.source?.kind !== 'live' &&
          s.duration > 0 &&
          (s.state === 'playing' || s.state === 'paused')
        ) {
          const delta = side === 'r' ? 10 : -10;
          const base = s.position;
          const target = Math.max(0, Math.min(s.duration - 0.3, base + delta));

          s.setPosition(target);
          s.setSeekTarget(target);
          setSeekFlash(delta);
          if (seekFlashTimer.current) clearTimeout(seekFlashTimer.current);
          seekFlashTimer.current = setTimeout(() => setSeekFlash(null), 900);
        }
        return;
      }
      tapRef.current = { t: now, side };
      if (tapTimer.current) clearTimeout(tapTimer.current);
      tapTimer.current = setTimeout(() => {
        if (tapRef.current && tapRef.current.t === now) {
          tapRef.current = null;
          showControls();
        }
      }, 320);
    },
    [showControls],
  );

  const showToast = useUiStore((s) => s.showToast);
  const downloadUrl = useMemo(() => {
    if (!source || source.kind === 'live' || source.kind === 'audio') return '';
    if (isRtmpUrl(String(source.url || ''))) return '';
    return pickDownloadableReplayUrls([source.url, ...(source.urls || [])])[0] || '';
  }, [source]);
  const downloadAvailable = !!downloadUrl;
  // 320dp 窄屏控制行放不下全部按钮：隐藏内联下载按钮（更多面板里仍有下载入口），
  // 并压缩其余 ctrlBtn，避免挤压/遮挡 pocket 行。
  const narrowChrome = screenW < 360;
  const showInlineDownload = downloadAvailable && !narrowChrome;
  const compactCtrlBtn = narrowChrome ? styles.ctrlBtnCompact : null;
  const [dlRecord, setDlRecord] = useState<DownloadItem | null>(() =>
    downloadUrl ? peekDownloadByUrl(downloadUrl) : null,
  );

  useEffect(() => {
    if (!downloadUrl) {
      setDlRecord(null);
      return;
    }
    let alive = true;
    setDlRecord(peekDownloadByUrl(downloadUrl));
    void findDownloadByUrl(downloadUrl)
      .then((found) => {
        if (alive) setDlRecord(found);
      })
      .catch(() => {});
    const unsub = subscribeDownloads((list) => {
      if (!alive) return;
      setDlRecord(list.find((entry) => entry.url === downloadUrl) || null);
    });
    return () => {
      alive = false;
      unsub();
    };
  }, [downloadUrl]);

  const startDownloadTask = useCallback(
    (targetUrl: string) => {
      const s = usePlayerStore.getState();
      const name = String(s.meta?.downloadName || s.meta?.title || '视频');
      const liveId = pocket?.liveId || s.source?.liveId;
      const preloadedDanmaku =
        pocket?.replayComments && pocket.replayComments.length > 0
          ? pocket.replayComments
          : undefined;
      showToast(t('已开始后台下载，可在「下载管理」查看进度'));
      enqueueDownload({
        url: targetUrl,
        type: 'replay',
        name,
        replayMeta: {
          liveId,
          title: s.meta?.title,
          nickname: pocket?.name,
          avatar: pocket?.avatar,
          cover: s.meta?.cover,
          startTime: pocket?.startTime,
          durationSec: pocket?.durationSec,
          danmakuUrl: pocket?.danmakuUrl,
          hostUserId: pocket?.hostUserId,
        },
        danmakuItems: preloadedDanmaku,
        resolveDanmaku:
          !preloadedDanmaku && (liveId || pocket?.danmakuUrl)
            ? () =>
                fetchReplayDanmakuItems({
                  liveId,
                  lrcUrl: pocket?.danmakuUrl,
                })
            : undefined,
      })
        .then((result) => {
          if (result?.status === 'done') {
            showToast(t('录播下载完成：{name}', { name: String(s.meta?.title || name) }));
          }
        })
        .catch((e: any) => {
          showToast(t('下载失败：{msg}', { msg: errorMessage(e) }));
        });
    },
    [pocket, showToast, t],
  );

  const runDownload = useCallback(async () => {
    const s = usePlayerStore.getState();
    const u =
      downloadUrl ||
      (s.source
        ? pickDownloadableReplayUrls([s.source.url, ...(s.source.urls || [])])[0] || ''
        : '');
    if (!u) {
      showToast(t('该流暂不支持直接下载'));
      return;
    }
    const existing = await findDownloadByUrl(u).catch(() => dlRecord);
    if (existing?.status === 'downloading' || existing?.status === 'queued') {
      const pct = Math.round((existing.progress || 0) * 100);
      showToast(t('正在后台下载录播（{pct}%），可在下载管理查看', { pct }));
      showControls();
      return;
    }
    if (existing?.status === 'done') {
      const playable = await resolvePlayableUri(u).catch(() => null);
      if (playable) {
        showDialog(t('录播已下载'), t('该录播已保存在本地与系统下载目录，是否重新下载？'), [
          { text: t('取消'), style: 'cancel' },
          { text: t('重新下载'), onPress: () => startDownloadTask(u) },
        ]);
        showControls();
        return;
      }
    }
    startDownloadTask(u);
    showControls();
  }, [dlRecord, downloadUrl, showControls, showToast, startDownloadTask, t]);

  const dlActive = dlRecord?.status === 'downloading' || dlRecord?.status === 'queued';
  const dlDone = dlRecord?.status === 'done';
  const dlPercent = dlActive ? Math.round((dlRecord?.progress || 0) * 100) : 0;

  const moreActions = useMemo(() => {
    const actions = pocket
      ? extraActions.filter(
          (action) => action.key !== 'gift' && !(action.key === 'rank' && pocket.onRankPress),
        )
      : extraActions;
    if (!downloadAvailable) return actions;
    return [
      {
        key: 'download',
        icon: dlDone ? 'check-circle-outline' : dlActive ? 'progress-download' : 'download',
        label: dlActive ? `${dlPercent}%` : dlDone ? t('已下载') : t('下载'),
        active: dlActive || dlDone,
        onPress: runDownload,
      } as any,
      ...actions,
    ];
  }, [dlActive, dlDone, dlPercent, downloadAvailable, extraActions, runDownload, t, pocket]);

  const progRaf = useRef(0);
  const pendingRatio = useRef(0);
  const replayItems = pocket?.replayComments;
  // Freeze the history feed during a drag/double-tap seek and coalesce the post-seek settle,
  // while keeping normal playback updates immediate and resetting immediately on source change.
  const replaySourceKey = source?.liveId || source?.url || '';
  const [replayFeedPosition, setReplayFeedPosition] = useState(position);
  const replayWasFrozenRef = useRef(false);
  const replaySourceKeyRef = useRef(replaySourceKey);
  const replayItemsRef = useRef(replayItems);
  const replayFeedFrozen = seekFlash != null || dragRatio != null;
  useEffect(() => {
    const sourceChanged =
      replaySourceKeyRef.current !== replaySourceKey || replayItemsRef.current !== replayItems;
    if (sourceChanged) {
      replaySourceKeyRef.current = replaySourceKey;
      replayItemsRef.current = replayItems;
      replayWasFrozenRef.current = false;
      setReplayFeedPosition(position);
      return;
    }
    if (replayFeedFrozen) {
      replayWasFrozenRef.current = true;
      return;
    }
    if (replayWasFrozenRef.current) {
      const timer = setTimeout(() => {
        replayWasFrozenRef.current = false;
        setReplayFeedPosition(position);
      }, 120);
      return () => clearTimeout(timer);
    }
    setReplayFeedPosition(position);
  }, [position, replayFeedFrozen, replaySourceKey, replayItems]);
  const replayCount = replayItems ? replayDanmakuCount(replayItems, replayFeedPosition) : 0;

  const replayComments = useMemo(() => {
    if (!replayItems) return undefined;
    const start = Math.max(0, replayCount - 200);
    return replayItems.slice(start, replayCount).map((item, index) => ({
      // Use the absolute source index in the key. The old key used the index inside the
      // sliding 200-comment window, so every new comment re-keyed all 200 rows and made
      // the replay danmaku feed visibly flash/twitch (especially while seeking).
      id: `${start + index}-${item.time}-${item.userId || item.nick || ''}`,
      text: item.text,
      nick: item.nick,
      userId: item.userId,
      avatar: item.avatar,
      level: item.level,
    }));
  }, [replayItems, replayCount]);

  useEffect(() => {
    setDanmakuSearchVisible(false);
    setDanmakuQuery('');
  }, [replaySourceKey]);

  const heatmap = useMemo(
    () => buildDanmakuHeatmap(replayItems, duration, 48),
    [replayItems, duration],
  );
  const heatmapPeaks = useMemo(() => findDanmakuPeaks(heatmap, 5, 0.45), [heatmap]);
  const peakBucketSet = useMemo(
    () => new Set(heatmapPeaks.map((p) => p.bucketIndex)),
    [heatmapPeaks],
  );
  const heatmapStrip = useMemo(() => {
    if (heatmap.maxCount <= 0) return null;
    return (
      <View pointerEvents="none" style={styles.heatmapStrip}>
        {heatmap.buckets.map((count, idx) => {
          const ratio = count / heatmap.maxCount;
          const h = count > 0 ? Math.max(2, Math.round(ratio * 13)) : 0;
          const isPeak = peakBucketSet.has(idx);
          return (
            <View key={idx} style={styles.heatmapCol}>
              {h > 0 ? (
                <View
                  style={[
                    styles.heatmapBar,
                    {
                      height: h,
                      backgroundColor: isPeak ? TINT : 'rgba(255,255,255,0.42)',
                    },
                  ]}
                />
              ) : null}
            </View>
          );
        })}
      </View>
    );
  }, [heatmap, peakBucketSet]);
  const danmakuSearchResults = useMemo(
    () => searchReplayDanmaku(replayItems, danmakuQuery, 80),
    [replayItems, danmakuQuery],
  );

  const onCommentPressRef = useRef(pocket?.onCommentPress);
  onCommentPressRef.current = pocket?.onCommentPress;
  const handlePocketCommentPress = useCallback((comment: PocketComment) => {
    onCommentPressRef.current?.(comment);
  }, []);

  useEffect(() => {
    return () => {
      if (snapshotTimerRef.current) clearTimeout(snapshotTimerRef.current);
    };
  }, []);

  if (!source) return null;

  const playing = state === 'playing';

  const _u = String((source && source.url) || '').toLowerCase();
  const isLive =
    source.kind === 'live' || (source.kind !== 'vod' && (isRtmpUrl(_u) || _u.includes('.flv')));
  const canCleanSnapshot =
    isVideoSnapshotAvailable && source.kind !== 'audio' && !source.audioOnly && !useWebKernel;

  const runCleanSnapshot = () => {
    if (!canCleanSnapshot || snapshotBusyRef.current) return;
    snapshotBusyRef.current = true;
    const tag = getCaptureViewTag ? getCaptureViewTag() : 0;
    const hint = meta?.downloadName || meta?.title || pocket?.name || 'yaya_shot';
    shutterAnim.setValue(0.85);
    Animated.timing(shutterAnim, {
      toValue: 0,
      duration: 220,
      useNativeDriver: true,
    }).start();
    void captureVideoFrame(tag, hint)
      .then((res) => {
        setSnapshotPreview(res);
        if (snapshotTimerRef.current) clearTimeout(snapshotTimerRef.current);
        snapshotTimerRef.current = setTimeout(() => {
          setSnapshotPreview(null);
        }, 4200);
        showToast(t('已保存纯净截图到相册'));
      })
      .catch((err) => {
        showToast(t('截图失败：{msg}', { msg: errorMessage(err) }));
      })
      .finally(() => {
        snapshotBusyRef.current = false;
      });
  };

  const cardMode = inline && !fullscreen;
  const progRatio = duration > 0 ? Math.max(0, Math.min(1, position / duration)) : 0;

  const shownRatio = dragRatio != null ? dragRatio : progRatio;
  const shownPos = dragRatio != null && duration > 0 ? dragRatio * duration : position;
  let pocketComments = pocket?.comments || [];
  if (replayComments) pocketComments = replayComments;

  const handleToggleAbLoop = () => {
    const st = usePlayerStore.getState();
    if (abLoopStart == null) {
      st.setAbLoopStart(shownPos);
      showToast(t('已设 A 点 {time}', { time: formatPlayTime(shownPos) }));
      return;
    }
    if (abLoopEnd == null) {
      const a = Math.min(abLoopStart, shownPos);
      const b = Math.max(abLoopStart, shownPos);
      if (b - a < 0.5) {
        showToast(t('B 点需与 A 点间隔至少 0.5 秒'));
        return;
      }
      st.setAbLoopStart(a);
      st.setAbLoopEnd(b);
      st.setSeekTarget(a);
      showToast(t('A-B 循环：{a} ~ {b}', { a: formatPlayTime(a), b: formatPlayTime(b) }));
      return;
    }
    st.clearAbLoop();
    showToast(t('已取消 A-B 循环'));
  };

  const togglePlay = () => {
    const s = usePlayerStore.getState();
    if (s.state === 'playing') s.setState('paused');
    else if (s.state === 'paused' || s.state === 'error') s.setState('playing');
    showControls();
  };

  const toggleFullscreen = () => {
    usePlayerStore.getState().setFullscreen(!fullscreen);
    showControls();
  };

  const pickRate = (r: number) => {
    const nextRate = clampPlaybackRate(r);
    const st = usePlayerStore.getState();
    st.setRate(nextRate);
    if (st.source?.kind === 'vod') {
      useSettingsStore.getState().setSettings({ yaya_vod_playback_rate: nextRate });
      void saveSettings({ yaya_vod_playback_rate: nextRate }).catch(() => {});
    }
    setRateSheetVisible(false);
    showControls();
  };

  const toggleDanmaku = () => {
    if (pocket && !danmakuEnabled) {
      useDanmakuSettings.getState().set({ enabled: true });
      if (!danmakuOn) usePlayerStore.getState().toggleDanmaku();
    } else {
      usePlayerStore.getState().toggleDanmaku();
    }
    showControls();
  };

  const seekTo = (t: number) => {
    if (isLive) return;
    const s = usePlayerStore.getState();
    s.setPosition(t);

    s.setSeekTarget(t);
    showControls();
  };

  const ratioFromX = (pageX: number): number | null => {
    if (!progW.current || progW.current < 2) return null;
    return Math.max(0, Math.min(1, (pageX - progX.current) / progW.current));
  };
  const onProgDown = (pageX: number) => {
    const st = usePlayerStore.getState();
    if (st.source?.kind === 'live' || st.duration <= 0) return;
    if (st.state !== 'playing' && st.state !== 'paused') return;
    const r = ratioFromX(pageX);
    if (r == null) return;
    if (progRaf.current) {
      cancelAnimationFrame(progRaf.current);
      progRaf.current = 0;
    }
    dragRatioRef.current = r;
    setDragRatio(r);
  };

  const onProgMove = (pageX: number) => {
    if (dragRatioRef.current == null) return;
    const r = ratioFromX(pageX);
    if (r == null) return;
    pendingRatio.current = r;
    if (progRaf.current) return;
    progRaf.current = requestAnimationFrame(() => {
      progRaf.current = 0;
      const nr = pendingRatio.current;
      const base = dragRatioRef.current;
      if (base != null && Math.abs(nr - base) < 0.004) return;
      dragRatioRef.current = nr;
      setDragRatio(nr);
    });
  };
  const onProgUp = () => {
    if (progRaf.current) {
      cancelAnimationFrame(progRaf.current);
      progRaf.current = 0;
    }
    const r = dragRatioRef.current;
    dragRatioRef.current = null;
    setDragRatio(null);
    if (r != null) {
      const st = usePlayerStore.getState();
      if (st.duration > 0 && (st.state === 'playing' || st.state === 'paused'))
        seekTo(r * st.duration);
    }
  };

  progCtl.current = { down: onProgDown, move: onProgMove, up: onProgUp };

  if (pocket && cleanScreen) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('退出清屏')}
        style={StyleSheet.absoluteFill}
        onPress={() => {
          usePlayerStore.getState().setCleanScreen(false);
          showControls();
        }}
      />
    );
  }

  return (
    <>
      {pocket && (!inline || fullscreen) ? (
        <Animated.View
          style={[
            styles.pocketTop,
            {
              opacity: controlsOpacity,
              top: insets.top + 4,
              left: Math.max(10, insets.left),
              right: Math.max(10, insets.right),
            },
          ]}
          pointerEvents={controlsVisible ? 'box-none' : 'none'}
        >
          <TouchableOpacity
            activeOpacity={pocket.onHostPress ? 0.78 : 1}
            disabled={!pocket.onHostPress}
            onPress={pocket.onHostPress}
            accessibilityRole={pocket.onHostPress ? 'button' : undefined}
            accessibilityLabel={pocket.onHostPress ? pocket.name || meta.title : undefined}
            style={styles.pocketIdentity}
          >
            {pocket.avatar ? (
              <NetworkImage
                source={{ uri: pocket.avatar }}
                thumbnail={AVATAR_THUMB_WIDTH}
                fallbackIcon="account"
                style={styles.pocketAvatar}
              />
            ) : (
              <View style={styles.pocketAvatarFallback}>
                <MaterialCommunityIcons name="account" size={18} color="#fff" />
              </View>
            )}
            <Text
              allowFontScaling={false}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
              style={styles.pocketName}
              numberOfLines={1}
            >
              {pocket.name || meta.title}
            </Text>
            {pocket.onHostPress ? (
              <MaterialCommunityIcons
                name="chevron-right"
                size={15}
                color="rgba(255,255,255,0.78)"
                style={{ marginLeft: 1, marginRight: -2 }}
              />
            ) : null}
          </TouchableOpacity>
          <View style={{ flex: 1 }} />
          {pocket.audience ? (
            <DynamicPill style={styles.pocketAudience}>
              <MaterialCommunityIcons name="account-group-outline" size={16} color="#fff" />
              <SlidingNumber
                value={pocket.audience}
                allowFontScaling={false}
                style={styles.pocketAudienceText}
              />
            </DynamicPill>
          ) : null}
          {pocket.onRankPress ? (
            <TouchableOpacity
              accessibilityLabel={t('贡献榜')}
              onPress={() => {
                setRankRefreshNonce((n) => n + 1);
                pocket.onRankPress?.();
              }}
              style={styles.pocketRank}
            >
              {(pocket.rankAvatars?.length ? pocket.rankAvatars : rankAvatars).some(Boolean) ? (
                (pocket.rankAvatars?.length ? pocket.rankAvatars : rankAvatars)
                  .filter(Boolean)
                  .map((avatar, index) => (
                    <RankAvatar
                      key={`${avatar}-${index}`}
                      uri={normalizeLiveAvatar(avatar)}
                      overlap={index > 0}
                    />
                  ))
              ) : (
                <View style={styles.pocketRankFallback}>
                  <MaterialCommunityIcons name="trophy-outline" size={20} color="#fff" />
                </View>
              )}
            </TouchableOpacity>
          ) : null}
          {Platform.OS === 'ios' && isIosAirPlayAvailable ? (
            <View style={styles.topAirPlayBtn}>
              <IosAirPlayButton
                prioritizesVideoDevices
                tintColorHex="#FFFFFF"
                activeTintColorHex="#FF5E99"
                style={{ width: 28, height: 28 }}
              />
            </View>
          ) : null}
          <TouchableOpacity
            accessibilityLabel={t('关闭')}
            style={[styles.pocketCircle, styles.pocketClose]}
            onPress={() => {
              if (inline && fullscreen) usePlayerStore.getState().setFullscreen(false);
              else {
                if (fullscreen) usePlayerStore.getState().setFullscreen(false);
                if (onClose) onClose();
                else usePlayerStore.getState().close();
              }
            }}
          >
            <MaterialCommunityIcons name="close" size={20} color="#fff" />
          </TouchableOpacity>
        </Animated.View>
      ) : !inline || fullscreen ? (
        <Animated.View
          style={[
            styles.topWrap,
            {
              opacity: controlsOpacity,
              paddingTop: insets.top + 6,
              paddingLeft: Math.max(10, insets.left),
              paddingRight: Math.max(10, insets.right),
            },
          ]}
          pointerEvents={controlsVisible ? 'auto' : 'none'}
        >
          <LinearGradient
            colors={['rgba(0,0,0,0.55)', 'rgba(0,0,0,0)']}
            style={StyleSheet.absoluteFill}
          />
          <TouchableOpacity
            style={styles.topBtn}
            onPress={() => {
              if (inline && fullscreen) usePlayerStore.getState().setFullscreen(false);
              else {
                if (fullscreen) usePlayerStore.getState().setFullscreen(false);
                if (onClose) onClose();
                else usePlayerStore.getState().close();
              }
            }}
          >
            <MaterialCommunityIcons
              name={inline ? 'chevron-down' : 'chevron-down'}
              size={24}
              color="#fff"
            />
          </TouchableOpacity>
          <View style={styles.titleWrap}>
            <Text style={styles.titleText} numberOfLines={1}>
              {meta.title}
            </Text>
          </View>
          {Platform.OS === 'ios' && isIosAirPlayAvailable ? (
            <View style={styles.topAirPlayBtn}>
              <IosAirPlayButton
                prioritizesVideoDevices
                tintColorHex="#FFFFFF"
                activeTintColorHex="#FF5E99"
                style={{ width: 28, height: 28 }}
              />
            </View>
          ) : null}
          <TouchableOpacity style={styles.topBtn} onPress={() => setMoreVisible(true)}>
            <MaterialCommunityIcons name="dots-horizontal" size={22} color="#fff" />
          </TouchableOpacity>
        </Animated.View>
      ) : null}

      {error
        ? (() => {
            const canSwitchKernel =
              (errorMeta ? errorMeta.allowWebFallback : true) &&
              features.kernelSwitch &&
              (!isRtmpUrl(source.url) || useWebKernel);
            const terminal = !!errorMeta?.terminal;
            return (
              <View style={styles.errorWrap} pointerEvents="box-none" accessibilityRole="alert">
                <View
                  style={[
                    styles.errorIconBadge,
                    {
                      backgroundColor: terminal
                        ? Palettes.dark.warningSoft
                        : Palettes.dark.dangerSoft,
                    },
                  ]}
                >
                  <MaterialCommunityIcons
                    name={terminal ? 'cloud-off-outline' : 'alert-circle-outline'}
                    size={24}
                    color={terminal ? Palettes.dark.warning : Palettes.dark.danger}
                  />
                </View>
                <Text style={styles.errorTitle} numberOfLines={2}>
                  {errorMeta?.title || t('视频播放失败')}
                </Text>
                <Text style={styles.errorText} numberOfLines={4}>
                  {errorMeta?.detail || error}
                </Text>
                <View style={styles.errorActionRow}>
                  <TouchableOpacity
                    style={styles.errorBtn}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                    accessibilityLabel={t('重试')}
                    onPress={() => {
                      if (onRetry) onRetry();
                      else usePlayerStore.getState().requestKernelRebuild();
                      showControls();
                    }}
                  >
                    <Text style={styles.errorBtnText}>{t('重试')}</Text>
                  </TouchableOpacity>
                  {canSwitchKernel ? (
                    <TouchableOpacity
                      style={styles.errorAltBtn}
                      activeOpacity={0.82}
                      accessibilityRole="button"
                      accessibilityLabel={useWebKernel ? t('切回原生播放器') : t('切换网页播放器')}
                      onPress={() => {
                        const store = usePlayerStore.getState();
                        store.clearError();
                        store.setUseWebKernel(!useWebKernel);
                        showControls();
                      }}
                    >
                      <Text style={styles.errorAltBtnText}>
                        {useWebKernel ? t('切回原生播放器') : t('切换网页播放器')}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              </View>
            );
          })()
        : null}

      {state === 'loading' && !error ? <LoadingHint /> : null}

      {!error && !isLive && state !== 'playing' && state !== 'loading' ? (
        <Pressable
          style={styles.centerPlayWrap}
          onPress={() => {
            if (cardMode && source.kind !== 'audio' && !source.audioOnly) {
              usePlayerStore.getState().setFullscreen(true);
            } else {
              togglePlay();
            }
          }}
        >
          <View
            style={[
              styles.centerPlayBtn,
              source.kind === 'audio' || source.audioOnly ? styles.centerPlayBtnSm : null,
            ]}
          >
            <MaterialCommunityIcons
              name="play"
              size={26}
              color="#16181c"
              style={{ marginLeft: 4 }}
            />
          </View>
        </Pressable>
      ) : null}

      {speedBoostRate != null ? (
        <View style={styles.speedBoostWrap} pointerEvents="none">
          <View style={styles.speedBoostPill}>
            <MaterialCommunityIcons name="fast-forward" size={16} color={TINT} />
            <Text style={styles.speedBoostText}>
              {t('{rate}x 快进中', { rate: speedBoostRate })}
            </Text>
          </View>
        </View>
      ) : null}

      {seekFlash != null ? (
        <View style={styles.seekFlashWrap} pointerEvents="none">
          <MaterialCommunityIcons
            name={seekFlash > 0 ? 'fast-forward' : 'rewind'}
            size={22}
            color="#fff"
          />
          <Text style={styles.seekFlashText}>
            {seekFlash > 0 ? `+${seekFlash}s` : `${seekFlash}s`}
          </Text>
        </View>
      ) : null}

      <Pressable
        style={StyleSheet.absoluteFill}
        delayLongPress={360}
        onPressIn={() => {
          longPressHandledRef.current = false;
        }}
        onLongPress={() => {
          if (isLive || cardMode || features?.rate === false) return;
          const st = usePlayerStore.getState();
          if (st.state !== 'playing') return;
          const prevRate = st.rate || 1;
          const nextBoost = prevRate >= 3 ? 5 : prevRate >= 2 ? 3 : 2;
          speedBoostPrevRateRef.current = prevRate;
          longPressHandledRef.current = true;
          st.setRate(nextBoost);
          setSpeedBoostRate(nextBoost);
        }}
        onPressOut={() => {
          if (speedBoostPrevRateRef.current != null) {
            usePlayerStore.getState().setRate(speedBoostPrevRateRef.current);
            speedBoostPrevRateRef.current = null;
            setSpeedBoostRate(null);
          }
        }}
        onPress={(e) => {
          if (longPressHandledRef.current) {
            longPressHandledRef.current = false;
            return;
          }
          if (inline && !fullscreen) {
            if (source.kind === 'audio' || source.audioOnly) {
              togglePlay();
              return;
            }

            usePlayerStore.getState().setFullscreen(true);
            return;
          }
          if (inline) {
            showControls();
            return;
          }
          const x = e.nativeEvent.locationX ?? 0;
          onVideoTap(x < screenW / 2 ? 'l' : 'r');
        }}
      />
      {topControlsSlot && !cardMode ? (
        <Animated.View
          style={[StyleSheet.absoluteFill, { opacity: controlsOpacity, zIndex: 14 }]}
          pointerEvents={controlsVisible ? 'box-none' : 'none'}
        >
          {topControlsSlot}
        </Animated.View>
      ) : null}
      {dockedVideoBottom != null && !fullscreen && !cardMode ? (
        <Animated.View
          style={[
            styles.dockedFsWrap,
            {
              opacity: controlsOpacity,
              top: dockedVideoBottom + 8,
              right: Math.max(12, insets.right),
            },
          ]}
          pointerEvents={controlsVisible ? 'box-none' : 'none'}
        >
          <TouchableOpacity
            style={styles.dockedFsBtn}
            onPress={toggleFullscreen}
            activeOpacity={0.8}
            accessibilityLabel={t('全屏')}
          >
            <MaterialCommunityIcons name="fullscreen" size={16} color="#fff" />
            <Text allowFontScaling={false} style={styles.dockedFsText}>
              {t('全屏')}
            </Text>
          </TouchableOpacity>
        </Animated.View>
      ) : null}
      {pocket && danmakuOn && danmakuEnabled && !cardMode && pocketComments.length
        ? (() => {
            const pocketCommentBottom =
              Math.max(insets.bottom, 10) + (controlsVisible ? (isLive ? 56 : 120) : 16) + kbLift;
            const dockedCommentTop =
              dockedVideoBottom != null
                ? Math.min(
                    dockedVideoBottom + 44,
                    Math.max(insets.top + 60, screenH - pocketCommentBottom - 120),
                  )
                : undefined;
            return (
              <PocketCommentFeed
                key={source.liveId || source.url}
                comments={pocketComments}
                hasCommentPress={Boolean(pocket.onCommentPress)}
                onCommentPress={handlePocketCommentPress}
                hideEnter={hideEnter}
                hideGift={danmakuHideGift}
                feedHeight={danmakuFeedHeight}
                topOverride={dockedCommentTop}
                fontSize={danmakuFontSize}
                opacity={danmakuOpacity}
                left={Math.max(12, insets.left)}
                right={Math.max(12, insets.right)}
                bottom={pocketCommentBottom}
              />
            );
          })()
        : null}
      {!cardMode ? (
        <View style={StyleSheet.absoluteFill} pointerEvents={controlsVisible ? 'box-none' : 'none'}>
          <Animated.View pointerEvents="none" style={{ opacity: controlsOpacity }}>
            <LinearGradient
              colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.68)']}
              style={styles.bottomShade}
            />
          </Animated.View>
          <Animated.View
            style={[
              styles.dockWrap,
              {
                opacity: controlsOpacity,
                paddingLeft: Math.max(16, insets.left),
                paddingRight: Math.max(16, insets.right),
                paddingBottom:
                  Math.max(insets.bottom, Math.round(10 * dockScale)) +
                  Math.round(4 * dockScale) +
                  kbLift,
              },
            ]}
            pointerEvents="box-none"
          >
            {!isLive ? (
              <>
                {abLoopStart != null ? (
                  <View style={styles.abPillRow} pointerEvents="box-none">
                    <TouchableOpacity
                      style={styles.abPill}
                      onPress={handleToggleAbLoop}
                      activeOpacity={0.8}
                    >
                      <MaterialCommunityIcons name="repeat" size={12} color={TINT} />
                      <Text style={styles.abPillText}>
                        {abLoopEnd == null
                          ? `A ${formatPlayTime(abLoopStart)} · ${t('点按设 B 点')}`
                          : `A-B ${formatPlayTime(abLoopStart)} ~ ${formatPlayTime(abLoopEnd)}`}
                      </Text>
                    </TouchableOpacity>
                    {abLoopEnd != null && onTrimAbLoop ? (
                      <TouchableOpacity
                        style={styles.abTrimBtn}
                        onPress={() => onTrimAbLoop(abLoopStart, abLoopEnd)}
                        activeOpacity={0.8}
                      >
                        <MaterialCommunityIcons name="content-cut" size={12} color={ON_TINT} />
                        <Text style={styles.abTrimText}>{t('裁剪片段')}</Text>
                      </TouchableOpacity>
                    ) : null}
                    <TouchableOpacity
                      style={styles.abPillClose}
                      onPress={() => {
                        usePlayerStore.getState().clearAbLoop();
                        showToast(t('已取消 A-B 循环'));
                      }}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    >
                      <MaterialCommunityIcons name="close" size={12} color="#fff" />
                    </TouchableOpacity>
                  </View>
                ) : null}
                <View style={styles.progressRow}>
                  <Text style={styles.timeText}>{formatPlayTime(shownPos)}</Text>
                  <View
                    ref={progTrackRef}
                    style={styles.progressTouch}
                    onLayout={(e) => {
                      progW.current = e.nativeEvent.layout.width;
                      progTrackRef.current?.measureInWindow?.((x) => {
                        progX.current = x;
                      });
                    }}
                    {...progPan.panHandlers}
                  >
                    {duration > 0 ? heatmapStrip : null}
                    <View style={styles.progressTrackBg}>
                      <View style={[styles.progressFill, { width: `${shownRatio * 100}%` }]} />
                      {duration > 0 && abLoopStart != null && abLoopEnd != null ? (
                        <View
                          pointerEvents="none"
                          style={[
                            styles.abRangeBar,
                            {
                              left: `${Math.max(0, Math.min(100, (abLoopStart / duration) * 100))}%`,
                              width: `${Math.max(
                                0.5,
                                Math.min(100, ((abLoopEnd - abLoopStart) / duration) * 100),
                              )}%`,
                            },
                          ]}
                        />
                      ) : null}
                    </View>
                    {duration > 0 && abLoopStart != null ? (
                      <View
                        pointerEvents="none"
                        style={[
                          styles.abMarker,
                          {
                            left: `${Math.max(0, Math.min(100, (abLoopStart / duration) * 100))}%`,
                          },
                        ]}
                      />
                    ) : null}
                    {duration > 0 && abLoopEnd != null ? (
                      <View
                        pointerEvents="none"
                        style={[
                          styles.abMarker,
                          {
                            left: `${Math.max(0, Math.min(100, (abLoopEnd / duration) * 100))}%`,
                          },
                        ]}
                      />
                    ) : null}
                    <View style={[styles.progressThumb, { left: `${shownRatio * 100}%` }]} />
                  </View>
                  <Text style={styles.timeText}>{formatPlayTime(duration)}</Text>
                </View>
              </>
            ) : null}

            {!pocket && barrageInput ? (
              <View style={[styles.dockBarrageRow, { marginBottom: Math.round(8 * dockScale) }]}>
                {barrageInput}
              </View>
            ) : null}

            {pocket ? (
              <View style={styles.pocketBottomRow}>
                {isLive && barrageInput ? (
                  <View style={styles.pocketInputWrap}>{barrageInput}</View>
                ) : (
                  <>
                    <TouchableOpacity
                      style={styles.pocketCircle}
                      onPress={togglePlay}
                      accessibilityLabel={playing ? t('暂停') : t('播放')}
                    >
                      <MaterialCommunityIcons
                        name={playing ? 'pause' : 'play'}
                        size={23}
                        color="#fff"
                      />
                    </TouchableOpacity>
                    <View style={{ flex: 1 }} />
                  </>
                )}
                {!isLive && downloadAvailable ? (
                  <TouchableOpacity
                    style={styles.pocketCircle}
                    onPress={() => void runDownload()}
                    accessibilityLabel={t('下载录播')}
                  >
                    <MaterialCommunityIcons
                      name={dlDone ? 'check-circle-outline' : 'download'}
                      size={22}
                      color={dlDone ? '#34C759' : dlActive ? TINT : '#fff'}
                    />
                    {dlActive ? (
                      <View style={styles.dlPctBadge}>
                        <Text style={styles.dlPctText}>{dlPercent}%</Text>
                      </View>
                    ) : null}
                  </TouchableOpacity>
                ) : null}
                {canCleanSnapshot ? (
                  <TouchableOpacity
                    style={styles.pocketCircle}
                    onPress={runCleanSnapshot}
                    accessibilityLabel={t('纯净截图')}
                  >
                    <MaterialCommunityIcons name="camera-outline" size={22} color="#fff" />
                  </TouchableOpacity>
                ) : null}
                {!isLive && replayItems && replayItems.length > 0 ? (
                  <TouchableOpacity
                    style={styles.pocketCircle}
                    onPress={() => setDanmakuSearchVisible(true)}
                    accessibilityLabel={t('搜弹幕空降')}
                  >
                    <MaterialCommunityIcons name="magnify" size={22} color="#fff" />
                  </TouchableOpacity>
                ) : null}
                {!isLive && (!inline || fullscreen) && (detectedLandscape || fullscreen) ? (
                  <TouchableOpacity
                    style={styles.pocketCircle}
                    onPress={toggleFullscreen}
                    accessibilityLabel={t(fullscreen ? '退出全屏' : '横屏')}
                  >
                    <MaterialCommunityIcons
                      name={fullscreen ? 'fullscreen-exit' : 'fullscreen'}
                      size={22}
                      color={fullscreen ? TINT : '#fff'}
                    />
                  </TouchableOpacity>
                ) : null}
                <TouchableOpacity
                  style={styles.pocketCircle}
                  onPress={() => setMoreVisible(true)}
                  accessibilityLabel={t('更多')}
                >
                  <MaterialCommunityIcons name="dots-vertical" size={24} color="#fff" />
                </TouchableOpacity>
                {isLive && extraActions.find((action) => action.key === 'gift') ? (
                  <TouchableOpacity
                    style={styles.pocketCircle}
                    onPress={() => extraActions.find((action) => action.key === 'gift')?.onPress()}
                    accessibilityLabel={t('礼物')}
                  >
                    <MaterialCommunityIcons name="gift-outline" size={24} color="#fff" />
                  </TouchableOpacity>
                ) : !isLive ? (
                  <TouchableOpacity
                    style={styles.pocketCircle}
                    onPress={() => {
                      clearGiftEffectQueue();
                      usePlayerStore.getState().setCleanScreen(true);
                    }}
                    accessibilityLabel={t('清屏播放')}
                  >
                    <MaterialCommunityIcons name="eye-off-outline" size={23} color="#fff" />
                  </TouchableOpacity>
                ) : null}
              </View>
            ) : (
              <View style={styles.ctrlRow}>
                <TouchableOpacity style={styles.playBtn} onPress={togglePlay} activeOpacity={0.85}>
                  <MaterialCommunityIcons
                    name={playing ? 'pause' : 'play'}
                    size={24}
                    color="#16181c"
                    style={!playing ? { marginLeft: 3 } : undefined}
                  />
                </TouchableOpacity>
                <Text style={styles.ctrlHintText} numberOfLines={1}>
                  {source.audioOnly ? t('纯音频') : ''}
                </Text>
                <View style={{ flex: 1 }} />
                {features.rate && !isLive && !useWebKernel ? (
                  <TouchableOpacity
                    style={[styles.ctrlBtn, compactCtrlBtn]}
                    onPress={() => setRateSheetVisible(true)}
                    activeOpacity={0.75}
                  >
                    <Text style={[styles.rateText, rate !== 1 && { color: TINT }]}>{rate}x</Text>
                  </TouchableOpacity>
                ) : null}
                {features.danmaku && !useWebKernel ? (
                  <TouchableOpacity
                    style={[styles.ctrlBtn, compactCtrlBtn]}
                    onPress={toggleDanmaku}
                    activeOpacity={0.75}
                  >
                    <MaterialCommunityIcons
                      name={danmakuOn ? 'comment-text-multiple' : 'comment-text-multiple-outline'}
                      size={20}
                      color={danmakuOn ? TINT : 'rgba(255,255,255,0.9)'}
                    />
                  </TouchableOpacity>
                ) : null}

                {(() => {
                  const pipAction = extraActions.find((a) => a.key === 'pip');
                  if (!pipAction) return null;
                  return (
                    <TouchableOpacity
                      style={[styles.ctrlBtn, compactCtrlBtn]}
                      onPress={() => {
                        pipAction.onPress();
                        showControls();
                      }}
                      activeOpacity={0.75}
                    >
                      <MaterialCommunityIcons
                        name="picture-in-picture-bottom-right-outline"
                        size={20}
                        color="rgba(255,255,255,0.92)"
                      />
                    </TouchableOpacity>
                  );
                })()}
                {!isLive && showInlineDownload ? (
                  <TouchableOpacity
                    style={[styles.ctrlBtn, compactCtrlBtn]}
                    onPress={() => void runDownload()}
                    activeOpacity={0.75}
                    accessibilityLabel={t('下载录播')}
                  >
                    <MaterialCommunityIcons
                      name={dlDone ? 'check-circle-outline' : 'download'}
                      size={20}
                      color={dlDone ? '#34C759' : dlActive ? TINT : 'rgba(255,255,255,0.92)'}
                    />
                    {dlActive ? (
                      <View style={styles.dlPctBadge}>
                        <Text style={styles.dlPctText}>{dlPercent}%</Text>
                      </View>
                    ) : null}
                  </TouchableOpacity>
                ) : null}
                {canCleanSnapshot ? (
                  <TouchableOpacity
                    style={[styles.ctrlBtn, compactCtrlBtn]}
                    onPress={runCleanSnapshot}
                    activeOpacity={0.75}
                    accessibilityLabel={t('纯净截图')}
                  >
                    <MaterialCommunityIcons
                      name="camera-outline"
                      size={20}
                      color="rgba(255,255,255,0.92)"
                    />
                  </TouchableOpacity>
                ) : null}
                {!isLive && replayItems && replayItems.length > 0 ? (
                  <TouchableOpacity
                    style={[styles.ctrlBtn, compactCtrlBtn]}
                    onPress={() => setDanmakuSearchVisible(true)}
                    activeOpacity={0.75}
                    accessibilityLabel={t('搜弹幕空降')}
                  >
                    <MaterialCommunityIcons
                      name="magnify"
                      size={20}
                      color="rgba(255,255,255,0.92)"
                    />
                  </TouchableOpacity>
                ) : null}
                {!inline || fullscreen ? (
                  <TouchableOpacity
                    style={[styles.ctrlBtn, compactCtrlBtn]}
                    onPress={toggleFullscreen}
                    activeOpacity={0.75}
                  >
                    <MaterialCommunityIcons
                      name={fullscreen ? 'fullscreen-exit' : 'fullscreen'}
                      size={21}
                      color="rgba(255,255,255,0.92)"
                    />
                  </TouchableOpacity>
                ) : null}
              </View>
            )}
          </Animated.View>
        </View>
      ) : null}

      {rateSheetVisible ? (
        <Modal
          visible
          transparent
          animationType="slide"
          statusBarTranslucent
          navigationBarTranslucent
          onRequestClose={() => setRateSheetVisible(false)}
        >
          <TouchableOpacity
            activeOpacity={1}
            style={styles.rateMask}
            onPress={() => setRateSheetVisible(false)}
          >
            <View style={[styles.rateSheet, { backgroundColor: palette.surface }]}>
              <Text style={[styles.rateSheetTitle, { color: palette.labelSecondary }]}>
                {t('播放速度')}
              </Text>
              <View style={styles.rateGrid}>
                {RATES.map((r) => (
                  <TouchableOpacity
                    key={r}
                    style={[
                      styles.rateChip,
                      {
                        backgroundColor: rate === r ? palette.tintSoft : palette.fill2,
                        borderColor: rate === r ? palette.tint : 'transparent',
                      },
                    ]}
                    onPress={() => pickRate(r)}
                    activeOpacity={0.75}
                  >
                    <Text
                      style={[
                        styles.rateChipText,
                        { color: rate === r ? palette.tint : palette.label },
                      ]}
                    >
                      {r}x
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          </TouchableOpacity>
        </Modal>
      ) : null}

      {moreVisible ? (
        <Modal
          visible
          transparent
          animationType="slide"
          statusBarTranslucent
          navigationBarTranslucent
          onRequestClose={() => setMoreVisible(false)}
        >
          <View style={styles.modalShade}>
            <Pressable style={StyleSheet.absoluteFill} onPress={() => setMoreVisible(false)} />
            <View
              style={[
                styles.morePanel,
                { backgroundColor: pocket ? '#181923' : palette.surface },
                pocket && { paddingBottom: Math.max(insets.bottom, 24) },
              ]}
            >
              {!pocket && (
                <View style={styles.moreHeader}>
                  <Text style={[styles.moreTitle, { color: palette.label }]}>
                    {t('播放器功能')}
                  </Text>
                  <TouchableOpacity
                    onPress={() => setMoreVisible(false)}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <MaterialCommunityIcons name="close" size={20} color={palette.labelSecondary} />
                  </TouchableOpacity>
                </View>
              )}
              <ScrollView style={{ maxHeight: screenH * 0.6 }}>
                <View style={styles.moreGrid}>
                  {pocket && features.danmaku ? (
                    <TouchableOpacity
                      style={styles.moreItem}
                      onPress={() => {
                        toggleDanmaku();
                        setMoreVisible(false);
                      }}
                    >
                      <MaterialCommunityIcons
                        name={
                          danmakuOn && danmakuEnabled
                            ? 'comment-off-outline'
                            : 'comment-text-outline'
                        }
                        size={28}
                        color={danmakuOn && danmakuEnabled ? '#fff' : '#9294a0'}
                      />
                      <Text style={[styles.moreLabel, styles.pocketMoreLabel]}>
                        {t(danmakuOn && danmakuEnabled ? '屏蔽弹幕' : '显示弹幕')}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                  {pocket && isLive ? (
                    <TouchableOpacity
                      style={styles.moreItem}
                      onPress={() => {
                        usePlayerStore.getState().toggleEnter();
                        setMoreVisible(false);
                      }}
                    >
                      <MaterialCommunityIcons
                        name="account-arrow-right-outline"
                        size={28}
                        color={hideEnter ? '#9294a0' : '#fff'}
                      />
                      <Text style={[styles.moreLabel, styles.pocketMoreLabel]}>
                        {t(hideEnter ? '显示进场' : '屏蔽进场')}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                  {pocket && isLive ? (
                    <TouchableOpacity
                      style={styles.moreItem}
                      onPress={() => {
                        if (!hideEffects) clearGiftEffectQueue();
                        usePlayerStore.getState().toggleEffects();
                        setMoreVisible(false);
                      }}
                    >
                      <MaterialCommunityIcons
                        name="creation"
                        size={28}
                        color={hideEffects ? '#9294a0' : '#fff'}
                      />
                      <Text style={[styles.moreLabel, styles.pocketMoreLabel]}>
                        {t(hideEffects ? '显示特效' : '屏蔽特效')}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                  {pocket && Platform.OS === 'android' ? (
                    <TouchableOpacity
                      style={styles.moreItem}
                      onPress={() => {
                        setMoreVisible(false);
                        Linking.sendIntent('android.settings.CAST_SETTINGS')
                          .catch(() => Linking.sendIntent('android.settings.WIFI_DISPLAY_SETTINGS'))
                          .catch(() => showToast(t('当前设备无法打开系统投屏')));
                      }}
                    >
                      <MaterialCommunityIcons name="cast" size={28} color="#fff" />
                      <Text style={[styles.moreLabel, styles.pocketMoreLabel]}>{t('投屏')}</Text>
                    </TouchableOpacity>
                  ) : null}
                  {pocket && isLive ? (
                    <TouchableOpacity
                      style={styles.moreItem}
                      onPress={() => {
                        setMoreVisible(false);
                        togglePlay();
                      }}
                    >
                      <MaterialCommunityIcons
                        name={playing ? 'pause' : 'play'}
                        size={28}
                        color="#fff"
                      />
                      <Text style={[styles.moreLabel, styles.pocketMoreLabel]}>
                        {t(playing ? '暂停' : '播放')}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                  {pocket && (!inline || fullscreen) ? (
                    <TouchableOpacity
                      style={styles.moreItem}
                      onPress={() => {
                        setMoreVisible(false);
                        toggleFullscreen();
                      }}
                    >
                      <MaterialCommunityIcons
                        name={fullscreen ? 'fullscreen-exit' : 'fullscreen'}
                        size={28}
                        color={fullscreen ? palette.tint : '#fff'}
                      />
                      <Text style={[styles.moreLabel, styles.pocketMoreLabel]}>
                        {t(fullscreen ? '退出全屏' : '横屏')}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                  {pocket && isLive ? (
                    <TouchableOpacity
                      style={styles.moreItem}
                      onPress={() => {
                        setMoreVisible(false);
                        clearGiftEffectQueue();
                        usePlayerStore.getState().setCleanScreen(true);
                      }}
                    >
                      <MaterialCommunityIcons name="eye-off-outline" size={28} color="#fff" />
                      <Text style={[styles.moreLabel, styles.pocketMoreLabel]}>
                        {t('清屏播放')}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                  {pocket && features.rate && !isLive && !useWebKernel ? (
                    <TouchableOpacity
                      style={styles.moreItem}
                      onPress={() => {
                        setMoreVisible(false);
                        setRateSheetVisible(true);
                      }}
                    >
                      <MaterialCommunityIcons name="speedometer" size={28} color="#fff" />
                      <Text style={[styles.moreLabel, styles.pocketMoreLabel]}>
                        {t('播放速度')} {rate}x
                      </Text>
                    </TouchableOpacity>
                  ) : null}

                  <TouchableOpacity
                    style={styles.moreItem}
                    onPress={() => {
                      const st = usePlayerStore.getState();
                      st.setRotateDeg((st.rotateDeg + 90) % 360);
                      setMoreVisible(false);
                      showControls();
                    }}
                  >
                    <MaterialCommunityIcons
                      name="sync"
                      size={pocket ? 28 : 22}
                      color={pocket ? '#fff' : palette.labelSecondary}
                    />
                    <Text
                      style={[
                        styles.moreLabel,
                        { color: pocket ? '#fff' : palette.labelSecondary },
                      ]}
                    >
                      {rotateDeg ? t('旋转 {deg}°', { deg: rotateDeg }) : t('旋转')}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.moreItem}
                    onPress={() => {
                      const st = usePlayerStore.getState();
                      const next =
                        st.mirrorMode === 'none'
                          ? 'horizontal'
                          : st.mirrorMode === 'horizontal'
                            ? 'vertical'
                            : 'none';
                      st.setMirrorMode(next);
                      setMoreVisible(false);
                      showControls();
                    }}
                  >
                    <MaterialCommunityIcons
                      name="flip-horizontal"
                      size={pocket ? 28 : 22}
                      color={pocket ? '#fff' : palette.labelSecondary}
                    />
                    <Text
                      style={[
                        styles.moreLabel,
                        { color: pocket ? '#fff' : palette.labelSecondary },
                      ]}
                    >
                      {mirrorMode === 'none'
                        ? t('镜像')
                        : mirrorMode === 'horizontal'
                          ? t('水平镜像')
                          : t('垂直镜像')}
                    </Text>
                  </TouchableOpacity>
                  {!isLive && replayItems && replayItems.length > 0 ? (
                    <TouchableOpacity
                      style={styles.moreItem}
                      onPress={() => {
                        setMoreVisible(false);
                        setDanmakuSearchVisible(true);
                      }}
                    >
                      <MaterialCommunityIcons
                        name="magnify"
                        size={pocket ? 28 : 22}
                        color={pocket ? '#fff' : palette.labelSecondary}
                      />
                      <Text
                        style={[
                          styles.moreLabel,
                          { color: pocket ? '#fff' : palette.labelSecondary },
                        ]}
                      >
                        {t('搜弹幕空降')}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                  {!isLive && duration > 0 && !useWebKernel ? (
                    <TouchableOpacity
                      style={styles.moreItem}
                      onPress={() => {
                        setMoreVisible(false);
                        handleToggleAbLoop();
                      }}
                    >
                      <MaterialCommunityIcons
                        name="repeat"
                        size={pocket ? 28 : 22}
                        color={
                          abLoopStart != null ? TINT : pocket ? '#fff' : palette.labelSecondary
                        }
                      />
                      <Text
                        style={[
                          styles.moreLabel,
                          {
                            color:
                              abLoopStart != null ? TINT : pocket ? '#fff' : palette.labelSecondary,
                          },
                        ]}
                      >
                        {abLoopStart == null
                          ? t('设 A-B 循环')
                          : abLoopEnd == null
                            ? t('设置 B 点')
                            : t('取消 A-B 循环')}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                  {moreActions.map((action) => (
                    <TouchableOpacity
                      key={action.key}
                      style={styles.moreItem}
                      onPress={() => {
                        setMoreVisible(false);
                        action.onPress();
                      }}
                    >
                      <MaterialCommunityIcons
                        name={action.icon as any}
                        size={pocket ? 28 : 22}
                        color={
                          action.active ? palette.tint : pocket ? '#fff' : palette.labelSecondary
                        }
                      />
                      <Text
                        style={[
                          styles.moreLabel,
                          {
                            color: action.active
                              ? palette.tint
                              : pocket
                                ? '#fff'
                                : palette.labelSecondary,
                          },
                        ]}
                      >
                        {action.label}
                      </Text>
                    </TouchableOpacity>
                  ))}
                  {canCleanSnapshot ? (
                    <TouchableOpacity
                      style={styles.moreItem}
                      onPress={() => {
                        setMoreVisible(false);
                        setTimeout(runCleanSnapshot, 120);
                      }}
                    >
                      <MaterialCommunityIcons
                        name="camera-outline"
                        size={pocket ? 28 : 22}
                        color={pocket ? '#fff' : palette.labelSecondary}
                      />
                      <Text
                        style={[
                          styles.moreLabel,
                          { color: pocket ? '#fff' : palette.labelSecondary },
                        ]}
                      >
                        {t('纯净截图')}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                  {features.kernelSwitch && (!isRtmpUrl(source.url) || useWebKernel) ? (
                    <TouchableOpacity
                      style={styles.moreItem}
                      onPress={() => {
                        const s = usePlayerStore.getState();
                        s.setUseWebKernel(!s.useWebKernel);
                        s.clearError();
                        setMoreVisible(false);
                      }}
                    >
                      <MaterialCommunityIcons
                        name="monitor"
                        size={pocket ? 28 : 22}
                        color={pocket ? '#fff' : palette.labelSecondary}
                      />
                      <Text
                        style={[
                          styles.moreLabel,
                          { color: pocket ? '#fff' : palette.labelSecondary },
                        ]}
                      >
                        {useWebKernel ? t('切回原生播放器') : t('切换网页播放器')}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              </ScrollView>
            </View>
          </View>
        </Modal>
      ) : null}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.shutterFlash,
          {
            opacity: shutterAnim,
          },
        ]}
      />
      {snapshotPreview && !cardMode ? (
        <View
          style={[
            styles.snapToastCard,
            {
              left: Math.max(14, insets.left),
              bottom: Math.max(insets.bottom, Math.round(12 * dockScale)) + 64,
            },
          ]}
        >
          <Image
            source={{ uri: snapshotPreview.fileUri }}
            style={styles.snapToastThumb}
            resizeMode="cover"
          />
          <View style={styles.snapToastMeta}>
            <Text style={styles.snapToastTitle} numberOfLines={1}>
              {t('已存纯净截图')}
            </Text>
            <Text style={styles.snapToastDim} numberOfLines={1}>
              {snapshotPreview.width}×{snapshotPreview.height}
            </Text>
          </View>
          <TouchableOpacity
            style={styles.snapShareBtn}
            activeOpacity={0.85}
            onPress={() => {
              const uri = snapshotPreview.fileUri;
              setSnapshotPreview(null);
              void Sharing.shareAsync(uri, { mimeType: 'image/png' }).catch(() => {});
            }}
          >
            <MaterialCommunityIcons name="share-variant-outline" size={14} color={ON_TINT} />
            <Text style={styles.snapShareText}>{t('分享')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setSnapshotPreview(null)}
            hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
          >
            <MaterialCommunityIcons name="close" size={16} color="rgba(255,255,255,0.72)" />
          </TouchableOpacity>
        </View>
      ) : null}
      {danmakuSearchVisible ? (
        <Modal
          visible
          transparent
          animationType="slide"
          statusBarTranslucent
          navigationBarTranslucent
          onRequestClose={() => setDanmakuSearchVisible(false)}
        >
          <View style={styles.modalShade}>
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={() => setDanmakuSearchVisible(false)}
            />
            <View
              style={[
                styles.danmakuSearchPanel,
                {
                  backgroundColor: pocket ? '#181923' : palette.surface,
                  paddingBottom: Math.max(insets.bottom, 20),
                },
              ]}
            >
              <View style={styles.moreHeader}>
                <Text style={[styles.moreTitle, { color: pocket ? '#fff' : palette.label }]}>
                  {t('搜弹幕空降')}
                </Text>
                <TouchableOpacity
                  onPress={() => setDanmakuSearchVisible(false)}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <MaterialCommunityIcons
                    name="close"
                    size={20}
                    color={pocket ? 'rgba(255,255,255,0.72)' : palette.labelSecondary}
                  />
                </TouchableOpacity>
              </View>
              {heatmapPeaks.length > 0 ? (
                <View style={styles.peakSection}>
                  <Text
                    style={[
                      styles.peakSectionLabel,
                      { color: pocket ? 'rgba(255,255,255,0.68)' : palette.labelSecondary },
                    ]}
                  >
                    {t('高能段落')}
                  </Text>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.peakChipRow}
                  >
                    {heatmapPeaks.map((peak) => (
                      <TouchableOpacity
                        key={peak.bucketIndex}
                        style={[
                          styles.peakChip,
                          {
                            backgroundColor: pocket ? 'rgba(255,111,145,0.18)' : palette.tintSoft,
                            borderColor: TINT,
                          },
                        ]}
                        activeOpacity={0.78}
                        onPress={() => {
                          setDanmakuSearchVisible(false);
                          usePlayerStore.getState().setSeekTarget(peak.startSec);
                          showToast(t('已空降至 {time}', { time: formatPlayTime(peak.startSec) }));
                        }}
                      >
                        <Text style={styles.peakChipText}>
                          {formatPlayTime(peak.startSec)} · {t('{count}条', { count: peak.count })}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                </View>
              ) : null}
              <View
                style={[
                  styles.danmakuSearchBox,
                  { backgroundColor: pocket ? 'rgba(255,255,255,0.08)' : palette.fill2 },
                ]}
              >
                <MaterialCommunityIcons
                  name="magnify"
                  size={18}
                  color={pocket ? 'rgba(255,255,255,0.55)' : palette.labelTertiary}
                />
                <TextInput
                  style={[styles.danmakuSearchInput, { color: pocket ? '#fff' : palette.label }]}
                  placeholder={t('搜索弹幕关键词或昵称…')}
                  placeholderTextColor={pocket ? 'rgba(255,255,255,0.45)' : palette.labelTertiary}
                  value={danmakuQuery}
                  onChangeText={setDanmakuQuery}
                  returnKeyType="search"
                />
                {danmakuQuery ? (
                  <TouchableOpacity onPress={() => setDanmakuQuery('')}>
                    <MaterialCommunityIcons
                      name="close-circle"
                      size={16}
                      color={pocket ? 'rgba(255,255,255,0.55)' : palette.labelTertiary}
                    />
                  </TouchableOpacity>
                ) : null}
              </View>
              <FlatList
                data={danmakuSearchResults}
                keyExtractor={(item, idx) =>
                  `${idx}-${item.time}-${item.userId || item.nick || ''}`
                }
                style={{ maxHeight: Math.round(screenH * 0.42) }}
                keyboardShouldPersistTaps="handled"
                ListEmptyComponent={
                  <Text
                    style={[
                      styles.danmakuEmpty,
                      { color: pocket ? 'rgba(255,255,255,0.5)' : palette.labelTertiary },
                    ]}
                  >
                    {t('未找到匹配弹幕')}
                  </Text>
                }
                renderItem={({ item }) => (
                  <TouchableOpacity
                    style={[
                      styles.danmakuRow,
                      {
                        borderBottomColor: pocket ? 'rgba(255,255,255,0.08)' : palette.innerStroke,
                      },
                    ]}
                    activeOpacity={0.75}
                    onPress={() => {
                      setDanmakuSearchVisible(false);
                      usePlayerStore.getState().setSeekTarget(item.time);
                      showToast(t('已空降至 {time}', { time: formatPlayTime(item.time) }));
                    }}
                  >
                    <Text style={styles.danmakuRowTime}>{formatPlayTime(item.time)}</Text>
                    <Text
                      style={[styles.danmakuRowText, { color: pocket ? '#fff' : palette.label }]}
                      numberOfLines={2}
                    >
                      {item.nick ? `${item.nick}: ` : ''}
                      {item.text}
                    </Text>
                  </TouchableOpacity>
                )}
              />
            </View>
          </View>
        </Modal>
      ) : null}
    </>
  );
}

function LoadingHint() {
  const { t } = useI18n();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 15000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <View style={styles.loadingWrap} pointerEvents="none">
      <ActivityIndicator size="large" color="#fff" />
      <Text style={styles.loadingText}>
        {slow ? t('加载时间较长，若仍未出画面请点「重试」或切换网页播放器') : t('加载中…')}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pocketTop: {
    position: 'absolute',
    left: 10,
    right: 10,
    zIndex: 35,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  pocketIdentity: {
    maxWidth: '50%',
    minWidth: 0,
    flexShrink: 1,
    height: 34,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 18,
    borderCurve: 'continuous',
    paddingRight: 8,
    backgroundColor: 'rgba(20,20,24,0.42)',
  },
  pocketAvatar: {
    flexShrink: 0,
    width: 32,
    height: 32,
    borderRadius: 16,
    borderCurve: 'continuous',
    marginRight: 4,
  },
  pocketAvatarFallback: {
    flexShrink: 0,
    width: 32,
    height: 32,
    borderRadius: 16,
    borderCurve: 'continuous',
    marginRight: 4,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  pocketName: { color: '#fff', fontSize: 12, fontFamily: fontFamily.system, flexShrink: 1 },
  pocketAudience: {
    flexShrink: 0,
    height: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    borderRadius: 16,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(20,20,24,0.42)',
  },
  pocketAudienceText: { color: '#fff', fontSize: 12, fontFamily: fontFamily.system, flexShrink: 0 },
  pocketRank: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', minHeight: 34 },
  pocketRankAvatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.7)',
  },
  pocketRankAvatarFallback: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(20,20,24,0.5)',
  },
  pocketRankFallback: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(20,20,24,0.42)',
  },
  pocketCircle: {
    flexShrink: 0,
    width: 42,
    height: 42,
    borderRadius: 21,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(20,20,24,0.45)',
  },
  dlPctBadge: {
    position: 'absolute',
    top: -3,
    right: -4,
    minWidth: 24,
    paddingHorizontal: 3,
    paddingVertical: 1,
    borderRadius: 8,
    borderCurve: 'continuous',
    backgroundColor: TINT,
    alignItems: 'center',
  },
  dlPctText: {
    color: ON_TINT,
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },
  pocketClose: { width: 36, height: 36, borderRadius: 18, borderCurve: 'continuous' },
  pocketBottomRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  pocketInputWrap: { flex: 1, minWidth: 0 },
  pocketComments: {
    position: 'absolute',
    left: 12,
    right: 12,
    zIndex: 25,
    alignItems: 'flex-start',
    gap: 5,
  },
  pocketHistoryList: { height: 160, width: '100%' },
  pocketScrollBottom: {
    position: 'absolute',
    right: 0,
    bottom: 4,
    width: 34,
    height: 34,
    borderRadius: 17,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(30,30,36,0.78)',
    elevation: 4,
  },
  pocketHistoryContent: {
    gap: 5,
  },
  pocketComment: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    minHeight: 30,
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 5,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(18,18,22,0.32)',
  },
  pocketCommentHighlight: { backgroundColor: 'rgba(103,73,187,0.58)' },
  pocketCommentAvatar: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderCurve: 'continuous',
    marginRight: 4,
  },
  pocketCommentAvatarFallback: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderCurve: 'continuous',
    marginRight: 4,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.18)',
  },
  pocketCommentLevel: {
    minHeight: 16,
    paddingHorizontal: 4,
    borderRadius: 8,
    borderCurve: 'continuous',
    marginRight: 4,
    marginTop: 2,
    justifyContent: 'center',
    backgroundColor: 'rgba(205,151,81,0.85)',
  },
  pocketCommentLevelText: {
    color: '#fff',
    fontSize: 9,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },
  pocketCommentText: {
    color: '#fff',
    fontSize: 14,
    fontFamily: fontFamily.system,
    flexShrink: 1,
    flexWrap: 'wrap',
  },
  pocketMoreLabel: { color: '#fff', fontSize: 12, marginTop: 8 },
  topWrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 30,
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 24,
    paddingHorizontal: 8,
  },
  topBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(20,20,24,0.34)',
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 1 },
  },
  topAirPlayBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(20,20,24,0.42)',
    marginRight: 6,
  },
  titleWrap: {
    flex: 1,
    marginHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    minWidth: 0,
  },
  titleText: {
    color: '#fff',
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    flexShrink: 1,
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  bottomShade: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 200,
  },
  dockWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 31,
    paddingHorizontal: 16,
    paddingBottom: 16,
  },
  dockBarrageRow: { marginBottom: 10 },
  progressRow: { flexDirection: 'row', alignItems: 'center' },
  timeText: {
    color: 'rgba(255,255,255,0.92)',
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
    marginHorizontal: 8,
    minWidth: 34,
    textAlign: 'center',
  },

  progressTouch: {
    flex: 1,
    height: 44,
    justifyContent: 'center',
  },
  progressTrackBg: {
    height: 3,
    borderRadius: 2,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.26)',
  },
  progressFill: { height: 3, borderRadius: 2, borderCurve: 'continuous', backgroundColor: '#fff' },
  progressThumb: {
    position: 'absolute',
    top: 16.5,
    width: 11,
    height: 11,
    borderRadius: 6,
    borderCurve: 'continuous',
    marginLeft: -5.5,
    backgroundColor: '#fff',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
  },
  ctrlRow: { flexDirection: 'row', alignItems: 'center', marginTop: 0 },
  playBtn: {
    width: 46,
    height: 46,
    borderRadius: 23,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.94)',
    shadowColor: '#000',
    shadowOpacity: 0.22,
    shadowRadius: 7,
    shadowOffset: { width: 0, height: 2 },
  },
  ctrlHintText: {
    color: 'rgba(255,255,255,0.6)',
    fontSize: 11,
    fontFamily: fontFamily.system,
    marginLeft: 8,
    flexShrink: 1,
  },
  ctrlBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctrlBtnCompact: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderCurve: 'continuous',
  },
  rateText: {
    color: '#fff',
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  centerPlayWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    zIndex: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerPlayBtn: {
    width: 68,
    height: 68,
    borderRadius: 34,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 6,
  },
  centerPlayBtnSm: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderCurve: 'continuous',
    elevation: 0,
  },
  seekFlashWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: '38%',
    zIndex: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  speedBoostWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 56,
    zIndex: 25,
    alignItems: 'center',
    justifyContent: 'center',
  },
  speedBoostPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(18,18,24,0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.22)',
  },
  speedBoostText: {
    color: '#fff',
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  seekFlashText: {
    color: '#fff',
    fontSize: 15,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  loadingWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    zIndex: 20,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  loadingText: { color: '#fff', fontSize: 12, fontFamily: fontFamily.system, opacity: 0.85 },
  rateMask: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  rateSheet: {
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderCurve: 'continuous',
    paddingBottom: 30,
    paddingTop: 14,
    paddingHorizontal: 16,
  },
  rateSheetTitle: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    textAlign: 'center',
    marginBottom: 10,
  },
  rateGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between' },
  rateChip: {
    flexBasis: '21%',
    flexGrow: 1,
    paddingVertical: 10,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: 1,
    alignItems: 'center',
  },
  rateChipText: { fontSize: 14, fontFamily: fontFamily.system, fontWeight: '700' },
  errorWrap: {
    position: 'absolute',
    left: 24,
    right: 24,
    top: '32%',
    maxWidth: 340,
    alignSelf: 'center',
    zIndex: 40,
    alignItems: 'center',
    backgroundColor: 'rgba(20,21,28,0.88)',
    borderColor: 'rgba(255,255,255,0.14)',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 20,
    borderCurve: 'continuous',
    padding: 18,
  },
  errorIconBadge: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  errorTitle: {
    color: '#FFFFFF',
    fontSize: 15,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 4,
  },
  errorText: {
    color: 'rgba(255,255,255,0.78)',
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    textAlign: 'center',
    lineHeight: 18,
  },
  errorActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 14,
  },
  errorBtn: {
    minHeight: 38,
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: 19,
    borderCurve: 'continuous',
    backgroundColor: TINT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorBtnText: {
    color: ON_TINT,
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  errorAltBtn: {
    minHeight: 38,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 19,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderColor: 'rgba(255,255,255,0.22)',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorAltBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  modalShade: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  morePanel: {
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderCurve: 'continuous',
    paddingBottom: 28,
    paddingTop: 14,
  },
  moreHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingBottom: 10,
  },
  moreTitle: { fontSize: 16, fontFamily: fontFamily.system, fontWeight: '700' },
  moreGrid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12 },
  moreItem: { width: '25%', alignItems: 'center', paddingVertical: 12 },
  moreLabel: { fontSize: 11, marginTop: 5, textAlign: 'center' },
  shutterFlash: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#FFFFFF',
    zIndex: 80,
  },
  snapToastCard: {
    position: 'absolute',
    left: 14,
    zIndex: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 7,
    paddingRight: 10,
    borderRadius: 14,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(18,18,24,0.88)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  snapToastThumb: {
    width: 44,
    height: 32,
    borderRadius: 6,
    borderCurve: 'continuous',
    backgroundColor: '#000',
  },
  snapToastMeta: {
    maxWidth: 112,
  },
  snapToastTitle: {
    color: '#fff',
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  snapToastDim: {
    color: 'rgba(255,255,255,0.65)',
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  snapShareBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 10,
    borderCurve: 'continuous',
    backgroundColor: TINT,
  },
  snapShareText: {
    color: ON_TINT,
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  heatmapStrip: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 26,
    height: 14,
    flexDirection: 'row',
    alignItems: 'flex-end',
  },
  heatmapCol: {
    flex: 1,
    height: 14,
    justifyContent: 'flex-end',
    paddingHorizontal: 0.5,
  },
  heatmapBar: {
    width: '100%',
    borderTopLeftRadius: 1,
    borderTopRightRadius: 1,
    borderCurve: 'continuous',
  },
  abRangeBar: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderRadius: 2,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,111,145,0.65)',
  },
  abMarker: {
    position: 'absolute',
    top: 16,
    width: 2.5,
    height: 12,
    marginLeft: -1.25,
    borderRadius: 1.5,
    borderCurve: 'continuous',
    backgroundColor: TINT,
  },
  abPillRow: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    marginBottom: 4,
    gap: 4,
  },
  abPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(18,18,24,0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: TINT,
  },
  abPillText: {
    color: '#fff',
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  abTrimBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderCurve: 'continuous',
    backgroundColor: TINT,
  },
  abTrimText: {
    color: ON_TINT,
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  abPillClose: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(18,18,24,0.78)',
  },
  danmakuSearchPanel: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderCurve: 'continuous',
    paddingTop: 14,
    maxHeight: '82%',
  },
  peakSection: {
    paddingHorizontal: 16,
    marginBottom: 10,
  },
  peakSectionLabel: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    marginBottom: 6,
  },
  peakChipRow: {
    gap: 8,
  },
  peakChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  peakChipText: {
    color: TINT,
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  danmakuSearchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderCurve: 'continuous',
    height: 40,
    gap: 8,
  },
  danmakuSearchInput: {
    flex: 1,
    fontSize: 14,
    fontFamily: fontFamily.system,
    paddingVertical: 0,
  },
  danmakuEmpty: {
    textAlign: 'center',
    paddingVertical: 28,
    fontSize: 13,
    fontFamily: fontFamily.system,
  },
  danmakuRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  danmakuRowTime: {
    color: TINT,
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    minWidth: 42,
  },
  danmakuRowText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19,
    fontFamily: fontFamily.system,
  },
  dockedFsWrap: {
    position: 'absolute',
    zIndex: 12,
  },
  dockedFsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  dockedFsText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '600',
    fontFamily: fontFamily.system,
  },
});

export default PlayerChrome;

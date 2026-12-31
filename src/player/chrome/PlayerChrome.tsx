import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Keyboard,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Reanimated, {
  cancelAnimation,
  Easing,
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { LinearGradient } from 'expo-linear-gradient';
import * as Sharing from 'expo-sharing';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { NetworkImage } from '../../components/NetworkImage';
import { ReplayClipStudio } from '../../components/ReplayClipStudio';
import { supportsClips } from '../../services/replayClip';
import { AppleBottomSheet } from '../../components/AppleSheet';
import { GlassSurface } from '../../components/GlassSurface';
import { DynamicPill, ScalePressable, SlidingNumber } from '../../components/Motion';
import { PocketBarrageBarContext } from '../../components/LiveBarrageBoard';
import { isOfficialIosLiquidGlassSupported } from '../../native/IosLiquidGlassView';
import { AVATAR_THUMB_WIDTH } from '../../utils/imageThumb';
import { usePlayerStore } from '../store/playerStore';
import { isRtmpUrl } from '../resolve/streamResolver';
import { PlayerFeatures, PocketComment, PocketPlayerInfo } from '../types';
import { translate, useI18n } from '../../i18n';
import { Palettes, usePalette, fontFamily } from '../../theme';
import { APPLE_SPRING_SNAPPY } from '../../theme/motion';
import { useAccessibilityPrefs } from '../../hooks/useAccessibilityPrefs';
import { hapticLight, hapticSelection } from '../../utils/haptics';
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
import { enterPipMode } from '../../utils/pip';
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
  initialClipOpen?: boolean;

  dockedVideoBottom?: number;

  topControlsSlot?: React.ReactNode;
}

const CONTROLS_HIDE_MS = 3500;
const DOUBLE_TAP_WINDOW_MS = 260;
const SINGLE_TAP_DELAY_MS = 220;
const SEEK_FLASH_MS = 900;
const SEEK_STEP_SEC = 10;
const APPLE_EASE = Easing.bezier(0.32, 0.72, 0, 1);

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 5];
const MAX_PLAYBACK_RATE = 5;

function clampPlaybackRate(rate: unknown): number {
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.min(MAX_PLAYBACK_RATE, Math.max(0.5, n));
}

const TINT = Palettes.dark.tint;
const ON_TINT = Palettes.dark.onTint;
const CTRL_BTN_HIT_SLOP = { top: 6, bottom: 6, left: 2, right: 2 };
const TOP_BTN_HIT_SLOP = { top: 4, bottom: 4, left: 4, right: 4 };
const CLOSE_BTN_HIT_SLOP = { top: 4, bottom: 4, left: 3, right: 6 };
const SCROLL_BOTTOM_HIT_SLOP = { top: 6, bottom: 6, left: 6, right: 6 };
const DOCKED_FS_HIT_SLOP = { top: 9, bottom: 9, left: 6, right: 6 };
const AB_PILL_HIT_SLOP = { top: 8, bottom: 8, left: 2, right: 2 };
const AB_CLOSE_HIT_SLOP = { top: 8, bottom: 8, left: 4, right: 8 };

const ClearGlassBackdrop = React.memo(function ClearGlassBackdrop({
  enabled,
  radius,
  interactive = true,
}: {
  enabled: boolean;
  radius: number;
  interactive?: boolean;
}) {
  if (!enabled) return null;
  return (
    <GlassSurface
      asBackground
      role="bar"
      glassStyle="clear"
      radius={radius}
      interactive={interactive}
    />
  );
});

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
    <ScalePressable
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
    </ScalePressable>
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
          <ScalePressable
            style={styles.pocketScrollBottom}
            onPress={handleScrollToBottom}
            hitSlop={SCROLL_BOTTOM_HIT_SLOP}
            activeOpacity={0.85}
            accessibilityLabel={translate('回到底部')}
          >
            <MaterialCommunityIcons name="chevron-down" size={20} color="#FFFFFF" />
          </ScalePressable>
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

interface ReplayPocketCommentFeedProps extends Omit<PocketCommentFeedProps, 'comments'> {
  replayItems: NonNullable<PocketPlayerInfo['replayComments']>;
  replaySourceKey: string;
  replayFeedFrozen: boolean;
}

const ReplayPocketCommentFeed = React.memo(function ReplayPocketCommentFeed({
  replayItems,
  replaySourceKey,
  replayFeedFrozen,
  ...feedProps
}: ReplayPocketCommentFeedProps) {
  // Freeze the history feed during a drag/double-tap seek and coalesce the post-seek settle,
  // while keeping normal playback updates scoped solely to this subtree.
  const [replayCount, setReplayCount] = useState(() =>
    replayDanmakuCount(replayItems, usePlayerStore.getState().position),
  );
  const replayWasFrozenRef = useRef(false);
  const replayFeedFrozenRef = useRef(replayFeedFrozen);
  replayFeedFrozenRef.current = replayFeedFrozen;
  const replaySourceKeyRef = useRef(replaySourceKey);
  const replayItemsRef = useRef(replayItems);
  replayItemsRef.current = replayItems;

  useEffect(() => {
    const sourceChanged =
      replaySourceKeyRef.current !== replaySourceKey || replayItemsRef.current !== replayItems;
    if (sourceChanged) {
      replaySourceKeyRef.current = replaySourceKey;
      replayItemsRef.current = replayItems;
      replayWasFrozenRef.current = false;
      setReplayCount(replayDanmakuCount(replayItems, usePlayerStore.getState().position));
      return;
    }
    if (replayFeedFrozen) {
      replayWasFrozenRef.current = true;
      return;
    }
    if (replayWasFrozenRef.current) {
      const timer = setTimeout(() => {
        replayWasFrozenRef.current = false;
        const nextCount = replayDanmakuCount(
          replayItemsRef.current,
          usePlayerStore.getState().position,
        );
        setReplayCount((prev) => (prev === nextCount ? prev : nextCount));
      }, 120);
      return () => clearTimeout(timer);
    }
    const nextCount = replayDanmakuCount(replayItems, usePlayerStore.getState().position);
    setReplayCount((prev) => (prev === nextCount ? prev : nextCount));
  }, [replayFeedFrozen, replaySourceKey, replayItems]);

  useEffect(() => {
    return usePlayerStore.subscribe((st, prev) => {
      if (st.position === prev.position) return;
      if (replayFeedFrozenRef.current) {
        replayWasFrozenRef.current = true;
        return;
      }
      if (replayWasFrozenRef.current) return;
      const nextCount = replayDanmakuCount(replayItemsRef.current, st.position);
      setReplayCount((prevCount) => (prevCount === nextCount ? prevCount : nextCount));
    });
  }, []);

  const replayComments = useMemo(() => {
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

  if (!replayComments.length) return null;
  return <PocketCommentFeed comments={replayComments} {...feedProps} />;
});

const PlayerTimeLabel = React.memo(function PlayerTimeLabel({
  isDragging,
  scrubSec,
}: {
  isDragging: boolean;
  scrubSec: number | null;
}) {
  const posSec = usePlayerStore((s) => Math.floor(s.position));
  const shownPos = isDragging && scrubSec != null ? scrubSec : posSec;
  return <Text style={styles.timeText}>{formatPlayTime(shownPos)}</Text>;
});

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
  initialClipOpen = false,
  dockedVideoBottom,
  topControlsSlot,
}: Props) {
  const { t } = useI18n();
  const palette = usePalette();
  const meta = usePlayerStore((s) => s.meta);
  const state = usePlayerStore((s) => s.state);
  const duration = usePlayerStore((s) => s.duration);
  const error = usePlayerStore((s) => s.error);
  const errorMeta = usePlayerStore((s) => s.errorMeta);
  const controlsVisible = usePlayerStore((s) => s.controlsVisible);
  const cleanScreen = usePlayerStore((s) => s.cleanScreen);
  const fullscreen = usePlayerStore((s) => s.fullscreen);
  const detectedLandscape = usePlayerStore((s) => s.detectedLandscape);
  const source = usePlayerStore((s) => s.source);
  const openToken = usePlayerStore((s) => s.openToken);
  const useWebKernel = usePlayerStore((s) => s.useWebKernel);
  const danmakuOn = usePlayerStore((s) => s.danmakuOn);
  const danmakuEnabled = useDanmakuSettings((s) => s.enabled);
  const danmakuOpacity = useDanmakuSettings((s) => s.opacity);
  const danmakuFontSize = useDanmakuSettings((s) => s.fontSize);
  const danmakuHideGift = useDanmakuSettings((s) => s.hideGift);
  const danmakuFeedHeight = useDanmakuSettings((s) => s.feedHeight);
  const hideEnter = usePlayerStore((s) => s.hideEnter);
  const showPkScores = usePlayerStore((s) => s.showPkScores);
  const hideEffects = usePlayerStore((s) => s.hideEffects);
  const rate = usePlayerStore((s) => s.rate);
  const rotateDeg = usePlayerStore((s) => s.rotateDeg);
  const mirrorMode = usePlayerStore((s) => s.mirrorMode);
  const abLoopStart = usePlayerStore((s) => s.abLoopStart);
  const abLoopEnd = usePlayerStore((s) => s.abLoopEnd);
  const [speedBoostRate, setSpeedBoostRate] = useState<number | null>(null);
  const speedBoostPrevRateRef = useRef<number | null>(null);
  const longPressHandledRef = useRef(false);
  const [clipOpen, setClipOpen] = useState(initialClipOpen);
  const [clipPreset, setClipPreset] = useState<[number, number] | null>(null);
  useEffect(() => {
    if (initialClipOpen) setClipOpen(true);
  }, [initialClipOpen, source?.url]);
  const [moreVisible, setMoreVisible] = useState(false);
  const [rateSheetVisible, setRateSheetVisible] = useState(false);
  const [danmakuSearchVisible, setDanmakuSearchVisible] = useState(false);
  const [danmakuQuery, setDanmakuQuery] = useState('');
  const [snapshotPreview, setSnapshotPreview] = useState<SnapshotResult | null>(null);
  const snapshotBusyRef = useRef(false);
  const snapshotTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { reduceMotion, reduceTransparency } = useAccessibilityPrefs();
  const useClearGlass = isOfficialIosLiquidGlassSupported && !reduceTransparency;
  const reduceMotionSV = useSharedValue(reduceMotion);
  useEffect(() => {
    reduceMotionSV.value = reduceMotion;
  }, [reduceMotion, reduceMotionSV]);
  const shutterOpacity = useSharedValue(0);
  const shutterAnimStyle = useAnimatedStyle(() => ({
    opacity: shutterOpacity.value,
  }));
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
  const iosKbOpen = Platform.OS === 'ios' && kbHeight > 0;
  const kbLift = kbHeight > 0 ? (iosKbOpen ? kbHeight : kbHeight + 6) : 0;

  const kbVisibleRef = useRef(false);

  const showControlsRef = useRef<(() => void) | null>(null);
  const tapRef = useRef<{ t: number; zone: 'l' | 'c' | 'r' } | null>(null);
  const videoTapWidthRef = useRef(0);
  const [seekFlash, setSeekFlash] = useState<{ side: 'l' | 'r'; delta: number } | null>(null);
  const seekFlashRef = useRef<{ side: 'l' | 'r'; delta: number; expiresAt: number } | null>(null);
  const seekFlashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const controlsOpacity = useSharedValue(controlsVisible ? 1 : 0);
  useEffect(() => {
    const target = controlsVisible ? 1 : 0;
    cancelAnimation(controlsOpacity);
    controlsOpacity.value = reduceMotion
      ? target
      : withTiming(target, { duration: 220, easing: APPLE_EASE });
  }, [controlsVisible, controlsOpacity, reduceMotion]);
  const controlsAnimStyle = useAnimatedStyle(() => ({
    opacity: controlsOpacity.value,
  }));

  const progTrackWidthSV = useSharedValue(0);
  const progressSV = useSharedValue(0);
  const dragRatioSV = useSharedValue(0);
  const isDraggingSV = useSharedValue(false);
  const thumbScaleSV = useSharedValue(1);
  const durationSV = useSharedValue(duration);
  const canScrubSV = useSharedValue(false);
  const lastScrubSecSV = useSharedValue(-1);

  const dragLockRef = useRef(false);
  const [isDragging, setIsDragging] = useState(false);
  const [scrubSec, setScrubSec] = useState<number | null>(null);

  const canScrub =
    source?.kind !== 'live' && duration > 0 && (state === 'playing' || state === 'paused');

  useEffect(() => {
    durationSV.value = duration;
  }, [duration, durationSV]);

  useEffect(() => {
    canScrubSV.value = canScrub;
  }, [canScrub, canScrubSV]);

  useEffect(() => {
    const syncProgressSV = (st: ReturnType<typeof usePlayerStore.getState>) => {
      const dur = st.duration;
      progressSV.value = dur > 0 ? Math.max(0, Math.min(1, st.position / dur)) : 0;
    };
    syncProgressSV(usePlayerStore.getState());
    return usePlayerStore.subscribe((st, prev) => {
      if (st.position !== prev.position || st.duration !== prev.duration) {
        syncProgressSV(st);
      }
    });
  }, [progressSV]);

  const handleScrubStart = useCallback((ratio: number) => {
    dragLockRef.current = true;
    showControlsRef.current?.();
    hapticSelection();
    setIsDragging(true);
    const st = usePlayerStore.getState();
    const dur = st.duration > 0 ? st.duration : 0;
    setScrubSec(dur > 0 ? Math.floor(Math.max(0, Math.min(1, ratio)) * dur) : 0);
  }, []);

  const handleScrubSec = useCallback((sec: number) => {
    setScrubSec(sec);
  }, []);

  const handleScrubEnd = useCallback((ratio: number, shouldSeek: boolean) => {
    dragLockRef.current = false;
    setIsDragging(false);
    setScrubSec(null);
    if (!shouldSeek) return;
    const st = usePlayerStore.getState();
    if (
      st.source?.kind !== 'live' &&
      st.duration > 0 &&
      (st.state === 'playing' || st.state === 'paused')
    ) {
      const target = Math.max(0, Math.min(1, ratio)) * st.duration;
      st.setPosition(target);
      st.setSeekTarget(target);
      showControlsRef.current?.();
      hapticLight();
    }
  }, []);

  const scrubGesture = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(0)
        .hitSlop({ top: 6, bottom: 6 })
        .onBegin((e) => {
          'worklet';
          if (!canScrubSV.value) return;
          const w = progTrackWidthSV.value;
          if (w < 2) return;
          const r = Math.max(0, Math.min(1, e.x / w));
          isDraggingSV.value = true;
          dragRatioSV.value = r;
          lastScrubSecSV.value = Math.floor(r * durationSV.value);
          thumbScaleSV.value = reduceMotionSV.value ? 1.2 : withSpring(1.35, APPLE_SPRING_SNAPPY);
          scheduleOnRN(handleScrubStart, r);
        })
        .onUpdate((e) => {
          'worklet';
          if (!isDraggingSV.value) return;
          const w = progTrackWidthSV.value;
          if (w < 2) return;
          const r = Math.max(0, Math.min(1, e.x / w));
          dragRatioSV.value = r;
          const sec = Math.floor(r * durationSV.value);
          if (sec !== lastScrubSecSV.value) {
            lastScrubSecSV.value = sec;
            scheduleOnRN(handleScrubSec, sec);
          }
        })
        .onEnd((e, success) => {
          'worklet';
          if (!isDraggingSV.value) return;
          const w = progTrackWidthSV.value;
          const r = w >= 2 ? Math.max(0, Math.min(1, e.x / w)) : dragRatioSV.value;
          isDraggingSV.value = false;
          thumbScaleSV.value = reduceMotionSV.value ? 1 : withSpring(1, APPLE_SPRING_SNAPPY);
          scheduleOnRN(handleScrubEnd, r, success);
        })
        .onFinalize(() => {
          'worklet';
          if (!isDraggingSV.value) return;
          isDraggingSV.value = false;
          thumbScaleSV.value = reduceMotionSV.value ? 1 : withSpring(1, APPLE_SPRING_SNAPPY);
          scheduleOnRN(handleScrubEnd, dragRatioSV.value, false);
        }),
    [
      canScrubSV,
      dragRatioSV,
      durationSV,
      handleScrubEnd,
      handleScrubSec,
      handleScrubStart,
      isDraggingSV,
      lastScrubSecSV,
      progTrackWidthSV,
      reduceMotionSV,
      thumbScaleSV,
    ],
  );

  const progressFillAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scaleX: isDraggingSV.value ? dragRatioSV.value : progressSV.value }],
  }));

  const progressThumbAnimStyle = useAnimatedStyle(() => {
    const ratio = isDraggingSV.value ? dragRatioSV.value : progressSV.value;
    return {
      transform: [{ translateX: ratio * progTrackWidthSV.value }, { scale: thumbScaleSV.value }],
    };
  });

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
      seekFlashRef.current = null;
      setSeekFlash(null);
      dragLockRef.current = false;
      isDraggingSV.value = false;
      thumbScaleSV.value = 1;
      setIsDragging(false);
      setScrubSec(null);
      if (speedBoostPrevRateRef.current != null) {
        usePlayerStore.getState().setRate(speedBoostPrevRateRef.current);
        speedBoostPrevRateRef.current = null;
        setSpeedBoostRate(null);
      }
      longPressHandledRef.current = false;
    };
  }, [showControls, source?.url, isDraggingSV, thumbScaleSV]);

  const toggleControlsVisibility = useCallback(() => {
    if (kbVisibleRef.current) {
      Keyboard.dismiss();
      showControls();
      return;
    }
    if (dragLockRef.current) {
      showControls();
      return;
    }
    const s = usePlayerStore.getState();
    if (
      s.controlsVisible &&
      s.state === 'playing' &&
      !(pocketRef.current && s.source?.kind === 'live')
    ) {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      s.toggleControls(false);
    } else {
      showControls();
    }
  }, [showControls]);

  const applyDoubleTapSeek = useCallback((side: 'l' | 'r', now: number) => {
    const s = usePlayerStore.getState();
    const urlLower = String(s.source?.url || '').toLowerCase();
    if (
      s.cleanScreen ||
      s.source?.kind === 'live' ||
      isRtmpUrl(urlLower) ||
      urlLower.includes('.flv') ||
      s.duration <= 0 ||
      (s.state !== 'playing' && s.state !== 'paused')
    ) {
      return false;
    }
    const step = side === 'r' ? SEEK_STEP_SEC : -SEEK_STEP_SEC;
    const target = Math.max(0, Math.min(Math.max(0, s.duration - 0.3), s.position + step));
    s.setPosition(target);
    s.setSeekTarget(target);
    const prevFlash = seekFlashRef.current;
    const prevTotal =
      prevFlash && prevFlash.side === side && now < prevFlash.expiresAt ? prevFlash.delta : 0;
    const nextFlash = { side, delta: prevTotal + step, expiresAt: now + SEEK_FLASH_MS };
    seekFlashRef.current = nextFlash;
    setSeekFlash({ side: nextFlash.side, delta: nextFlash.delta });
    hapticSelection();
    if (seekFlashTimer.current) clearTimeout(seekFlashTimer.current);
    seekFlashTimer.current = setTimeout(() => {
      seekFlashRef.current = null;
      setSeekFlash(null);
    }, SEEK_FLASH_MS);
    return true;
  }, []);

  const onVideoTap = useCallback(
    (zone: 'l' | 'c' | 'r') => {
      const now = Date.now();
      const s = usePlayerStore.getState();
      const urlLower = String(s.source?.url || '').toLowerCase();
      const canSeek =
        !s.cleanScreen &&
        s.source?.kind !== 'live' &&
        !isRtmpUrl(urlLower) &&
        !urlLower.includes('.flv') &&
        s.duration > 0 &&
        (s.state === 'playing' || s.state === 'paused');

      if (tapTimer.current) {
        clearTimeout(tapTimer.current);
        tapTimer.current = null;
      }

      if (
        canSeek &&
        (zone === 'l' || zone === 'r') &&
        seekFlashRef.current &&
        seekFlashRef.current.side === zone &&
        now < seekFlashRef.current.expiresAt
      ) {
        tapRef.current = null;
        applyDoubleTapSeek(zone, now);
        return;
      }

      const prev = tapRef.current;
      if (prev && now - prev.t <= DOUBLE_TAP_WINDOW_MS && prev.zone === zone) {
        tapRef.current = null;
        if (canSeek && (zone === 'l' || zone === 'r')) {
          applyDoubleTapSeek(zone, now);
          return;
        }
        if (s.state === 'playing') s.setState('paused');
        else if (s.state === 'paused' || s.state === 'error') s.setState('playing');
        hapticSelection();
        showControls();
        return;
      }

      tapRef.current = { t: now, zone };
      tapTimer.current = setTimeout(() => {
        tapTimer.current = null;
        if (tapRef.current && tapRef.current.t === now) {
          tapRef.current = null;
          toggleControlsVisibility();
        }
      }, SINGLE_TAP_DELAY_MS);
    },
    [applyDoubleTapSeek, showControls, toggleControlsVisibility],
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
  const compactCtrlBtn = screenW < 400 ? styles.ctrlBtnCompact : null;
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
      const found = list.find((entry) => entry.url === downloadUrl) || null;
      setDlRecord((prev) => {
        if (prev === found) return prev;
        if (!prev || !found) return found;
        if (
          prev.id !== found.id ||
          prev.status !== found.status ||
          prev.localUri !== found.localUri
        ) {
          return found;
        }
        const prevPct = Math.round((prev.progress || 0) * 100);
        const nextPct = Math.round((found.progress || 0) * 100);
        if (Math.abs(nextPct - prevPct) < 2) return prev;
        return found;
      });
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

  const _uHint = String((source && source.url) || '').toLowerCase();
  const isLiveSource = Boolean(
    source &&
    (source.kind === 'live' ||
      (source.kind !== 'vod' && (isRtmpUrl(_uHint) || _uHint.includes('.flv')))),
  );

  const moreActions = useMemo(() => {
    const actions = pocket
      ? extraActions.filter(
          (action) => action.key !== 'gift' && !(action.key === 'rank' && pocket.onRankPress),
        )
      : isLiveSource
        ? extraActions.filter((action) => action.key !== 'gift')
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
  }, [
    dlActive,
    dlDone,
    dlPercent,
    downloadAvailable,
    extraActions,
    isLiveSource,
    runDownload,
    t,
    pocket,
  ]);

  const replayItems = pocket?.replayComments;
  const replaySourceKey = source?.liveId || source?.url || '';
  const replayFeedFrozen = seekFlash != null || isDragging;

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

  const rawSourceUrl = String(source?.url || '').toLowerCase();
  const isLiveChrome = Boolean(
    source &&
    (source.kind === 'live' ||
      (source.kind !== 'vod' && (isRtmpUrl(rawSourceUrl) || rawSourceUrl.includes('.flv')))),
  );
  const canCleanSnapshotChrome = Boolean(
    source &&
    isVideoSnapshotAvailable &&
    source.kind !== 'audio' &&
    !source.audioOnly &&
    !useWebKernel,
  );
  const hasLiveBarrageInputChrome = Boolean(pocket && isLiveChrome && barrageInput);
  const hasPocketGiftChrome = Boolean(
    isLiveChrome && extraActions.some((action) => action.key === 'gift'),
  );
  const pocketLiveCircleSize = screenW < 380 ? 40 : 42;
  const pocketLiveRowGap = screenW < 380 ? 8 : 10;
  const pocketRightBtnCount = hasLiveBarrageInputChrome
    ? (canCleanSnapshotChrome ? 1 : 0) + 1 + (hasPocketGiftChrome ? 1 : 0)
    : 0;
  const pocketRightEstimatedW =
    pocketRightBtnCount * pocketLiveCircleSize +
    Math.max(0, pocketRightBtnCount - 1) * pocketLiveRowGap;
  const pocketRightLayoutKey = `${pocketRightBtnCount}:${pocketLiveCircleSize}:${pocketLiveRowGap}`;

  const [barrageInputExpanded, setBarrageInputExpanded] = useState(false);
  const pocketInputExpanded = hasLiveBarrageInputChrome && barrageInputExpanded;
  const handleBarrageInputExpandChange = useCallback((expanded: boolean) => {
    setBarrageInputExpanded(expanded);
  }, []);
  const pocketBarrageBarHost = useMemo(
    () => ({
      onExpandChange: handleBarrageInputExpandChange,
      buttonSize: pocketLiveCircleSize,
      gap: pocketLiveRowGap,
    }),
    [handleBarrageInputExpandChange, pocketLiveCircleSize, pocketLiveRowGap],
  );

  const pocketActionsMeasuredWRef = useRef(0);
  const pocketActionsMeasuredKeyRef = useRef('');
  const pocketActionsCollapseSV = useSharedValue(0);
  const pocketActionsWidthSV = useSharedValue(pocketRightEstimatedW);
  const pocketRowGapSV = useSharedValue(pocketLiveRowGap);

  useEffect(() => {
    if (!hasLiveBarrageInputChrome) {
      setBarrageInputExpanded(false);
    }
  }, [hasLiveBarrageInputChrome]);

  useEffect(() => {
    if (!hasLiveBarrageInputChrome) {
      cancelAnimation(pocketActionsCollapseSV);
      pocketActionsCollapseSV.value = 0;
      return;
    }
    pocketRowGapSV.value = pocketLiveRowGap;
    if (!pocketInputExpanded) {
      pocketActionsWidthSV.value =
        pocketActionsMeasuredKeyRef.current === pocketRightLayoutKey &&
        pocketActionsMeasuredWRef.current > 0
          ? pocketActionsMeasuredWRef.current
          : pocketRightEstimatedW;
    }
  }, [
    hasLiveBarrageInputChrome,
    pocketInputExpanded,
    pocketLiveRowGap,
    pocketRightEstimatedW,
    pocketRightLayoutKey,
    pocketActionsCollapseSV,
    pocketActionsWidthSV,
    pocketRowGapSV,
  ]);

  useEffect(() => {
    const target = pocketInputExpanded ? 1 : 0;
    cancelAnimation(pocketActionsCollapseSV);
    if (reduceMotion) {
      pocketActionsCollapseSV.value = target;
      return;
    }
    pocketActionsCollapseSV.value = withSpring(
      target,
      pocketInputExpanded
        ? {
            damping: APPLE_SPRING_SNAPPY.damping + 2,
            stiffness: APPLE_SPRING_SNAPPY.stiffness,
            mass: APPLE_SPRING_SNAPPY.mass,
            overshootClamping: true,
          }
        : {
            damping: 24,
            stiffness: 340,
            mass: 0.72,
            overshootClamping: false,
          },
    );
  }, [pocketInputExpanded, reduceMotion, pocketActionsCollapseSV]);

  useEffect(
    () => () => {
      cancelAnimation(pocketActionsCollapseSV);
    },
    [pocketActionsCollapseSV],
  );

  const handlePocketRightActionsLayout = useCallback(
    (e: { nativeEvent: { layout: { width: number } } }) => {
      const w = e.nativeEvent.layout.width;
      if (w <= 0 || pocketInputExpanded) return;
      pocketActionsMeasuredWRef.current = w;
      pocketActionsMeasuredKeyRef.current = pocketRightLayoutKey;
      pocketActionsWidthSV.value = w;
    },
    [pocketInputExpanded, pocketRightLayoutKey, pocketActionsWidthSV],
  );

  const pocketRightActionsClipAnimStyle = useAnimatedStyle(() => {
    const p = pocketActionsCollapseSV.value;
    const widthFrac = Math.max(0, Math.min(1, 1 - p));
    return {
      width: pocketActionsWidthSV.value * widthFrac,
      marginLeft: pocketRowGapSV.value * widthFrac,
    };
  });

  const pocketRightActionsInnerAnimStyle = useAnimatedStyle(() => {
    const p = pocketActionsCollapseSV.value;
    const opacity = Math.max(0, Math.min(1, 1 - p * 1.35));
    return {
      opacity,
      transform: [{ translateX: -24 * p }, { scale: 1 - 0.28 * p }],
    };
  });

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
  const canSystemPip =
    (Platform.OS === 'android' || (Platform.OS === 'ios' && !useWebKernel)) &&
    source.kind !== 'audio' &&
    !source.audioOnly;

  const canClip = source.kind === 'vod' && !source.audioOnly && supportsClips;
  const trimLoop =
    onTrimAbLoop ??
    (canClip
      ? (startSec: number, endSec: number) => {
          setClipPreset([startSec, endSec]);
          setClipOpen(true);
        }
      : undefined);
  const runCleanSnapshot = () => {
    if (!canCleanSnapshot || snapshotBusyRef.current) return;
    snapshotBusyRef.current = true;
    const tag = getCaptureViewTag ? getCaptureViewTag() : 0;
    const hint = meta?.downloadName || meta?.title || pocket?.name || 'yaya_shot';
    cancelAnimation(shutterOpacity);
    if (reduceMotion) {
      shutterOpacity.value = 0;
    } else {
      shutterOpacity.value = 0.85;
      shutterOpacity.value = withTiming(0, { duration: 220, easing: APPLE_EASE });
    }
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
  const sheetAccent = pocket ? TINT : palette.tint;

  const handleToggleAbLoop = () => {
    const st = usePlayerStore.getState();
    const currentPos = isDragging && scrubSec != null ? scrubSec : st.position;
    if (st.abLoopStart == null) {
      st.setAbLoopStart(currentPos);
      showToast(t('已设 A 点 {time}', { time: formatPlayTime(currentPos) }));
      return;
    }
    if (st.abLoopEnd == null) {
      const a = Math.min(st.abLoopStart, currentPos);
      const b = Math.max(st.abLoopStart, currentPos);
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
        <Reanimated.View
          style={[
            styles.pocketTop,
            controlsAnimStyle,
            {
              top: insets.top + 4,
              left: Math.max(10, insets.left),
              right: Math.max(10, insets.right),
            },
          ]}
          pointerEvents={controlsVisible ? 'box-none' : 'none'}
        >
          <ScalePressable
            activeOpacity={pocket.onHostPress ? 0.78 : 1}
            disabled={!pocket.onHostPress}
            onPress={pocket.onHostPress}
            accessibilityRole={pocket.onHostPress ? 'button' : undefined}
            accessibilityLabel={pocket.onHostPress ? pocket.name || meta.title : undefined}
            style={[styles.pocketIdentity, useClearGlass && styles.clearGlassSurface]}
          >
            <ClearGlassBackdrop enabled={useClearGlass} radius={22} />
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
          </ScalePressable>
          <View style={{ flex: 1 }} />
          {pocket.audience ? (
            <DynamicPill style={[styles.pocketAudience, useClearGlass && styles.clearGlassSurface]}>
              <ClearGlassBackdrop enabled={useClearGlass} radius={16} interactive={false} />
              <MaterialCommunityIcons name="account-group-outline" size={16} color="#fff" />
              <SlidingNumber
                value={pocket.audience}
                allowFontScaling={false}
                style={styles.pocketAudienceText}
              />
            </DynamicPill>
          ) : null}
          {pocket.onRankPress ? (
            <ScalePressable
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
            </ScalePressable>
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
          <ScalePressable
            accessibilityLabel={t('关闭')}
            hitSlop={CLOSE_BTN_HIT_SLOP}
            style={[
              styles.pocketCircle,
              styles.pocketClose,
              useClearGlass && styles.clearGlassSurface,
            ]}
            onPress={() => {
              if (inline && fullscreen) usePlayerStore.getState().setFullscreen(false);
              else {
                if (fullscreen) usePlayerStore.getState().setFullscreen(false);
                if (onClose) onClose();
                else usePlayerStore.getState().close();
              }
            }}
          >
            <ClearGlassBackdrop enabled={useClearGlass} radius={20} />
            <MaterialCommunityIcons name="close" size={20} color="#fff" />
          </ScalePressable>
        </Reanimated.View>
      ) : !inline || fullscreen ? (
        <Reanimated.View
          style={[
            styles.topWrap,
            controlsAnimStyle,
            {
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
          <ScalePressable
            style={[styles.topBtn, useClearGlass && styles.clearGlassSurface]}
            hitSlop={TOP_BTN_HIT_SLOP}
            onPress={() => {
              if (inline && fullscreen) usePlayerStore.getState().setFullscreen(false);
              else {
                if (fullscreen) usePlayerStore.getState().setFullscreen(false);
                if (onClose) onClose();
                else usePlayerStore.getState().close();
              }
            }}
          >
            <ClearGlassBackdrop enabled={useClearGlass} radius={20} />
            <MaterialCommunityIcons
              name={inline ? 'chevron-down' : 'chevron-down'}
              size={24}
              color="#fff"
            />
          </ScalePressable>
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
          <ScalePressable
            style={[styles.topBtn, useClearGlass && styles.clearGlassSurface]}
            hitSlop={TOP_BTN_HIT_SLOP}
            onPress={() => setMoreVisible(true)}
          >
            <ClearGlassBackdrop enabled={useClearGlass} radius={20} />
            <MaterialCommunityIcons name="dots-horizontal" size={22} color="#fff" />
          </ScalePressable>
        </Reanimated.View>
      ) : null}

      {error
        ? (() => {
            const canSwitchKernel =
              (errorMeta ? errorMeta.allowWebFallback : true) &&
              features.kernelSwitch &&
              (!isRtmpUrl(source.url) || useWebKernel);
            const terminal = !!errorMeta?.terminal;
            const errorMaxH = Math.max(150, screenH - insets.top - insets.bottom - 104);
            return (
              <View
                style={[
                  styles.errorOverlay,
                  {
                    paddingTop: insets.top + 48,
                    paddingBottom: Math.max(insets.bottom, 12) + 56,
                    paddingLeft: Math.max(24, insets.left + 12),
                    paddingRight: Math.max(24, insets.right + 12),
                  },
                ]}
                pointerEvents="box-none"
              >
                <View
                  style={[styles.errorWrap, { maxHeight: errorMaxH }]}
                  accessibilityRole="alert"
                >
                  <ScrollView
                    bounces={false}
                    showsVerticalScrollIndicator={false}
                    contentContainerStyle={styles.errorScrollContent}
                  >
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
                      <ScalePressable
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
                      </ScalePressable>
                      {canSwitchKernel ? (
                        <ScalePressable
                          style={styles.errorAltBtn}
                          activeOpacity={0.82}
                          accessibilityRole="button"
                          accessibilityLabel={
                            useWebKernel ? t('切回原生播放器') : t('切换网页播放器')
                          }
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
                        </ScalePressable>
                      ) : null}
                    </View>
                  </ScrollView>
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
        <Reanimated.View
          entering={reduceMotion ? undefined : FadeIn.duration(140)}
          exiting={reduceMotion ? undefined : FadeOut.duration(120)}
          style={[styles.speedBoostWrap, { top: insets.top + 52 }]}
          pointerEvents="none"
        >
          <View style={[styles.speedBoostPill, useClearGlass && styles.clearGlassSurface]}>
            <ClearGlassBackdrop enabled={useClearGlass} radius={18} interactive={false} />
            <MaterialCommunityIcons name="fast-forward" size={16} color={TINT} />
            <Text style={styles.speedBoostText}>
              {t('{rate}x 快进中', { rate: speedBoostRate.toFixed(1) })}
            </Text>
          </View>
        </Reanimated.View>
      ) : null}

      {seekFlash != null ? (
        <Reanimated.View
          key={seekFlash.side}
          entering={reduceMotion ? undefined : FadeIn.duration(110)}
          exiting={reduceMotion ? undefined : FadeOut.duration(180)}
          style={[
            styles.seekFlashWrap,
            seekFlash.side === 'l' ? styles.seekFlashLeft : styles.seekFlashRight,
          ]}
          pointerEvents="none"
        >
          <View style={[styles.seekFlashPill, useClearGlass && styles.clearGlassSurface]}>
            <ClearGlassBackdrop enabled={useClearGlass} radius={18} interactive={false} />
            <MaterialCommunityIcons
              name={seekFlash.side === 'r' ? 'fast-forward' : 'rewind'}
              size={22}
              color="#fff"
            />
            <Text style={styles.seekFlashText}>
              {seekFlash.delta > 0 ? `+${seekFlash.delta}s` : `${seekFlash.delta}s`}
            </Text>
          </View>
        </Reanimated.View>
      ) : null}

      <Pressable
        style={StyleSheet.absoluteFill}
        delayLongPress={360}
        onLayout={(e) => {
          videoTapWidthRef.current = e.nativeEvent.layout.width;
        }}
        onPressIn={() => {
          longPressHandledRef.current = false;
        }}
        onLongPress={() => {
          const st = usePlayerStore.getState();
          if (isLive || cardMode || features?.rate === false || st.cleanScreen) return;
          if (st.state !== 'playing') return;
          if (tapTimer.current) {
            clearTimeout(tapTimer.current);
            tapTimer.current = null;
          }
          tapRef.current = null;
          const prevRate = st.rate || 1;
          const nextBoost = prevRate >= 3 ? 5 : prevRate >= 2 ? 3 : 2;
          speedBoostPrevRateRef.current = prevRate;
          longPressHandledRef.current = true;
          hapticLight();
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
            if (kbVisibleRef.current) {
              Keyboard.dismiss();
            }
            if (source.kind === 'audio' || source.audioOnly) {
              togglePlay();
              return;
            }

            usePlayerStore.getState().setFullscreen(true);
            return;
          }
          if (inline) {
            if (kbVisibleRef.current) {
              Keyboard.dismiss();
            }
            showControls();
            return;
          }
          const tapW = videoTapWidthRef.current > 0 ? videoTapWidthRef.current : screenW;
          const x = e.nativeEvent.locationX ?? 0;
          const ratio = tapW > 0 ? x / tapW : 0.5;
          onVideoTap(ratio < 0.35 ? 'l' : ratio > 0.65 ? 'r' : 'c');
        }}
      />
      {topControlsSlot && !cardMode ? (
        <Reanimated.View
          style={[StyleSheet.absoluteFill, controlsAnimStyle, { zIndex: 14 }]}
          pointerEvents={controlsVisible ? 'box-none' : 'none'}
        >
          {topControlsSlot}
        </Reanimated.View>
      ) : null}
      {dockedVideoBottom != null && !fullscreen && !cardMode ? (
        <Reanimated.View
          style={[
            styles.dockedFsWrap,
            controlsAnimStyle,
            {
              top: dockedVideoBottom + 8,
              right: Math.max(12, insets.right),
            },
          ]}
          pointerEvents={controlsVisible ? 'box-none' : 'none'}
        >
          <ScalePressable
            style={[styles.dockedFsBtn, useClearGlass && styles.clearGlassSurface]}
            hitSlop={DOCKED_FS_HIT_SLOP}
            onPress={toggleFullscreen}
            activeOpacity={0.8}
            accessibilityLabel={t('全屏')}
          >
            <ClearGlassBackdrop enabled={useClearGlass} radius={16} />
            <MaterialCommunityIcons name="fullscreen" size={16} color="#fff" />
            <Text allowFontScaling={false} style={styles.dockedFsText}>
              {t('全屏')}
            </Text>
          </ScalePressable>
        </Reanimated.View>
      ) : null}
      {pocket &&
      danmakuOn &&
      danmakuEnabled &&
      !cardMode &&
      !clipOpen &&
      (replayItems ? replayItems.length > 0 : Boolean(pocket.comments?.length))
        ? (() => {
            const pocketCommentBottom =
              (iosKbOpen ? 0 : Math.max(insets.bottom, 10)) +
              (controlsVisible ? (isLive ? 56 : 120) : 16) +
              kbLift;
            const dockedCommentTop =
              dockedVideoBottom != null
                ? Math.min(
                    dockedVideoBottom + 44,
                    Math.max(insets.top + 60, screenH - pocketCommentBottom - 120),
                  )
                : undefined;
            if (replayItems) {
              return (
                <ReplayPocketCommentFeed
                  key={source.liveId || source.url}
                  replayItems={replayItems}
                  replaySourceKey={replaySourceKey}
                  replayFeedFrozen={replayFeedFrozen}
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
            }
            return (
              <PocketCommentFeed
                key={source.liveId || source.url}
                comments={pocket.comments || []}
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
      {!cardMode && !clipOpen ? (
        <View style={StyleSheet.absoluteFill} pointerEvents={controlsVisible ? 'box-none' : 'none'}>
          <Reanimated.View pointerEvents="none" style={controlsAnimStyle}>
            <LinearGradient
              colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.68)']}
              style={styles.bottomShade}
            />
          </Reanimated.View>
          <Reanimated.View
            style={[
              styles.dockWrap,
              controlsAnimStyle,
              {
                paddingLeft: Math.max(16, insets.left),
                paddingRight: Math.max(16, insets.right),
                paddingBottom:
                  (iosKbOpen ? 0 : Math.max(insets.bottom, Math.round(10 * dockScale))) +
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
                    <ScalePressable
                      style={styles.abPill}
                      hitSlop={AB_PILL_HIT_SLOP}
                      onPress={handleToggleAbLoop}
                      activeOpacity={0.8}
                    >
                      <MaterialCommunityIcons name="repeat" size={12} color={TINT} />
                      <Text style={styles.abPillText}>
                        {abLoopEnd == null
                          ? `A ${formatPlayTime(abLoopStart)} · ${t('点按设 B 点')}`
                          : `A-B ${formatPlayTime(abLoopStart)} ~ ${formatPlayTime(abLoopEnd)}`}
                      </Text>
                    </ScalePressable>
                    {abLoopEnd != null && trimLoop ? (
                      <ScalePressable
                        style={styles.abTrimBtn}
                        hitSlop={AB_PILL_HIT_SLOP}
                        onPress={() => trimLoop(abLoopStart, abLoopEnd)}
                        activeOpacity={0.8}
                      >
                        <MaterialCommunityIcons name="content-cut" size={12} color={ON_TINT} />
                        <Text style={styles.abTrimText}>{t('裁剪片段')}</Text>
                      </ScalePressable>
                    ) : null}
                    <ScalePressable
                      style={styles.abPillClose}
                      onPress={() => {
                        usePlayerStore.getState().clearAbLoop();
                        showToast(t('已取消 A-B 循环'));
                      }}
                      hitSlop={AB_CLOSE_HIT_SLOP}
                    >
                      <MaterialCommunityIcons name="close" size={13} color="#fff" />
                    </ScalePressable>
                  </View>
                ) : null}
                <View style={styles.progressRow}>
                  <PlayerTimeLabel isDragging={isDragging} scrubSec={scrubSec} />
                  {(() => {
                    const bar = (
                      <GestureDetector gesture={scrubGesture}>
                        <View
                          style={styles.progressTouch}
                          onLayout={(e) => {
                            progTrackWidthSV.value = e.nativeEvent.layout.width;
                          }}
                        >
                          {duration > 0 ? heatmapStrip : null}
                          <View style={styles.progressTrackBg}>
                            <Reanimated.View
                              pointerEvents="none"
                              style={[styles.progressFill, progressFillAnimStyle]}
                            />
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
                          <Reanimated.View
                            pointerEvents="none"
                            style={[styles.progressThumb, progressThumbAnimStyle]}
                          />
                        </View>
                      </GestureDetector>
                    );
                    return inline && fullscreen ? (
                      <GestureHandlerRootView style={styles.progressTouchRoot}>
                        {bar}
                      </GestureHandlerRootView>
                    ) : (
                      bar
                    );
                  })()}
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
              (() => {
                const hasLiveBarrageInput = Boolean(isLive && barrageInput);
                const showPocketDownload = !isLive && downloadAvailable;
                const showPocketClip = !isLive && canClip && !narrowChrome;
                const showPocketSearch = !isLive && Boolean(replayItems && replayItems.length > 0);
                const showPocketFullscreen =
                  !isLive && (!inline || fullscreen) && (detectedLandscape || fullscreen);
                const giftAction = isLive
                  ? extraActions.find((action) => action.key === 'gift')
                  : undefined;
                const showPocketGift = Boolean(giftAction);
                const showPocketClean = !isLive;
                const pocketBtnCount =
                  (hasLiveBarrageInput ? 0 : 1) +
                  (showPocketDownload ? 1 : 0) +
                  (showPocketClip ? 1 : 0) +
                  (canCleanSnapshot ? 1 : 0) +
                  (showPocketSearch ? 1 : 0) +
                  (showPocketFullscreen ? 1 : 0) +
                  1 +
                  (showPocketGift || showPocketClean ? 1 : 0);
                const pocketAvailW = Math.max(
                  240,
                  screenW - Math.max(16, insets.left) - Math.max(16, insets.right),
                );
                const pocketUseSpacer =
                  !hasLiveBarrageInput &&
                  pocketBtnCount * 42 + (pocketBtnCount + 1) * 10 <= pocketAvailW;
                const pocketCircleSize = hasLiveBarrageInput
                  ? screenW < 380
                    ? 40
                    : 42
                  : pocketUseSpacer
                    ? 42
                    : Math.max(
                        34,
                        Math.min(
                          42,
                          Math.floor(
                            (pocketAvailW - Math.max(0, pocketBtnCount - 1) * 6) /
                              Math.max(1, pocketBtnCount),
                          ),
                        ),
                      );
                const pocketCircleRadius = pocketCircleSize / 2;
                const pocketCircleDyn =
                  pocketCircleSize !== 42
                    ? {
                        width: pocketCircleSize,
                        height: pocketCircleSize,
                        borderRadius: pocketCircleRadius,
                      }
                    : null;
                const pocketRowDyn = hasLiveBarrageInput
                  ? { gap: 0 }
                  : pocketUseSpacer
                    ? null
                    : { justifyContent: 'space-between' as const, gap: 0 };
                const pocketBtnStyle = [
                  styles.pocketCircle,
                  pocketCircleDyn,
                  useClearGlass && styles.clearGlassSurface,
                ];
                const pocketCameraBtn = canCleanSnapshot ? (
                  <ScalePressable
                    style={pocketBtnStyle}
                    hitSlop={CTRL_BTN_HIT_SLOP}
                    onPress={runCleanSnapshot}
                    accessibilityLabel={t('纯净截图')}
                  >
                    <ClearGlassBackdrop enabled={useClearGlass} radius={pocketCircleRadius} />
                    <MaterialCommunityIcons name="camera-outline" size={22} color="#fff" />
                  </ScalePressable>
                ) : null;
                const pocketMoreBtn = (
                  <ScalePressable
                    style={pocketBtnStyle}
                    hitSlop={CTRL_BTN_HIT_SLOP}
                    onPress={() => setMoreVisible(true)}
                    accessibilityLabel={t('更多')}
                  >
                    <ClearGlassBackdrop enabled={useClearGlass} radius={pocketCircleRadius} />
                    <MaterialCommunityIcons name="dots-vertical" size={24} color="#fff" />
                  </ScalePressable>
                );
                const pocketGiftOrCleanBtn = giftAction ? (
                  <ScalePressable
                    style={pocketBtnStyle}
                    hitSlop={CTRL_BTN_HIT_SLOP}
                    onPress={() => giftAction.onPress()}
                    accessibilityLabel={t('礼物')}
                  >
                    <ClearGlassBackdrop enabled={useClearGlass} radius={pocketCircleRadius} />
                    <MaterialCommunityIcons name="gift-outline" size={24} color="#fff" />
                  </ScalePressable>
                ) : showPocketClean ? (
                  <ScalePressable
                    style={pocketBtnStyle}
                    hitSlop={CTRL_BTN_HIT_SLOP}
                    onPress={() => {
                      clearGiftEffectQueue();
                      usePlayerStore.getState().setCleanScreen(true);
                    }}
                    accessibilityLabel={t('清屏播放')}
                  >
                    <ClearGlassBackdrop enabled={useClearGlass} radius={pocketCircleRadius} />
                    <MaterialCommunityIcons name="eye-off-outline" size={23} color="#fff" />
                  </ScalePressable>
                ) : null;
                return (
                  <View style={[styles.pocketBottomRow, pocketRowDyn]}>
                    {hasLiveBarrageInput ? (
                      <>
                        <PocketBarrageBarContext.Provider value={pocketBarrageBarHost}>
                          <View style={styles.pocketInputWrap}>{barrageInput}</View>
                        </PocketBarrageBarContext.Provider>
                        <Reanimated.View
                          style={[styles.pocketRightActionsClip, pocketRightActionsClipAnimStyle]}
                          pointerEvents={pocketInputExpanded ? 'none' : 'auto'}
                          accessibilityElementsHidden={pocketInputExpanded}
                          importantForAccessibility={
                            pocketInputExpanded ? 'no-hide-descendants' : 'auto'
                          }
                        >
                          <Reanimated.View
                            style={[
                              styles.pocketRightActionsInner,
                              { gap: pocketLiveRowGap },
                              pocketRightActionsInnerAnimStyle,
                            ]}
                            onLayout={handlePocketRightActionsLayout}
                          >
                            {pocketCameraBtn}
                            {pocketMoreBtn}
                            {pocketGiftOrCleanBtn}
                          </Reanimated.View>
                        </Reanimated.View>
                      </>
                    ) : (
                      <>
                        <ScalePressable
                          style={pocketBtnStyle}
                          hitSlop={CTRL_BTN_HIT_SLOP}
                          onPress={togglePlay}
                          accessibilityLabel={playing ? t('暂停') : t('播放')}
                        >
                          <ClearGlassBackdrop enabled={useClearGlass} radius={pocketCircleRadius} />
                          <MaterialCommunityIcons
                            name={playing ? 'pause' : 'play'}
                            size={23}
                            color="#fff"
                          />
                        </ScalePressable>
                        {pocketUseSpacer ? <View style={{ flex: 1 }} /> : null}
                        {showPocketDownload ? (
                          <ScalePressable
                            style={pocketBtnStyle}
                            hitSlop={CTRL_BTN_HIT_SLOP}
                            onPress={() => void runDownload()}
                            accessibilityLabel={t('下载录播')}
                          >
                            <ClearGlassBackdrop
                              enabled={useClearGlass}
                              radius={pocketCircleRadius}
                            />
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
                          </ScalePressable>
                        ) : null}
                        {showPocketClip ? (
                          <ScalePressable
                            style={pocketBtnStyle}
                            hitSlop={CTRL_BTN_HIT_SLOP}
                            onPress={() => {
                              setClipPreset(null);
                              setClipOpen(true);
                            }}
                            accessibilityLabel={t('裁剪片段')}
                          >
                            <ClearGlassBackdrop
                              enabled={useClearGlass}
                              radius={pocketCircleRadius}
                            />
                            <MaterialCommunityIcons name="content-cut" size={20} color="#fff" />
                          </ScalePressable>
                        ) : null}
                        {pocketCameraBtn}
                        {showPocketSearch ? (
                          <ScalePressable
                            style={pocketBtnStyle}
                            hitSlop={CTRL_BTN_HIT_SLOP}
                            onPress={() => setDanmakuSearchVisible(true)}
                            accessibilityLabel={t('搜弹幕空降')}
                          >
                            <ClearGlassBackdrop
                              enabled={useClearGlass}
                              radius={pocketCircleRadius}
                            />
                            <MaterialCommunityIcons name="magnify" size={22} color="#fff" />
                          </ScalePressable>
                        ) : null}
                        {showPocketFullscreen ? (
                          <ScalePressable
                            style={pocketBtnStyle}
                            hitSlop={CTRL_BTN_HIT_SLOP}
                            onPress={toggleFullscreen}
                            accessibilityLabel={t(fullscreen ? '退出全屏' : '横屏')}
                          >
                            <ClearGlassBackdrop
                              enabled={useClearGlass}
                              radius={pocketCircleRadius}
                            />
                            <MaterialCommunityIcons
                              name={fullscreen ? 'fullscreen-exit' : 'fullscreen'}
                              size={22}
                              color={fullscreen ? TINT : '#fff'}
                            />
                          </ScalePressable>
                        ) : null}
                        {pocketMoreBtn}
                        {pocketGiftOrCleanBtn}
                      </>
                    )}
                  </View>
                );
              })()
            ) : (
              <View style={styles.ctrlRow}>
                <ScalePressable style={styles.playBtn} onPress={togglePlay} activeOpacity={0.85}>
                  <MaterialCommunityIcons
                    name={playing ? 'pause' : 'play'}
                    size={24}
                    color="#16181c"
                    style={!playing ? { marginLeft: 3 } : undefined}
                  />
                </ScalePressable>
                <Text style={styles.ctrlHintText} numberOfLines={1}>
                  {source.audioOnly ? t('纯音频') : ''}
                </Text>
                <View style={{ flex: 1 }} />
                {features.rate && !isLive && !useWebKernel ? (
                  <ScalePressable
                    style={[styles.ctrlBtn, compactCtrlBtn]}
                    hitSlop={CTRL_BTN_HIT_SLOP}
                    onPress={() => setRateSheetVisible(true)}
                    activeOpacity={0.75}
                  >
                    <Text style={[styles.rateText, rate !== 1 && { color: TINT }]}>{rate}x</Text>
                  </ScalePressable>
                ) : null}
                {features.danmaku && !useWebKernel ? (
                  <ScalePressable
                    style={[styles.ctrlBtn, compactCtrlBtn]}
                    hitSlop={CTRL_BTN_HIT_SLOP}
                    onPress={toggleDanmaku}
                    activeOpacity={0.75}
                  >
                    <MaterialCommunityIcons
                      name={danmakuOn ? 'comment-text-multiple' : 'comment-text-multiple-outline'}
                      size={20}
                      color={danmakuOn ? TINT : 'rgba(255,255,255,0.9)'}
                    />
                  </ScalePressable>
                ) : null}

                {(() => {
                  const giftAction = isLive
                    ? extraActions.find((a) => a.key === 'gift')
                    : undefined;
                  if (!giftAction) return null;
                  return (
                    <ScalePressable
                      style={[styles.ctrlBtn, compactCtrlBtn]}
                      hitSlop={CTRL_BTN_HIT_SLOP}
                      onPress={() => {
                        giftAction.onPress();
                        showControls();
                      }}
                      activeOpacity={0.75}
                      accessibilityLabel={giftAction.label}
                    >
                      <MaterialCommunityIcons name="gift-outline" size={20} color={TINT} />
                    </ScalePressable>
                  );
                })()}
                {(() => {
                  const pipAction = extraActions.find((a) => a.key === 'pip');
                  if (!pipAction) return null;
                  return (
                    <ScalePressable
                      style={[styles.ctrlBtn, compactCtrlBtn]}
                      hitSlop={CTRL_BTN_HIT_SLOP}
                      onPress={() => {
                        pipAction.onPress();
                        showControls();
                      }}
                      activeOpacity={0.75}
                      accessibilityLabel={pipAction.label}
                    >
                      <MaterialCommunityIcons
                        name="picture-in-picture-bottom-right-outline"
                        size={20}
                        color="rgba(255,255,255,0.92)"
                      />
                    </ScalePressable>
                  );
                })()}
                {!isLive && showInlineDownload ? (
                  <ScalePressable
                    style={[styles.ctrlBtn, compactCtrlBtn]}
                    hitSlop={CTRL_BTN_HIT_SLOP}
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
                  </ScalePressable>
                ) : null}
                {!isLive && canClip && !narrowChrome ? (
                  <ScalePressable
                    style={[styles.ctrlBtn, compactCtrlBtn]}
                    hitSlop={CTRL_BTN_HIT_SLOP}
                    onPress={() => {
                      setClipPreset(null);
                      setClipOpen(true);
                    }}
                    activeOpacity={0.75}
                    accessibilityLabel={t('裁剪片段')}
                  >
                    <MaterialCommunityIcons
                      name="content-cut"
                      size={19}
                      color="rgba(255,255,255,0.92)"
                    />
                  </ScalePressable>
                ) : null}
                {canCleanSnapshot ? (
                  <ScalePressable
                    style={[styles.ctrlBtn, compactCtrlBtn]}
                    hitSlop={CTRL_BTN_HIT_SLOP}
                    onPress={runCleanSnapshot}
                    activeOpacity={0.75}
                    accessibilityLabel={t('纯净截图')}
                  >
                    <MaterialCommunityIcons
                      name="camera-outline"
                      size={20}
                      color="rgba(255,255,255,0.92)"
                    />
                  </ScalePressable>
                ) : null}
                {!isLive && replayItems && replayItems.length > 0 ? (
                  <ScalePressable
                    style={[styles.ctrlBtn, compactCtrlBtn]}
                    hitSlop={CTRL_BTN_HIT_SLOP}
                    onPress={() => setDanmakuSearchVisible(true)}
                    activeOpacity={0.75}
                    accessibilityLabel={t('搜弹幕空降')}
                  >
                    <MaterialCommunityIcons
                      name="magnify"
                      size={20}
                      color="rgba(255,255,255,0.92)"
                    />
                  </ScalePressable>
                ) : null}
                {!inline || fullscreen ? (
                  <ScalePressable
                    style={[styles.ctrlBtn, compactCtrlBtn]}
                    hitSlop={CTRL_BTN_HIT_SLOP}
                    onPress={toggleFullscreen}
                    activeOpacity={0.75}
                  >
                    <MaterialCommunityIcons
                      name={fullscreen ? 'fullscreen-exit' : 'fullscreen'}
                      size={21}
                      color="rgba(255,255,255,0.92)"
                    />
                  </ScalePressable>
                ) : null}
              </View>
            )}
          </Reanimated.View>
        </View>
      ) : null}

      <AppleBottomSheet
        visible={rateSheetVisible}
        onClose={() => setRateSheetVisible(false)}
        backdropColor="rgba(0,0,0,0.45)"
        radius={22}
        sheetStyle={[
          styles.rateSheet,
          {
            backgroundColor: palette.surface,
            paddingLeft: Math.max(16, insets.left),
            paddingRight: Math.max(16, insets.right),
            paddingBottom: Math.max(22, insets.bottom + 12),
          },
        ]}
      >
        <Text style={[styles.rateSheetTitle, { color: palette.labelSecondary }]}>
          {t('播放速度')}
        </Text>
        <View style={styles.rateGrid}>
          {RATES.map((r) => (
            <ScalePressable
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
              pressedScale={0.95}
            >
              <Text
                style={[styles.rateChipText, { color: rate === r ? palette.tint : palette.label }]}
              >
                {r}x
              </Text>
            </ScalePressable>
          ))}
        </View>
      </AppleBottomSheet>

      {canClip ? (
        <ReplayClipStudio
          key={`clip:${openToken}`}
          visible={clipOpen}
          onClose={() => {
            setClipOpen(false);
            setClipPreset(null);
          }}
          source={source}
          name={meta?.title || 'clip'}
          presetRange={clipPreset}
        />
      ) : null}
      <AppleBottomSheet
        visible={moreVisible}
        onClose={() => setMoreVisible(false)}
        backdropColor="rgba(0,0,0,0.5)"
        radius={22}
        handleColor={pocket ? 'rgba(255,255,255,0.28)' : undefined}
        sheetStyle={[
          styles.morePanel,
          {
            backgroundColor: pocket ? '#181923' : palette.surface,
            paddingLeft: Math.max(0, insets.left - 4),
            paddingRight: Math.max(0, insets.right - 4),
            paddingBottom: Math.max(insets.bottom, 22),
          },
        ]}
      >
        {!pocket && (
          <View style={styles.moreHeader}>
            <Text style={[styles.moreTitle, { color: palette.label }]}>{t('播放器功能')}</Text>
            <ScalePressable
              onPress={() => setMoreVisible(false)}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              pressedScale={0.9}
              accessibilityRole="button"
              accessibilityLabel={t('关闭')}
            >
              <MaterialCommunityIcons name="close" size={20} color={palette.labelSecondary} />
            </ScalePressable>
          </View>
        )}
        <ScrollView style={{ maxHeight: Math.round(screenH * (screenW > screenH ? 0.78 : 0.6)) }}>
          <View style={styles.moreGrid}>
            {canClip ? (
              <ScalePressable
                accessibilityRole="button"
                style={styles.moreItem}
                onPress={() => {
                  setMoreVisible(false);
                  setClipPreset(null);
                  setClipOpen(true);
                }}
              >
                <MaterialCommunityIcons
                  name="content-cut"
                  size={pocket ? 28 : 22}
                  color={pocket ? '#fff' : palette.label}
                />
                <Text
                  style={[
                    styles.moreLabel,
                    pocket ? styles.pocketMoreLabel : { color: palette.label },
                  ]}
                >
                  {t('裁剪片段')}
                </Text>
              </ScalePressable>
            ) : null}
            {pocket && features.danmaku ? (
              <ScalePressable
                style={styles.moreItem}
                onPress={() => {
                  toggleDanmaku();
                  setMoreVisible(false);
                }}
              >
                <MaterialCommunityIcons
                  name={
                    danmakuOn && danmakuEnabled ? 'comment-off-outline' : 'comment-text-outline'
                  }
                  size={28}
                  color={danmakuOn && danmakuEnabled ? '#fff' : '#9294a0'}
                />
                <Text style={[styles.moreLabel, styles.pocketMoreLabel]}>
                  {t(danmakuOn && danmakuEnabled ? '屏蔽弹幕' : '显示弹幕')}
                </Text>
              </ScalePressable>
            ) : null}
            {pocket && isLive ? (
              <ScalePressable
                style={styles.moreItem}
                accessibilityRole="switch"
                accessibilityState={{ checked: showPkScores }}
                accessibilityLabel={t('PK贡献值')}
                onPress={() => {
                  usePlayerStore.getState().togglePkScores();
                  setMoreVisible(false);
                  if (!showPkScores) showToast(t('已开启，收到连麦或 PK 分数后显示'));
                }}
              >
                <MaterialCommunityIcons
                  name={showPkScores ? 'toggle-switch' : 'toggle-switch-off-outline'}
                  size={28}
                  color={showPkScores ? '#fff' : '#aaaab4'}
                />
                <Text style={[styles.moreLabel, styles.pocketMoreLabel]}>{t('PK贡献值')}</Text>
              </ScalePressable>
            ) : null}
            {pocket && isLive ? (
              <ScalePressable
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
              </ScalePressable>
            ) : null}
            {pocket && isLive ? (
              <ScalePressable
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
              </ScalePressable>
            ) : null}
            {pocket && Platform.OS === 'android' ? (
              <ScalePressable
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
              </ScalePressable>
            ) : null}
            {pocket && isLive ? (
              <ScalePressable
                style={styles.moreItem}
                onPress={() => {
                  setMoreVisible(false);
                  togglePlay();
                }}
              >
                <MaterialCommunityIcons name={playing ? 'pause' : 'play'} size={28} color="#fff" />
                <Text style={[styles.moreLabel, styles.pocketMoreLabel]}>
                  {t(playing ? '暂停' : '播放')}
                </Text>
              </ScalePressable>
            ) : null}
            {pocket && (!inline || fullscreen) ? (
              <ScalePressable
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
              </ScalePressable>
            ) : null}
            {pocket && isLive ? (
              <ScalePressable
                style={styles.moreItem}
                onPress={() => {
                  setMoreVisible(false);
                  clearGiftEffectQueue();
                  usePlayerStore.getState().setCleanScreen(true);
                }}
              >
                <MaterialCommunityIcons name="eye-off-outline" size={28} color="#fff" />
                <Text style={[styles.moreLabel, styles.pocketMoreLabel]}>{t('清屏播放')}</Text>
              </ScalePressable>
            ) : null}
            {pocket && features.rate && !isLive && !useWebKernel ? (
              <ScalePressable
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
              </ScalePressable>
            ) : null}

            <ScalePressable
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
              <Text style={[styles.moreLabel, { color: pocket ? '#fff' : palette.labelSecondary }]}>
                {rotateDeg ? t('旋转 {deg}°', { deg: rotateDeg }) : t('旋转')}
              </Text>
            </ScalePressable>
            <ScalePressable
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
              <Text style={[styles.moreLabel, { color: pocket ? '#fff' : palette.labelSecondary }]}>
                {mirrorMode === 'none'
                  ? t('镜像')
                  : mirrorMode === 'horizontal'
                    ? t('水平镜像')
                    : t('垂直镜像')}
              </Text>
            </ScalePressable>
            {!isLive && replayItems && replayItems.length > 0 ? (
              <ScalePressable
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
                  style={[styles.moreLabel, { color: pocket ? '#fff' : palette.labelSecondary }]}
                >
                  {t('搜弹幕空降')}
                </Text>
              </ScalePressable>
            ) : null}
            {!isLive && duration > 0 && !useWebKernel ? (
              <ScalePressable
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
                    abLoopStart != null ? sheetAccent : pocket ? '#fff' : palette.labelSecondary
                  }
                />
                <Text
                  style={[
                    styles.moreLabel,
                    {
                      color:
                        abLoopStart != null
                          ? sheetAccent
                          : pocket
                            ? '#fff'
                            : palette.labelSecondary,
                    },
                  ]}
                >
                  {abLoopStart == null
                    ? t('设 A-B 循环')
                    : abLoopEnd == null
                      ? t('设置 B 点')
                      : t('取消 A-B 循环')}
                </Text>
              </ScalePressable>
            ) : null}
            {canSystemPip ? (
              <ScalePressable
                style={styles.moreItem}
                onPress={() => {
                  setMoreVisible(false);
                  const ok = enterPipMode();
                  if (!ok) {
                    showToast(t('当前系统或容器不支持跨应用小窗，可使用分屏或应用内小窗'));
                  }
                }}
                accessibilityLabel={t('系统画中画')}
              >
                <MaterialCommunityIcons
                  name="picture-in-picture-top-right-outline"
                  size={pocket ? 28 : 22}
                  color={pocket ? '#fff' : palette.labelSecondary}
                />
                <Text
                  style={[styles.moreLabel, { color: pocket ? '#fff' : palette.labelSecondary }]}
                >
                  {t('系统画中画')}
                </Text>
              </ScalePressable>
            ) : null}
            {moreActions.map((action) => (
              <ScalePressable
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
                  color={action.active ? palette.tint : pocket ? '#fff' : palette.labelSecondary}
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
              </ScalePressable>
            ))}
            {canCleanSnapshot ? (
              <ScalePressable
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
                  style={[styles.moreLabel, { color: pocket ? '#fff' : palette.labelSecondary }]}
                >
                  {t('纯净截图')}
                </Text>
              </ScalePressable>
            ) : null}
            {features.kernelSwitch && (!isRtmpUrl(source.url) || useWebKernel) ? (
              <ScalePressable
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
                  style={[styles.moreLabel, { color: pocket ? '#fff' : palette.labelSecondary }]}
                >
                  {useWebKernel ? t('切回原生播放器') : t('切换网页播放器')}
                </Text>
              </ScalePressable>
            ) : null}
          </View>
        </ScrollView>
      </AppleBottomSheet>
      <Reanimated.View pointerEvents="none" style={[styles.shutterFlash, shutterAnimStyle]} />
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
          <ScalePressable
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
          </ScalePressable>
          <ScalePressable
            onPress={() => setSnapshotPreview(null)}
            hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
          >
            <MaterialCommunityIcons name="close" size={16} color="rgba(255,255,255,0.72)" />
          </ScalePressable>
        </View>
      ) : null}
      <AppleBottomSheet
        visible={danmakuSearchVisible}
        onClose={() => {
          Keyboard.dismiss();
          setDanmakuSearchVisible(false);
        }}
        backdropColor="rgba(0,0,0,0.5)"
        radius={22}
        handleColor={pocket ? 'rgba(255,255,255,0.28)' : undefined}
        sheetStyle={[
          styles.danmakuSearchPanel,
          {
            backgroundColor: pocket ? '#181923' : palette.surface,
            paddingLeft: Math.max(0, insets.left),
            paddingRight: Math.max(0, insets.right),
            paddingBottom: kbHeight > 0 ? kbHeight + 12 : Math.max(insets.bottom, 20),
          },
        ]}
      >
        <View style={styles.moreHeader}>
          <Text style={[styles.moreTitle, { color: pocket ? '#fff' : palette.label }]}>
            {t('搜弹幕空降')}
          </Text>
          <ScalePressable
            onPress={() => {
              Keyboard.dismiss();
              setDanmakuSearchVisible(false);
            }}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            pressedScale={0.9}
            accessibilityRole="button"
            accessibilityLabel={t('关闭')}
          >
            <MaterialCommunityIcons
              name="close"
              size={20}
              color={pocket ? 'rgba(255,255,255,0.72)' : palette.labelSecondary}
            />
          </ScalePressable>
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
                <ScalePressable
                  key={peak.bucketIndex}
                  style={[
                    styles.peakChip,
                    {
                      backgroundColor: pocket ? 'rgba(255,111,145,0.18)' : palette.tintSoft,
                      borderColor: sheetAccent,
                    },
                  ]}
                  activeOpacity={0.78}
                  onPress={() => {
                    Keyboard.dismiss();
                    setDanmakuSearchVisible(false);
                    usePlayerStore.getState().setSeekTarget(peak.startSec);
                    showToast(t('已空降至 {time}', { time: formatPlayTime(peak.startSec) }));
                  }}
                >
                  <Text style={[styles.peakChipText, { color: sheetAccent }]}>
                    {formatPlayTime(peak.startSec)} · {t('{count}条', { count: peak.count })}
                  </Text>
                </ScalePressable>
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
            keyboardAppearance={pocket ? 'dark' : palette.name}
          />
          {danmakuQuery ? (
            <ScalePressable
              onPress={() => setDanmakuQuery('')}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={t('清除')}
            >
              <MaterialCommunityIcons
                name="close-circle"
                size={16}
                color={pocket ? 'rgba(255,255,255,0.55)' : palette.labelTertiary}
              />
            </ScalePressable>
          ) : null}
        </View>
        <FlatList
          data={danmakuSearchResults}
          keyExtractor={(item, idx) => `${idx}-${item.time}-${item.userId || item.nick || ''}`}
          removeClippedSubviews={false}
          style={{ maxHeight: Math.max(100, Math.round((screenH - kbHeight) * 0.42)) }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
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
            <ScalePressable
              style={[
                styles.danmakuRow,
                {
                  borderBottomColor: pocket ? 'rgba(255,255,255,0.08)' : palette.innerStroke,
                },
              ]}
              activeOpacity={0.75}
              onPress={() => {
                Keyboard.dismiss();
                setDanmakuSearchVisible(false);
                usePlayerStore.getState().setSeekTarget(item.time);
                showToast(t('已空降至 {time}', { time: formatPlayTime(item.time) }));
              }}
            >
              <Text style={[styles.danmakuRowTime, { color: sheetAccent }]}>
                {formatPlayTime(item.time)}
              </Text>
              <Text
                style={[styles.danmakuRowText, { color: pocket ? '#fff' : palette.label }]}
                numberOfLines={2}
              >
                {item.nick ? `${item.nick}: ` : ''}
                {item.text}
              </Text>
            </ScalePressable>
          )}
        />
      </AppleBottomSheet>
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
  clearGlassSurface: {
    backgroundColor: 'transparent',
    borderWidth: 0,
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
  pocketClose: { width: 40, height: 40, borderRadius: 20, borderCurve: 'continuous' },
  pocketBottomRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  pocketInputWrap: { flex: 1, minWidth: 0, zIndex: 2 },
  pocketRightActionsClip: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    overflow: 'hidden',
    zIndex: 1,
  },
  pocketRightActionsInner: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
  },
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

  progressTouchRoot: {
    flex: 1,
    height: 44,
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
  progressFill: {
    width: '100%',
    height: 3,
    borderRadius: 2,
    borderCurve: 'continuous',
    backgroundColor: '#fff',
    transformOrigin: 'left',
  },
  progressThumb: {
    position: 'absolute',
    top: 16.5,
    left: 0,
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
    top: '40%',
    zIndex: 16,
  },
  seekFlashLeft: {
    left: '8%',
    alignItems: 'flex-start',
  },
  seekFlashRight: {
    right: '8%',
    alignItems: 'flex-end',
  },
  seekFlashPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 28,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(18,18,24,0.68)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.22)',
  },
  speedBoostWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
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
    fontVariant: ['tabular-nums'],
  },
  seekFlashText: {
    color: '#fff',
    fontSize: 15,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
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
  rateSheet: {
    paddingTop: 2,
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
  errorOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorWrap: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: 'rgba(20,21,28,0.88)',
    borderColor: 'rgba(255,255,255,0.14)',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 20,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  errorScrollContent: {
    alignItems: 'center',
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
  morePanel: {
    paddingTop: 2,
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
    width: 28,
    height: 28,
    borderRadius: 14,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(18,18,24,0.78)',
  },
  danmakuSearchPanel: {
    paddingTop: 2,
    maxHeight: '88%',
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

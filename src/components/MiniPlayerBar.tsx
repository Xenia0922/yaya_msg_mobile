import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  AppState,
  Easing,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';
import { useMusicPlayerStore } from '../store/musicPlayerStore';
import { usePalette, makeShadows } from '../theme';
import { useSystemInsets } from '../hooks/useSafeAreaInsets';
import { getMiniPlayerBottomOffset } from '../utils/safeAreaLayout';
import { typography } from '../theme/typography';
import { normalizeImageHost } from '../utils/imageThumb';
import { MusicEngine } from '../services/musicPlayer';
import CoverArt from './CoverArt';
import { ScalePressable } from './Motion';
import { useI18n } from '../i18n';
import { formatTrackSubtitle } from '../utils/format';
import { computeTightLyricFontSize } from '../utils/lyricFit';
import { GlassSurface } from '../components/GlassSurface';

const MiniProgressLine = React.memo(function MiniProgressLine({
  tintColor,
  trackColor,
  bufferColor,
}: {
  tintColor: string;
  trackColor: string;
  bufferColor: string;
}) {
  const duration = useMusicPlayerStore((s) => s.duration);
  const position = useMusicPlayerStore((s) => s.position);
  const buffered = useMusicPlayerStore((s) => s.buffered);

  const progress = duration > 0 ? Math.min(1, Math.max(0, position / duration)) : 0;
  const bufRatio = duration > 0 ? Math.min(1, Math.max(progress, buffered / duration)) : progress;

  const displayPos = useRef(new Animated.Value(progress)).current;
  useEffect(() => {
    Animated.timing(displayPos, {
      toValue: progress,
      duration: 180,
      easing: Easing.inOut(Easing.quad),
      useNativeDriver: true,
    }).start();
  }, [progress, displayPos]);

  return (
    <View pointerEvents="none" style={[styles.progressTrack, { backgroundColor: trackColor }]}>
      {bufRatio > 0 ? (
        <View
          style={[
            styles.progressBuffer,
            { backgroundColor: bufferColor, width: `${bufRatio * 100}%` as any },
          ]}
        />
      ) : null}
      <Animated.View
        style={[
          styles.progressFill,
          {
            backgroundColor: tintColor,
            transform: [{ scaleX: displayPos }],
            transformOrigin: 'left',
          },
        ]}
      />
    </View>
  );
});

function findLyricIndex(lyrics: ReadonlyArray<{ time: number }>, targetTime: number): number {
  let lo = 0;
  let hi = lyrics.length - 1;
  let hit = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lyrics[mid].time <= targetTime) {
      hit = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return hit;
}

const MiniLyricSubtitle = React.memo(function MiniLyricSubtitle({
  fallback,
  color,
}: {
  fallback: string;
  color: string;
}) {
  const lyrics = useMusicPlayerStore((s) => s.lyrics);
  const playbackState = useMusicPlayerStore((s) => s.playbackState);
  const pausedPos = useMusicPlayerStore((s) =>
    s.playbackState !== 'playing' && s.playbackState !== 'loading' ? s.position : 0,
  );
  const [lyricIdx, setLyricIdx] = useState(-1);
  const [boxWidth, setBoxWidth] = useState(0);
  const lyricAnchor = useRef({ pos: 0, at: Date.now(), last: -1 });

  useEffect(() => {
    if (!lyrics.length || playbackState === 'idle') {
      setLyricIdx(-1);
      return undefined;
    }
    if (playbackState !== 'playing' && playbackState !== 'loading') {
      setLyricIdx(findLyricIndex(lyrics, pausedPos));
      return undefined;
    }
    const initPos = Number(useMusicPlayerStore.getState().position) || 0;
    lyricAnchor.current = { pos: initPos, at: Date.now(), last: initPos };

    let timer: ReturnType<typeof setInterval> | null = null;
    const isForeground = () => !AppState.currentState || AppState.currentState === 'active';
    const tick = () => {
      if (!isForeground()) return;
      const st = useMusicPlayerStore.getState();
      const list = st.lyrics;
      if (!list.length) {
        setLyricIdx((v) => (v === -1 ? v : -1));
        return;
      }
      const pos = Number(st.position) || 0;
      const anchor = lyricAnchor.current;
      if (pos !== anchor.last) {
        lyricAnchor.current = { pos, at: Date.now(), last: pos };
      }
      const curAnchor = lyricAnchor.current;
      const playing = st.playbackState === 'playing' || st.playbackState === 'loading';
      const est = playing ? curAnchor.pos + (Date.now() - curAnchor.at) / 1000 : pos;
      const hit = findLyricIndex(list, Math.max(pos, est));
      setLyricIdx((v) => (v === hit ? v : hit));
    };
    const startTicker = () => {
      if (!isForeground()) return;
      tick();
      if (!timer) timer = setInterval(tick, 500);
    };
    const stopTicker = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };
    startTicker();
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') startTicker();
      else stopTicker();
    });
    return () => {
      appSub.remove();
      stopTicker();
    };
  }, [lyrics, playbackState, pausedPos]);

  const handleLayout = useCallback((e: { nativeEvent: { layout: { width: number } } }) => {
    const w = Math.floor(e.nativeEvent.layout.width);
    if (w > 0) setBoxWidth((prev) => (prev === w ? prev : w));
  }, []);

  const lyricText = lyricIdx >= 0 ? String(lyrics[lyricIdx]?.text || '').trim() : '';
  const { fontSize, lineHeight } = lyricText
    ? computeTightLyricFontSize(lyricText, boxWidth, { min: 8, max: 13, edgeReserve: 0.5 })
    : { fontSize: 12, lineHeight: 16 };

  return (
    <View style={styles.lyricBox} onLayout={handleLayout}>
      {lyricText ? (
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          adjustsFontSizeToFit
          minimumFontScale={0.7}
          allowFontScaling={false}
          style={[
            typography.caption1,
            {
              color,
              fontSize,
              lineHeight,
              letterSpacing: 0,
              includeFontPadding: false,
            },
          ]}
        >
          {lyricText}
        </Text>
      ) : (
        <Text
          numberOfLines={1}
          style={[
            typography.caption1,
            {
              color,
              lineHeight: 16,
              includeFontPadding: false,
            },
          ]}
        >
          {fallback}
        </Text>
      )}
    </View>
  );
});

interface Props {
  onOpenFullScreen?: () => void;
  bottomOffset?: number;
}

export default React.memo(function MiniPlayerBar({ onOpenFullScreen, bottomOffset }: Props) {
  const palette = usePalette();
  const shadows = makeShadows(palette.name === 'dark');
  const { navMode, ...insets } = useSystemInsets();
  const { t } = useI18n();
  const track = useMusicPlayerStore((s) => s.queue[s.currentIndex] ?? null);
  const playbackState = useMusicPlayerStore((s) => s.playbackState);
  const buffering = useMusicPlayerStore((s) => s.buffering);

  const isLoading = playbackState === 'loading' || (playbackState === 'playing' && buffering);
  const isError = playbackState === 'error';
  const showPause = playbackState === 'playing' || playbackState === 'loading';

  const onOpenFullScreenRef = useRef(onOpenFullScreen);
  onOpenFullScreenRef.current = onOpenFullScreen;

  const panResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, gs) =>
        (gs.dy < -16 && Math.abs(gs.dy) > Math.abs(gs.dx) * 1.3) ||
        (Math.abs(gs.dx) > 22 && Math.abs(gs.dx) > Math.abs(gs.dy) * 1.4),
      onPanResponderRelease: (_, gs) => {
        if (gs.dy < -24 && Math.abs(gs.dy) > Math.abs(gs.dx)) {
          onOpenFullScreenRef.current?.();
        } else if (gs.dx < -44) {
          void MusicEngine.next().catch(() => {});
        } else if (gs.dx > 44) {
          void MusicEngine.prev().catch(() => {});
        }
      },
    }),
  ).current;

  const rawCover = (track?.coverUrl || track?.cover || track?.thumbPath || '') as string;
  const coverUri = useMemo(
    () =>
      rawCover
        ? rawCover.startsWith('http')
          ? normalizeImageHost(rawCover)
          : `https://source.48.cn${rawCover.startsWith('/') ? rawCover : '/' + rawCover}`
        : '',
    [rawCover],
  );

  const handleToggle = useCallback(() => {
    try {
      const curState = useMusicPlayerStore.getState().playbackState;
      if (curState === 'loading') {
        MusicEngine.stop();
        return;
      }
      if (curState === 'error') {
        void MusicEngine.resume();
        return;
      }
      MusicEngine.togglePause();
    } catch {}
  }, []);

  const handlePrev = useCallback(() => {
    void MusicEngine.prev().catch(() => {});
  }, []);
  const handleNext = useCallback(() => {
    void MusicEngine.next().catch(() => {});
  }, []);
  const handleClose = useCallback(() => {
    useMusicPlayerStore.getState().dismissMiniBar();
  }, []);

  if (!track || playbackState === 'idle') return null;

  const computedBottom =
    bottomOffset ?? getMiniPlayerBottomOffset(insets, navMode, false, Platform.OS);

  return (
    <GlassSurface
      radius={24}
      role="dock"
      frostedOnly={Platform.OS === 'android'}
      tintColor={palette.name === 'dark' ? 'rgba(26,26,36,0.90)' : 'rgba(255,255,255,0.90)'}
      style={[
        styles.bar,
        Platform.OS === 'ios' ? shadows.md : null,
        {
          backgroundColor: 'transparent',
          borderColor:
            palette.name === 'dark' ? 'rgba(255,255,255,0.20)' : 'rgba(255,255,255,0.88)',
          bottom: computedBottom,
        },
      ]}
      {...panResponder.panHandlers}
    >
      <Pressable onPress={onOpenFullScreen} style={styles.row}>
        <View style={styles.cover}>
          <CoverArt
            uri={coverUri || undefined}
            title={track.title || '♪'}
            size={42}
            borderRadius={12}
            thumbnail={120}
          />
        </View>
        <View style={styles.info}>
          <Text
            numberOfLines={1}
            style={[
              typography.subhead,
              { color: palette.label, fontWeight: '700', lineHeight: 18 },
            ]}
          >
            {track.title || t('未知')}
          </Text>
          <MiniLyricSubtitle
            fallback={formatTrackSubtitle(track) || t('官方音乐')}
            color={palette.labelSecondary}
          />
        </View>
        <View style={styles.actions}>
          <ScalePressable
            onPress={handlePrev}
            pressedScale={0.88}
            hitSlop={6}
            style={styles.smallCtrlBtn}
            accessibilityRole="button"
            accessibilityLabel={t('上一首')}
          >
            <Icon name="skip-previous" size={21} color={palette.label} />
          </ScalePressable>
          <ScalePressable
            onPress={handleToggle}
            pressedScale={0.9}
            hitSlop={4}
            style={[styles.playBtn, { backgroundColor: palette.tintSoft }]}
            accessibilityRole="button"
            accessibilityLabel={isLoading ? t('取消') : showPause ? t('暂停') : t('播放')}
          >
            {isLoading ? (
              <ActivityIndicator size="small" color={palette.tint} />
            ) : (
              <Icon
                name={isError ? 'refresh' : showPause ? 'pause' : 'play'}
                size={20}
                color={isError ? palette.danger : palette.tint}
              />
            )}
          </ScalePressable>
          <ScalePressable
            onPress={handleNext}
            pressedScale={0.88}
            hitSlop={6}
            style={styles.smallCtrlBtn}
            accessibilityRole="button"
            accessibilityLabel={t('下一首')}
          >
            <Icon name="skip-next" size={21} color={palette.label} />
          </ScalePressable>
          <View style={[styles.closeDivider, { backgroundColor: palette.separator }]} />
          <ScalePressable
            onPress={handleClose}
            pressedScale={0.86}
            hitSlop={8}
            style={styles.closeBtn}
            accessibilityRole="button"
            accessibilityLabel={t('隐藏播放栏')}
          >
            <Icon name="close" size={17} color={palette.labelTertiary} />
          </ScalePressable>
        </View>
      </Pressable>

      <MiniProgressLine
        tintColor={palette.tint}
        trackColor={palette.fill3}
        bufferColor={palette.name === 'dark' ? 'rgba(255,255,255,0.22)' : 'rgba(18,22,36,0.14)'}
      />
    </GlassSurface>
  );
});

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
    left: 14,
    right: 14,
    borderRadius: 24,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
    paddingBottom: 10,
    paddingHorizontal: 8,
    overflow: 'hidden',
  },
  progressTrack: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 0,
    height: 2.5,
    borderRadius: 2,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  progressBuffer: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
  },
  progressFill: {
    ...StyleSheet.absoluteFillObject,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 0 },
  cover: {
    width: 42,
    height: 42,
    borderRadius: 12,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  info: { flex: 1, minWidth: 0 },
  lyricBox: { width: '100%' },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  playBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 18,
    borderCurve: 'continuous',
  },
  smallCtrlBtn: {
    width: 30,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 15,
    borderCurve: 'continuous',
  },
  closeDivider: {
    width: StyleSheet.hairlineWidth,
    height: 16,
    marginHorizontal: 1,
  },
  closeBtn: {
    width: 24,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    borderCurve: 'continuous',
  },
});

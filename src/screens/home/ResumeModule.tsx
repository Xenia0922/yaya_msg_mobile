import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { NetworkImage } from '../../components/NetworkImage';
import { GlassCard } from '../../components/GlassCard';
import { FadeInView, ScalePressable } from '../../components/Motion';
import { SectionTitle } from '../../components/SectionTitle';
import { usePalette, fontFamily } from '../../theme';
import { typography } from '../../theme/typography';
import { useI18n } from '../../i18n';
import { formatDuration } from '../../utils/format';
import { AVATAR_THUMB_WIDTH } from '../../utils/imageThumb';
import { computeTightLyricFontSize } from '../../utils/lyricFit';
import type { RecentWatchEntry } from '../../utils/resumePosition';
import {
  trackIdentityKey,
  useMusicPlayerStore,
  type PlaybackState,
  type Track,
} from '../../store/musicPlayerStore';
import { styles } from './styles';

export interface ResumeModuleProps {
  currentTrack: Track | null;
  trackTitle: string;
  trackArtist: string;
  resumeLabel: string;
  lyricLine?: string;
  playbackState: PlaybackState;
  recentWatch?: RecentWatchEntry | null;
  onOpenRecentWatch?: (_entry: RecentWatchEntry) => void;
  onDismissRecentWatch?: (_id: string) => void;
  onOpenPlayer: () => void;
  onOpenLibrary: () => void;
  onPrev: () => void;
  onNext: () => void;
  onToggle: () => void;
  onStop: () => void;
}

const TightLyricRow = React.memo(function TightLyricRow({
  text,
  fallback,
  color,
  onPress,
}: {
  text: string;
  fallback: string;
  color: string;
  onPress: () => void;
}) {
  const [boxWidth, setBoxWidth] = useState(0);
  const handleLayout = useCallback((e: { nativeEvent: { layout: { width: number } } }) => {
    const w = Math.floor(e.nativeEvent.layout.width);
    if (w > 0) setBoxWidth((prev) => (prev === w ? prev : w));
  }, []);
  const clean = text.trim();
  const { fontSize, lineHeight } = clean
    ? computeTightLyricFontSize(clean, boxWidth, { min: 9, max: 13, edgeReserve: 0.5 })
    : { fontSize: 13, lineHeight: 16 };

  return (
    <ScalePressable onPress={onPress} pressedScale={0.99} style={{ marginTop: 4 }}>
      <View style={styles.lyricBox} onLayout={handleLayout}>
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          adjustsFontSizeToFit
          minimumFontScale={0.72}
          allowFontScaling={false}
          style={[
            typography.footnote,
            {
              color,
              fontSize,
              lineHeight,
              letterSpacing: 0,
              includeFontPadding: false,
            },
          ]}
        >
          {clean || fallback}
        </Text>
      </View>
    </ScalePressable>
  );
});

const ResumeLyricLine = React.memo(function ResumeLyricLine({ onPress }: { onPress: () => void }) {
  const { t } = useI18n();
  const palette = usePalette();
  const navigation = useNavigation<any>();
  const lyricsList = useMusicPlayerStore((s) => s.lyrics);
  const lyricOffset = useMusicPlayerStore((s) => {
    const k = trackIdentityKey(s.queue[s.currentIndex]);
    return k ? Number(s.lyricOffsets?.[k]) || 0 : 0;
  });
  const musicPlaybackState = useMusicPlayerStore((s) => s.playbackState);
  const pausedPosForLyric = useMusicPlayerStore((s) =>
    s.playbackState === 'paused' ? s.position : 0,
  );
  const [lyricIdx, setLyricIdx] = useState(-1);
  const focusedRef = useRef(navigation.isFocused ? navigation.isFocused() : true);
  const lyricAnchor = useRef({ pos: 0, at: Date.now(), last: -1 });

  useEffect(() => {
    if (!lyricsList.length || musicPlaybackState === 'idle') {
      setLyricIdx(-1);
      return;
    }
    const isForeground = () => !AppState.currentState || AppState.currentState === 'active';
    if (musicPlaybackState !== 'playing' && musicPlaybackState !== 'loading') {
      const targetPaused = Math.max(0, pausedPosForLyric + lyricOffset);
      let lo = 0;
      let hi = lyricsList.length - 1;
      let hit = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (lyricsList[mid].time <= targetPaused) {
          hit = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      setLyricIdx(hit);
      return;
    }
    let timer: ReturnType<typeof setInterval> | null = null;
    const tick = () => {
      if (!focusedRef.current || !isForeground()) return;
      const st = useMusicPlayerStore.getState();
      const list = st.lyrics;
      const pos = Number(st.position) || 0;
      const a = lyricAnchor.current;
      if (pos !== a.last) lyricAnchor.current = { pos, at: Date.now(), last: pos };
      const playing = st.playbackState === 'playing' || st.playbackState === 'loading';
      const anchorNow = lyricAnchor.current;
      const est = playing ? anchorNow.pos + (Date.now() - anchorNow.at) / 1000 : pos;
      const curKey = trackIdentityKey(st.queue[st.currentIndex]);
      const curOffset = curKey ? Number(st.lyricOffsets?.[curKey]) || 0 : 0;
      const use = Math.max(0, Math.max(pos, est) + curOffset);
      if (!list.length) {
        setLyricIdx((v) => (v === -1 ? v : -1));
        return;
      }
      let lo = 0;
      let hi = list.length - 1;
      let hit = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid].time <= use) {
          hit = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      setLyricIdx((v) => (v === hit ? v : hit));
    };
    const startTicker = () => {
      if (!focusedRef.current || !isForeground()) return;
      tick();
      if (!timer) timer = setInterval(tick, 1000);
    };
    const stopTicker = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };
    if (focusedRef.current && isForeground()) startTicker();
    const offFocus = navigation.addListener?.('focus', () => {
      focusedRef.current = true;
      startTicker();
    });
    const offBlur = navigation.addListener?.('blur', () => {
      focusedRef.current = false;
      stopTicker();
    });
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') startTicker();
      else stopTicker();
    });
    return () => {
      offFocus?.();
      offBlur?.();
      appSub.remove();
      stopTicker();
    };
  }, [lyricsList, lyricOffset, musicPlaybackState, pausedPosForLyric, navigation]);

  const lyricLine = lyricIdx >= 0 ? lyricsList[lyricIdx]?.text || '' : '';
  return (
    <TightLyricRow
      text={lyricLine}
      fallback={t('暂无歌词')}
      color={palette.labelSecondary}
      onPress={onPress}
    />
  );
});

const ResumeMusicProgress = React.memo(function ResumeMusicProgress() {
  const palette = usePalette();
  const duration = useMusicPlayerStore((s) => s.duration);
  const position = useMusicPlayerStore((s) => s.position);
  if (!duration || duration <= 0) return null;
  const pct = Math.max(0, Math.min(100, Math.round((position / duration) * 100)));
  return (
    <View style={[styles.musicProgressTrack, { backgroundColor: palette.fill3 }]}>
      <View
        style={[
          styles.watchFill,
          {
            backgroundColor: palette.tint,
            width: `${pct}%`,
          },
        ]}
      />
    </View>
  );
});

export default React.memo(function ResumeModule({
  currentTrack,
  trackTitle,
  trackArtist,
  resumeLabel,
  lyricLine,
  playbackState,
  recentWatch,
  onOpenRecentWatch,
  onDismissRecentWatch,
  onOpenPlayer,
  onOpenLibrary,
  onPrev,
  onNext,
  onToggle,
  onStop,
}: ResumeModuleProps) {
  const { t } = useI18n();
  const palette = usePalette();

  const hasMusic = Boolean(currentTrack && trackTitle);
  const hasWatch = Boolean(recentWatch);
  if (!hasMusic && !hasWatch) return null;

  const watchRatio =
    recentWatch && recentWatch.durationSec > 0
      ? Math.max(0, Math.min(1, recentWatch.positionSec / recentWatch.durationSec))
      : 0;
  const watchMeta = recentWatch
    ? recentWatch.durationSec > 0
      ? t('继续观看 · {pos} / {dur}', {
          pos: formatDuration(recentWatch.positionSec),
          dur: formatDuration(recentWatch.durationSec),
        })
      : t('继续观看 · {pos}', { pos: formatDuration(recentWatch.positionSec) })
    : '';

  return (
    <View style={styles.sectionOuter}>
      <SectionTitle
        icon="history"
        title={hasMusic ? t('最近播放') : t('继续观看')}
        actionLabel={hasMusic ? t('曲库') : undefined}
        onAction={hasMusic ? onOpenLibrary : undefined}
      />
      {hasMusic ? (
        <FadeInView delay={0} duration={320}>
          <GlassCard strong padding={14} radius={22}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <ScalePressable onPress={onOpenPlayer} pressedScale={0.94} hitSlop={4}>
                <View style={[styles.musicCover, { backgroundColor: palette.tintSoft }]}>
                  {currentTrack?.coverUrl || currentTrack?.cover ? (
                    <NetworkImage
                      source={{
                        uri: (currentTrack.coverUrl || currentTrack.cover || '') as string,
                      }}
                      style={styles.musicCover}
                      resizeMode="cover"
                      thumbnail={AVATAR_THUMB_WIDTH}
                    />
                  ) : (
                    <MaterialCommunityIcons name="music-note" color={palette.tint} size={22} />
                  )}
                </View>
              </ScalePressable>
              <ScalePressable
                onPress={onOpenPlayer}
                pressedScale={0.98}
                style={{ flex: 1, marginLeft: 10, marginRight: 8, minWidth: 0 }}
              >
                <Text
                  style={[
                    {
                      fontSize: 16,
                      fontFamily: fontFamily.system,
                      lineHeight: 21,
                      fontWeight: '600',
                    },
                    { color: palette.label },
                  ]}
                  numberOfLines={1}
                >
                  {trackTitle}
                </Text>
                <Text
                  style={[typography.footnote, { color: palette.labelSecondary, marginTop: 2 }]}
                  numberOfLines={1}
                >
                  {trackArtist || resumeLabel}
                </Text>
              </ScalePressable>

              <View style={styles.musicControls}>
                <ScalePressable
                  onPress={onPrev}
                  pressedScale={0.9}
                  hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                  style={[styles.miniBtn, { backgroundColor: palette.fill1 }]}
                  accessibilityRole="button"
                  accessibilityLabel={t('上一首')}
                >
                  <MaterialCommunityIcons name="skip-previous" color={palette.label} size={19} />
                </ScalePressable>
                <ScalePressable
                  onPress={onToggle}
                  pressedScale={0.9}
                  hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                  style={[styles.miniBtn, { backgroundColor: palette.tint }]}
                  accessibilityRole="button"
                  accessibilityLabel={
                    playbackState === 'playing'
                      ? t('暂停')
                      : playbackState === 'loading'
                        ? t('取消')
                        : t('播放')
                  }
                >
                  <MaterialCommunityIcons
                    name={
                      playbackState === 'playing'
                        ? 'pause'
                        : playbackState === 'loading'
                          ? 'dots-horizontal'
                          : 'play'
                    }
                    color={palette.onTint}
                    size={21}
                  />
                </ScalePressable>
                <ScalePressable
                  onPress={onNext}
                  pressedScale={0.9}
                  hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                  style={[styles.miniBtn, { backgroundColor: palette.fill1 }]}
                  accessibilityRole="button"
                  accessibilityLabel={t('下一首')}
                >
                  <MaterialCommunityIcons name="skip-next" color={palette.label} size={19} />
                </ScalePressable>
                {playbackState === 'playing' || playbackState === 'paused' ? (
                  <>
                    <View
                      style={[styles.musicCtrlDivider, { backgroundColor: palette.separator }]}
                    />
                    <ScalePressable
                      onPress={onStop}
                      pressedScale={0.86}
                      hitSlop={{ top: 8, bottom: 8, left: 4, right: 6 }}
                      accessibilityRole="button"
                      accessibilityLabel={t('关闭')}
                      style={[styles.musicClosePill, { backgroundColor: palette.fill2 }]}
                    >
                      <MaterialCommunityIcons
                        name="close"
                        color={palette.labelSecondary}
                        size={14}
                      />
                    </ScalePressable>
                  </>
                ) : null}
              </View>
            </View>

            {lyricLine !== undefined ? (
              <TightLyricRow
                text={lyricLine}
                fallback={t('暂无歌词')}
                color={palette.labelSecondary}
                onPress={onOpenPlayer}
              />
            ) : (
              <ResumeLyricLine onPress={onOpenPlayer} />
            )}
            <ResumeMusicProgress />
          </GlassCard>
        </FadeInView>
      ) : null}

      {recentWatch ? (
        <FadeInView delay={0} duration={320}>
          <GlassCard
            strong
            padding={11}
            radius={20}
            style={hasMusic ? styles.watchCardGap : undefined}
          >
            <View style={styles.watchRow}>
              <ScalePressable
                onPress={() => onOpenRecentWatch?.(recentWatch)}
                pressedScale={0.98}
                style={styles.watchMainTap}
              >
                <View style={[styles.watchThumb, { backgroundColor: palette.tintSoft }]}>
                  {recentWatch.cover ? (
                    <NetworkImage
                      source={{ uri: recentWatch.cover }}
                      style={styles.watchThumbImg}
                      resizeMode="cover"
                      thumbnail={AVATAR_THUMB_WIDTH}
                    />
                  ) : (
                    <MaterialCommunityIcons
                      name="play-box-outline"
                      color={palette.tint}
                      size={20}
                    />
                  )}
                </View>
                <View style={styles.watchBody}>
                  <Text style={[styles.watchTitle, { color: palette.label }]} numberOfLines={1}>
                    {recentWatch.title}
                  </Text>
                  <Text
                    style={[styles.watchMeta, { color: palette.labelSecondary }]}
                    numberOfLines={1}
                  >
                    {recentWatch.memberName
                      ? `${recentWatch.memberName} · ${watchMeta}`
                      : watchMeta}
                  </Text>
                  {watchRatio > 0 ? (
                    <View style={[styles.watchTrack, { backgroundColor: palette.fill3 }]}>
                      <View
                        style={[
                          styles.watchFill,
                          {
                            backgroundColor: palette.tint,
                            width: `${Math.round(watchRatio * 100)}%`,
                          },
                        ]}
                      />
                    </View>
                  ) : null}
                </View>
              </ScalePressable>
              <ScalePressable
                onPress={() => onOpenRecentWatch?.(recentWatch)}
                pressedScale={0.9}
                hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                style={[styles.miniBtn, { backgroundColor: palette.tintSoft }]}
                accessibilityRole="button"
                accessibilityLabel={t('继续观看')}
              >
                <MaterialCommunityIcons name="play" color={palette.tint} size={18} />
              </ScalePressable>
              <ScalePressable
                onPress={() => onDismissRecentWatch?.(recentWatch.id)}
                pressedScale={0.85}
                hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                style={styles.watchCloseBtn}
                accessibilityRole="button"
                accessibilityLabel={t('关闭')}
              >
                <MaterialCommunityIcons name="close" color={palette.labelTertiary} size={15} />
              </ScalePressable>
            </View>
          </GlassCard>
        </FadeInView>
      ) : null}
    </View>
  );
});

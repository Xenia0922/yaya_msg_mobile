import React, { useEffect, useRef, useState } from 'react';
import { AppState, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { NetworkImage } from '../../components/NetworkImage';
import { GlassCard } from '../../components/GlassCard';
import { FadeInView, ScalePressable } from '../../components/Motion';
import { MarqueeText } from '../../components/MarqueeText';
import { SectionTitle } from '../../components/SectionTitle';
import { usePalette, fontFamily } from '../../theme';
import { typography } from '../../theme/typography';
import { useI18n } from '../../i18n';
import { AVATAR_THUMB_WIDTH } from '../../utils/imageThumb';
import { useMusicPlayerStore, type PlaybackState, type Track } from '../../store/musicPlayerStore';
import { styles } from './styles';

export interface ResumeModuleProps {
  currentTrack: Track | null;
  trackTitle: string;
  trackArtist: string;
  resumeLabel: string;
  lyricLine?: string;
  playbackState: PlaybackState;
  onOpenPlayer: () => void;
  onOpenLibrary: () => void;
  onPrev: () => void;
  onNext: () => void;
  onToggle: () => void;
  onStop: () => void;
}

const ResumeLyricLine = React.memo(function ResumeLyricLine({ onPress }: { onPress: () => void }) {
  const { t } = useI18n();
  const palette = usePalette();
  const navigation = useNavigation<any>();
  const lyricsList = useMusicPlayerStore((s) => s.lyrics);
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
      let lo = 0;
      let hi = lyricsList.length - 1;
      let hit = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (lyricsList[mid].time <= pausedPosForLyric) {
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
      const use = Math.max(pos, est);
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
  }, [lyricsList, musicPlaybackState, pausedPosForLyric, navigation]);

  const lyricLine = lyricIdx >= 0 ? lyricsList[lyricIdx]?.text || '' : '';
  return (
    <ScalePressable onPress={onPress} pressedScale={0.99} style={{ marginTop: 6 }}>
      <MarqueeText
        text={lyricLine || t('暂无歌词')}
        style={[typography.footnote, { color: palette.labelSecondary }]}
        containerStyle={{ minHeight: 17 }}
        speed={22}
        pause={1400}
      />
    </ScalePressable>
  );
});

export default React.memo(function ResumeModule({
  currentTrack,
  trackTitle,
  trackArtist,
  resumeLabel,
  lyricLine,
  playbackState,
  onOpenPlayer,
  onOpenLibrary,
  onPrev,
  onNext,
  onToggle,
  onStop,
}: ResumeModuleProps) {
  const { t } = useI18n();
  const palette = usePalette();

  if (!currentTrack || !trackTitle) return null;

  return (
    <View style={styles.sectionOuter}>
      <SectionTitle
        icon="history"
        title={t('最近播放')}
        actionLabel={t('曲库')}
        onAction={onOpenLibrary}
      />
      <FadeInView delay={0} duration={320}>
        <GlassCard strong padding={12} radius={22}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <ScalePressable onPress={onOpenPlayer} pressedScale={0.94} hitSlop={4}>
              <View style={[styles.musicCover, { backgroundColor: palette.tintSoft }]}>
                {currentTrack?.coverUrl || currentTrack?.cover ? (
                  <NetworkImage
                    source={{ uri: (currentTrack.coverUrl || currentTrack.cover || '') as string }}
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
              style={{ flex: 1, marginHorizontal: 8, minWidth: 0 }}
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

            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <ScalePressable
                onPress={onPrev}
                pressedScale={0.9}
                hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                style={[styles.miniBtn, { backgroundColor: 'rgba(128,128,128,0.14)' }]}
              >
                <MaterialCommunityIcons name="skip-previous" color={palette.label} size={20} />
              </ScalePressable>
              <ScalePressable
                onPress={onToggle}
                pressedScale={0.9}
                hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                style={[styles.miniBtn, { backgroundColor: palette.tint }]}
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
                  size={22}
                />
              </ScalePressable>
              <ScalePressable
                onPress={onNext}
                pressedScale={0.9}
                hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                style={[styles.miniBtn, { backgroundColor: 'rgba(128,128,128,0.14)' }]}
              >
                <MaterialCommunityIcons name="skip-next" color={palette.label} size={20} />
              </ScalePressable>
              {playbackState === 'playing' || playbackState === 'paused' ? (
                <ScalePressable
                  onPress={onStop}
                  pressedScale={0.85}
                  hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
                  style={{ width: 16, height: 30, alignItems: 'center', justifyContent: 'center' }}
                >
                  <MaterialCommunityIcons name="close" color={palette.labelTertiary} size={15} />
                </ScalePressable>
              ) : null}
            </View>
          </View>

          {lyricLine !== undefined ? (
            <ScalePressable onPress={onOpenPlayer} pressedScale={0.99} style={{ marginTop: 6 }}>
              <MarqueeText
                text={lyricLine || t('暂无歌词')}
                style={[typography.footnote, { color: palette.labelSecondary }]}
                containerStyle={{ minHeight: 17 }}
                speed={22}
                pause={1400}
              />
            </ScalePressable>
          ) : (
            <ResumeLyricLine onPress={onOpenPlayer} />
          )}
        </GlassCard>
      </FadeInView>
    </View>
  );
});

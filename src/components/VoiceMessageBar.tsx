import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import Reanimated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { probeMediaDurationSeconds } from '../native/MediaProbe';
import { transcribeVoiceUrl, useVoiceAsrStore } from '../services/voiceAsr';
import { useSettingsStore, useUiStore } from '../store';
import { useVoicePlayerStore } from '../store/voicePlayerStore';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { usePalette, fontFamily } from '../theme';
import { useI18n } from '../i18n';
import { hapticSelection } from '../utils/haptics';
import {
  formatAsrElapsed,
  formatAsrModelShortLabel,
  isTranscriptModelStale,
  type AsrScene,
} from '../utils/asrRules';
import {
  buildVoiceWaveform,
  computeSeekSeconds,
  computeVoiceBarWidth,
  formatVoiceTime,
} from '../utils/voiceBar';
import { ScalePressable, SpringDisclosure } from './Motion';

export interface VoiceMessageBarProps {
  url: string;
  asrUrl?: string;
  duration?: number;
  onTint?: boolean;
  solid?: boolean;
  fullWidth?: boolean;
  asrScene?: AsrScene;
  onBeforePlay?: () => void;
  onLongPress?: () => void;
  onFallbackPlay?: () => void;
  trailingAction?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}

export const VoiceMessageBar = React.memo(function VoiceMessageBar({
  url,
  asrUrl,
  duration = 0,
  onTint = false,
  solid = false,
  fullWidth = false,
  asrScene = 'room',
  onBeforePlay,
  onLongPress,
  onFallbackPlay,
  trailingAction,
  style,
}: VoiceMessageBarProps) {
  const palette = usePalette();
  const { t } = useI18n();
  const { reduceMotion } = useAccessibilityPrefs();
  const cleanUrl = String(url || '').trim();
  const cleanAsrUrl = String(asrUrl || cleanUrl).trim();
  const asrMode = useSettingsStore((s) => s.settings.yaya_asr_mode || 'off');
  const activeLocalModel = useSettingsStore((s) => s.settings.yaya_asr_local_model || '');
  const cachedTranscript = useVoiceAsrStore((s) =>
    cleanAsrUrl ? s.transcriptsByUrl[cleanAsrUrl] : undefined,
  );
  const asrLoading = useVoiceAsrStore((s) => (cleanAsrUrl ? !!s.loadingByUrl[cleanAsrUrl] : false));
  const asrProgress = useVoiceAsrStore((s) =>
    cleanAsrUrl ? s.progressByUrl[cleanAsrUrl] : undefined,
  );
  const asrError = useVoiceAsrStore((s) => (cleanAsrUrl ? s.errorByUrl[cleanAsrUrl] || '' : ''));
  const showToast = useUiStore((s) => s.showToast);
  const [transcriptExpanded, setTranscriptExpanded] = useState(true);

  const isCurrent = useVoicePlayerStore((s) => !!cleanUrl && s.url === cleanUrl);
  const isPlaying = useVoicePlayerStore((s) => !!cleanUrl && s.url === cleanUrl && s.playing);
  const isBuffering = useVoicePlayerStore(
    (s) => !!cleanUrl && s.url === cleanUrl && s.playing && s.buffering,
  );
  const hasError = useVoicePlayerStore((s) => !!cleanUrl && s.url === cleanUrl && !!s.error);
  const currentPos = useVoicePlayerStore((s) =>
    !cleanUrl ? 0 : s.url === cleanUrl ? s.position : s.positionsByUrl[cleanUrl] || 0,
  );
  const activeDuration = useVoicePlayerStore((s) =>
    !!cleanUrl && s.url === cleanUrl ? s.duration : 0,
  );
  const rate = useVoicePlayerStore((s) => (!!cleanUrl && s.url === cleanUrl ? s.rate : 1));
  const cachedDuration = useVoicePlayerStore((s) =>
    cleanUrl ? s.durationsByUrl[cleanUrl] || 0 : 0,
  );
  const toggle = useVoicePlayerStore((s) => s.toggle);
  const seek = useVoicePlayerStore((s) => s.seek);
  const cycleRate = useVoicePlayerStore((s) => s.cycleRate);
  const rememberDuration = useVoicePlayerStore((s) => s.rememberDuration);

  const [trackWidth, setTrackWidth] = useState(0);
  const probedRef = useRef('');
  const playPulse = useSharedValue(1);
  const prevPlayingRef = useRef(isPlaying);

  useEffect(() => {
    if (prevPlayingRef.current === isPlaying) return;
    prevPlayingRef.current = isPlaying;
    if (reduceMotion) {
      playPulse.value = 1;
      return;
    }
    playPulse.value = 0.9;
    playPulse.value = withSpring(1, { damping: 18, stiffness: 320, mass: 0.65 });
  }, [isPlaying, playPulse, reduceMotion]);

  const playBtnBounceStyle = useAnimatedStyle(() => ({
    transform: [{ scale: playPulse.value }],
  }));

  const hintedDuration =
    Number.isFinite(duration) && duration > 0 ? duration : cachedDuration > 0 ? cachedDuration : 0;

  useEffect(() => {
    if (!cleanUrl || hintedDuration > 0 || probedRef.current === cleanUrl) return;
    probedRef.current = cleanUrl;
    let alive = true;
    probeMediaDurationSeconds(cleanUrl)
      .then((sec) => {
        if (!alive || sec <= 0) return;
        rememberDuration(cleanUrl, Math.round(sec));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [cleanUrl, hintedDuration, rememberDuration]);

  const effectiveDuration =
    (isCurrent && activeDuration > 0 ? activeDuration : 0) || hintedDuration;
  const showProgressControls = isPlaying || currentPos > 0.15;

  const waveform = useMemo(() => buildVoiceWaveform(cleanUrl, 18), [cleanUrl]);
  const baseWidth = useMemo(() => computeVoiceBarWidth(effectiveDuration), [effectiveDuration]);
  const dynamicWidth = showProgressControls
    ? Math.min(204, baseWidth + 16)
    : Math.min(220, baseWidth);

  const progressRatio =
    effectiveDuration > 0 ? Math.max(0, Math.min(1, currentPos / effectiveDuration)) : 0;
  const activeBarsFloat = progressRatio * waveform.length;

  const timeLabel = useMemo(() => {
    if (showProgressControls) {
      return effectiveDuration > 0
        ? `${formatVoiceTime(currentPos)}/${formatVoiceTime(effectiveDuration)}`
        : formatVoiceTime(currentPos);
    }
    return effectiveDuration > 0 ? formatVoiceTime(effectiveDuration) : t('语音');
  }, [showProgressControls, currentPos, effectiveDuration, t]);

  const lightFg = onTint || solid;
  const pillBg = solid ? palette.tint : onTint ? 'rgba(255,255,255,0.22)' : palette.tintSoft;
  const pillBorder = solid
    ? 'transparent'
    : onTint
      ? 'rgba(255,255,255,0.3)'
      : palette.name === 'dark'
        ? 'rgba(255,92,152,0.28)'
        : 'rgba(255,77,141,0.18)';
  const btnBg = lightFg ? '#FFFFFF' : palette.tint;
  const btnIconColor = lightFg ? palette.tint : palette.onTint;
  const barColor = lightFg ? '#FFFFFF' : palette.tint;
  const timeColor = lightFg ? '#FFFFFF' : isPlaying ? palette.tint : palette.labelSecondary;
  const rateBg = solid
    ? 'rgba(255,255,255,0.24)'
    : onTint
      ? 'rgba(255,255,255,0.28)'
      : palette.surfaceGlassStrong;
  const rateTextColor = lightFg ? '#FFFFFF' : palette.tint;

  const handleTrackLayout = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    if (w > 0 && Math.abs(w - trackWidth) > 1) setTrackWidth(w);
  };

  const handleTrackPress = (e: GestureResponderEvent) => {
    if (!cleanUrl || effectiveDuration <= 0 || trackWidth <= 0) {
      if (cleanUrl) {
        if (!isPlaying) onBeforePlay?.();
        toggle(cleanUrl, effectiveDuration);
      }
      return;
    }
    if (!isPlaying) onBeforePlay?.();
    const targetSec = computeSeekSeconds(e.nativeEvent.locationX, trackWidth, effectiveDuration);
    seek(cleanUrl, targetSec, effectiveDuration);
  };

  const showAsrButton = !!cleanAsrUrl && (asrMode !== 'off' || !!cachedTranscript?.text);
  const showTranscriptCard =
    transcriptExpanded && (asrLoading || Boolean(cachedTranscript?.text) || Boolean(asrError));
  const rateBtnNode =
    showProgressControls && !hasError ? (
      <ScalePressable
        pressedScale={0.92}
        hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
        onPress={() => {
          hapticSelection();
          cycleRate();
        }}
        style={[
          styles.ratePill,
          {
            backgroundColor: rateBg,
            borderColor: lightFg ? 'rgba(255,255,255,0.22)' : palette.innerStroke,
          },
        ]}
      >
        <Text style={[styles.rateText, { color: rateTextColor }]} allowFontScaling={false}>
          {rate}x
        </Text>
      </ScalePressable>
    ) : null;
  const fallbackBtnNode =
    hasError && onFallbackPlay ? (
      <ScalePressable
        pressedScale={0.92}
        hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
        onPress={onFallbackPlay}
        accessibilityLabel={t('切回原生播放器')}
        style={[
          styles.fallbackBtn,
          {
            backgroundColor: rateBg,
            borderColor: lightFg ? 'rgba(255,255,255,0.22)' : palette.innerStroke,
          },
        ]}
      >
        <MaterialCommunityIcons name="swap-horizontal" size={14} color={rateTextColor} />
      </ScalePressable>
    ) : null;
  const hasSiblingActions =
    Boolean(trailingAction) || showAsrButton || Boolean(rateBtnNode) || Boolean(fallbackBtnNode);
  const useFullRow = fullWidth || Boolean(trailingAction) || showTranscriptCard;
  const pillMinWidth = fullWidth ? 112 : Math.min(dynamicWidth, 168);
  const expandedMinWidth = Math.min(248, Math.max(216, dynamicWidth + (showAsrButton ? 34 : 0)));

  const barNode = (
    <Pressable
      onLongPress={onLongPress}
      onPress={() => {
        if (cleanUrl) {
          if (!isPlaying) onBeforePlay?.();
          toggle(cleanUrl, effectiveDuration);
        }
      }}
      accessibilityRole="button"
      accessibilityLabel={isPlaying ? t('暂停') : t('语音')}
      style={[
        styles.pill,
        useFullRow ? styles.pillFull : { width: dynamicWidth },
        {
          backgroundColor: pillBg,
          borderColor: pillBorder,
        },
        !hasSiblingActions ? style : null,
      ]}
    >
      <Reanimated.View style={playBtnBounceStyle}>
        <ScalePressable
          pressedScale={0.9}
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 4 }}
          onPress={() => {
            if (cleanUrl) {
              hapticSelection();
              if (!isPlaying) onBeforePlay?.();
              toggle(cleanUrl, effectiveDuration);
            }
          }}
          style={[styles.playBtn, { backgroundColor: btnBg }]}
        >
          {isBuffering ? (
            <ActivityIndicator size="small" color={btnIconColor} />
          ) : (
            <MaterialCommunityIcons
              name={hasError ? 'refresh' : isPlaying ? 'pause' : 'play'}
              size={15}
              color={btnIconColor}
              style={!isPlaying && !hasError ? styles.playIconOffset : undefined}
            />
          )}
        </ScalePressable>
      </Reanimated.View>

      <Pressable
        onLayout={handleTrackLayout}
        onPress={handleTrackPress}
        onLongPress={onLongPress}
        hitSlop={{ top: 6, bottom: 6 }}
        style={styles.waveTrack}
      >
        {waveform.map((normH, idx) => {
          const isActiveBar = currentPos > 0.05 && idx <= activeBarsFloat;
          const opacity = currentPos > 0.05 ? (isActiveBar ? 1 : 0.28) : 0.45;
          const barHeight = Math.round(4 + normH * 15);
          return (
            <View
              key={idx}
              style={[
                styles.waveBar,
                {
                  height: barHeight,
                  backgroundColor: barColor,
                  opacity,
                },
              ]}
            />
          );
        })}
      </Pressable>

      <Text
        style={[styles.timeText, { color: timeColor }]}
        numberOfLines={1}
        allowFontScaling={false}
      >
        {timeLabel}
      </Text>
    </Pressable>
  );

  const handlePressAsr = () => {
    if (!cleanAsrUrl || asrLoading) return;
    if (cachedTranscript?.text) {
      setTranscriptExpanded((v) => !v);
      return;
    }
    setTranscriptExpanded(true);
    void transcribeVoiceUrl({ url: cleanAsrUrl, scene: asrScene }).catch(() => {});
  };

  const handleRetranscribe = () => {
    if (!cleanAsrUrl || asrLoading) return;
    setTranscriptExpanded(true);
    void transcribeVoiceUrl({ url: cleanAsrUrl, scene: asrScene, force: true }).catch(() => {});
  };

  const shortModelLabel = formatAsrModelShortLabel(cachedTranscript?.modelId);
  const elapsedLabel = formatAsrElapsed(cachedTranscript?.elapsedMs);
  const activeEngineShortLabel =
    asrMode === 'cloud' ? t('云端引擎') : formatAsrModelShortLabel(activeLocalModel) || t('新模型');
  const isModelStale = useMemo(
    () =>
      isTranscriptModelStale(cachedTranscript, {
        yaya_asr_mode: asrMode,
        yaya_asr_local_model: activeLocalModel,
      }),
    [cachedTranscript, asrMode, activeLocalModel],
  );
  const asrStatusLabel = useMemo(() => {
    if (!asrLoading) return '';
    if (asrProgress?.phase === 'downloading') return t('下载语音中...');
    if (asrProgress?.phase === 'decoding') return t('解码音频中...');
    if (asrProgress?.phase === 'transcribing' && asrProgress.totalChunks > 1) {
      return t('转写中 {current}/{total} 段...', {
        current: Math.max(1, asrProgress.chunkIndex),
        total: asrProgress.totalChunks,
      });
    }
    return cachedTranscript?.text ? t('重新转写中...') : t('转写中...');
  }, [asrLoading, asrProgress, cachedTranscript?.text, t]);
  const liveBodyText =
    asrLoading && asrProgress?.partialText ? asrProgress.partialText : cachedTranscript?.text || '';

  const asrTriggerNode = showAsrButton ? (
    <ScalePressable
      pressedScale={0.92}
      hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
      onPress={handlePressAsr}
      onLongPress={
        cachedTranscript?.text && asrMode !== 'off' && !asrLoading ? handleRetranscribe : undefined
      }
      accessibilityLabel={t('语音转文字')}
      style={[
        styles.asrBtn,
        {
          backgroundColor: lightFg ? 'rgba(255,255,255,0.22)' : palette.fill2,
          borderColor: lightFg ? 'rgba(255,255,255,0.28)' : palette.innerStroke,
        },
      ]}
    >
      {asrLoading ? (
        <ActivityIndicator size="small" color={lightFg ? '#FFFFFF' : palette.tint} />
      ) : (
        <Text
          style={[
            styles.asrBtnText,
            {
              color: cachedTranscript?.text
                ? lightFg
                  ? '#FFFFFF'
                  : palette.tint
                : lightFg
                  ? '#FFFFFF'
                  : palette.labelSecondary,
            },
          ]}
          allowFontScaling={false}
        >
          {t('文')}
        </Text>
      )}
    </ScalePressable>
  ) : null;

  const canShowTranscript = showAsrButton || showTranscriptCard;
  const transcriptNode = showTranscriptCard ? (
    <SpringDisclosure
      style={[
        styles.transcriptCard,
        {
          backgroundColor: lightFg
            ? 'rgba(0,0,0,0.18)'
            : palette.name === 'dark'
              ? 'rgba(255,255,255,0.06)'
              : 'rgba(0,0,0,0.035)',
        },
      ]}
    >
      {asrLoading || cachedTranscript?.text ? (
        <>
          <View style={styles.transcriptHead}>
            <View style={styles.transcriptBadgeRow}>
              {asrLoading ? (
                <ActivityIndicator size="small" color={lightFg ? '#FFFFFF' : palette.tint} />
              ) : null}
              <Text
                numberOfLines={1}
                style={[
                  styles.transcriptBadge,
                  { color: lightFg ? 'rgba(255,255,255,0.78)' : palette.tint },
                ]}
              >
                {asrLoading
                  ? asrStatusLabel
                  : `${cachedTranscript?.engine === 'cloud' ? t('云端转写') : t('本地转写')}${
                      shortModelLabel ? ` · ${shortModelLabel}` : ''
                    }${elapsedLabel ? ` · ${elapsedLabel}` : ''}`}
              </Text>
            </View>
            <View style={styles.transcriptActions}>
              {asrMode !== 'off' && cachedTranscript?.text ? (
                <ScalePressable
                  pressedScale={0.94}
                  disabled={asrLoading}
                  onPress={handleRetranscribe}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  accessibilityLabel={isModelStale ? t('使用当前模型重新转写') : t('重新转写')}
                  style={[
                    styles.transcriptRetranscribeBtn,
                    {
                      backgroundColor:
                        isModelStale && !asrLoading
                          ? lightFg
                            ? '#FFFFFF'
                            : palette.tint
                          : lightFg
                            ? 'rgba(255,255,255,0.18)'
                            : palette.tintSoft,
                      borderColor: lightFg ? 'rgba(255,255,255,0.28)' : 'transparent',
                    },
                    asrLoading ? { opacity: 0.45 } : undefined,
                  ]}
                >
                  <MaterialCommunityIcons
                    name="refresh"
                    size={12}
                    color={
                      isModelStale && !asrLoading
                        ? lightFg
                          ? palette.tint
                          : palette.onTint
                        : lightFg
                          ? '#FFFFFF'
                          : palette.tint
                    }
                  />
                  <Text
                    allowFontScaling={false}
                    style={[
                      styles.transcriptRetranscribeText,
                      {
                        color:
                          isModelStale && !asrLoading
                            ? lightFg
                              ? palette.tint
                              : palette.onTint
                            : lightFg
                              ? '#FFFFFF'
                              : palette.tint,
                      },
                    ]}
                  >
                    {t('重转')}
                  </Text>
                </ScalePressable>
              ) : null}
              {liveBodyText ? (
                <ScalePressable
                  pressedScale={0.9}
                  onPress={() => {
                    Clipboard.setString(liveBodyText);
                    showToast(t('已复制转写文本'));
                  }}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                  accessibilityLabel={t('复制')}
                >
                  <MaterialCommunityIcons
                    name="content-copy"
                    size={14}
                    color={lightFg ? '#FFFFFF' : palette.labelSecondary}
                  />
                </ScalePressable>
              ) : null}
              <ScalePressable
                pressedScale={0.9}
                onPress={() => setTranscriptExpanded(false)}
                hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                accessibilityLabel={t('收起')}
              >
                <MaterialCommunityIcons
                  name="chevron-up"
                  size={16}
                  color={lightFg ? '#FFFFFF' : palette.labelSecondary}
                />
              </ScalePressable>
            </View>
          </View>
          {liveBodyText ? (
            <Text
              selectable
              style={[
                styles.transcriptBody,
                { color: lightFg ? '#FFFFFF' : palette.label },
                asrLoading && !asrProgress?.partialText ? { opacity: 0.55 } : null,
              ]}
            >
              {liveBodyText}
            </Text>
          ) : null}
          {isModelStale && !asrLoading && asrMode !== 'off' && cachedTranscript?.text ? (
            <ScalePressable
              pressedScale={0.98}
              onPress={handleRetranscribe}
              style={[
                styles.transcriptStaleBar,
                {
                  backgroundColor: lightFg ? 'rgba(255,255,255,0.16)' : palette.tintSoft,
                },
              ]}
            >
              <MaterialCommunityIcons
                name="auto-fix"
                size={13}
                color={lightFg ? '#FFFFFF' : palette.tint}
              />
              <Text
                numberOfLines={1}
                style={[styles.transcriptStaleText, { color: lightFg ? '#FFFFFF' : palette.tint }]}
              >
                {t('已切换至 {model}，点击用新模型重转', { model: activeEngineShortLabel })}
              </Text>
            </ScalePressable>
          ) : null}
          {asrError && !asrLoading ? (
            <View style={styles.transcriptErrRow}>
              <Text
                style={[
                  styles.transcriptErrText,
                  { color: lightFg ? 'rgba(255,255,255,0.88)' : '#EF4444' },
                ]}
              >
                {asrError}
              </Text>
              {asrMode !== 'off' ? (
                <ScalePressable
                  pressedScale={0.94}
                  onPress={handleRetranscribe}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                  style={styles.retryBtn}
                >
                  <Text
                    numberOfLines={1}
                    allowFontScaling={false}
                    style={[styles.retryText, { color: lightFg ? '#FFFFFF' : palette.tint }]}
                  >
                    {t('重试')}
                  </Text>
                </ScalePressable>
              ) : null}
            </View>
          ) : null}
        </>
      ) : (
        <View style={styles.transcriptErrRow}>
          <Text
            style={[
              styles.transcriptErrText,
              { color: lightFg ? 'rgba(255,255,255,0.88)' : '#EF4444' },
            ]}
          >
            {asrError}
          </Text>
          <ScalePressable
            pressedScale={0.94}
            onPress={handleRetranscribe}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            style={styles.retryBtn}
          >
            <Text
              numberOfLines={1}
              allowFontScaling={false}
              style={[styles.retryText, { color: lightFg ? '#FFFFFF' : palette.tint }]}
            >
              {t('重试')}
            </Text>
          </ScalePressable>
        </View>
      )}
    </SpringDisclosure>
  ) : null;

  const mainRow = !hasSiblingActions ? (
    barNode
  ) : (
    <View
      style={[
        styles.rowWrap,
        fullWidth || Boolean(trailingAction)
          ? styles.rowWrapFull
          : showTranscriptCard
            ? styles.rowWrapStretch
            : null,
        !canShowTranscript ? style : null,
      ]}
    >
      <View style={useFullRow ? [styles.rowFlex, { minWidth: pillMinWidth }] : styles.rowShrink}>
        {barNode}
      </View>
      {fallbackBtnNode}
      {rateBtnNode}
      {asrTriggerNode}
      {trailingAction}
    </View>
  );

  if (!canShowTranscript) return mainRow;

  return (
    <View
      style={[
        fullWidth
          ? styles.outerWrapFull
          : showTranscriptCard
            ? [styles.outerWrap, { minWidth: expandedMinWidth }]
            : styles.outerWrap,
        style,
      ]}
    >
      {mainRow}
      {transcriptNode}
    </View>
  );
});

const styles = StyleSheet.create({
  outerWrap: {
    maxWidth: '100%',
  },
  outerWrapFull: {
    width: '100%',
    maxWidth: '100%',
  },
  rowWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rowWrapFull: {
    width: '100%',
  },
  rowWrapStretch: {
    alignSelf: 'stretch',
  },
  rowFlex: {
    flex: 1,
    minWidth: 0,
  },
  rowShrink: {
    flexShrink: 1,
    minWidth: 0,
  },
  pill: {
    height: 42,
    maxWidth: '100%',
    borderRadius: 21,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: 6,
    paddingRight: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    overflow: 'hidden',
  },
  pillFull: {
    width: '100%',
  },
  playBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  playIconOffset: {
    marginLeft: 1.5,
  },
  waveTrack: {
    flex: 1,
    minWidth: 32,
    height: 24,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 1.5,
    overflow: 'hidden',
  },
  waveBar: {
    flex: 1,
    maxWidth: 3.5,
    borderRadius: 2,
    borderCurve: 'continuous',
  },
  timeText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
    flexShrink: 0,
  },
  ratePill: {
    height: 28,
    minWidth: 32,
    paddingHorizontal: 7,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  rateText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  fallbackBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  asrBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  asrBtnText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },
  transcriptCard: {
    alignSelf: 'stretch',
    marginTop: 8,
    borderRadius: 12,
    borderCurve: 'continuous',
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 6,
  },
  transcriptHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  transcriptBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flex: 1,
    minWidth: 0,
  },
  transcriptBadge: {
    fontSize: 10.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    flexShrink: 1,
  },
  transcriptActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
  },
  transcriptRetranscribeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    height: 22,
    paddingHorizontal: 7,
    borderRadius: 11,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  transcriptRetranscribeText: {
    fontSize: 10.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },
  transcriptBody: {
    fontSize: 13.5,
    fontFamily: fontFamily.system,
    lineHeight: 21,
  },
  transcriptStaleBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 9,
    borderCurve: 'continuous',
  },
  transcriptStaleText: {
    flex: 1,
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  transcriptErrRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  transcriptErrText: {
    flex: 1,
    minWidth: 0,
    fontSize: 11,
    fontFamily: fontFamily.system,
    lineHeight: 16,
  },
  retryBtn: {
    flexShrink: 0,
  },
  retryText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
});

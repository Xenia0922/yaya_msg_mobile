import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Reanimated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { NetworkImage } from '../../components/NetworkImage';
import { useI18n } from '../../i18n';
import { extractVideoThumbnail, peekVideoThumbnail } from '../../native/VideoSnapshot';
import { usePlayerStore } from '../../player/store/playerStore';
import {
  formatRoomVideoTime,
  type RoomVideoFeedItem,
  type RoomVideoMediaLike,
} from './roomVideoFeed';

interface Props<TMedia extends RoomVideoMediaLike> {
  enabled: boolean;
  currentIndex: number;
  totalCount: number;
  currentItem: RoomVideoFeedItem<TMedia> | null;
  prevItem: RoomVideoFeedItem<TMedia> | null;
  nextItem: RoomVideoFeedItem<TMedia> | null;
  controlsVisible: boolean;
  cleanScreen: boolean;
  inPip: boolean;
  topInset: number;
  bottomInset: number;
  onStep: (direction: 'next' | 'prev') => void;
  onBoundary: (edge: 'start' | 'end') => void;
  children: React.ReactNode;
}

interface HandoffCoverState {
  url: string;
  remoteCover: string;
  localThumb: string;
}

const HANDOFF_FALLBACK_TIMEOUT_MS = 1400;
const HANDOFF_FADE_MS = 90;

function SlidePreviewCard<TMedia extends RoomVideoMediaLike>({
  item,
  indexLabel,
  thumbUri,
  height,
  offsetY,
}: {
  item: RoomVideoFeedItem<TMedia>;
  indexLabel: string;
  thumbUri: string;
  height: number;
  offsetY: number;
}) {
  const remoteCover = String(item.media.cover || '').trim();
  const localThumb = !remoteCover ? thumbUri : '';
  const hasVisualCover = Boolean(remoteCover || localThumb);
  return (
    <View
      pointerEvents="none"
      style={[
        styles.previewCard,
        {
          height,
          transform: [{ translateY: offsetY }],
        },
      ]}
    >
      {remoteCover ? (
        <NetworkImage
          source={{ uri: remoteCover }}
          style={StyleSheet.absoluteFill}
          resizeMode="contain"
          thumbnail={960}
          fallback={false}
          fadeDuration={0}
        />
      ) : localThumb ? (
        <Image
          source={{ uri: localThumb }}
          style={StyleSheet.absoluteFill}
          resizeMode="contain"
          fadeDuration={0}
        />
      ) : null}
      {!hasVisualCover ? (
        <View style={styles.previewCenter}>
          <View style={styles.previewPlayCircle}>
            <MaterialCommunityIcons name="play" size={28} color="#fff" style={{ marginLeft: 3 }} />
          </View>
          {item.senderName ? (
            <Text style={styles.previewName} numberOfLines={1}>
              {item.senderName}
            </Text>
          ) : null}
          <View style={styles.previewIndexPill}>
            <Text style={styles.previewIndexText}>{indexLabel}</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

export function RoomVideoSwipeDeck<TMedia extends RoomVideoMediaLike>({
  enabled,
  currentIndex,
  totalCount,
  currentItem,
  prevItem,
  nextItem,
  controlsVisible,
  cleanScreen,
  inPip,
  topInset,
  bottomInset,
  onStep,
  onBoundary,
  children,
}: Props<TMedia>) {
  const { t } = useI18n();
  const { height: winHeight } = useWindowDimensions();
  const [deckHeight, setDeckHeight] = useState(winHeight);
  const effectiveH = deckHeight > 0 ? deckHeight : Math.max(winHeight, 1);

  const firstFrameUrl = usePlayerStore((s) => (enabled ? s.firstFrameUrl : ''));
  const playbackState = usePlayerStore((s) => (enabled ? s.state : 'idle'));
  const storeSourceUrl = usePlayerStore((s) => (enabled ? s.source?.url || '' : ''));

  const [thumbMap, setThumbMap] = useState<Record<string, string>>({});
  const thumbMapRef = useRef(thumbMap);
  thumbMapRef.current = thumbMap;

  const [handoffCover, setHandoffCover] = useState<HandoffCoverState | null>(null);
  const handoffCoverRef = useRef<HandoffCoverState | null>(null);
  handoffCoverRef.current = handoffCover;

  const currentUrl = currentItem?.media.url || '';
  const prevItemRef = useRef(prevItem);
  prevItemRef.current = prevItem;
  const nextItemRef = useRef(nextItem);
  nextItemRef.current = nextItem;

  const translateY = useSharedValue(0);
  const handoffOpacity = useSharedValue(0);
  const handoffVisibleSV = useSharedValue(0);
  const deckHSV = useSharedValue(effectiveH);
  const hasPrevSV = useSharedValue(prevItem ? 1 : 0);
  const hasNextSV = useSharedValue(nextItem ? 1 : 0);
  const controlsVisibleSV = useSharedValue(controlsVisible ? 1 : 0);
  const topExclusionSV = useSharedValue(topInset + 58);
  const bottomExclusionSV = useSharedValue(bottomInset + 124);
  const ignoreDragSV = useSharedValue(0);
  const committingSV = useSharedValue(0);

  const commitResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handoffFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handoffRaf1Ref = useRef<number | null>(null);
  const handoffRaf2Ref = useRef<number | null>(null);
  const handoffDissolveRafRef = useRef<number | null>(null);
  const handoffSeqRef = useRef(0);
  const handoffDissolvingRef = useRef(false);

  const onStepRef = useRef(onStep);
  onStepRef.current = onStep;
  const onBoundaryRef = useRef(onBoundary);
  onBoundaryRef.current = onBoundary;

  useEffect(() => {
    deckHSV.value = effectiveH;
  }, [deckHSV, effectiveH]);

  useEffect(() => {
    hasPrevSV.value = prevItem ? 1 : 0;
  }, [hasPrevSV, prevItem]);

  useEffect(() => {
    hasNextSV.value = nextItem ? 1 : 0;
  }, [hasNextSV, nextItem]);

  useEffect(() => {
    controlsVisibleSV.value = controlsVisible ? 1 : 0;
  }, [controlsVisibleSV, controlsVisible]);

  useEffect(() => {
    topExclusionSV.value = topInset + 58;
    bottomExclusionSV.value = bottomInset + 124;
  }, [bottomExclusionSV, bottomInset, topExclusionSV, topInset]);

  const clearPendingRafs = useCallback(() => {
    if (handoffRaf1Ref.current != null) {
      cancelAnimationFrame(handoffRaf1Ref.current);
      handoffRaf1Ref.current = null;
    }
    if (handoffRaf2Ref.current != null) {
      cancelAnimationFrame(handoffRaf2Ref.current);
      handoffRaf2Ref.current = null;
    }
    if (handoffDissolveRafRef.current != null) {
      cancelAnimationFrame(handoffDissolveRafRef.current);
      handoffDissolveRafRef.current = null;
    }
  }, []);

  const dismissHandoffImmediately = useCallback(() => {
    handoffSeqRef.current += 1;
    handoffDissolvingRef.current = false;
    clearPendingRafs();
    if (handoffFallbackTimerRef.current) {
      clearTimeout(handoffFallbackTimerRef.current);
      handoffFallbackTimerRef.current = null;
    }
    handoffOpacity.value = 0;
    handoffVisibleSV.value = 0;
    setHandoffCover(null);
  }, [clearPendingRafs, handoffOpacity, handoffVisibleSV]);

  const finishHandoffClear = useCallback(
    (seq: number) => {
      if (handoffSeqRef.current !== seq) return;
      handoffDissolvingRef.current = false;
      handoffVisibleSV.value = 0;
      setHandoffCover(null);
    },
    [handoffVisibleSV],
  );

  const dissolveHandoff = useCallback(
    (seq: number) => {
      if (handoffSeqRef.current !== seq || handoffDissolvingRef.current) return;
      handoffDissolvingRef.current = true;
      if (handoffFallbackTimerRef.current) {
        clearTimeout(handoffFallbackTimerRef.current);
        handoffFallbackTimerRef.current = null;
      }
      handoffDissolveRafRef.current = requestAnimationFrame(() => {
        handoffDissolveRafRef.current = null;
        if (handoffSeqRef.current !== seq) return;
        handoffOpacity.value = withTiming(
          0,
          { duration: HANDOFF_FADE_MS, easing: Easing.out(Easing.quad) },
          (finished) => {
            if (finished) {
              runOnJS(finishHandoffClear)(seq);
            }
          },
        );
      });
    },
    [finishHandoffClear, handoffOpacity],
  );

  // Release the frozen handoff bridge as soon as the new video physically renders frame 1
  useEffect(() => {
    if (!handoffCover) return;
    if (
      firstFrameUrl === handoffCover.url ||
      (playbackState === 'error' && storeSourceUrl === handoffCover.url)
    ) {
      dissolveHandoff(handoffSeqRef.current);
    }
  }, [dissolveHandoff, firstFrameUrl, handoffCover, playbackState, storeSourceUrl]);

  useEffect(() => {
    if (!enabled && handoffCoverRef.current) {
      dismissHandoffImmediately();
    }
  }, [dismissHandoffImmediately, enabled]);

  useEffect(() => {
    if (commitResetTimerRef.current) {
      clearTimeout(commitResetTimerRef.current);
      commitResetTimerRef.current = null;
    }
    translateY.value = 0;
    committingSV.value = 0;
  }, [currentUrl, committingSV, translateY]);

  useEffect(() => {
    return () => {
      clearPendingRafs();
      if (commitResetTimerRef.current) {
        clearTimeout(commitResetTimerRef.current);
        commitResetTimerRef.current = null;
      }
      if (handoffFallbackTimerRef.current) {
        clearTimeout(handoffFallbackTimerRef.current);
        handoffFallbackTimerRef.current = null;
      }
    };
  }, [clearPendingRafs]);

  useEffect(() => {
    if (!enabled) return undefined;
    const targets = [prevItem, currentItem, nextItem].filter(
      (entry): entry is RoomVideoFeedItem<TMedia> => Boolean(entry && entry.media.url),
    );
    if (!targets.length) return undefined;
    let alive = true;
    for (let i = 0; i < targets.length; i += 1) {
      const entry = targets[i];
      if (!entry || entry.media.cover) continue;
      const url = entry.media.url;
      const cached = peekVideoThumbnail(url);
      if (cached?.uri) {
        setThumbMap((prev) => (prev[url] === cached.uri ? prev : { ...prev, [url]: cached.uri }));
        continue;
      }
      void extractVideoThumbnail(url).then((res) => {
        if (!alive || !res?.uri) return;
        setThumbMap((prev) => (prev[url] === res.uri ? prev : { ...prev, [url]: res.uri }));
      });
    }
    return () => {
      alive = false;
    };
  }, [currentItem, enabled, nextItem, prevItem]);

  const [switchBannerVisible, setSwitchBannerVisible] = useState(false);
  const switchBannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevUrlRef = useRef(currentUrl);
  useEffect(() => {
    if (!currentUrl) return undefined;
    if (prevUrlRef.current && prevUrlRef.current !== currentUrl) {
      setSwitchBannerVisible(true);
      if (switchBannerTimerRef.current) clearTimeout(switchBannerTimerRef.current);
      switchBannerTimerRef.current = setTimeout(() => {
        setSwitchBannerVisible(false);
        switchBannerTimerRef.current = null;
      }, 2200);
    }
    prevUrlRef.current = currentUrl;
    return () => {
      if (switchBannerTimerRef.current) {
        clearTimeout(switchBannerTimerRef.current);
        switchBannerTimerRef.current = null;
      }
    };
  }, [currentUrl]);

  const handleCommitStep = useCallback(
    (direction: 'next' | 'prev') => {
      clearPendingRafs();
      if (commitResetTimerRef.current) clearTimeout(commitResetTimerRef.current);
      if (handoffFallbackTimerRef.current) {
        clearTimeout(handoffFallbackTimerRef.current);
        handoffFallbackTimerRef.current = null;
      }

      const target = direction === 'next' ? nextItemRef.current : prevItemRef.current;
      const seq = ++handoffSeqRef.current;
      handoffDissolvingRef.current = false;

      if (target?.media?.url) {
        const remoteCover = String(target.media.cover || '').trim();
        const localThumb = !remoteCover
          ? thumbMapRef.current[target.media.url] || peekVideoThumbnail(target.media.url)?.uri || ''
          : '';
        handoffOpacity.value = 1;
        handoffVisibleSV.value = 1;
        setHandoffCover({
          url: target.media.url,
          remoteCover,
          localThumb,
        });

        // Wait 2 animation frames so the frozen handoff cover is painted on GPU before resetting track & switching source
        handoffRaf1Ref.current = requestAnimationFrame(() => {
          handoffRaf1Ref.current = null;
          if (handoffSeqRef.current !== seq) return;
          handoffRaf2Ref.current = requestAnimationFrame(() => {
            handoffRaf2Ref.current = null;
            if (handoffSeqRef.current !== seq) return;
            translateY.value = 0;
            committingSV.value = 0;
            onStepRef.current(direction);
          });
        });

        handoffFallbackTimerRef.current = setTimeout(() => {
          handoffFallbackTimerRef.current = null;
          dissolveHandoff(seq);
        }, HANDOFF_FALLBACK_TIMEOUT_MS);
        return;
      }

      onStepRef.current(direction);
      commitResetTimerRef.current = setTimeout(() => {
        translateY.value = 0;
        committingSV.value = 0;
        commitResetTimerRef.current = null;
      }, 360);
    },
    [clearPendingRafs, committingSV, dissolveHandoff, handoffOpacity, handoffVisibleSV, translateY],
  );

  const handleBoundary = useCallback((edge: 'start' | 'end') => {
    onBoundaryRef.current(edge);
  }, []);

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled && totalCount > 1)
        .activeOffsetY([-22, 22])
        .failOffsetX([-18, 18])
        .onBegin((e) => {
          'worklet';
          if (committingSV.value === 1) {
            ignoreDragSV.value = 1;
            return;
          }
          if (controlsVisibleSV.value === 1) {
            const h = deckHSV.value;
            if (e.y < topExclusionSV.value || e.y > h - bottomExclusionSV.value) {
              ignoreDragSV.value = 1;
              return;
            }
          }
          ignoreDragSV.value = 0;
        })
        .onUpdate((e) => {
          'worklet';
          if (ignoreDragSV.value === 1 || committingSV.value === 1) return;
          if (handoffVisibleSV.value === 1 && Math.abs(e.translationY) > 4) {
            handoffVisibleSV.value = 0;
            handoffOpacity.value = 0;
            runOnJS(dismissHandoffImmediately)();
          }
          const dy = e.translationY;
          if (dy < 0) {
            translateY.value = hasNextSV.value === 1 ? dy : Math.max(-110, dy * 0.26);
          } else {
            translateY.value = hasPrevSV.value === 1 ? dy : Math.min(110, dy * 0.26);
          }
        })
        .onEnd((e) => {
          'worklet';
          if (ignoreDragSV.value === 1 || committingSV.value === 1) return;
          const h = deckHSV.value;
          const distThreshold = Math.min(110, h * 0.16);
          const dy = e.translationY;
          const vy = e.velocityY;
          const wantNext = dy < -distThreshold || (vy < -650 && dy < -28);
          const wantPrev = dy > distThreshold || (vy > 650 && dy > 28);
          if (wantNext) {
            if (hasNextSV.value === 1) {
              committingSV.value = 1;
              translateY.value = withTiming(
                -h,
                { duration: 180, easing: Easing.out(Easing.cubic) },
                (finished) => {
                  if (finished) {
                    runOnJS(handleCommitStep)('next');
                  } else {
                    committingSV.value = 0;
                    translateY.value = 0;
                  }
                },
              );
              return;
            }
            if (dy < -44) runOnJS(handleBoundary)('end');
          } else if (wantPrev) {
            if (hasPrevSV.value === 1) {
              committingSV.value = 1;
              translateY.value = withTiming(
                h,
                { duration: 180, easing: Easing.out(Easing.cubic) },
                (finished) => {
                  if (finished) {
                    runOnJS(handleCommitStep)('prev');
                  } else {
                    committingSV.value = 0;
                    translateY.value = 0;
                  }
                },
              );
              return;
            }
            if (dy > 44) runOnJS(handleBoundary)('start');
          }
          translateY.value = withTiming(0, { duration: 180, easing: Easing.out(Easing.cubic) });
        })
        .onFinalize(() => {
          'worklet';
          ignoreDragSV.value = 0;
          if (committingSV.value === 0 && translateY.value !== 0) {
            translateY.value = withTiming(0, { duration: 180, easing: Easing.out(Easing.cubic) });
          }
        }),
    [
      bottomExclusionSV,
      committingSV,
      controlsVisibleSV,
      deckHSV,
      dismissHandoffImmediately,
      enabled,
      handleBoundary,
      handleCommitStep,
      handoffOpacity,
      handoffVisibleSV,
      hasNextSV,
      hasPrevSV,
      ignoreDragSV,
      topExclusionSV,
      totalCount,
      translateY,
    ],
  );

  const trackStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));

  const handoffAnimStyle = useAnimatedStyle(() => ({
    opacity: handoffOpacity.value,
  }));

  const prevThumb = prevItem
    ? thumbMap[prevItem.media.url] || peekVideoThumbnail(prevItem.media.url)?.uri || ''
    : '';
  const nextThumb = nextItem
    ? thumbMap[nextItem.media.url] || peekVideoThumbnail(nextItem.media.url)?.uri || ''
    : '';

  const showMetaHud =
    enabled && !cleanScreen && !inPip && currentItem && (controlsVisible || switchBannerVisible);
  const swipeHintText =
    totalCount > 1
      ? currentIndex <= 0
        ? t('上滑看下一个')
        : currentIndex >= totalCount - 1
          ? t('下滑看上一个')
          : t('上下滑切换视频')
      : '';
  const timeLabel = currentItem ? formatRoomVideoTime(currentItem.timeMs) : '';

  return (
    <GestureDetector gesture={panGesture}>
      <View
        style={styles.root}
        onLayout={(e) => {
          const h = e.nativeEvent.layout.height;
          if (h > 0 && Math.abs(h - deckHeight) > 0.5) {
            setDeckHeight(h);
          }
        }}
      >
        <Reanimated.View style={[styles.track, trackStyle]}>
          {enabled && prevItem ? (
            <SlidePreviewCard
              item={prevItem}
              indexLabel={`${Math.max(1, currentIndex)} / ${totalCount}`}
              thumbUri={prevThumb}
              height={effectiveH}
              offsetY={-effectiveH}
            />
          ) : null}
          <View style={styles.stage}>{children}</View>
          {enabled && nextItem ? (
            <SlidePreviewCard
              item={nextItem}
              indexLabel={`${Math.min(totalCount, currentIndex + 2)} / ${totalCount}`}
              thumbUri={nextThumb}
              height={effectiveH}
              offsetY={effectiveH}
            />
          ) : null}
        </Reanimated.View>

        {handoffCover ? (
          <Reanimated.View pointerEvents="none" style={[styles.handoffOverlay, handoffAnimStyle]}>
            {handoffCover.remoteCover ? (
              <NetworkImage
                source={{ uri: handoffCover.remoteCover }}
                style={StyleSheet.absoluteFill}
                resizeMode="contain"
                thumbnail={960}
                fallback={false}
                fadeDuration={0}
              />
            ) : handoffCover.localThumb ? (
              <Image
                source={{ uri: handoffCover.localThumb }}
                style={StyleSheet.absoluteFill}
                resizeMode="contain"
                fadeDuration={0}
              />
            ) : null}
          </Reanimated.View>
        ) : null}

        {showMetaHud ? (
          <View
            pointerEvents="none"
            style={[
              styles.metaOverlay,
              { bottom: Math.max(bottomInset, 10) + (controlsVisible ? 124 : 22) },
            ]}
          >
            <View style={styles.metaPillRow}>
              {totalCount > 1 && currentIndex >= 0 ? (
                <View style={styles.counterPill}>
                  <MaterialCommunityIcons name="swap-vertical" size={13} color="#fff" />
                  <Text allowFontScaling={false} style={styles.counterText}>
                    {currentIndex + 1} / {totalCount}
                  </Text>
                </View>
              ) : null}
              {timeLabel ? (
                <View style={styles.timePill}>
                  <Text allowFontScaling={false} style={styles.timeText}>
                    {timeLabel}
                  </Text>
                </View>
              ) : null}
              {swipeHintText ? (
                <View style={styles.hintPill}>
                  <Text allowFontScaling={false} style={styles.hintText}>
                    {swipeHintText}
                  </Text>
                </View>
              ) : null}
            </View>
            {currentItem.caption ? (
              <Text style={styles.captionText} numberOfLines={2}>
                {currentItem.caption}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    overflow: 'hidden',
    backgroundColor: '#000',
  },
  track: {
    flex: 1,
  },
  stage: {
    flex: 1,
  },
  handoffOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000',
    zIndex: 12,
  },
  previewCard: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    backgroundColor: '#000',
    justifyContent: 'center',
    alignItems: 'center',
  },
  previewCenter: {
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 24,
  },
  previewPlayCircle: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: 'rgba(0,0,0,0.52)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.28)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewName: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
    textShadowColor: 'rgba(0,0,0,0.65)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  previewIndexPill: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.48)',
  },
  previewIndexText: {
    color: 'rgba(255,255,255,0.88)',
    fontSize: 12,
    fontWeight: '600',
  },
  metaOverlay: {
    position: 'absolute',
    left: 16,
    right: 16,
    gap: 6,
    zIndex: 14,
  },
  metaPillRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  counterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.48)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  counterText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '700',
  },
  timePill: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.38)',
  },
  timeText: {
    color: 'rgba(255,255,255,0.84)',
    fontSize: 11.5,
    fontWeight: '500',
  },
  hintPill: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.34)',
  },
  hintText: {
    color: 'rgba(255,255,255,0.72)',
    fontSize: 11,
    fontWeight: '500',
  },
  captionText: {
    color: 'rgba(255,255,255,0.94)',
    fontSize: 13.5,
    lineHeight: 19,
    textShadowColor: 'rgba(0,0,0,0.6)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
});

export default RoomVideoSwipeDeck;

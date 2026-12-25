import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import Reanimated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useNavigation } from '@react-navigation/native';
import { LinearGradient } from 'expo-linear-gradient';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { NetworkImage } from '../../components/NetworkImage';
import { Skeleton } from '../../components/Skeleton';
import { GlassSurface } from '../../components/GlassSurface';
import { SquircleView } from '../../components/SquircleView';
import { Button } from '../../components/Button';
import { FadeInView, PulseRingDot, ScalePressable } from '../../components/Motion';
import { SectionTitle } from '../../components/SectionTitle';
import { useAccessibilityPrefs } from '../../hooks/useAccessibilityPrefs';
import { radii, spacing, usePalette } from '../../theme';
import { useI18n } from '../../i18n';
import { hapticSelection } from '../../utils/haptics';
import { styles } from './styles';
import type { LiveCardItem } from './types';

const DOT_SPRING = { damping: 22, stiffness: 320, mass: 0.65 };

export interface LiveModuleProps {
  lives: LiveCardItem[];
  livesOk: boolean;
  livesError: string;
  bannerCount?: number;
  safeBannerIndex?: number;
  onRetry: () => void;
  onPressAll: () => void;
  onPressLive: (_item: LiveCardItem) => void;
  onSelectBanner?: (_index: number) => void;
  onBannerDragChange?: (_dragging: boolean) => void;
}

function LiveBanner({
  item,
  paused,
  onPress,
}: {
  item: LiveCardItem;
  paused?: boolean;
  onPress: () => void;
}) {
  const { t } = useI18n();
  const palette = usePalette();
  const [broken, setBroken] = useState(false);
  const retriedRef = useRef(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    },
    [],
  );

  const handleCoverError = () => {
    if (!retriedRef.current) {
      retriedRef.current = true;
      setBroken(true);
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null;
        setBroken(false);
      }, 3000);
    } else {
      setBroken(true);
    }
  };
  return (
    <ScalePressable
      style={styles.liveBanner}
      onPress={() => {
        hapticSelection();
        onPress();
      }}
      pressedScale={0.98}
      accessibilityRole="button"
      accessibilityLabel={item.nickname ? `${item.nickname} ${item.title}` : item.title}
    >
      <SquircleView
        radius={radii.lg}
        style={[
          styles.liveBannerWrap,
          {
            backgroundColor: palette.fill3,
            borderColor: palette.innerStroke,
            borderWidth: StyleSheet.hairlineWidth,
          },
        ]}
      >
        {!broken && item.cover ? (
          <NetworkImage
            source={{ uri: item.cover }}
            style={styles.liveBannerCover}
            resizeMode="cover"
            fallback={false}

            thumbnail={1080}
            onError={handleCoverError}
          />
        ) : (
          <View style={styles.liveBannerFallback}>
            <MaterialCommunityIcons name="video" color={palette.labelSecondary} size={44} />
          </View>
        )}

        <LinearGradient
          pointerEvents="none"
          colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.35)', 'rgba(0,0,0,0.88)']}
          locations={[0, 0.5, 1]}
          style={styles.liveBannerShade}
        />
        <View style={[styles.liveBadge, styles.liveBannerBadge]}>
          <PulseRingDot color="#FF453A" size={6} paused={paused} />
          <Text style={styles.liveBadgeText}>{t('直播中')}</Text>
        </View>
        <View style={styles.liveBannerInfo}>
          <Text style={styles.liveBannerTitle} numberOfLines={2}>
            {item.title}
          </Text>
          <Text style={styles.liveBannerNick} numberOfLines={1}>
            {item.nickname}
          </Text>
        </View>
      </SquircleView>
    </ScalePressable>
  );
}

function AnimatedDots({
  active,
  color,
  idle,
  onPress,
  label,
}: {
  active: boolean;
  color: string;
  idle: string;
  onPress?: () => void;
  label?: string;
}) {
  const { reduceMotion } = useAccessibilityPrefs();
  const dotWidth = useSharedValue(active ? 16 : 6);
  const dotScale = useSharedValue(active ? 1 : 0.92);
  useEffect(() => {
    const nextWidth = active ? 16 : 6;
    const nextScale = active ? 1 : 0.92;
    dotWidth.value = reduceMotion ? nextWidth : withSpring(nextWidth, DOT_SPRING);
    dotScale.value = reduceMotion ? nextScale : withSpring(nextScale, DOT_SPRING);
  }, [active, dotScale, dotWidth, reduceMotion]);
  const dotAnimatedStyle = useAnimatedStyle(() => ({
    width: dotWidth.value,
    transform: [{ scale: dotScale.value }],
  }));
  return (
    <ScalePressable
      style={styles.dotSlot}
      onPress={onPress}
      hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
      pressedScale={0.85}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
    >
      <Reanimated.View
        style={[
          {
            height: 6,
            borderRadius: 3,
            borderCurve: 'continuous',
            backgroundColor: active ? color : idle,
          },
          dotAnimatedStyle,
        ]}
      />
    </ScalePressable>
  );
}

export default React.memo(function LiveModule({
  lives,
  livesOk,
  livesError,
  bannerCount: bannerCountProp,
  safeBannerIndex: safeBannerIndexProp,
  onRetry,
  onPressAll,
  onPressLive,
  onSelectBanner,
  onBannerDragChange,
}: LiveModuleProps) {
  const navigation = useNavigation<any>();
  const { width: screenWidth } = useWindowDimensions();
  const bannerW = Math.max(200, Math.round(screenWidth - spacing.md * 2));
  const bannerSkeletonH = Math.round((bannerW * 9) / 16);
  const { t } = useI18n();
  const palette = usePalette();
  const bannerCount = bannerCountProp ?? Math.min(4, lives.length);
  const controlled =
    typeof safeBannerIndexProp === 'number' && typeof onSelectBanner === 'function';
  const [localBannerIdx, setLocalBannerIdx] = useState(0);
  const safeBannerIndex = controlled
    ? Math.min(safeBannerIndexProp, Math.max(0, bannerCount - 1))
    : bannerCount > 0
      ? Math.min(localBannerIdx, bannerCount - 1)
      : 0;

  const bannerItems = lives.slice(0, bannerCount);
  const pagerRef = useRef<ScrollView | null>(null);
  const draggingRef = useRef(false);
  const resumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusedRef = useRef(navigation.isFocused ? navigation.isFocused() : true);
  const [isScreenFocused, setIsScreenFocused] = useState(() =>
    navigation.isFocused ? navigation.isFocused() : true,
  );
  const [isAppActive, setIsAppActive] = useState(
    () => !AppState.currentState || AppState.currentState === 'active',
  );
  const prevBannerWRef = useRef(bannerW);
  const prevScrollIdxRef = useRef(safeBannerIndex);

  useEffect(() => {
    const offFocus = navigation.addListener?.('focus', () => {
      focusedRef.current = true;
      setIsScreenFocused(true);
    });
    const offBlur = navigation.addListener?.('blur', () => {
      focusedRef.current = false;
      setIsScreenFocused(false);
    });
    const appSub = AppState.addEventListener('change', (s) => {
      setIsAppActive(s === 'active');
    });
    return () => {
      offFocus?.();
      offBlur?.();
      appSub.remove();
    };
  }, [navigation]);

  const dotPaused = !isScreenFocused || !isAppActive;

  useEffect(() => {
    if (controlled || bannerCount <= 1) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const isForeground = () => !AppState.currentState || AppState.currentState === 'active';
    const startLoop = () => {
      if (timer || !focusedRef.current || !isForeground()) return;
      timer = setInterval(() => {
        if (!focusedRef.current || !isForeground() || draggingRef.current) return;
        setLocalBannerIdx((i) => ((i < 0 ? 0 : Math.min(i, bannerCount - 1)) + 1) % bannerCount);
      }, 3200);
    };
    const stopLoop = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (resumeTimerRef.current) {
        clearTimeout(resumeTimerRef.current);
        resumeTimerRef.current = null;
      }
      draggingRef.current = false;
    };
    if (focusedRef.current && isForeground()) startLoop();
    const offFocus = navigation.addListener?.('focus', () => {
      focusedRef.current = true;
      startLoop();
    });
    const offBlur = navigation.addListener?.('blur', () => {
      focusedRef.current = false;
      stopLoop();
    });
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') startLoop();
      else stopLoop();
    });
    return () => {
      offFocus?.();
      offBlur?.();
      sub.remove();
      stopLoop();
    };
  }, [controlled, bannerCount, navigation]);

  useEffect(() => {
    if (bannerCount <= 1) return;
    const widthChanged = Math.abs(prevBannerWRef.current - bannerW) > 1;
    const idxChanged = prevScrollIdxRef.current !== safeBannerIndex;
    prevBannerWRef.current = bannerW;
    prevScrollIdxRef.current = safeBannerIndex;
    if (!draggingRef.current && (widthChanged || idxChanged)) {
      pagerRef.current?.scrollTo({
        x: safeBannerIndex * bannerW,
        animated: !widthChanged,
      });
    }
  }, [bannerCount, bannerW, safeBannerIndex]);

  const selectBanner = useCallback(
    (idx: number) => {
      if (controlled) {
        onSelectBanner(idx);
      } else {
        setLocalBannerIdx(idx);
      }
    },
    [controlled, onSelectBanner],
  );

  const handleSettle = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      draggingRef.current = false;
      if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current);
      if (!controlled) {
        draggingRef.current = true;
        resumeTimerRef.current = setTimeout(() => {
          resumeTimerRef.current = null;
          draggingRef.current = false;
        }, 1500);
      }
      onBannerDragChange?.(false);
      if (bannerCount <= 1 || bannerW <= 0) return;
      const offsetX = e.nativeEvent?.contentOffset?.x ?? 0;
      const nextIdx = Math.min(bannerCount - 1, Math.max(0, Math.round(offsetX / bannerW)));
      prevScrollIdxRef.current = nextIdx;
      if (nextIdx !== safeBannerIndex) {
        hapticSelection();
        selectBanner(nextIdx);
      }
    },
    [bannerCount, bannerW, controlled, onBannerDragChange, safeBannerIndex, selectBanner],
  );

  return (
    <View style={styles.sectionOuter}>
      <SectionTitle
        icon="broadcast"
        title={t('成员直播')}
        actionLabel={t('全部')}
        onAction={onPressAll}
      />

      {!livesOk && !livesError ? (
        <Skeleton
          width="100%"
          height={bannerSkeletonH}
          radius={radii.lg}
          style={{ marginTop: 0 }}
        />
      ) : livesError && !livesOk ? (
        <FadeInView delay={0} duration={220} distance={4}>
          <GlassSurface
            radius={20}
            role="card"
            frostedOnly
            style={[
              styles.liveStateCard,
              { backgroundColor: 'transparent', borderColor: palette.innerStroke },
            ]}
          >
            <MaterialCommunityIcons name="wifi-off" size={20} color={palette.labelSecondary} />
            <Text
              style={[styles.liveStateText, { color: palette.labelSecondary }]}
              numberOfLines={2}
            >
              {t('直播列表加载失败')}
            </Text>
            <Button title={t('重试')} variant="tinted" size="sm" onPress={onRetry} />
          </GlassSurface>
        </FadeInView>
      ) : livesOk && lives.length === 0 ? (
        <FadeInView delay={0} duration={220} distance={4}>
          <GlassSurface
            radius={20}
            role="card"
            frostedOnly
            style={[
              styles.liveStateCard,
              { backgroundColor: 'transparent', borderColor: palette.innerStroke },
            ]}
          >
            <MaterialCommunityIcons name="video-off" size={20} color={palette.labelSecondary} />
            <Text style={[styles.liveStateText, { color: palette.labelSecondary }]}>
              {t('此时段暂无成员直播')}
            </Text>
          </GlassSurface>
        </FadeInView>
      ) : livesOk ? (
        <FadeInView delay={0} duration={320}>
          {bannerItems.length > 0 ? (
            <View style={{ marginBottom: 12 }}>
              <ScrollView
                ref={pagerRef}
                horizontal
                pagingEnabled
                showsHorizontalScrollIndicator={false}
                decelerationRate="fast"
                nestedScrollEnabled
                scrollEnabled={bannerCount > 1}
                scrollEventThrottle={16}
                accessibilityHint={t('左右滑动切换直播')}
                onScrollBeginDrag={() => {
                  draggingRef.current = true;
                  if (resumeTimerRef.current) {
                    clearTimeout(resumeTimerRef.current);
                    resumeTimerRef.current = null;
                  }
                  onBannerDragChange?.(true);
                }}
                onScrollEndDrag={(e) => {
                  const vx = Math.abs(e.nativeEvent?.velocity?.x ?? 0);
                  if (vx < 0.08) handleSettle(e);
                }}
                onMomentumScrollEnd={handleSettle}
              >
                {bannerItems.map((live, i) => (
                  <View key={live.liveId} style={{ width: bannerW }}>
                    <LiveBanner
                      item={live}
                      paused={dotPaused || i !== safeBannerIndex}
                      onPress={() => onPressLive(live)}
                    />
                  </View>
                ))}
              </ScrollView>
              {bannerCount > 1 ? (
                <View style={styles.bannerDots}>
                  {bannerItems.map((live, i) => (
                    <AnimatedDots
                      key={live.liveId}
                      active={i === safeBannerIndex}
                      color={palette.tint}
                      idle={palette.fill3}
                      onPress={() => {
                        if (i !== safeBannerIndex) hapticSelection();
                        selectBanner(i);
                      }}
                      label={`${t('成员直播')} ${i + 1}`}
                    />
                  ))}
                </View>
              ) : null}
            </View>
          ) : null}
        </FadeInView>
      ) : null}
    </View>
  );
});

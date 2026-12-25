import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  findNodeHandle,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import * as Sharing from 'expo-sharing';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { AppleBottomSheet } from './AppleSheet';
import { NetworkImage } from './NetworkImage';
import { ScalePressable } from './Motion';
import { useI18n } from '../i18n';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { captureViewBitmap, isVideoSnapshotAvailable } from '../native/VideoSnapshot';
import { useUiStore } from '../store';
import { fontFamily, usePalette } from '../theme';
import { errorMessage } from '../utils/data';
import { hapticSelection, hapticSuccess } from '../utils/haptics';
import { AVATAR_THUMB_WIDTH } from '../utils/imageThumb';

export interface FlipPosterData {
  memberName: string;
  memberAvatar?: string;
  team?: string;
  question: string;
  answer: string;
  askerName?: string;
  askTime?: string;
  answerTime?: string;
  flipTypeLabel?: string;
}

type PosterThemeKey = 'rose' | 'midnight' | 'cream';

const POSTER_THEMES: Record<
  PosterThemeKey,
  {
    colors: [string, string];
    text: string;
    subText: string;
    boxBg: string;
    accent: string;
    badgeText: string;
    border: string;
  }
> = {
  rose: {
    colors: ['#FFF5F8', '#FFE4EC'],
    text: '#1F1B24',
    subText: '#6F5864',
    boxBg: 'rgba(255,255,255,0.78)',
    accent: '#E8537C',
    badgeText: '#FFFFFF',
    border: 'rgba(232,83,124,0.2)',
  },
  midnight: {
    colors: ['#181B2C', '#241B31'],
    text: '#F7F7FC',
    subText: '#B7B5C8',
    boxBg: 'rgba(255,255,255,0.09)',
    accent: '#FF7EA4',
    badgeText: '#FFFFFF',
    border: 'rgba(255,255,255,0.16)',
  },
  cream: {
    colors: ['#FBF8F1', '#F3EBDD'],
    text: '#26211A',
    subText: '#776D5E',
    boxBg: 'rgba(255,255,255,0.76)',
    accent: '#B97834',
    badgeText: '#FFFFFF',
    border: 'rgba(185,120,52,0.2)',
  },
};

export function FlipPosterModal({
  visible,
  onClose,
  data,
}: {
  visible: boolean;
  onClose: () => void;
  data: FlipPosterData | null;
}) {
  const { t } = useI18n();
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const showToast = useUiStore((s) => s.showToast);

  const [posterTheme, setPosterTheme] = useState<PosterThemeKey>('rose');
  const [hideAsker, setHideAsker] = useState(false);
  const [busyMode, setBusyMode] = useState<'save' | 'share' | null>(null);
  const cardRef = useRef<View | null>(null);
  const lastDataRef = useRef<FlipPosterData | null>(null);
  if (data) lastDataRef.current = data;
  const displayData = data ?? lastDataRef.current;

  const themeCfg = useMemo(() => POSTER_THEMES[posterTheme], [posterTheme]);

  if (!displayData) return null;

  const trimmedAsker = String(displayData.askerName || '').trim();
  const askMeta = [!hideAsker && trimmedAsker ? trimmedAsker : '', displayData.askTime || '']
    .filter(Boolean)
    .join(' · ');

  const handleCapture = async (mode: 'save' | 'share') => {
    if (busyMode) return;
    hapticSelection();
    if (!isVideoSnapshotAvailable) {
      showToast(t('当前平台暂不支持生成海报图片'));
      return;
    }
    const tag = cardRef.current ? findNodeHandle(cardRef.current) || 0 : 0;
    if (!tag) {
      showToast(t('卡片尚未渲染完成，请稍后重试'));
      return;
    }
    setBusyMode(mode);
    try {
      const hint = `${displayData.memberName || 'flip'}_poster`;
      const res = await captureViewBitmap(tag, hint, mode === 'save');
      if (mode === 'save') {
        hapticSuccess();
        showToast(t('已保存翻牌海报到相册'));
      } else if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(res.fileUri, { mimeType: 'image/png' });
        hapticSuccess();
      } else {
        hapticSuccess();
        showToast(t('已生成海报：{name}', { name: res.filename }));
      }
    } catch (e) {
      showToast(t('生成海报失败：{msg}', { msg: errorMessage(e) }));
    } finally {
      setBusyMode(null);
    }
  };

  return (
    <AppleBottomSheet
      visible={visible && Boolean(data)}
      onClose={onClose}
      backdropColor="rgba(0,0,0,0.52)"
      radius={24}
      sheetStyle={[
        styles.sheet,
        {
          backgroundColor: palette.surfaceElevated,
          paddingBottom: Math.max(20, insets.bottom + 12),
        },
      ]}
    >
      <View style={styles.topRow}>
        <Text style={[styles.sheetTitle, { color: palette.label }]}>{t('翻牌问答海报')}</Text>
        <ScalePressable
          onPress={() => {
            hapticSelection();
            onClose();
          }}
          pressedScale={0.92}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <MaterialCommunityIcons name="close" size={22} color={palette.labelSecondary} />
        </ScalePressable>
      </View>

      <View style={styles.controlsRow}>
        <View style={styles.themeDots}>
          {(
            [
              { key: 'rose', label: t('樱粉') },
              { key: 'midnight', label: t('夜色') },
              { key: 'cream', label: t('暖纸') },
            ] as const
          ).map((item) => {
            const active = posterTheme === item.key;
            return (
              <ScalePressable
                key={item.key}
                pressedScale={0.95}
                onPress={() => {
                  hapticSelection();
                  setPosterTheme(item.key);
                }}
                style={[
                  styles.themeChip,
                  {
                    backgroundColor: active ? palette.tint : palette.fill2,
                    borderColor: active ? palette.tint : palette.innerStroke,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.themeChipText,
                    { color: active ? palette.onTint : palette.labelSecondary },
                  ]}
                >
                  {item.label}
                </Text>
              </ScalePressable>
            );
          })}
        </View>
        {trimmedAsker ? (
          <ScalePressable
            pressedScale={0.95}
            onPress={() => {
              hapticSelection();
              setHideAsker((v) => !v);
            }}
            style={[
              styles.maskBtn,
              {
                backgroundColor: hideAsker ? palette.tintSoft : palette.fill2,
                borderColor: hideAsker ? palette.tint : palette.innerStroke,
              },
            ]}
          >
            <MaterialCommunityIcons
              name={hideAsker ? 'eye-off-outline' : 'eye-outline'}
              size={14}
              color={hideAsker ? palette.tint : palette.labelSecondary}
            />
            <Text
              style={[
                styles.maskBtnText,
                { color: hideAsker ? palette.tint : palette.labelSecondary },
              ]}
            >
              {hideAsker ? t('隐藏昵称') : t('显示昵称')}
            </Text>
          </ScalePressable>
        ) : null}
      </View>

      <ScrollView
        style={styles.previewScroll}
        contentContainerStyle={styles.previewContent}
        showsVerticalScrollIndicator={false}
      >
        <View ref={cardRef} collapsable={false} style={styles.posterClip}>
          <LinearGradient colors={themeCfg.colors} style={styles.posterCard}>
            <View style={styles.posterHeader}>
              <View style={[styles.avatarBox, { borderColor: themeCfg.border }]}>
                {displayData.memberAvatar ? (
                  <NetworkImage
                    source={{ uri: displayData.memberAvatar }}
                    style={styles.avatarImg}
                    resizeMode="cover"
                    thumbnail={AVATAR_THUMB_WIDTH}
                  />
                ) : (
                  <MaterialCommunityIcons name="star" size={20} color={themeCfg.accent} />
                )}
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[styles.memberName, { color: themeCfg.text }]} numberOfLines={1}>
                  {displayData.memberName}
                </Text>
                <Text style={[styles.memberSub, { color: themeCfg.subText }]} numberOfLines={1}>
                  {[displayData.team, displayData.flipTypeLabel].filter(Boolean).join(' · ') ||
                    t('翻牌问答')}
                </Text>
              </View>
            </View>

            <View
              style={[
                styles.qaBlock,
                { backgroundColor: themeCfg.boxBg, borderColor: themeCfg.border },
              ]}
            >
              <View style={styles.qaLabelRow}>
                <View style={[styles.qBadge, { backgroundColor: themeCfg.accent }]}>
                  <Text style={[styles.qBadgeText, { color: themeCfg.badgeText }]}>{t('问')}</Text>
                </View>
                {askMeta ? (
                  <Text style={[styles.qaMetaText, { color: themeCfg.subText }]} numberOfLines={1}>
                    {askMeta}
                  </Text>
                ) : null}
              </View>
              <Text style={[styles.qText, { color: themeCfg.text }]}>{displayData.question}</Text>
            </View>

            <View
              style={[
                styles.qaBlock,
                { backgroundColor: themeCfg.boxBg, borderColor: themeCfg.border },
              ]}
            >
              <View style={styles.qaLabelRow}>
                <View style={[styles.aBadge, { backgroundColor: `${themeCfg.accent}22` }]}>
                  <Text style={[styles.aBadgeText, { color: themeCfg.accent }]}>{t('答')}</Text>
                </View>
                <Text style={[styles.qaMetaText, { color: themeCfg.subText }]} numberOfLines={1}>
                  {displayData.memberName}
                  {displayData.answerTime ? ` · ${displayData.answerTime}` : ''}
                </Text>
              </View>
              <Text style={[styles.aText, { color: themeCfg.text }]}>{displayData.answer}</Text>
            </View>
          </LinearGradient>
        </View>
      </ScrollView>

      <View style={styles.bottomActions}>
        <ScalePressable
          pressedScale={0.96}
          disabled={Boolean(busyMode)}
          onPress={() => void handleCapture('save')}
          style={[
            styles.bottomBtn,
            { backgroundColor: palette.fill2, opacity: busyMode ? 0.6 : 1 },
          ]}
        >
          {busyMode === 'save' ? (
            <ActivityIndicator size="small" color={palette.label} />
          ) : (
            <MaterialCommunityIcons name="download" size={18} color={palette.label} />
          )}
          <Text style={[styles.bottomBtnText, { color: palette.label }]}>{t('保存到相册')}</Text>
        </ScalePressable>
        <ScalePressable
          pressedScale={0.96}
          disabled={Boolean(busyMode)}
          onPress={() => void handleCapture('share')}
          style={[styles.bottomBtn, { backgroundColor: palette.tint, opacity: busyMode ? 0.6 : 1 }]}
        >
          {busyMode === 'share' ? (
            <ActivityIndicator size="small" color={palette.onTint} />
          ) : (
            <MaterialCommunityIcons name="share-variant-outline" size={18} color={palette.onTint} />
          )}
          <Text style={[styles.bottomBtnText, { color: palette.onTint }]}>{t('分享海报')}</Text>
        </ScalePressable>
      </View>
    </AppleBottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: {
    paddingTop: 2,
    paddingHorizontal: 16,
    maxHeight: '88%',
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  sheetTitle: {
    fontSize: 17,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
    gap: 8,
  },
  themeDots: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  themeChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  themeChipText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  maskBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  maskBtnText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  previewScroll: {
    maxHeight: 440,
  },
  previewContent: {
    paddingBottom: 6,
  },
  posterClip: {
    borderRadius: 20,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  posterCard: {
    padding: 18,
    gap: 12,
  },
  posterHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatarBox: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarImg: { width: 44, height: 44 },
  memberName: {
    fontSize: 16,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  memberSub: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    marginTop: 2,
  },
  qaBlock: {
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 8,
  },
  qaLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  qBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderCurve: 'continuous',
  },
  qBadgeText: {
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  aBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderCurve: 'continuous',
  },
  aBadgeText: {
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  qaMetaText: {
    flex: 1,
    fontSize: 11,
    fontFamily: fontFamily.system,
  },
  qText: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: fontFamily.system,
  },
  aText: {
    fontSize: 15,
    lineHeight: 22,
    fontFamily: fontFamily.system,
    fontWeight: '500',
  },
  bottomActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
  },
  bottomBtn: {
    flex: 1,
    height: 44,
    borderRadius: 14,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  bottomBtnText: {
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
});

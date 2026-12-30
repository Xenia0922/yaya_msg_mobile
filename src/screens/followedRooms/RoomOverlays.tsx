import React, { useCallback } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { AppleBottomSheet } from '../../components/AppleSheet';
import { IOS_MODAL_KB_DONE_ID } from '../../components/IosKeyboardDoneAccessory';
import { ScalePressable } from '../../components/Motion';
import { NetworkImage } from '../../components/NetworkImage';
import { useKeyboardHeight } from '../../hooks/useKeyboardHeight';
import type { Palette } from '../../theme/colors';
import type { Member, RoomMessageWire } from '../../types';
import { messageText } from '../../utils/data';
import { hapticSelection } from '../../utils/haptics';
import { rgiftImage } from './messageUtils';
import { senderProfile, type LiveRankItem } from './roomDomain';
import { styles } from './styles';

export type GiftRow = {
  giftId?: string | number;
  id?: string | number;
  name?: string;
  giftName?: string;
  cost?: number | string;
  money?: number | string;
  price?: number | string;
  isPocketGift?: number | string;
  [key: string]: unknown;
};

type TranslateFn = (key: string, vars?: Record<string, string | number>) => string;

interface RoomRankOverlayProps {
  visible: boolean;
  onClose: () => void;
  bottomInset: number;
  palette: Palette;
  t: TranslateFn;
  rankStatus: string;
  rankLoading: boolean;
  rankRows: ReadonlyArray<LiveRankItem>;
}

export const RoomRankOverlay = React.memo(function RoomRankOverlay({
  visible,
  onClose,
  bottomInset,
  palette,
  t,
  rankStatus,
  rankLoading,
  rankRows,
}: RoomRankOverlayProps) {
  const handleClose = useCallback(() => {
    hapticSelection();
    onClose();
  }, [onClose]);

  const maxValue = visible
    ? rankRows.reduce((max, r) => Math.max(max, Number(r.value) || 0), 0)
    : 0;

  return (
    <AppleBottomSheet
      visible={visible}
      onClose={onClose}
      radius={24}
      backdropColor="rgba(0,0,0,0.48)"
      sheetStyle={[
        styles.roomRankPanel,
        {
          borderTopLeftRadius: 24,
          borderTopRightRadius: 24,
          borderCurve: 'continuous',
          paddingTop: 2,
          paddingBottom: Math.max(18, bottomInset + 12),
        },
      ]}
    >
      {visible ? (
        <>
          <View style={styles.roomRankHeader}>
            <Text style={[styles.roomRankTitle, { color: palette.label }]} numberOfLines={1}>
              {t('贡献榜')}
            </Text>
            <ScalePressable
              onPress={handleClose}
              pressedScale={0.92}
              activeOpacity={0.8}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              accessibilityRole="button"
              accessibilityLabel={t('关闭')}
            >
              <View style={[styles.roomRankClose, { backgroundColor: palette.fill2 }]}>
                <MaterialCommunityIcons name="close" color={palette.labelSecondary} size={18} />
              </View>
            </ScalePressable>
          </View>
          <Text style={[styles.roomRankStatus, { color: palette.labelSecondary }]}>
            {rankStatus}
          </Text>
          {rankLoading ? (
            <View style={styles.roomRankLoading}>
              <ActivityIndicator color={palette.tint} />
              <Text style={[styles.roomRankStatus, { color: palette.labelSecondary }]}>
                {t('加载中…')}
              </Text>
            </View>
          ) : (
            <ScrollView style={styles.roomRankList} showsVerticalScrollIndicator={false}>
              {rankRows.map((row, index) => {
                const valNum = Number(row.value) || 0;
                const progress = maxValue > 0 ? Math.max(0, Math.min(1, valNum / maxValue)) : 0;
                return (
                  <View
                    key={String(row.userId || row.id || index)}
                    style={[styles.roomRankRow, { borderBottomColor: palette.hairline }]}
                  >
                    <Text style={[styles.roomRankNo, { color: palette.tint }]}>
                      {row.rank || index + 1}
                    </Text>
                    {row.avatar ? (
                      <NetworkImage
                        source={{ uri: row.avatar }}
                        style={[styles.roomRankAvatar, { backgroundColor: palette.fill3 }]}
                        thumbnail={180}
                      />
                    ) : (
                      <View style={[styles.roomRankAvatar, { backgroundColor: palette.fill3 }]} />
                    )}
                    <View style={styles.roomRankInfo}>
                      <Text
                        style={[styles.roomRankName, { color: palette.label }]}
                        numberOfLines={1}
                      >
                        {row.name}
                      </Text>
                      <View
                        style={[styles.roomRankProgressTrack, { backgroundColor: palette.fill3 }]}
                      >
                        <View
                          style={[
                            styles.roomRankProgressFill,
                            {
                              width: `${progress * 100}%`,
                              backgroundColor: palette.tint,
                            },
                          ]}
                        />
                      </View>
                    </View>
                    <Text
                      style={[styles.roomRankValue, { color: palette.labelSecondary }]}
                      numberOfLines={1}
                    >
                      {row.value ? t('贡献 {value}', { value: row.value }) : t('贡献用户')}
                    </Text>
                  </View>
                );
              })}
            </ScrollView>
          )}
        </>
      ) : null}
    </AppleBottomSheet>
  );
});

interface RoomGiftOverlayProps {
  visible: boolean;
  onClose: () => void;
  bottomInset: number;
  palette: Palette;
  t: TranslateFn;
  giftMode: 'live' | 'room';
  giftTargetMemberName?: string;
  giftBalance: string;
  giftStatus: string;
  giftList: ReadonlyArray<GiftRow>;
  giftSel: GiftRow | null;
  giftNum: number;
  onSelectGift: (gift: GiftRow) => void;
  onChangeGiftNum: (num: number) => void;
  onSendGift: () => void;
  onOpenRecharge: () => void;
}

export const RoomGiftOverlay = React.memo(function RoomGiftOverlay({
  visible,
  onClose,
  bottomInset,
  palette,
  t,
  giftMode,
  giftTargetMemberName,
  giftBalance,
  giftStatus,
  giftList,
  giftSel,
  giftNum,
  onSelectGift,
  onChangeGiftNum,
  onSendGift,
  onOpenRecharge,
}: RoomGiftOverlayProps) {
  const handleClose = useCallback(() => {
    hapticSelection();
    onClose();
  }, [onClose]);

  const handleSend = useCallback(() => {
    hapticSelection();
    onSendGift();
  }, [onSendGift]);

  const handleRecharge = useCallback(() => {
    hapticSelection();
    onOpenRecharge();
  }, [onOpenRecharge]);

  const kbHeight = useKeyboardHeight(visible);

  const handleChangeNumText = useCallback(
    (raw: string) => {
      const digits = String(raw).replace(/\D/g, '').slice(0, 3);
      onChangeGiftNum(digits ? Math.min(999, Number(digits)) : 0);
    },
    [onChangeGiftNum],
  );

  return (
    <AppleBottomSheet
      visible={visible}
      onClose={onClose}
      radius={24}
      backdropColor="rgba(0,0,0,0.48)"
      sheetStyle={[
        styles.rgPanel,
        {
          borderTopLeftRadius: 24,
          borderTopRightRadius: 24,
          borderCurve: 'continuous',
          paddingTop: 2,
          paddingBottom: kbHeight > 0 ? kbHeight + 10 : Math.max(18, bottomInset + 12),
        },
      ]}
    >
      {visible ? (
        <>
          <View style={styles.rgHeader}>
            <Text style={[styles.rgTitle, { color: palette.label }]} numberOfLines={1}>
              {giftMode === 'room' ? t('房间送礼') : t('直播送礼')}
            </Text>
            <ScalePressable
              onPress={handleClose}
              pressedScale={0.92}
              activeOpacity={0.8}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              accessibilityRole="button"
              accessibilityLabel={t('关闭')}
            >
              <View style={[styles.roomRankClose, { backgroundColor: palette.fill2 }]}>
                <MaterialCommunityIcons name="close" color={palette.labelSecondary} size={18} />
              </View>
            </ScalePressable>
          </View>
          <Text style={[styles.rgStatus, { color: palette.labelSecondary }]} numberOfLines={1}>
            {giftMode === 'room' && giftTargetMemberName
              ? `${t('收礼：{name}', { name: giftTargetMemberName })} · `
              : ''}
            {giftBalance ? `${t('余额：{balance} 鸡腿', { balance: giftBalance })} · ` : ''}
            {giftStatus}
          </Text>
          <ScrollView
            style={styles.rgGrid}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
          >
            <View style={styles.rgGridInner}>
              {giftList.map((g, index) => {
                const gid = String(g.giftId || g.id || '');
                const pocket = Number(g.isPocketGift || 0) === 1;
                const stock = Number(g.giftTotal || g.stock || 0);
                const cost = Number(g.money ?? g.cost ?? g.price ?? 0) || 0;
                const active = !!giftSel && String(giftSel.giftId || giftSel.id || '') === gid;
                const img = rgiftImage(g);
                return (
                  <Pressable
                    key={`${gid}:${pocket ? 1 : 0}`}
                    pressRetentionOffset={16}
                    style={({ pressed }) => [
                      styles.rgCell,
                      {
                        backgroundColor: active ? palette.tintSoft : palette.fill2,
                        borderColor: active ? palette.tint : palette.hairline,
                        opacity: pressed ? 0.78 : 1,
                      },
                    ]}
                    onPress={() => {
                      hapticSelection();
                      onSelectGift(g);
                    }}
                  >
                    {img ? (
                      <NetworkImage source={{ uri: img }} style={styles.rgCellImg} thumbnail={96} />
                    ) : (
                      <View
                        style={[
                          styles.rgCellImg,
                          {
                            backgroundColor: palette.fill3,
                            alignItems: 'center',
                            justifyContent: 'center',
                          },
                        ]}
                      >
                        <MaterialCommunityIcons
                          name="gift-outline"
                          size={18}
                          color={palette.labelTertiary}
                        />
                      </View>
                    )}
                    <Text style={[styles.rgCellName, { color: palette.label }]} numberOfLines={1}>
                      {String(g.giftName || g.name || t('礼物 {n}', { n: index + 1 }))}
                      {pocket ? t('（背包）') : ''}
                    </Text>
                    {pocket ? (
                      <Text style={[styles.rgCellCost, { color: palette.labelTertiary }]}>
                        ×{stock}
                      </Text>
                    ) : (
                      <Text style={[styles.rgCellCost, { color: palette.tint }]}>
                        {t('{count} 鸡腿', { count: cost })}
                      </Text>
                    )}
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>
          <View style={styles.rgFooter}>
            <TextInput
              style={[
                styles.rgNum,
                {
                  color: palette.label,
                  borderColor: palette.hairline,
                  backgroundColor: palette.fill2,
                },
              ]}
              keyboardType="numeric"
              keyboardAppearance={palette.name}
              inputAccessoryViewID={Platform.OS === 'ios' ? IOS_MODAL_KB_DONE_ID : undefined}
              returnKeyType="done"
              value={giftNum ? String(giftNum) : ''}
              onChangeText={handleChangeNumText}
            />
            <ScalePressable
              style={[
                styles.rgSendBtn,
                { backgroundColor: giftSel ? palette.tint : palette.fill3 },
              ]}
              onPress={handleSend}
              activeOpacity={0.78}
            >
              <Text
                style={[
                  styles.rgSendText,
                  { color: giftSel ? palette.onTint : palette.labelTertiary },
                ]}
              >
                {giftSel
                  ? t('送出 · {count}', {
                      count:
                        Number(giftSel.isPocketGift) === 1
                          ? Number(giftNum) || 1
                          : (Number(giftSel.money ?? giftSel.cost ?? giftSel.price ?? 0) || 0) *
                            (Number(giftNum) || 1),
                    })
                  : t('选择礼物')}
              </Text>
            </ScalePressable>
          </View>
          <ScalePressable style={styles.rgRecharge} onPress={handleRecharge} activeOpacity={0.72}>
            <Text style={[styles.rgRechargeText, { color: palette.tint }]}>
              {t('余额不足？去充值鸡腿')}
            </Text>
          </ScalePressable>
        </>
      ) : null}
    </AppleBottomSheet>
  );
});

interface RoomEssenceOverlayProps {
  visible: boolean;
  onClose: () => void;
  bottomInset: number;
  palette: Palette;
  t: TranslateFn;
  essences: ReadonlyArray<RoomMessageWire>;
  essenceLoading: boolean;
  selectedRoom: Member | null;
  resolveMedia: (item: RoomMessageWire) => { type: string; url: string } | null;
  onPreviewImage: (url: string) => void;
}

export const RoomEssenceOverlay = React.memo(function RoomEssenceOverlay({
  visible,
  onClose,
  bottomInset,
  palette,
  t,
  essences,
  essenceLoading,
  selectedRoom,
  resolveMedia,
  onPreviewImage,
}: RoomEssenceOverlayProps) {
  const handleClose = useCallback(() => {
    hapticSelection();
    onClose();
  }, [onClose]);

  return (
    <AppleBottomSheet
      visible={visible}
      onClose={onClose}
      radius={24}
      backdropColor="rgba(0,0,0,0.48)"
      sheetStyle={{
        maxHeight: '78%',
        paddingBottom: Math.max(18, bottomInset + 12),
      }}
    >
      {visible ? (
        <>
          <View style={styles.essenceHead}>
            <MaterialCommunityIcons name="star" size={15} color={palette.tint} />
            <Text style={[styles.essenceHeadText, { color: palette.label }]}>
              {t('精华消息')}
              {essences.length ? ` · ${essences.length}` : ''}
            </Text>
            <ScalePressable
              onPress={handleClose}
              pressedScale={0.92}
              activeOpacity={0.72}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={t('关闭')}
            >
              <MaterialCommunityIcons name="close" size={20} color={palette.labelTertiary} />
            </ScalePressable>
          </View>
          {essences.length === 0 ? (
            <Text style={[styles.essenceEmpty, { color: palette.labelTertiary }]}>
              {essenceLoading ? t('加载中…') : t('暂无精华消息')}
            </Text>
          ) : (
            <ScrollView
              style={styles.essenceList}
              keyboardShouldPersistTaps="handled"
              nestedScrollEnabled
            >
              {essences.map((m, i) => {
                const name = String(senderProfile(m, selectedRoom as Member)?.name || '');
                const text = String(messageText(m) || '').trim();
                const em = resolveMedia(m);
                if (!text && !em) return null;
                return (
                  <View key={String(m?.msgIdClient || m?.msgId || i)} style={styles.essenceRow}>
                    <Text style={[styles.essenceName, { color: palette.tint }]} numberOfLines={1}>
                      {name}
                    </Text>
                    {text ? (
                      <Text style={[styles.essenceText, { color: palette.label }]}>{text}</Text>
                    ) : null}
                    {em?.type === 'image' && em.url ? (
                      <ScalePressable
                        onPress={() => {
                          hapticSelection();
                          onPreviewImage(em.url);
                        }}
                        activeOpacity={0.85}
                        style={styles.essenceImageWrap}
                      >
                        <NetworkImage
                          source={{ uri: em.url }}
                          style={styles.essenceImage}
                          resizeMode="cover"
                          thumbnail={700}
                        />
                      </ScalePressable>
                    ) : null}
                  </View>
                );
              })}
            </ScrollView>
          )}
        </>
      ) : null}
    </AppleBottomSheet>
  );
});

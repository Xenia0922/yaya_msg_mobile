import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import pocketApi, { type GiftEntry } from '../api/pocket48';
import { useSettingsStore, useUiStore } from '../store';
import { usePalette, radii, fontFamily } from '../theme';
import { useI18n } from '../i18n';
import { errorMessage, normalizeUrl, unwrapList } from '../utils/data';
import { normalizePocketToken } from '../utils/pocketToken';
import { NetworkImage } from './NetworkImage';
import { Button } from './Button';

export interface OpenLiveGiftModalProps {
  visible: boolean;
  liveId: string;
  crm?: string;
  title?: string;
  onClose: () => void;
}

interface ParticipantOption {
  id: string;
  name: string;
  avatar: string;
  team: string;
  rank: number;
}

const QUANTITIES = [1, 5, 10, 48, 99] as const;

function parseParticipants(res: any): ParticipantOption[] {
  const list = Array.isArray(res?.content)
    ? res.content
    : unwrapList(res, ['content.list', 'content.rankList', 'content.data', 'list', 'data']);
  const rows: ParticipantOption[] = [];
  const seen = new Set<string>();
  list.forEach((entry: any, index: number) => {
    const user = entry?.user || entry?.userInfo || entry || {};
    const id = String(user.userId || user.id || entry?.userId || entry?.memberId || '').trim();
    const name = String(
      user.userName || user.nickName || user.nickname || entry?.memberName || '',
    ).trim();
    if (!name || !/^[1-9]\d{0,31}$/.test(id) || seen.has(id)) return;
    seen.add(id);
    rows.push({
      id,
      name,
      avatar: normalizeUrl(String(user.userAvatar || user.avatar || entry?.avatar || '')),
      team: String(entry?.userTeam?.teamName || entry?.teamName || user?.teamName || '').trim(),
      rank: Number(entry?.rank || index + 1) || index + 1,
    });
  });
  return rows;
}

export default function OpenLiveGiftModal({
  visible,
  liveId,
  crm,
  title,
  onClose,
}: OpenLiveGiftModalProps) {
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();
  const { t } = useI18n();
  const rawToken = useSettingsStore((s) => s.settings.p48Token);
  const token = useMemo(() => normalizePocketToken(rawToken), [rawToken]);
  const showToast = useUiStore((s) => s.showToast);

  const [participants, setParticipants] = useState<ParticipantOption[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState('');
  const [memberQuery, setMemberQuery] = useState('');
  const [selectedMemberId, setSelectedMemberId] = useState('');

  const [gifts, setGifts] = useState<GiftEntry[]>([]);
  const [balance, setBalance] = useState<number | null>(null);
  const [receiveEnabled, setReceiveEnabled] = useState(true);
  const [receiveTips, setReceiveTips] = useState('');
  const [giftsLoading, setGiftsLoading] = useState(false);
  const [giftsError, setGiftsError] = useState('');

  const [selectedGiftKey, setSelectedGiftKey] = useState('');
  const [quantity, setQuantity] = useState<number>(1);
  const [sending, setSending] = useState(false);

  const membersReqRef = useRef(0);
  const giftsReqRef = useRef(0);

  const selectedMember = useMemo(
    () => participants.find((m) => m.id === selectedMemberId) || null,
    [participants, selectedMemberId],
  );

  const filteredParticipants = useMemo(() => {
    const q = memberQuery.trim().toLowerCase();
    if (!q) return participants;
    return participants.filter(
      (m) => m.name.toLowerCase().includes(q) || m.team.toLowerCase().includes(q),
    );
  }, [memberQuery, participants]);

  const selectedGift = useMemo(() => {
    if (!selectedGiftKey) return null;
    return gifts.find((g) => `${g.giftId}:${g.isPocketGift}` === selectedGiftKey) || null;
  }, [gifts, selectedGiftKey]);

  const loadParticipants = useCallback(async () => {
    if (!visible || !liveId || !token) return;
    const reqId = ++membersReqRef.current;
    setMembersLoading(true);
    setMembersError('');
    try {
      const res = await pocketApi.getOpenLiveMemberRank(liveId);
      if (membersReqRef.current !== reqId) return;
      const rows = parseParticipants(res);
      setParticipants(rows);
      setSelectedMemberId((prev) => {
        if (prev && rows.some((r) => r.id === prev)) return prev;
        return rows[0]?.id || '';
      });
    } catch (err) {
      if (membersReqRef.current !== reqId) return;
      setParticipants([]);
      setMembersError(errorMessage(err));
    } finally {
      if (membersReqRef.current === reqId) setMembersLoading(false);
    }
  }, [liveId, token, visible]);

  const loadGiftContext = useCallback(
    async (acceptUserId: string) => {
      if (!visible || !liveId || !acceptUserId || !token) return;
      const reqId = ++giftsReqRef.current;
      setGiftsLoading(true);
      setGiftsError('');
      try {
        const ctx = await pocketApi.getOpenLiveGiftContext(liveId, acceptUserId);
        if (giftsReqRef.current !== reqId) return;
        setGifts(ctx.gifts);
        setBalance(ctx.balance);
        setReceiveEnabled(ctx.receiveEnabled);
        setReceiveTips(ctx.receiveTips || '');
        setSelectedGiftKey((prev) => {
          if (prev && ctx.gifts.some((g) => `${g.giftId}:${g.isPocketGift}` === prev)) return prev;
          const first = ctx.gifts[0];
          return first ? `${first.giftId}:${first.isPocketGift}` : '';
        });
      } catch (err) {
        if (giftsReqRef.current !== reqId) return;
        setGifts([]);
        setGiftsError(errorMessage(err));
      } finally {
        if (giftsReqRef.current === reqId) setGiftsLoading(false);
      }
    },
    [liveId, token, visible],
  );

  useEffect(() => {
    if (!visible) {
      membersReqRef.current += 1;
      giftsReqRef.current += 1;
      setMemberQuery('');
      return;
    }
    if (token && liveId) {
      void loadParticipants();
    }
  }, [visible, liveId, token, loadParticipants]);

  useEffect(() => {
    if (!visible || !selectedMemberId || !token) return;
    void loadGiftContext(selectedMemberId);
  }, [visible, selectedMemberId, token, loadGiftContext]);

  const executeSend = useCallback(
    async (member: ParticipantOption, gift: GiftEntry, qty: number) => {
      setSending(true);
      try {
        const res = await pocketApi.sendOpenLiveGift({
          liveId,
          acceptUserId: member.id,
          giftId: gift.giftId,
          giftNum: qty,
          unitPrice: gift.money,
          isPocketGift: gift.isPocketGift === 1,
          crm,
        });
        if (res.balance != null) {
          setBalance(res.balance);
        }
        showToast(
          t('已向 {member} 送出 {num} 个 {giftName}', {
            member: member.name,
            num: qty,
            giftName: gift.giftName,
          }),
        );
        void loadGiftContext(member.id);
      } catch (err) {
        showToast(t('送礼失败：{error}', { error: errorMessage(err) }));
      } finally {
        setSending(false);
      }
    },
    [crm, liveId, loadGiftContext, showToast, t],
  );

  const handleConfirmSend = useCallback(() => {
    if (!selectedMember || !selectedGift || !receiveEnabled || sending) return;
    const totalLabel =
      selectedGift.isPocketGift === 1
        ? `${quantity} ${t('个')}（${t('背包')}）`
        : `${selectedGift.money * quantity} ${t('鸡腿')}`;
    Alert.alert(
      t('确认送礼'),
      t('确定向 {member} 送出 {num} 个「{giftName}」（{cost}）吗？', {
        member: selectedMember.name,
        num: quantity,
        giftName: selectedGift.giftName,
        cost: totalLabel,
      }),
      [
        { text: t('取消'), style: 'cancel' },
        {
          text: t('确认送出'),
          onPress: () => {
            void executeSend(selectedMember, selectedGift, quantity);
          },
        },
      ],
    );
  }, [executeSend, quantity, receiveEnabled, selectedGift, selectedMember, sending, t]);

  const sendButtonLabel = useMemo(() => {
    if (!selectedMember) return t('请先选择收礼成员');
    if (!selectedGift) return t('选择礼物');
    if (!receiveEnabled) return t('暂不支持送礼');
    if (selectedGift.isPocketGift === 1) {
      return t('送出 · {count} 个', { count: quantity });
    }
    return t('送出 · {count} 鸡腿', { count: selectedGift.money * quantity });
  }, [quantity, receiveEnabled, selectedGift, selectedMember, t]);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <TouchableOpacity style={styles.mask} activeOpacity={1} onPress={onClose}>
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: palette.surfaceElevated,
              borderTopColor: palette.hairline,
              paddingBottom: Math.max(18, insets.bottom + 12),
            },
          ]}
          onStartShouldSetResponder={() => true}
        >
          <View style={[styles.handle, { backgroundColor: palette.fill3 }]} />
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <Text style={[styles.title, { color: palette.label }]} numberOfLines={1}>
                {t('公演送礼')}
              </Text>
              {title ? (
                <Text
                  style={[styles.subtitle, { color: palette.labelSecondary }]}
                  numberOfLines={1}
                >
                  {title}
                </Text>
              ) : null}
            </View>
            {balance != null && token ? (
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => {
                  onClose();
                  navigation.navigate('RechargeScreen');
                }}
                style={[styles.balancePill, { backgroundColor: palette.tintSoft }]}
              >
                <MaterialCommunityIcons name="food-drumstick" size={14} color={palette.tint} />
                <Text style={[styles.balanceText, { color: palette.tint }]}>
                  {t('{balance} 鸡腿', { balance })}
                </Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              onPress={onClose}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              activeOpacity={0.7}
              style={[styles.closeBtn, { backgroundColor: palette.fill2 }]}
              accessibilityRole="button"
              accessibilityLabel={t('关闭')}
            >
              <MaterialCommunityIcons name="close" size={18} color={palette.labelSecondary} />
            </TouchableOpacity>
          </View>

          {!token ? (
            <View style={styles.emptyBox}>
              <View style={[styles.emptyIcon, { backgroundColor: palette.tintSoft }]}>
                <MaterialCommunityIcons
                  name="account-lock-outline"
                  size={26}
                  color={palette.tint}
                />
              </View>
              <Text style={[styles.emptyTitle, { color: palette.label }]}>
                {t('未登录口袋48账号')}
              </Text>
              <Text style={[styles.emptyHint, { color: palette.labelSecondary }]}>
                {t('登录后即可查看演出成员并送出公演礼物')}
              </Text>
              <Button
                title={t('前往登录')}
                onPress={() => {
                  onClose();
                  navigation.navigate('LoginScreen');
                }}
                style={styles.loginBtn}
              />
            </View>
          ) : (
            <>
              <View style={styles.memberSection}>
                <View style={styles.sectionHeaderRow}>
                  <Text style={[styles.sectionLabel, { color: palette.labelSecondary }]}>
                    {t('选择收礼成员')}
                  </Text>
                  {selectedMember ? (
                    <Text style={[styles.selectedHint, { color: palette.tint }]} numberOfLines={1}>
                      {selectedMember.name}
                      {selectedMember.team ? ` · ${selectedMember.team}` : ''}
                    </Text>
                  ) : null}
                </View>

                <View
                  style={[
                    styles.searchWrap,
                    { backgroundColor: palette.fill2, borderColor: palette.hairline },
                  ]}
                >
                  <MaterialCommunityIcons name="magnify" size={16} color={palette.labelTertiary} />
                  <TextInput
                    style={[styles.searchInput, { color: palette.label }]}
                    value={memberQuery}
                    onChangeText={setMemberQuery}
                    placeholder={t('搜索演出成员或队伍')}
                    placeholderTextColor={palette.labelTertiary}
                    returnKeyType="search"
                  />
                  {memberQuery ? (
                    <TouchableOpacity
                      onPress={() => setMemberQuery('')}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    >
                      <MaterialCommunityIcons
                        name="close-circle"
                        size={15}
                        color={palette.labelTertiary}
                      />
                    </TouchableOpacity>
                  ) : null}
                </View>

                {membersLoading ? (
                  <View style={styles.inlineLoading}>
                    <ActivityIndicator size="small" color={palette.tint} />
                    <Text style={[styles.inlineLoadingText, { color: palette.labelSecondary }]}>
                      {t('正在加载演出成员...')}
                    </Text>
                  </View>
                ) : membersError ? (
                  <View style={styles.inlineError}>
                    <Text
                      style={[styles.inlineErrorText, { color: palette.danger }]}
                      numberOfLines={2}
                    >
                      {membersError}
                    </Text>
                    <Button
                      title={t('重试')}
                      size="sm"
                      variant="tinted"
                      onPress={loadParticipants}
                    />
                  </View>
                ) : filteredParticipants.length === 0 ? (
                  <Text style={[styles.noMemberText, { color: palette.labelTertiary }]}>
                    {participants.length ? t('未找到匹配成员') : t('暂无公演成员数据')}
                  </Text>
                ) : (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.memberStrip}
                  >
                    {filteredParticipants.map((m) => {
                      const active = m.id === selectedMemberId;
                      return (
                        <TouchableOpacity
                          key={m.id}
                          activeOpacity={0.82}
                          onPress={() => setSelectedMemberId(m.id)}
                          style={[
                            styles.memberChip,
                            {
                              backgroundColor: active ? palette.tintSoft : palette.fill2,
                              borderColor: active ? palette.tint : palette.hairline,
                            },
                          ]}
                        >
                          <View style={styles.memberAvatarWrap}>
                            {m.avatar ? (
                              <NetworkImage
                                source={{ uri: m.avatar }}
                                style={styles.memberAvatar}
                                resizeMode="cover"
                                thumbnail={96}
                              />
                            ) : (
                              <View
                                style={[
                                  styles.memberAvatar,
                                  styles.memberAvatarFallback,
                                  { backgroundColor: palette.fill3 },
                                ]}
                              >
                                <MaterialCommunityIcons
                                  name="account"
                                  size={18}
                                  color={palette.labelTertiary}
                                />
                              </View>
                            )}
                            <View
                              style={[
                                styles.rankBadge,
                                { backgroundColor: active ? palette.tint : palette.surface },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.rankBadgeText,
                                  { color: active ? palette.onTint : palette.labelSecondary },
                                ]}
                              >
                                {m.rank}
                              </Text>
                            </View>
                          </View>
                          <Text
                            style={[
                              styles.memberName,
                              { color: active ? palette.tint : palette.label },
                            ]}
                            numberOfLines={1}
                          >
                            {m.name}
                          </Text>
                          {m.team ? (
                            <Text
                              style={[styles.memberTeam, { color: palette.labelTertiary }]}
                              numberOfLines={1}
                            >
                              {m.team}
                            </Text>
                          ) : null}
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                )}
              </View>

              <View style={styles.giftSection}>
                {!receiveEnabled && selectedMember ? (
                  <View style={[styles.warnBanner, { backgroundColor: palette.warningSoft }]}>
                    <MaterialCommunityIcons
                      name="alert-outline"
                      size={16}
                      color={palette.warning}
                    />
                    <Text style={[styles.warnText, { color: palette.warning }]} numberOfLines={2}>
                      {receiveTips || t('该成员暂不能接收礼物')}
                    </Text>
                  </View>
                ) : null}

                {giftsLoading ? (
                  <View style={styles.giftLoadingBox}>
                    <ActivityIndicator size="small" color={palette.tint} />
                    <Text style={[styles.inlineLoadingText, { color: palette.labelSecondary }]}>
                      {t('正在加载礼物...')}
                    </Text>
                  </View>
                ) : giftsError ? (
                  <View style={styles.giftLoadingBox}>
                    <Text style={[styles.inlineErrorText, { color: palette.danger }]}>
                      {giftsError}
                    </Text>
                    {selectedMember ? (
                      <Button
                        title={t('重试')}
                        size="sm"
                        variant="tinted"
                        onPress={() => void loadGiftContext(selectedMember.id)}
                      />
                    ) : null}
                  </View>
                ) : gifts.length === 0 ? (
                  <View style={styles.giftLoadingBox}>
                    <Text style={[styles.noMemberText, { color: palette.labelTertiary }]}>
                      {selectedMember ? t('礼物列表为空') : t('请先选择收礼成员')}
                    </Text>
                  </View>
                ) : (
                  <ScrollView style={styles.giftScroll} showsVerticalScrollIndicator={false}>
                    <View style={styles.giftGrid}>
                      {gifts.map((g) => {
                        const key = `${g.giftId}:${g.isPocketGift}`;
                        const active = key === selectedGiftKey;
                        const img = g.picPath ? normalizeUrl(g.picPath) : '';
                        const isBag = g.isPocketGift === 1;
                        return (
                          <TouchableOpacity
                            key={key}
                            activeOpacity={0.82}
                            onPress={() => setSelectedGiftKey(key)}
                            style={[
                              styles.giftCell,
                              {
                                backgroundColor: active ? palette.tintSoft : palette.fill2,
                                borderColor: active ? palette.tint : palette.hairline,
                              },
                            ]}
                          >
                            {isBag ? (
                              <View
                                style={[styles.bagBadge, { backgroundColor: palette.infoSoft }]}
                              >
                                <Text style={[styles.bagBadgeText, { color: palette.info }]}>
                                  {t('背包')}
                                </Text>
                              </View>
                            ) : null}
                            {img ? (
                              <NetworkImage
                                source={{ uri: img }}
                                style={styles.giftImg}
                                resizeMode="contain"
                                thumbnail={96}
                              />
                            ) : (
                              <View
                                style={[
                                  styles.giftImg,
                                  styles.giftImgFallback,
                                  { backgroundColor: palette.fill3 },
                                ]}
                              >
                                <MaterialCommunityIcons
                                  name="gift-outline"
                                  size={20}
                                  color={palette.labelTertiary}
                                />
                              </View>
                            )}
                            <Text
                              style={[styles.giftName, { color: palette.label }]}
                              numberOfLines={1}
                            >
                              {g.giftName}
                            </Text>
                            <Text
                              style={[
                                styles.giftCost,
                                { color: isBag ? palette.labelSecondary : palette.tint },
                              ]}
                              numberOfLines={1}
                            >
                              {isBag ? `×${g.stock}` : t('{count} 鸡腿', { count: g.money })}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </ScrollView>
                )}
              </View>

              <View style={[styles.footer, { borderTopColor: palette.hairline }]}>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.qtyRow}
                >
                  {QUANTITIES.map((qty) => {
                    const active = quantity === qty;
                    return (
                      <TouchableOpacity
                        key={qty}
                        activeOpacity={0.8}
                        onPress={() => setQuantity(qty)}
                        style={[
                          styles.qtyPill,
                          {
                            backgroundColor: active ? palette.tintSoft : palette.fill2,
                            borderColor: active ? palette.tint : palette.hairline,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.qtyText,
                            { color: active ? palette.tint : palette.labelSecondary },
                          ]}
                        >
                          ×{qty}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>

                <Button
                  title={sendButtonLabel}
                  onPress={handleConfirmSend}
                  loading={sending}
                  disabled={!selectedMember || !selectedGift || !receiveEnabled || sending}
                  style={styles.sendBtn}
                />
              </View>
            </>
          )}
        </View>
      </TouchableOpacity>
    </Modal>
  );
}

const styles = StyleSheet.create({
  mask: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: radii.sheet,
    borderTopRightRadius: radii.sheet,
    borderCurve: 'continuous',
    paddingHorizontal: 16,
    paddingTop: 8,
    maxHeight: '86%',
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginBottom: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    fontSize: 17,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  subtitle: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    marginTop: 2,
  },
  balancePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  balanceText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: 28,
    paddingHorizontal: 16,
  },
  emptyIcon: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  emptyTitle: {
    fontSize: 15,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    marginBottom: 4,
  },
  emptyHint: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    textAlign: 'center',
    marginBottom: 16,
  },
  loginBtn: {
    minWidth: 140,
  },
  memberSection: {
    marginBottom: 10,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
    gap: 8,
  },
  sectionLabel: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  selectedHint: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    flexShrink: 1,
  },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    height: 34,
    borderRadius: 10,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    fontFamily: fontFamily.system,
    paddingVertical: 0,
  },
  inlineLoading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 14,
  },
  inlineLoadingText: {
    fontSize: 12.5,
    fontFamily: fontFamily.system,
  },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 10,
  },
  inlineErrorText: {
    flex: 1,
    fontSize: 12.5,
    fontFamily: fontFamily.system,
  },
  noMemberText: {
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    paddingVertical: 12,
    textAlign: 'center',
  },
  memberStrip: {
    gap: 8,
    paddingVertical: 2,
  },
  memberChip: {
    width: 82,
    alignItems: 'center',
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: 1,
  },
  memberAvatarWrap: {
    position: 'relative',
    marginBottom: 5,
  },
  memberAvatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
  },
  memberAvatarFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  rankBadge: {
    position: 'absolute',
    right: -4,
    bottom: -2,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rankBadgeText: {
    fontSize: 9.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  memberName: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  memberTeam: {
    fontSize: 10,
    fontFamily: fontFamily.system,
    marginTop: 1,
  },
  giftSection: {
    minHeight: 160,
    maxHeight: 260,
  },
  warnBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    borderCurve: 'continuous',
    marginBottom: 8,
  },
  warnText: {
    flex: 1,
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  giftLoadingBox: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 36,
  },
  giftScroll: {
    maxHeight: 245,
  },
  giftGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingBottom: 8,
  },
  giftCell: {
    width: '31.5%',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 6,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: 1,
    position: 'relative',
  },
  bagBadge: {
    position: 'absolute',
    top: 5,
    right: 5,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 6,
  },
  bagBadgeText: {
    fontSize: 9.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  giftImg: {
    width: 38,
    height: 38,
    borderRadius: 8,
    marginBottom: 5,
  },
  giftImgFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  giftName: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    textAlign: 'center',
  },
  giftCost: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    marginTop: 2,
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    gap: 10,
  },
  qtyRow: {
    gap: 8,
    alignItems: 'center',
  },
  qtyPill: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    borderCurve: 'continuous',
    borderWidth: 1,
  },
  qtyText: {
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  sendBtn: {
    width: '100%',
  },
});

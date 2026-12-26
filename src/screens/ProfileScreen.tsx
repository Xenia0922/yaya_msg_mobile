import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import { toMs } from '../utils/format';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { FadeInView, ScalePressable } from '../components/Motion';
import { NetworkImage } from '../components/NetworkImage';
import ScreenHeader, { getScreenHeaderOffset } from '../components/ScreenHeader';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { HeaderAction } from '../components/HeaderAction';
import { Button } from '../components/Button';
import { Skeleton } from '../components/Skeleton';
import { EmptyState } from '../components/StateViews';
import ZoomImageModal from '../components/ZoomImageModal';
import { Member } from '../types';
import type { RootStackParamList } from '../navigation/types';
import MemberPicker from '../components/MemberPicker';
import { userCardFromUserRes } from '../components/UserProfileSheet';
import pocketApi from '../api/pocket48';
import { translate, useI18n } from '../i18n';
import { usePalette, fontFamily } from '../theme';
import { useMemberStore, useSettingsStore, useUiStore } from '../store';
import { GlassSurface } from '../components/GlassSurface';
import { hydrateFollowedIdsShared, mutateFollowedIdShared } from '../services/pocketSharedData';
import { errorMessage } from '../utils/data';
import { resolveTeamBadgeColors } from '../utils/members';
import { useDockInset } from '../hooks/useDockInset';
import { hapticSelection } from '../utils/haptics';

function ProfileSkeleton() {
  return (
    <FadeInView duration={160} distance={4}>
      <GlassSurface radius={22} role="card" frostedOnly style={styles.card}>
        <View style={styles.profileHead}>
          <Skeleton width={68} height={68} radius={34} />
          <View style={{ flex: 1, marginLeft: 14, gap: 8 }}>
            <Skeleton width="52%" height={20} radius={10} />
            <Skeleton width="38%" height={13} radius={7} />
          </View>
        </View>
        <View style={styles.infoGrid}>
          {[0, 1, 2, 3].map((i) => (
            <View key={i} style={styles.infoItem}>
              <Skeleton width="42%" height={11} radius={6} />
              <Skeleton width="76%" height={14} radius={7} style={{ marginTop: 6 }} />
            </View>
          ))}
        </View>
      </GlassSurface>
    </FadeInView>
  );
}

type ArchiveState = {
  data: any;
  history: any[];
  error: string;
};

function displayName(member?: Member | null, starInfo?: any) {
  return (
    starInfo?.starName ||
    member?.ownerName?.split('-').pop() ||
    member?.ownerName ||
    translate('未选择成员')
  );
}

function firstText(...values: any[]) {
  const value = values.find((v) => v !== undefined && v !== null && String(v).trim() !== '');
  return value === undefined || value === null || value === '' ? '-' : String(value);
}

function normalizeList(value: any): any[] {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.list)) return value.list;
  if (Array.isArray(value?.content)) return value.content;
  if (Array.isArray(value?.content?.list)) return value.content.list;
  return [];
}

function formatDate(time: any) {
  const d = new Date(toMs(Number(time)));
  if (isNaN(d.getTime())) return '-';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatDateValue(value: any) {
  if (value === undefined || value === null || String(value).trim() === '') return '-';
  const text = String(value).trim();
  const numeric = Number(text);
  if (Number.isFinite(numeric) && numeric > 0) return formatDate(numeric);
  return text.length >= 10 ? text.slice(0, 10) : text;
}

export default function ProfileScreen() {
  const navigation = useNavigation<any>();
  const palette = usePalette();
  const { t } = useI18n();
  const bottomInset = useDockInset(28, false, 'ProfileScreen');
  const insets = useSafeAreaInsets();
  const headerOffset = getScreenHeaderOffset(insets.top);
  const token = useSettingsStore((s) => s.settings.p48Token);
  const showToast = useUiStore((s) => s.showToast);
  const [selectedMember, setSelectedMember] = useState<Member | null>(null);
  const [archive, setArchive] = useState<ArchiveState>({ data: null, history: [], error: '' });
  const [loading, setLoading] = useState(false);
  const [techExpanded, setTechExpanded] = useState(false);
  const [photoPreviewIdx, setPhotoPreviewIdx] = useState(-1);
  const [followState, setFollowState] = useState<{
    uid: string;
    following: boolean;
    busy: boolean;
  }>({ uid: '', following: false, busy: false });

  const profileReqRef = useRef(0);

  const loadProfile = async (member: Member): Promise<boolean> => {
    const requestId = ++profileReqRef.current;
    setSelectedMember(member);
    setArchive({ data: null, history: [], error: '' });
    setLoading(true);
    const followUid = String(member.userId || member.id || '').trim();
    const followCandidates = Array.from(
      new Set(
        [String(member.userId || '').trim(), String(member.id || '').trim()].filter((v) =>
          /^\d+$/.test(v),
        ),
      ),
    );
    setFollowState({ uid: followCandidates[0] || followUid, following: false, busy: false });
    if (followCandidates.length > 0) {
      void hydrateFollowedIdsShared(token).then((cached) => {
        if (requestId !== profileReqRef.current) return;
        const set = new Set(cached.ids.map(String));
        if (followCandidates.some((id) => set.has(id))) {
          setFollowState((prev) => ({ ...prev, following: true }));
        }
      });
      void (async () => {
        for (const cid of followCandidates) {
          try {
            const res = await pocketApi.getUserProfile(cid);
            if (requestId !== profileReqRef.current) return;
            const parsed = userCardFromUserRes(res);
            setFollowState({ uid: cid, following: parsed.following, busy: false });
            return;
          } catch {}
        }
      })();
    }
    try {
      const memberId = parseInt(String(member.id || ''), 10);
      if (!Number.isFinite(memberId)) {
        setLoading(false);
        return false;
      }
      const [archiveRes, historyRes] = await Promise.all([
        pocketApi
          .getStarArchives(memberId)
          .catch((e: any) => ({ __error: e?.message || String(e) })),
        pocketApi.getStarHistory(memberId).catch(() => null),
      ]);
      if (requestId !== profileReqRef.current) return false;

      const data = archiveRes?.content || archiveRes?.data || archiveRes;
      const error = data?.__error ? String(data.__error) : '';
      setArchive({
        data: error ? null : data,
        history: [
          ...normalizeList(data?.history),
          ...normalizeList(historyRes?.content || historyRes?.data || historyRes),
        ],
        error,
      });
      return !error;
    } catch (e: any) {
      if (requestId === profileReqRef.current) {
        setArchive({ data: null, history: [], error: e?.message || String(e) });
      }
      return false;
    } finally {
      if (requestId === profileReqRef.current) setLoading(false);
    }
  };

  const route = useRoute<RouteProp<RootStackParamList, 'ProfileScreen'>>();
  const autoLoadedRef = useRef('');
  const routeParams = route?.params;
  const routeMemberId = String(routeParams?.memberId || routeParams?.member?.id || '').trim();
  const routeMemberUserId = String(
    routeParams?.memberUserId || routeParams?.member?.userId || '',
  ).trim();
  const routeLookupId = routeMemberId || routeMemberUserId;
  const routeMemberName = String(routeParams?.memberName || routeLookupId);
  const routeMemberAvatar = String(routeParams?.memberAvatar || '');
  const routeMember = routeParams?.member;
  const routeNonce = Number(routeParams?.nonce) || 0;
  const hasMembers = useMemberStore((s) => s.members.length > 0);
  useEffect(() => {
    if (!routeLookupId) return;
    const key = `${routeMemberId}:${routeMemberUserId}:${routeNonce}`;
    if (autoLoadedRef.current === key) return;
    const currentMembers = useMemberStore.getState().members;
    const found = currentMembers.find((m) =>
      [m?.id, m?.userId, (m as any)?.memberId].some((v) => {
        const s = String(v ?? '').trim();
        return Boolean(s) && (s === routeMemberId || s === routeMemberUserId);
      }),
    );
    if (!found && !routeMember && !hasMembers) return;
    autoLoadedRef.current = key;

    const target = (found ||
      routeMember || {
        id: routeMemberId || routeMemberUserId,
        ...(routeMemberUserId ? { userId: routeMemberUserId } : null),
        ownerName: routeMemberName,
        avatar: routeMemberAvatar,
      }) as Member;

    void loadProfile(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    hasMembers,
    routeLookupId,
    routeMemberId,
    routeMemberUserId,
    routeMemberName,
    routeMemberAvatar,
    routeMember,
    routeNonce,
  ]);

  const starInfo = useMemo(
    () => archive.data?.starInfo || archive.data?.star || archive.data || {},
    [archive.data],
  );
  const fanRanks = useMemo(
    () => normalizeList(archive.data?.fansRank || archive.data?.rankList),
    [archive.data],
  );
  const avatar = firstText(starInfo?.starAvatar, starInfo?.avatar, selectedMember?.avatar);
  const name = displayName(selectedMember, starInfo);

  const profile = useMemo(() => {
    const merged = { ...((selectedMember as any) || {}) } as Record<string, any>;
    for (const [key, value] of Object.entries(starInfo || {})) {
      if (value !== undefined && value !== null && String(value).trim() !== '') {
        merged[key] = value;
      }
    }
    return merged;
  }, [selectedMember, starInfo]);

  const fullPhotos = useMemo(
    () =>
      ['fullPhoto1', 'fullPhoto2', 'fullPhoto3', 'fullPhoto4']
        .map((k) => String(profile[k] || '').trim())
        .filter(Boolean),
    [profile],
  );

  return (
    <View style={styles.container}>
      <ScreenHeader
        floating
        title={t('成员档案')}
        right={
          selectedMember ? (
            <HeaderAction
              icon="refresh"
              label={t('刷新')}
              loading={loading}
              onPress={() => {
                hapticSelection();
                void loadProfile(selectedMember);
              }}
            />
          ) : undefined
        }
      />
      <ScrollView
        style={styles.container}
        contentContainerStyle={{ paddingTop: headerOffset, paddingBottom: bottomInset }}
        keyboardShouldPersistTaps="handled"
      >
        <>
          <View style={styles.pickerWrap}>
            <MemberPicker
              compact
              selectedMember={selectedMember}
              onSelect={loadProfile}
              placeholder={t('搜索成员查看档案...')}
            />
          </View>

          {selectedMember ? (
            <FadeInView
              key={String(selectedMember.id || selectedMember.userId || name)}
              duration={180}
              distance={5}
            >
              <GlassSurface
                radius={22}
                role="card"
                style={[
                  styles.card,
                  { backgroundColor: 'transparent', borderColor: palette.hairline },
                ]}
              >
                <View style={styles.profileHead}>
                  {avatar !== '-' ? (
                    <NetworkImage
                      source={{ uri: avatar }}
                      style={[styles.avatar, { backgroundColor: palette.fill2 }]}
                      thumbnail={96}
                    />
                  ) : (
                    <View style={[styles.avatarFallback, { backgroundColor: palette.tintSoft }]} />
                  )}
                  <View style={styles.profileTitleWrap}>
                    <Text style={[styles.name, { color: palette.label }]} numberOfLines={1}>
                      {name}
                    </Text>
                    <View style={styles.subLineRow}>
                      {(() => {
                        const groupLabel = firstText(profile.groupName, selectedMember.groupName);
                        if (!groupLabel || groupLabel === '-') return null;
                        return (
                          <Text
                            style={[styles.subLine, { color: palette.labelSecondary }]}
                            numberOfLines={1}
                          >
                            {groupLabel}
                          </Text>
                        );
                      })()}
                      {(() => {
                        const teamLabel = firstText(
                          profile.teamName,
                          profile.team,
                          selectedMember.team,
                        );
                        if (!teamLabel || teamLabel === '-') return null;
                        const tc = resolveTeamBadgeColors(
                          selectedMember.teamColor || selectedMember.groupColor,
                          palette.name === 'dark',
                        );
                        return (
                          <View
                            style={[
                              styles.teamBadge,
                              tc
                                ? { backgroundColor: tc.bg, borderColor: tc.border }
                                : {
                                    backgroundColor: palette.tintSoft,
                                    borderColor: palette.hairline,
                                  },
                            ]}
                          >
                            <Text
                              numberOfLines={1}
                              style={[styles.teamBadgeText, { color: tc ? tc.text : palette.tint }]}
                            >
                              {teamLabel}
                            </Text>
                          </View>
                        );
                      })()}
                    </View>
                  </View>
                  {/^\d+$/.test(followState.uid) ? (
                    <ScalePressable
                      onPress={async () => {
                        if (followState.busy) return;
                        hapticSelection();
                        const uid = followState.uid;
                        const next = !followState.following;
                        setFollowState((prev) => ({ ...prev, busy: true }));
                        try {
                          if (next) await pocketApi.followMember(uid);
                          else await pocketApi.unfollowMember(uid);
                          setFollowState((prev) => ({ ...prev, following: next, busy: false }));
                          mutateFollowedIdShared(token, uid, next);
                          showToast(
                            next ? t('已关注 {name}', { name }) : t('已取消关注 {name}', { name }),
                          );
                        } catch (err) {
                          setFollowState((prev) => ({ ...prev, busy: false }));
                          showToast(t('操作失败：{msg}', { msg: errorMessage(err) }));
                        }
                      }}
                      disabled={followState.busy}
                      pressedScale={0.94}
                      activeOpacity={0.85}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                      accessibilityRole="button"
                      accessibilityLabel={followState.following ? t('已关注') : t('关注')}
                      style={[
                        styles.followBtn,
                        {
                          backgroundColor: followState.following ? palette.fill2 : palette.tint,
                          opacity: followState.busy ? 0.6 : 1,
                        },
                      ]}
                    >
                      <MaterialCommunityIcons
                        name={followState.following ? 'account-check' : 'account-plus'}
                        size={14}
                        color={followState.following ? palette.labelSecondary : palette.onTint}
                      />
                      <Text
                        style={[
                          styles.followBtnText,
                          {
                            color: followState.following ? palette.labelSecondary : palette.onTint,
                          },
                        ]}
                      >
                        {followState.following ? t('已关注') : t('关注')}
                      </Text>
                    </ScalePressable>
                  ) : null}
                </View>

                <View style={styles.quickActionRow}>
                  <ScalePressable
                    pressedScale={0.96}
                    onPress={() => {
                      hapticSelection();
                      navigation.navigate('Main', {
                        screen: 'Rooms',
                        params: {
                          openMemberId: selectedMember.id || undefined,
                          openServerId: selectedMember.serverId || undefined,
                          openChannelId: selectedMember.channelId || undefined,
                          openNonce: Date.now(),
                        },
                      });
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={t('进房间')}
                    style={[
                      styles.quickActionChip,
                      { backgroundColor: palette.tintSoft, borderColor: palette.tintBorder },
                    ]}
                  >
                    <MaterialCommunityIcons
                      name="message-star-outline"
                      size={14}
                      color={palette.tint}
                    />
                    <Text
                      style={[styles.quickActionText, { color: palette.tint }]}
                      numberOfLines={1}
                    >
                      {t('进房间')}
                    </Text>
                  </ScalePressable>
                  <ScalePressable
                    pressedScale={0.96}
                    onPress={() => {
                      hapticSelection();
                      navigation.navigate('FlipScreen', { mode: 'send' });
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={t('发翻牌')}
                    style={[
                      styles.quickActionChip,
                      { backgroundColor: palette.fill2, borderColor: palette.hairline },
                    ]}
                  >
                    <MaterialCommunityIcons
                      name="card-text-outline"
                      size={14}
                      color={palette.tint}
                    />
                    <Text
                      style={[styles.quickActionText, { color: palette.label }]}
                      numberOfLines={1}
                    >
                      {t('发翻牌')}
                    </Text>
                  </ScalePressable>
                  <ScalePressable
                    pressedScale={0.96}
                    onPress={() => {
                      hapticSelection();
                      navigation.navigate('RoomAlbumScreen', {
                        member: selectedMember,
                        lockedMember: false,
                      });
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={t('房间相册')}
                    style={[
                      styles.quickActionChip,
                      { backgroundColor: palette.fill2, borderColor: palette.hairline },
                    ]}
                  >
                    <MaterialCommunityIcons
                      name="image-multiple-outline"
                      size={14}
                      color={palette.tint}
                    />
                    <Text
                      style={[styles.quickActionText, { color: palette.label }]}
                      numberOfLines={1}
                    >
                      {t('房间相册')}
                    </Text>
                  </ScalePressable>
                  <ScalePressable
                    pressedScale={0.96}
                    onPress={() => {
                      hapticSelection();
                      navigation.navigate('RoomRadioScreen', {
                        member: selectedMember,
                      });
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={t('口袋电台')}
                    style={[
                      styles.quickActionChip,
                      { backgroundColor: palette.fill2, borderColor: palette.hairline },
                    ]}
                  >
                    <MaterialCommunityIcons name="radio" size={14} color={palette.tint} />
                    <Text
                      style={[styles.quickActionText, { color: palette.label }]}
                      numberOfLines={1}
                    >
                      {t('口袋电台')}
                    </Text>
                  </ScalePressable>
                  {/^\d+$/.test(followState.uid) ? (
                    <ScalePressable
                      pressedScale={0.96}
                      onPress={() => {
                        hapticSelection();
                        navigation.navigate('PrivateMessagesScreen', {
                          targetUserId: followState.uid,
                          targetName: name,
                          nonce: Date.now(),
                        });
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={t('私信')}
                      style={[
                        styles.quickActionChip,
                        { backgroundColor: palette.fill2, borderColor: palette.hairline },
                      ]}
                    >
                      <MaterialCommunityIcons
                        name="message-text-outline"
                        size={14}
                        color={palette.tint}
                      />
                      <Text
                        style={[styles.quickActionText, { color: palette.label }]}
                        numberOfLines={1}
                      >
                        {t('私信')}
                      </Text>
                    </ScalePressable>
                  ) : null}
                </View>

                {archive.error ? (
                  <View
                    style={[
                      styles.notice,
                      { backgroundColor: palette.fill2, borderLeftColor: palette.warning },
                    ]}
                  >
                    <Text style={[styles.noticeTitle, { color: palette.warning }]}>
                      {t('在线档案暂不可用')}
                    </Text>
                    <Text style={[styles.noticeText, { color: palette.labelSecondary }]}>
                      {t('已显示本地成员库资料；需要口袋签名的排行和经历可能无法加载。')}
                    </Text>
                    <View style={styles.retryWrap}>
                      <Button
                        title={t('重试')}
                        variant="filled"
                        size="sm"
                        onPress={() => selectedMember && loadProfile(selectedMember)}
                        disabled={loading}
                        loading={loading}
                      />
                    </View>
                  </View>
                ) : null}

                <Text style={[styles.sectionTitle, { color: palette.tint }]}>{t('基本信息')}</Text>
                <View style={styles.infoGrid}>
                  <InfoItem label={t('成员 ID')} value={firstText(selectedMember.id)} />
                  <InfoItem label={t('拼音')} value={firstText(selectedMember.pinyin)} />

                  {selectedMember.state && selectedMember.state !== 'unknown' ? (
                    <InfoItem
                      label={t('状态')}
                      value={t(
                        {
                          active: '在团',
                          left: '退团',
                          graduated: '毕业',
                          paused: '暂休',
                        }[selectedMember.state] || '未知',
                      )}
                    />
                  ) : null}
                  {profile.birthday ? (
                    <InfoItem label={t('生日')} value={firstText(profile.birthday)} />
                  ) : null}
                  {profile.birthplace ? (
                    <InfoItem label={t('出生地')} value={firstText(profile.birthplace)} />
                  ) : null}
                  {profile.constellation ? (
                    <InfoItem label={t('星座')} value={firstText(profile.constellation)} />
                  ) : null}
                  {profile.height ? (
                    <InfoItem label={t('身高')} value={`${profile.height} cm`} />
                  ) : null}
                  {profile.bloodType ? (
                    <InfoItem
                      label={t('血型')}
                      value={t('{type}型', { type: profile.bloodType })}
                    />
                  ) : null}
                  {profile.hobbies ? (
                    <InfoItem label={t('爱好')} value={firstText(profile.hobbies)} />
                  ) : null}
                  {profile.specialty ? (
                    <InfoItem label={t('特长')} value={firstText(profile.specialty)} />
                  ) : null}
                </View>

                <Text style={[styles.sectionTitle, { color: palette.tint }]}>{t('生涯历程')}</Text>
                <View style={styles.infoGrid}>
                  {profile.periodName ? (
                    <InfoItem label={t('期数')} value={firstText(profile.periodName)} />
                  ) : null}
                  {profile.rank ? (
                    <InfoItem label={t('最高排名')} value={firstText(profile.rank)} />
                  ) : null}
                  {profile.joinTime || profile.jtime ? (
                    <InfoItem
                      label={t('加入时间')}
                      value={formatDateValue(profile.joinTime || profile.jtime)}
                    />
                  ) : null}
                  {profile.promotionTime || profile.ptime ? (
                    <InfoItem
                      label={t('升格时间')}
                      value={formatDateValue(profile.promotionTime || profile.ptime)}
                    />
                  ) : null}
                  {profile.graduateTime || profile.gtime ? (
                    <InfoItem
                      label={t('毕业时间')}
                      value={formatDateValue(profile.graduateTime || profile.gtime)}
                    />
                  ) : null}
                  {profile.quitTime || profile.qtime ? (
                    <InfoItem
                      label={t('退团时间')}
                      value={formatDateValue(profile.quitTime || profile.qtime)}
                    />
                  ) : null}
                </View>

                <ScalePressable
                  pressedScale={0.98}
                  onPress={() => {
                    hapticSelection();
                    setTechExpanded((v) => !v);
                  }}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel={t('技术参数')}
                  style={styles.collapseHeader}
                >
                  <Text
                    style={[
                      styles.sectionTitle,
                      { color: palette.labelSecondary, marginBottom: 0, marginTop: 0 },
                    ]}
                  >
                    {t('技术参数')}
                  </Text>
                  <MaterialCommunityIcons
                    name={techExpanded ? 'chevron-up' : 'chevron-down'}
                    size={18}
                    color={palette.labelSecondary}
                  />
                </ScalePressable>
                {techExpanded ? (
                  <FadeInView duration={160} distance={4} style={styles.infoGrid}>
                    <InfoItem label={t('大房间')} value={firstText(selectedMember.channelId)} />
                    <InfoItem label={t('服务器')} value={firstText(selectedMember.serverId)} />
                    {selectedMember.yklzId ? (
                      <InfoItem label={t('小房间')} value={firstText(selectedMember.yklzId)} />
                    ) : null}
                    {selectedMember.roomId ? (
                      <InfoItem label={t('房间ID')} value={firstText(selectedMember.roomId)} />
                    ) : null}
                    {selectedMember.liveRoomId ? (
                      <InfoItem label={t('直播间')} value={firstText(selectedMember.liveRoomId)} />
                    ) : null}
                    {profile.wbName ? (
                      <InfoItem label={t('微博')} value={firstText(profile.wbName)} />
                    ) : null}
                    {profile.wbUid ? (
                      <InfoItem label={t('微博UID')} value={firstText(profile.wbUid)} />
                    ) : null}
                  </FadeInView>
                ) : null}

                {profile.note ? (
                  <View style={[styles.noteBox, { backgroundColor: palette.tintSoft }]}>
                    <Text style={[styles.noteLabel, { color: palette.tint }]}>{t('备注')}</Text>
                    <Text style={[styles.noteText, { color: palette.labelSecondary }]}>
                      {profile.note}
                    </Text>
                  </View>
                ) : null}

                {fullPhotos.length > 0 ? (
                  <View>
                    <Text style={[styles.sectionTitle, { color: palette.tint }]}>
                      {t('公式照')}
                    </Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                      {fullPhotos.map((uri, idx) => (
                        <ScalePressable
                          key={`${uri}-${idx}`}
                          pressedScale={0.97}
                          onPress={() => {
                            hapticSelection();
                            setPhotoPreviewIdx(idx);
                          }}
                          accessibilityRole="button"
                          accessibilityLabel={`${t('公式照')} ${idx + 1}`}
                        >
                          <NetworkImage
                            source={{ uri }}
                            style={[styles.photoItem, { backgroundColor: palette.fill2 }]}
                            resizeMode="cover"
                            thumbnail={360}
                          />
                        </ScalePressable>
                      ))}
                    </ScrollView>
                  </View>
                ) : null}
              </GlassSurface>
            </FadeInView>
          ) : loading ? (
            <ProfileSkeleton />
          ) : (
            <View style={styles.emptyCard}>
              <EmptyState
                icon="account-search-outline"
                title={t('暂无数据')}
                hint={t('搜索成员查看档案')}
              />
            </View>
          )}

          {fanRanks.length > 0 ? (
            <FadeInView duration={180} distance={5}>
              <GlassSurface
                radius={22}
                role="card"
                style={[
                  styles.card,
                  { backgroundColor: 'transparent', borderColor: palette.hairline },
                ]}
              >
                <Text style={[styles.sectionTitle, { color: palette.tint }]}>{t('粉丝排行')}</Text>
                {fanRanks.slice(0, 10).map((fan: any, index: number) => (
                  <View
                    key={`${fan.userId || fan.nickName || index}`}
                    style={[styles.rankRow, { borderBottomColor: palette.innerStroke }]}
                  >
                    <Text style={[styles.rankNo, { color: palette.tint }]}>{index + 1}</Text>
                    <Text style={[styles.rankName, { color: palette.label }]} numberOfLines={1}>
                      {firstText(fan.nickName, fan.nickname, fan.userName)}
                    </Text>
                    <Text
                      style={[styles.rankMeta, { color: palette.labelSecondary }]}
                      numberOfLines={1}
                    >
                      {firstText(fan.userId, fan.level, fan.score)}
                    </Text>
                  </View>
                ))}
              </GlassSurface>
            </FadeInView>
          ) : null}

          {archive.history.length > 0 ? (
            <FadeInView duration={180} distance={5}>
              <GlassSurface
                radius={22}
                role="card"
                style={[
                  styles.card,
                  { backgroundColor: 'transparent', borderColor: palette.hairline },
                ]}
              >
                <Text style={[styles.sectionTitle, { color: palette.tint }]}>{t('重要经历')}</Text>
                {archive.history.slice(0, 20).map((item: any, index: number) => (
                  <View
                    key={`${item.ctime || item.time || index}`}
                    style={[styles.timelineRow, { borderBottomColor: palette.innerStroke }]}
                  >
                    <Text style={[styles.timelineTime, { color: palette.tint }]}>
                      {formatDate(item.ctime || item.time)}
                    </Text>
                    <Text style={[styles.timelineText, { color: palette.label }]}>
                      {firstText(item.content, item.title, item.eventName, item.desc)}
                    </Text>
                  </View>
                ))}
              </GlassSurface>
            </FadeInView>
          ) : null}
        </>
        <ZoomImageModal
          url={photoPreviewIdx >= 0 ? fullPhotos[photoPreviewIdx] || '' : ''}
          images={fullPhotos}
          initialIndex={Math.max(0, photoPreviewIdx)}
          onClose={() => setPhotoPreviewIdx(-1)}
        />
      </ScrollView>
    </View>
  );
}

function InfoItem({ label, value }: { label: string; value: string }) {
  const palette = usePalette();
  return (
    <View style={[styles.infoItem, { backgroundColor: palette.fill2 }]}>
      <Text style={[styles.infoLabel, { color: palette.labelSecondary }]}>{label}</Text>
      <Text style={[styles.infoValue, { color: palette.label }]} numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  pickerWrap: { paddingHorizontal: 16, marginBottom: 10 },
  card: {
    marginHorizontal: 16,
    marginVertical: 4,
    padding: 14,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  emptyCard: {
    marginHorizontal: 16,
    marginVertical: 4,
    borderRadius: 22,
    borderCurve: 'continuous',
  },
  profileHead: { flexDirection: 'row', alignItems: 'center', marginBottom: 14 },
  avatar: { width: 68, height: 68, borderRadius: 36, borderCurve: 'continuous' },
  avatarFallback: {
    width: 68,
    height: 68,
    borderRadius: 36,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileTitleWrap: { flex: 1, marginLeft: 14, minWidth: 0 },
  followBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 38,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 999,
    borderCurve: 'continuous',
    marginLeft: 8,
    flexShrink: 0,
  },
  followBtnText: { fontSize: 12.5, fontFamily: fontFamily.system, fontWeight: '700' },
  quickActionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
  },
  quickActionChip: {
    flexGrow: 1,
    flexBasis: '30%',
    minHeight: 38,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 10,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  quickActionText: {
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  collapseHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 14,
    marginBottom: 8,
    minHeight: 34,
  },
  name: { fontSize: 22, fontFamily: fontFamily.system, fontWeight: '800' },
  subLineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 5,
  },
  subLine: { fontSize: 13 },
  teamBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  teamBadgeText: { fontSize: 11, fontWeight: '700', fontFamily: fontFamily.system },
  notice: {
    padding: 12,
    borderRadius: 14,
    borderCurve: 'continuous',
    marginBottom: 14,
    borderLeftWidth: 3,
  },
  noticeTitle: { fontSize: 13, fontWeight: '700', marginBottom: 4 },
  noticeText: { fontSize: 12, fontFamily: fontFamily.system, lineHeight: 18 },
  retryWrap: { alignSelf: 'flex-start', marginTop: 10 },
  sectionTitle: { fontSize: 15, fontWeight: '800', marginBottom: 10, marginTop: 14 },
  infoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  infoItem: {
    flexBasis: '47%',
    flexGrow: 1,
    minWidth: 130,
    padding: 10,
    borderRadius: 14,
    borderCurve: 'continuous',
  },
  infoLabel: { fontSize: 11, fontFamily: fontFamily.system, marginBottom: 4 },
  infoValue: { fontSize: 13, fontWeight: '600' },
  noteBox: { marginTop: 14, padding: 12, borderRadius: 14, borderCurve: 'continuous' },
  noteLabel: { fontSize: 11, fontWeight: '700', marginBottom: 4 },
  noteText: { fontSize: 13, fontFamily: fontFamily.system, lineHeight: 20 },
  photoItem: {
    width: 120,
    height: 160,
    borderRadius: 14,
    borderCurve: 'continuous',
    marginRight: 8,
  },
  rankRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rankNo: { width: 28, fontWeight: '800' },
  rankName: { flex: 1, fontSize: 14, fontFamily: fontFamily.system, fontWeight: '600' },
  rankMeta: { maxWidth: 96, fontSize: 12, textAlign: 'right' },
  timelineRow: { paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth },
  timelineTime: { fontSize: 12, fontWeight: '700', marginBottom: 4 },
  timelineText: { fontSize: 14, fontFamily: fontFamily.system, lineHeight: 20 },
});

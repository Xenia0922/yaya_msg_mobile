import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NetworkImage } from '../components/NetworkImage';
import {
  ActivityIndicator,
  AppState,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import { PerfFlatList } from '../components/PerfFlatList';
import { usePalette, fontFamily } from '../theme';
import { useI18n } from '../i18n';
import { useMemberStore, useSettingsStore, useUiStore } from '../store';
import { useMiniPlayerStore } from '../store/miniPlayerStore';
import { EmptyState } from '../components/StateViews';
import { Skeleton } from '../components/Skeleton';
import ScreenHeader from '../components/ScreenHeader';
import { HeaderAction } from '../components/HeaderAction';
import { GlassSegmented } from '../components/GlassSegmented';
import { GlassSurface } from '../components/GlassSurface';
import { useDockInset } from '../hooks/useDockInset';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { isOnMicStreamFresh, useOnMicStore, type OnMicEntry } from '../store/onMicStore';
import { isRecordingForMember, useOnMicRecordStore } from '../store/onMicRecordStore';
import { stopOnMicRecordingSession } from '../services/onMicRecorder';
import { formatVoiceTime } from '../utils/voiceBar';
import {
  fetchFollowedIdsShared,
  hydrateFollowedIdsShared,
  peekFollowedIdsShared,
  subscribeFollowedIds,
} from '../services/pocketSharedData';
import { updateMemberData } from '../services/memberData';
import { getQChatRTCOnlineMembers, onQChatConnected } from '../services/pocketNim/qchat';
import { resolveTeamBadgeColors } from '../utils/members';
import type { Palette } from '../theme/colors';
import type { Member } from '../types';

type OnMicFilter = 'all' | 'followed';

interface RtcOnlineSummary {
  count: number;
  names: string[];
  roomMode: 'big' | 'small';
}

interface OnMicRowProps {
  item: OnMicEntry;
  index: number;
  member?: Member;
  isFollowed: boolean;
  listeningMode?: 'big' | 'small' | null;
  recordingMode?: 'big' | 'small' | null;
  rtcSummary?: RtcOnlineSummary;
  palette: Palette;
  t: (key: string, params?: Record<string, string | number>) => string;
  onPress: (item: OnMicEntry, member?: Member, modeOverride?: 'big' | 'small') => void;
}

const RecElapsedRowBadge = memo(function RecElapsedRowBadge({
  palette,
  t,
}: {
  palette: Palette;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const elapsedMs = useOnMicRecordStore((s) => s.elapsedMs);
  return (
    <View style={[styles.tag, { backgroundColor: palette.dangerSoft }]}>
      <MaterialCommunityIcons name="record-circle" size={11} color={palette.danger} />
      <Text style={[styles.tagText, { color: palette.danger }]}>
        {t('录制中 {time}', { time: formatVoiceTime(elapsedMs / 1000) })}
      </Text>
    </View>
  );
});

const RecBannerText = memo(function RecBannerText({
  name,
  color,
  t,
}: {
  name: string;
  color: string;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const elapsedMs = useOnMicRecordStore((s) => s.elapsedMs);
  return (
    <Text style={[styles.scanBarText, { color }]} numberOfLines={1}>
      {t('正在后台录制 {name} · {time}', {
        name,
        time: formatVoiceTime(elapsedMs / 1000),
      })}
    </Text>
  );
});

function buildFallbackMember(item: OnMicEntry): Member {
  return {
    id: item.memberId,
    userId: item.memberId,
    memberId: item.memberId,
    ownerName: item.name || item.memberId,
    serverId: item.serverId || '',
    channelId: item.channelId || '',
    yklzId: item.smallChannelId || '',
    team: '',
    pinyin: '',
    isInGroup: true,
    avatar: '',
    groupName: '',
    teamId: '',
  };
}

function avatarInitial(name: string): string {
  const clean = name.replace(/^(SNH48|GNZ48|BEJ48|CKG48|CGT48)-/i, '').trim();
  return clean ? clean.slice(0, 1).toUpperCase() : '?';
}

const OnMicRow = memo(function OnMicRow({
  item,
  index,
  member,
  isFollowed,
  listeningMode,
  recordingMode,
  rtcSummary,
  palette,
  t,
  onPress,
}: OnMicRowProps) {
  const bothRooms = Boolean(item.bigVoice && item.smallVoice);
  const singleRoomLabel = item.smallVoice ? t('小房间') : t('大房间');
  const displayTeam = String(member?.team || member?.groupName || '').trim();
  const teamBadgeColors = resolveTeamBadgeColors(
    member?.teamColor || member?.groupColor,
    palette.name === 'dark',
  );
  const isListening = Boolean(listeningMode);
  const isRecording = Boolean(recordingMode);

  return (
    <View style={{ marginHorizontal: 16, marginTop: index === 0 ? 10 : 8 }}>
      <TouchableOpacity
        onPress={() => onPress(item, member)}
        activeOpacity={0.9}
        accessibilityRole="button"
        accessibilityLabel={item.name}
      >
        <GlassSurface
          radius={22}
          role="card"
          frostedOnly
          style={[
            styles.row,
            {
              backgroundColor: 'transparent',
              borderColor: isRecording
                ? palette.danger
                : isListening
                  ? palette.tint
                  : palette.innerStroke,
              borderWidth: isRecording || isListening ? 1.25 : StyleSheet.hairlineWidth,
            },
          ]}
        >
          {member?.avatar ? (
            <NetworkImage
              source={{ uri: member.avatar }}
              style={[styles.avatar, { backgroundColor: palette.fill2 }]}
              thumbnail={96}
            />
          ) : (
            <View
              style={[
                styles.avatar,
                styles.avatarFallback,
                { backgroundColor: palette.tintSoft, borderColor: palette.hairline },
              ]}
            >
              <Text style={[styles.avatarInitialText, { color: palette.tint }]}>
                {avatarInitial(item.name)}
              </Text>
            </View>
          )}
          <View style={styles.info}>
            <View style={styles.nameRow}>
              <Text style={[styles.name, { color: palette.label }]} numberOfLines={1}>
                {item.name}
              </Text>
              {displayTeam ? (
                <View
                  style={[
                    styles.teamPill,
                    teamBadgeColors
                      ? {
                          backgroundColor: teamBadgeColors.bg,
                          borderColor: teamBadgeColors.border,
                        }
                      : {
                          backgroundColor: palette.fill2,
                          borderColor: palette.hairline,
                        },
                  ]}
                >
                  <Text
                    style={[
                      styles.teamText,
                      { color: teamBadgeColors ? teamBadgeColors.text : palette.labelSecondary },
                    ]}
                    numberOfLines={1}
                  >
                    {displayTeam}
                  </Text>
                </View>
              ) : null}
              {isFollowed ? (
                <View style={[styles.followBadge, { backgroundColor: palette.tintSoft }]}>
                  <Text style={[styles.followBadgeText, { color: palette.tint }]}>
                    {t('已关注')}
                  </Text>
                </View>
              ) : null}
            </View>
            <View style={styles.tagRow}>
              <View style={[styles.tag, { backgroundColor: palette.tint }]}>
                <MaterialCommunityIcons
                  name={isListening ? 'headphones' : 'microphone'}
                  size={11}
                  color={palette.onTint}
                />
                <Text style={[styles.tagText, { color: palette.onTint }]}>
                  {isListening ? t('正在收听') : t('上麦中')}
                </Text>
              </View>
              {isRecording ? <RecElapsedRowBadge palette={palette} t={t} /> : null}
              {bothRooms ? (
                <>
                  <TouchableOpacity
                    onPress={() => onPress(item, member, 'big')}
                    activeOpacity={0.75}
                    hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                    style={[
                      styles.tag,
                      {
                        backgroundColor: listeningMode === 'big' ? palette.tintSoft : palette.fill2,
                        borderColor: listeningMode === 'big' ? palette.tint : 'transparent',
                        borderWidth: listeningMode === 'big' ? StyleSheet.hairlineWidth : 0,
                      },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={`${item.name} ${t('大房间')}`}
                  >
                    <Text
                      style={[
                        styles.tagText,
                        { color: listeningMode === 'big' ? palette.tint : palette.labelSecondary },
                      ]}
                    >
                      {t('大房间')}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => onPress(item, member, 'small')}
                    activeOpacity={0.75}
                    hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                    style={[
                      styles.tag,
                      {
                        backgroundColor:
                          listeningMode === 'small' ? palette.tintSoft : palette.fill2,
                        borderColor: listeningMode === 'small' ? palette.tint : 'transparent',
                        borderWidth: listeningMode === 'small' ? StyleSheet.hairlineWidth : 0,
                      },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={`${item.name} ${t('小房间')}`}
                  >
                    <Text
                      style={[
                        styles.tagText,
                        {
                          color: listeningMode === 'small' ? palette.tint : palette.labelSecondary,
                        },
                      ]}
                    >
                      {t('小房间')}
                    </Text>
                  </TouchableOpacity>
                </>
              ) : (
                <View style={[styles.tag, { backgroundColor: palette.fill2 }]}>
                  <Text style={[styles.tagText, { color: palette.labelSecondary }]}>
                    {singleRoomLabel}
                  </Text>
                </View>
              )}
              {item.hasRadio ? (
                <View style={[styles.tag, { backgroundColor: palette.tintSoft }]}>
                  <MaterialCommunityIcons name="radio" size={11} color={palette.tint} />
                  <Text style={[styles.tagText, { color: palette.tint }]}>{t('电台')}</Text>
                </View>
              ) : null}
              {item.onMicCount > 1 ? (
                <Text style={[styles.count, { color: palette.labelSecondary }]}>
                  {t('{n} 人在麦', { n: item.onMicCount })}
                </Text>
              ) : null}
              {rtcSummary && rtcSummary.count > 0 ? (
                <Text style={[styles.count, { color: palette.tint }]}>
                  {t('语音频道 {n} 人', { n: rtcSummary.count })}
                </Text>
              ) : null}
            </View>
            {rtcSummary && rtcSummary.names.length > 0 ? (
              <Text
                numberOfLines={1}
                style={[styles.rtcRosterText, { color: palette.labelTertiary }]}
              >
                {bothRooms
                  ? `${rtcSummary.roomMode === 'small' ? t('小房间') : t('大房间')} · ${t('语音频道在线：{names}', { names: rtcSummary.names.slice(0, 4).join('、') })}`
                  : t('语音频道在线：{names}', { names: rtcSummary.names.slice(0, 4).join('、') })}
              </Text>
            ) : null}
          </View>
          <MaterialCommunityIcons
            name="chevron-right"
            size={20}
            color={isListening ? palette.tint : palette.labelTertiary}
          />
        </GlassSurface>
      </TouchableOpacity>
    </View>
  );
});

function OnMicSkeletonList({ borderColor }: { borderColor: string }) {
  return (
    <View style={styles.skeletonWrap}>
      {[0, 1, 2, 3].map((i) => (
        <GlassSurface
          key={i}
          radius={22}
          role="card"
          frostedOnly
          style={[styles.skeletonCard, { borderColor }]}
        >
          <Skeleton width={44} height={44} radius={22} />
          <View style={styles.skeletonInfo}>
            <Skeleton width="44%" height={14} radius={7} />
            <View style={styles.skeletonTagRow}>
              <Skeleton width={56} height={20} radius={10} />
              <Skeleton width={48} height={20} radius={10} />
            </View>
          </View>
        </GlassSurface>
      ))}
    </View>
  );
}

export default function OnMicScreen() {
  const palette = usePalette();
  const { t } = useI18n();
  const bottomInset = useDockInset(24, false, 'OnMicScreen');
  const navigation = useNavigation<any>();
  const showToast = useUiStore((s) => s.showToast);
  const members = useMemberStore((state) => state.members);
  const token = useSettingsStore((state) => state.settings.p48Token);
  const onMic = useOnMicStore((state) => state.onMic);
  const scanning = useOnMicStore((state) => state.scanning);
  const scanTotal = useOnMicStore((state) => state.total);
  const scanMemberTotal = useOnMicStore((state) => state.memberTotal);
  const scanDone = useOnMicStore((state) => state.done);
  const lastScan = useOnMicStore((state) => state.lastScan);
  const snapshotAgeMs = useOnMicStore((state) => state.snapshotAgeMs);
  const activeRadioMemberId = useMiniPlayerStore((s) =>
    s.visible ? String(s.info?.backTo?.radioMember?.id || '') : '',
  );
  const activeRadioMode = useMiniPlayerStore((s) =>
    s.visible ? s.info?.backTo?.radioMode : undefined,
  );
  const recStatus = useOnMicRecordStore((s) => s.status);
  const recMember = useOnMicRecordStore((s) => s.member);
  const recMode = useOnMicRecordStore((s) => s.mode);
  const recMemberId = recMember ? String(recMember.id || recMember.userId || '') : '';

  const [error, setError] = useState('');
  const [syncingMembers, setSyncingMembers] = useState(false);
  const [filter, setFilter] = useState<OnMicFilter>('all');
  const [followedIds, setFollowedIds] = useState<Set<string>>(() => peekFollowedIdsShared(token));
  const followedIdsRef = useRef(followedIds);
  followedIdsRef.current = followedIds;

  const hasMembers = members.length > 0;

  const buildInputs = useCallback(() => {
    return useMemberStore
      .getState()
      .members.map((item) => {
        const st = String(item.state || '');
        const inGroup =
          item.isInGroup !== false && st !== 'left' && st !== 'graduated' && st !== 'paused';
        return {
          memberId: String(item.id || item.userId || ''),
          name: String(
            item.ownerName || (item as Member & { realName?: string }).realName || item.id || '',
          ),
          channelId: String(item.channelId || ''),
          serverId: String(item.serverId || ''),
          smallChannelId: String(item.yklzId || ''),
          state: st,
          isInGroup: inGroup,
        };
      })
      .filter((m) => m.memberId && m.isInGroup && (m.channelId || m.serverId || m.smallChannelId));
  }, []);

  const [rtcNonce, setRtcNonce] = useState(0);

  const startScan = useCallback(
    (opts?: { force?: boolean; priorityIds?: Set<string> }) => {
      if (opts?.force) setRtcNonce((v) => v + 1);
      const inputs = buildInputs();
      if (!inputs.length) return;
      void useOnMicStore.getState().scan(inputs, {
        source: 'onMic',
        force: opts?.force,
        priorityIds: opts?.priorityIds ?? followedIdsRef.current,
      });
    },
    [buildInputs],
  );

  const handleSyncMembers = useCallback(async () => {
    if (syncingMembers) return;
    setSyncingMembers(true);
    setError('');
    try {
      const res = await updateMemberData();
      if (res.count > 0) {
        showToast(t('成员库同步成功（{count} 位）', { count: res.count }));
        startScan({ force: true });
      } else {
        setError(t('暂无成员数据，请先刷新成员库'));
        showToast(t('成员库同步失败，请到设置页重试'));
      }
    } catch {
      setError(t('暂无成员数据，请先刷新成员库'));
      showToast(t('成员库同步失败，请到设置页重试'));
    } finally {
      setSyncingMembers(false);
    }
  }, [showToast, startScan, syncingMembers, t]);

  useEffect(() => {
    setError('');
    if (!hasMembers) setError(t('暂无成员数据，请先刷新成员库'));
  }, [hasMembers, t]);

  useEffect(() => {
    let alive = true;
    setFollowedIds(peekFollowedIdsShared(token));
    const trimmed = String(token || '').trim();
    const offSub = subscribeFollowedIds((ids, tk) => {
      if (alive && tk === trimmed) setFollowedIds(ids);
    });
    if (trimmed) {
      void hydrateFollowedIdsShared(trimmed).then((cached) => {
        if (alive && cached.cached) setFollowedIds(new Set(cached.ids));
      });
    }
    return () => {
      alive = false;
      offSub();
    };
  }, [token]);

  useEffect(() => {
    if (filter === 'followed' && followedIds.size === 0) {
      setFilter('all');
    }
  }, [filter, followedIds.size]);

  useFocusEffect(
    useCallback(() => {
      if (!hasMembers) return undefined;
      let active = true;
      const runWithPriority = async () => {
        let priorityIds = peekFollowedIdsShared(token);
        if (token && !priorityIds.size) {
          const cached = await hydrateFollowedIdsShared(token).catch(() => ({
            ids: [] as string[],
            cached: false,
          }));
          if (cached.ids.length) priorityIds = new Set(cached.ids);
        }
        if (!active) return;
        if (token) {
          void fetchFollowedIdsShared(token).catch(() => {});
        }
        const st = useOnMicStore.getState();
        const hasScannedOnMic = (st.lastScanBySource?.onMic || 0) > 0;
        const inputs = buildInputs();
        if (inputs.length) {
          void st.scan(inputs, {
            source: 'onMic',
            force: !hasScannedOnMic && !st.scanning,
            priorityIds,
          });
        }
      };

      if (AppState.currentState === 'active') {
        setRtcNonce((v) => v + 1);
        void runWithPriority();
      }
      const appSub = AppState.addEventListener('change', (nextState) => {
        if (nextState === 'active' && active) {
          setRtcNonce((v) => v + 1);
          void runWithPriority();
        }
      });

      return () => {
        active = false;
        appSub.remove();
      };
    }, [buildInputs, hasMembers, token]),
  );

  const membersById = useMemo(() => {
    const map = new Map<string, Member>();
    for (const m of members) {
      const id = String(m?.id || m?.userId || '');
      if (id) map.set(id, m);
    }
    return map;
  }, [members]);

  const entries: OnMicEntry[] = useMemo(() => {
    const list: OnMicEntry[] = [];
    for (const entry of Object.values(onMic)) {
      if (entry && entry.memberId) list.push(entry);
    }
    list.sort((a, b) => {
      const fa = followedIds.has(a.memberId) ? 1 : 0;
      const fb = followedIds.has(b.memberId) ? 1 : 0;
      if (fa !== fb) return fb - fa;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    return list;
  }, [onMic, followedIds]);

  const followedCount = useMemo(
    () => entries.filter((e) => followedIds.has(e.memberId)).length,
    [entries, followedIds],
  );

  const visibleEntries = useMemo(
    () => (filter === 'followed' ? entries.filter((e) => followedIds.has(e.memberId)) : entries),
    [entries, filter, followedIds],
  );

  const [rtcSummaryMap, setRtcSummaryMap] = useState<Record<string, RtcOnlineSummary>>({});
  const [qchatConnectedBump, setQchatConnectedBump] = useState(0);

  useEffect(() => {
    return onQChatConnected(() => {
      setQchatConnectedBump((v) => v + 1);
    });
  }, []);

  const rtcTargetsKey = useMemo(
    () =>
      visibleEntries
        .slice(0, 12)
        .map((e) => {
          const mode: 'big' | 'small' = e.bigVoice ? 'big' : 'small';
          const cid = mode === 'big' ? e.channelId : e.smallChannelId || e.channelId;
          return e.serverId && cid ? `${e.memberId}:${e.serverId}:${cid}:${mode}` : '';
        })
        .filter(Boolean)
        .join('|'),
    [visibleEntries],
  );

  useEffect(() => {
    if (!rtcTargetsKey) {
      setRtcSummaryMap({});
      return;
    }
    let alive = true;
    const targets = rtcTargetsKey.split('|').map((row) => {
      const [memberId, serverId, channelId, mode] = row.split(':');
      return {
        memberId,
        serverId,
        channelId,
        roomMode: (mode === 'small' ? 'small' : 'big') as 'big' | 'small',
      };
    });
    void Promise.allSettled(
      targets.map(async (target) => {
        const list = await getQChatRTCOnlineMembers(target.serverId, target.channelId);
        const names = list.map((m) => String(m.nick || '').trim()).filter(Boolean);
        return {
          memberId: target.memberId,
          summary: { count: list.length, names, roomMode: target.roomMode },
        };
      }),
    ).then((results) => {
      if (!alive) return;
      const next: Record<string, RtcOnlineSummary> = {};
      for (const r of results) {
        if (r.status === 'fulfilled' && r.value && r.value.summary.count > 0) {
          next[r.value.memberId] = r.value.summary;
        }
      }
      setRtcSummaryMap(next);
    });
    return () => {
      alive = false;
    };
  }, [rtcTargetsKey, rtcNonce, qchatConnectedBump, token]);

  const freshnessLabel = useMemo(() => {
    if (snapshotAgeMs !== undefined && Number.isFinite(snapshotAgeMs)) {
      const mins = Math.max(0, Math.round(snapshotAgeMs / 60000));
      return mins < 1 ? t('上次更新 · 刚刚') : t('上次更新 · {n} 分钟前', { n: mins });
    }
    if (lastScan > 0) {
      const mins = Math.max(0, Math.floor((Date.now() - lastScan) / 60000));
      return mins < 1 ? t('上次更新 · 刚刚') : t('上次更新 · {n} 分钟前', { n: mins });
    }
    return '';
  }, [lastScan, snapshotAgeMs, t]);

  const handleOpenRadio = useCallback(
    (item: OnMicEntry, member?: Member, modeOverride?: 'big' | 'small') => {
      const targetMember = member || buildFallbackMember(item);
      const initialMode = modeOverride ?? (item.smallVoice && !item.bigVoice ? 'small' : 'big');
      const rawUrl =
        initialMode === 'small'
          ? item.smallStreamUrl || (!item.bigVoice ? item.streamUrl : '')
          : item.streamUrl || '';
      navigation.navigate('RoomRadioScreen', {
        member: targetMember,
        initialMode,
        streamUrl: isOnMicStreamFresh(item) ? rawUrl || '' : '',
      });
    },
    [navigation],
  );

  const renderItem = useCallback(
    ({ item, index }: { item: OnMicEntry; index: number }) => {
      const listeningMode =
        activeRadioMemberId && activeRadioMemberId === item.memberId
          ? activeRadioMode === 'small'
            ? 'small'
            : 'big'
          : null;
      const isRowRecording = isRecordingForMember(
        { status: recStatus, member: recMember, mode: recMode },
        item.memberId,
      );
      return (
        <OnMicRow
          item={item}
          index={index}
          member={membersById.get(item.memberId)}
          isFollowed={followedIds.has(item.memberId)}
          listeningMode={listeningMode}
          recordingMode={isRowRecording ? recMode : null}
          rtcSummary={rtcSummaryMap[item.memberId]}
          palette={palette}
          t={t}
          onPress={handleOpenRadio}
        />
      );
    },
    [
      activeRadioMemberId,
      activeRadioMode,
      followedIds,
      handleOpenRadio,
      membersById,
      palette,
      recMember,
      recMode,
      recStatus,
      rtcSummaryMap,
      t,
    ],
  );

  const filterOptions = useMemo(
    () => [
      { key: 'all' as const, label: t('全部 ({n})', { n: entries.length }) },
      { key: 'followed' as const, label: t('已关注 ({n})', { n: followedCount }) },
    ],
    [entries.length, followedCount, t],
  );

  const progressTotal = scanTotal || scanMemberTotal;
  const hasDualRoom = useMemo(
    () => visibleEntries.some((e) => e.bigVoice && e.smallVoice),
    [visibleEntries],
  );
  const scanBar = scanning ? (
    <GlassSurface
      radius={22}
      role="card"
      frostedOnly
      style={[styles.scanBar, { backgroundColor: 'transparent', borderColor: palette.hairline }]}
    >
      <ActivityIndicator size="small" color={palette.tint} style={{ marginRight: 8 }} />
      <Text style={[styles.scanBarText, { color: palette.labelSecondary }]} numberOfLines={1}>
        {scanTotal > 0
          ? t('正在检测成员上麦状态 {done}/{total}...', {
              done: Math.min(scanDone, scanTotal),
              total: progressTotal,
            })
          : progressTotal > 0
            ? t('正在扫描全部成员上麦状态 {done}/{total}...', {
                done: 0,
                total: progressTotal,
              })
            : t('加载中')}
      </Text>
    </GlassSurface>
  ) : null;

  return (
    <View style={[styles.container, { backgroundColor: 'transparent' }]}>
      <ScreenHeader
        title={t('上麦')}
        right={
          <HeaderAction
            label={t('刷新')}
            onPress={() => startScan({ force: true })}
            loading={scanning}
            disabled={scanning || !hasMembers}
          />
        }
      />

      {recStatus !== 'idle' && recMember ? (
        <GlassSurface
          radius={18}
          role="card"
          frostedOnly
          style={[styles.scanBar, { backgroundColor: 'transparent', borderColor: palette.danger }]}
        >
          <MaterialCommunityIcons
            name="record-circle"
            size={16}
            color={palette.danger}
            style={{ marginRight: 8 }}
          />
          <RecBannerText name={recMember.ownerName || recMemberId} color={palette.label} t={t} />
          <TouchableOpacity
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={t('查看')}
            onPress={() =>
              navigation.navigate('RoomRadioScreen', {
                member: membersById.get(recMemberId) || recMember,
                initialMode: recMode,
              })
            }
            style={[styles.recBarBtn, { backgroundColor: palette.tintSoft }]}
          >
            <Text style={[styles.recBarBtnText, { color: palette.tint }]}>{t('查看')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={t('停止')}
            onPress={() => void stopOnMicRecordingSession('user')}
            style={[styles.recBarBtn, { backgroundColor: palette.dangerSoft }]}
          >
            <Text style={[styles.recBarBtnText, { color: palette.danger }]}>{t('停止')}</Text>
          </TouchableOpacity>
        </GlassSurface>
      ) : null}
      {entries.length === 0 ? scanBar : null}

      {entries.length > 0 ? (
        <View style={styles.summaryWrap}>
          <View style={styles.summaryTopRow}>
            <View style={styles.summaryLeft}>
              <Text style={[styles.summaryText, { color: palette.labelSecondary }]}>
                {t('当前 {n} 位在麦', { n: entries.length })}
              </Text>
              {freshnessLabel ? (
                <Text
                  style={[styles.freshText, { color: palette.labelTertiary }]}
                  numberOfLines={1}
                >
                  {` · ${freshnessLabel}`}
                </Text>
              ) : null}
            </View>
          </View>
          {followedIds.size > 0 ? (
            <GlassSegmented
              options={filterOptions}
              value={filter}
              onChange={(next) => setFilter(next)}
              height={34}
              labelFontSize={13}
              frostedOnly
              style={styles.filterSeg}
            />
          ) : null}
          {hasDualRoom ? (
            <Text style={[styles.hintText, { color: palette.labelTertiary }]}>
              {t('点击「大房间」或「小房间」标签可直达对应语音')}
            </Text>
          ) : null}
        </View>
      ) : null}

      {error && entries.length === 0 ? (
        <EmptyState
          icon="alert-circle-outline"
          title={t('加载失败')}
          hint={error}
          onAction={() => void handleSyncMembers()}
          actionLabel={syncingMembers ? t('正在同步成员库…') : t('同步成员库')}
        />
      ) : entries.length === 0 && scanning ? (
        <OnMicSkeletonList borderColor={palette.hairline} />
      ) : entries.length === 0 ? (
        <EmptyState
          icon="microphone-off"
          title={t('暂无成员上麦')}
          hint={t('当前没有成员在语音麦上，可点下方重新扫描')}
          onAction={() => startScan({ force: true })}
          actionLabel={t('重新扫描')}
        />
      ) : (
        <PerfFlatList
          data={visibleEntries}
          keyExtractor={(item) => item.memberId}
          renderItem={renderItem}
          ListHeaderComponent={scanBar}
          ListEmptyComponent={
            filter === 'followed' ? (
              <EmptyState
                icon="account-heart-outline"
                title={t('暂未关注任何在麦成员')}
                hint={t('切换到「全部」查看当前所有上麦成员')}
                onAction={() => setFilter('all')}
                actionLabel={t('查看全部在麦')}
              />
            ) : null
          }
          contentContainerStyle={{ paddingBottom: bottomInset }}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={scanning}
              onRefresh={() => startScan({ force: true })}
              tintColor={palette.tint}
              colors={[palette.tint]}
            />
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scanBar: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 16,
    marginTop: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  scanBarText: { flex: 1, fontSize: 12, fontFamily: fontFamily.system, fontWeight: '600' },
  recBarBtn: {
    minHeight: 28,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderCurve: 'continuous',
    marginLeft: 6,
    justifyContent: 'center',
  },
  recBarBtnText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  summaryWrap: {
    marginHorizontal: 16,
    marginTop: 10,
    gap: 8,
  },
  summaryTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  summaryLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
  },
  summaryText: {
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  freshText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    flexShrink: 1,
  },
  filterSeg: {
    alignSelf: 'stretch',
  },
  hintText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
  },
  skeletonWrap: {
    paddingHorizontal: 16,
    paddingTop: 12,
    gap: 8,
  },
  skeletonCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  skeletonInfo: {
    flex: 1,
    gap: 8,
  },
  skeletonTagRow: {
    flexDirection: 'row',
    gap: 6,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 22,
    borderCurve: 'continuous',
    padding: 12,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderCurve: 'continuous',
  },
  avatarFallback: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
  avatarInitialText: {
    fontSize: 17,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  info: {
    flex: 1,
    minWidth: 0,
    marginLeft: 12,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  name: {
    fontSize: 15,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    flexShrink: 1,
  },
  teamPill: {
    paddingHorizontal: 7,
    paddingVertical: 1.5,
    borderRadius: 999,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 112,
  },
  teamText: {
    fontSize: 10.5,
    fontWeight: '600',
    fontFamily: fontFamily.system,
    flexShrink: 1,
  },
  followBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  followBadgeText: {
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  tagRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    marginTop: 6,
    gap: 6,
  },
  tag: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderCurve: 'continuous',
    gap: 3,
  },
  tagText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  count: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    marginLeft: 2,
  },
  rtcRosterText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    marginTop: 4,
  },
});

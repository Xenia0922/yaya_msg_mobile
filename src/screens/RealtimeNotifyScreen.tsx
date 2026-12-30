import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { StackNavigationProp } from '@react-navigation/stack';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useShallow } from 'zustand/react/shallow';
import { GlassSegmented, GlassSegmentedScroll } from '../components/GlassSegmented';
import { GlassSurface } from '../components/GlassSurface';
import { GlassToggle } from '../components/GlassToggle';
import { DynamicPill, PulseRingDot, ScalePressable, SpringDisclosure } from '../components/Motion';
import ScreenHeader, { getScreenHeaderOffset } from '../components/ScreenHeader';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { useDockInset } from '../hooks/useDockInset';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { useI18n } from '../i18n';
import {
  PUSH_CHANNEL_FLIP,
  PUSH_CHANNEL_KEEPALIVE,
  PUSH_CHANNEL_LIVE,
  PUSH_CHANNEL_PM,
  PUSH_CHANNEL_ROOM,
  getPushDiagnostics,
  isPushNotifyAvailable,
  onPushStatus,
  openOemAutostartSettings,
  openOemBatterySettings,
  openPushNotificationSettings,
  reconnectPushChannels,
  sendTestPushNotification,
  setExcludeFromRecents,
  triggerFlipCheckNow,
  type PushDiagnostics,
  type PushRuntimeStatus,
} from '../native/PushNotify';
import { RootStackParamList } from '../navigation/types';
import {
  fetchFollowedIdsShared,
  hydrateFollowedIdsShared,
  peekFollowedIdsShared,
} from '../services/pocketSharedData';
import {
  normalizeFlipPollIntervalSec,
  normalizeLivePushScope,
  resolveMemberRoomPushScope,
  resolveWatchedPushRooms,
  syncRealtimePushService,
  type LivePushScope,
  type MemberRoomPushScope,
} from '../services/realtimePush';
import {
  canonicalMemberGroupId,
  collectMemberCandidateIds,
  memberMatchesGroupIds,
  useRoomGroupsStore,
} from '../services/roomGroups';
import { saveSettings } from '../services/settings';
import { useMemberStore, useSettingsStore, useUiStore } from '../store';
import { fontFamily, getPageBackground, usePalette } from '../theme';
import type { Member } from '../types';
import { requestBatteryWhitelist } from '../utils/batteryWhitelist';
import { hapticSelection } from '../utils/haptics';
import { isRoomMember, memberSearchText } from '../utils/members';
import { ensureNotificationPermission } from '../utils/notifications';

type NavProp = StackNavigationProp<RootStackParamList, 'RealtimeNotifyScreen'>;

function formatCheckTime(ts: number, emptyLabel: string): string {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return emptyLabel;
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function isValidServerId(value: unknown): boolean {
  const s = String(value ?? '').trim();
  return /^\d+$/.test(s) && s !== '0';
}

function Section({
  title,
  icon,
  children,
}: {
  title: string;
  icon?: string;
  children: React.ReactNode;
}) {
  const palette = usePalette();
  return (
    <View>
      {title ? (
        <View style={styles.sectionTitleRow}>
          {icon ? (
            <View style={[styles.sectionIcon, { backgroundColor: palette.tintSoft }]}>
              <MaterialCommunityIcons name={icon} size={11} color={palette.tint} />
            </View>
          ) : null}
          <Text style={[styles.sectionTitle, { color: palette.label }]}>{title}</Text>
        </View>
      ) : null}
      <GlassSurface radius={22} role="card" frostedOnly style={styles.section}>
        {children}
      </GlassSurface>
    </View>
  );
}

function ToggleRow({
  title,
  note,
  value,
  disabled,
  onValueChange,
}: {
  title: string;
  note?: string;
  value: boolean;
  disabled?: boolean;
  onValueChange: (next: boolean) => void;
}) {
  const palette = usePalette();
  return (
    <View style={[styles.toggleRow, disabled ? styles.dimRow : null]}>
      <View style={styles.toggleInfo}>
        <Text style={[styles.toggleTitle, { color: palette.label }]}>{title}</Text>
        {note ? (
          <Text style={[styles.toggleNote, { color: palette.labelSecondary }]}>{note}</Text>
        ) : null}
      </View>
      <GlassToggle
        value={value}
        disabled={disabled}
        onValueChange={onValueChange}
        accessibilityLabel={title}
      />
    </View>
  );
}

function CheckRow({
  title,
  subtitle,
  ready,
  readyLabel,
  pendingLabel,
  onPress,
}: {
  title: string;
  subtitle: string;
  ready: boolean;
  readyLabel: string;
  pendingLabel: string;
  onPress: () => void;
}) {
  const palette = usePalette();
  return (
    <ScalePressable
      onPress={() => {
        hapticSelection();
        onPress();
      }}
      pressedScale={0.98}
      style={styles.checkRow}
    >
      <View style={styles.checkInfo}>
        <Text style={[styles.checkTitle, { color: palette.label }]}>{title}</Text>
        <Text style={[styles.checkSubtitle, { color: palette.labelSecondary }]}>{subtitle}</Text>
      </View>
      <View
        style={[
          styles.statusBadge,
          { backgroundColor: ready ? palette.successSoft : palette.warningSoft },
        ]}
      >
        <MaterialCommunityIcons
          name={ready ? 'check-circle-outline' : 'alert-circle-outline'}
          size={13}
          color={ready ? palette.success : palette.warning}
        />
        <Text
          style={[styles.statusBadgeText, { color: ready ? palette.success : palette.warning }]}
          numberOfLines={1}
        >
          {ready ? readyLabel : pendingLabel}
        </Text>
      </View>
      <MaterialCommunityIcons name="chevron-right" size={18} color={palette.labelSecondary} />
    </ScalePressable>
  );
}

const POLL_OPTIONS: Array<{ key: string; sec: 60 | 120 | 300; label: string }> = [
  { key: '60', sec: 60, label: '60秒' },
  { key: '120', sec: 120, label: '2分钟' },
  { key: '300', sec: 300, label: '5分钟' },
];

const LIVE_SCOPE_OPTIONS: Array<{ key: LivePushScope; label: string }> = [
  { key: 'followed', label: '全部关注' },
  { key: 'watched', label: '已选成员' },
  { key: 'all', label: '全团直播' },
];

export default function RealtimeNotifyScreen() {
  const navigation = useNavigation<NavProp>();
  const palette = usePalette();
  const { t } = useI18n();
  const bottomInset = useDockInset(28, false, 'RealtimeNotifyScreen');
  const kbHeight = useKeyboardHeight(true);
  const insets = useSafeAreaInsets();
  const headerOffset = getScreenHeaderOffset(insets.top);
  const settings = useSettingsStore(
    useShallow((s) => ({
      p48Token: s.settings.p48Token,
      yaya_realtime_push_enabled: s.settings.yaya_realtime_push_enabled,
      yaya_realtime_push_flip: s.settings.yaya_realtime_push_flip,
      yaya_realtime_push_pm: s.settings.yaya_realtime_push_pm,
      yaya_realtime_push_live: s.settings.yaya_realtime_push_live,
      yaya_realtime_push_live_scope: s.settings.yaya_realtime_push_live_scope,
      yaya_realtime_push_flip_interval_sec: s.settings.yaya_realtime_push_flip_interval_sec,
      yaya_realtime_push_flip_pending_only: s.settings.yaya_realtime_push_flip_pending_only,
      yaya_realtime_push_room: s.settings.yaya_realtime_push_room,
      yaya_realtime_push_include_guest_idols: s.settings.yaya_realtime_push_include_guest_idols,
      yaya_realtime_push_room_scopes: s.settings.yaya_realtime_push_room_scopes,
      yaya_realtime_push_boot_autostart: s.settings.yaya_realtime_push_boot_autostart,
      yaya_realtime_push_quiet_hours: s.settings.yaya_realtime_push_quiet_hours,
      yaya_exclude_from_recents: s.settings.yaya_exclude_from_recents,
      yaya_realtime_push_room_ids: s.settings.yaya_realtime_push_room_ids,
      yaya_realtime_push_group_ids: s.settings.yaya_realtime_push_group_ids,
    })),
  );
  const setSettings = useSettingsStore((s) => s.setSettings);
  const showToast = useUiStore((s) => s.showToast);
  const members = useMemberStore((s) => s.members);
  const roomGroups = useRoomGroupsStore((s) => s.groups);

  const [diag, setDiag] = useState<PushDiagnostics | null>(null);
  const [status, setStatus] = useState<PushRuntimeStatus | null>(null);
  const [checkingFlip, setCheckingFlip] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [batteryBusy, setBatteryBusy] = useState(false);
  const [memberSearch, setMemberSearch] = useState('');
  const [membersExpanded, setMembersExpanded] = useState(false);
  const [followedIds, setFollowedIds] = useState<Set<string>>(() =>
    peekFollowedIdsShared(useSettingsStore.getState().settings.p48Token),
  );

  const isAndroid = Platform.OS === 'android';
  const isNativeReady = isAndroid && isPushNotifyAvailable;
  const masterEnabled = Boolean(settings.yaya_realtime_push_enabled);
  const [disclaimerExpanded, setDisclaimerExpanded] = useState(!masterEnabled);
  const [isScreenFocused, setIsScreenFocused] = useState(true);
  const [isAppActive, setIsAppActive] = useState(
    () => !AppState.currentState || AppState.currentState === 'active',
  );
  const autoRevivedRef = useRef(false);
  const flipEnabled = settings.yaya_realtime_push_flip !== false;
  const pmEnabled = settings.yaya_realtime_push_pm !== false;
  const liveEnabled = Boolean(settings.yaya_realtime_push_live);
  const liveScope = normalizeLivePushScope(settings.yaya_realtime_push_live_scope);
  const flipIntervalSec = normalizeFlipPollIntervalSec(
    settings.yaya_realtime_push_flip_interval_sec,
  );
  const flipPendingOnly = settings.yaya_realtime_push_flip_pending_only !== false;
  const roomEnabled = Boolean(settings.yaya_realtime_push_room);
  const hasAnyFeature = flipEnabled || pmEnabled || roomEnabled || liveEnabled;
  const includeGuestIdols = Boolean(settings.yaya_realtime_push_include_guest_idols);
  const roomScopes = useMemo(
    () =>
      settings.yaya_realtime_push_room_scopes &&
      typeof settings.yaya_realtime_push_room_scopes === 'object'
        ? settings.yaya_realtime_push_room_scopes
        : {},
    [settings.yaya_realtime_push_room_scopes],
  );
  const bootAutostart = Boolean(settings.yaya_realtime_push_boot_autostart);
  const quietHours = Boolean(settings.yaya_realtime_push_quiet_hours);
  const excludeFromRecents = Boolean(settings.yaya_exclude_from_recents);
  const selectedRoomIds = useMemo(
    () =>
      Array.isArray(settings.yaya_realtime_push_room_ids)
        ? settings.yaya_realtime_push_room_ids
        : [],
    [settings.yaya_realtime_push_room_ids],
  );
  const selectedGroupIds = useMemo(
    () =>
      Array.isArray(settings.yaya_realtime_push_group_ids)
        ? settings.yaya_realtime_push_group_ids
        : [],
    [settings.yaya_realtime_push_group_ids],
  );

  const selectedRoomIdSet = useMemo(() => new Set(selectedRoomIds), [selectedRoomIds]);
  const selectedGroupIdSet = useMemo(() => new Set(selectedGroupIds), [selectedGroupIds]);

  const resolvedWatchedRooms = useMemo(
    () =>
      resolveWatchedPushRooms(members, roomGroups, selectedRoomIds, selectedGroupIds, roomScopes),
    [members, roomGroups, selectedRoomIds, selectedGroupIds, roomScopes],
  );

  const groupCoveredMemberIds = useMemo(() => {
    const out: string[] = [];
    for (const grp of roomGroups) {
      if (!selectedGroupIdSet.has(grp.id)) continue;
      for (const mid of grp.memberIds) {
        if (mid) out.push(mid);
      }
    }
    return out;
  }, [roomGroups, selectedGroupIdSet]);

  const refreshDiagnostics = useCallback(
    async (opts?: { allowAutoRevive?: boolean }) => {
      if (!isNativeReady) return;
      const next = await getPushDiagnostics();
      if (next) {
        setDiag(next);
        setStatus(next);
        const curSettings = useSettingsStore.getState().settings;
        const enabledNow = Boolean(curSettings.yaya_realtime_push_enabled);
        const roomEnabledNow = Boolean(curSettings.yaya_realtime_push_room);
        const includeGuestNow = Boolean(curSettings.yaya_realtime_push_include_guest_idols);
        const hasAnyFeatureNow =
          curSettings.yaya_realtime_push_flip !== false ||
          curSettings.yaya_realtime_push_pm !== false ||
          roomEnabledNow ||
          Boolean(curSettings.yaya_realtime_push_live);
        if (enabledNow && next.stoppedByNotification === true && !next.running) {
          const patch = { yaya_realtime_push_enabled: false };
          useSettingsStore.getState().setSettings(patch);
          await saveSettings(patch).catch(() => {});
        } else if (
          opts?.allowAutoRevive &&
          enabledNow &&
          hasAnyFeatureNow &&
          !next.running &&
          next.stoppedByNotification !== true &&
          !autoRevivedRef.current
        ) {
          autoRevivedRef.current = true;
          const revived = await syncRealtimePushService();
          if (revived) setStatus(revived);
          const refreshed = await getPushDiagnostics();
          if (refreshed) {
            setDiag(refreshed);
            setStatus(refreshed);
          }
        } else if (
          opts?.allowAutoRevive &&
          enabledNow &&
          roomEnabledNow &&
          next.running &&
          (next.watchedRoomCount ?? 0) > 0 &&
          (!next.globalFeedConnected || (includeGuestNow && !next.qchatConnected)) &&
          !autoRevivedRef.current
        ) {
          autoRevivedRef.current = true;
          const kicked = await reconnectPushChannels();
          if (kicked) {
            setStatus(kicked);
            setDiag((prev) => (prev ? { ...prev, ...kicked } : prev));
          }
        }
      }
    },
    [isNativeReady],
  );

  useEffect(() => {
    void useRoomGroupsStore.getState().hydrate();
  }, []);

  useEffect(() => {
    const token = String(settings.p48Token || '').trim();
    if (!token) {
      setFollowedIds(new Set());
      return undefined;
    }
    let alive = true;
    setFollowedIds(peekFollowedIdsShared(token));
    void hydrateFollowedIdsShared(token).then((res) => {
      if (
        alive &&
        String(useSettingsStore.getState().settings.p48Token || '').trim() === token &&
        res.ids.length > 0
      ) {
        setFollowedIds(new Set(res.ids));
      }
    });
    void fetchFollowedIdsShared(token)
      .then((ids) => {
        if (alive && String(useSettingsStore.getState().settings.p48Token || '').trim() === token) {
          setFollowedIds(new Set(ids));
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [settings.p48Token]);

  useFocusEffect(
    useCallback(() => {
      setIsScreenFocused(true);
      autoRevivedRef.current = false;
      void refreshDiagnostics({ allowAutoRevive: true });
      return () => {
        setIsScreenFocused(false);
      };
    }, [refreshDiagnostics]),
  );

  useEffect(() => {
    if (!isNativeReady) return undefined;
    const appSub = AppState.addEventListener('change', (state) => {
      setIsAppActive(state === 'active');
      if (state === 'active') void refreshDiagnostics();
    });
    const statusSub = onPushStatus((nextStatus) => {
      setStatus(nextStatus);
      setDiag((prev) => (prev ? { ...prev, ...nextStatus } : prev));
    });
    return () => {
      appSub.remove();
      statusSub();
    };
  }, [isNativeReady, refreshDiagnostics]);

  const commitPatch = useCallback(
    async (patch: Record<string, any>, opts?: { skipSync?: boolean; silent?: boolean }) => {
      const current = useSettingsStore.getState().settings;
      const previous: Record<string, any> = {};
      for (const k of Object.keys(patch)) {
        previous[k] = (current as any)[k];
      }
      setSettings(patch);
      try {
        await saveSettings(patch);
        if (!opts?.skipSync && isNativeReady) {
          setSyncing(true);
          const nextStatus = await syncRealtimePushService();
          if (nextStatus) setStatus(nextStatus);
          await refreshDiagnostics();
        }
        if (!opts?.silent) {
          showToast(t('设置已保存'));
        }
        return true;
      } catch (err: any) {
        const latest = useSettingsStore.getState().settings as Record<string, any>;
        const rollback: Record<string, any> = {};
        for (const k of Object.keys(patch)) {
          if (latest[k] === patch[k]) {
            rollback[k] = previous[k];
          }
        }
        if (Object.keys(rollback).length > 0) {
          setSettings(rollback);
        }
        showToast(t('保存失败：{msg}', { msg: err?.message || String(err) }));
        return false;
      } finally {
        setSyncing(false);
      }
    },
    [isNativeReady, refreshDiagnostics, setSettings, showToast, t],
  );

  const handleToggleMaster = useCallback(
    async (next: boolean) => {
      if (!isNativeReady) {
        showToast(t('当前版本不包含原生后台提醒模块，请更新完整安装包'));
        return;
      }
      if (next && !String(settings.p48Token || '').trim()) {
        showToast(t('请先登录口袋48账号后再开启'));
        return;
      }
      if (next) {
        const granted = await ensureNotificationPermission();
        if (!granted) {
          showToast(t('未获得通知权限，请在系统设置中开启通知'));
        }
      }
      const ok = await commitPatch(
        { yaya_realtime_push_enabled: next },
        next && !hasAnyFeature ? { silent: true } : undefined,
      );
      if (ok && next && !hasAnyFeature) {
        showToast(t('总开关已开启，请勾选私信、翻牌、直播开播或房间提醒'));
      }
    },
    [commitPatch, hasAnyFeature, isNativeReady, settings.p48Token, showToast, t],
  );

  const handleToggleGroup = useCallback(
    (groupId: string) => {
      const next = selectedGroupIdSet.has(groupId)
        ? selectedGroupIds.filter((id) => id !== groupId)
        : [...selectedGroupIds, groupId];
      void commitPatch({ yaya_realtime_push_group_ids: next }, { silent: true });
    },
    [commitPatch, selectedGroupIdSet, selectedGroupIds],
  );

  const handleToggleMember = useCallback(
    (member: Member) => {
      const canonical = canonicalMemberGroupId(undefined, member);
      if (!canonical) return;
      const aliasSet = new Set(collectMemberCandidateIds(canonical, member));
      const rawLatest = useSettingsStore.getState().settings.yaya_realtime_push_room_ids;
      const latestIds = Array.isArray(rawLatest) ? rawLatest : selectedRoomIds;
      const exists = latestIds.some((id) => aliasSet.has(String(id || '').trim()));
      const cleaned = latestIds.filter((id) => !aliasSet.has(String(id || '').trim()));
      const next = exists ? cleaned : [...cleaned, canonical];
      void commitPatch({ yaya_realtime_push_room_ids: next }, { silent: true });
    },
    [commitPatch, selectedRoomIds],
  );

  const handleToggleMemberScope = useCallback(
    (member: Member, canonicalId: string, which: 'big' | 'small') => {
      const cur = resolveMemberRoomPushScope(member, roomScopes);
      const nextBig = which === 'big' ? !cur.notifyBigRoom : cur.notifyBigRoom;
      const nextSmall = which === 'small' ? !cur.notifySmallRoom : cur.notifySmallRoom;
      if (!nextBig && !nextSmall) {
        showToast(t('至少保留大房间或小房间之一，如需关闭提醒请取消勾选该成员'));
        return;
      }
      const nextScopes: Record<string, MemberRoomPushScope> = { ...roomScopes };
      for (const aliasId of collectMemberCandidateIds(undefined, member)) {
        if (aliasId && aliasId !== canonicalId) {
          delete nextScopes[aliasId];
        }
      }
      if (nextBig && nextSmall) {
        delete nextScopes[canonicalId];
      } else {
        nextScopes[canonicalId] = { big: nextBig, small: nextSmall };
      }
      void commitPatch({ yaya_realtime_push_room_scopes: nextScopes }, { silent: true });
    },
    [commitPatch, roomScopes, showToast, t],
  );

  const handleSelectPinnedRooms = useCallback(async () => {
    try {
      const raw = await AsyncStorage.getItem('yaya_pinned_rooms');
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      const pinnedIds = Array.isArray(parsed)
        ? parsed.map((id) => String(id || '').trim()).filter(Boolean)
        : [];
      if (!pinnedIds.length) {
        showToast(t('暂无置顶房间，可先在「房间」页长按成员置顶'));
        return;
      }
      const nextSet = new Set(selectedRoomIds);
      let addedCount = 0;
      let matchedCount = 0;
      for (const m of members) {
        if (!m || !isValidServerId(m.serverId)) continue;
        if (!memberMatchesGroupIds(pinnedIds, undefined, m)) continue;
        matchedCount += 1;
        const canonicalId = canonicalMemberGroupId(undefined, m);
        if (!canonicalId || nextSet.has(canonicalId)) continue;
        nextSet.add(canonicalId);
        addedCount += 1;
      }
      if (matchedCount === 0) {
        showToast(t('未匹配到可提醒的置顶成员房间'));
        return;
      }
      if (addedCount === 0) {
        showToast(t('全部 {count} 个置顶房间已在列表中', { count: matchedCount }));
        return;
      }
      const ok = await commitPatch(
        { yaya_realtime_push_room_ids: Array.from(nextSet) },
        { silent: true },
      );
      if (ok) {
        showToast(t('已一键勾选 {count} 个置顶房间', { count: addedCount }));
      }
    } catch {
      showToast(t('读取置顶房间失败'));
    }
  }, [commitPatch, members, selectedRoomIds, showToast, t]);

  const handleClearSelectedRooms = useCallback(() => {
    if (!selectedRoomIds.length && !selectedGroupIds.length) {
      showToast(t('当前没有已选提醒房间'));
      return;
    }
    void commitPatch(
      { yaya_realtime_push_room_ids: [], yaya_realtime_push_group_ids: [] },
      { silent: true },
    ).then((ok) => {
      if (ok) showToast(t('已清空全部已选提醒房间'));
    });
  }, [commitPatch, selectedGroupIds.length, selectedRoomIds.length, showToast, t]);

  const handleReconnectChannels = useCallback(async () => {
    if (!isNativeReady) return;
    if (!masterEnabled) {
      showToast(t('请先开启上方实时消息提醒总开关'));
      return;
    }
    const next = await reconnectPushChannels();
    if (next) {
      setStatus(next);
      setDiag((prev) => (prev ? { ...prev, ...next } : prev));
      showToast(t('已触发通道重连'));
    } else {
      await syncRealtimePushService();
      await refreshDiagnostics();
      showToast(t('已重新同步通道配置'));
    }
  }, [isNativeReady, masterEnabled, refreshDiagnostics, showToast, t]);

  const handleCheckFlipNow = useCallback(async () => {
    if (checkingFlip || !isNativeReady) return;
    setCheckingFlip(true);
    try {
      const res = await triggerFlipCheckNow();
      if (res.skipped && !res.liveChecked && !res.pmChecked) {
        showToast(res.error || t('正在检查中，请稍候'));
      } else if (res.ok || res.liveChecked || res.pmChecked) {
        const parts: string[] = [];
        if (flipEnabled && !res.skipped) {
          parts.push(
            !res.ok && res.error
              ? t('翻牌异常：{msg}', { msg: res.error })
              : t('待回复翻牌 {count}', { count: res.pendingCount }),
          );
        } else if (res.ok && !res.skipped && !res.liveChecked && !res.pmChecked) {
          parts.push(t('待回复翻牌 {count}', { count: res.pendingCount }));
        }
        if (res.pmChecked || res.pmError || (pmEnabled && res.pmChecked !== false && res.ok)) {
          parts.push(
            res.pmError
              ? t('私信异常：{msg}', { msg: res.pmError })
              : t('未读私信 {count}', { count: res.unreadPmCount ?? 0 }),
          );
        }
        if (res.liveChecked) {
          parts.push(
            res.liveError
              ? t('直播异常：{msg}', { msg: res.liveError })
              : t('在播 {count}', { count: res.ongoingLiveCount ?? 0 }),
          );
        }
        showToast(
          parts.length > 0
            ? t('检查完成 · {details}', { details: parts.join(' · ') })
            : t('检查完成'),
        );
      } else {
        showToast(t('检查失败：{msg}', { msg: res.error || t('未知错误') }));
      }
      await refreshDiagnostics();
    } finally {
      setCheckingFlip(false);
    }
  }, [checkingFlip, flipEnabled, isNativeReady, pmEnabled, refreshDiagnostics, showToast, t]);

  const handleSendTest = useCallback(async () => {
    if (sendingTest || !isNativeReady) return;
    setSendingTest(true);
    try {
      const granted = await ensureNotificationPermission();
      if (!granted) {
        showToast(t('请先允许系统通知权限后再发送测试'));
        return;
      }
      const ok = await sendTestPushNotification();
      showToast(ok ? t('测试通知已发送，请查看顶部横幅与提示音') : t('发送测试通知失败'));
    } finally {
      setSendingTest(false);
    }
  }, [isNativeReady, sendingTest, showToast, t]);

  const handleNotifPermissionPress = useCallback(async () => {
    if (!isNativeReady) return;
    if (diag && !diag.postNotificationsGranted && diag.sdkInt >= 33) {
      const granted = await ensureNotificationPermission();
      await refreshDiagnostics();
      if (granted) {
        showToast(t('已获得通知权限'));
        return;
      }
    }
    const ok = await openPushNotificationSettings(null);
    if (!ok) showToast(t('无法打开系统通知设置'));
  }, [diag, isNativeReady, refreshDiagnostics, showToast, t]);

  const handleBatteryPress = useCallback(async () => {
    if (!isNativeReady || batteryBusy) return;
    setBatteryBusy(true);
    try {
      if (diag?.ignoringBatteryOptimizations) {
        const ok = await openOemBatterySettings();
        if (!ok) showToast(t('已加入电池白名单'));
        return;
      }
      const result = await requestBatteryWhitelist();
      if (result === 'already_ignored') {
        showToast(t('已加入电池白名单'));
        await refreshDiagnostics();
      } else if (result === 'prompted') {
        showToast(t('请在系统弹窗中点击允许'));
      } else {
        const ok = await openOemBatterySettings();
        if (!ok) showToast(t('无法打开电池设置，请手动前往应用设置开启'));
      }
    } finally {
      setBatteryBusy(false);
    }
  }, [
    batteryBusy,
    diag?.ignoringBatteryOptimizations,
    isNativeReady,
    refreshDiagnostics,
    showToast,
    t,
  ]);

  const groupCoveredIdSet = useMemo(() => {
    const set = new Set<string>();
    for (const id of groupCoveredMemberIds) {
      const clean = String(id || '').trim();
      if (clean) set.add(clean);
    }
    return set;
  }, [groupCoveredMemberIds]);

  const memberCatalog = useMemo(() => {
    const seen = new Set<string>();
    const rows: Array<{
      member: Member;
      canonicalId: string;
      candidateIds: string[];
      searchText: string;
      sortKey: string;
    }> = [];
    for (const m of members) {
      if (!m || !isValidServerId(m.serverId)) continue;
      const canonicalId = canonicalMemberGroupId(undefined, m);
      if (!canonicalId || seen.has(canonicalId)) continue;
      seen.add(canonicalId);
      const rawPinyin = String(m.pinyin || '')
        .trim()
        .toLowerCase();
      const rawName = String(m.ownerName || '')
        .trim()
        .toLowerCase();
      rows.push({
        member: m,
        canonicalId,
        candidateIds: collectMemberCandidateIds(canonicalId, m),
        searchText: memberSearchText(m),
        sortKey: rawPinyin || rawName || canonicalId,
      });
    }
    rows.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
    return rows;
  }, [members]);

  const candidateMembers = useMemo(() => {
    const kw = memberSearch.trim().toLowerCase();
    type CandidateEntry = {
      member: Member;
      canonicalId: string;
      isFollowed: boolean;
      selected: boolean;
      coveredByGroup: boolean;
    };
    const selectedBucket: CandidateEntry[] = [];
    const coveredBucket: CandidateEntry[] = [];
    const followedBucket: CandidateEntry[] = [];
    const otherBucket: CandidateEntry[] = [];

    for (const entry of memberCatalog) {
      const isFollowed =
        followedIds.size > 0 && entry.candidateIds.some((id) => followedIds.has(id));
      const selected =
        selectedRoomIdSet.size > 0 && entry.candidateIds.some((id) => selectedRoomIdSet.has(id));
      const coveredByGroup =
        groupCoveredIdSet.size > 0 && entry.candidateIds.some((id) => groupCoveredIdSet.has(id));

      // 仅展示在团成员（已手动勾选的保留以便用户取消）
      if (!selected && !isRoomMember(entry.member)) continue;

      if (kw) {
        if (!entry.searchText.includes(kw)) continue;
      } else if (!membersExpanded && !isFollowed && !selected && !coveredByGroup) {
        continue;
      }

      const item: CandidateEntry = {
        member: entry.member,
        canonicalId: entry.canonicalId,
        isFollowed,
        selected,
        coveredByGroup,
      };
      if (selected) selectedBucket.push(item);
      else if (coveredByGroup) coveredBucket.push(item);
      else if (isFollowed) followedBucket.push(item);
      else otherBucket.push(item);
    }

    const list = [...selectedBucket, ...coveredBucket, ...followedBucket, ...otherBucket];
    return kw ? list.slice(0, 60) : membersExpanded ? list.slice(0, 120) : list;
  }, [
    memberCatalog,
    memberSearch,
    followedIds,
    selectedRoomIdSet,
    groupCoveredIdSet,
    membersExpanded,
  ]);

  const runtime = status ?? diag;
  const serviceRunning = Boolean(runtime?.running);
  const globalFeedConnected = Boolean(runtime?.globalFeedConnected);
  const globalFeedState = String(runtime?.globalFeedState || '').trim();
  const globalFeedDetail = String(runtime?.globalFeedDetail || '').trim();
  const qchatConnected = Boolean(runtime?.qchatConnected);
  const qchatState = String(runtime?.qchatState || '').trim();
  const qchatDetail = String(runtime?.qchatDetail || '').trim();
  const nimDetail = String(runtime?.nimDetail || '').trim();
  const qchatConnecting =
    !qchatConnected && (qchatState === 'connecting' || qchatState === 'reconnecting');
  const globalFeedConnecting =
    !globalFeedConnected &&
    (globalFeedState === 'connecting' || globalFeedState === 'reconnecting');
  const qchatErrorDetail = !qchatConnected ? qchatDetail || nimDetail : '';
  const lastFlipCheckAt = Number(runtime?.lastFlipCheckAt) || 0;
  const lastFlipError = String(runtime?.lastFlipError || '').trim();
  const lastPmCheckAt = Number(runtime?.lastPmCheckAt) || 0;
  const lastPmError = String(runtime?.lastPmError || '').trim();
  const unreadPmCount = runtime?.unreadPmCount;
  const lastLiveCheckAt = Number(runtime?.lastLiveCheckAt) || 0;
  const lastLiveError = String(runtime?.lastLiveError || '').trim();
  const ongoingLiveCount = runtime?.ongoingLiveCount;
  const lastReviveAt = Number(runtime?.lastReviveAt) || 0;
  const keepAliveGuarded = Boolean(runtime?.keepAliveGuarded);
  const latestCheckAt = Math.max(lastFlipCheckAt, lastPmCheckAt, lastLiveCheckAt);
  const notifReady = Boolean(diag && diag.notificationsEnabled && diag.postNotificationsGranted);
  const flipChannelReady = Boolean(diag && diag.flipChannelImportance >= 4);
  const roomChannelReady = Boolean(diag && diag.roomChannelImportance >= 4);
  const pmChannelReady = Boolean(diag && (diag.pmChannelImportance ?? 0) >= 4);
  const liveChannelReady = Boolean(diag && (diag.liveChannelImportance ?? 0) >= 4);
  const batteryReady = Boolean(diag && diag.ignoringBatteryOptimizations);
  const brandLabel = diag?.brandLabel || t('本机');
  const pollSegmentOptions = useMemo(
    () => POLL_OPTIONS.map((o) => ({ key: o.key, label: t(o.label) })),
    [t],
  );
  const liveScopeSegmentOptions = useMemo(
    () => LIVE_SCOPE_OPTIONS.map((o) => ({ key: o.key, label: t(o.label) })),
    [t],
  );

  const groupCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const grp of roomGroups) {
      if (!grp.memberIds.length) {
        map.set(grp.id, 0);
        continue;
      }
      const count = resolveWatchedPushRooms(members, roomGroups, [], [grp.id]).length;
      map.set(grp.id, count);
    }
    return map;
  }, [members, roomGroups]);

  return (
    <View style={[styles.container, { backgroundColor: getPageBackground() }]}>
      <ScreenHeader floating title={t('消息提醒与后台')} onBack={() => navigation.goBack()} />
      <ScrollView
        style={styles.flex1}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: headerOffset + 4,
            paddingBottom: kbHeight > 0 ? Math.max(bottomInset, kbHeight + 24) : bottomInset,
          },
        ]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
      >
        <GlassSurface
          radius={22}
          role="card"
          frostedOnly
          style={[
            styles.disclaimerCard,
            {
              backgroundColor: palette.warningSoft,
              borderColor: palette.warning,
            },
          ]}
        >
          <ScalePressable
            activeOpacity={0.75}
            onPress={() => {
              hapticSelection();
              setDisclaimerExpanded((v) => !v);
            }}
            style={[
              styles.disclaimerHeader,
              disclaimerExpanded ? styles.disclaimerHeaderOpen : null,
            ]}
            accessibilityRole="button"
            accessibilityState={{ expanded: disclaimerExpanded }}
            accessibilityLabel={t('实验性功能 · 使用与免责说明')}
          >
            <MaterialCommunityIcons name="alert-outline" size={18} color={palette.warning} />
            <Text style={[styles.disclaimerTitle, { color: palette.label }]}>
              {t('实验性功能 · 使用与免责说明')}
            </Text>
            <MaterialCommunityIcons
              name={disclaimerExpanded ? 'chevron-up' : 'chevron-down'}
              size={18}
              color={palette.labelSecondary}
            />
          </ScalePressable>
          {disclaimerExpanded ? (
            <SpringDisclosure>
              {isAndroid ? (
                <View style={styles.disclaimerList}>
                  <Text style={[styles.disclaimerText, { color: palette.labelSecondary }]}>
                    •{' '}
                    <Text style={[styles.boldText, { color: palette.label }]}>{t('房间提醒')}</Text>
                    {t('：只推所选成员本人发言（大/小房间默认全开，可单独关），耗电较低。')}
                  </Text>
                  <Text style={[styles.disclaimerText, { color: palette.labelSecondary }]}>
                    •{' '}
                    <Text style={[styles.boldText, { color: palette.label }]}>
                      {t('直播开播提醒')}
                    </Text>
                    {t('：按上方定时检查频率检测成员开播（视频或电台直播），点击通知直达直播间。')}
                  </Text>
                  <Text style={[styles.disclaimerText, { color: palette.labelSecondary }]}>
                    •{' '}
                    <Text style={[styles.boldText, { color: palette.label }]}>
                      {t('翻牌与私信提醒（较耗电）')}
                    </Text>
                    {t(
                      '：需在后台定时检查翻牌回复与新私信（含私密翻牌私信）；仅开启翻牌时建议保持「仅在有待回复翻牌时检查翻牌」。',
                    )}
                  </Text>
                  <Text style={[styles.disclaimerText, { color: palette.labelSecondary }]}>
                    •{' '}
                    <Text style={[styles.boldText, { color: palette.label }]}>{t('免责声明')}</Text>
                    {t('：受手机杀后台与网络波动影响，')}
                    <Text style={[styles.boldText, { color: palette.label }]}>
                      {t('不保证 100% 必达，可能延迟或漏推')}
                    </Text>
                    {t('，请勿用于重要事项，耗电与漏推风险需自行承担。')}
                  </Text>
                </View>
              ) : (
                <Text style={[styles.disclaimerText, { color: palette.labelSecondary }]}>
                  {t(
                    '受苹果系统后台限制，切到后台后无法持续接收提醒，本功能目前仅支持 Android 手机。',
                  )}
                </Text>
              )}
            </SpringDisclosure>
          ) : null}
        </GlassSurface>

        {isAndroid ? (
          <>
            {!isNativeReady ? (
              <GlassSurface radius={18} role="card" frostedOnly style={styles.unavailableBanner}>
                <MaterialCommunityIcons
                  name="information-outline"
                  size={16}
                  color={palette.warning}
                />
                <Text style={[styles.unavailableText, { color: palette.labelSecondary }]}>
                  {t('当前版本暂不支持后台提醒，请更新到最新 Android 安装包。')}
                </Text>
              </GlassSurface>
            ) : null}

            <Section title={t('总开关与运行状态')} icon="bell-ring-outline">
              <ToggleRow
                title={t('开启实时消息提醒（实验性）')}
                note={t('开启后将在后台持续接收私信、翻牌回复、直播开播与成员发言提醒')}
                value={masterEnabled}
                disabled={syncing}
                onValueChange={(v) => void handleToggleMaster(v)}
              />
              <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
              <ToggleRow
                title={t('夜间免打扰（00:00–08:00）')}
                note={t('免打扰时段内静默抑制私信、翻牌与房间提醒，避免凌晨打扰休息')}
                value={quietHours}
                onValueChange={(v) => void commitPatch({ yaya_realtime_push_quiet_hours: v })}
              />
              <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
              <View style={styles.innerPad}>
                <DynamicPill style={styles.pillsRow}>
                  <DynamicPill
                    style={[
                      styles.pill,
                      { backgroundColor: serviceRunning ? palette.successSoft : palette.fill2 },
                    ]}
                  >
                    {serviceRunning ? (
                      <PulseRingDot
                        color={palette.success}
                        size={6}
                        paused={!isScreenFocused || !isAppActive}
                      />
                    ) : (
                      <View style={[styles.pillDot, { backgroundColor: palette.labelTertiary }]} />
                    )}
                    <Text
                      style={[
                        styles.pillText,
                        { color: serviceRunning ? palette.success : palette.labelSecondary },
                      ]}
                    >
                      {serviceRunning ? t('服务运行中') : t('未运行')}
                    </Text>
                  </DynamicPill>

                  <ScalePressable
                    activeOpacity={globalFeedConnected ? 1 : 0.72}
                    disabled={globalFeedConnected}
                    onPress={() => {
                      hapticSelection();
                      void handleReconnectChannels();
                    }}
                  >
                    <DynamicPill
                      style={[
                        styles.pill,
                        {
                          backgroundColor: globalFeedConnected
                            ? palette.successSoft
                            : globalFeedConnecting
                              ? palette.warningSoft
                              : palette.fill2,
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.pillDot,
                          {
                            backgroundColor: globalFeedConnected
                              ? palette.success
                              : globalFeedConnecting
                                ? palette.warning
                                : palette.labelTertiary,
                          },
                        ]}
                      />
                      <Text
                        style={[
                          styles.pillText,
                          {
                            color: globalFeedConnected
                              ? palette.success
                              : globalFeedConnecting
                                ? palette.warning
                                : palette.labelSecondary,
                          },
                        ]}
                      >
                        {globalFeedConnected
                          ? t('房间通道已连')
                          : globalFeedConnecting
                            ? t('房间通道连接中')
                            : t('房间通道未连')}
                      </Text>
                    </DynamicPill>
                  </ScalePressable>

                  {includeGuestIdols ? (
                    <ScalePressable
                      activeOpacity={qchatConnected ? 1 : 0.72}
                      disabled={qchatConnected}
                      onPress={() => {
                        hapticSelection();
                        void handleReconnectChannels();
                      }}
                    >
                      <DynamicPill
                        style={[
                          styles.pill,
                          {
                            backgroundColor: qchatConnected
                              ? palette.successSoft
                              : qchatConnecting
                                ? palette.warningSoft
                                : palette.fill2,
                          },
                        ]}
                      >
                        <View
                          style={[
                            styles.pillDot,
                            {
                              backgroundColor: qchatConnected
                                ? palette.success
                                : qchatConnecting
                                  ? palette.warning
                                  : palette.labelTertiary,
                            },
                          ]}
                        />
                        <Text
                          style={[
                            styles.pillText,
                            {
                              color: qchatConnected
                                ? palette.success
                                : qchatConnecting
                                  ? palette.warning
                                  : palette.labelSecondary,
                            },
                          ]}
                        >
                          {qchatConnected
                            ? t('串门通道已连')
                            : qchatConnecting
                              ? t('串门通道连接中')
                              : t('串门通道未连')}
                        </Text>
                      </DynamicPill>
                    </ScalePressable>
                  ) : null}

                  {keepAliveGuarded ? (
                    <DynamicPill style={[styles.pill, { backgroundColor: palette.successSoft }]}>
                      <View style={[styles.pillDot, { backgroundColor: palette.success }]} />
                      <Text style={[styles.pillText, { color: palette.success }]}>
                        {t('防杀双守护已开')}
                      </Text>
                    </DynamicPill>
                  ) : null}

                  <DynamicPill style={[styles.pill, { backgroundColor: palette.tintSoft }]}>
                    <MaterialCommunityIcons name="account-voice" size={12} color={palette.tint} />
                    <Text style={[styles.pillText, { color: palette.tint }]}>
                      {t('监听 {count} 个房间', {
                        count: runtime?.watchedRoomCount ?? resolvedWatchedRooms.length,
                      })}
                    </Text>
                  </DynamicPill>
                </DynamicPill>

                <Text style={[styles.metaText, { color: palette.labelSecondary }]}>
                  {[
                    t('上次检查：{time}', { time: formatCheckTime(latestCheckAt, t('尚未检查')) }),
                    runtime?.pendingFlipCount != null
                      ? t('待回复翻牌 {count}', { count: runtime.pendingFlipCount })
                      : '',
                    unreadPmCount != null ? t('未读私信 {count}', { count: unreadPmCount }) : '',
                    liveEnabled && ongoingLiveCount != null
                      ? t('在播 {count}', { count: ongoingLiveCount })
                      : '',
                    lastReviveAt > 0
                      ? t('上次唤醒 {time}', { time: formatCheckTime(lastReviveAt, t('尚未检查')) })
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>

                {includeGuestIdols && roomEnabled && !qchatConnected && qchatErrorDetail ? (
                  <ScalePressable
                    activeOpacity={0.75}
                    onPress={() => {
                      hapticSelection();
                      void handleReconnectChannels();
                    }}
                    style={[styles.errorBox, { backgroundColor: palette.warningSoft }]}
                  >
                    <MaterialCommunityIcons
                      name="alert-circle-outline"
                      size={14}
                      color={palette.warning}
                    />
                    <Text style={[styles.errorText, { color: palette.warning }]}>
                      {t('串门通道异常：{msg}（点此重试）', { msg: qchatErrorDetail })}
                    </Text>
                  </ScalePressable>
                ) : null}

                {roomEnabled && !globalFeedConnected && globalFeedDetail ? (
                  <ScalePressable
                    activeOpacity={0.75}
                    onPress={() => {
                      hapticSelection();
                      void handleReconnectChannels();
                    }}
                    style={[styles.errorBox, { backgroundColor: palette.warningSoft }]}
                  >
                    <MaterialCommunityIcons
                      name="alert-circle-outline"
                      size={14}
                      color={palette.warning}
                    />
                    <Text style={[styles.errorText, { color: palette.warning }]}>
                      {t('房间通道异常：{msg}（点此重试）', { msg: globalFeedDetail })}
                    </Text>
                  </ScalePressable>
                ) : null}

                {lastFlipError ? (
                  <View style={[styles.errorBox, { backgroundColor: palette.dangerSoft }]}>
                    <MaterialCommunityIcons
                      name="alert-circle-outline"
                      size={14}
                      color={palette.danger}
                    />
                    <Text style={[styles.errorText, { color: palette.danger }]}>
                      {t('翻牌检查异常：{msg}', { msg: lastFlipError })}
                    </Text>
                  </View>
                ) : null}

                {lastPmError ? (
                  <View style={[styles.errorBox, { backgroundColor: palette.dangerSoft }]}>
                    <MaterialCommunityIcons
                      name="alert-circle-outline"
                      size={14}
                      color={palette.danger}
                    />
                    <Text style={[styles.errorText, { color: palette.danger }]}>
                      {t('私信检查异常：{msg}', { msg: lastPmError })}
                    </Text>
                  </View>
                ) : null}

                {lastLiveError ? (
                  <View style={[styles.errorBox, { backgroundColor: palette.dangerSoft }]}>
                    <MaterialCommunityIcons
                      name="alert-circle-outline"
                      size={14}
                      color={palette.danger}
                    />
                    <Text style={[styles.errorText, { color: palette.danger }]}>
                      {t('直播检查异常：{msg}', { msg: lastLiveError })}
                    </Text>
                  </View>
                ) : null}
              </View>
            </Section>

            <View style={!masterEnabled ? styles.dimSection : null}>
              <Section title={t('翻牌与私信提醒')} icon="cards-outline">
                <ToggleRow
                  title={t('翻牌回复提醒')}
                  note={t('成员回复你的翻牌后弹窗提醒')}
                  value={flipEnabled}
                  onValueChange={(v) => void commitPatch({ yaya_realtime_push_flip: v })}
                />
                <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
                <ToggleRow
                  title={t('新私信提醒')}
                  note={t(
                    '收到成员或好友新私信（含私密翻牌私信）时弹窗提醒，无待回复翻牌也会按下方频率检查',
                  )}
                  value={pmEnabled}
                  onValueChange={(v) => void commitPatch({ yaya_realtime_push_pm: v })}
                />
                <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
                <View style={styles.innerPad}>
                  <Text style={[styles.rowLabel, { color: palette.labelSecondary }]}>
                    {t('检查频率')}
                  </Text>
                  <GlassSegmented
                    options={pollSegmentOptions}
                    value={String(flipIntervalSec)}
                    onChange={(k) => {
                      const sec = Number(k);
                      void commitPatch({ yaya_realtime_push_flip_interval_sec: sec });
                    }}
                    height={34}
                    frostedOnly
                  />
                  <Text style={[styles.inlineNote, { color: palette.labelSecondary }]}>
                    {t('检查越勤越及时，但也越费电；推荐选择 2 分钟或 5 分钟。')}
                  </Text>
                </View>
                <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
                <ToggleRow
                  title={t('仅在有待回复翻牌时检查翻牌')}
                  note={t(
                    '无待回复翻牌时自动跳过翻牌接口以省电；开启「新私信提醒」时私信仍会按频率检查',
                  )}
                  value={flipPendingOnly}
                  onValueChange={(v) =>
                    void commitPatch({ yaya_realtime_push_flip_pending_only: v })
                  }
                />
                <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
                <View style={styles.actionRowWrap}>
                  <ScalePressable
                    onPress={() => {
                      hapticSelection();
                      void handleCheckFlipNow();
                    }}
                    disabled={checkingFlip || !isNativeReady}
                    pressedScale={0.96}
                    style={[
                      styles.actionBtn,
                      {
                        backgroundColor: palette.tintSoft,
                        borderColor: palette.tintBorder,
                        opacity: checkingFlip || !isNativeReady ? 0.55 : 1,
                      },
                    ]}
                  >
                    {checkingFlip ? (
                      <ActivityIndicator size="small" color={palette.tint} />
                    ) : (
                      <MaterialCommunityIcons name="refresh" size={15} color={palette.tint} />
                    )}
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.82}
                      style={[styles.actionBtnText, { color: palette.tint }]}
                    >
                      {checkingFlip ? t('检查中…') : t('立即检查私信、翻牌与直播')}
                    </Text>
                  </ScalePressable>
                </View>
              </Section>

              <Section title={t('直播开播提醒')} icon="video-outline">
                <ToggleRow
                  title={t('成员开播提醒')}
                  note={t('成员开启视频或电台直播时弹窗提醒，点击通知直达直播间')}
                  value={liveEnabled}
                  onValueChange={(v) => void commitPatch({ yaya_realtime_push_live: v })}
                />
                <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
                <View style={styles.innerPad}>
                  <Text style={[styles.rowLabel, { color: palette.labelSecondary }]}>
                    {t('提醒范围')}
                  </Text>
                  <GlassSegmentedScroll
                    options={liveScopeSegmentOptions}
                    value={liveScope}
                    onChange={(k) => {
                      const scope = normalizeLivePushScope(k);
                      void commitPatch({ yaya_realtime_push_live_scope: scope });
                    }}
                    height={34}
                    cellPaddingHorizontal={14}
                    frostedOnly
                  />
                  <SpringDisclosure key={liveScope}>
                    <Text style={[styles.inlineNote, { color: palette.labelSecondary }]}>
                      {liveScope === 'followed'
                        ? t(
                            '将提醒当前已关注的 {count} 位成员开播；检查频率与上方定时检查保持一致。',
                            {
                              count: followedIds.size,
                            },
                          )
                        : liveScope === 'watched'
                          ? t(
                              '复用下方「成员房间发言提醒」已勾选的 {count} 位成员（含自定义分组）；无需开启房间发言提醒也可单独生效。',
                              { count: resolvedWatchedRooms.length },
                            )
                          : t('全团任意成员开启直播均会弹窗提醒，晚间高峰时段通知可能较频繁。')}
                    </Text>
                  </SpringDisclosure>
                </View>
              </Section>

              <Section title={t('成员房间发言提醒（只推本人）')} icon="message-badge-outline">
                <ToggleRow
                  title={t('成员房间发言提醒')}
                  note={t(
                    '只推送成员本人发言，自动过滤粉丝消息与自己发言；当前打开该房间时不重复弹窗',
                  )}
                  value={roomEnabled}
                  onValueChange={(v) => void commitPatch({ yaya_realtime_push_room: v })}
                />
                <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
                <ToggleRow
                  title={t('接收其他成员串门发言')}
                  note={t('默认只推房主本人；开启后其他成员来串门说话也会提醒（会略微增加耗电）')}
                  value={includeGuestIdols}
                  onValueChange={(v) =>
                    void commitPatch({ yaya_realtime_push_include_guest_idols: v })
                  }
                />
                {includeGuestIdols && resolvedWatchedRooms.length > 15 ? (
                  <View style={[styles.warnBanner, { backgroundColor: palette.warningSoft }]}>
                    <MaterialCommunityIcons
                      name="battery-alert-variant-outline"
                      size={15}
                      color={palette.warning}
                    />
                    <Text style={[styles.warnBannerText, { color: palette.labelSecondary }]}>
                      {t(
                        '已选 {count} 个房间且开启了串门提醒，后台耗电会明显增加，建议只勾主推或关闭串门提醒。',
                        { count: resolvedWatchedRooms.length },
                      )}
                    </Text>
                  </View>
                ) : null}
                <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />

                <View style={styles.innerPad}>
                  <View style={styles.rowHeaderBetween}>
                    <Text style={[styles.rowLabel, { color: palette.labelSecondary }]}>
                      {t('按自定义分组一键勾选')}
                    </Text>
                    <Text style={[styles.countHint, { color: palette.tint }]}>
                      {t('共监听 {count} 个房间', { count: resolvedWatchedRooms.length })}
                    </Text>
                  </View>

                  {roomGroups.length > 0 ? (
                    <View style={styles.groupChipWrap}>
                      {roomGroups.map((grp) => {
                        const active = selectedGroupIdSet.has(grp.id);
                        const count = groupCounts.get(grp.id) ?? 0;
                        return (
                          <ScalePressable
                            key={grp.id}
                            onPress={() => {
                              hapticSelection();
                              handleToggleGroup(grp.id);
                            }}
                            pressedScale={0.96}
                            style={[
                              styles.groupChip,
                              {
                                backgroundColor: active ? palette.tintSoft : palette.fill2,
                                borderColor: active ? palette.tintBorder : palette.hairline,
                              },
                            ]}
                          >
                            <MaterialCommunityIcons
                              name={active ? 'check-circle' : 'folder-outline'}
                              size={14}
                              color={active ? palette.tint : palette.labelSecondary}
                            />
                            <Text
                              style={[
                                styles.groupChipText,
                                { color: active ? palette.tint : palette.label },
                              ]}
                              numberOfLines={1}
                            >
                              {grp.name} ({count})
                            </Text>
                          </ScalePressable>
                        );
                      })}
                    </View>
                  ) : (
                    <Text style={[styles.inlineNote, { color: palette.labelSecondary }]}>
                      {t('暂无自定义分组，可在「房间」页创建分组后回来一键勾选。')}
                    </Text>
                  )}
                </View>

                <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />

                <View style={styles.innerPad}>
                  <View style={styles.rowHeaderBetween}>
                    <Text style={[styles.rowLabel, { color: palette.labelSecondary }]}>
                      {t('按关注成员勾选')}
                    </Text>
                    <View style={styles.quickActionRow}>
                      <ScalePressable
                        onPress={() => {
                          hapticSelection();
                          void handleSelectPinnedRooms();
                        }}
                        pressedScale={0.95}
                        hitSlop={{ top: 5, bottom: 5, left: 4, right: 4 }}
                        style={[
                          styles.quickActionBtn,
                          { backgroundColor: palette.tintSoft, borderColor: palette.tintBorder },
                        ]}
                      >
                        <MaterialCommunityIcons name="pin-outline" size={12} color={palette.tint} />
                        <Text style={[styles.quickActionText, { color: palette.tint }]}>
                          {t('一键勾选置顶')}
                        </Text>
                      </ScalePressable>
                      <ScalePressable
                        onPress={() => {
                          hapticSelection();
                          handleClearSelectedRooms();
                        }}
                        pressedScale={0.95}
                        hitSlop={{ top: 5, bottom: 5, left: 4, right: 4 }}
                        style={[
                          styles.quickActionBtn,
                          { backgroundColor: palette.fill2, borderColor: palette.hairline },
                        ]}
                      >
                        <Text style={[styles.quickActionText, { color: palette.labelSecondary }]}>
                          {t('清空已选')}
                        </Text>
                      </ScalePressable>
                    </View>
                  </View>
                  <View
                    style={[
                      styles.searchBox,
                      { backgroundColor: palette.fill2, borderColor: palette.hairline },
                    ]}
                  >
                    <MaterialCommunityIcons
                      name="magnify"
                      size={16}
                      color={palette.labelTertiary}
                    />
                    <TextInput
                      value={memberSearch}
                      onChangeText={setMemberSearch}
                      placeholder={t('搜索成员名 / 队伍 / 拼音首字母')}
                      placeholderTextColor={palette.labelTertiary}
                      style={[styles.searchInput, { color: palette.label }]}
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                    {memberSearch ? (
                      <ScalePressable
                        onPress={() => {
                          hapticSelection();
                          setMemberSearch('');
                        }}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      >
                        <MaterialCommunityIcons
                          name="close-circle"
                          size={15}
                          color={palette.labelSecondary}
                        />
                      </ScalePressable>
                    ) : null}
                  </View>

                  <View style={styles.memberList}>
                    {candidateMembers.length === 0 ? (
                      <Text style={[styles.inlineNote, { color: palette.labelSecondary }]}>
                        {memberSearch.trim()
                          ? t('未找到匹配的成员房间')
                          : t('暂未读取到关注成员，可输入成员名搜索')}
                      </Text>
                    ) : (
                      candidateMembers.map(
                        ({ member, canonicalId, selected, coveredByGroup }, idx) => {
                          const isWatched = selected || coveredByGroup;
                          const scope = isWatched
                            ? resolveMemberRoomPushScope(member, roomScopes)
                            : null;
                          return (
                            <View
                              key={canonicalId}
                              style={[
                                styles.memberRow,
                                idx > 0
                                  ? {
                                      borderTopWidth: StyleSheet.hairlineWidth,
                                      borderTopColor: palette.innerStroke,
                                    }
                                  : null,
                              ]}
                            >
                              <ScalePressable
                                onPress={() => {
                                  hapticSelection();
                                  handleToggleMember(member);
                                }}
                                pressedScale={0.98}
                                style={styles.memberRowMain}
                              >
                                <View style={styles.memberInfo}>
                                  <Text
                                    style={[styles.memberName, { color: palette.label }]}
                                    numberOfLines={1}
                                  >
                                    {member.ownerName || canonicalId}
                                  </Text>
                                  <View style={styles.memberTags}>
                                    {member.team ? (
                                      <Text
                                        style={[
                                          styles.memberMeta,
                                          { color: palette.labelSecondary },
                                        ]}
                                      >
                                        {member.team}
                                      </Text>
                                    ) : null}
                                    {coveredByGroup ? (
                                      <View
                                        style={[
                                          styles.groupCoverBadge,
                                          { backgroundColor: palette.infoSoft },
                                        ]}
                                      >
                                        <Text
                                          style={[styles.groupCoverText, { color: palette.info }]}
                                        >
                                          {t('已由分组包含')}
                                        </Text>
                                      </View>
                                    ) : null}
                                  </View>
                                </View>
                              </ScalePressable>
                              {isWatched && scope ? (
                                <View style={styles.scopePillRow}>
                                  <ScalePressable
                                    onPress={() => {
                                      hapticSelection();
                                      handleToggleMemberScope(member, canonicalId, 'big');
                                    }}
                                    pressedScale={0.92}
                                    hitSlop={{ top: 6, bottom: 6, left: 3, right: 3 }}
                                    style={[
                                      styles.scopePill,
                                      {
                                        backgroundColor: scope.notifyBigRoom
                                          ? palette.tintSoft
                                          : palette.fill2,
                                        borderColor: scope.notifyBigRoom
                                          ? palette.tintBorder
                                          : palette.hairline,
                                      },
                                    ]}
                                    accessibilityLabel={t('{name} 大房间提醒', {
                                      name: member.ownerName || canonicalId,
                                    })}
                                  >
                                    <Text
                                      style={[
                                        styles.scopePillText,
                                        {
                                          color: scope.notifyBigRoom
                                            ? palette.tint
                                            : palette.labelSecondary,
                                        },
                                      ]}
                                    >
                                      {t('大')}
                                    </Text>
                                  </ScalePressable>
                                  <ScalePressable
                                    onPress={() => {
                                      hapticSelection();
                                      handleToggleMemberScope(member, canonicalId, 'small');
                                    }}
                                    pressedScale={0.92}
                                    hitSlop={{ top: 6, bottom: 6, left: 3, right: 3 }}
                                    style={[
                                      styles.scopePill,
                                      {
                                        backgroundColor: scope.notifySmallRoom
                                          ? palette.tintSoft
                                          : palette.fill2,
                                        borderColor: scope.notifySmallRoom
                                          ? palette.tintBorder
                                          : palette.hairline,
                                      },
                                    ]}
                                    accessibilityLabel={t('{name} 小房间提醒', {
                                      name: member.ownerName || canonicalId,
                                    })}
                                  >
                                    <Text
                                      style={[
                                        styles.scopePillText,
                                        {
                                          color: scope.notifySmallRoom
                                            ? palette.tint
                                            : palette.labelSecondary,
                                        },
                                      ]}
                                    >
                                      {t('小')}
                                    </Text>
                                  </ScalePressable>
                                </View>
                              ) : null}
                              <ScalePressable
                                onPress={() => {
                                  hapticSelection();
                                  handleToggleMember(member);
                                }}
                                hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                                activeOpacity={0.7}
                              >
                                <MaterialCommunityIcons
                                  name={
                                    selected || coveredByGroup
                                      ? 'checkbox-marked-circle'
                                      : 'checkbox-blank-circle-outline'
                                  }
                                  size={21}
                                  color={
                                    selected
                                      ? palette.tint
                                      : coveredByGroup
                                        ? palette.info
                                        : palette.labelTertiary
                                  }
                                />
                              </ScalePressable>
                            </View>
                          );
                        },
                      )
                    )}
                  </View>

                  {!memberSearch.trim() ? (
                    <ScalePressable
                      onPress={() => {
                        hapticSelection();
                        setMembersExpanded((prev) => !prev);
                      }}
                      hitSlop={{ top: 4, bottom: 4, left: 8, right: 8 }}
                      style={styles.expandBtn}
                      activeOpacity={0.7}
                    >
                      <Text style={[styles.expandBtnText, { color: palette.tint }]}>
                        {membersExpanded ? t('收起至关注与已选成员') : t('展开全部成员房间')}
                      </Text>
                    </ScalePressable>
                  ) : null}
                </View>
              </Section>
            </View>

            <Section title={t('后台存活与系统权限体检')} icon="shield-check-outline">
              <CheckRow
                title={t('系统通知权限')}
                subtitle={t('允许牙牙消息发送通知')}
                ready={notifReady}
                readyLabel={t('已就绪')}
                pendingLabel={t('待开启')}
                onPress={() => void handleNotifPermissionPress()}
              />
              <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
              <CheckRow
                title={t('翻牌回复横幅弹窗')}
                subtitle={t('点击打开渠道设置，请开启悬浮通知/横幅与提示音')}
                ready={flipChannelReady}
                readyLabel={t('已就绪')}
                pendingLabel={t('待开启')}
                onPress={() => void openPushNotificationSettings(PUSH_CHANNEL_FLIP)}
              />
              <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
              <CheckRow
                title={t('私信消息横幅弹窗')}
                subtitle={t('点击打开渠道设置，请开启悬浮通知/横幅与提示音')}
                ready={pmChannelReady}
                readyLabel={t('已就绪')}
                pendingLabel={t('待开启')}
                onPress={() => void openPushNotificationSettings(PUSH_CHANNEL_PM)}
              />
              <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
              <CheckRow
                title={t('成员开播横幅弹窗')}
                subtitle={t('点击打开渠道设置，请开启悬浮通知/横幅与提示音')}
                ready={liveChannelReady}
                readyLabel={t('已就绪')}
                pendingLabel={t('待开启')}
                onPress={() => void openPushNotificationSettings(PUSH_CHANNEL_LIVE)}
              />
              <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
              <CheckRow
                title={t('房间发言横幅弹窗')}
                subtitle={t('点击打开渠道设置，请开启悬浮通知/横幅与提示音')}
                ready={roomChannelReady}
                readyLabel={t('已就绪')}
                pendingLabel={t('待开启')}
                onPress={() => void openPushNotificationSettings(PUSH_CHANNEL_ROOM)}
              />
              <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
              <CheckRow
                title={t('电池优化白名单')}
                subtitle={t('防止手机锁屏省电后断开后台提醒')}
                ready={batteryReady}
                readyLabel={t('已就绪')}
                pendingLabel={t('待开启')}
                onPress={() => void handleBatteryPress()}
              />
              <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />

              <View style={styles.innerPad}>
                <Text style={[styles.checkTitle, { color: palette.label }]}>
                  {t('厂商自启动 / 后台运行设置（{brand}）', { brand: brandLabel })}
                </Text>
                <Text style={[styles.checkSubtitle, { color: palette.labelSecondary }]}>
                  {t(
                    '不同手机品牌需额外开启「自启动」并设为「无限制后台运行」，防止切后台被杀进程。',
                  )}
                </Text>
                <View style={styles.oemBtnRow}>
                  <ScalePressable
                    onPress={async () => {
                      hapticSelection();
                      const ok = await openOemAutostartSettings();
                      if (!ok) showToast(t('未能直达自启动设置，请在系统手机管家中手动开启'));
                    }}
                    disabled={!isNativeReady}
                    pressedScale={0.96}
                    style={[
                      styles.actionBtn,
                      {
                        backgroundColor: palette.fill2,
                        borderColor: palette.hairline,
                        opacity: !isNativeReady ? 0.55 : 1,
                      },
                    ]}
                  >
                    <MaterialCommunityIcons
                      name="rocket-launch-outline"
                      size={15}
                      color={palette.label}
                    />
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.82}
                      style={[styles.actionBtnText, { color: palette.label }]}
                    >
                      {t('打开自启动设置')}
                    </Text>
                  </ScalePressable>
                  <ScalePressable
                    onPress={async () => {
                      hapticSelection();
                      const ok = await openOemBatterySettings();
                      if (!ok) showToast(t('未能打开后台耗电设置'));
                    }}
                    disabled={!isNativeReady}
                    pressedScale={0.96}
                    style={[
                      styles.actionBtn,
                      {
                        backgroundColor: palette.fill2,
                        borderColor: palette.hairline,
                        opacity: !isNativeReady ? 0.55 : 1,
                      },
                    ]}
                  >
                    <MaterialCommunityIcons
                      name="battery-heart-outline"
                      size={15}
                      color={palette.label}
                    />
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.82}
                      style={[styles.actionBtnText, { color: palette.label }]}
                    >
                      {t('打开后台耗电设置')}
                    </Text>
                  </ScalePressable>
                </View>
                <Text style={[styles.inlineNote, { color: palette.labelSecondary }]}>
                  {t(
                    '提示：ColorOS / HyperOS / OriginOS 杀后台较严。小米/红米请设置「省电策略设为无限制 + 自启动 + 最近任务锁卡」；一加/OPPO 请「点上方“房间发言横幅弹窗”手动开启“横幅通知” + 耗电管理允许完全后台行为」。开启房间提醒后已自动内置 4 分钟防休眠心跳与 15 分钟系统持久化守护。',
                  )}
                </Text>
              </View>

              <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
              <ToggleRow
                title={t('开机自动恢复提醒')}
                note={t('重启手机后自动拉起实时监听服务')}
                value={bootAutostart}
                onValueChange={(v) => void commitPatch({ yaya_realtime_push_boot_autostart: v })}
              />
              <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
              <ScalePressable
                style={[styles.checkRow, { opacity: !isNativeReady ? 0.55 : 1 }]}
                disabled={!isNativeReady}
                onPress={async () => {
                  hapticSelection();
                  if (!(await openPushNotificationSettings(PUSH_CHANNEL_KEEPALIVE))) {
                    showToast(t('请在系统通知设置中找到「实时提醒保活服务」'));
                  }
                }}
              >
                <View style={styles.checkInfo}>
                  <Text style={[styles.checkTitle, { color: palette.label }]}>
                    {t('管理常驻通知')}
                  </Text>
                  <Text style={[styles.checkSubtitle, { color: palette.labelSecondary }]}>
                    {Platform.OS === 'android' && Number(Platform.Version) < 26
                      ? t('当前系统仅支持管理应用总通知，也可在通知栏点击「停止」关闭保活服务')
                      : t('只关闭「实时提醒保活服务」通知类别，保留其他消息提醒')}
                  </Text>
                </View>
                <MaterialCommunityIcons
                  name="chevron-right"
                  size={20}
                  color={palette.labelSecondary}
                />
              </ScalePressable>
              <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />
              <ToggleRow
                title={t('隐藏后台卡片')}
                note={t(
                  '在系统最近任务中隐藏本应用，避免清理后台时误划掉；返回请从桌面图标或通知栏进入',
                )}
                value={excludeFromRecents}
                onValueChange={(v) => {
                  void commitPatch(
                    { yaya_exclude_from_recents: v },
                    { skipSync: true, silent: true },
                  ).then(async (ok) => {
                    if (!ok) return;
                    await setExcludeFromRecents(v);
                    showToast(
                      v
                        ? t('已隐藏后台卡片，返回应用请从桌面图标或通知栏进入')
                        : t('已恢复在最近任务中显示'),
                    );
                  });
                }}
              />
              <View style={[styles.divider, { backgroundColor: palette.innerStroke }]} />

              <View style={styles.innerPad}>
                <Text style={[styles.checkTitle, { color: palette.label }]}>
                  {t('多任务卡片加锁提示')}
                </Text>
                <Text style={[styles.checkSubtitle, { color: palette.labelSecondary }]}>
                  {t(
                    '打开手机最近任务界面，下拉或长按「牙牙消息」卡片点击锁图标锁定后台，可防止一键清理时被强杀。',
                  )}
                </Text>
                <View style={styles.testBtnWrap}>
                  <ScalePressable
                    onPress={() => {
                      hapticSelection();
                      void handleSendTest();
                    }}
                    disabled={sendingTest || !isNativeReady}
                    pressedScale={0.96}
                    style={[
                      styles.actionBtn,
                      {
                        backgroundColor: palette.tintSoft,
                        borderColor: palette.tintBorder,
                        opacity: sendingTest || !isNativeReady ? 0.55 : 1,
                      },
                    ]}
                  >
                    <MaterialCommunityIcons
                      name="bell-check-outline"
                      size={15}
                      color={palette.tint}
                    />
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.82}
                      style={[styles.actionBtnText, { color: palette.tint }]}
                    >
                      {sendingTest ? t('发送中…') : t('发送测试弹窗')}
                    </Text>
                  </ScalePressable>
                </View>
              </View>
            </Section>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  container: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 4 },
  disclaimerCard: {
    padding: 15,
    borderWidth: StyleSheet.hairlineWidth,
    marginTop: 4,
  },
  disclaimerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  disclaimerHeaderOpen: {
    marginBottom: 8,
  },
  disclaimerTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 13.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  disclaimerList: { gap: 6 },
  disclaimerText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    lineHeight: 18,
  },
  boldText: { fontWeight: '700' },
  unavailableBanner: {
    marginTop: 12,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  unavailableText: {
    flex: 1,
    fontSize: 12,
    fontFamily: fontFamily.system,
    lineHeight: 17,
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginTop: 20,
    marginBottom: 8,
    paddingHorizontal: 4,
  },
  sectionIcon: {
    width: 20,
    height: 20,
    borderRadius: 7,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionTitle: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    letterSpacing: 0.3,
  },
  section: { overflow: 'hidden' },
  divider: { height: StyleSheet.hairlineWidth, marginHorizontal: 14 },
  innerPad: { padding: 16 },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  dimRow: { opacity: 0.6 },
  dimSection: { opacity: 0.6 },
  toggleInfo: { flex: 1, minWidth: 0 },
  toggleTitle: {
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    lineHeight: 20,
  },
  toggleNote: {
    marginTop: 3,
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    lineHeight: 16,
  },
  pillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    alignItems: 'center',
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  pillDot: { width: 6, height: 6, borderRadius: 3, borderCurve: 'continuous' },
  pillText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  metaText: {
    marginTop: 10,
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    lineHeight: 16,
  },
  errorBox: {
    marginTop: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  errorText: {
    flex: 1,
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    lineHeight: 16,
  },
  rowLabel: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    marginBottom: 8,
  },
  rowHeaderBetween: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  countHint: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    marginBottom: 8,
  },
  inlineNote: {
    marginTop: 8,
    fontSize: 11,
    fontFamily: fontFamily.system,
    lineHeight: 16,
  },
  actionRowWrap: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
  },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 38,
    maxWidth: '100%',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  actionBtnText: {
    flexShrink: 1,
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  groupChipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  groupChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: '100%',
  },
  groupChipText: {
    flexShrink: 1,
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    height: 38,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    fontFamily: fontFamily.system,
    paddingVertical: 0,
  },
  memberList: {
    marginTop: 8,
  },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 10,
  },
  memberRowMain: {
    flex: 1,
    minWidth: 0,
  },
  scopePillRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  scopePill: {
    minWidth: 32,
    height: 32,
    paddingHorizontal: 8,
    borderRadius: 10,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scopePillText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  quickActionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  quickActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 34,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  quickActionText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  warnBanner: {
    marginHorizontal: 16,
    marginBottom: 12,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 12,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
  },
  warnBannerText: {
    flex: 1,
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    lineHeight: 16.5,
  },
  memberInfo: { flex: 1, minWidth: 0 },
  memberName: {
    fontSize: 13.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  memberTags: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 2,
  },
  memberMeta: {
    fontSize: 11,
    fontFamily: fontFamily.system,
  },
  groupCoverBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
    borderCurve: 'continuous',
  },
  groupCoverText: {
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  expandBtn: {
    alignSelf: 'flex-start',
    minHeight: 40,
    justifyContent: 'center',
    paddingVertical: 6,
  },
  expandBtnText: {
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  checkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  checkInfo: { flex: 1, minWidth: 0 },
  checkTitle: {
    fontSize: 13.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    lineHeight: 19,
  },
  checkSubtitle: {
    marginTop: 2,
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    lineHeight: 16,
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  statusBadgeText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  oemBtnRow: {
    marginTop: 12,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  testBtnWrap: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
  },
});

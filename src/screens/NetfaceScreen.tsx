/**
 * 现场互动（口袋「云握手」netface）主页面：
 * 大厅活动/场次浏览、15秒叫号倒计时、设备自检与 ZEGO Express 3.25.0 1v1 音视频通话全链路。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusedBackHandler } from '../hooks/useFocusedBackHandler';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useIsFocused, useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import * as ScreenOrientation from 'expo-screen-orientation';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import ScreenHeader from '../components/ScreenHeader';
import { HeaderAction } from '../components/HeaderAction';
import { PerfFlatList } from '../components/PerfFlatList';
import { AppRefreshControl } from '../components/AppRefreshControl';
import { GlassSurface } from '../components/GlassSurface';
import { GlassSegmented } from '../components/GlassSegmented';
import { FadeInView, ScalePressable } from '../components/Motion';
import { hapticMedium } from '../utils/haptics';
import { EmptyState, ErrorState } from '../components/StateViews';
import { Skeleton } from '../components/Skeleton';
import { useDockInset } from '../hooks/useDockInset';
import { NetworkImage } from '../components/NetworkImage';
import { SearchBar } from '../components/SearchBar';
import { Pill } from '../components/Pill';
import { TEAM_COLORS } from '../constants';
import { pinyinInitials } from '../utils/members';
import { showDialog } from '../components/AppDialog';
import NetfaceDeviceModal from '../components/netface/NetfaceDeviceModal';
import NetfaceCallView from '../components/netface/NetfaceCallView';
import {
  NetfaceActivityModal,
  NetfaceEntryCallModal,
  NetfaceExperimentalModal,
  NetfaceHistoryModal,
  NetfaceRedeemModal,
  NetfaceReserveModal,
} from '../components/netface/NetfaceLobbyModals';
import pocketApi from '../api/pocket48';
import * as NetfaceRtcModule from '../native/NetfaceRtc';
import {
  createNetfaceEngine,
  destroyNetfaceEngine,
  enableNetfaceCamera,
  getNetfaceAudioOutputDiagnostics,
  getNetfaceAudioRoute,
  isNetfaceRtcAvailable,
  loginNetfaceRoom,
  logoutNetfaceRoom,
  muteNetfaceMicrophone,
  muteNetfaceRemoteAudio,
  onNetfaceAudioFirstFrame,
  onNetfaceAudioRouteChange,
  onNetfaceDeviceException,
  onNetfaceFirstFrame,
  onNetfacePlayerQuality,
  onNetfacePlayerState,
  onNetfacePublisherState,
  onNetfaceRemoteMicState,
  onNetfaceRoomState,
  onNetfaceRoomStreams,
  requestNetfacePermissions,
  setNetfaceKeepScreenOn,
  setNetfaceSpeakerRoute,
  startNetfacePlaying,
  startNetfacePreview,
  startNetfacePublishing,
  stopNetfacePlaying,
  stopNetfacePreview,
  stopNetfacePublishing,
  setNetfaceFrontCamera,
  type NetfaceAudioRoute,
  type NetfaceViewMode,
} from '../native/NetfaceRtc';
import { claimAudioFocus, registerAudioHandler, releaseAudioFocus } from '../services/audioFocus';
import { NetfaceSignalController, type NetfaceSignalStatus } from '../services/netfaceSignals';
import { useMemberStore, useSettingsStore, useUiStore } from '../store';
import type { RootStackParamList } from '../navigation/types';
import { errorMessage, normalizeUrl } from '../utils/data';
import { AVATAR_THUMB_WIDTH } from '../utils/imageThumb';
import { setNetfacePipSuppressed } from '../utils/pip';
import { logError, logInfo, logWarn } from '../utils/runtimeLog';
import {
  applyNetfaceWaitTimes,
  isNetfaceJoinableStatus,
  isRealNameRequiredError,
  netfaceBalance,
  netfaceEvents,
  netfaceGroups,
  netfaceRoomInfo,
  netfaceSession,
  netfaceTickets,
  netfaceTimeText,
  type NetfaceEventItem,
  type NetfaceGroupInfo,
  type NetfaceTicket,
} from '../utils/netfaceRules';
import {
  applyNetfaceControlSignal,
  computeAudioAudible,
  computeRemainingSeconds,
  createCallSession,
  enqueuePendingSignal,
  evaluateMemberAudioHealth,
  expireEntryCalls,
  isNetfacePlayerTransientError,
  isNetfaceRoomErrorFatal,
  isSessionHardExpired,
  receiveEntryCall,
  reconcileEntryCallsAfterRefresh,
  replayPendingSignals,
  type NetfaceCallSession,
  type NetfaceEntryCall,
  type NetfaceMemberAudioHealth,
  type NetfacePendingSignal,
  type NetfacePlayerAudioQuality,
} from '../utils/netfaceStateMachine';
import { fontFamily, usePalette } from '../theme';
import { useI18n } from '../i18n';

type FilterTab = 'all' | 'mine';

const NETFACE_EXPERIMENTAL_ACK_KEY = 'yaya_netface_experimental_ack_v1';

/** joinEvent 总超时：权限/配置/信令/RTC/入场任何一步卡死都不能让 entering 永远为 true。 */
const NETFACE_JOIN_TIMEOUT_MS = 45_000;

/**
 * finishInteraction 收到的已知原始中文 reason → i18n key。
 * 未知 reason 原样透传（可能是原生/服务端返回的已本地化文案）。
 */
const NETFACE_FINISH_REASON_KEYS: Record<string, string> = {
  互动已结束: '互动已结束',
  工作人员已结束本次互动: '工作人员已结束本次互动',
  聊天室通知断开: '聊天室通知断开',
  主通知连接断开: '主通知连接断开',
};

function normalizeSearchKey(value: string): string {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
}

function resolveTeamColor(rawTeam: string): { label: string; bg: string; fg: string } | null {
  const raw = String(rawTeam || '').trim();
  if (!raw) return null;
  const short = raw
    .replace(/^TEAM\s*/i, '')
    .trim()
    .toUpperCase();
  const label = raw.includes('预备') ? '预备生' : short;
  if (!label) return null;
  const bg = TEAM_COLORS[raw] || TEAM_COLORS[`TEAM ${short}`] || TEAM_COLORS[short] || '#757575';
  const hex = bg.replace('#', '');
  const full =
    hex.length === 3
      ? hex
          .split('')
          .map((c) => c + c)
          .join('')
      : hex;
  const n = parseInt(full, 16);
  const lum = Number.isFinite(n)
    ? (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255
    : 0;
  return { label, bg, fg: lum > 0.62 ? '#1A1A1A' : '#FFFFFF' };
}

function TeamTag({ team }: { team?: string | null }) {
  const info = resolveTeamColor(String(team || ''));
  if (!info || !info.label) return null;
  const isPrep = String(team || '').includes('预备');
  return (
    <Text
      style={[
        styles.teamTag,
        { backgroundColor: info.bg, color: info.fg, fontWeight: isPrep ? '600' : '800' },
      ]}
      numberOfLines={1}
    >
      {info.label}
    </Text>
  );
}

function getMidnightCountdownSeconds(now: Date = new Date()): number | null {
  const h = now.getHours();
  const m = now.getMinutes();
  const s = now.getSeconds();
  if (h === 23 && m >= 45) {
    return Math.max(1, (59 - m) * 60 + (60 - s));
  }
  return null;
}

function getMsUntilNextReleaseWindow(now: Date = new Date()): number {
  const target = new Date(now.getTime());
  target.setHours(23, 45, 0, 0);
  if (target.getTime() <= now.getTime()) {
    target.setDate(target.getDate() + 1);
  }
  return Math.max(1000, target.getTime() - now.getTime());
}

function formatCountdownMmSs(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mm = String(Math.floor(clamped / 60)).padStart(2, '0');
  const ss = String(clamped % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export default function NetfaceScreen() {
  const palette = usePalette();
  const { t } = useI18n();
  const isFocused = useIsFocused();
  const navigation = useNavigation<any>();
  const route = useRoute<RouteProp<RootStackParamList, 'NetfaceScreen'>>();
  const showToast = useUiStore((s) => s.showToast);
  const token = useSettingsStore((s) => s.settings.p48Token);
  const members = useMemberStore((s) => s.members);
  const listBottomInset = useDockInset(24, false, 'NetfaceScreen');

  const [tickets, setTickets] = useState<NetfaceTicket[]>([]);
  const [ticketId, setTicketId] = useState<string>(String(route.params?.ticketId || '').trim());
  const [ticketName, setTicketName] = useState('');
  const [ticketTime, setTicketTime] = useState(0);
  const [maxTpNum, setMaxTpNum] = useState(999);
  const [groups, setGroups] = useState<NetfaceGroupInfo[]>([]);
  const [events, setEvents] = useState<NetfaceEventItem[]>([]);
  const [balance, setBalance] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const loadedOnceRef = useRef(false);
  const setLoadedOnceState = useCallback((next: boolean) => {
    loadedOnceRef.current = next;
    setLoadedOnce(next);
  }, []);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<FilterTab>('all');
  const [groupFilter, setGroupFilter] = useState('0');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState('');
  const [signalStatus, setSignalStatus] = useState<NetfaceSignalStatus>('idle');

  // 弹窗状态
  const [activityModalOpen, setActivityModalOpen] = useState(false);
  const [activityLinkInput, setActivityLinkInput] = useState('');
  const [reserveTarget, setReserveTarget] = useState<NetfaceEventItem | null>(null);
  const [reserveCount, setReserveCount] = useState(1);
  const [redeemOpen, setRedeemOpen] = useState(false);
  const [redeemKey, setRedeemKey] = useState('');
  const [redeemBusy, setRedeemBusy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<any[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [deviceModalVisible, setDeviceModalVisible] = useState(false);
  const [experimentalOpen, setExperimentalOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    AsyncStorage.getItem(NETFACE_EXPERIMENTAL_ACK_KEY)
      .then((val) => {
        if (alive && mountedRef.current && val !== '1') {
          setExperimentalOpen(true);
        }
      })
      .catch(() => {
        if (alive && mountedRef.current) setExperimentalOpen(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  // 15 秒叫号弹窗状态
  const [activeEntryCall, setActiveEntryCall] = useState<NetfaceEntryCall | null>(null);
  const [entrySecondsLeft, setEntrySecondsLeft] = useState(0);
  const [dismissedEntryId, setDismissedEntryId] = useState('');

  // 通话态状态
  const [entering, setEntering] = useState(false);
  const [session, setSession] = useState<NetfaceCallSession | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [remoteFirstFrame, setRemoteFirstFrame] = useState(false);
  const [frontCamera, setFrontCamera] = useState(true);
  const [speakerOn, setSpeakerOn] = useState(true);
  const speakerOnRef = useRef(true);
  speakerOnRef.current = speakerOn;
  const [audioRoute, setAudioRoute] = useState<NetfaceAudioRoute>('speaker');
  const audioRouteRef = useRef<NetfaceAudioRoute>('speaker');
  audioRouteRef.current = audioRoute;
  const [fitMode, setFitMode] = useState<NetfaceViewMode>('fit');
  const [localLargeCorner, setLocalLargeCorner] = useState(false);
  const [adminAudioEnabled, setAdminAudioEnabled] = useState(true);
  const adminAudioEnabledRef = useRef(true);
  adminAudioEnabledRef.current = adminAudioEnabled;
  const [audioRecovering, setAudioRecovering] = useState(false);
  const [memberAudioHealth, setMemberAudioHealth] = useState<NetfaceMemberAudioHealth>({
    status: 'ok',
    severity: 'none',
    canRecover: false,
    shouldAutoRecover: false,
    rtt: 0,
    lossPct: 0,
  });
  const starStreamActiveRef = useRef(false);
  const starPlayerStateRef = useRef(0);
  const starAudioFirstFrameAtRef = useRef(0);
  const starAudibleSinceRef = useRef(0);
  const starRemoteMicStateRef = useRef<number | null>(null);
  const starQualityRef = useRef<NetfacePlayerAudioQuality | null>(null);
  const outputVolumeZeroRef = useRef(false);
  const lastAudioDiagCheckAtRef = useRef(0);
  const lastAudioHealthStatusRef = useRef<string>('ok');
  const audioAutoRecoverCountRef = useRef(0);
  const lastAudioRecoverAtRef = useRef(0);
  const audioRecoverBusyRef = useRef(false);
  const starPlayerNetInterruptedAtRef = useRef(0);
  const roomReconnectingRef = useRef(false);
  const adminStreamActiveRef = useRef(false);
  const lastSyncAudioKeyRef = useRef('');
  const adminAudioUserTouchedRef = useRef(false);
  const [endingBusy, setEndingBusy] = useState(false);
  const [midnightSecs, setMidnightSecs] = useState<number | null>(null);

  // 运行时 Refs（避免异步回调拿到陈旧闭包）
  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const prevTokenRef = useRef<string>(token);
  const endingBusyRef = useRef(false);
  const reserveBusyRef = useRef(false);
  const busyIdRef = useRef('');
  busyIdRef.current = busyId;
  const ticketIdRef = useRef(ticketId);
  ticketIdRef.current = ticketId;
  const lobbyChatRoomIdRef = useRef('');
  const eventsRef = useRef<NetfaceEventItem[]>([]);
  eventsRef.current = events;
  const sessionRef = useRef<NetfaceCallSession | null>(null);
  sessionRef.current = session;
  const enteringRef = useRef(entering);
  enteringRef.current = entering;
  const rtcReadyRef = useRef(false);
  const engineCreatedRef = useRef(false);
  const frontCameraRef = useRef(frontCamera);
  frontCameraRef.current = frontCamera;
  const userIdRef = useRef('');
  const signalHealthyRef = useRef(false);
  const signalConnectingRef = useRef(false);
  const signalRoomIdRef = useRef('');
  const signalConnectPromiseRef = useRef<Promise<boolean> | null>(null);
  const signalControllerRef = useRef<NetfaceSignalController | null>(null);
  const signalRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const signalGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const signalRetryAttemptRef = useRef(0);
  const appBackgroundedRef = useRef(false);
  const joinAttemptIdRef = useRef(0);
  const enteringEventIdRef = useRef('');
  const publishingRef = useRef(false);
  const publishingPromiseRef = useRef<Promise<void> | null>(null);
  const publishingTokenRef = useRef(0);
  const deviceModalVisibleRef = useRef(false);
  const deviceBusyRef = useRef(false);
  const deviceBusyWaitersRef = useRef<Array<() => void>>([]);
  const rtcUnsubsRef = useRef<Array<() => void>>([]);
  const rtcCleanupRef = useRef<Promise<void>>(Promise.resolve());
  const entryCallsRef = useRef<Map<string, NetfaceEntryCall>>(new Map());
  const pendingSignalsRef = useRef<NetfacePendingSignal[]>([]);
  const signalOverflowRef = useRef(false);
  const refreshBusyRef = useRef(false);
  const lastSignalLobbyRefreshRef = useRef(0);
  const lobbySeqRef = useRef(0);
  const historyBusyRef = useRef(false);
  const historySeqRef = useRef(0);
  const historyHasMoreRef = useRef(false);
  const historySessionRef = useRef({ next: 0, cursors: new Set<number>() });

  const memberSearchMap = useMemo(() => {
    const map = new Map<string, { pinyin: string; abbr: string; name: string }>();
    for (const m of members) {
      const id = String(m.userId || m.id || '').trim();
      if (!id) continue;
      const pinyinRaw = String(m.pinyin || '').trim();
      const abbr = pinyinInitials(pinyinRaw);
      map.set(id, {
        name: normalizeSearchKey(m.ownerName || ''),
        pinyin: normalizeSearchKey(pinyinRaw),
        abbr: normalizeSearchKey(abbr),
      });
    }
    return map;
  }, [members]);

  // 屏幕方向锁定为竖屏
  useEffect(() => {
    const lockPortrait = () => {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    };
    lockPortrait();
    const offFocus = navigation.addListener('focus', lockPortrait);
    return () => {
      offFocus();
    };
  }, [navigation]);

  // 通话或入场中禁用 iOS 侧滑返回
  useEffect(() => {
    navigation.setOptions({ gestureEnabled: !(session || entering) });
    return () => {
      navigation.setOptions({ gestureEnabled: true });
    };
  }, [entering, navigation, session]);

  const cancelSignalRetry = useCallback(() => {
    if (signalRetryTimerRef.current) {
      clearTimeout(signalRetryTimerRef.current);
      signalRetryTimerRef.current = null;
    }
  }, []);

  const clearSignalGraceTimer = useCallback(() => {
    if (signalGraceTimerRef.current) {
      clearTimeout(signalGraceTimerRef.current);
      signalGraceTimerRef.current = null;
    }
  }, []);

  const setDeviceModalVisibleState = useCallback((next: boolean) => {
    deviceModalVisibleRef.current = next;
    setDeviceModalVisible(next);
  }, []);

  const handleDeviceBusyChange = useCallback((busy: boolean) => {
    deviceBusyRef.current = busy;
    if (busy) return;
    const waiters = deviceBusyWaitersRef.current.splice(0);
    for (const wake of waiters) {
      try {
        wake();
      } catch {}
    }
  }, []);

  /** 等待设备检查释放 RTC 引擎；超时返回 false。 */
  const waitForDeviceIdle = useCallback((timeoutMs: number): Promise<boolean> => {
    if (!deviceBusyRef.current) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const waiter = () => finish(true);
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        const idx = deviceBusyWaitersRef.current.indexOf(waiter);
        if (idx >= 0) deviceBusyWaitersRef.current.splice(idx, 1);
        resolve(ok);
      };
      timer = setTimeout(() => finish(false), timeoutMs);
      deviceBusyWaitersRef.current.push(waiter);
    });
  }, []);

  const resetMemberAudioDiag = useCallback(() => {
    starStreamActiveRef.current = false;
    starPlayerStateRef.current = 0;
    starAudioFirstFrameAtRef.current = 0;
    starAudibleSinceRef.current = 0;
    starRemoteMicStateRef.current = null;
    starQualityRef.current = null;
    outputVolumeZeroRef.current = false;
    lastAudioDiagCheckAtRef.current = 0;
    lastAudioHealthStatusRef.current = 'ok';
    audioAutoRecoverCountRef.current = 0;
    lastAudioRecoverAtRef.current = 0;
    audioRecoverBusyRef.current = false;
    starPlayerNetInterruptedAtRef.current = 0;
    roomReconnectingRef.current = false;
    adminStreamActiveRef.current = false;
    lastSyncAudioKeyRef.current = '';
    setAudioRecovering(false);
    setMemberAudioHealth({
      status: 'ok',
      severity: 'none',
      canRecover: false,
      shouldAutoRecover: false,
      rtt: 0,
      lossPct: 0,
    });
  }, []);

  const syncAudioNow = useCallback((targetSession?: NetfaceCallSession | null) => {
    const cur = targetSession !== undefined ? targetSession : sessionRef.current;
    if (!cur || !rtcReadyRef.current) return;
    const now = Date.now();
    const audible = computeAudioAudible(cur, signalHealthyRef.current, now);
    if (audible) {
      if (starAudibleSinceRef.current <= 0) starAudibleSinceRef.current = now;
    } else {
      starAudibleSinceRef.current = 0;
    }
    const micMuted = cur.muted || !audible || appBackgroundedRef.current;
    const starMuted = !audible;
    const adminAudible = cur.adminStreamId
      ? !cur.ending &&
        !cur.finishedReason &&
        signalHealthyRef.current &&
        adminAudioEnabledRef.current
      : false;
    const syncKey = `${cur.starStreamId}:${starMuted ? 1 : 0}|${cur.adminStreamId || '-'}:${adminAudible ? 0 : 1}|mic:${micMuted ? 1 : 0}|s:${cur.started ? 1 : 0}|p:${cur.paused ? 1 : 0}|sig:${signalHealthyRef.current ? 1 : 0}`;
    if (syncKey !== lastSyncAudioKeyRef.current) {
      lastSyncAudioKeyRef.current = syncKey;
      logInfo(
        `[netface.audio] sync starMuted=${starMuted} adminMuted=${!adminAudible} micMuted=${micMuted} started=${cur.started} paused=${cur.paused} signal=${signalHealthyRef.current}`,
        'netface',
      );
    }
    muteNetfaceMicrophone(micMuted);
    muteNetfaceRemoteAudio(cur.starStreamId, starMuted);
    if (cur.adminStreamId) {
      muteNetfaceRemoteAudio(cur.adminStreamId, !adminAudible);
    }
  }, []);

  const recoverMemberAudio = useCallback(
    async (mode: 'reassert' | 'restart', manual = false) => {
      const cur = sessionRef.current;
      if (!cur || cur.ending || cur.finishedReason || !rtcReadyRef.current) return;
      if (audioRecoverBusyRef.current) return;
      audioRecoverBusyRef.current = true;
      lastAudioRecoverAtRef.current = Date.now();
      if (manual) setAudioRecovering(true);
      const q = starQualityRef.current;
      logWarn(
        `[netface.audio] recover(${mode}, manual=${manual}) stream=${cur.starStreamId} started=${cur.started} paused=${cur.paused} playerState=${starPlayerStateRef.current} audioFF=${starAudioFirstFrameAtRef.current > 0} mic=${String(starRemoteMicStateRef.current)} fps=${q ? q.audioRecvFPS.toFixed(1) : '-'} kbps=${q ? q.audioKBPS.toFixed(1) : '-'} rtt=${q ? q.rtt : '-'} loss=${q ? Math.round(q.packetLostRate * 100) : '-'}% route=${audioRouteRef.current}`,
        'netface',
      );
      try {
        if (mode === 'restart' && cur.starStreamId) {
          starAudioFirstFrameAtRef.current = 0;
          starQualityRef.current = null;
          if (starAudibleSinceRef.current > 0) {
            starAudibleSinceRef.current = Date.now();
          }
          await stopNetfacePlaying(cur.starStreamId).catch(() => {});
          if (sessionRef.current?.starStreamId === cur.starStreamId && rtcReadyRef.current) {
            // 先重申静音/音量期望再拉流，避免 stopPlayingStream 清掉 mute 表后拉流瞬间短漏声。
            syncAudioNow(sessionRef.current);
            await startNetfacePlaying(cur.starStreamId);
          }
        }
        const route = audioRouteRef.current;
        if (route === 'speaker' || route === 'receiver' || route === 'unknown') {
          setNetfaceSpeakerRoute(speakerOnRef.current);
        }
        syncAudioNow(sessionRef.current);
        if (manual) {
          showToast(t('已重新拉取成员声音'));
        }
      } catch (err) {
        logWarn(`[netface.audio] recover failed: ${errorMessage(err)}`, 'netface');
        if (manual) {
          showToast(t('声音恢复失败，请检查网络后重试'));
        }
      } finally {
        audioRecoverBusyRef.current = false;
        if (mountedRef.current) setAudioRecovering(false);
      }
    },
    [showToast, syncAudioNow, t],
  );

  const evaluateAudioHealthTick = useCallback(
    (cur: NetfaceCallSession, now: number) => {
      if (now - lastAudioDiagCheckAtRef.current >= 3000) {
        lastAudioDiagCheckAtRef.current = now;
        void getNetfaceAudioOutputDiagnostics().then((diag) => {
          if (!diag || !mountedRef.current || sessionRef.current !== cur) return;
          // Android audioMode: 0=MODE_NORMAL(走媒体音量), 2=IN_CALL / 3=IN_COMMUNICATION(走通话音量); iOS 为 -1(走系统输出音量)
          const useMediaVol = diag.audioMode === 0 && diag.mediaMaxVolume > 0;
          outputVolumeZeroRef.current = useMediaVol
            ? diag.mediaVolume === 0
            : diag.voiceMaxVolume > 0 && diag.voiceVolume === 0;
          if (diag.route && diag.route !== 'unknown') {
            setAudioRoute((prev) => (prev === diag.route ? prev : diag.route));
          }
        });
      }

      const nextHealth = evaluateMemberAudioHealth({
        session: cur,
        signalHealthy: signalHealthyRef.current,
        now,
        starStreamActive: starStreamActiveRef.current,
        playerState: starPlayerStateRef.current,
        audioFirstFrameAt: starAudioFirstFrameAtRef.current,
        audibleSince: starAudibleSinceRef.current,
        remoteMicState: starRemoteMicStateRef.current,
        quality: starQualityRef.current,
        outputVolumeZero: outputVolumeZeroRef.current,
        playerNetInterrupted:
          starPlayerNetInterruptedAtRef.current > 0 &&
          now - starPlayerNetInterruptedAtRef.current <= 8000,
        roomReconnecting: roomReconnectingRef.current,
      });

      if (lastAudioHealthStatusRef.current !== nextHealth.status) {
        const prevStatus = lastAudioHealthStatusRef.current;
        lastAudioHealthStatusRef.current = nextHealth.status;
        const q = starQualityRef.current;
        const detail = `status=${prevStatus}->${nextHealth.status} started=${cur.started} paused=${cur.paused} streamActive=${starStreamActiveRef.current} playerState=${starPlayerStateRef.current} audioFF=${starAudioFirstFrameAtRef.current > 0} mic=${String(starRemoteMicStateRef.current)} fps=${q ? q.audioRecvFPS.toFixed(1) : '-'} kbps=${q ? q.audioKBPS.toFixed(1) : '-'} rtt=${nextHealth.rtt} loss=${nextHealth.lossPct}% volZero=${outputVolumeZeroRef.current} route=${audioRouteRef.current}`;
        if (nextHealth.severity === 'error' || nextHealth.severity === 'warn') {
          logWarn(`[netface.audio] ${detail}`, 'netface');
        } else {
          logInfo(`[netface.audio] ${detail}`, 'netface');
        }
      }

      setMemberAudioHealth((prev) =>
        prev.status === nextHealth.status &&
        prev.severity === nextHealth.severity &&
        prev.canRecover === nextHealth.canRecover &&
        prev.rtt === nextHealth.rtt &&
        prev.lossPct === nextHealth.lossPct
          ? prev
          : nextHealth,
      );

      if (
        nextHealth.shouldAutoRecover &&
        !audioRecoverBusyRef.current &&
        audioAutoRecoverCountRef.current < 2 &&
        now - lastAudioRecoverAtRef.current >= 8000
      ) {
        audioAutoRecoverCountRef.current += 1;
        const mode = audioAutoRecoverCountRef.current === 1 ? 'reassert' : 'restart';
        void recoverMemberAudio(mode, false);
      }
    },
    [recoverMemberAudio],
  );

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem('yaya_netface_admin_audio_v1')
      .then((val) => {
        if (!cancelled && !adminAudioUserTouchedRef.current && val === '0') {
          adminAudioEnabledRef.current = false;
          setAdminAudioEnabled(false);
          syncAudioNow();
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [syncAudioNow]);

  /**
   * 首次入房或 RTC 重连后重新拉起本地预览 + 推流。
   * publishingRef / publishingPromiseRef 防止 roomState=2 连续回调时重复启动。
   */
  const ensurePublishing = useCallback(
    (targetSession?: NetfaceCallSession | null) => {
      const cur = targetSession !== undefined ? targetSession : sessionRef.current;
      if (!cur || cur.ending || cur.finishedReason || !rtcReadyRef.current) return;
      if (publishingRef.current || publishingPromiseRef.current) return;
      const token = ++publishingTokenRef.current;
      let run: Promise<void> | null = null;
      run = (async () => {
        try {
          await startNetfacePreview(frontCameraRef.current);
          if (publishingTokenRef.current !== token) return;
          await startNetfacePublishing(cur.streamId);
          if (publishingTokenRef.current !== token) return;
          publishingRef.current = true;
          // 必须读取最新 sessionRef.current，避免等待推流期间收到 NETFACE_START 后被旧闭包反静音。
          syncAudioNow(sessionRef.current);
        } catch (err) {
          logWarn(`[netface] restart publish failed: ${errorMessage(err)}`, 'netface');
        } finally {
          if (publishingPromiseRef.current === run) {
            publishingPromiseRef.current = null;
          }
        }
      })();
      publishingPromiseRef.current = run;
    },
    [syncAudioNow],
  );

  const clearRtcListeners = useCallback(() => {
    while (rtcUnsubsRef.current.length) {
      const off = rtcUnsubsRef.current.pop();
      try {
        off?.();
      } catch {}
    }
  }, []);

  const releaseEngineNow = useCallback(
    async (roomIdToLogout = '', streamsToStop: string[] = []): Promise<void> => {
      clearRtcListeners();
      rtcReadyRef.current = false;
      publishingTokenRef.current += 1;
      publishingRef.current = false;
      publishingPromiseRef.current = null;
      pendingSignalsRef.current = [];
      const hadEngine = engineCreatedRef.current;
      engineCreatedRef.current = false;
      if (hadEngine) {
        try {
          muteNetfaceMicrophone(true);
        } catch {}
        try {
          enableNetfaceCamera(false);
        } catch {}
        try {
          await stopNetfacePublishing();
        } catch {}
        try {
          await stopNetfacePreview();
        } catch {}
        for (const streamId of streamsToStop) {
          if (!streamId) continue;
          try {
            await stopNetfacePlaying(streamId);
          } catch {}
        }
        if (roomIdToLogout) {
          try {
            await logoutNetfaceRoom(roomIdToLogout);
          } catch {}
        }
        try {
          await destroyNetfaceEngine();
        } catch {}
      }
      setNetfaceKeepScreenOn(false);
      setNetfacePipSuppressed(false);
      releaseAudioFocus('netface');
    },
    [clearRtcListeners],
  );

  const stopRtc = useCallback(() => {
    const cur = sessionRef.current;
    const roomId = cur?.roomId || '';
    const streams = [cur?.starStreamId || '', cur?.adminStreamId || ''].filter(Boolean);
    rtcReadyRef.current = false;
    publishingTokenRef.current += 1;
    publishingRef.current = false;
    publishingPromiseRef.current = null;
    const prevCleanup = rtcCleanupRef.current;
    rtcCleanupRef.current = prevCleanup
      .catch(() => {})
      .then(() => releaseEngineNow(roomId, streams));
    setRemoteFirstFrame(false);
    resetMemberAudioDiag();
  }, [releaseEngineNow, resetMemberAudioDiag]);

  const finishInteractionRef = useRef<(reason: string, releaseQuota?: boolean) => void>(() => {});
  const loadLobbyRef = useRef<(manual?: boolean) => Promise<void>>(async () => {});
  const connectLobbySignalsRef = useRef<(roomId: string) => Promise<boolean>>(async () => false);

  const scheduleLobbyReconnect = useCallback(() => {
    if (
      !mountedRef.current ||
      signalRetryTimerRef.current ||
      enteringRef.current ||
      sessionRef.current ||
      !tokenRef.current ||
      !lobbyChatRoomIdRef.current
    ) {
      return;
    }
    const gen = generationRef.current;
    const delay = signalRetryAttemptRef.current
      ? Math.min(5000, 500 * 2 ** Math.min(signalRetryAttemptRef.current - 1, 4))
      : 0;
    signalRetryAttemptRef.current += 1;
    signalRetryTimerRef.current = setTimeout(() => {
      signalRetryTimerRef.current = null;
      if (
        !mountedRef.current ||
        gen !== generationRef.current ||
        enteringRef.current ||
        sessionRef.current ||
        !lobbyChatRoomIdRef.current
      ) {
        return;
      }
      void connectLobbySignalsRef.current(lobbyChatRoomIdRef.current);
    }, delay);
  }, []);

  const connectLobbySignals = useCallback(
    (roomId: string): Promise<boolean> => {
      if (!roomId || !/^\d{1,32}$/.test(roomId)) return Promise.resolve(false);
      const inflight = signalConnectPromiseRef.current;
      if (inflight && signalRoomIdRef.current === roomId) {
        // 同一 room 正在连接：复用同一个 Promise，调用方等它完成而不是误判「未连接」。
        return inflight;
      }
      cancelSignalRetry();
      const gen = generationRef.current;
      if (!signalControllerRef.current) {
        signalControllerRef.current = new NetfaceSignalController({
          onStatus: (status, detail) => {
            if (!mountedRef.current) return;
            setSignalStatus(status);
            signalHealthyRef.current = status === 'connected';
            if (status === 'connected') {
              signalRetryAttemptRef.current = 0;
              clearSignalGraceTimer();
              if (sessionRef.current) {
                syncAudioNow(sessionRef.current);
              }
              return;
            }
            if (status === 'reconnecting') {
              if (sessionRef.current && !enteringRef.current) {
                syncAudioNow(sessionRef.current);
                if (!signalGraceTimerRef.current) {
                  const graceGen = generationRef.current;
                  const graceSession = sessionRef.current;
                  signalGraceTimerRef.current = setTimeout(() => {
                    signalGraceTimerRef.current = null;
                    if (
                      !mountedRef.current ||
                      graceGen !== generationRef.current ||
                      signalHealthyRef.current ||
                      sessionRef.current !== graceSession
                    ) {
                      return;
                    }
                    finishInteractionRef.current(
                      detail || t('实时通知中断，已停止音视频，请重新进入房间'),
                      true,
                    );
                  }, 10_000);
                }
              } else if (!enteringRef.current) {
                scheduleLobbyReconnect();
              }
              return;
            }
            if (status !== 'connecting') {
              clearSignalGraceTimer();
              if (sessionRef.current && !sessionRef.current.ending && !enteringRef.current) {
                finishInteractionRef.current(
                  detail || t('实时通知中断，已停止音视频，请重新进入房间'),
                  true,
                );
              } else if (!sessionRef.current && !enteringRef.current) {
                scheduleLobbyReconnect();
              }
            }
          },
          onSignal: (sig, receivedAt) => {
            if (!mountedRef.current) return;
            if (sig.messageType === 'NETFACE_NEXT_FANS') {
              const res = receiveEntryCall({
                calls: entryCallsRef.current,
                events: eventsRef.current,
                signal: sig,
                userId: userIdRef.current,
                activeEventId: sessionRef.current?.eventId,
                receivedAt,
              });
              if (res.accepted && res.entryCall) {
                setEvents(res.events);
                setDismissedEntryId('');
                setActiveEntryCall(res.entryCall);
                setEntrySecondsLeft(
                  Math.max(1, Math.ceil((res.entryCall.deadline - Date.now()) / 1000)),
                );
                hapticMedium();
                showToast(
                  t('{name}的云握手可以入场了，请在 15 秒内进入', {
                    name: res.entryCall.starName,
                  }),
                );
              }
              return;
            }

            if (enteringRef.current && !rtcReadyRef.current) {
              // 只缓存与本次入场 event 匹配、或明确发给当前用户/广播的控制信令，
              // 避免大厅里其他用户的信令把 128 队列塞满。
              const pendingEventId = enteringEventIdRef.current;
              const sourceId = String(sig.sourceId || sig.eventId || '');
              const targetId = String(sig.targetId || '');
              const forCurrentEvent = !!pendingEventId && sourceId === pendingEventId;
              const forCurrentUser =
                !!targetId && (targetId === userIdRef.current || targetId === '0');
              if (!forCurrentEvent && !forCurrentUser) return;
              const q = enqueuePendingSignal(pendingSignalsRef.current, sig, receivedAt);
              if (q.overflow) signalOverflowRef.current = true;
              return;
            }

            const curSession = sessionRef.current;
            if (curSession) {
              const applied = applyNetfaceControlSignal(curSession, sig, receivedAt);
              if (!applied.applied) return;
              if (applied.session.finishedReason) {
                finishInteractionRef.current(applied.session.finishedReason, false);
                return;
              }
              sessionRef.current = applied.session;
              setSession(applied.session);
              setRemainingSeconds(computeRemainingSeconds(applied.session, Date.now()));
              syncAudioNow(applied.session);
              return;
            }

            const now = Date.now();
            if (now - lastSignalLobbyRefreshRef.current < 3000) return;
            lastSignalLobbyRefreshRef.current = now;
            void loadLobbyRef.current(false);
          },
        });
      }

      const ctrl = signalControllerRef.current;
      signalConnectingRef.current = true;
      signalRoomIdRef.current = roomId;

      const run = (async (): Promise<boolean> => {
        try {
          if (!userIdRef.current) {
            const check: any = await pocketApi.loginCheckToken();
            if (
              !mountedRef.current ||
              gen !== generationRef.current ||
              signalControllerRef.current !== ctrl
            ) {
              return false;
            }
            const content = check?.content ?? check?.data ?? {};
            const u = content?.userInfo || content?.user || content;
            const uid = String(u?.userId || u?.baseUserInfo?.userId || '').trim();
            if (/^\d+$/.test(uid)) userIdRef.current = uid;
          }
          const ok = await ctrl.connect(roomId);
          if (
            !mountedRef.current ||
            gen !== generationRef.current ||
            signalControllerRef.current !== ctrl
          ) {
            return false;
          }
          if (ok) {
            signalHealthyRef.current = true;
            signalRetryAttemptRef.current = 0;
          }
          return ok;
        } catch (err: any) {
          if (
            !mountedRef.current ||
            gen !== generationRef.current ||
            signalControllerRef.current !== ctrl
          ) {
            return false;
          }
          signalHealthyRef.current = false;
          logWarn(`[netface] signal connect failed: ${errorMessage(err)}`, 'netface');
          scheduleLobbyReconnect();
          return false;
        }
      })();
      signalConnectPromiseRef.current = run;
      const clearInFlight = () => {
        if (signalConnectPromiseRef.current === run) {
          signalConnectPromiseRef.current = null;
          signalConnectingRef.current = false;
        }
      };
      run.then(clearInFlight, clearInFlight);
      return run;
    },
    [cancelSignalRetry, clearSignalGraceTimer, scheduleLobbyReconnect, showToast, syncAudioNow, t],
  );
  connectLobbySignalsRef.current = connectLobbySignals;

  const finishInteraction = useCallback(
    (reason: string, releaseQuota = false) => {
      const active = sessionRef.current;
      if (!active) return;
      logInfo(`[netface] finishInteraction reason=${reason} release=${releaseQuota}`, 'netface');
      clearSignalGraceTimer();
      stopRtc();
      sessionRef.current = null;
      endingBusyRef.current = false;
      setSession(null);
      setRemainingSeconds(0);
      setEndingBusy(false);
      const reasonKey = NETFACE_FINISH_REASON_KEYS[reason];
      showToast(reasonKey ? t(reasonKey) : reason);

      if (lobbyChatRoomIdRef.current) {
        // 统一经 connectLobbySignalsRef 串行化（内部已对健康通道自动 switchRoom 热切，避免并发 E_BUSY）。
        void connectLobbySignalsRef.current(lobbyChatRoomIdRef.current);
      }

      if (releaseQuota) {
        busyIdRef.current = active.eventId;
        setBusyId(active.eventId);
        void pocketApi
          .quitNetface(active.eventId)
          .catch(() => {
            if (mountedRef.current) {
              showToast(t('退出请求未成功，请在口袋客户端核实预约状态'));
            }
          })
          .finally(() => {
            if (busyIdRef.current === active.eventId) {
              busyIdRef.current = '';
            }
            if (mountedRef.current) {
              setBusyId('');
              void loadLobbyRef.current(true);
            }
          });
      } else {
        void loadLobbyRef.current(false);
      }
    },
    [clearSignalGraceTimer, showToast, stopRtc, t],
  );
  finishInteractionRef.current = finishInteraction;

  const loadLobby = useCallback(
    async (manual = false) => {
      const currentToken = tokenRef.current;
      if (!currentToken) {
        lobbySeqRef.current += 1;
        refreshBusyRef.current = false;
        setLoading(false);
        setTickets([]);
        setTicketId('');
        ticketIdRef.current = '';
        setTicketName('');
        setTicketTime(0);
        setMaxTpNum(999);
        setGroups([]);
        setEvents([]);
        setBalance(null);
        setError('');
        lobbyChatRoomIdRef.current = '';
        setLoadedOnceState(true);
        return;
      }
      if (refreshBusyRef.current && !manual) return;
      const lobbySeq = ++lobbySeqRef.current;
      refreshBusyRef.current = true;
      if (manual || !loadedOnceRef.current) setLoading(true);
      if (manual) setError('');
      const refreshStartedAt = Date.now();
      const prevOrderedItems = eventsRef.current.filter((e) => e.ordered);
      const gen = generationRef.current;

      try {
        const catalog: any = await pocketApi.getNetfaceActivities();
        if (
          !mountedRef.current ||
          gen !== generationRef.current ||
          lobbySeq !== lobbySeqRef.current
        )
          return;
        const catalogList = netfaceTickets(catalog?.content ?? catalog?.data);
        setTickets(catalogList);

        const preferred = ticketIdRef.current;
        const matched = catalogList.find((v) => v.ticketId === preferred);
        const resolvedId = preferred || matched?.ticketId || catalogList[0]?.ticketId || '';
        if (!resolvedId) {
          setTicketId('');
          setTicketName('');
          setTicketTime(0);
          setMaxTpNum(999);
          setGroups([]);
          setEvents([]);
          setBalance(null);
          lobbyChatRoomIdRef.current = '';
          setLoadedOnceState(true);
          return;
        }
        if (resolvedId !== ticketIdRef.current) {
          setTicketId(resolvedId);
          ticketIdRef.current = resolvedId;
        }

        const infoRes: any = await pocketApi.getNetfaceEvents(resolvedId);
        if (
          !mountedRef.current ||
          gen !== generationRef.current ||
          lobbySeq !== lobbySeqRef.current
        )
          return;
        const content = infoRes?.content ?? infoRes?.data ?? {};
        const fallbackTicket = catalogList.find((v) => v.ticketId === resolvedId);
        setTicketName(String(content?.ticketName || fallbackTicket?.ticketName || t('当前活动')));
        const nextUnit = Number(content?.ticketTime) || fallbackTicket?.ticketTime || 0;
        const nextMax = Number(content?.maxTpNum) || fallbackTicket?.maxTpNum || 999;
        setTicketTime(nextUnit);
        setMaxTpNum(nextMax);
        const nextGroups = netfaceGroups(content);
        setGroups(nextGroups);
        setGroupFilter((prev) =>
          prev !== '0' && !nextGroups.some((g) => g.groupId === prev) ? '0' : prev,
        );

        let items = netfaceEvents(content);
        items = reconcileEntryCallsAfterRefresh({
          calls: entryCallsRef.current,
          events: items,
          prevOrderedItems,
          refreshStartedAt,
        });
        setEvents(items);
        setError('');
        setLoadedOnceState(true);

        const chatRoomId = String(content?.chatRoomId || '').trim();
        lobbyChatRoomIdRef.current = chatRoomId;
        if (
          chatRoomId &&
          !sessionRef.current &&
          !enteringRef.current &&
          !signalConnectingRef.current &&
          (!signalControllerRef.current || !signalHealthyRef.current) &&
          !signalRetryTimerRef.current
        ) {
          void connectLobbySignalsRef.current(chatRoomId);
        }

        const orderedIds = items
          .filter((v) => v.ordered)
          .map((v) => v.eventId)
          .slice(0, 100);
        const [balResult, waitResult] = await Promise.allSettled([
          pocketApi.getNetfaceBalance(resolvedId),
          orderedIds.length ? pocketApi.getNetfaceWait(orderedIds) : Promise.resolve(null),
        ]);
        if (
          !mountedRef.current ||
          gen !== generationRef.current ||
          lobbySeq !== lobbySeqRef.current
        )
          return;

        if (balResult.status === 'fulfilled') {
          setBalance(
            netfaceBalance((balResult.value as any)?.content ?? (balResult.value as any)?.data),
          );
        }
        if (waitResult.status === 'fulfilled' && waitResult.value) {
          const waitRes = waitResult.value as any;
          const waitContent =
            waitRes?.content?.infos ??
            waitRes?.content?.waitTimeResps ??
            waitRes?.infos ??
            waitRes?.waitTimeResps ??
            waitRes?.content ??
            waitRes?.data ??
            {};
          setEvents((prev) => applyNetfaceWaitTimes(prev, waitContent));
        }
      } catch (err) {
        if (
          !mountedRef.current ||
          gen !== generationRef.current ||
          lobbySeq !== lobbySeqRef.current
        )
          return;
        const msg = errorMessage(err);
        setError(msg);
        if (!eventsRef.current.length) setLoadedOnceState(true);
      } finally {
        if (lobbySeq === lobbySeqRef.current) {
          refreshBusyRef.current = false;
          if (mountedRef.current) setLoading(false);
        }
      }
    },
    [setLoadedOnceState, t],
  );
  loadLobbyRef.current = loadLobby;

  // Token 变化时重置状态并刷新（首次挂载保留 route.params.ticketId）
  useEffect(() => {
    const prevToken = prevTokenRef.current;
    if (prevToken === token) {
      void loadLobbyRef.current(true);
      return;
    }
    prevTokenRef.current = token;
    const activeSession = sessionRef.current;
    // 切账号前先把服务端的占位退掉，避免旧账号的云握手资格被一直占用。
    if (activeSession) {
      void pocketApi.quitNetface(activeSession.eventId, prevToken || undefined).catch(() => {});
    }
    generationRef.current += 1;
    joinAttemptIdRef.current += 1;
    clearSignalGraceTimer();
    stopRtc();
    sessionRef.current = null;
    setSession(null);
    setRemainingSeconds(0);
    endingBusyRef.current = false;
    setEndingBusy(false);
    enteringRef.current = false;
    setEntering(false);
    busyIdRef.current = '';
    setBusyId('');
    reserveBusyRef.current = false;
    cancelSignalRetry();
    signalConnectingRef.current = false;
    signalRoomIdRef.current = '';
    signalConnectPromiseRef.current = null;
    lobbyChatRoomIdRef.current = '';
    signalControllerRef.current?.disconnect(true);
    signalControllerRef.current = null;
    signalHealthyRef.current = false;
    setSignalStatus('idle');
    entryCallsRef.current.clear();
    setActiveEntryCall(null);
    setDismissedEntryId('');
    userIdRef.current = '';
    publishingRef.current = false;
    enteringEventIdRef.current = '';
    deviceModalVisibleRef.current = false;
    setDeviceModalVisible(false);
    historySeqRef.current += 1;
    historyBusyRef.current = false;
    // 清空大厅数据，避免旧账号的活动/资格短暂串号显示。
    setTickets([]);
    setTicketId('');
    ticketIdRef.current = '';
    setTicketName('');
    setTicketTime(0);
    setMaxTpNum(999);
    setGroups([]);
    setGroupFilter('0');
    setEvents([]);
    setBalance(null);
    setError('');
    setLoadedOnceState(false);
    void loadLobbyRef.current(true);
  }, [token, cancelSignalRetry, clearSignalGraceTimer, setLoadedOnceState, stopRtc]);

  // 23:45–23:59 本地 00:00 放号倒计时（窗口外零每秒轮询）
  const hasActiveSession = Boolean(session);
  useEffect(() => {
    if (!isFocused || hasActiveSession || !token) {
      setMidnightSecs(null);
      return;
    }

    let tickId: ReturnType<typeof setInterval> | null = null;
    let wakeId: ReturnType<typeof setTimeout> | null = null;

    const clearTimers = () => {
      if (tickId) {
        clearInterval(tickId);
        tickId = null;
      }
      if (wakeId) {
        clearTimeout(wakeId);
        wakeId = null;
      }
    };

    const syncWindow = () => {
      if (!mountedRef.current) return;
      const secs = getMidnightCountdownSeconds();
      if (secs !== null) {
        if (wakeId) {
          clearTimeout(wakeId);
          wakeId = null;
        }
        setMidnightSecs(secs);
        if (!tickId) {
          tickId = setInterval(() => {
            if (!mountedRef.current) return;
            const next = getMidnightCountdownSeconds();
            if (next === null) {
              clearTimers();
              setMidnightSecs(null);
              wakeId = setTimeout(syncWindow, getMsUntilNextReleaseWindow());
              return;
            }
            setMidnightSecs(next);
          }, 1000);
        }
      } else {
        clearTimers();
        setMidnightSecs(null);
        wakeId = setTimeout(syncWindow, getMsUntilNextReleaseWindow());
      }
    };

    syncWindow();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') syncWindow();
    });

    return () => {
      clearTimers();
      sub.remove();
    };
  }, [hasActiveSession, isFocused, token]);

  // 初始传入 route ticketId 切换
  useEffect(() => {
    const incoming = String(route.params?.ticketId || '').trim();
    if (incoming && incoming !== ticketIdRef.current) {
      setTicketId(incoming);
      ticketIdRef.current = incoming;
      void loadLobbyRef.current(true);
    }
  }, [route.params?.ticketId]);

  // 10s 大厅轮询 + 1s 倒计时与 deadline+5s 兜底结束（失焦/后台且无进行中会话时完全停表省电）
  useEffect(() => {
    let refreshTimer: ReturnType<typeof setInterval> | null = null;
    let tickTimer: ReturnType<typeof setInterval> | null = null;

    const runRefresh = () => {
      if (
        !mountedRef.current ||
        !navigation.isFocused() ||
        sessionRef.current ||
        enteringRef.current ||
        AppState.currentState !== 'active' ||
        !tokenRef.current
      ) {
        return;
      }
      void loadLobbyRef.current(false);
    };

    const runTick = () => {
      const cur = sessionRef.current;
      if (!cur && entryCallsRef.current.size === 0) return;
      if (AppState.currentState !== 'active' && !cur) return;

      const now = Date.now();
      const exp = expireEntryCalls({
        calls: entryCallsRef.current,
        events: eventsRef.current,
        activeEventId: cur?.eventId,
        now,
      });
      if (exp.changed) {
        setEvents(exp.events);
      }

      let bestCall: NetfaceEntryCall | null = null;
      for (const c of entryCallsRef.current.values()) {
        if (!c.expired && c.deadline > now) {
          bestCall = c;
          break;
        }
      }
      if (bestCall) {
        const nextSec = Math.max(1, Math.ceil((bestCall.deadline - now) / 1000));
        setActiveEntryCall((prev) => (prev === bestCall ? prev : bestCall));
        setEntrySecondsLeft((prev) => (prev === nextSec ? prev : nextSec));
      } else {
        setActiveEntryCall((prev) => (prev === null ? prev : null));
        setEntrySecondsLeft((prev) => (prev === 0 ? prev : 0));
      }

      if (cur) {
        if (isSessionHardExpired(cur, now)) {
          finishInteractionRef.current(t('互动时间已到，已停止音视频'), true);
          return;
        }
        const rem = computeRemainingSeconds(cur, now);
        setRemainingSeconds((prev) => (prev === rem ? prev : rem));
        if (cur.started && !cur.paused && rem === 0) {
          syncAudioNow(cur);
        }
        evaluateAudioHealthTick(cur, now);
      }
    };

    const stopTimers = () => {
      if (refreshTimer) {
        clearInterval(refreshTimer);
        refreshTimer = null;
      }
      if (tickTimer) {
        clearInterval(tickTimer);
        tickTimer = null;
      }
    };

    const syncTimers = () => {
      const activeFg = navigation.isFocused() && AppState.currentState === 'active';
      const needsTick = activeFg || Boolean(sessionRef.current);
      if (activeFg) {
        if (!refreshTimer) refreshTimer = setInterval(runRefresh, 10_000);
      } else if (refreshTimer) {
        clearInterval(refreshTimer);
        refreshTimer = null;
      }
      if (needsTick) {
        if (!tickTimer) tickTimer = setInterval(runTick, 1000);
      } else if (tickTimer) {
        clearInterval(tickTimer);
        tickTimer = null;
      }
    };

    syncTimers();
    const offFocus = navigation.addListener('focus', syncTimers);
    const offBlur = navigation.addListener('blur', syncTimers);
    const appSub = AppState.addEventListener('change', syncTimers);

    return () => {
      stopTimers();
      offFocus();
      offBlur();
      appSub.remove();
    };
  }, [evaluateAudioHealthTick, navigation, syncAudioNow, t]);

  // AppState 切后台临时停推本地摄像头保护隐私 + 回前台自动恢复 & 注册 AudioFocus
  useEffect(() => {
    const offAudio = registerAudioHandler('netface', (reason) => {
      if (reason === 'reset' && sessionRef.current) {
        finishInteractionRef.current(t('音频焦点已重置，已停止云握手音视频'), true);
      }
    });
    const subAppState = AppState.addEventListener('change', (nextState) => {
      const cur = sessionRef.current;
      if (nextState === 'background' || nextState === 'inactive') {
        appBackgroundedRef.current = true;
        if (!cur || !rtcReadyRef.current) return;
        enableNetfaceCamera(false);
        muteNetfaceMicrophone(true);
      } else if (nextState === 'active') {
        appBackgroundedRef.current = false;
        if (!cur || !rtcReadyRef.current) return;
        enableNetfaceCamera(cur.camera);
        syncAudioNow(cur);
      }
    });
    return () => {
      offAudio();
      subAppState.remove();
    };
  }, [syncAudioNow, t]);

  // 页面卸载清理
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
      joinAttemptIdRef.current += 1;
      cancelSignalRetry();
      clearSignalGraceTimer();
      signalConnectingRef.current = false;
      signalRoomIdRef.current = '';
      signalConnectPromiseRef.current = null;
      signalControllerRef.current?.disconnect(true);
      signalControllerRef.current = null;
      enteringEventIdRef.current = '';
      publishingRef.current = false;
      publishingPromiseRef.current = null;
      const active = sessionRef.current;
      if (active) {
        void pocketApi.quitNetface(active.eventId).catch(() => {});
      }
      stopRtc();
    };
  }, [cancelSignalRetry, clearSignalGraceTimer, stopRtc]);

  // 物理返回键拦截（通话中弹出二次确认）
  const executeQuit = useCallback(async () => {
    const active = sessionRef.current;
    if (!active || endingBusyRef.current) return;
    endingBusyRef.current = true;
    setEndingBusy(true);
    clearSignalGraceTimer();
    const endingSession: NetfaceCallSession = {
      ...active,
      ending: true,
      rtcStatus: t('已停止本地音视频，正在退出'),
    };
    sessionRef.current = endingSession;
    setSession(endingSession);
    syncAudioNow(endingSession);
    try {
      enableNetfaceCamera(false);
      publishingRef.current = false;
      publishingPromiseRef.current = null;
      await stopNetfacePublishing();
      await stopNetfacePreview();
    } catch {}

    try {
      await pocketApi.quitNetface(active.eventId);
      if (sessionRef.current !== endingSession) return;
      stopRtc();
      sessionRef.current = null;
      if (mountedRef.current) {
        setSession(null);
        setRemainingSeconds(0);
        setEndingBusy(false);
        showToast(t('已离开云握手'));
        if (lobbyChatRoomIdRef.current) {
          void connectLobbySignalsRef.current(lobbyChatRoomIdRef.current);
        }
        void loadLobby(true);
      }
    } catch (err) {
      logError(err, 'netface');
      if (sessionRef.current !== endingSession) return;
      // quitNetface 失败也要把本地引擎和 session 释放掉，不能继续占用摄像头/麦克风。
      stopRtc();
      sessionRef.current = null;
      if (mountedRef.current) {
        setSession(null);
        setRemainingSeconds(0);
        setEndingBusy(false);
        if (lobbyChatRoomIdRef.current) {
          void connectLobbySignalsRef.current(lobbyChatRoomIdRef.current);
        }
        showToast(t('退出请求未成功，请在口袋客户端核实预约状态'));
        void loadLobby(true);
      }
    } finally {
      if (!sessionRef.current || sessionRef.current === endingSession) {
        endingBusyRef.current = false;
      }
    }
  }, [clearSignalGraceTimer, loadLobby, showToast, stopRtc, syncAudioNow, t]);

  const confirmAndQuit = useCallback(() => {
    if (!sessionRef.current) return;
    showDialog(
      t('结束云握手'),
      t('确定结束并离开本次云握手？提前结束后的资格处理以活动规则为准。'),
      [
        { text: t('继续通话'), style: 'cancel' },
        {
          text: t('确认离开'),
          style: 'destructive',
          onPress: () => void executeQuit(),
        },
      ],
    );
  }, [executeQuit, t]);

  useFocusedBackHandler(() => {
    if (enteringRef.current) {
      showToast(t('正在进入云握手房间，请稍候'));
      return true;
    }
    if (sessionRef.current) {
      confirmAndQuit();
      return true;
    }
    return false;
  });

  // 大厅操作：预约 / 取消 / 兑换 / 兑换记录 / 切活动
  const showErrorWithRealNameHint = useCallback(
    (msg: string) => {
      if (isRealNameRequiredError(msg)) {
        showDialog(
          t('需要完成实名认证'),
          t(
            '当前接口提示未实名认证。请先在官方「口袋48」App 完成一次实名认证后，再回来预约或进入云握手。',
          ),
          [{ text: t('我知道了'), style: 'default' }],
        );
        return;
      }
      showToast(t('操作失败：{msg}', { msg }));
    },
    [showToast, t],
  );

  const openReserveModal = useCallback(
    (item: NetfaceEventItem) => {
      if (balance === null) {
        showToast(t('资格尚未获取，请刷新后再试'));
        return;
      }
      if (balance < 1) {
        showToast(t('握手资格不足，请先兑换资格'));
        return;
      }
      setReserveTarget(item);
      setReserveCount(1);
    },
    [balance, showToast, t],
  );

  const confirmReserve = useCallback(async () => {
    const item = reserveTarget;
    if (!item || busyIdRef.current || reserveBusyRef.current) return;
    if (balance === null || balance <= 0) {
      showToast(t('握手资格不足，请先兑换资格'));
      return;
    }
    const maxAllowed = Math.max(
      1,
      Math.min(balance, item.maxSingleNum || maxTpNum || 999, maxTpNum || 999),
    );
    const safeCount = Math.max(1, Math.min(maxAllowed, Math.floor(reserveCount || 1)));
    reserveBusyRef.current = true;
    busyIdRef.current = item.eventId;
    setBusyId(item.eventId);
    try {
      await pocketApi.reserveNetface(item.eventId, safeCount);
      if (!mountedRef.current) return;
      setReserveTarget(null);
      showToast(t('预约成功，请留意排队状态'));
      void loadLobby(true);
    } catch (err) {
      if (mountedRef.current) {
        showErrorWithRealNameHint(errorMessage(err));
      }
    } finally {
      reserveBusyRef.current = false;
      busyIdRef.current = '';
      if (mountedRef.current) setBusyId('');
    }
  }, [
    balance,
    loadLobby,
    maxTpNum,
    reserveCount,
    reserveTarget,
    showErrorWithRealNameHint,
    showToast,
    t,
  ]);

  const cancelReserve = useCallback(
    (item: NetfaceEventItem) => {
      if (busyIdRef.current) return;
      showDialog(
        t('取消预约'),
        t('取消 {name} 的云握手预约？资格退还以官方规则为准。', { name: item.starName }),
        [
          { text: t('再想想'), style: 'cancel' },
          {
            text: t('确认取消预约'),
            style: 'destructive',
            onPress: async () => {
              if (busyIdRef.current) return;
              busyIdRef.current = item.eventId;
              setBusyId(item.eventId);
              try {
                await pocketApi.cancelNetface(item.eventId);
                if (!mountedRef.current) return;
                showToast(t('已取消预约'));
                void loadLobby(true);
              } catch (err) {
                if (mountedRef.current) {
                  showToast(t('操作失败：{msg}', { msg: errorMessage(err) }));
                }
              } finally {
                busyIdRef.current = '';
                if (mountedRef.current) setBusyId('');
              }
            },
          },
        ],
      );
    },
    [loadLobby, showToast, t],
  );

  const submitRedeem = useCallback(async () => {
    const code = redeemKey.trim();
    if (!code) {
      showToast(t('请输入兑换码'));
      return;
    }
    const targetId = ticketId || '0';
    setRedeemBusy(true);
    try {
      await pocketApi.activateNetfaceKey(targetId, code);
      if (!mountedRef.current) return;
      setRedeemOpen(false);
      setRedeemKey('');
      showToast(t('兑换成功'));
      void loadLobby(true);
    } catch (err) {
      if (mountedRef.current) {
        showToast(t('操作失败：{msg}', { msg: errorMessage(err) }));
      }
    } finally {
      if (mountedRef.current) setRedeemBusy(false);
    }
  }, [loadLobby, redeemKey, showToast, t, ticketId]);

  const loadHistory = useCallback(async (reset: boolean) => {
    const reqTicketId = ticketIdRef.current;
    if (!reqTicketId || historyBusyRef.current) return;
    if (!reset && !historyHasMoreRef.current) return;
    const reqSeq = ++historySeqRef.current;
    historyBusyRef.current = true;
    setHistoryLoading(true);
    setHistoryError('');
    const cursor = reset ? 0 : historySessionRef.current.next;
    try {
      const res: any = await pocketApi.getNetfaceHistory(reqTicketId, cursor);
      if (
        !mountedRef.current ||
        reqSeq !== historySeqRef.current ||
        ticketIdRef.current !== reqTicketId
      )
        return;
      const content = res?.content ?? res?.data ?? {};
      const records = Array.isArray(content?.data) ? content.data : [];
      historySessionRef.current.cursors.add(cursor);
      const next = Number(content?.next || 0);
      const hasMore =
        records.length > 0 &&
        Number.isFinite(next) &&
        next > 0 &&
        !historySessionRef.current.cursors.has(next);
      historySessionRef.current.next = hasMore ? next : 0;
      historyHasMoreRef.current = hasMore;
      setHistoryItems((prev) => (reset ? records : [...prev, ...records]));
    } catch (err) {
      if (
        !mountedRef.current ||
        reqSeq !== historySeqRef.current ||
        ticketIdRef.current !== reqTicketId
      )
        return;
      setHistoryError(errorMessage(err));
    } finally {
      if (reqSeq === historySeqRef.current) {
        historyBusyRef.current = false;
        if (mountedRef.current) setHistoryLoading(false);
      }
    }
  }, []);

  const openHistory = useCallback(() => {
    historySessionRef.current = { next: 0, cursors: new Set<number>() };
    historyHasMoreRef.current = false;
    setHistoryOpen(true);
    setHistoryItems([]);
    void loadHistory(true);
  }, [loadHistory]);

  const switchActivity = useCallback(
    (nextId: string) => {
      if (sessionRef.current || enteringRef.current || busyIdRef.current) {
        showToast(t('请先完成当前云握手再切换活动'));
        return;
      }
      setActivityModalOpen(false);
      generationRef.current += 1;
      clearSignalGraceTimer();
      setTicketId(nextId);
      ticketIdRef.current = nextId;
      setGroupFilter('0');
      setSearch('');
      entryCallsRef.current.clear();
      setActiveEntryCall(null);
      lobbyChatRoomIdRef.current = '';
      cancelSignalRetry();
      signalConnectingRef.current = false;
      signalRoomIdRef.current = '';
      signalConnectPromiseRef.current = null;
      signalControllerRef.current?.disconnect(true);
      signalControllerRef.current = null;
      signalHealthyRef.current = false;
      setSignalStatus('idle');
      setEvents([]);
      setBalance(null);
      setError('');
      historySeqRef.current += 1;
      historyBusyRef.current = false;
      void loadLobby(true);
    },
    [cancelSignalRetry, clearSignalGraceTimer, loadLobby, showToast, t],
  );

  const openDeviceModal = useCallback(() => {
    if (enteringRef.current || sessionRef.current) {
      showToast(t('正在进入云握手房间，请稍候'));
      return;
    }
    if (deviceBusyRef.current) {
      showToast(t('设备检查正在使用音视频，请稍候再试'));
      return;
    }
    setDeviceModalVisibleState(true);
  }, [setDeviceModalVisibleState, showToast, t]);

  // 核心入场链路（严格对齐桌面端 v3.4.1：前置体检绝不扣券，admitted 后失败自动 user/quit 回滚）
  const joinEvent = useCallback(
    async (item: NetfaceEventItem) => {
      if (
        !item?.ordered ||
        !isNetfaceJoinableStatus(item.status) ||
        enteringRef.current ||
        sessionRef.current ||
        busyIdRef.current
      ) {
        return;
      }

      if (!isNetfaceRtcAvailable()) {
        showToast(t('当前构建未包含云握手音视频引擎'));
        return;
      }

      const attemptId = ++joinAttemptIdRef.current;
      enteringRef.current = true;
      enteringEventIdRef.current = item.eventId;
      busyIdRef.current = item.eventId;
      clearSignalGraceTimer();
      setEntering(true);
      setBusyId(item.eventId);
      rtcReadyRef.current = false;
      publishingTokenRef.current += 1;
      publishingRef.current = false;
      publishingPromiseRef.current = null;
      pendingSignalsRef.current = [];
      signalOverflowRef.current = false;
      setRemoteFirstFrame(false);
      setDismissedEntryId(item.eventId);

      const gen = generationRef.current;
      let ownerAttemptId = attemptId;
      let admitted = false;
      let rollbackDone = false;
      let timedOut = false;
      let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

      const isStaleAttempt = () =>
        timedOut ||
        gen !== generationRef.current ||
        attemptId !== joinAttemptIdRef.current ||
        !mountedRef.current;

      const rollback = async () => {
        if (!admitted || rollbackDone || attemptId !== joinAttemptIdRef.current) return;
        rollbackDone = true;
        try {
          await pocketApi.quitNetface(item.eventId);
        } catch {}
      };

      const runJoin = async (): Promise<void> => {
        // 设备自检与通话共用同一个 RTC 引擎：先关闭弹窗并等它释放引擎。
        if (deviceModalVisibleRef.current || deviceBusyRef.current) {
          setDeviceModalVisibleState(false);
          const idle = await waitForDeviceIdle(5_000);
          if (!idle || deviceBusyRef.current) {
            throw new Error(t('设备检查正在使用音视频，请稍候再试'));
          }
        }
        if (isStaleAttempt()) return;

        claimAudioFocus('netface');
        setNetfacePipSuppressed(true);
        setNetfaceKeepScreenOn(true);

        const perm = await requestNetfacePermissions();
        if (isStaleAttempt()) return;
        if (!perm.granted) {
          throw new Error(perm.message || t('请授予相机与麦克风权限后再进入云握手'));
        }
        if (!perm.bluetoothGranted) {
          showToast(t('未授予蓝牙连接权限，将使用听筒/扬声器进行通话'));
        }

        await rtcCleanupRef.current.catch(() => {});
        if (isStaleAttempt()) return;

        const [cfgRes, checkRes]: any[] = await Promise.all([
          pocketApi.getNetfaceRtcConfig(),
          pocketApi.loginCheckToken(),
        ]);
        if (isStaleAttempt()) return;

        const cfgContent = cfgRes?.content ?? cfgRes?.data ?? {};
        const appId = Number(cfgContent?.appId);
        const appSign = String(cfgContent?.appSign || '');
        if (!appId || !appSign) throw new Error(t('口袋未返回完整的音视频配置'));

        const userContent = checkRes?.content ?? checkRes?.data ?? {};
        const u = userContent?.userInfo || userContent?.user || userContent;
        const userId = String(u?.userId || u?.baseUserInfo?.userId || '').trim();
        if (!/^\d+$/.test(userId)) throw new Error(t('无法确认当前口袋账号，请重新登录'));
        userIdRef.current = userId;
        const nickname = String(u?.nickname || u?.nickName || u?.baseUserInfo?.nickname || userId);

        // 先保障信令双通道可用，绝不先调 joinNetface
        if (!signalControllerRef.current?.healthy) {
          const ok = await connectLobbySignals(lobbyChatRoomIdRef.current);
          if (isStaleAttempt()) return;
          if (!ok || !signalControllerRef.current?.healthy) {
            throw new Error(t('工作人员通知未连接成功，请重试入场'));
          }
        }
        if (isStaleAttempt()) return;

        // 先初始化 ZEGO 引擎再调 joinNetface（失败不消耗资格）
        await createNetfaceEngine(appId, appSign, 3);
        if (attemptId !== joinAttemptIdRef.current) {
          void destroyNetfaceEngine().catch(() => {});
          return;
        }
        engineCreatedRef.current = true;
        if (isStaleAttempt()) {
          stopRtc();
          await rtcCleanupRef.current.catch(() => {});
          return;
        }
        muteNetfaceMicrophone(true);
        enableNetfaceCamera(false);
        setFrontCamera(true);
        frontCameraRef.current = true;
        setSpeakerOn(true);
        const detectedRoute = await getNetfaceAudioRoute();
        if (isStaleAttempt()) {
          if (attemptId === joinAttemptIdRef.current) {
            stopRtc();
            await rtcCleanupRef.current.catch(() => {});
          }
          return;
        }
        setAudioRoute(detectedRoute);
        if (
          detectedRoute === 'speaker' ||
          detectedRoute === 'receiver' ||
          detectedRoute === 'unknown'
        ) {
          setNetfaceSpeakerRoute(true);
        }

        if (!signalControllerRef.current?.healthy || signalOverflowRef.current) {
          throw new Error(t('工作人员通知连接中断，请重新入场'));
        }

        // 正式占位入房
        const joinRes: any = await pocketApi.joinNetface(item.eventId);
        if (attemptId !== joinAttemptIdRef.current) {
          void pocketApi.quitNetface(item.eventId).catch(() => {});
          return;
        }
        admitted = true;
        if (isStaleAttempt()) {
          await rollback();
          stopRtc();
          await rtcCleanupRef.current.catch(() => {});
          return;
        }

        const joinInfo = joinRes?.content ?? joinRes?.data ?? {};
        const sessState = netfaceSession(joinInfo, Date.now());
        const room = netfaceRoomInfo(joinInfo, { userId, nickname });
        const imRoomId = String(joinInfo?.imRoomId || '').trim();

        // 热切换到成员专属 imRoomId
        await signalControllerRef.current.switchRoom(imRoomId);
        if (isStaleAttempt()) {
          if (attemptId === joinAttemptIdRef.current) {
            await rollback();
            stopRtc();
            await rtcCleanupRef.current.catch(() => {});
          }
          return;
        }
        signalRoomIdRef.current = imRoomId;

        if (signalOverflowRef.current) {
          throw new Error(t('工作人员通知连接中断，请重新入场'));
        }

        entryCallsRef.current.delete(item.eventId);
        setActiveEntryCall(null);

        let nextSession = createCallSession({
          eventId: item.eventId,
          info: joinInfo,
          room,
          sessionState: sessState,
        });
        nextSession = replayPendingSignals(nextSession, pendingSignalsRef.current.splice(0));

        if (nextSession.finishedReason) {
          throw new Error(nextSession.finishedReason);
        }

        sessionRef.current = nextSession;
        setSession(nextSession);
        setRemainingSeconds(computeRemainingSeconds(nextSession, Date.now()));
        enableNetfaceCamera(true);
        setNetfaceFrontCamera(true);
        rtcReadyRef.current = true;
        logInfo(
          `[netface.rtc] join room=${room.roomId} imRoom=${imRoomId} star=${room.starStreamId} admin=${room.adminStreamId || '-'} started=${nextSession.started} paused=${nextSession.paused} rem=${computeRemainingSeconds(nextSession, Date.now())}s`,
          'netface',
        );
        void getNetfaceAudioOutputDiagnostics()
          .then((diag) => {
            if (!diag || !mountedRef.current || sessionRef.current !== nextSession) return;
            logInfo(
              `[netface.audio] init diag route=${diag.route} mode=${diag.audioMode} voice=${diag.voiceVolume}/${diag.voiceMaxVolume} media=${diag.mediaVolume}/${diag.mediaMaxVolume}`,
              'netface',
            );
          })
          .catch(() => {});

        clearRtcListeners();
        rtcUnsubsRef.current.push(
          onNetfaceRoomState((e) => {
            const cur = sessionRef.current;
            if (!cur || (e.roomId && e.roomId !== cur.roomId)) return;
            logInfo(
              `[netface.rtc] roomState state=${e.state} err=${e.errorCode} room=${e.roomId} joined=${cur.joined}`,
              'netface',
            );
            if (isNetfaceRoomErrorFatal(e.state, e.errorCode)) {
              logWarn(
                `[netface] fatal room state state=${e.state} errorCode=${e.errorCode} roomId=${e.roomId}`,
                'netface',
              );
              finishInteractionRef.current(
                t('音视频连接失败 ({code})，已停止音视频，请重新进入房间', { code: e.errorCode }),
                false,
              );
              return;
            }
            if (cur.ending) return;
            if (e.state === 2) {
              roomReconnectingRef.current = false;
              if (!signalHealthyRef.current && !signalGraceTimerRef.current) {
                finishInteractionRef.current(t('实时通知中断，已停止音视频，请重新进入房间'), true);
                return;
              }
              // 首次进房与断线重连都要重新拉起预览/推流；ensurePublishing 内部去重。
              ensurePublishing(cur);
              // 断线重连恢复房间后，若成员流/工作人员流仍在线但处于停拉态，自动补拉。
              if (
                cur.joined &&
                starStreamActiveRef.current &&
                starPlayerStateRef.current === 0 &&
                cur.starStreamId
              ) {
                syncAudioNow(sessionRef.current);
                void startNetfacePlaying(cur.starStreamId)
                  .then(() => {
                    syncAudioNow(sessionRef.current);
                  })
                  .catch(() => {});
              }
              if (cur.joined && adminStreamActiveRef.current && cur.adminStreamId) {
                syncAudioNow(sessionRef.current);
                void startNetfacePlaying(cur.adminStreamId)
                  .then(() => {
                    syncAudioNow(sessionRef.current);
                  })
                  .catch(() => {});
              }
              const updated: NetfaceCallSession = {
                ...cur,
                joined: true,
                rtcStatus: cur.paused
                  ? '工作人员已暂停互动'
                  : cur.started
                    ? '互动中'
                    : '已进入，等待工作人员开始互动',
              };
              sessionRef.current = updated;
              setSession(updated);
              syncAudioNow(updated);
            } else {
              // 1002051 (RoomConnectTemporaryBroken) 等临时断网时 ZEGO SDK 会自动重连，
              // 保留会话并提示「音视频重连中」，不再直接踢出房间。
              const isReconnect = cur.joined || Boolean(e.errorCode);
              roomReconnectingRef.current = isReconnect;
              if (e.errorCode) {
                logWarn(
                  `[netface] room reconnecting state=${e.state} errorCode=${e.errorCode} roomId=${e.roomId}`,
                  'netface',
                );
              }
              publishingTokenRef.current += 1;
              publishingRef.current = false;
              publishingPromiseRef.current = null;
              const updated: NetfaceCallSession = {
                ...cur,
                rtcStatus: isReconnect ? '音视频重连中' : '正在连接音视频',
              };
              sessionRef.current = updated;
              setSession(updated);
            }
          }),
          onNetfaceRoomStreams((e) => {
            const cur = sessionRef.current;
            if (!cur || cur.ending || (e.roomId && e.roomId !== cur.roomId)) return;
            for (const s of e.streamList) {
              if (s.streamId === cur.starStreamId) {
                logInfo(
                  `[netface.rtc] stream star ${e.updateType === 0 ? 'ADD' : 'DEL'} id=${s.streamId}`,
                  'netface',
                );
                if (e.updateType === 0) {
                  starStreamActiveRef.current = true;
                  starAudioFirstFrameAtRef.current = 0;
                  starRemoteMicStateRef.current = null;
                  starQualityRef.current = null;
                  starPlayerNetInterruptedAtRef.current = 0;
                  if (starAudibleSinceRef.current > 0) {
                    starAudibleSinceRef.current = Date.now();
                  }
                  // 先登记当前应静音/放音状态，再拉流，确保 startPlayingStream 后立刻以 setPlayVolume=0/100 生效。
                  syncAudioNow(cur);
                  void startNetfacePlaying(s.streamId)
                    .then(() => {
                      syncAudioNow();
                    })
                    .catch((err) => {
                      logWarn(
                        `[netface] startNetfacePlaying(star) failed (${s.streamId}): ${errorMessage(err)}`,
                        'netface',
                      );
                    });
                } else {
                  starStreamActiveRef.current = false;
                  starPlayerStateRef.current = 0;
                  starAudioFirstFrameAtRef.current = 0;
                  starQualityRef.current = null;
                  starPlayerNetInterruptedAtRef.current = 0;
                  void stopNetfacePlaying(s.streamId).catch(() => {});
                  setRemoteFirstFrame(false);
                }
                continue;
              }
              if (cur.adminStreamId && s.streamId === cur.adminStreamId) {
                logInfo(
                  `[netface.rtc] stream admin ${e.updateType === 0 ? 'ADD' : 'DEL'} id=${s.streamId}`,
                  'netface',
                );
                if (e.updateType === 0) {
                  adminStreamActiveRef.current = true;
                  syncAudioNow(cur);
                  void startNetfacePlaying(s.streamId)
                    .then(() => {
                      syncAudioNow();
                    })
                    .catch((err) => {
                      logWarn(
                        `[netface] startNetfacePlaying(admin) failed (${s.streamId}): ${errorMessage(err)}`,
                        'netface',
                      );
                    });
                } else {
                  adminStreamActiveRef.current = false;
                  void stopNetfacePlaying(s.streamId).catch(() => {});
                }
                continue;
              }
              logInfo(
                `[netface] unmatched room stream updateType=${e.updateType} streamId=${s.streamId} userId=${s.userId}`,
                'netface',
              );
            }
          }),
          onNetfaceFirstFrame((e) => {
            const cur = sessionRef.current;
            if (!cur) return;
            if (e.role === 'remote' && e.streamId === cur.starStreamId) {
              logInfo(`[netface.rtc] star video first frame (${e.streamId})`, 'netface');
              setRemoteFirstFrame(true);
            }
          }),
          onNetfaceAudioFirstFrame((e) => {
            const cur = sessionRef.current;
            if (!cur) return;
            if (e.streamId === cur.starStreamId) {
              starAudioFirstFrameAtRef.current = Date.now();
              logInfo(`[netface.audio] star audio first frame received (${e.streamId})`, 'netface');
            } else if (cur.adminStreamId && e.streamId === cur.adminStreamId) {
              logInfo(
                `[netface.audio] admin audio first frame received (${e.streamId})`,
                'netface',
              );
            }
          }),
          onNetfaceRemoteMicState((e) => {
            const cur = sessionRef.current;
            if (!cur || e.streamId !== cur.starStreamId) return;
            starRemoteMicStateRef.current = e.state;
            logInfo(`[netface.audio] remote mic state=${e.state} stream=${e.streamId}`, 'netface');
          }),
          onNetfacePlayerQuality((q) => {
            const cur = sessionRef.current;
            if (!cur || q.streamId !== cur.starStreamId) return;
            starQualityRef.current = {
              audioRecvFPS: q.audioRecvFPS,
              audioRenderFPS: q.audioRenderFPS,
              audioKBPS: q.audioKBPS,
              audioBreakRate: q.audioBreakRate,
              rtt: q.rtt,
              packetLostRate: q.packetLostRate,
              level: q.level,
              updatedAt: Date.now(),
            };
          }),
          onNetfaceAudioRouteChange((r) => {
            logInfo(`[netface.audio] route=${r}`, 'netface');
            if (mountedRef.current) setAudioRoute(r);
          }),
          onNetfacePublisherState((e) => {
            logInfo(
              `[netface.rtc] publisherState state=${e.state} err=${e.errorCode} stream=${e.streamId}`,
              'netface',
            );
            if (e.errorCode && sessionRef.current) {
              showToast(t('音视频发送失败 ({code})，请检查网络', { code: e.errorCode }));
            }
          }),
          onNetfacePlayerState((e) => {
            const cur = sessionRef.current;
            if (!cur) return;
            logInfo(
              `[netface.rtc] playerState stream=${e.streamId} state=${e.state} err=${e.errorCode}`,
              'netface',
            );
            if (e.streamId === cur.starStreamId) {
              starPlayerStateRef.current = e.state;
              if (e.state === 2 && !e.errorCode) {
                starPlayerNetInterruptedAtRef.current = 0;
                syncAudioNow(sessionRef.current);
              }
            }
            if (e.errorCode) {
              if (isNetfacePlayerTransientError(e.state, e.errorCode)) {
                if (e.streamId === cur.starStreamId) {
                  starPlayerNetInterruptedAtRef.current = Date.now();
                }
                logWarn(
                  `[netface] player transient retry stream=${e.streamId} state=${e.state} errorCode=${e.errorCode}`,
                  'netface',
                );
              } else {
                showToast(t('成员画面连接失败 ({code})，请检查网络', { code: e.errorCode }));
              }
            }
          }),
          onNetfaceDeviceException(() => {
            showToast(t('音视频采集设备异常，请检查权限或设备占用'));
          }),
        );
        const onDebugError = (
          NetfaceRtcModule as {
            onNetfaceDebugError?: (
              listener: (e: { errorCode: number; funcName: string; info: string }) => void,
            ) => () => void;
          }
        ).onNetfaceDebugError;
        if (typeof onDebugError === 'function') {
          rtcUnsubsRef.current.push(
            onDebugError((e) => {
              logWarn(
                `[netface] zego debugError code=${e.errorCode} func=${e.funcName} info=${e.info}`,
                'netface',
              );
            }),
          );
        }

        await loginNetfaceRoom(room.roomId, room.userId, room.userName);
      };

      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutTimer = setTimeout(() => {
          if (attemptId !== joinAttemptIdRef.current) return;
          timedOut = true;
          ownerAttemptId = ++joinAttemptIdRef.current;
          reject(new Error(t('进入云握手超时，请稍后重试')));
        }, NETFACE_JOIN_TIMEOUT_MS);
      });

      try {
        await Promise.race([runJoin(), timeoutPromise]);
      } catch (err) {
        if (ownerAttemptId !== joinAttemptIdRef.current) return;
        const msg = errorMessage(err);
        logWarn(`[netface] join failed: ${msg}`, 'netface');
        stopRtc();
        await rtcCleanupRef.current.catch(() => {});
        if (ownerAttemptId === joinAttemptIdRef.current) {
          sessionRef.current = null;
          if (mountedRef.current) setSession(null);
        }
        let quitFailed = false;
        if (admitted && !rollbackDone) {
          rollbackDone = true;
          try {
            await pocketApi.quitNetface(item.eventId);
          } catch {
            quitFailed = true;
          }
        }
        if (mountedRef.current && ownerAttemptId === joinAttemptIdRef.current) {
          if (lobbyChatRoomIdRef.current) {
            void connectLobbySignals(lobbyChatRoomIdRef.current);
          }
          if (isRealNameRequiredError(msg)) {
            showErrorWithRealNameHint(msg);
          } else {
            showToast(
              quitFailed
                ? t('进入云握手失败：{msg}；退出请求未成功，请在口袋客户端核实预约', { msg })
                : t('进入云握手失败：{msg}', { msg }),
            );
          }
          void loadLobby(true);
        }
      } finally {
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        if (ownerAttemptId === joinAttemptIdRef.current) {
          enteringRef.current = false;
          enteringEventIdRef.current = '';
          busyIdRef.current = '';
          if (mountedRef.current) {
            setEntering(false);
            setBusyId('');
          }
        }
      }
    },
    [
      clearRtcListeners,
      clearSignalGraceTimer,
      connectLobbySignals,
      ensurePublishing,
      loadLobby,
      setDeviceModalVisibleState,
      showErrorWithRealNameHint,
      showToast,
      stopRtc,
      syncAudioNow,
      t,
      waitForDeviceIdle,
    ],
  );

  // 搜索 + Tab + 分团过滤
  const visibleEvents = useMemo(() => {
    const keyword = normalizeSearchKey(search);
    return events.filter((item) => {
      if (filter === 'mine' && !item.ordered) return false;
      if (groupFilter !== '0' && item.groupId !== groupFilter) return false;
      if (!keyword) return true;
      const memberInfo = memberSearchMap.get(item.starId);
      const terms = [
        normalizeSearchKey(item.starName),
        normalizeSearchKey(item.teamName),
        memberInfo?.name || '',
        memberInfo?.pinyin || '',
        memberInfo?.abbr || '',
      ];
      return terms.some((term) => term.includes(keyword));
    });
  }, [events, filter, groupFilter, memberSearchMap, search]);

  const orderedCount = useMemo(() => events.filter((e) => e.ordered).length, [events]);
  const hasReservableOrOrdered = useMemo(
    () => events.some((e) => e.status === 1 || e.ordered),
    [events],
  );

  const renderEvent = useCallback(
    ({ item }: { item: NetfaceEventItem }) => {
      const avatar = normalizeUrl(item.starAvatar);
      const canReserve = item.status === 1 && !item.ordered;
      const canJoin = item.ordered && isNetfaceJoinableStatus(item.status);
      const busy = busyId === item.eventId;
      const entryCall = entryCallsRef.current.get(item.eventId);
      const callRemain =
        entryCall && !entryCall.expired
          ? activeEntryCall?.eventId === item.eventId && entrySecondsLeft > 0
            ? entrySecondsLeft
            : Math.max(0, Math.ceil((entryCall.deadline - Date.now()) / 1000))
          : 0;
      const secondary = item.ordered ? item.queueNumber || '—' : item.queueSize || '—';

      return (
        <GlassSurface radius={18} role="card" style={styles.card}>
          <View style={styles.cardInner}>
            <View style={styles.memberRow}>
              {avatar ? (
                <NetworkImage
                  source={{ uri: avatar }}
                  style={styles.avatar}
                  thumbnail={AVATAR_THUMB_WIDTH}
                  fallback
                  fallbackIcon="account"
                />
              ) : (
                <View
                  style={[styles.avatar, styles.avatarFallback, { backgroundColor: palette.fill2 }]}
                >
                  <MaterialCommunityIcons name="account" size={20} color={palette.labelTertiary} />
                </View>
              )}
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[styles.memberName, { color: palette.label }]} numberOfLines={1}>
                  {item.starName}
                </Text>
                <View style={styles.metaRow}>
                  <TeamTag team={item.teamName || item.groupName} />
                  <Text
                    style={[
                      styles.statusText,
                      {
                        color: canJoin
                          ? palette.success
                          : item.ordered
                            ? palette.tint
                            : palette.labelTertiary,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {t(item.statusText)}
                  </Text>
                  {callRemain > 0 ? (
                    <Text
                      style={[styles.callRemainText, { color: palette.warning }]}
                      numberOfLines={1}
                    >
                      {t('{s}秒内入场', { s: callRemain })}
                    </Text>
                  ) : null}
                </View>
              </View>
              {item.orderNum ? (
                <View style={[styles.orderTag, { backgroundColor: palette.tintSoft }]}>
                  <Text style={{ color: palette.tint, fontSize: 10, fontWeight: '800' }}>
                    {t('{n}次', { n: item.orderNum })}
                  </Text>
                </View>
              ) : null}
            </View>

            <View style={styles.infoRow}>
              <View style={styles.infoCol}>
                <Text
                  style={[styles.infoLabel, { color: palette.labelTertiary }]}
                  numberOfLines={1}
                >
                  {t('预约时间')}
                </Text>
                <Text style={[styles.infoValue, { color: palette.label }]} numberOfLines={1}>
                  {netfaceTimeText(item.queueStartTime) || t('待公布')}
                </Text>
              </View>
              <View style={styles.infoCol}>
                <Text
                  style={[styles.infoLabel, { color: palette.labelTertiary }]}
                  numberOfLines={1}
                >
                  {t('开始时间')}
                </Text>
                <Text style={[styles.infoValue, { color: palette.label }]} numberOfLines={1}>
                  {netfaceTimeText(item.startTime) || t('待公布')}
                </Text>
              </View>
            </View>

            <View style={styles.infoRow}>
              <View style={styles.infoCol}>
                <Text
                  style={[styles.infoLabel, { color: palette.labelTertiary }]}
                  numberOfLines={1}
                >
                  {item.ordered ? t('排队号') : t('队列人数')}
                </Text>
                <Text style={[styles.infoValue, { color: palette.label }]} numberOfLines={1}>
                  {secondary}
                </Text>
              </View>
              <View style={styles.infoCol}>
                <Text
                  style={[styles.infoLabel, { color: palette.labelTertiary }]}
                  numberOfLines={1}
                >
                  {t('预计等待')}
                </Text>
                <Text style={[styles.infoValue, { color: palette.label }]} numberOfLines={1}>
                  {item.waitText}
                </Text>
              </View>
            </View>

            <View style={styles.actions}>
              {item.ordered && item.status === 2 ? (
                <ScalePressable
                  hitSlop={4}
                  style={[
                    styles.btnGhost,
                    { borderColor: palette.hairline, opacity: busy ? 0.6 : 1 },
                  ]}
                  disabled={busy || entering}
                  onPress={() => cancelReserve(item)}
                >
                  {busy ? (
                    <ActivityIndicator size="small" color={palette.tint} />
                  ) : (
                    <Text
                      style={{ color: palette.labelSecondary, fontSize: 12, fontWeight: '700' }}
                    >
                      {t('取消预约')}
                    </Text>
                  )}
                </ScalePressable>
              ) : (
                <ScalePressable
                  hitSlop={4}
                  style={[
                    styles.btnPrimary,
                    {
                      backgroundColor: canJoin || canReserve ? palette.tint : palette.fill2,
                      opacity: busy ? 0.6 : 1,
                    },
                  ]}
                  disabled={!(canJoin || canReserve) || busy || entering}
                  onPress={() => {
                    if (canJoin) void joinEvent(item);
                    else openReserveModal(item);
                  }}
                >
                  {busy ? (
                    <ActivityIndicator
                      size="small"
                      color={canJoin || canReserve ? palette.onTint : palette.labelTertiary}
                    />
                  ) : (
                    <Text
                      numberOfLines={1}
                      style={{
                        color: canJoin || canReserve ? palette.onTint : palette.labelTertiary,
                        fontSize: 12,
                        fontWeight: '800',
                      }}
                    >
                      {canJoin ? t('进入房间') : item.ordered ? t(item.statusText) : t('预约')}
                    </Text>
                  )}
                </ScalePressable>
              )}
            </View>
          </View>
        </GlassSurface>
      );
    },
    [
      activeEntryCall?.eventId,
      busyId,
      cancelReserve,
      entering,
      entrySecondsLeft,
      joinEvent,
      openReserveModal,
      palette,
      t,
    ],
  );

  const signalLabel =
    signalStatus === 'connected'
      ? t('通知已连接')
      : signalStatus === 'connecting' || signalStatus === 'reconnecting'
        ? t('通知连接中')
        : t('通知未连接');
  const signalColor =
    signalStatus === 'connected'
      ? palette.success
      : signalStatus === 'connecting' || signalStatus === 'reconnecting'
        ? palette.warning
        : palette.labelTertiary;

  const hideLobbyChrome =
    !token || (loading && !loadedOnce && events.length === 0) || (!!error && events.length === 0);

  const listHeader = useMemo(
    () =>
      !hideLobbyChrome ? (
        <FadeInView delay={40} duration={260}>
          <GlassSurface radius={20} role="card" style={styles.summary}>
            <View style={styles.summaryInner}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <View style={styles.summaryTopRow}>
                  <View style={styles.summaryTitleRow}>
                    <Text
                      style={[styles.summaryLabel, { color: palette.labelTertiary }]}
                      numberOfLines={1}
                    >
                      {t('当前活动')}
                    </Text>
                    <ScalePressable
                      style={[styles.untestedBadge, { backgroundColor: palette.warningSoft }]}
                      pressedScale={0.94}
                      activeOpacity={0.82}
                      hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                      onPress={() => setExperimentalOpen(true)}
                      accessibilityRole="button"
                      accessibilityLabel={t('未实测')}
                    >
                      <MaterialCommunityIcons
                        name="flask-outline"
                        size={11}
                        color={palette.warning}
                      />
                      <Text
                        style={[styles.untestedText, { color: palette.warning }]}
                        numberOfLines={1}
                      >
                        {t('未实测')}
                      </Text>
                    </ScalePressable>
                  </View>
                  <View style={styles.signalBadge}>
                    <View style={[styles.signalDot, { backgroundColor: signalColor }]} />
                    <Text style={[styles.signalText, { color: signalColor }]} numberOfLines={1}>
                      {signalLabel}
                    </Text>
                  </View>
                </View>
                <ScalePressable
                  onPress={() => setActivityModalOpen(true)}
                  hitSlop={4}
                  style={styles.activitySwitchBtn}
                >
                  <Text style={[styles.activityTitle, { color: palette.label }]} numberOfLines={1}>
                    {ticketName || t('暂无开放活动')}
                  </Text>
                  <MaterialCommunityIcons name="chevron-down" size={18} color={palette.tint} />
                </ScalePressable>

                <View style={styles.balanceRow}>
                  <Text
                    style={[styles.summaryLabel, { color: palette.labelTertiary }]}
                    numberOfLines={1}
                  >
                    {t('我的握手资格')}
                  </Text>
                  <Text style={[styles.balanceValue, { color: palette.tint }]}>
                    {balance === null ? '—' : balance}
                  </Text>
                  <Text
                    style={[styles.summaryLabel, { color: palette.labelTertiary }]}
                    numberOfLines={1}
                  >
                    {t('次')}
                  </Text>
                </View>
              </View>
            </View>

            <View style={[styles.quickToolRow, { borderTopColor: palette.hairline }]}>
              <ScalePressable
                style={[styles.quickToolBtn, { backgroundColor: palette.tintSoft }]}
                onPress={() => setRedeemOpen(true)}
              >
                <MaterialCommunityIcons
                  name="ticket-confirmation-outline"
                  size={15}
                  color={palette.tint}
                />
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  maxFontSizeMultiplier={1.15}
                  style={[styles.quickToolText, { color: palette.tint }]}
                >
                  {t('兑换资格')}
                </Text>
              </ScalePressable>

              <ScalePressable
                style={[styles.quickToolBtn, { backgroundColor: palette.fill2 }]}
                onPress={openHistory}
                disabled={!ticketId}
              >
                <MaterialCommunityIcons name="history" size={15} color={palette.labelSecondary} />
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  maxFontSizeMultiplier={1.15}
                  style={[styles.quickToolText, { color: palette.labelSecondary }]}
                >
                  {t('兑换记录')}
                </Text>
              </ScalePressable>

              <ScalePressable
                style={[
                  styles.quickToolBtn,
                  { backgroundColor: palette.fill2 },
                  entering && { opacity: 0.5 },
                ]}
                onPress={openDeviceModal}
                disabled={entering}
              >
                <MaterialCommunityIcons
                  name="tune-variant"
                  size={15}
                  color={palette.labelSecondary}
                />
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  maxFontSizeMultiplier={1.15}
                  style={[styles.quickToolText, { color: palette.labelSecondary }]}
                >
                  {t('设备检查')}
                </Text>
              </ScalePressable>
            </View>
          </GlassSurface>

          {events.length > 0 ? (
            <View style={styles.toolbarWrap}>
              <View style={styles.filterRow}>
                <GlassSegmented
                  role="bar"
                  height={38}
                  frostedOnly
                  options={[
                    {
                      key: 'all',
                      label: `${t('全部场次')}${events.length ? ` ${events.length}` : ''}`,
                    },
                    {
                      key: 'mine',
                      label: `${t('我的预约')}${orderedCount ? ` ${orderedCount}` : ''}`,
                    },
                  ]}
                  value={filter}
                  onChange={(k) => setFilter(k === 'mine' ? 'mine' : 'all')}
                />
              </View>

              {groups.length > 1 ? (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.groupRow}
                >
                  <Pill
                    label={t('全部团体')}
                    selected={groupFilter === '0'}
                    onPress={() => setGroupFilter('0')}
                  />
                  {groups.map((g) => (
                    <Pill
                      key={g.groupId}
                      label={g.groupName}
                      selected={groupFilter === g.groupId}
                      onPress={() => setGroupFilter(g.groupId)}
                    />
                  ))}
                </ScrollView>
              ) : null}

              <SearchBar
                value={search}
                onChangeText={setSearch}
                placeholder={t('成员名 / 拼音 / 首字母')}
                style={styles.searchBar}
              />

              {!hasReservableOrOrdered ? (
                <View
                  style={[
                    styles.midnightHintBar,
                    { backgroundColor: palette.fill2, borderColor: palette.hairline },
                  ]}
                >
                  <MaterialCommunityIcons
                    name="clock-outline"
                    size={14}
                    color={palette.labelSecondary}
                  />
                  <Text style={[styles.midnightHintText, { color: palette.labelSecondary }]}>
                    {t('当日预约通道通常于 00:00 准时开放，请到点刷新查看')}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </FadeInView>
      ) : null,
    [
      balance,
      entering,
      events.length,
      filter,
      groupFilter,
      groups,
      hasReservableOrOrdered,
      hideLobbyChrome,
      openDeviceModal,
      openHistory,
      orderedCount,
      palette,
      search,
      signalColor,
      signalLabel,
      t,
      ticketId,
      ticketName,
    ],
  );

  // 所有 Hook 已声明完毕：通话中切换到全屏通话界面
  if (session) {
    return (
      <NetfaceCallView
        session={session}
        remainingSeconds={remainingSeconds}
        signalHealthy={signalStatus === 'connected'}
        remoteFirstFrame={remoteFirstFrame}
        frontCamera={frontCamera}
        speakerOn={speakerOn}
        audioRoute={audioRoute}
        fitMode={fitMode}
        localLargeCorner={localLargeCorner}
        adminAudioEnabled={adminAudioEnabled}
        audioHealth={memberAudioHealth}
        audioRecovering={audioRecovering}
        endingBusy={endingBusy}
        onRecoverAudio={() => {
          void recoverMemberAudio('restart', true);
        }}
        onToggleAdminAudio={() => {
          adminAudioUserTouchedRef.current = true;
          const next = !adminAudioEnabledRef.current;
          adminAudioEnabledRef.current = next;
          setAdminAudioEnabled(next);
          AsyncStorage.setItem('yaya_netface_admin_audio_v1', next ? '1' : '0').catch(() => {});
          syncAudioNow();
        }}
        onToggleMic={() => {
          const cur = sessionRef.current;
          if (!cur || cur.ending) return;
          const updated: NetfaceCallSession = { ...cur, muted: !cur.muted };
          sessionRef.current = updated;
          setSession(updated);
          syncAudioNow(updated);
        }}
        onToggleCamera={() => {
          const cur = sessionRef.current;
          if (!cur || cur.ending) return;
          const nextCam = !cur.camera;
          const updated: NetfaceCallSession = { ...cur, camera: nextCam };
          sessionRef.current = updated;
          setSession(updated);
          enableNetfaceCamera(nextCam);
        }}
        onFlipCamera={() => {
          const next = !frontCamera;
          setFrontCamera(next);
          frontCameraRef.current = next;
          setNetfaceFrontCamera(next);
        }}
        onToggleSpeaker={() => {
          if (
            audioRoute === 'bluetooth' ||
            audioRoute === 'headphone' ||
            audioRoute === 'airplay' ||
            audioRoute === 'usb'
          ) {
            showToast(t('当前已连接外部音频设备'));
            return;
          }
          const next = !speakerOn;
          setSpeakerOn(next);
          setNetfaceSpeakerRoute(next);
        }}
        onToggleFitMode={() => setFitMode((prev) => (prev === 'fit' ? 'fill' : 'fit'))}
        onToggleLocalSize={() => setLocalLargeCorner((prev) => !prev)}
        onHangup={confirmAndQuit}
      />
    );
  }

  const emptyNode = !token ? (
    <EmptyState
      icon="account-key-outline"
      title={t('需要登录口袋账号')}
      hint={t('现场互动需要登录后查看，请先在账号设置登录口袋48')}
    />
  ) : error && events.length === 0 ? (
    <ErrorState title={t('加载失败')} hint={error} onAction={() => void loadLobby(true)} />
  ) : loading && !loadedOnce ? (
    <View style={styles.skeletonWrap}>
      <GlassSurface radius={20} role="card" style={styles.summary}>
        <View style={styles.skeletonSummaryInner}>
          <Skeleton width="42%" height={12} />
          <Skeleton width="68%" height={20} style={{ marginTop: 10 }} />
          <Skeleton width="35%" height={24} style={{ marginTop: 10 }} />
          <View style={styles.skeletonTools}>
            <Skeleton width="31%" height={34} radius={12} />
            <Skeleton width="31%" height={34} radius={12} />
            <Skeleton width="31%" height={34} radius={12} />
          </View>
        </View>
      </GlassSurface>
      {[0, 1, 2].map((i) => (
        <GlassSurface key={i} radius={20} role="card" style={styles.card}>
          <View style={styles.cardInner}>
            <View style={styles.memberRow}>
              <Skeleton width={42} height={42} radius={21} />
              <View style={{ flex: 1 }}>
                <Skeleton width="46%" height={15} />
                <Skeleton width="62%" height={11} style={{ marginTop: 8 }} />
              </View>
            </View>
            <View style={styles.infoRow}>
              <Skeleton width="45%" height={24} radius={8} />
              <Skeleton width="45%" height={24} radius={8} />
            </View>
          </View>
        </GlassSurface>
      ))}
    </View>
  ) : (
    <EmptyState
      icon="handshake-outline"
      title={filter === 'mine' ? t('还没有预约') : t('暂无云握手场次')}
      hint={
        filter === 'mine'
          ? t('预约成功后会显示在这里')
          : `${t('活动开放后，可在这里选择成员并预约，或点击上方活动名称粘贴链接跳转。')}\n${t(
              '当日预约通道通常于 00:00 准时开放，请到点刷新查看',
            )}`
      }
    />
  );

  const modalEntryCall =
    activeEntryCall && activeEntryCall.eventId !== dismissedEntryId ? activeEntryCall : null;

  return (
    <View style={styles.container}>
      <ScreenHeader
        title={t('云握手')}
        right={
          <HeaderAction
            label={t('刷新')}
            onPress={() => void loadLobby(true)}
            disabled={loading}
            loading={loading}
          />
        }
      />
      {token && midnightSecs !== null ? (
        <View
          style={[
            styles.midnightBanner,
            { backgroundColor: palette.tintSoft, borderColor: palette.tintBorder },
          ]}
        >
          <View style={styles.midnightBannerLeft}>
            <MaterialCommunityIcons name="timer-outline" size={15} color={palette.tint} />
            <Text style={[styles.midnightBannerText, { color: palette.tint }]} numberOfLines={1}>
              {t('00:00 放号倒计时 {time}', { time: formatCountdownMmSs(midnightSecs) })}
            </Text>
          </View>
          <ScalePressable
            onPress={() => void loadLobby(true)}
            disabled={loading}
            pressedScale={0.95}
            activeOpacity={0.82}
            style={[styles.midnightRefreshBtn, { backgroundColor: palette.tint }]}
            accessibilityRole="button"
            accessibilityLabel={t('立即刷新')}
          >
            {loading ? (
              <ActivityIndicator size="small" color={palette.onTint} />
            ) : (
              <Text style={[styles.midnightRefreshText, { color: palette.onTint }]}>
                {t('立即刷新')}
              </Text>
            )}
          </ScalePressable>
        </View>
      ) : null}
      <PerfFlatList
        data={visibleEvents}
        extraData={`${activeEntryCall?.eventId || ''}:${entrySecondsLeft}:${entryCallsRef.current.size}`}
        keyExtractor={(row) => row.eventId}
        renderItem={renderEvent}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={emptyNode}
        contentContainerStyle={{ flexGrow: 1, paddingBottom: listBottomInset }}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={7}
        refreshControl={
          <AppRefreshControl
            refreshing={loading && loadedOnce}
            onRefresh={() => void loadLobby(true)}
          />
        }
      />

      <NetfaceActivityModal
        visible={activityModalOpen}
        tickets={tickets}
        currentTicketId={ticketId}
        linkInput={activityLinkInput}
        onChangeLinkInput={setActivityLinkInput}
        onSelectTicket={(id) => switchActivity(id)}
        onOpenByInput={(id) => {
          setActivityLinkInput('');
          switchActivity(id);
        }}
        onErrorToast={showToast}
        onClose={() => setActivityModalOpen(false)}
      />

      <NetfaceReserveModal
        target={reserveTarget}
        balance={balance}
        ticketTime={ticketTime}
        maxTpNum={maxTpNum}
        count={reserveCount}
        busy={!!busyId}
        onChangeCount={setReserveCount}
        onConfirm={() => void confirmReserve()}
        onClose={() => setReserveTarget(null)}
      />

      <NetfaceRedeemModal
        visible={redeemOpen}
        value={redeemKey}
        busy={redeemBusy}
        onChangeText={setRedeemKey}
        onConfirm={() => void submitRedeem()}
        onClose={() => setRedeemOpen(false)}
      />

      <NetfaceHistoryModal
        visible={historyOpen}
        items={historyItems}
        loading={historyLoading}
        error={historyError}
        onLoadMore={() => void loadHistory(false)}
        onClose={() => setHistoryOpen(false)}
      />

      <NetfaceEntryCallModal
        entryCall={modalEntryCall}
        secondsLeft={entrySecondsLeft}
        entering={entering}
        onJoin={() => {
          if (!modalEntryCall) return;
          const found = eventsRef.current.find((v) => v.eventId === modalEntryCall.eventId);
          if (found) void joinEvent(found);
        }}
        onDismiss={() => {
          if (modalEntryCall) setDismissedEntryId(modalEntryCall.eventId);
        }}
      />

      <NetfaceDeviceModal
        visible={deviceModalVisible}
        onClose={() => setDeviceModalVisibleState(false)}
        onBusyChange={handleDeviceBusyChange}
        adminAudioEnabled={adminAudioEnabled}
        onToggleAdminAudio={(next) => {
          adminAudioUserTouchedRef.current = true;
          adminAudioEnabledRef.current = next;
          setAdminAudioEnabled(next);
          AsyncStorage.setItem('yaya_netface_admin_audio_v1', next ? '1' : '0').catch(() => {});
          syncAudioNow();
        }}
      />

      <NetfaceExperimentalModal
        visible={experimentalOpen}
        onBack={() => {
          setExperimentalOpen(false);
          navigation.goBack();
        }}
        onContinue={(dontShowAgain) => {
          setExperimentalOpen(false);
          if (dontShowAgain) {
            AsyncStorage.setItem(NETFACE_EXPERIMENTAL_ACK_KEY, '1').catch(() => {});
          }
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  skeletonWrap: { paddingTop: 4 },
  skeletonSummaryInner: { padding: 14 },
  skeletonTools: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 14,
  },

  summary: { marginHorizontal: 12, marginBottom: 10 },
  summaryInner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 12,
  },
  summaryTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  summaryTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
    minWidth: 0,
  },
  summaryLabel: { fontSize: 11, fontFamily: fontFamily.system },
  untestedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  untestedText: { fontSize: 10, fontFamily: fontFamily.system, fontWeight: '700' },
  signalBadge: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0 },
  signalDot: { width: 7, height: 7, borderRadius: 3.5, borderCurve: 'continuous' },
  signalText: { fontSize: 11, fontWeight: '700' },
  activitySwitchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 34,
    marginTop: 4,
  },
  activityTitle: { fontSize: 16, fontFamily: fontFamily.system, fontWeight: '800', flexShrink: 1 },
  balanceRow: { flexDirection: 'row', alignItems: 'baseline', gap: 4, marginTop: 8 },
  balanceValue: { fontSize: 22, fontWeight: '800' },
  quickToolRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  quickToolBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    minHeight: 36,
    paddingHorizontal: 6,
    paddingVertical: 8,
    borderRadius: 12,
    borderCurve: 'continuous',
  },
  quickToolText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    flexShrink: 1,
  },

  toolbarWrap: { paddingBottom: 10, gap: 8 },
  filterRow: { paddingHorizontal: 12 },
  groupRow: { paddingHorizontal: 12, gap: 8 },
  searchBar: { marginHorizontal: 12 },
  midnightHintBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginHorizontal: 12,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  midnightHintText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 16,
    fontFamily: fontFamily.system,
  },
  midnightBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginHorizontal: 12,
    marginBottom: 8,
    paddingLeft: 12,
    paddingRight: 8,
    paddingVertical: 7,
    borderRadius: 999,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  midnightBannerLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  midnightBannerText: {
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  midnightRefreshBtn: {
    minWidth: 68,
    minHeight: 28,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  midnightRefreshText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '800',
  },

  card: { marginHorizontal: 12, marginBottom: 10 },
  cardInner: { padding: 13 },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  avatar: { width: 42, height: 42, borderRadius: 21, borderCurve: 'continuous' },
  avatarFallback: { alignItems: 'center', justifyContent: 'center' },
  memberName: { fontSize: 15, fontFamily: fontFamily.system, fontWeight: '800' },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
    marginTop: 3,
  },
  teamTag: {
    fontSize: 10,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  statusText: { fontSize: 11, fontWeight: '700', flexShrink: 1 },
  callRemainText: { fontSize: 11, fontWeight: '800' },
  orderTag: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderCurve: 'continuous',
  },

  infoRow: { flexDirection: 'row', gap: 10, marginTop: 10 },
  infoCol: { flex: 1, minWidth: 0 },
  infoLabel: { fontSize: 10, marginBottom: 2 },
  infoValue: { fontSize: 12, fontWeight: '700' },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: 12 },
  btnPrimary: {
    minWidth: 96,
    minHeight: 38,
    borderRadius: 12,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  btnGhost: {
    minWidth: 96,
    minHeight: 38,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
});

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Reanimated, {
  Easing as REasing,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import {
  NavigationProp,
  RouteProp,
  useIsFocused,
  useNavigation,
  useRoute,
} from '@react-navigation/native';
import Video from 'react-native-video';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import ScreenHeader, { getScreenHeaderOffset } from '../components/ScreenHeader';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { HeaderAction } from '../components/HeaderAction';
import MemberPicker from '../components/MemberPicker';
import { GlassSurface } from '../components/GlassSurface';
import { GlassSegmented } from '../components/GlassSegmented';
import { ScalePressable } from '../components/Motion';
import { NetworkImage } from '../components/NetworkImage';
import { Skeleton } from '../components/Skeleton';
import { EmptyState, ErrorState } from '../components/StateViews';
import { RoomGateCard } from '../components/RoomGateCard';
import { RootStackParamList } from '../navigation/types';
import { Member } from '../types';
import pocketApi from '../api/pocket48';
import { fetchMemberRadioStream } from '../services/radio';
import { buildPocketHeaders } from '../player';
import {
  LiveExoView,
  onRadioControlRequested,
  onRadioStopRequested,
  startRadioForeground,
  stopRadioForeground,
} from '../native/LivePlayer';
import { isNativeExoDisabled } from '../native/RadioExo';
import { isOnMicRecorderAvailable, updateNativeOnMicRecordUrl } from '../native/OnMicRecorder';
import { startOnMicRecordingSession, stopOnMicRecordingSession } from '../services/onMicRecorder';
import {
  claimAudioFocus,
  registerAudioHandler,
  releaseAudioFocus,
  setRadioForegroundActive,
} from '../services/audioFocus';
import { useMemberStore, useUiStore } from '../store';
import { useMiniPlayerStore } from '../store/miniPlayerStore';
import { useOnMicStore } from '../store/onMicStore';
import { isRecordingForMember, useOnMicRecordStore } from '../store/onMicRecordStore';
import { useI18n } from '../i18n';
import { fontFamily, radii, usePalette } from '../theme';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { useDockInset } from '../hooks/useDockInset';
import { formatDuration } from '../utils/format';
import { errorMessage } from '../utils/data';
import { hapticSelection } from '../utils/haptics';
import {
  isRoomPermissionDeniedError,
  parseRoomGateResponse,
  RoomGateInfo,
} from '../utils/roomGate';

type RoomMode = 'big' | 'small';
type RadioRoute = RouteProp<RootStackParamList, 'RoomRadioScreen'>;

const STREAM_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const EQ_REST_SCALES = [0.28, 0.36, 0.44, 0.36, 0.28] as const;
const EQ_PEAK_SCALES = [0.68, 0.96, 1.0, 0.88, 0.64] as const;
const EQ_DURATIONS = [340, 290, 260, 320, 370] as const;

function shortName(member?: Member | null): string {
  if (!member?.ownerName) return '';
  const parts = String(member.ownerName).split('-').filter(Boolean);
  return parts[parts.length - 1] || member.ownerName;
}

function formatBytes(bytes: number): string {
  const n = Math.max(0, Number(bytes) || 0);
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${Math.round(n)} B`;
}

function RadioEqBar({
  active,
  reduceMotion,
  restScale,
  peakScale,
  duration,
  color,
}: {
  active: boolean;
  reduceMotion: boolean;
  restScale: number;
  peakScale: number;
  duration: number;
  color: string;
}) {
  const scaleY = useSharedValue(active && reduceMotion ? (restScale + peakScale) / 2 : restScale);

  useEffect(() => {
    cancelAnimation(scaleY);
    if (!active) {
      scaleY.value = reduceMotion
        ? restScale
        : withTiming(restScale, { duration: 220, easing: REasing.out(REasing.quad) });
      return;
    }
    if (reduceMotion) {
      scaleY.value = (restScale + peakScale) / 2;
      return;
    }
    scaleY.value = restScale;
    scaleY.value = withRepeat(
      withSequence(
        withTiming(peakScale, { duration, easing: REasing.inOut(REasing.sin) }),
        withTiming(restScale, { duration: duration + 40, easing: REasing.inOut(REasing.sin) }),
      ),
      -1,
      false,
    );
    return () => cancelAnimation(scaleY);
  }, [active, duration, peakScale, reduceMotion, restScale, scaleY]);

  const barStyle = useAnimatedStyle(() => ({
    transform: [{ scaleY: scaleY.value }],
  }));

  return (
    <Reanimated.View
      style={[
        styles.eqBar,
        {
          backgroundColor: color,
          opacity: active ? 0.92 : 0.35,
        },
        barStyle,
      ]}
    />
  );
}

const ListeningDurationText = React.memo(function ListeningDurationText({
  active,
  visible = true,
  resetEpoch,
  prefix,
  style,
}: {
  active: boolean;
  visible?: boolean;
  resetEpoch: number;
  prefix?: string;
  style: any;
}) {
  const [sec, setSec] = useState(0);
  const accMsRef = useRef(0);
  const startedAtRef = useRef<number | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    accMsRef.current = 0;
    startedAtRef.current = activeRef.current ? Date.now() : null;
    setSec(0);
  }, [resetEpoch]);

  useEffect(() => {
    if (active) {
      if (startedAtRef.current == null) {
        startedAtRef.current = Date.now();
      }
    } else if (startedAtRef.current != null) {
      accMsRef.current += Math.max(0, Date.now() - startedAtRef.current);
      startedAtRef.current = null;
      setSec(Math.floor(accMsRef.current / 1000));
    }
  }, [active]);

  useEffect(() => {
    if (!active || !visible) return;
    const sync = () => {
      const elapsed =
        accMsRef.current +
        (startedAtRef.current != null ? Math.max(0, Date.now() - startedAtRef.current) : 0);
      const next = Math.floor(elapsed / 1000);
      setSec((prev) => (prev === next ? prev : next));
    };
    sync();
    const timer = setInterval(sync, 1000);
    return () => clearInterval(timer);
  }, [active, visible]);

  return (
    <Text style={style}>{prefix ? `${prefix}${formatDuration(sec)}` : formatDuration(sec)}</Text>
  );
});

export function RoomRadioSkeleton() {
  const palette = usePalette();
  return (
    <GlassSurface
      role="card"
      radius={28}
      frostedOnly
      style={[styles.stageCard, { backgroundColor: 'transparent', borderColor: palette.hairline }]}
    >
      <View style={styles.stageTopRow}>
        <Skeleton width={108} height={26} radius={13} />
        <Skeleton width={68} height={24} radius={12} />
      </View>
      <View style={styles.discCenter}>
        <Skeleton width={136} height={136} radius={68} />
        <Skeleton width={120} height={18} radius={9} style={styles.skelLineLg} />
        <Skeleton width={168} height={14} radius={7} style={styles.skelLineSm} />
      </View>
      <View style={styles.heroCluster}>
        <Skeleton width={50} height={50} radius={25} />
        <Skeleton width={68} height={68} radius={34} />
        <Skeleton width={50} height={50} radius={25} />
      </View>
    </GlassSurface>
  );
}

const RadioRecordingStatusPill = React.memo(function RadioRecordingStatusPill({
  dangerColor,
  t,
}: {
  dangerColor: string;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const status = useOnMicRecordStore((s) => s.status);
  const elapsedMs = useOnMicRecordStore((s) => s.elapsedMs);
  const bytesWritten = useOnMicRecordStore((s) => s.bytesWritten);
  const recTime = formatDuration(Math.floor((elapsedMs || 0) / 1000));
  const recSize = formatBytes(bytesWritten || 0);
  return (
    <View style={[styles.statusBadge, { backgroundColor: 'rgba(255,59,48,0.14)' }]}>
      <View style={[styles.statusDot, { backgroundColor: dangerColor }]} />
      <Text style={[styles.statusBadgeText, { color: dangerColor }]} numberOfLines={1}>
        {status === 'reconnecting'
          ? t('正在重连录音流 · {time}', { time: recTime })
          : t('正在录制 · {time} · {size}', { time: recTime, size: recSize })}
      </Text>
    </View>
  );
});

export default function RoomRadioScreen() {
  const route = useRoute<RadioRoute>();
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const isFocused = useIsFocused();
  const [appActive, setAppActive] = useState(
    () => !AppState.currentState || AppState.currentState === 'active',
  );
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      setAppActive(nextState === 'active');
    });
    return () => sub.remove();
  }, []);
  const animActive = isFocused && appActive;
  const palette = usePalette();
  const { t } = useI18n();
  const { reduceMotion } = useAccessibilityPrefs();
  const bottomInset = useDockInset(24, false, 'RoomRadioScreen');
  const insets = useSafeAreaInsets();
  const headerOffset = getScreenHeaderOffset(insets.top);
  const members = useMemberStore((s) => s.members);
  const showToast = useUiStore((s) => s.showToast);

  const initialMember = route.params?.member || null;
  const initialMode: RoomMode = route.params?.initialMode === 'small' ? 'small' : 'big';
  const initialStreamUrl = String(route.params?.streamUrl || '').trim();

  const [selectedMember, setSelectedMember] = useState<Member | null>(initialMember);
  const [roomMode, setRoomMode] = useState<RoomMode>(initialMode);
  const [pickerOpen, setPickerOpen] = useState<boolean>(!initialMember);
  const [radioUrl, setRadioUrl] = useState<string>(initialStreamUrl);
  const [loading, setLoading] = useState<boolean>(false);
  const [playing, setPlaying] = useState<boolean>(Boolean(initialStreamUrl));
  const [muted, setMuted] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [statusText, setStatusText] = useState<string>(initialStreamUrl ? t('语音流已连接') : '');
  const [timerEpoch, setTimerEpoch] = useState<number>(0);

  const [roomGate, setRoomGate] = useState<Exclude<RoomGateInfo, { kind: 'open' }> | null>(null);
  const [roomGateAnswer, setRoomGateAnswer] = useState<string>('');
  const [roomGateSubmitting, setRoomGateSubmitting] = useState<boolean>(false);
  const [roomGateError, setRoomGateError] = useState<string>('');

  const [recordBusy, setRecordBusy] = useState<boolean>(false);

  const mountedRef = useRef(true);
  const reqRef = useRef(0);
  const handingOffToMiniRef = useRef(false);
  const roomGateRef = useRef(roomGate);
  roomGateRef.current = roomGate;
  const selectedMemberRef = useRef(selectedMember);
  selectedMemberRef.current = selectedMember;
  const roomModeRef = useRef(roomMode);
  roomModeRef.current = roomMode;
  const radioUrlRef = useRef(radioUrl);
  radioUrlRef.current = radioUrl;
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const loadMemberRef = useRef<
    (member: Member, mode?: RoomMode, opts?: { silentRefresh?: boolean }) => Promise<void>
  >(async () => {});

  const pulse = useSharedValue(0);

  // 补充从成员库同步最新大小房间 ID
  useEffect(() => {
    setSelectedMember((prev) => {
      if (!prev) return prev;
      const hit = members.find(
        (m) =>
          String(m.id || '') === String(prev.id || '') ||
          (!!prev.channelId && String(m.channelId || '') === String(prev.channelId)),
      );
      if (!hit) return prev;
      if (
        hit.channelId === prev.channelId &&
        hit.yklzId === prev.yklzId &&
        hit.serverId === prev.serverId &&
        hit.avatar === prev.avatar
      ) {
        return prev;
      }
      return { ...prev, ...hit };
    });
  }, [members]);

  const liveMemberId = String(selectedMember?.id || selectedMember?.userId || '');
  const resolvedEntry = useOnMicStore((s) => (liveMemberId ? s.onMic[liveMemberId] : undefined));
  const bigVoiceActive = Boolean(resolvedEntry?.bigVoice);
  const smallVoiceActive = Boolean(resolvedEntry?.smallVoice);

  const isRecordingCurrent = useOnMicRecordStore((s) =>
    isRecordingForMember(s, liveMemberId, roomMode),
  );
  const recordingOtherMember = useOnMicRecordStore((s) =>
    s.status !== 'idle' && s.member && !isRecordingForMember(s, liveMemberId, roomMode)
      ? s.member
      : null,
  );
  const recordingOtherMode = useOnMicRecordStore((s) =>
    s.status !== 'idle' && s.member && !isRecordingForMember(s, liveMemberId, roomMode)
      ? s.mode
      : null,
  );
  const isRecordingOther = Boolean(recordingOtherMember);

  // 音频焦点 & 后台前台服务同步
  useEffect(() => {
    const unregister = registerAudioHandler('radio', (reason) => {
      if (reason === 'mini') return;
      setPlaying(false);
      setMuted(true);
      setRadioForegroundActive(false);
      stopRadioForeground();
    });
    return () => {
      mountedRef.current = false;
      unregister();
      if (!handingOffToMiniRef.current) {
        setRadioForegroundActive(false);
        stopRadioForeground();
        releaseAudioFocus('radio');
      }
    };
  }, []);

  useEffect(() => {
    if (!radioUrl || !selectedMember || !playing) {
      setRadioForegroundActive(false);
      if (!playing) {
        stopRadioForeground();
        releaseAudioFocus('radio');
      }
      return;
    }
    claimAudioFocus('radio');
    setRadioForegroundActive(true);
    const modeLabel = roomMode === 'small' ? t('小房间') : t('大房间');
    startRadioForeground(
      {
        title: shortName(selectedMember) || selectedMember.ownerName,
        artist: `${modeLabel} · ${t('纯音频')}`,
        album: t('房间电台'),
        cover: selectedMember.avatar,
        isPlaying: !muted,
        position: 0,
        duration: 0,
      },
      true,
    );
  }, [muted, playing, radioUrl, roomMode, selectedMember, t]);

  // 系统通知栏播放控制回调
  useEffect(() => {
    const unsubStop = onRadioStopRequested(() => {
      if (!mountedRef.current) return;
      setPlaying(false);
      setRadioForegroundActive(false);
      stopRadioForeground();
      releaseAudioFocus('radio');
      if (useOnMicRecordStore.getState().status !== 'idle') {
        setStatusText(t('已停止收听，录音仍在后台继续'));
      }
    });
    const unsubCtrl = onRadioControlRequested((action) => {
      if (!mountedRef.current) return;
      if (action === 'stop') {
        setPlaying(false);
        setRadioForegroundActive(false);
        stopRadioForeground();
        releaseAudioFocus('radio');
        return;
      }
      if (action === 'play') {
        if (radioUrlRef.current) {
          setMuted(false);
          setPlaying(true);
        }
        return;
      }
      if (action === 'pause') {
        setPlaying(false);
        return;
      }
      if (action === 'play_pause') {
        if (radioUrlRef.current) {
          setPlaying((prev) => !prev);
        }
      }
    });
    return () => {
      unsubStop();
      unsubCtrl();
    };
  }, [t]);

  // 声波扩散与均衡器动画（仅在前台聚焦且播放中运行，省电丝滑）
  const waveActive = animActive && Boolean(radioUrl) && playing && !muted;
  const stagePulsing = animActive && (waveActive || isRecordingCurrent);

  useEffect(() => {
    if (!stagePulsing || reduceMotion) {
      cancelAnimation(pulse);
      pulse.value = 0;
      return;
    }
    pulse.value = 0;
    pulse.value = withRepeat(
      withTiming(1, { duration: 2100, easing: REasing.out(REasing.quad) }),
      -1,
      false,
    );
    return () => cancelAnimation(pulse);
  }, [pulse, reduceMotion, stagePulsing]);

  const pulseRingStyle = useAnimatedStyle(() => ({
    transform: [{ scale: interpolate(pulse.value, [0, 1], [1, 1.18]) }],
    opacity: interpolate(pulse.value, [0, 0.35, 1], [0.42, 0.24, 0]),
  }));

  const loadMember = useCallback(
    async (
      member: Member,
      mode: RoomMode = roomModeRef.current,
      opts?: { silentRefresh?: boolean },
    ) => {
      const silentRefresh = Boolean(opts?.silentRefresh);
      const reqId = ++reqRef.current;

      setSelectedMember(member);
      setRoomMode(mode);
      if (!silentRefresh) {
        setPickerOpen(false);
        setLoading(true);
        setError('');
        setRoomGate(null);
        setRoomGateError('');
        setStatusText(t('正在获取电台地址…'));
        setTimerEpoch((n) => n + 1);
      }

      try {
        const res = await fetchMemberRadioStream(member, mode, { allowFallbackMode: false });
        if (!mountedRef.current || reqRef.current !== reqId) return;

        const nextUrl = String(res.url || '').trim();
        if (!nextUrl) {
          if (!silentRefresh) {
            setRadioUrl('');
            setPlaying(false);
            setError(t('该房间当前没有开启语音电台'));
            setStatusText('');
          }
          return;
        }

        const resolvedMode = res.mode;
        setRoomMode(resolvedMode);
        setRadioUrl(nextUrl);
        setError('');
        setRoomGate(null);
        setPlaying(true);
        setMuted(false);
        setStatusText(t('语音流已连接'));

        const recState = useOnMicRecordStore.getState();
        if (
          recState.status !== 'idle' &&
          recState.sessionId &&
          isRecordingForMember(recState, member.id, resolvedMode)
        ) {
          updateNativeOnMicRecordUrl(recState.sessionId, nextUrl);
        }
      } catch (err: any) {
        if (!mountedRef.current || reqRef.current !== reqId) return;

        if (!silentRefresh && mode === 'small' && isRoomPermissionDeniedError(err)) {
          const smallCid = String(member.yklzId || '').trim();
          if (smallCid) {
            try {
              const gateRes = await pocketApi.getRoomGateInfo(smallCid);
              if (!mountedRef.current || reqRef.current !== reqId) return;
              const gate = parseRoomGateResponse(gateRes);
              if (gate.kind !== 'open') {
                setRadioUrl('');
                setPlaying(false);
                setError('');
                setRoomGate(gate);
                return;
              }
            } catch {}
          }
        }

        if (!silentRefresh) {
          setRadioUrl('');
          setPlaying(false);
          const msg =
            String(err?.code || '') === 'NO_CHANNEL'
              ? mode === 'small'
                ? t('这个成员没有小房间')
                : t('这个成员没有大房间')
              : errorMessage(err) || t('官方电台资源暂不可用，可点击右上角刷新重试');
          setError(msg);
          setStatusText('');
        }
      } finally {
        if (mountedRef.current && reqRef.current === reqId && !silentRefresh) {
          setLoading(false);
        }
      }
    },
    [t],
  );

  loadMemberRef.current = loadMember;

  // 路由带参自动连接电台
  useEffect(() => {
    const member = route.params?.member;
    const mode: RoomMode = route.params?.initialMode === 'small' ? 'small' : 'big';
    const hintedUrl = String(route.params?.streamUrl || '').trim();
    if (!member) return;

    setSelectedMember(member);
    setRoomMode(mode);
    setPickerOpen(false);
    setError('');
    setRoomGate(null);
    setTimerEpoch((n) => n + 1);

    if (hintedUrl) {
      setRadioUrl(hintedUrl);
      setPlaying(true);
      setMuted(false);
      setLoading(false);
      setStatusText(t('语音流已连接'));
      return;
    }

    void loadMemberRef.current(member, mode);
  }, [route.params?.member, route.params?.initialMode, route.params?.streamUrl, t]);

  // 播放期间每 5 分钟静默续期流地址
  useEffect(() => {
    if (!playing || !radioUrl || !selectedMember) return;
    const timer = setInterval(() => {
      const m = selectedMemberRef.current;
      if (m && playingRef.current) {
        void loadMemberRef.current(m, roomModeRef.current, { silentRefresh: true });
      }
    }, STREAM_REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [playing, radioUrl, selectedMember]);

  const switchRoomMode = useCallback(
    (nextMode: RoomMode) => {
      if (nextMode === roomMode) return;
      hapticSelection();
      setRoomMode(nextMode);
      if (selectedMember) {
        void loadMember(selectedMember, nextMode);
      }
    },
    [loadMember, roomMode, selectedMember],
  );

  const handleSubmitRoomGate = useCallback(async () => {
    const gate = roomGateRef.current;
    const member = selectedMemberRef.current;
    if (!gate || gate.kind !== 'question' || !member || roomGateSubmitting) return;
    const answer = roomGateAnswer.trim();
    if (!answer) {
      setRoomGateError(t('请先输入暗号答案'));
      return;
    }
    setRoomGateSubmitting(true);
    setRoomGateError('');
    try {
      await pocketApi.verifyRoomQuestionAnswer(gate.questionId, answer);
      Keyboard.dismiss();
      setRoomGate(null);
      setRoomGateAnswer('');
      setRoomGateError('');
      showToast(t('验证成功，正在获取小房间电台'));
      void loadMember(member, 'small');
    } catch (err) {
      setRoomGateError(errorMessage(err));
    } finally {
      setRoomGateSubmitting(false);
    }
  }, [loadMember, roomGateAnswer, roomGateSubmitting, showToast, t]);

  const handleStopPlayback = useCallback(() => {
    setPlaying(false);
    setMuted(false);
    setTimerEpoch((n) => n + 1);
    setStatusText(t('已暂停收听'));
    setRadioForegroundActive(false);
    stopRadioForeground();
    releaseAudioFocus('radio');
  }, [t]);

  const handleMinimizeToCapsule = useCallback(() => {
    if (!radioUrl || !selectedMember) return;
    const modeLabel = roomMode === 'small' ? t('小房间') : t('大房间');
    const title = `${shortName(selectedMember) || selectedMember.ownerName} · ${modeLabel}`;
    handingOffToMiniRef.current = true;
    useMiniPlayerStore.getState().open({
      url: radioUrl,
      title,
      cover: selectedMember.avatar,
      isLive: true,
      audioOnly: true,
      radioRefresh: { member: selectedMember, mode: roomMode },
      backTo: {
        screen: 'RoomRadioScreen',
        mode: 'live',
        playUrl: radioUrl,
        playTitle: title,
        playCover: selectedMember.avatar,
        radioMember: selectedMember,
        radioMode: roomMode,
      },
    });
    navigation.goBack();
  }, [navigation, radioUrl, roomMode, selectedMember, t]);

  const handleToggleRecording = useCallback(async () => {
    if (!selectedMember || recordBusy) return;
    if (isRecordingCurrent) {
      setRecordBusy(true);
      try {
        await stopOnMicRecordingSession('user');
      } finally {
        if (mountedRef.current) setRecordBusy(false);
      }
      return;
    }
    if (!isOnMicRecorderAvailable()) {
      showToast(t('当前版本或平台暂不支持上麦录制'));
      return;
    }
    setRecordBusy(true);
    try {
      await startOnMicRecordingSession(selectedMember, roomMode, radioUrl || undefined);
    } catch (err: any) {
      showToast(errorMessage(err) || t('开始后台录制'));
    } finally {
      if (mountedRef.current) setRecordBusy(false);
    }
  }, [isRecordingCurrent, radioUrl, recordBusy, roomMode, selectedMember, showToast, t]);

  const handleStreamError = useCallback(
    (msg?: string) => {
      if (!mountedRef.current) return;
      setPlaying(false);
      setError(msg || t('官方电台资源暂不可用，可点击右上角刷新重试'));
      setStatusText('');
    },
    [t],
  );

  const headerTitle = selectedMember
    ? `${shortName(selectedMember)} · ${t('上麦')}`
    : t('房间电台');

  const modeOptions = useMemo(
    () => [
      {
        key: 'big',
        label: bigVoiceActive ? `${t('大房间')} · LIVE` : t('大房间'),
      },
      {
        key: 'small',
        label: smallVoiceActive ? `${t('小房间')} · LIVE` : t('小房间'),
      },
    ],
    [bigVoiceActive, smallVoiceActive, t],
  );

  const renderStatusPill = () => {
    if (isRecordingCurrent) {
      return <RadioRecordingStatusPill dangerColor={palette.danger} t={t} />;
    }
    if (muted && playing) {
      return (
        <View style={[styles.statusBadge, { backgroundColor: 'rgba(255,159,10,0.14)' }]}>
          <MaterialCommunityIcons name="volume-off" size={13} color={palette.warning} />
          <Text style={[styles.statusBadgeText, { color: palette.warning }]} numberOfLines={1}>
            {t('已静音')}
          </Text>
        </View>
      );
    }
    if (playing) {
      return (
        <View style={[styles.statusBadge, { backgroundColor: palette.tintSoft }]}>
          <View style={[styles.statusDot, { backgroundColor: palette.tint }]} />
          <Text style={[styles.statusBadgeText, { color: palette.tint }]} numberOfLines={1}>
            {t('正在收听')}
          </Text>
        </View>
      );
    }
    return (
      <View style={[styles.statusBadge, { backgroundColor: palette.fill2 }]}>
        <MaterialCommunityIcons
          name="pause-circle-outline"
          size={13}
          color={palette.labelSecondary}
        />
        <Text style={[styles.statusBadgeText, { color: palette.labelSecondary }]} numberOfLines={1}>
          {t('暂停')}
        </Text>
      </View>
    );
  };

  const renderStage = () => {
    if (!selectedMember) {
      return (
        <GlassSurface
          role="card"
          radius={26}
          frostedOnly
          style={[
            styles.emptyCard,
            { backgroundColor: 'transparent', borderColor: palette.hairline },
          ]}
        >
          <EmptyState
            icon="radio-tower"
            title={t('收听房间连麦')}
            hint={t('点击「大房间」或「小房间」标签可直达对应语音')}
          />
        </GlassSurface>
      );
    }

    if (loading && !radioUrl) {
      return <RoomRadioSkeleton />;
    }

    if (roomGate) {
      return (
        <RoomGateCard
          gate={roomGate}
          answer={roomGateAnswer}
          onChangeAnswer={(val) => {
            setRoomGateAnswer(val);
            if (roomGateError) setRoomGateError('');
          }}
          submitting={roomGateSubmitting}
          error={roomGateError}
          onSubmitAnswer={() => void handleSubmitRoomGate()}
          onRetry={() => void loadMember(selectedMember, roomMode)}
          onBackToBig={roomMode === 'small' ? () => switchRoomMode('big') : undefined}
          bottomPadding={0}
          scrollable={false}
        />
      );
    }

    if (error && !radioUrl) {
      return (
        <GlassSurface
          role="card"
          radius={26}
          frostedOnly
          style={[
            styles.emptyCard,
            { backgroundColor: 'transparent', borderColor: palette.hairline },
          ]}
        >
          <ErrorState
            title={t('音频流暂不可用')}
            hint={error}
            actionLabel={t('重连')}
            onAction={() => void loadMember(selectedMember, roomMode)}
          />
          <View style={styles.errorExtraRow}>
            {roomMode === 'small' ? (
              <ScalePressable
                pressedScale={0.95}
                onPress={() => switchRoomMode('big')}
                style={[styles.secondaryActionPill, { backgroundColor: palette.tintSoft }]}
              >
                <MaterialCommunityIcons name="swap-horizontal" size={15} color={palette.tint} />
                <Text style={[styles.secondaryActionText, { color: palette.tint }]}>
                  {t('切回大房间')}
                </Text>
              </ScalePressable>
            ) : null}
            <ScalePressable
              pressedScale={0.95}
              onPress={() => {
                hapticSelection();
                setPickerOpen(true);
              }}
              style={[styles.secondaryActionPill, { backgroundColor: palette.fill2 }]}
            >
              <MaterialCommunityIcons
                name="account-switch-outline"
                size={15}
                color={palette.label}
              />
              <Text style={[styles.secondaryActionText, { color: palette.label }]}>
                {t('切换成员')}
              </Text>
            </ScalePressable>
          </View>
        </GlassSurface>
      );
    }

    const modeTitle = roomMode === 'small' ? t('小房间') : t('大房间');
    const teamParts = [selectedMember.groupName, selectedMember.team].filter(Boolean);
    const subtitle = [modeTitle, ...teamParts].join(' · ');

    return (
      <View style={styles.stageWrap}>
        {/* 主舞台卡片 */}
        <GlassSurface
          role="card"
          radius={28}
          style={[
            styles.stageCard,
            {
              backgroundColor: 'transparent',
              borderColor: palette.hairline,
            },
          ]}
        >
          {/* 状态与收听时长顶栏 */}
          <View style={styles.stageTopRow}>
            {renderStatusPill()}
            <View style={styles.telemetryGroup}>
              {resolvedEntry && resolvedEntry.onMicCount > 0 ? (
                <View style={[styles.metaTag, { backgroundColor: palette.fill2 }]}>
                  <MaterialCommunityIcons name="microphone" size={12} color={palette.tint} />
                  <Text style={[styles.metaTagText, { color: palette.labelSecondary }]}>
                    {t('{n} 人在麦', { n: resolvedEntry.onMicCount })}
                  </Text>
                </View>
              ) : null}
              <View style={[styles.metaTag, { backgroundColor: palette.fill2 }]}>
                <ListeningDurationText
                  active={playing && Boolean(radioUrl)}
                  visible={animActive}
                  resetEpoch={timerEpoch}
                  style={[styles.timerText, { color: palette.labelSecondary }]}
                />
              </View>
            </View>
          </View>

          {/* 声波光环与头像唱片 */}
          <View style={styles.discCenter}>
            <View style={styles.discHaloWrap}>
              {stagePulsing && !reduceMotion ? (
                <Reanimated.View
                  pointerEvents="none"
                  style={[
                    styles.pulseRing,
                    {
                      borderColor: isRecordingCurrent ? palette.danger : palette.tint,
                      backgroundColor: isRecordingCurrent
                        ? 'rgba(255,59,48,0.08)'
                        : palette.tintSoft,
                    },
                    pulseRingStyle,
                  ]}
                />
              ) : null}
              <View
                style={[
                  styles.discRing,
                  {
                    borderColor: isRecordingCurrent
                      ? palette.danger
                      : waveActive
                        ? palette.tint
                        : palette.hairline,
                    backgroundColor: palette.surfaceElevated,
                  },
                ]}
              >
                {selectedMember.avatar ? (
                  <NetworkImage
                    source={{ uri: selectedMember.avatar }}
                    style={styles.discAvatar}
                    resizeMode="cover"
                    thumbnail={360}
                  />
                ) : (
                  <View
                    style={[
                      styles.discAvatar,
                      styles.discFallback,
                      { backgroundColor: palette.fill2 },
                    ]}
                  >
                    <MaterialCommunityIcons name="radio" size={44} color={palette.tint} />
                  </View>
                )}
              </View>
              <View
                style={[
                  styles.discBadge,
                  {
                    backgroundColor: isRecordingCurrent ? palette.danger : palette.tint,
                    borderColor: palette.surfaceElevated,
                  },
                ]}
              >
                <MaterialCommunityIcons
                  name={isRecordingCurrent ? 'radiobox-marked' : 'headphones'}
                  size={12}
                  color={palette.onTint}
                />
                <Text style={[styles.discBadgeText, { color: palette.onTint }]}>
                  {isRecordingCurrent ? 'REC' : t('纯音频')}
                </Text>
              </View>
            </View>

            {/* 7段均衡器微动条 */}
            <View style={styles.eqRow} accessibilityElementsHidden>
              {EQ_REST_SCALES.map((restScale, i) => (
                <RadioEqBar
                  key={i}
                  active={waveActive}
                  reduceMotion={reduceMotion}
                  restScale={restScale}
                  peakScale={EQ_PEAK_SCALES[i]}
                  duration={EQ_DURATIONS[i]}
                  color={
                    isRecordingCurrent
                      ? palette.danger
                      : waveActive
                        ? palette.tint
                        : palette.labelTertiary
                  }
                />
              ))}
            </View>

            {/* 成员名与频道副标题 */}
            <Text style={[styles.memberTitle, { color: palette.label }]} numberOfLines={1}>
              {selectedMember.ownerName}
            </Text>
            <Text style={[styles.memberSub, { color: palette.labelSecondary }]} numberOfLines={1}>
              {subtitle}
            </Text>
            {statusText ? (
              <Text
                style={[styles.streamCaption, { color: palette.labelTertiary }]}
                numberOfLines={2}
              >
                {statusText}
              </Text>
            ) : null}
          </View>

          {/* 主控三键：静音 / 播放暂停 / 胶囊小窗 */}
          <View style={styles.heroCluster}>
            <View style={styles.clusterSideItem}>
              <ScalePressable
                pressedScale={0.92}
                disabled={!radioUrl}
                onPress={() => {
                  hapticSelection();
                  setMuted((v) => !v);
                }}
                accessibilityRole="button"
                accessibilityLabel={muted ? t('取消静音') : t('静音')}
                style={[
                  styles.circleAction,
                  {
                    backgroundColor: muted ? 'rgba(255,159,10,0.16)' : palette.fill2,
                    borderColor: muted ? palette.warning : palette.hairline,
                  },
                ]}
              >
                <MaterialCommunityIcons
                  name={muted ? 'volume-off' : 'volume-high'}
                  size={22}
                  color={muted ? palette.warning : palette.label}
                />
              </ScalePressable>
              <Text
                style={[styles.clusterLabel, { color: palette.labelSecondary }]}
                numberOfLines={1}
              >
                {muted ? t('取消静音') : t('静音')}
              </Text>
            </View>

            <View style={styles.clusterCenterItem}>
              <ScalePressable
                pressedScale={0.94}
                disabled={loading}
                onPress={() => {
                  hapticSelection();
                  if (playing) {
                    setPlaying(false);
                  } else if (radioUrl) {
                    setPlaying(true);
                  } else {
                    void loadMember(selectedMember, roomMode);
                  }
                }}
                accessibilityRole="button"
                accessibilityLabel={playing ? t('暂停') : t('继续播放')}
                style={[
                  styles.heroPlayBtn,
                  {
                    backgroundColor: palette.tint,
                    opacity: loading ? 0.65 : 1,
                  },
                ]}
              >
                <MaterialCommunityIcons
                  name={playing ? 'pause' : 'play'}
                  size={32}
                  color={palette.onTint}
                />
              </ScalePressable>
              <Text style={[styles.clusterLabel, { color: palette.label }]} numberOfLines={1}>
                {playing ? t('暂停') : t('继续播放')}
              </Text>
            </View>

            <View style={styles.clusterSideItem}>
              <ScalePressable
                pressedScale={0.92}
                disabled={!radioUrl}
                onPress={() => {
                  hapticSelection();
                  handleMinimizeToCapsule();
                }}
                accessibilityRole="button"
                accessibilityLabel={t('胶囊')}
                style={[
                  styles.circleAction,
                  {
                    backgroundColor: palette.fill2,
                    borderColor: palette.hairline,
                    opacity: radioUrl ? 1 : 0.45,
                  },
                ]}
              >
                <MaterialCommunityIcons
                  name="picture-in-picture-bottom-right-outline"
                  size={21}
                  color={palette.label}
                />
              </ScalePressable>
              <Text
                style={[styles.clusterLabel, { color: palette.labelSecondary }]}
                numberOfLines={1}
              >
                {t('胶囊')}
              </Text>
            </View>
          </View>
        </GlassSurface>

        {/* 工具扩展坞：录制 / 重连 / 停止 */}
        <GlassSurface
          role="card"
          radius={22}
          frostedOnly
          style={[
            styles.dockCard,
            { backgroundColor: 'transparent', borderColor: palette.hairline },
          ]}
        >
          <View style={styles.dockGrid}>
            <ScalePressable
              pressedScale={0.96}
              disabled={recordBusy}
              onPress={() => {
                hapticSelection();
                void handleToggleRecording();
              }}
              accessibilityRole="button"
              accessibilityLabel={isRecordingCurrent ? t('停止录制') : t('录制')}
              style={[
                styles.dockBtn,
                {
                  backgroundColor: isRecordingCurrent ? 'rgba(255,59,48,0.14)' : palette.fill2,
                  borderColor: isRecordingCurrent ? palette.danger : 'transparent',
                },
              ]}
            >
              {recordBusy ? (
                <ActivityIndicator
                  size="small"
                  color={isRecordingCurrent ? palette.danger : palette.tint}
                />
              ) : (
                <MaterialCommunityIcons
                  name={isRecordingCurrent ? 'stop-circle' : 'record-circle-outline'}
                  size={20}
                  color={palette.danger}
                />
              )}
              <Text
                style={[
                  styles.dockBtnText,
                  { color: isRecordingCurrent ? palette.danger : palette.label },
                ]}
                numberOfLines={1}
              >
                {isRecordingCurrent ? t('停止录制') : t('录制')}
              </Text>
            </ScalePressable>

            <ScalePressable
              pressedScale={0.96}
              disabled={loading}
              onPress={() => {
                hapticSelection();
                void loadMember(selectedMember, roomMode);
              }}
              accessibilityRole="button"
              accessibilityLabel={t('重连')}
              style={[styles.dockBtn, { backgroundColor: palette.fill2 }]}
            >
              {loading ? (
                <ActivityIndicator size="small" color={palette.tint} />
              ) : (
                <MaterialCommunityIcons name="refresh" size={20} color={palette.label} />
              )}
              <Text style={[styles.dockBtnText, { color: palette.label }]} numberOfLines={1}>
                {t('重连')}
              </Text>
            </ScalePressable>

            <ScalePressable
              pressedScale={0.96}
              disabled={!playing && !radioUrl}
              onPress={() => {
                hapticSelection();
                handleStopPlayback();
              }}
              accessibilityRole="button"
              accessibilityLabel={t('停止')}
              style={[
                styles.dockBtn,
                {
                  backgroundColor: palette.fill2,
                  opacity: playing || radioUrl ? 1 : 0.45,
                },
              ]}
            >
              <MaterialCommunityIcons name="stop" size={20} color={palette.label} />
              <Text style={[styles.dockBtnText, { color: palette.label }]} numberOfLines={1}>
                {t('停止')}
              </Text>
            </ScalePressable>
          </View>

          <View style={[styles.dockFooter, { borderTopColor: palette.hairline }]}>
            <ScalePressable
              pressedScale={0.96}
              onPress={() =>
                navigation.navigate('ProfileScreen', {
                  memberId: selectedMember.id,
                  member: selectedMember,
                })
              }
              style={styles.footerLinkBtn}
            >
              <MaterialCommunityIcons
                name="account-outline"
                size={15}
                color={palette.labelSecondary}
              />
              <Text
                style={[styles.footerLinkText, { color: palette.labelSecondary }]}
                numberOfLines={1}
              >
                {t('成员主页')}
              </Text>
            </ScalePressable>

            <View style={[styles.footerDivider, { backgroundColor: palette.hairline }]} />

            <ScalePressable
              pressedScale={0.96}
              onPress={() => navigation.navigate('DownloadScreen')}
              style={styles.footerLinkBtn}
            >
              <MaterialCommunityIcons
                name="tray-arrow-down"
                size={15}
                color={isRecordingCurrent ? palette.danger : palette.labelSecondary}
              />
              <Text
                style={[
                  styles.footerLinkText,
                  { color: isRecordingCurrent ? palette.danger : palette.labelSecondary },
                ]}
                numberOfLines={1}
              >
                {t('下载管理')}
              </Text>
            </ScalePressable>
          </View>
        </GlassSurface>

        {/* 状态说明条 */}
        {playing && Platform.OS === 'android' ? (
          <View style={styles.keepAliveRow}>
            <MaterialCommunityIcons
              name="shield-check-outline"
              size={13}
              color={palette.labelTertiary}
            />
            <ListeningDurationText
              active={playing && Boolean(radioUrl)}
              visible={animActive}
              resetEpoch={timerEpoch}
              prefix={`${t('后台保活已开启')} · ${t('收听时长')} `}
              style={[styles.keepAliveText, { color: palette.labelTertiary }]}
            />
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <View style={styles.container}>
      <ScreenHeader
        floating
        title={headerTitle}
        right={
          <View style={styles.headerActions}>
            <HeaderAction
              icon={pickerOpen ? 'chevron-up' : 'account-switch-outline'}
              label={pickerOpen ? t('收起') : t('切换成员')}
              onPress={() => {
                hapticSelection();
                setPickerOpen((v) => !v);
              }}
            />
            <HeaderAction
              label={t('刷新')}
              loading={loading}
              disabled={!selectedMember || loading}
              onPress={() => {
                if (!selectedMember) return;
                hapticSelection();
                void loadMember(selectedMember, roomMode);
              }}
            />
          </View>
        }
      />

      {/* 隐藏原生音频引擎 */}
      {radioUrl ? (
        Platform.OS === 'android' && LiveExoView && !isNativeExoDisabled() ? (
          <LiveExoView
            key={radioUrl}
            style={styles.hiddenPlayer}
            url={radioUrl}
            audioOnly
            paused={!playing}
            muted={muted}
            onError={(e) => handleStreamError(e?.nativeEvent?.message)}
          />
        ) : (
          <Video
            key={radioUrl}
            source={{ uri: radioUrl, headers: buildPocketHeaders() }}
            paused={!playing}
            muted={muted}
            playInBackground
            playWhenInactive
            ignoreSilentSwitch="ignore"
            style={styles.hiddenPlayer}
            onLoad={() => setStatusText(t('语音流已连接'))}
            onError={(e: any) =>
              handleStreamError(e?.error?.errorString || e?.error?.localizedDescription)
            }
            onEnd={() => handleStopPlayback()}
          />
        )
      ) : null}

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingTop: headerOffset + 6, paddingBottom: bottomInset },
        ]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {/* 可折叠选人面板 */}
        {!selectedMember || pickerOpen ? (
          <GlassSurface
            role="card"
            radius={22}
            frostedOnly
            style={[
              styles.pickerCard,
              { backgroundColor: 'transparent', borderColor: palette.hairline },
            ]}
          >
            <MemberPicker
              compact
              activeOnly
              selectedMember={selectedMember}
              onSelect={(m) => void loadMember(m, roomMode)}
            />
          </GlassSurface>
        ) : null}

        {/* 大小房间切换 */}
        {selectedMember ? (
          <View style={styles.modeSwitchWrap}>
            <GlassSegmented
              role="bar"
              height={38}
              frostedOnly
              options={modeOptions}
              value={roomMode}
              onChange={(val) => switchRoomMode(val === 'small' ? 'small' : 'big')}
            />
          </View>
        ) : null}

        {/* 跨成员录制提示 */}
        {isRecordingOther && recordingOtherMember ? (
          <GlassSurface
            role="chip"
            radius={16}
            frostedOnly
            style={[
              styles.conflictBanner,
              { backgroundColor: 'rgba(255,59,48,0.10)', borderColor: 'rgba(255,59,48,0.28)' },
            ]}
          >
            <MaterialCommunityIcons name="radiobox-marked" size={16} color={palette.danger} />
            <Text style={[styles.conflictText, { color: palette.label }]} numberOfLines={1}>
              {t('当前 {name} 正在后台录制（{mode}）', {
                name: shortName(recordingOtherMember) || recordingOtherMember.ownerName,
                mode: recordingOtherMode === 'small' ? t('小房间') : t('大房间'),
              })}
            </Text>
            <ScalePressable
              pressedScale={0.94}
              onPress={() => {
                hapticSelection();
                void stopOnMicRecordingSession('user');
              }}
              style={[styles.conflictStopBtn, { backgroundColor: palette.danger }]}
            >
              <Text style={[styles.conflictStopText, { color: palette.onTint }]}>{t('停止')}</Text>
            </ScalePressable>
          </GlassSurface>
        ) : null}

        {renderStage()}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  hiddenPlayer: {
    position: 'absolute',
    width: 1,
    height: 1,
    opacity: 0,
  },
  scroll: { flex: 1 },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: 16,
    paddingTop: 6,
    gap: 12,
  },
  pickerCard: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  modeSwitchWrap: {
    marginTop: 2,
  },
  conflictBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  conflictText: {
    flex: 1,
    minWidth: 0,
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    includeFontPadding: false,
  },
  conflictStopBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  conflictStopText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },
  stageWrap: {
    gap: 12,
  },
  stageCard: {
    padding: 18,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 18,
  },
  stageTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    flexShrink: 1,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    borderCurve: 'continuous',
  },
  statusBadgeText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
    fontVariant: ['tabular-nums'],
  },
  telemetryGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  metaTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  metaTagText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    includeFontPadding: false,
  },
  timerText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  discCenter: {
    alignItems: 'center',
    paddingVertical: 6,
  },
  discHaloWrap: {
    width: 158,
    height: 158,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pulseRing: {
    position: 'absolute',
    width: 142,
    height: 142,
    borderRadius: 71,
    borderCurve: 'continuous',
    borderWidth: 2,
  },
  discRing: {
    width: 138,
    height: 138,
    borderRadius: 69,
    borderCurve: 'continuous',
    borderWidth: 2.5,
    padding: 3,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  discAvatar: {
    width: 126,
    height: 126,
    borderRadius: 63,
    borderCurve: 'continuous',
  },
  discFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  discBadge: {
    position: 'absolute',
    bottom: 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 3.5,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    borderWidth: 2,
  },
  discBadgeText: {
    fontSize: 10.5,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    includeFontPadding: false,
  },
  eqRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    height: 24,
    marginTop: 12,
  },
  eqBar: {
    width: 3.5,
    height: 20,
    borderRadius: 2,
    borderCurve: 'continuous',
  },
  memberTitle: {
    marginTop: 10,
    fontSize: 21,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    textAlign: 'center',
    includeFontPadding: false,
  },
  memberSub: {
    marginTop: 4,
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    textAlign: 'center',
    includeFontPadding: false,
  },
  streamCaption: {
    marginTop: 4,
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    textAlign: 'center',
    includeFontPadding: false,
  },
  heroCluster: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-evenly',
    paddingTop: 4,
  },
  clusterSideItem: {
    alignItems: 'center',
    gap: 6,
    paddingTop: 8,
    minWidth: 68,
  },
  clusterCenterItem: {
    alignItems: 'center',
    gap: 6,
    minWidth: 80,
  },
  circleAction: {
    width: 52,
    height: 52,
    borderRadius: 26,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroPlayBtn: {
    width: 68,
    height: 68,
    borderRadius: 34,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  clusterLabel: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    includeFontPadding: false,
  },
  dockCard: {
    padding: 12,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  dockGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  dockBtn: {
    flex: 1,
    minHeight: 56,
    borderRadius: 16,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 6,
  },
  dockBtnText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },
  dockFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerLinkBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 4,
  },
  footerLinkText: {
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    includeFontPadding: false,
  },
  footerDivider: {
    width: StyleSheet.hairlineWidth,
    height: 16,
  },
  keepAliveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingTop: 2,
  },
  keepAliveText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  emptyCard: {
    padding: 20,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  errorExtraRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 10,
  },
  secondaryActionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  secondaryActionText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    includeFontPadding: false,
  },
  skelLineLg: { marginTop: 16 },
  skelLineSm: { marginTop: 8 },
});

import React, { useState, useEffect, useRef } from 'react';
import { View, Text, StyleSheet, Platform, Animated, Easing, Keyboard } from 'react-native';
import Video from 'react-native-video';
import pocketApi from '../api/pocket48';
import { Member } from '../types';
import MemberPicker from '../components/MemberPicker';
import ScreenHeader from '../components/ScreenHeader';
import { RoomGateCard } from '../components/RoomGateCard';
import { useI18n } from '../i18n';
import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { RootStackParamList } from '../navigation/types';
import { useMiniPlayerStore } from '../store/miniPlayerStore';
import { useMemberStore, useUiStore } from '../store';
import { useSystemInsets } from '../hooks/useSafeAreaInsets';
import {
  isRoomChannelMissingError,
  isRoomPermissionDeniedError,
  type RoomGateInfo,
} from '../utils/roomGate';
import { isRecordingForMember, useOnMicRecordStore } from '../store/onMicRecordStore';
import { startOnMicRecordingSession, stopOnMicRecordingSession } from '../services/onMicRecorder';
import { ScalePressable } from '../components/Motion';
import { CenterSpinner } from '../components/Loaders';
import { EmptyState, ErrorState } from '../components/StateViews';
import { Pill } from '../components/Pill';
import { NetworkImage } from '../components/NetworkImage';
import { Skeleton } from '../components/Skeleton';
import { errorMessage } from '../utils/data';
import { formatVoiceTime } from '../utils/voiceBar';
import { fetchMemberRadioStream } from '../services/radio';
import {
  claimAudioFocus,
  registerAudioHandler,
  releaseAudioFocus,
  setRadioForegroundActive,
} from '../services/audioFocus';
import {
  LiveExoView,
  startRadioForeground,
  stopRadioForeground,
  onRadioStopRequested,
  onRadioControlRequested,
} from '../native/LivePlayer';
import { ensureNotificationPermission } from '../utils/notifications';
import { logWarn } from '../utils/runtimeLog';
import { usePalette, makeShadows, fontFamily } from '../theme';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { GlassSurface } from '../components/GlassSurface';
import { isRtmpUrl } from '../player/resolve/streamResolver';
import { buildPocketHeaders } from '../player';

function formatRecSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

export default function RoomRadioScreen() {
  const palette = usePalette();
  const shadows = makeShadows(palette.name === 'dark');
  const { t } = useI18n();
  const route = useRoute<RouteProp<RootStackParamList, 'RoomRadioScreen'>>();
  const navigation = useNavigation<any>();
  const insets = useSystemInsets();
  const showToast = useUiStore((s) => s.showToast);
  const [selectedMember, setSelectedMember] = useState<Member | null>(route.params?.member || null);
  const [radioUrl, setRadioUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');
  const [loadError, setLoadError] = useState('');
  const [roomGate, setRoomGate] = useState<Exclude<RoomGateInfo, { kind: 'open' }> | null>(null);
  const roomGateRef = useRef<Exclude<RoomGateInfo, { kind: 'open' }> | null>(null);
  roomGateRef.current = roomGate;
  const [roomGateAnswer, setRoomGateAnswer] = useState('');
  const [roomGateSubmitting, setRoomGateSubmitting] = useState(false);
  const [roomGateError, setRoomGateError] = useState('');
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [roomMode, setRoomMode] = useState<'big' | 'small'>(route.params?.initialMode || 'big');
  const [recBusy, setRecBusy] = useState(false);

  const recStatus = useOnMicRecordStore((s) => s.status);
  const recMember = useOnMicRecordStore((s) => s.member);
  const recMode = useOnMicRecordStore((s) => s.mode);
  const recElapsedMs = useOnMicRecordStore((s) => s.elapsedMs);
  const recBytesWritten = useOnMicRecordStore((s) => s.bytesWritten);

  const selectedMemberId = selectedMember
    ? String(selectedMember.id || selectedMember.userId || '')
    : '';
  const isRecordingThis = isRecordingForMember(
    { status: recStatus, member: recMember, mode: recMode },
    selectedMemberId,
    roomMode,
  );
  const isRecordingOther = recStatus !== 'idle' && Boolean(recMember) && !isRecordingThis;

  const selectedMemberRef = useRef<Member | null>(null);
  const radioUrlRef = useRef('');
  const roomModeRef = useRef<'big' | 'small'>(roomMode);
  const playingRef = useRef(false);
  const fetchingRef = useRef(false);
  const ownsForegroundRef = useRef(false);
  const handedOffToCapsuleRef = useRef(false);
  const autoRetryUsedRef = useRef(false);
  const lastParamKeyRef = useRef('');

  const startReqRef = useRef(0);
  const refreshTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  roomModeRef.current = roomMode;
  radioUrlRef.current = radioUrl;
  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);
  useEffect(() => {
    selectedMemberRef.current = selectedMember;
  }, [selectedMember]);

  const spinAnim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    let loop: Animated.CompositeAnimation | null = null;
    if (playing || isRecordingThis) {
      spinAnim.setValue(0);
      loop = Animated.loop(
        Animated.timing(spinAnim, {
          toValue: 1,
          duration: 8000,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
      );
      loop.start();
    } else {
      spinAnim.stopAnimation();
      spinAnim.setValue(0);
    }
    return () => {
      loop?.stop();
    };
  }, [isRecordingThis, playing, spinAnim]);
  const spinRotate = spinAnim.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  const syncNotification = (member: Member, mode: 'big' | 'small', isPlaying: boolean) => {
    ensureNotificationPermission()
      .then(() => {
        if (handedOffToCapsuleRef.current) return;
        startRadioForeground(
          {
            title: member.ownerName || '',
            artist: mode === 'small' ? t('小房间') : t('大房间'),
            isPlaying,
            position: 0,
            duration: 0,
          },
          true,
        );
      })
      .catch(() => {});
  };

  const applyStreamUrl = (url: string, member: Member, mode: 'big' | 'small') => {
    if (__DEV__) logWarn(`[radio] ${member.ownerName} ${mode} (rtmp=${isRtmpUrl(url)})`);
    handedOffToCapsuleRef.current = false;
    ownsForegroundRef.current = true;
    autoRetryUsedRef.current = false;
    claimAudioFocus('radio');
    setRadioForegroundActive(true);
    setRadioUrl(url);
    radioUrlRef.current = url;
    setStatus(t('已连接，正在缓冲...'));
    setPlaying(true);
    syncNotification(member, mode, true);
  };

  const scheduleStreamRefresh = () => {
    if (refreshTimer.current) return;
    refreshTimer.current = setInterval(
      () => {
        const m = selectedMemberRef.current;
        if (!m || !playingRef.current || fetchingRef.current) return;
        fetchingRef.current = true;
        fetchMemberRadioStream(m, roomModeRef.current)
          .then((res) => {
            if (!playingRef.current) return;
            if (res.url) {
              setRadioUrl((cur) => (cur && cur === res.url ? cur : res.url!));
              logWarn(`[radio] ${m.ownerName} 自动换流`);
            } else {
              logWarn(`[radio] ${m.ownerName} 后台刷新未拿到新流（保留当前）`);
            }
          })
          .catch((e: any) => logWarn(`[radio] 后台换流失败：${e?.message || String(e)}`))
          .finally(() => {
            fetchingRef.current = false;
          });
      },
      5 * 60 * 1000,
    );
  };

  const startRadio = async (
    inputMember: Member,
    opts: { instantUrl?: string; mode?: 'big' | 'small' } = {},
  ) => {
    const storeHit = useMemberStore
      .getState()
      .members.find((m) => String(m.id || '') === String(inputMember.id || ''));
    const member: Member = storeHit
      ? {
          ...inputMember,
          channelId:
            storeHit.channelId && storeHit.channelId !== '0'
              ? storeHit.channelId
              : inputMember.channelId,
          yklzId: storeHit.yklzId && storeHit.yklzId !== '0' ? storeHit.yklzId : inputMember.yklzId,
          serverId:
            storeHit.serverId && storeHit.serverId !== '0'
              ? storeHit.serverId
              : inputMember.serverId,
        }
      : inputMember;
    const mode = opts.mode ?? roomModeRef.current;
    const reqId = startReqRef.current + 1;
    startReqRef.current = reqId;
    handedOffToCapsuleRef.current = false;
    setSelectedMember(member);
    selectedMemberRef.current = member;
    setRoomMode(mode);
    roomModeRef.current = mode;
    setLoading(true);
    setStatus(t('获取电台地址...'));
    setLoadError('');
    setRoomGate(null);
    setRoomGateAnswer('');
    setRoomGateError('');
    setRoomGateSubmitting(false);

    if (opts.instantUrl) {
      applyStreamUrl(opts.instantUrl, member, mode);
      scheduleStreamRefresh();
      setLoading(false);

      fetchingRef.current = true;
      fetchMemberRadioStream(member, mode)
        .then((res) => {
          if (reqId !== startReqRef.current || !playingRef.current) return;
          if (res.url) setRadioUrl((cur) => (cur && cur === res.url ? cur : res.url!));
          else logWarn(`[radio] ${member.ownerName} 校验未拿到新流（秒开继续播放）`);
        })
        .catch(() => {})
        .finally(() => {
          fetchingRef.current = false;
        });
      return;
    }

    setRadioUrl('');
    radioUrlRef.current = '';
    setPlaying(false);
    try {
      const res = await fetchMemberRadioStream(member, mode);
      if (reqId !== startReqRef.current) return;
      const current = selectedMemberRef.current;
      if (!current || String(current.id) !== String(member.id) || roomModeRef.current !== mode) {
        return;
      }
      if (res.url) {
        applyStreamUrl(res.url, member, res.mode);
        scheduleStreamRefresh();
      } else {
        logWarn(`[radio] ${member.ownerName} ${mode} 未开启电台`);
        setStatus(t('该房间当前没有开启语音电台'));
      }
    } catch (error: any) {
      if (reqId !== startReqRef.current) return;
      if (mode === 'small' && isRoomChannelMissingError(error)) {
        const latestHit = useMemberStore
          .getState()
          .members.find((m) => String(m.id || '') === String(member.id || ''));
        if (latestHit) {
          setSelectedMember((prev) =>
            prev && String(prev.id) === String(latestHit.id)
              ? {
                  ...prev,
                  channelId: latestHit.channelId || prev.channelId,
                  yklzId: latestHit.yklzId,
                  serverId: latestHit.serverId || prev.serverId,
                }
              : prev,
          );
        }
        setRoomGate({ kind: 'missing', message: errorMessage(error), status: 500 });
        setLoadError('');
        setStatus('');
        return;
      }
      if (mode === 'small' && isRoomPermissionDeniedError(error)) {
        const latestHit = useMemberStore
          .getState()
          .members.find((m) => String(m.id || '') === String(member.id || ''));
        const latestSmallCid = String(latestHit?.yklzId || member.yklzId || '').trim();
        if (latestHit) {
          setSelectedMember((prev) =>
            prev && String(prev.id) === String(latestHit.id)
              ? {
                  ...prev,
                  channelId: latestHit.channelId || prev.channelId,
                  yklzId: latestHit.yklzId,
                  serverId: latestHit.serverId || prev.serverId,
                }
              : prev,
          );
        }
        const gate = latestSmallCid
          ? await pocketApi.getRoomGateInfo(latestSmallCid).catch(() => ({
              kind: 'forbidden' as const,
              message: errorMessage(error),
              status: 403,
            }))
          : ({
              kind: 'forbidden' as const,
              message: errorMessage(error),
              status: 403,
            } as Exclude<RoomGateInfo, { kind: 'open' }>);
        if (reqId !== startReqRef.current) return;
        setRoomGate(
          gate.kind === 'open'
            ? { kind: 'forbidden', message: errorMessage(error), status: 403 }
            : gate,
        );
        setLoadError('');
        setStatus('');
        return;
      }
      if (error?.code === 'NO_CHANNEL') {
        setLoadError(t('该成员缺少房间映射（channelId），已尝试自动解析仍未成功'));
        setStatus(t('获取失败：{error}', { error: t('缺少房间映射') }));
      } else {
        setLoadError(errorMessage(error));
        setStatus(t('获取失败：{error}', { error: errorMessage(error) }));
      }
    } finally {
      if (reqId === startReqRef.current) setLoading(false);
    }
  };

  const stopRadio = () => {
    startReqRef.current += 1;
    setLoading(false);
    if (refreshTimer.current) {
      clearInterval(refreshTimer.current);
      refreshTimer.current = null;
    }
    setPlaying(false);
    setRadioUrl('');
    radioUrlRef.current = '';
    setStatus(t('已停止'));
    setRoomGate(null);
    setRoomGateAnswer('');
    setRoomGateError('');
    setRoomGateSubmitting(false);
    if (ownsForegroundRef.current) {
      ownsForegroundRef.current = false;
      setRadioForegroundActive(false);
      stopRadioForeground();
    }
    releaseAudioFocus('radio');
    if (isRecordingThis) {
      showToast(t('已停止收听，录音仍在后台继续'));
    }
  };

  const handleSubmitRoomGateAnswer = async () => {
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
      void startRadio(member, { mode: 'small' });
    } catch (err) {
      setRoomGateError(errorMessage(err));
    } finally {
      setRoomGateSubmitting(false);
    }
  };

  const handleToggleRecord = async () => {
    if (!selectedMember || recBusy) return;
    if (isRecordingThis) {
      setRecBusy(true);
      try {
        await stopOnMicRecordingSession('user');
      } finally {
        setRecBusy(false);
      }
      return;
    }
    setRecBusy(true);
    try {
      const hintUrl =
        radioUrlRef.current &&
        selectedMemberId === String(selectedMember.id || selectedMember.userId || '')
          ? radioUrlRef.current
          : undefined;
      await startOnMicRecordingSession(selectedMember, roomMode, hintUrl);
    } catch (e: any) {
      showToast(errorMessage(e));
    } finally {
      setRecBusy(false);
    }
  };

  const toggleRadioPlaying = () => {
    const m = selectedMemberRef.current || selectedMember;
    const next = !playingRef.current;
    if (next) {
      if (m && radioUrlRef.current) {
        ownsForegroundRef.current = true;
        claimAudioFocus('radio');
        setRadioForegroundActive(true);
        syncNotification(m, roomModeRef.current, true);
      }
      setPlaying(true);
    } else {
      setPlaying(false);
      setRadioForegroundActive(false);
      releaseAudioFocus('radio');
      if (m) syncNotification(m, roomModeRef.current, false);
    }
  };

  const handlePlaybackError = (rawMessage: string) => {
    const m = selectedMemberRef.current;
    if (m && !autoRetryUsedRef.current) {
      autoRetryUsedRef.current = true;
      setStatus(t('获取电台地址...'));
      void fetchMemberRadioStream(m, roomModeRef.current)
        .then((res) => {
          if (res.url && selectedMemberRef.current?.id === m.id) {
            applyStreamUrl(res.url, m, res.mode);
            return;
          }
          setStatus(t('播放失败：{error}', { error: rawMessage.slice(0, 120) }));
        })
        .catch(() => {
          setStatus(t('播放失败：{error}', { error: rawMessage.slice(0, 120) }));
        });
      return;
    }
    setStatus(t('播放失败：{error}', { error: rawMessage.slice(0, 120) }));
  };

  const toCapsule = () => {
    const m = selectedMemberRef.current || selectedMember;
    const url = radioUrlRef.current || radioUrl;
    if (!m || !url) return;
    const mode = roomModeRef.current;
    const title = `${m.ownerName || ''} · ${t('上麦')}`;
    handedOffToCapsuleRef.current = true;
    ownsForegroundRef.current = false;
    lastParamKeyRef.current = '';
    startReqRef.current += 1;
    if (refreshTimer.current) {
      clearInterval(refreshTimer.current);
      refreshTimer.current = null;
    }
    setLoading(false);
    setPlaying(false);
    setRadioUrl('');
    radioUrlRef.current = '';
    releaseAudioFocus('radio');
    useMiniPlayerStore.getState().open({
      url,
      title,
      cover: m.avatar,
      isLive: true,
      audioOnly: true,
      radioRefresh: { member: m, mode },
      backTo: {
        screen: 'RoomRadioScreen',
        mode: 'live',
        playUrl: url,
        playTitle: title,
        playCover: m.avatar,
        radioMember: m,
        radioMode: mode,
      },
    });
    navigation.goBack();
  };

  const recStatusText = isRecordingThis
    ? recStatus === 'connecting'
      ? t('正在连接录音流…')
      : recStatus === 'reconnecting'
        ? t('正在重连录音流 · {time}', { time: formatVoiceTime(recElapsedMs / 1000) })
        : recStatus === 'finalizing'
          ? t('正在保存…')
          : t('正在录制 · {time} · {size}', {
              time: formatVoiceTime(recElapsedMs / 1000),
              size: formatRecSize(recBytesWritten),
            })
    : '';

  const subtitle = recStatusText
    ? recStatusText
    : muted
      ? t('已静音')
      : playing
        ? `${t('纯音频')} · ${t('正在播放')}`
        : status || t('暂无电台地址');

  const routeMember = route.params?.member;
  const routeMode = route.params?.initialMode || 'big';
  const routeUrl = route.params?.streamUrl || '';
  const paramKey = routeMember ? `${String(routeMember.id || '')}|${routeMode}|${routeUrl}` : '';

  useEffect(() => {
    if (!routeMember || !paramKey || lastParamKeyRef.current === paramKey) return;
    lastParamKeyRef.current = paramKey;
    startRadio(routeMember, { instantUrl: routeUrl, mode: routeMode });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramKey]);

  useEffect(() => {
    const offFocusAudio = registerAudioHandler('radio', (reason) => {
      if (reason === 'reset') {
        lastParamKeyRef.current = '';
      }
      if (!handedOffToCapsuleRef.current) {
        stopRadio();
      }
    });
    const offStop = onRadioStopRequested(() => {
      if (handedOffToCapsuleRef.current) return;
      if (playingRef.current || radioUrlRef.current || ownsForegroundRef.current) {
        stopRadio();
      }
    });
    const offCtrl = onRadioControlRequested((action) => {
      if (handedOffToCapsuleRef.current) return;
      if (!playingRef.current && !radioUrlRef.current && !ownsForegroundRef.current) return;
      if (action === 'stop') stopRadio();
      else if (action === 'play_pause') toggleRadioPlaying();
      else if (action === 'play' && !playingRef.current) toggleRadioPlaying();
      else if (action === 'pause' && playingRef.current) toggleRadioPlaying();
    });
    return () => {
      offFocusAudio();
      offStop();
      offCtrl();
      if (refreshTimer.current) {
        clearInterval(refreshTimer.current);
        refreshTimer.current = null;
      }
      if (!handedOffToCapsuleRef.current && ownsForegroundRef.current) {
        ownsForegroundRef.current = false;
        setRadioForegroundActive(false);
        stopRadioForeground();
        releaseAudioFocus('radio');
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const lowerRadioUrl = radioUrl.toLowerCase();
  const useNativeLiveExo =
    (isRtmpUrl(lowerRadioUrl) || lowerRadioUrl.includes('.flv')) &&
    Platform.OS === 'android' &&
    !!LiveExoView;

  return (
    <View style={styles.container}>
      <ScreenHeader title={t('房间电台')} />

      <View style={{ flex: 1 }}>
        <View style={styles.pickerWrap}>
          <MemberPicker
            compact
            selectedMember={selectedMember}
            onSelect={(m) => startRadio(m)}
            activeOnly
            placeholder={t('选择成员获取上麦音频...')}
          />
          <View style={styles.modeRow}>
            <Pill
              label={t('大房间')}
              selected={roomMode === 'big'}
              onPress={() => {
                setRoomMode('big');
                if (selectedMember) startRadio(selectedMember, { mode: 'big' });
              }}
            />
            <Pill
              label={t('小房间')}
              selected={roomMode === 'small'}
              onPress={() => {
                setRoomMode('small');
                if (selectedMember) startRadio(selectedMember, { mode: 'small' });
              }}
            />
          </View>
        </View>

        {isRecordingOther && recMember ? (
          <GlassSurface
            radius={16}
            role="card"
            style={[
              styles.otherRecBanner,
              { backgroundColor: 'transparent', borderColor: palette.danger },
            ]}
          >
            <MaterialCommunityIcons name="record-circle" size={16} color={palette.danger} />
            <Text style={[styles.otherRecText, { color: palette.label }]} numberOfLines={1}>
              {t('正在后台录制 {name} · {time}', {
                name: recMember.ownerName || '',
                time: formatVoiceTime(recElapsedMs / 1000),
              })}
            </Text>
            <ScalePressable
              onPress={() => startRadio(recMember, { mode: recMode })}
              pressedScale={0.94}
              style={[styles.otherRecBtn, { backgroundColor: palette.tintSoft }]}
            >
              <Text style={[styles.otherRecBtnText, { color: palette.tint }]}>{t('查看')}</Text>
            </ScalePressable>
            <ScalePressable
              onPress={() => void stopOnMicRecordingSession('user')}
              pressedScale={0.94}
              style={[styles.otherRecBtn, { backgroundColor: 'rgba(255,59,48,0.14)' }]}
            >
              <Text style={[styles.otherRecBtnText, { color: palette.danger }]}>{t('停止')}</Text>
            </ScalePressable>
          </GlassSurface>
        ) : null}

        {status && !loading ? (
          <View style={styles.statusWrap}>
            <View
              style={[
                styles.statusCapsule,
                {
                  backgroundColor: loadError ? 'rgba(255,59,48,0.12)' : palette.tintSoft,
                },
              ]}
            >
              <MaterialCommunityIcons
                name={loadError ? 'alert-circle-outline' : 'radio'}
                size={13}
                color={loadError ? palette.danger : palette.tint}
                style={{ marginRight: 4 }}
              />
              <Text
                style={[styles.statusText, { color: loadError ? palette.danger : palette.tint }]}
              >
                {status}
              </Text>
            </View>
          </View>
        ) : null}

        {roomGate && !loading ? (
          <RoomGateCard
            gate={roomGate}
            answer={roomGateAnswer}
            onChangeAnswer={(v) => {
              setRoomGateAnswer(v);
              if (roomGateError) setRoomGateError('');
            }}
            submitting={roomGateSubmitting}
            error={roomGateError}
            onSubmitAnswer={() => void handleSubmitRoomGateAnswer()}
            onRetry={() => selectedMember && void startRadio(selectedMember, { mode: 'small' })}
            onBackToBig={() => {
              setRoomMode('big');
              if (selectedMember) void startRadio(selectedMember, { mode: 'big' });
            }}
            bottomPadding={Math.max(24, insets.bottom + 24)}
          />
        ) : (
          <View style={styles.scroll}>
            <GlassSurface
              radius={22}
              role="card"
              style={[
                styles.playerCard,
                { backgroundColor: 'transparent', borderColor: palette.hairline },
                shadows.sm,
              ]}
            >
              {selectedMember ? (
                <View style={styles.coverWrap}>
                  {playing || isRecordingThis ? (
                    <Animated.View
                      pointerEvents="none"
                      style={[
                        styles.spinRing,
                        {
                          borderColor: isRecordingThis ? palette.danger : palette.tint,
                          transform: [{ rotate: spinRotate }],
                        },
                      ]}
                    />
                  ) : null}
                  <NetworkImage
                    source={{ uri: selectedMember.avatar }}
                    style={[styles.cover, { backgroundColor: palette.fill3 }]}
                    resizeMode="cover"
                  />
                  {isRecordingThis ? (
                    <View style={[styles.audioBadge, { backgroundColor: palette.danger }]}>
                      <MaterialCommunityIcons name="record-circle" size={12} color="#FFFFFF" />
                      <Text style={[styles.audioBadgeText, { color: '#FFFFFF' }]}>
                        {formatVoiceTime(recElapsedMs / 1000)}
                      </Text>
                    </View>
                  ) : playing ? (
                    <View style={[styles.audioBadge, { backgroundColor: palette.tint }]}>
                      <MaterialCommunityIcons name="headphones" size={12} color={palette.onTint} />
                      <Text style={[styles.audioBadgeText, { color: palette.onTint }]}>
                        {t('纯音频')}
                      </Text>
                    </View>
                  ) : null}
                </View>
              ) : (
                <View
                  style={[
                    styles.cover,
                    styles.coverPlaceholder,
                    { backgroundColor: palette.tintSoft },
                  ]}
                >
                  <MaterialCommunityIcons name="radio" size={44} color={palette.tint} />
                </View>
              )}

              <Text style={[styles.playerTitle, { color: palette.label }]} numberOfLines={1}>
                {selectedMember?.ownerName || t('选择成员')}
              </Text>
              <Text style={[styles.subtitle, { color: palette.labelSecondary }]} numberOfLines={1}>
                {subtitle}
              </Text>

              {loading ? (
                <View style={styles.inlineLoading}>
                  <CenterSpinner text={t('正在获取电台地址…')} />
                </View>
              ) : null}

              {!loading && loadError ? (
                <ErrorState
                  title={t('获取失败')}
                  hint={loadError}
                  onAction={() => selectedMember && startRadio(selectedMember)}
                  style={styles.inlineError}
                />
              ) : null}

              {!loading && !loadError && !selectedMember ? (
                <EmptyState
                  icon="broadcast"
                  title={t('搜索并选择成员')}
                  hint={t('选择成员获取房间上麦音频')}
                  style={styles.inlineEmpty}
                />
              ) : null}

              {!loading && !loadError && selectedMember && !radioUrl ? (
                <View style={styles.emptyActionRow}>
                  <ScalePressable
                    onPress={() => startRadio(selectedMember!)}
                    pressedScale={0.96}
                    style={[styles.fetchBtn, { backgroundColor: palette.tint }]}
                    activeOpacity={0.85}
                  >
                    <MaterialCommunityIcons
                      name="play"
                      size={20}
                      color={palette.onTint}
                      style={{ marginRight: 6 }}
                    />
                    <Text style={[styles.fetchBtnText, { color: palette.onTint }]}>
                      {t('开始播放')}
                    </Text>
                  </ScalePressable>
                  {Platform.OS === 'android' ? (
                    <ScalePressable
                      onPress={() => void handleToggleRecord()}
                      disabled={recBusy}
                      pressedScale={0.96}
                      style={[
                        styles.fetchBtn,
                        {
                          backgroundColor: isRecordingThis ? palette.danger : palette.fill2,
                        },
                      ]}
                      activeOpacity={0.85}
                    >
                      <MaterialCommunityIcons
                        name={isRecordingThis ? 'stop-circle' : 'record-circle-outline'}
                        size={19}
                        color={isRecordingThis ? '#FFFFFF' : palette.danger}
                        style={{ marginRight: 6 }}
                      />
                      <Text
                        style={[
                          styles.fetchBtnText,
                          { color: isRecordingThis ? '#FFFFFF' : palette.label },
                        ]}
                      >
                        {isRecordingThis ? t('停止录制') : t('开始后台录制')}
                      </Text>
                    </ScalePressable>
                  ) : null}
                </View>
              ) : null}

              {radioUrl ? (
                <>
                  <View style={styles.controlsRow}>
                    <ScalePressable
                      onPress={toggleRadioPlaying}
                      pressedScale={0.9}
                      style={[styles.primaryCtrl, { backgroundColor: palette.tint, ...shadows.sm }]}
                      activeOpacity={0.8}
                      accessibilityRole="button"
                    >
                      <MaterialCommunityIcons
                        name={playing ? 'pause' : 'play'}
                        size={26}
                        color={palette.onTint}
                      />
                    </ScalePressable>
                    <ScalePressable
                      onPress={() => startRadio(selectedMember!)}
                      pressedScale={0.9}
                      style={[styles.secondaryCtrl, { backgroundColor: palette.fill2 }]}
                      activeOpacity={0.7}
                    >
                      <MaterialCommunityIcons name="replay" size={20} color={palette.label} />
                      <Text style={[styles.secondaryCtrlText, { color: palette.label }]}>
                        {t('重播')}
                      </Text>
                    </ScalePressable>
                    <ScalePressable
                      onPress={() => setMuted((v) => !v)}
                      pressedScale={0.9}
                      style={[styles.secondaryCtrl, { backgroundColor: palette.fill2 }]}
                      activeOpacity={0.7}
                    >
                      <MaterialCommunityIcons
                        name={muted ? 'volume-off' : 'volume-high'}
                        size={20}
                        color={palette.label}
                      />
                      <Text style={[styles.secondaryCtrlText, { color: palette.label }]}>
                        {muted ? t('已静音') : t('静音')}
                      </Text>
                    </ScalePressable>
                    {Platform.OS === 'android' ? (
                      <ScalePressable
                        onPress={() => void handleToggleRecord()}
                        disabled={recBusy}
                        pressedScale={0.9}
                        style={[
                          styles.recCtrl,
                          {
                            backgroundColor: isRecordingThis
                              ? palette.danger
                              : 'rgba(255,59,48,0.12)',
                          },
                        ]}
                        activeOpacity={0.75}
                      >
                        <MaterialCommunityIcons
                          name={isRecordingThis ? 'stop-circle' : 'record-circle-outline'}
                          size={19}
                          color={isRecordingThis ? '#FFFFFF' : palette.danger}
                        />
                        <Text
                          style={[
                            styles.secondaryCtrlText,
                            { color: isRecordingThis ? '#FFFFFF' : palette.danger },
                          ]}
                        >
                          {isRecordingThis ? t('停止录制') : t('录制')}
                        </Text>
                      </ScalePressable>
                    ) : null}
                    <ScalePressable
                      onPress={stopRadio}
                      pressedScale={0.9}
                      style={[styles.secondaryCtrl, { backgroundColor: palette.fill2 }]}
                      activeOpacity={0.7}
                    >
                      <MaterialCommunityIcons name="stop" size={20} color={palette.label} />
                      <Text style={[styles.secondaryCtrlText, { color: palette.label }]}>
                        {t('停止')}
                      </Text>
                    </ScalePressable>

                    <ScalePressable
                      onPress={toCapsule}
                      pressedScale={0.9}
                      style={[styles.secondaryCtrl, { backgroundColor: palette.tintSoft }]}
                      activeOpacity={0.7}
                    >
                      <MaterialCommunityIcons name="microphone" size={20} color={palette.tint} />
                      <Text style={[styles.secondaryCtrlText, { color: palette.tint }]}>
                        {t('胶囊')}
                      </Text>
                    </ScalePressable>
                  </View>
                  {playing ? (
                    useNativeLiveExo && LiveExoView ? (
                      <LiveExoView
                        style={styles.hiddenPlayer}
                        url={radioUrl}
                        audioOnly
                        paused={!playing}
                        muted={muted}
                        key={radioUrl}
                        onSize={() => {
                          setStatus(t('正在播放'));
                        }}
                        onError={(e: any) =>
                          handlePlaybackError(String(e?.nativeEvent?.message || 'playback error'))
                        }
                      />
                    ) : (
                      <Video
                        source={{ uri: radioUrl, headers: buildPocketHeaders() }}
                        style={styles.hiddenPlayer}
                        paused={!playing}
                        muted={muted}
                        controls={false}
                        ignoreSilentSwitch="ignore"
                        playInBackground
                        playWhenInactive
                        onLoad={() => setStatus(t('正在播放'))}
                        onError={(e: any) => handlePlaybackError(JSON.stringify(e?.error || e))}
                        onEnd={() => {
                          setStatus(t('上麦已结束'));
                          setPlaying(false);
                          setRadioForegroundActive(false);
                          releaseAudioFocus('radio');
                        }}
                      />
                    )
                  ) : null}
                </>
              ) : null}
            </GlassSurface>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  pickerWrap: { padding: 16, paddingBottom: 4 },
  modeRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
  },
  otherRecBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 16,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  otherRecText: {
    flex: 1,
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  otherRecBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  otherRecBtnText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  statusWrap: { alignItems: 'center', paddingVertical: 6 },
  statusCapsule: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  statusText: { fontSize: 12, fontFamily: fontFamily.system, fontWeight: '600' },
  scroll: { flex: 1, paddingHorizontal: 16, paddingTop: 8 },
  playerCard: {
    borderRadius: 22,
    borderCurve: 'continuous',
    padding: 24,
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
  cover: { width: 120, height: 120, borderRadius: 14, borderCurve: 'continuous', marginTop: 8 },
  coverPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  coverWrap: { alignItems: 'center', justifyContent: 'center' },
  spinRing: {
    position: 'absolute',
    width: 132,
    height: 132,
    borderRadius: 18,
    borderCurve: 'continuous',
    borderWidth: 2,
    marginTop: 8,
  },
  audioBadge: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    left: 0,
    bottom: -6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  audioBadgeText: { fontSize: 10, fontFamily: fontFamily.system, fontWeight: '700' },
  playerTitle: { fontSize: 18, fontWeight: '700', marginTop: 16 },
  subtitle: { fontSize: 12, marginTop: 6, textAlign: 'center' },
  inlineLoading: { minHeight: 88 },
  inlineError: { paddingVertical: 20 },
  inlineEmpty: { paddingVertical: 20 },
  emptyActionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
    marginTop: 18,
  },
  fetchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 22,
    paddingVertical: 11,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  fetchBtnText: { fontSize: 14, fontFamily: fontFamily.system, fontWeight: '700' },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 22,
  },
  primaryCtrl: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryCtrl: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 11,
    height: 40,
    borderRadius: 20,
    borderCurve: 'continuous',
  },
  recCtrl: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 13,
    height: 40,
    borderRadius: 20,
    borderCurve: 'continuous',
  },
  secondaryCtrlText: { fontSize: 11, fontFamily: fontFamily.system, fontWeight: '600' },
  hiddenPlayer: { position: 'absolute', width: 1, height: 1, opacity: 0 },
});

export function RoomRadioSkeleton() {
  const palette = usePalette();
  return (
    <View style={{ padding: 16 }}>
      <Skeleton width="100%" height={40} radius={20} />
      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 8, marginTop: 12 }}>
        <Skeleton width={80} height={32} radius={999} />
        <Skeleton width={80} height={32} radius={999} />
      </View>
      <View style={{ marginTop: 16, alignItems: 'center' }}>
        <GlassSurface
          radius={22}
          role="card"
          frostedOnly
          style={{
            backgroundColor: 'transparent',
            borderColor: palette.innerStroke,
            padding: 24,
            width: '100%',
            alignItems: 'center',
          }}
        >
          <Skeleton width={120} height={120} radius={20} />
          <Skeleton width="40%" height={18} style={{ marginTop: 16 }} />
          <Skeleton width="25%" height={12} style={{ marginTop: 8 }} />
        </GlassSurface>
      </View>
    </View>
  );
}

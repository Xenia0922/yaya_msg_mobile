import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import pocketApi from '../../api/pocket48';
import {
  createNetfaceEngine,
  destroyNetfaceEngine,
  enableNetfaceCamera,
  getNetfaceAudioRoute,
  isNetfaceRtcAvailable,
  isNetfaceSpeedTestSupported,
  muteNetfaceMicrophone,
  NetfaceVideoView,
  onNetfaceAudioRouteChange,
  onNetfaceCapturedSoundLevel,
  onNetfaceDeviceException,
  onNetfaceFirstFrame,
  onNetfaceNetworkSpeedTestError,
  onNetfaceNetworkSpeedTestQuality,
  requestNetfacePermissions,
  setNetfaceSpeakerRoute,
  startNetfaceNetworkSpeedTest,
  startNetfacePreview,
  startNetfaceSoundLevel,
  stopNetfaceNetworkSpeedTest,
  stopNetfacePreview,
  stopNetfaceSoundLevel,
  setNetfaceFrontCamera,
  type NetfaceAudioRoute,
  type NetfaceSpeedTestQuality,
} from '../../native/NetfaceRtc';
import { claimAudioFocus, releaseAudioFocus } from '../../services/audioFocus';
import { setNetfacePipSuppressed } from '../../utils/pip';
import { logInfo, logWarn } from '../../utils/runtimeLog';
import { hapticSelection } from '../../utils/haptics';
import { fontFamily, usePalette } from '../../theme';
import { useI18n } from '../../i18n';
import { AppleModalCard } from '../AppleSheet';
import { GlassToggle } from '../GlassToggle';
import { ScalePressable } from '../Motion';

interface Props {
  visible: boolean;
  onClose: () => void;
  /** 设备检查占用 RTC 引擎/音频焦点时通知父组件，避免与 join 同时抢引擎。 */
  onBusyChange?: (busy: boolean) => void;
  adminAudioEnabled?: boolean;
  onToggleAdminAudio?: (next: boolean) => void;
}

const SOUND_BARS = 18;
const SPEED_TEST_DURATION_MS = 8000;
const SPEED_TEST_UPLINK_KBPS = 900;
const SPEED_TEST_DOWNLINK_KBPS = 1500;

function qualityRank(level: number): number {
  if (level >= 0 && level <= 4) return level;
  return -1;
}

export default function NetfaceDeviceModal({
  visible,
  onClose,
  onBusyChange,
  adminAudioEnabled = true,
  onToggleAdminAudio,
}: Props) {
  const palette = usePalette();
  const { t } = useI18n();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  // 预览区随屏幕自适应：320×568 等小屏不再被固定 210 高度挤出按钮。
  const previewHeight = Math.max(
    140,
    Math.min(210, Math.round(Math.min(windowHeight * 0.26, windowWidth * 0.56))),
  );

  const [initState, setInitState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [errorText, setErrorText] = useState('');
  const [cameraReady, setCameraReady] = useState(false);
  const [frontCamera, setFrontCamera] = useState(true);
  const [micTesting, setMicTesting] = useState(false);
  const [soundLevel, setSoundLevel] = useState(0);
  const [speakerOn, setSpeakerOn] = useState(true);
  const [audioRoute, setAudioRoute] = useState<NetfaceAudioRoute>('speaker');
  const [btHint, setBtHint] = useState('');
  const [speedState, setSpeedState] = useState<'idle' | 'testing' | 'done' | 'error'>('idle');
  const [speedError, setSpeedError] = useState('');
  const [uplinkQuality, setUplinkQuality] = useState<NetfaceSpeedTestQuality | null>(null);
  const [downlinkQuality, setDownlinkQuality] = useState<NetfaceSpeedTestQuality | null>(null);

  const sessionGenRef = useRef(0);
  const wasVisibleRef = useRef(false);
  const initStateRef = useRef(initState);
  initStateRef.current = initState;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const frontCameraRef = useRef(frontCamera);
  frontCameraRef.current = frontCamera;
  const micTestingRef = useRef(micTesting);
  micTestingRef.current = micTesting;
  const speedStateRef = useRef(speedState);
  speedStateRef.current = speedState;
  const speedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const uplinkRef = useRef<NetfaceSpeedTestQuality | null>(null);
  const downlinkRef = useRef<NetfaceSpeedTestQuality | null>(null);
  const previewSuspendedRef = useRef(false);
  const busyRef = useRef(false);
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;

  const notifyBusy = useCallback((busy: boolean) => {
    if (busyRef.current === busy) return;
    busyRef.current = busy;
    onBusyChangeRef.current?.(busy);
  }, []);

  const routeLabel = useCallback(
    (route: NetfaceAudioRoute): string => {
      switch (route) {
        case 'speaker':
          return t('扬声器');
        case 'receiver':
          return t('听筒');
        case 'bluetooth':
          return t('蓝牙耳机');
        case 'headphone':
          return t('有线耳机');
        case 'airplay':
          return t('AirPlay');
        case 'usb':
          return t('USB 音频');
        default:
          return t('系统默认');
      }
    },
    [t],
  );

  const clearSpeedTimer = useCallback(() => {
    if (speedTimerRef.current) {
      clearTimeout(speedTimerRef.current);
      speedTimerRef.current = null;
    }
  }, []);

  const stopSpeedTest = useCallback(
    (nextState: 'idle' | 'done' | 'error' = 'done') => {
      clearSpeedTimer();
      try {
        stopNetfaceNetworkSpeedTest();
      } catch {}
      setSpeedState((prev) => (prev === 'testing' ? nextState : prev));
    },
    [clearSpeedTimer],
  );

  const cleanup = useCallback(
    async (expectedGen?: number) => {
      previewSuspendedRef.current = false;
      clearSpeedTimer();
      try {
        stopNetfaceNetworkSpeedTest();
      } catch {}
      try {
        stopNetfaceSoundLevel();
      } catch {}
      try {
        muteNetfaceMicrophone(true);
      } catch {}
      try {
        enableNetfaceCamera(false);
      } catch {}
      try {
        await stopNetfacePreview();
      } catch {}
      try {
        await destroyNetfaceEngine();
      } catch {}
      setNetfacePipSuppressed(false);
      releaseAudioFocus('netface');
      if (expectedGen === undefined || expectedGen === sessionGenRef.current) {
        notifyBusy(false);
      }
    },
    [clearSpeedTimer, notifyBusy],
  );

  const setup = useCallback(async () => {
    const gen = ++sessionGenRef.current;
    notifyBusy(true);
    setInitState('loading');
    setErrorText('');
    setCameraReady(false);
    setMicTesting(false);
    setSoundLevel(0);
    setBtHint('');
    clearSpeedTimer();
    setSpeedState('idle');
    setSpeedError('');
    setUplinkQuality(null);
    setDownlinkQuality(null);
    uplinkRef.current = null;
    downlinkRef.current = null;

    claimAudioFocus('netface');
    setNetfacePipSuppressed(true);

    try {
      if (!isNetfaceRtcAvailable()) {
        throw new Error(t('当前构建未包含云握手音视频引擎'));
      }
      const perm = await requestNetfacePermissions();
      if (gen !== sessionGenRef.current) return;
      if (!perm.granted) {
        throw new Error(perm.message || t('需要相机与麦克风权限'));
      }
      if (!perm.bluetoothGranted) {
        setBtHint(t('未授予蓝牙连接权限：通话正常，蓝牙耳机切换将受限'));
      }

      const cfgRes: any = await pocketApi.getNetfaceRtcConfig();
      if (gen !== sessionGenRef.current) return;
      const content = cfgRes?.content ?? cfgRes?.data ?? {};
      const appId = Number(content?.appId);
      const appSign = String(content?.appSign || '');
      if (!appId || !appSign) {
        throw new Error(t('口袋未返回完整的音视频配置'));
      }

      await createNetfaceEngine(appId, appSign, 3);
      if (gen !== sessionGenRef.current) {
        if (!visibleRef.current) {
          await destroyNetfaceEngine().catch(() => {});
        }
        return;
      }

      setNetfaceFrontCamera(true);
      setFrontCamera(true);
      enableNetfaceCamera(true);
      await startNetfacePreview(true);
      if (gen !== sessionGenRef.current) return;
      setSpeakerOn(true);
      const route = await getNetfaceAudioRoute();
      if (gen !== sessionGenRef.current) return;
      setAudioRoute(route);
      if (route === 'speaker' || route === 'receiver' || route === 'unknown') {
        setNetfaceSpeakerRoute(true);
      }
      setInitState('ready');
    } catch (err: any) {
      if (gen !== sessionGenRef.current) return;
      setInitState('error');
      setErrorText(String(err?.message || err || t('设备检查失败')));
      await cleanup(gen);
    }
  }, [cleanup, clearSpeedTimer, notifyBusy, t]);

  useEffect(() => {
    if (!visible) {
      if (wasVisibleRef.current) {
        wasVisibleRef.current = false;
        const closeGen = ++sessionGenRef.current;
        void cleanup(closeGen);
        setInitState('idle');
      }
      return;
    }
    wasVisibleRef.current = true;
    const offFrame = onNetfaceFirstFrame((e) => {
      if (e.role === 'local') setCameraReady(true);
    });
    const offSound = onNetfaceCapturedSoundLevel((level) => {
      setSoundLevel(level);
    });
    const offRoute = onNetfaceAudioRouteChange((route) => {
      setAudioRoute(route);
    });
    const offDevErr = onNetfaceDeviceException(() => {
      setInitState('error');
      setErrorText(t('设备采集异常，请检查系统相机/麦克风占用或权限'));
    });
    const offSpeedQuality = onNetfaceNetworkSpeedTestQuality((q) => {
      if (q.type === 'downlink') {
        downlinkRef.current = q;
        setDownlinkQuality(q);
      } else {
        uplinkRef.current = q;
        setUplinkQuality(q);
      }
    });
    const offSpeedErr = onNetfaceNetworkSpeedTestError((e) => {
      logWarn(`[netface.speed] error type=${e.type} code=${e.errorCode}`, 'netface');
      setSpeedError(t('测速中断 ({code})，请检查网络连接', { code: e.errorCode }));
      stopSpeedTest('error');
    });

    const sessionGen = sessionGenRef;
    void setup();

    return () => {
      offFrame();
      offSound();
      offRoute();
      offDevErr();
      offSpeedQuality();
      offSpeedErr();
      const closeGen = sessionGen.current + 1;
      sessionGen.current = closeGen;
      if (wasVisibleRef.current) {
        wasVisibleRef.current = false;
        void cleanup(closeGen);
      }
    };
  }, [cleanup, setup, stopSpeedTest, t, visible]);

  // 后台关闭摄像头预览（隐私/省电），回前台且弹窗仍可见且引擎就绪时恢复。
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'background' || nextState === 'inactive') {
        if (initStateRef.current !== 'ready' || !visibleRef.current) return;
        previewSuspendedRef.current = true;
        try {
          enableNetfaceCamera(false);
        } catch {}
        void stopNetfacePreview().catch(() => {});
        if (micTestingRef.current) {
          micTestingRef.current = false;
          setMicTesting(false);
          setSoundLevel(0);
          try {
            muteNetfaceMicrophone(true);
            stopNetfaceSoundLevel();
          } catch {}
        }
        if (speedStateRef.current === 'testing') {
          stopSpeedTest(uplinkRef.current || downlinkRef.current ? 'done' : 'idle');
        }
        return;
      }
      if (
        nextState === 'active' &&
        previewSuspendedRef.current &&
        visibleRef.current &&
        initStateRef.current === 'ready'
      ) {
        previewSuspendedRef.current = false;
        try {
          enableNetfaceCamera(true);
        } catch {}
        void startNetfacePreview(frontCameraRef.current).catch(() => {});
      }
    });
    return () => sub.remove();
  }, [stopSpeedTest]);

  const toggleMicTest = () => {
    if (initState !== 'ready') return;
    hapticSelection();
    if (micTesting) {
      setMicTesting(false);
      setSoundLevel(0);
      muteNetfaceMicrophone(true);
      stopNetfaceSoundLevel();
    } else {
      setMicTesting(true);
      muteNetfaceMicrophone(false);
      startNetfaceSoundLevel(100);
    }
  };

  const toggleCameraSide = () => {
    if (initState !== 'ready') return;
    hapticSelection();
    const next = !frontCamera;
    setFrontCamera(next);
    setNetfaceFrontCamera(next);
  };

  const toggleSpeaker = () => {
    if (initState !== 'ready') return;
    hapticSelection();
    const next = !speakerOn;
    setSpeakerOn(next);
    setNetfaceSpeakerRoute(next);
  };

  const toggleSpeedTest = () => {
    if (initState !== 'ready' || !isNetfaceSpeedTestSupported()) return;
    hapticSelection();
    if (speedState === 'testing') {
      stopSpeedTest(uplinkRef.current || downlinkRef.current ? 'done' : 'idle');
      return;
    }
    clearSpeedTimer();
    setSpeedError('');
    setUplinkQuality(null);
    setDownlinkQuality(null);
    uplinkRef.current = null;
    downlinkRef.current = null;
    setSpeedState('testing');
    void startNetfaceNetworkSpeedTest(SPEED_TEST_UPLINK_KBPS, SPEED_TEST_DOWNLINK_KBPS, 1500)
      .then(() => {
        if (!visibleRef.current || speedStateRef.current !== 'testing') return;
        speedTimerRef.current = setTimeout(() => {
          speedTimerRef.current = null;
          const up = uplinkRef.current;
          const dn = downlinkRef.current;
          logInfo(
            `[netface.speed] done up=${up ? `${up.rtt}ms/${(up.packetLostRate * 100).toFixed(1)}%/q${up.quality}` : '-'} dn=${dn ? `${dn.rtt}ms/${(dn.packetLostRate * 100).toFixed(1)}%/q${dn.quality}` : '-'}`,
            'netface',
          );
          if (!up && !dn) {
            setSpeedError(t('未收到测速响应，请检查当前网络'));
            stopSpeedTest('error');
          } else {
            stopSpeedTest('done');
          }
        }, SPEED_TEST_DURATION_MS);
      })
      .catch((err: any) => {
        logWarn(`[netface.speed] start failed: ${String(err?.message || err)}`, 'netface');
        setSpeedError(t('测速启动失败，请稍后重试'));
        stopSpeedTest('error');
      });
  };

  const qualityBadge = (q: NetfaceSpeedTestQuality | null) => {
    if (!q)
      return {
        label: speedState === 'testing' ? t('测试中…') : '--',
        color: palette.labelTertiary,
      };
    switch (q.quality) {
      case 0:
        return { label: t('流畅'), color: palette.success };
      case 1:
        return { label: t('良好'), color: palette.success };
      case 2:
        return { label: t('一般'), color: palette.warning };
      case 3:
      case 4:
        return { label: t('较差'), color: palette.danger };
      default:
        return { label: t('检测中'), color: palette.labelSecondary };
    }
  };

  const speedVerdict = (() => {
    if (speedState === 'error') {
      return {
        text: speedError || t('当前网络波动较大，通话可能卡顿或断声，建议切换网络'),
        color: palette.danger,
      };
    }
    const ranks = [uplinkQuality, downlinkQuality]
      .map((item) => (item ? qualityRank(item.quality) : -1))
      .filter((r) => r >= 0);
    if (!ranks.length) {
      if (speedState === 'testing') {
        return {
          text: t('正在向云握节点测试上/下行延迟与丢包（约 8 秒）…'),
          color: palette.labelTertiary,
        };
      }
      return {
        text: t('直接测试本机到云握音视频节点的上/下行稳定性'),
        color: palette.labelTertiary,
      };
    }
    const worst = Math.max(...ranks);
    if (worst <= 1) {
      return { text: t('网络状态良好，适合 1v1 云握通话'), color: palette.success };
    }
    if (worst === 2) {
      return { text: t('网络一般，建议靠近路由器或切换 5G 信号'), color: palette.warning };
    }
    return { text: t('当前网络波动较大，通话可能卡顿或断声，建议切换网络'), color: palette.danger };
  })();

  const speedSupported = isNetfaceSpeedTestSupported();
  const upBadge = qualityBadge(uplinkQuality);
  const dnBadge = qualityBadge(downlinkQuality);

  const activeBars = micTesting ? Math.round((soundLevel / 100) * SOUND_BARS) : 0;
  const cardWidth = Math.min(windowWidth - 36, 420);

  return (
    <AppleModalCard
      visible={visible}
      onClose={onClose}
      backdropColor="rgba(0,0,0,0.52)"
      cardStyle={[
        styles.card,
        {
          width: cardWidth,
          backgroundColor: palette.surfaceElevated,
          borderColor: palette.hairline,
        },
      ]}
    >
      <ScrollView
        style={styles.cardScroll}
        showsVerticalScrollIndicator={false}
        bounces={false}
        contentContainerStyle={styles.cardScrollContent}
      >
        <View style={styles.headerRow}>
          <Text style={[styles.title, { color: palette.label }]}>{t('检查麦克风 / 摄像头')}</Text>
          <ScalePressable
            onPress={() => {
              hapticSelection();
              onClose();
            }}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel={t('关闭')}
          >
            <MaterialCommunityIcons name="close" size={20} color={palette.labelTertiary} />
          </ScalePressable>
        </View>

        <View style={[styles.previewBox, { height: previewHeight }]}>
          {initState === 'ready' && NetfaceVideoView ? (
            <NetfaceVideoView
              streamRole="local"
              viewMode="fill"
              active
              style={StyleSheet.absoluteFill}
            />
          ) : null}
          {initState === 'loading' ? (
            <View style={styles.previewOverlay}>
              <ActivityIndicator color="#FFFFFF" />
              <Text style={styles.previewHint}>{t('正在初始化音视频引擎…')}</Text>
            </View>
          ) : initState === 'error' ? (
            <View style={styles.previewOverlay}>
              <MaterialCommunityIcons
                name="alert-circle-outline"
                size={28}
                color={palette.danger}
              />
              <Text style={[styles.previewHint, { color: '#FFD2D2' }]}>{errorText}</Text>
            </View>
          ) : !cameraReady ? (
            <View style={styles.previewOverlay}>
              <Text style={styles.previewHint}>{t('正在等待摄像头画面…')}</Text>
            </View>
          ) : null}

          {initState === 'ready' ? (
            <ScalePressable style={styles.flipCornerBtn} onPress={toggleCameraSide}>
              <MaterialCommunityIcons name="camera-flip" size={18} color="#FFFFFF" />
              <Text style={styles.flipCornerText}>{frontCamera ? t('前置') : t('后置')}</Text>
            </ScalePressable>
          ) : null}
        </View>

        <View style={[styles.sectionBox, { backgroundColor: palette.fill2 }]}>
          <View style={styles.sectionTopRow}>
            <View style={styles.sectionTitleRow}>
              {micTesting ? (
                <View style={[styles.activeDot, { backgroundColor: palette.success }]} />
              ) : null}
              <Text style={[styles.sectionTitle, { color: palette.label }]}>{t('麦克风试麦')}</Text>
            </View>
            <ScalePressable
              style={[
                styles.smallAction,
                {
                  backgroundColor: micTesting ? palette.danger : palette.tint,
                  opacity: initState === 'ready' ? 1 : 0.45,
                },
              ]}
              disabled={initState !== 'ready'}
              onPress={toggleMicTest}
            >
              <Text style={{ color: palette.onTint, fontSize: 12, fontWeight: '800' }}>
                {micTesting ? t('停止试麦') : t('开始试麦')}
              </Text>
            </ScalePressable>
          </View>
          <View style={styles.meterRow}>
            {Array.from({ length: SOUND_BARS }, (_, i) => (
              <View
                key={i}
                style={[
                  styles.meterBar,
                  {
                    backgroundColor: i < activeBars ? palette.tint : palette.hairline,
                  },
                ]}
              />
            ))}
          </View>
          <Text style={[styles.sectionHint, { color: palette.labelTertiary }]}>
            {micTesting ? t('请对着麦克风说话，观察音量变化') : t('点击开始试麦后，对着麦克风说话')}
          </Text>
        </View>

        <View style={[styles.sectionBox, { backgroundColor: palette.fill2 }]}>
          <View style={styles.sectionTopRow}>
            <View>
              <Text style={[styles.sectionTitle, { color: palette.label }]}>
                {t('声音输出路由')}
              </Text>
              <Text style={[styles.sectionHint, { color: palette.labelTertiary, marginTop: 2 }]}>
                {t('当前输出')}：{routeLabel(audioRoute)}
              </Text>
            </View>
            <ScalePressable
              style={[
                styles.smallAction,
                { backgroundColor: palette.fill1, opacity: initState === 'ready' ? 1 : 0.45 },
              ]}
              disabled={initState !== 'ready'}
              onPress={toggleSpeaker}
            >
              <Text style={{ color: palette.label, fontSize: 12, fontWeight: '700' }}>
                {speakerOn ? t('切至听筒') : t('切至外放')}
              </Text>
            </ScalePressable>
          </View>
        </View>

        {speedSupported ? (
          <View style={[styles.sectionBox, { backgroundColor: palette.fill2 }]}>
            <View style={styles.sectionTopRow}>
              <View style={styles.sectionTitleRow}>
                {speedState === 'testing' ? (
                  <View style={[styles.activeDot, { backgroundColor: palette.tint }]} />
                ) : null}
                <Text style={[styles.sectionTitle, { color: palette.label }]}>
                  {t('云握网速检测')}
                </Text>
              </View>
              <ScalePressable
                style={[
                  styles.smallAction,
                  {
                    backgroundColor: speedState === 'testing' ? palette.danger : palette.tint,
                    opacity: initState === 'ready' ? 1 : 0.45,
                  },
                ]}
                disabled={initState !== 'ready'}
                onPress={toggleSpeedTest}
              >
                <Text style={{ color: palette.onTint, fontSize: 12, fontWeight: '800' }}>
                  {speedState === 'testing'
                    ? t('停止测速')
                    : speedState === 'done' || speedState === 'error'
                      ? t('重新测速')
                      : t('开始测速')}
                </Text>
              </ScalePressable>
            </View>

            {speedState !== 'idle' || uplinkQuality || downlinkQuality ? (
              <View style={styles.speedGrid}>
                <View style={[styles.speedCell, { backgroundColor: palette.surfaceElevated }]}>
                  <View style={styles.speedCellHead}>
                    <Text style={[styles.speedCellTitle, { color: palette.labelSecondary }]}>
                      {t('上行（发往成员）')}
                    </Text>
                    <Text style={[styles.speedBadge, { color: upBadge.color }]}>
                      {upBadge.label}
                    </Text>
                  </View>
                  <Text style={[styles.speedMetric, { color: palette.label }]} numberOfLines={1}>
                    {uplinkQuality
                      ? `${uplinkQuality.rtt}ms · ${t('丢包')} ${(uplinkQuality.packetLostRate * 100).toFixed(1)}%`
                      : speedState === 'testing'
                        ? t('采样中…')
                        : '--'}
                  </Text>
                </View>
                <View style={[styles.speedCell, { backgroundColor: palette.surfaceElevated }]}>
                  <View style={styles.speedCellHead}>
                    <Text style={[styles.speedCellTitle, { color: palette.labelSecondary }]}>
                      {t('下行（成员音画）')}
                    </Text>
                    <Text style={[styles.speedBadge, { color: dnBadge.color }]}>
                      {dnBadge.label}
                    </Text>
                  </View>
                  <Text style={[styles.speedMetric, { color: palette.label }]} numberOfLines={1}>
                    {downlinkQuality
                      ? `${downlinkQuality.rtt}ms · ${t('丢包')} ${(downlinkQuality.packetLostRate * 100).toFixed(1)}%`
                      : speedState === 'testing'
                        ? t('采样中…')
                        : '--'}
                  </Text>
                </View>
              </View>
            ) : null}

            <Text style={[styles.sectionHint, { color: speedVerdict.color }]}>
              {speedVerdict.text}
            </Text>
          </View>
        ) : null}

        {onToggleAdminAudio ? (
          <View style={[styles.sectionBox, { backgroundColor: palette.fill2 }]}>
            <View style={styles.sectionTopRow}>
              <View style={{ flex: 1, marginRight: 10 }}>
                <Text style={[styles.sectionTitle, { color: palette.label }]}>
                  {t('工作人员声音')}
                </Text>
                <Text style={[styles.sectionHint, { color: palette.labelTertiary, marginTop: 2 }]}>
                  {t('准备阶段即可听到工作人员语音指引（与官方一致）')}
                </Text>
              </View>
              <GlassToggle
                value={adminAudioEnabled}
                onValueChange={onToggleAdminAudio}
                accessibilityLabel={t('工作人员声音')}
              />
            </View>
          </View>
        ) : null}

        {btHint ? (
          <Text style={[styles.btWarning, { color: palette.warning }]}>{btHint}</Text>
        ) : null}

        <View style={styles.footerRow}>
          {initState === 'error' ? (
            <ScalePressable
              style={[styles.btnSecondary, { borderColor: palette.hairline }]}
              onPress={() => {
                hapticSelection();
                void setup();
              }}
            >
              <Text style={{ color: palette.label, fontSize: 13, fontWeight: '700' }}>
                {t('重新检查')}
              </Text>
            </ScalePressable>
          ) : null}
          <ScalePressable
            style={[styles.btnDone, { backgroundColor: palette.tint }]}
            onPress={() => {
              hapticSelection();
              onClose();
            }}
          >
            <Text style={{ color: palette.onTint, fontSize: 13, fontWeight: '800' }}>
              {t('完成')}
            </Text>
          </ScalePressable>
        </View>
      </ScrollView>
    </AppleModalCard>
  );
}

const styles = StyleSheet.create({
  card: {
    maxWidth: 420,
    maxHeight: '90%',
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  cardScroll: { flexGrow: 0, flexShrink: 1 },
  cardScrollContent: { padding: 16 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 16, fontFamily: fontFamily.system, fontWeight: '800' },
  previewBox: {
    marginTop: 12,
    borderRadius: 16,
    borderCurve: 'continuous',
    overflow: 'hidden',
    backgroundColor: '#111217',
  },
  previewOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    gap: 8,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  previewHint: { color: '#E5E5EA', fontSize: 12, textAlign: 'center', lineHeight: 18 },
  flipCornerBtn: {
    position: 'absolute',
    right: 10,
    bottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  flipCornerText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
  sectionBox: { marginTop: 12, padding: 12, borderRadius: 14, borderCurve: 'continuous' },
  sectionTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  sectionTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  activeDot: { width: 7, height: 7, borderRadius: 3.5, borderCurve: 'continuous' },
  sectionTitle: { fontSize: 13, fontFamily: fontFamily.system, fontWeight: '700' },
  sectionHint: { fontSize: 11, fontFamily: fontFamily.system, marginTop: 6 },
  smallAction: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  meterRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 10, height: 18 },
  meterBar: { flex: 1, height: 12, borderRadius: 4, borderCurve: 'continuous' },
  speedGrid: { flexDirection: 'row', gap: 8, marginTop: 10 },
  speedCell: {
    flex: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderCurve: 'continuous',
  },
  speedCellHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
  },
  speedCellTitle: { fontSize: 11, fontFamily: fontFamily.system, fontWeight: '600', flexShrink: 1 },
  speedBadge: { fontSize: 11, fontFamily: fontFamily.system, fontWeight: '800' },
  speedMetric: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    marginTop: 4,
  },
  btWarning: { fontSize: 11, marginTop: 8, lineHeight: 16 },
  footerRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 14 },
  btnSecondary: {
    height: 40,
    paddingHorizontal: 16,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnDone: {
    height: 40,
    paddingHorizontal: 20,
    borderRadius: 12,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
});

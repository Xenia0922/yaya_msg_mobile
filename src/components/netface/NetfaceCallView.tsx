import React, { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useSafeAreaInsets } from '../../hooks/useSafeAreaInsets';
import {
  NetfaceVideoView,
  type NetfaceAudioRoute,
  type NetfaceViewMode,
} from '../../native/NetfaceRtc';
import type { NetfaceCallSession, NetfaceMemberAudioHealth } from '../../utils/netfaceStateMachine';
import { NetworkImage } from '../NetworkImage';
import { ScalePressable } from '../Motion';
import { AVATAR_THUMB_WIDTH } from '../../utils/imageThumb';
import { normalizeUrl } from '../../utils/data';
import { usePalette } from '../../theme';
import { useI18n } from '../../i18n';

interface Props {
  session: NetfaceCallSession;
  remainingSeconds: number;
  signalHealthy: boolean;
  remoteFirstFrame: boolean;
  frontCamera: boolean;
  speakerOn: boolean;
  audioRoute: NetfaceAudioRoute;
  fitMode: NetfaceViewMode;
  localLargeCorner: boolean;
  adminAudioEnabled: boolean;
  audioHealth?: NetfaceMemberAudioHealth;
  audioRecovering?: boolean;
  endingBusy: boolean;
  onRecoverAudio?: () => void;
  onToggleAdminAudio: () => void;
  onToggleMic: () => void;
  onToggleCamera: () => void;
  onFlipCamera: () => void;
  onToggleSpeaker: () => void;
  onToggleFitMode: () => void;
  onToggleLocalSize: () => void;
  onHangup: () => void;
}

export default function NetfaceCallView({
  session,
  remainingSeconds,
  signalHealthy,
  remoteFirstFrame,
  frontCamera,
  speakerOn,
  audioRoute,
  fitMode,
  localLargeCorner,
  adminAudioEnabled,
  audioHealth,
  audioRecovering = false,
  endingBusy,
  onRecoverAudio,
  onToggleAdminAudio,
  onToggleMic,
  onToggleCamera,
  onFlipCamera,
  onToggleSpeaker,
  onToggleFitMode,
  onToggleLocalSize,
  onHangup,
}: Props) {
  const palette = usePalette();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  // 320dp 窄屏：5×52 + 56 = 316dp 会把控制栏挤出屏幕，改为 5×44 + 48。
  const compactControls = windowWidth < 360;
  const starAvatar = normalizeUrl(session.starAvatar);
  const [topHudHeight, setTopHudHeight] = useState(0);

  const audioIcon =
    audioRoute === 'bluetooth'
      ? 'bluetooth-audio'
      : audioRoute === 'headphone'
        ? 'headphones'
        : audioRoute === 'airplay'
          ? 'cast-audio-variant'
          : audioRoute === 'usb'
            ? 'usb'
            : speakerOn
              ? 'volume-high'
              : 'ear-hearing';

  const audioLabel =
    audioRoute === 'bluetooth'
      ? t('蓝牙')
      : audioRoute === 'headphone'
        ? t('耳机')
        : audioRoute === 'airplay'
          ? t('AirPlay')
          : audioRoute === 'usb'
            ? t('USB 音频')
            : speakerOn
              ? t('外放')
              : t('听筒');

  const statusText =
    session.rtcStatus === '音视频重连中'
      ? t(session.rtcStatus)
      : session.started
        ? session.paused
          ? t('工作人员已暂停 · 剩余 {s} 秒', { s: remainingSeconds })
          : t('互动中 · 剩余 {s} 秒', { s: remainingSeconds })
        : t(session.rtcStatus);

  const audioBanner = (() => {
    if (!audioHealth || audioHealth.severity === 'none') return null;
    switch (audioHealth.status) {
      case 'waiting_start':
        return {
          icon: 'volume-off' as const,
          text: t('等待工作人员开始 · 成员声音暂静音'),
          bg: 'rgba(14, 15, 22, 0.72)',
        };
      case 'paused':
        return {
          icon: 'pause-circle-outline' as const,
          text: t('互动已暂停 · 成员声音暂静音'),
          bg: 'rgba(14, 15, 22, 0.72)',
        };
      case 'signal_degraded':
        return {
          icon: 'wifi-alert' as const,
          text: t('通知连接重连中 · 成员声音暂静音'),
          bg: 'rgba(217, 119, 6, 0.84)',
        };
      case 'local_volume_zero':
        return {
          icon: 'volume-mute' as const,
          text: t('通话音量为 0，请按音量键调高'),
          bg: 'rgba(217, 119, 6, 0.88)',
        };
      case 'remote_mic_off':
        return {
          icon: 'microphone-off' as const,
          text: t('成员端麦克风未开启或已静音'),
          bg: 'rgba(217, 119, 6, 0.84)',
        };
      case 'network_poor':
        return {
          icon: 'wifi-strength-1-alert' as const,
          text:
            audioHealth.rtt > 0 || audioHealth.lossPct > 0
              ? t('网络波动，成员声音可能卡顿（延迟 {rtt}ms · 丢包 {loss}%）', {
                  rtt: audioHealth.rtt,
                  loss: audioHealth.lossPct,
                })
              : t('网络波动，成员声音可能卡顿或中断'),
          bg: 'rgba(217, 119, 6, 0.86)',
        };
      case 'audio_stalled':
        return {
          icon: 'volume-variant-off' as const,
          text: t('未检测到成员声音，可点击恢复'),
          bg: 'rgba(220, 38, 38, 0.86)',
        };
      default:
        return null;
    }
  })();

  return (
    <View style={styles.root}>
      {/* 远端成员视频画布 */}
      {NetfaceVideoView ? (
        <NetfaceVideoView
          streamRole="remote"
          streamId={session.starStreamId}
          viewMode={fitMode}
          active
          style={StyleSheet.absoluteFill}
        />
      ) : null}

      {!remoteFirstFrame ? (
        <View style={styles.waitingLayer} pointerEvents="none">
          {starAvatar ? (
            <NetworkImage
              source={{ uri: starAvatar }}
              style={styles.waitingAvatar}
              thumbnail={AVATAR_THUMB_WIDTH}
              fallback
              fallbackIcon="account"
            />
          ) : (
            <View
              style={[
                styles.waitingAvatar,
                styles.center,
                { backgroundColor: 'rgba(255,255,255,0.12)' },
              ]}
            >
              <MaterialCommunityIcons name="account" size={34} color="#FFFFFF" />
            </View>
          )}
          <Text style={styles.waitingName}>{session.starName}</Text>
          <View style={styles.waitingSpinnerRow}>
            <ActivityIndicator size="small" color="#FFFFFF" />
            <Text style={styles.waitingHint}>
              {session.joined ? t('等待成员推流画面…') : t('正在连接成员房间…')}
            </Text>
          </View>
        </View>
      ) : null}

      {/* 顶部 HUD */}
      <View
        style={[styles.topHud, { paddingTop: insets.top + 10 }]}
        onLayout={(e) => {
          const next = Math.ceil(e.nativeEvent.layout.height);
          if (next !== topHudHeight) setTopHudHeight(next);
        }}
      >
        <View style={styles.hudRow}>
          <View style={styles.hudPill}>
            <View
              style={[
                styles.signalDot,
                { backgroundColor: signalHealthy ? palette.success : palette.warning },
              ]}
            />
            <Text style={styles.hudName} numberOfLines={1}>
              {session.starName}
            </Text>
            <Text style={styles.hudStatus} numberOfLines={1}>
              {statusText}
            </Text>
          </View>
          {session.adminStreamId ? (
            <ScalePressable
              style={[styles.adminAudioPill, !adminAudioEnabled && styles.adminAudioPillMuted]}
              onPress={onToggleAdminAudio}
              disabled={endingBusy}
              accessibilityRole="switch"
              accessibilityLabel={t('工作人员声音')}
              accessibilityState={{ checked: adminAudioEnabled }}
            >
              <MaterialCommunityIcons
                name={adminAudioEnabled ? 'volume-high' : 'volume-off'}
                size={15}
                color={adminAudioEnabled ? '#FFFFFF' : 'rgba(255,255,255,0.68)'}
              />
              <Text style={styles.adminAudioText} numberOfLines={1}>
                {adminAudioEnabled ? t('工作人员声') : t('工作已静音')}
              </Text>
            </ScalePressable>
          ) : null}
        </View>

        {audioBanner ? (
          <View style={[styles.audioBanner, { backgroundColor: audioBanner.bg }]}>
            <MaterialCommunityIcons name={audioBanner.icon} size={14} color="#FFFFFF" />
            <Text style={styles.audioBannerText}>{audioBanner.text}</Text>
            {audioHealth?.canRecover && onRecoverAudio ? (
              <ScalePressable
                style={styles.audioRecoverBtn}
                onPress={onRecoverAudio}
                disabled={endingBusy || audioRecovering}
                accessibilityRole="button"
                accessibilityLabel={t('恢复声音')}
              >
                {audioRecovering ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.audioRecoverText}>{t('恢复声音')}</Text>
                )}
              </ScalePressable>
            ) : null}
          </View>
        ) : null}

        {session.staffMessage ? (
          <View
            style={[
              styles.staffBanner,
              {
                backgroundColor: session.staffIsError
                  ? 'rgba(255, 59, 48, 0.86)'
                  : 'rgba(20, 20, 26, 0.78)',
              },
            ]}
          >
            <MaterialCommunityIcons name="bullhorn-outline" size={14} color="#FFFFFF" />
            <Text style={styles.staffText}>{session.staffMessage}</Text>
          </View>
        ) : null}
      </View>

      {/* 右上角我的画中画小窗 */}
      <ScalePressable
        activeOpacity={0.92}
        onPress={onToggleLocalSize}
        style={[
          styles.localPip,
          {
            top: Math.max(insets.top + 66, topHudHeight + 8),
            width: localLargeCorner ? 132 : 96,
            height: localLargeCorner ? 196 : 144,
          },
        ]}
      >
        {NetfaceVideoView ? (
          <NetfaceVideoView
            streamRole="local"
            viewMode="fill"
            active={session.camera}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
        {!session.camera ? (
          <View style={styles.localCameraOff}>
            <MaterialCommunityIcons name="video-off" size={22} color="#FFFFFF" />
            <Text style={styles.localOffText}>{t('已关闭')}</Text>
          </View>
        ) : null}
      </ScalePressable>

      {/* 底部通话控制栏 */}
      <View
        style={[
          styles.bottomBar,
          compactControls && styles.bottomBarCompact,
          { paddingBottom: Math.max(20, insets.bottom + 14) },
        ]}
      >
        <View style={[styles.controlsRow, compactControls && styles.controlsRowCompact]}>
          <ScalePressable
            style={[
              styles.ctrlBtn,
              compactControls && styles.ctrlBtnCompact,
              session.muted && styles.ctrlBtnMuted,
            ]}
            onPress={onToggleMic}
            disabled={endingBusy}
            accessibilityRole="button"
            accessibilityLabel={session.muted ? t('已静音') : t('麦克风')}
          >
            <MaterialCommunityIcons
              name={session.muted ? 'microphone-off' : 'microphone'}
              size={22}
              color="#FFFFFF"
            />
            <Text
              style={styles.ctrlLabel}
              numberOfLines={1}
              ellipsizeMode="tail"
              maxFontSizeMultiplier={1.15}
            >
              {session.muted ? t('已静音') : t('麦克风')}
            </Text>
          </ScalePressable>

          <ScalePressable
            style={[
              styles.ctrlBtn,
              compactControls && styles.ctrlBtnCompact,
              !session.camera && styles.ctrlBtnMuted,
            ]}
            onPress={onToggleCamera}
            disabled={endingBusy}
            accessibilityRole="button"
            accessibilityLabel={session.camera ? t('摄像头') : t('已关')}
          >
            <MaterialCommunityIcons
              name={session.camera ? 'video' : 'video-off'}
              size={22}
              color="#FFFFFF"
            />
            <Text
              style={styles.ctrlLabel}
              numberOfLines={1}
              ellipsizeMode="tail"
              maxFontSizeMultiplier={1.15}
            >
              {session.camera ? t('摄像头') : t('已关')}
            </Text>
          </ScalePressable>

          <ScalePressable
            style={[styles.ctrlBtn, compactControls && styles.ctrlBtnCompact]}
            onPress={onFlipCamera}
            disabled={endingBusy}
            accessibilityRole="button"
            accessibilityLabel={frontCamera ? t('前置') : t('后置')}
          >
            <MaterialCommunityIcons name="camera-flip" size={22} color="#FFFFFF" />
            <Text
              style={styles.ctrlLabel}
              numberOfLines={1}
              ellipsizeMode="tail"
              maxFontSizeMultiplier={1.15}
            >
              {frontCamera ? t('前置') : t('后置')}
            </Text>
          </ScalePressable>

          <ScalePressable
            style={[styles.ctrlBtn, compactControls && styles.ctrlBtnCompact]}
            onPress={onToggleSpeaker}
            disabled={endingBusy}
            accessibilityRole="button"
            accessibilityLabel={audioLabel}
          >
            <MaterialCommunityIcons name={audioIcon} size={22} color="#FFFFFF" />
            <Text
              style={styles.ctrlLabel}
              numberOfLines={1}
              ellipsizeMode="tail"
              maxFontSizeMultiplier={1.15}
            >
              {audioLabel}
            </Text>
          </ScalePressable>

          <ScalePressable
            style={[styles.ctrlBtn, compactControls && styles.ctrlBtnCompact]}
            onPress={onToggleFitMode}
            disabled={endingBusy}
            accessibilityRole="button"
            accessibilityLabel={fitMode === 'fill' ? t('铺满') : t('完整')}
          >
            <MaterialCommunityIcons name="fit-to-screen-outline" size={22} color="#FFFFFF" />
            <Text
              style={styles.ctrlLabel}
              numberOfLines={1}
              ellipsizeMode="tail"
              maxFontSizeMultiplier={1.15}
            >
              {fitMode === 'fill' ? t('铺满') : t('完整')}
            </Text>
          </ScalePressable>

          <ScalePressable
            style={[
              styles.hangupBtn,
              compactControls && styles.hangupBtnCompact,
              { backgroundColor: palette.danger, opacity: endingBusy ? 0.6 : 1 },
            ]}
            onPress={onHangup}
            disabled={endingBusy}
            accessibilityRole="button"
            accessibilityLabel={t('退出')}
          >
            {endingBusy ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <MaterialCommunityIcons name="phone-hangup" size={24} color="#FFFFFF" />
            )}
          </ScalePressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#07080C' },
  center: { alignItems: 'center', justifyContent: 'center' },
  waitingLayer: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    backgroundColor: 'rgba(8, 9, 14, 0.72)',
  },
  waitingAvatar: { width: 84, height: 84, borderRadius: 42, borderCurve: 'continuous' },
  waitingName: { color: '#FFFFFF', fontSize: 18, fontWeight: '800', marginTop: 14 },
  waitingSpinnerRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 },
  waitingHint: { color: 'rgba(255,255,255,0.82)', fontSize: 13 },
  topHud: { position: 'absolute', left: 14, right: 14, zIndex: 10, gap: 8 },
  hudRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  hudPill: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(14, 15, 22, 0.72)',
  },
  adminAudioPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 10,
    borderRadius: 999,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(14, 15, 22, 0.72)',
  },
  adminAudioPillMuted: {
    backgroundColor: 'rgba(255, 59, 48, 0.72)',
  },
  adminAudioText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  signalDot: { width: 8, height: 8, borderRadius: 4, borderCurve: 'continuous' },
  hudName: { color: '#FFFFFF', fontSize: 14, fontWeight: '800', flexShrink: 1 },
  hudStatus: {
    color: 'rgba(255,255,255,0.88)',
    fontSize: 12,
    fontWeight: '600',
    marginLeft: 'auto',
    flexShrink: 1,
  },
  staffBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderCurve: 'continuous',
  },
  staffText: { color: '#FFFFFF', fontSize: 12, flex: 1, lineHeight: 17 },
  audioBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderCurve: 'continuous',
  },
  audioBannerText: { color: '#FFFFFF', fontSize: 12, flex: 1, lineHeight: 17, fontWeight: '600' },
  audioRecoverBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.22)',
    minWidth: 64,
    alignItems: 'center',
    justifyContent: 'center',
  },
  audioRecoverText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },
  localPip: {
    position: 'absolute',
    right: 14,
    zIndex: 12,
    borderRadius: 14,
    borderCurve: 'continuous',
    overflow: 'hidden',
    backgroundColor: '#161820',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.28)',
  },
  localCameraOff: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(18, 19, 25, 0.92)',
    gap: 4,
  },
  localOffText: { color: '#E5E5EA', fontSize: 11, fontWeight: '700' },
  bottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 12,
    paddingTop: 12,
    backgroundColor: 'rgba(7, 8, 12, 0.72)',
    zIndex: 15,
  },
  bottomBarCompact: {
    paddingHorizontal: 6,
    paddingTop: 8,
  },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
  },
  controlsRowCompact: {
    justifyContent: 'space-between',
  },
  ctrlBtn: {
    width: 52,
    height: 52,
    borderRadius: 26,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  ctrlBtnCompact: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderCurve: 'continuous',
  },
  ctrlBtnMuted: {
    backgroundColor: 'rgba(255, 80, 90, 0.36)',
  },
  ctrlLabel: { color: '#FFFFFF', fontSize: 9, fontWeight: '700' },
  hangupBtn: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  hangupBtnCompact: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderCurve: 'continuous',
  },
});

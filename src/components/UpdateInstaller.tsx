import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, ScrollView, StyleSheet, Text, View } from 'react-native';
import Reanimated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { useI18n } from '../i18n';
import { usePalette, radiiAlias, fontFamily } from '../theme';
import { AppleModalCard } from './AppleSheet';
import { ScalePressable } from './Motion';
import { APP_VERSION } from '../constants';
import {
  cancelApkDownload,
  canInstallApk,
  downloadApk,
  getDeviceAbi,
  installDownloadedApk,
  onApkProgress,
  openInstallPermissionSettings,
} from '../native/ApkUpdater';
import { buildApkAsset, resolveApkDownloadUrls } from '../utils/appUpdate';
import { formatReleaseNotesForDisplay } from '../utils/updateCache';
import { IS_PLUS_BUILD } from '../constants/channel';

type Phase = 'checking' | 'ready' | 'perm' | 'downloading' | 'installing' | 'error';

const NOOP = () => {};

export default function UpdateInstaller({
  visible,
  version,
  notes,
  onClose,
}: {
  visible: boolean;
  version: string;
  notes?: string;
  onClose: () => void;
}) {
  const palette = usePalette();
  const { t } = useI18n();
  const { reduceMotion } = useAccessibilityPrefs();
  const [phase, setPhase] = useState<Phase>('checking');
  const [percent, setPercent] = useState(0);
  const [received, setReceived] = useState(0);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');
  const [granted, setGranted] = useState(false);
  const apkPathRef = useRef('');
  const abiRef = useRef('');
  const unsubRef = useRef<(() => void) | null>(null);
  const progressSV = useSharedValue(0);

  const downloadInFlightRef = useRef(false);

  const phaseRef = useRef<Phase>('checking');
  phaseRef.current = phase;

  useEffect(() => {
    const target =
      phase === 'installing'
        ? 1
        : phase === 'downloading'
          ? Math.max(0.02, Math.min(1, percent / 100))
          : 0;
    progressSV.value = reduceMotion
      ? target
      : withTiming(target, { duration: 180, easing: Easing.out(Easing.cubic) });
  }, [percent, phase, progressSV, reduceMotion]);

  const progressFillStyle = useAnimatedStyle(() => ({
    transform: [{ scaleX: progressSV.value }],
  }));

  let asset: ReturnType<typeof buildApkAsset> | null = null;
  if (version) {
    try {
      asset = buildApkAsset(version, abiRef.current, IS_PLUS_BUILD ? 'plus' : 'public');
    } catch {
      asset = null;
    }
  }

  const cleanup = useCallback(() => {
    unsubRef.current?.();
    unsubRef.current = null;
  }, []);

  useEffect(() => {
    if (!visible) return;
    const current = phaseRef.current;
    if (
      current === 'downloading' ||
      current === 'installing' ||
      current === 'perm' ||
      current === 'error'
    )
      return;
    let alive = true;
    setPhase('checking');
    setPercent(0);
    setReceived(0);
    setTotal(0);
    setError('');
    apkPathRef.current = '';
    (async () => {
      const abi = await getDeviceAbi();
      const ok = await canInstallApk();
      if (!alive) return;
      abiRef.current = abi;
      setGranted(ok);
      setPhase('ready');
    })();
    return () => {
      alive = false;
    };
  }, [visible]);

  useEffect(() => () => cleanup(), [cleanup]);

  useEffect(() => {
    if (!visible) return;
    const sub = AppState.addEventListener('change', async (state) => {
      if (state !== 'active') return;
      const ok = await canInstallApk();
      setGranted(ok);
      if (ok && phase === 'perm' && apkPathRef.current) {
        try {
          await installDownloadedApk(apkPathRef.current);
          setPhase('installing');
        } catch (e: any) {
          setError(e?.message || String(e));
          setPhase('error');
        }
      } else if (ok && phase === 'perm') {
        setPhase('ready');
      }
    });
    return () => sub.remove();
  }, [visible, phase]);

  const startDownload = useCallback(async () => {
    if (downloadInFlightRef.current) return;
    downloadInFlightRef.current = true;
    try {
      setPhase('checking');
      const flavor = IS_PLUS_BUILD ? 'plus' : 'public';
      const a = buildApkAsset(version, abiRef.current, flavor);
      const { primaryUrl, fallbackUrl } = await resolveApkDownloadUrls(a, version, flavor);
      setPhase('downloading');
      setPercent(0);
      setReceived(0);
      setTotal(0);
      cleanup();
      unsubRef.current = onApkProgress((p) => {
        const tot = Number(p?.total) || 0;
        const rec = Number(p?.received) || 0;
        setReceived(rec);
        setTotal(tot);
        setPercent(tot > 0 ? Math.min(100, Math.round((rec / tot) * 100)) : 0);
      });
      const path = await downloadApk(primaryUrl, fallbackUrl, a.fileName);
      apkPathRef.current = path;
      cleanup();
      setPhase('installing');
      try {
        await installDownloadedApk(path);
      } catch (e: any) {
        if (e?.code === 'NEED_PERMISSION' || /NEED_PERMISSION/.test(String(e?.message))) {
          setGranted(false);
          setPhase('perm');
          return;
        }
        throw e;
      }
    } catch (e: any) {
      cleanup();
      if (e?.code === 'ECANCEL') {
        setPhase('ready');
        return;
      }
      setError(e?.message || '');
      setPhase('error');
    } finally {
      downloadInFlightRef.current = false;
    }
  }, [version, cleanup]);

  const onPrimary = useCallback(async () => {
    if (phase === 'downloading') {
      cancelApkDownload();
      return;
    }
    if (phase === 'perm' || (phase === 'ready' && !granted)) {
      if (phase === 'perm' && granted && apkPathRef.current) {
        try {
          await installDownloadedApk(apkPathRef.current);
          setPhase('installing');
        } catch (e: any) {
          setError(e?.message || String(e));
          setPhase('error');
        }
        return;
      }
      openInstallPermissionSettings();
      setPhase('perm');
      return;
    }
    void startDownload();
  }, [phase, granted, startDownload]);

  const primaryLabel =
    phase === 'downloading'
      ? t('取消下载')
      : phase === 'perm'
        ? granted
          ? t('继续安装')
          : t('去授权')
        : phase === 'ready' && !granted
          ? t('去授权')
          : phase === 'error'
            ? t('重试')
            : t('立即更新');

  const busy = phase === 'downloading' || phase === 'installing' || phase === 'checking';
  const sizeText =
    total > 0
      ? `${(received / 1024 / 1024).toFixed(1)} MB / ${(total / 1024 / 1024).toFixed(1)} MB`
      : received > 0
        ? `${(received / 1024 / 1024).toFixed(1)} MB`
        : '';

  const trimmedNotes = formatReleaseNotesForDisplay(notes || '');
  const showNotes = !!trimmedNotes && (phase === 'ready' || phase === 'checking');
  const showProgressTrack = phase === 'downloading' || phase === 'installing';

  return (
    <AppleModalCard
      visible={visible}
      onClose={busy ? NOOP : onClose}
      onRequestClose={busy ? NOOP : onClose}
      backdropColor="rgba(0,0,0,0.45)"
      cardStyle={[
        styles.card,
        { backgroundColor: palette.surfaceElevated, borderColor: palette.hairline },
      ]}
    >
      <View style={styles.head}>
        <View style={[styles.iconWrap, { backgroundColor: palette.tintSoft }]}>
          <MaterialCommunityIcons name="cellphone-arrow-down" size={22} color={palette.tint} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: palette.label }]} numberOfLines={1}>
            {t('发现新版本 {v}', { v: version })}
          </Text>
          <Text style={[styles.sub, { color: palette.labelSecondary }]} numberOfLines={1}>
            {t('当前 v{v} · {abi}', {
              v: APP_VERSION,
              abi: asset?.abiTag === 'v8a' ? 'arm64-v8a' : asset?.abiTag || 'universal',
            })}
          </Text>
        </View>
      </View>

      {showNotes ? (
        <ScrollView
          style={[styles.notesBox, { backgroundColor: palette.fill2 }]}
          contentContainerStyle={styles.notesContent}
          showsVerticalScrollIndicator
        >
          <Text style={[styles.notesText, { color: palette.labelSecondary }]}>{trimmedNotes}</Text>
        </ScrollView>
      ) : null}

      {showProgressTrack ? (
        <View style={[styles.track, { backgroundColor: palette.fill2 }]}>
          <Reanimated.View
            style={[
              styles.fill,
              {
                backgroundColor: palette.tint,
                transformOrigin: 'left',
              },
              progressFillStyle,
            ]}
          />
        </View>
      ) : null}
      <Text
        style={[
          styles.meta,
          { color: palette.labelTertiary, marginTop: showProgressTrack ? 8 : 0 },
        ]}
        numberOfLines={1}
      >
        {phase === 'downloading'
          ? `${t('下载中')}${percent > 0 ? ` · ${percent}%` : ''}${sizeText ? ` · ${sizeText}` : ''}`
          : phase === 'installing'
            ? t('已下载完成，请在系统弹窗里点「安装」')
            : phase === 'perm'
              ? t('需要「安装未知应用」权限才能安装')
              : phase === 'error'
                ? error || t('下载失败')
                : t('APK 会安装到当前应用，数据不会丢失')}
      </Text>

      {phase === 'perm' && !granted ? (
        <Text style={[styles.tip, { color: palette.labelSecondary }]}>
          {t('在系统设置里打开「允许来自此来源的应用」后返回本页，会自动继续。')}
        </Text>
      ) : null}

      <View style={styles.actions}>
        <ScalePressable
          pressedScale={0.96}
          style={[styles.btn, { backgroundColor: palette.fill2 }]}
          onPress={onClose}
          activeOpacity={0.8}
        >
          <Text style={[styles.btnText, { color: palette.label }]}>
            {phase === 'downloading'
              ? t('后台下载')
              : phase === 'installing'
                ? t('完成')
                : t('稍后')}
          </Text>
        </ScalePressable>
        <ScalePressable
          pressedScale={0.96}
          style={[styles.btn, styles.btnPrimary, { backgroundColor: palette.tint }]}
          onPress={onPrimary}
          activeOpacity={0.85}
          disabled={phase === 'checking' || phase === 'installing'}
        >
          {phase === 'checking' ? (
            <ActivityIndicator size="small" color={palette.onTint} />
          ) : (
            <Text style={[styles.btnText, { color: palette.onTint }]}>{primaryLabel}</Text>
          )}
        </ScalePressable>
      </View>

      {phase === 'installing' ? (
        <Text style={[styles.footnote, { color: palette.labelTertiary }]}>
          {t('安装包已交给系统，安装完成后重新打开应用即可')}
        </Text>
      ) : null}
    </AppleModalCard>
  );
}

const styles = StyleSheet.create({
  card: {
    width: '88%',
    maxWidth: 420,
    borderRadius: radiiAlias.card,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    padding: 18,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 16 },
  iconWrap: {
    width: 40,
    height: 40,
    borderRadius: 13,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 16, fontFamily: fontFamily.system, fontWeight: '800' },
  sub: { fontSize: 12, marginTop: 3 },
  notesBox: {
    maxHeight: 168,
    borderRadius: 12,
    borderCurve: 'continuous',
    marginBottom: 14,
  },
  notesContent: { paddingHorizontal: 12, paddingVertical: 10 },
  notesText: { fontSize: 12.5, fontFamily: fontFamily.system, lineHeight: 19 },
  track: { height: 6, borderRadius: 3, borderCurve: 'continuous', overflow: 'hidden' },
  fill: { width: '100%', height: 6, borderRadius: 3, borderCurve: 'continuous' },
  meta: { fontSize: 12, fontFamily: fontFamily.system, marginTop: 8, lineHeight: 17 },
  tip: { fontSize: 12, marginTop: 8, lineHeight: 18 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 18 },
  btn: {
    flex: 1,
    height: 44,
    borderRadius: radiiAlias.button,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnPrimary: { flex: 1.25 },
  btnText: { fontSize: 14, fontFamily: fontFamily.system, fontWeight: '700' },
  footnote: { fontSize: 11, marginTop: 12, textAlign: 'center' },
});

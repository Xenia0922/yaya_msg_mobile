import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  getCachedDeviceAbi,
  getDeviceAbi,
  installDownloadedApk,
  onApkProgress,
  openInstallPermissionSettings,
} from '../native/ApkUpdater';
import { buildApkAsset, resolveApkDownloadUrls } from '../utils/appUpdate';
import { formatReleaseNotesForDisplay } from '../utils/updateCache';
import { IS_PLUS_BUILD } from '../constants/channel';

type Phase =
  | 'checking'
  | 'ready'
  | 'perm'
  | 'resolving'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'error';

interface DownloadProgress {
  received: number;
  total: number;
  percent: number;
  speedBps: number;
}

const INITIAL_PROGRESS: DownloadProgress = {
  received: 0,
  total: 0,
  percent: 0,
  speedBps: 0,
};

function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '';
  if (bps >= 1024 * 1024) return `${(bps / 1024 / 1024).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${Math.round(bps / 1024)} KB/s`;
  return '';
}

const NOOP = () => {};

const UpdateInstaller = React.memo(function UpdateInstaller({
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
  const initialAbi = getCachedDeviceAbi();
  const [phase, setPhase] = useState<Phase>(initialAbi ? 'ready' : 'checking');
  const [progress, setProgress] = useState<DownloadProgress>(INITIAL_PROGRESS);
  const [error, setError] = useState('');
  const [granted, setGranted] = useState(true);
  const [abi, setAbi] = useState(initialAbi);
  const apkPathRef = useRef('');
  const abiRef = useRef(initialAbi);
  const unsubRef = useRef<(() => void) | null>(null);
  const speedSampleRef = useRef<{ at: number; bytes: number }>({ at: 0, bytes: 0 });
  const lastUiProgressRef = useRef<{ pct: number; mbTenths: number; speedKey: string }>({
    pct: -1,
    mbTenths: -1,
    speedKey: '',
  });
  const progressSV = useSharedValue(0);

  const downloadInFlightRef = useRef(false);

  const phaseRef = useRef<Phase>(phase);
  phaseRef.current = phase;

  const animateProgressTo = useCallback(
    (target: number, duration = 200) => {
      const clamped = Math.max(0, Math.min(1, target));
      progressSV.value = reduceMotion
        ? clamped
        : withTiming(clamped, { duration, easing: Easing.out(Easing.quad) });
    },
    [progressSV, reduceMotion],
  );

  useEffect(() => {
    if (phase === 'verifying' || phase === 'installing') {
      animateProgressTo(1, 160);
    } else if (phase !== 'downloading') {
      animateProgressTo(0, 140);
    }
  }, [animateProgressTo, phase]);

  const progressFillStyle = useAnimatedStyle(() => ({
    transform: [{ scaleX: progressSV.value }],
  }));

  const asset = useMemo(() => {
    if (!version) return null;
    try {
      return buildApkAsset(version, abi, IS_PLUS_BUILD ? 'plus' : 'public');
    } catch {
      return null;
    }
  }, [abi, version]);

  const cleanup = useCallback(() => {
    unsubRef.current?.();
    unsubRef.current = null;
  }, []);

  useEffect(() => {
    if (!visible) return;
    const current = phaseRef.current;
    if (
      current === 'resolving' ||
      current === 'downloading' ||
      current === 'verifying' ||
      current === 'installing' ||
      current === 'perm' ||
      current === 'error'
    )
      return;
    let alive = true;
    if (!abiRef.current) setPhase('checking');
    setProgress(INITIAL_PROGRESS);
    setError('');
    apkPathRef.current = '';
    void Promise.all([getDeviceAbi(), canInstallApk()]).then(([nextAbi, ok]) => {
      if (!alive) return;
      abiRef.current = nextAbi;
      setAbi(nextAbi);
      setGranted(ok);
      setPhase('ready');
    });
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
      if (ok && phaseRef.current === 'perm' && apkPathRef.current) {
        try {
          await installDownloadedApk(apkPathRef.current);
          setPhase('installing');
        } catch (e: any) {
          setError(e?.message || String(e));
          setPhase('error');
        }
      } else if (ok && phaseRef.current === 'perm') {
        setPhase('ready');
      }
    });
    return () => sub.remove();
  }, [visible]);

  const startDownload = useCallback(async () => {
    if (downloadInFlightRef.current) return;
    downloadInFlightRef.current = true;
    try {
      setPhase('resolving');
      const flavor = IS_PLUS_BUILD ? 'plus' : 'public';
      const resolvedAbi = abiRef.current || (await getDeviceAbi());
      abiRef.current = resolvedAbi;
      const a = buildApkAsset(version, resolvedAbi, flavor);
      const { primaryUrl, fallbackUrl } = await resolveApkDownloadUrls(a, version, flavor);
      setPhase('downloading');
      setProgress(INITIAL_PROGRESS);
      speedSampleRef.current = { at: Date.now(), bytes: 0 };
      lastUiProgressRef.current = { pct: -1, mbTenths: -1, speedKey: '' };
      animateProgressTo(0.02, 160);
      cleanup();
      unsubRef.current = onApkProgress((p) => {
        if (p?.stage === 'verifying') {
          setPhase('verifying');
          return;
        }
        const tot = Number(p?.total) || 0;
        const rec = Number(p?.received) || 0;
        const pct = tot > 0 ? Math.min(100, Math.round((rec / tot) * 100)) : 0;
        if (tot > 0) {
          animateProgressTo(Math.max(0.02, rec / tot), 220);
        }
        const now = Date.now();
        const sample = speedSampleRef.current;
        const dtMs = now - sample.at;
        let nextSpeed = 0;
        if (dtMs >= 600 && rec >= sample.bytes) {
          nextSpeed = ((rec - sample.bytes) * 1000) / dtMs;
          speedSampleRef.current = { at: now, bytes: rec };
        }
        const mbTenths = Math.floor((rec / 1024 / 1024) * 10);
        const speedText = nextSpeed > 0 ? formatSpeed(nextSpeed) : '';
        const prev = lastUiProgressRef.current;
        if (
          pct !== prev.pct ||
          mbTenths !== prev.mbTenths ||
          (speedText && speedText !== prev.speedKey)
        ) {
          lastUiProgressRef.current = {
            pct,
            mbTenths,
            speedKey: speedText || prev.speedKey,
          };
          setProgress((cur) => ({
            received: rec,
            total: tot,
            percent: pct,
            speedBps: nextSpeed > 0 ? nextSpeed : cur.speedBps,
          }));
        }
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
  }, [animateProgressTo, version, cleanup]);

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

  const busy =
    phase === 'downloading' ||
    phase === 'verifying' ||
    phase === 'installing' ||
    phase === 'resolving' ||
    phase === 'checking';
  const { received, total, percent, speedBps } = progress;
  const speedText = formatSpeed(speedBps);
  const sizeText =
    total > 0
      ? `${(received / 1024 / 1024).toFixed(1)} / ${(total / 1024 / 1024).toFixed(1)} MB`
      : received > 0
        ? `${(received / 1024 / 1024).toFixed(1)} MB`
        : '';

  const trimmedNotes = useMemo(() => formatReleaseNotesForDisplay(notes || ''), [notes]);
  const showNotes =
    !!trimmedNotes && (phase === 'ready' || phase === 'checking' || phase === 'resolving');
  const showProgressTrack =
    phase === 'downloading' || phase === 'verifying' || phase === 'installing';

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
        {phase === 'resolving'
          ? t('正在解析下载地址…')
          : phase === 'downloading'
            ? `${t('下载中')}${percent > 0 ? ` · ${percent}%` : ''}${sizeText ? ` · ${sizeText}` : ''}${speedText ? ` · ${speedText}` : ''}`
            : phase === 'verifying'
              ? t('正在校验安装包…')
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
          disabled={
            phase === 'checking' ||
            phase === 'resolving' ||
            phase === 'verifying' ||
            phase === 'installing'
          }
        >
          {phase === 'checking' || phase === 'resolving' || phase === 'verifying' ? (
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
});

export default UpdateInstaller;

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

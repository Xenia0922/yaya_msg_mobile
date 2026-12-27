import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useI18n } from '../i18n';
import { usePalette } from '../theme/colors';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { usePlayerStore } from '../player/store/playerStore';
import type { PlayerSource } from '../player/types';
import { useUiStore } from '../store';
import { AppleBottomSheet } from './AppleSheet';
import { ScalePressable } from './Motion';
import { supportsClips } from '../services/replayClip';
import {
  canCaptureLiveAudio,
  checkTranscriptMode,
  finishLiveTranscript,
  liveTranscript,
  replayTranscript,
} from '../services/liveTranscript';
import { formatClockMs } from '../utils/mediaTrim';

type TranscriptRow = { startSec: number; endSec: number; text: string };
type Props = {
  visible: boolean;
  onClose: () => void;
  source: PlayerSource;
};

const clock = (s: number) => formatClockMs(Math.round(s * 1000));

export function PlayerTools({ visible, onClose, source }: Props) {
  const { t } = useI18n();
  const p = usePalette();
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const live = source.kind === 'live';
  const duration = usePlayerStore((s) => s.duration);
  const [rows, setRows] = useState<TranscriptRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirmEngine, setConfirmEngine] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [progress, setProgress] = useState(0);
  const [ready, setReady] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const stoppingRef = useRef(false);
  const mountedRef = useRef(true);
  const shownRef = useRef(visible);
  shownRef.current = visible;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controller.current?.abort();
    };
  }, []);

  useEffect(() => {
    setNote('');
    setConfirmEngine(null);
    if (!visible) {
      setReady(false);
      return;
    }
    const timer = setTimeout(() => setReady(true), Platform.OS === 'ios' ? 330 : 0);
    return () => clearTimeout(timer);
  }, [visible]);

  const notify = (text: string) => {
    if (mountedRef.current) setNote(text);
    if (!shownRef.current) useUiStore.getState().showToast(text);
  };

  const action = (label: string, onPress: () => void, primary = false, disabled = false) => (
    <ScalePressable
      accessibilityRole="button"
      disabled={disabled}
      haptic="selection"
      onPress={onPress}
      style={[
        styles.button,
        { backgroundColor: primary ? p.tint : p.fill2, opacity: disabled ? 0.5 : 1 },
      ]}
    >
      <Text style={[styles.buttonLabel, { color: primary ? p.onTint : p.label }]}>{label}</Text>
    </ScalePressable>
  );

  function seek(seconds: number) {
    const st = usePlayerStore.getState();
    st.clearAbLoop();
    st.setSeekTarget(Math.max(0.001, seconds));
    st.setState('playing');
    onClose();
  }

  function requestTranscribe() {
    if (controller.current) return;
    let engine: string;
    try {
      engine = checkTranscriptMode();
    } catch (e) {
      setNote((e as Error).message);
      return;
    }
    setNote('');
    setConfirmEngine(engine);
  }

  function executeTranscribe(engine: string) {
    setConfirmEngine(null);
    if (controller.current) return;
    const pending = new AbortController();
    controller.current = pending;
    setBusy(true);
    setProgress(0);
    setNote('');
    void (async () => {
      try {
        const verifiedEngine = checkTranscriptMode();
        if (verifiedEngine !== engine) {
          throw new Error(t('转写方式已改变，请重新开始'));
        }
        let count = 0;
        let replaced = false;
        const append = (items: TranscriptRow[], fraction: number) => {
          if (!mountedRef.current) return;
          if (!replaced) {
            replaced = true;
            setRows(items);
          } else if (items.length) {
            setRows((old) => old.concat(items));
          }
          count += items.length;
          setProgress(fraction);
        };
        if (live) {
          const reason = await liveTranscript(source.url, verifiedEngine, pending.signal, append);
          if (!pending.signal.aborted) {
            if (reason === 'release' && count === 0) notify(t('实时转写已中断'));
            else if (reason === 'release') notify(t('实时转写已结束'));
            else notify(count ? t('转写完成') : t('未识别到语音'));
          }
        } else {
          await replayTranscript(source, duration, verifiedEngine, pending.signal, append);
          if (!pending.signal.aborted) notify(count ? t('转写完成') : t('未识别到语音'));
        }
      } catch (e) {
        if (!pending.signal.aborted) {
          notify(
            e instanceof Error && !/https?:|file:|Bearer /i.test(e.message)
              ? e.message
              : t('操作失败'),
          );
        }
      } finally {
        controller.current = null;
        if (mountedRef.current) setBusy(false);
      }
    })();
  }

  const bottomPad = Math.max(12, insets.bottom);
  const scrollMaxHeight = Math.max(
    140,
    Math.min(height * 0.72, height - insets.top - 96 - bottomPad),
  );

  return (
    <AppleBottomSheet
      visible={visible && ready}
      onClose={onClose}
      sheetStyle={{ paddingBottom: bottomPad, paddingHorizontal: 18 }}
    >
      <View style={styles.head}>
        <Text accessibilityRole="header" style={[styles.title, { color: p.label }]}>
          {live ? t('实时转写') : t('转写录播')}
        </Text>
        <ScalePressable accessibilityRole="button" style={styles.link} onPress={onClose}>
          <Text style={[styles.label, { color: p.tint }]}>{t('完成')}</Text>
        </ScalePressable>
      </View>
      <ScrollView style={{ maxHeight: scrollMaxHeight }} contentContainerStyle={styles.content}>
        <Text style={[styles.body, { color: p.labelSecondary }]}>
          {live
            ? t('从现在开始转写正在播放的直播。关闭播放器后清除本次文字稿。')
            : t('分段识别当前录播的语音。关闭播放器后清除本次文字稿。')}
        </Text>
        {live && !canCaptureLiveAudio ? (
          <Text style={{ color: p.labelSecondary }}>{t('当前播放内核不支持实时转写')}</Text>
        ) : null}
        {busy ? (
          <View style={styles.row}>
            <ActivityIndicator color={p.tint} />
            <Text style={[styles.body, { color: p.label, flex: 1 }]}>
              {t('正在转写')}
              {progress > 0 ? ' ' + Math.round(progress * 100) + '%' : ''}
            </Text>
            {live
              ? action(t('结束转写'), () => {
                  if (stoppingRef.current) return;
                  stoppingRef.current = true;
                  void finishLiveTranscript()
                    .catch(() => controller.current?.abort())
                    .finally(() => {
                      stoppingRef.current = false;
                    });
                })
              : action(t('取消'), () => controller.current?.abort())}
          </View>
        ) : (
          action(
            live ? t('实时转写') : t('转写录播'),
            requestTranscribe,
            true,
            live ? !canCaptureLiveAudio : !supportsClips,
          )
        )}
        {note ? (
          <Text accessibilityLiveRegion="polite" style={{ color: p.labelSecondary }}>
            {note}
          </Text>
        ) : null}
        {confirmEngine ? (
          <View style={[styles.confirmBox, { backgroundColor: p.fill2 }]}>
            <Text style={[styles.body, { color: p.label }]}>
              {confirmEngine === 'cloud'
                ? t('音频将分段发送至已配置的语音识别服务，可能产生费用。')
                : t('使用当前语音识别设置处理音频。重新开始会替换本次文字稿。')}
            </Text>
            <View style={styles.row}>
              {action(t('取消'), () => setConfirmEngine(null))}
              {action(t('开始转写'), () => executeTranscribe(confirmEngine), true)}
            </View>
          </View>
        ) : null}
        {rows.map((r, i) => (
          <View key={i} style={[styles.segment, { borderColor: p.hairline }]}>
            <ScalePressable
              style={styles.link}
              disabled={live}
              onPress={() => seek(r.startSec)}
              accessibilityRole={live ? 'text' : 'button'}
            >
              <Text style={[styles.stamp, { color: live ? p.labelSecondary : p.tint }]}>
                {clock(r.startSec)}
              </Text>
            </ScalePressable>
            <Text selectable style={[styles.body, { color: p.label, flex: 1 }]}>
              {r.text}
            </Text>
          </View>
        ))}
      </ScrollView>
    </AppleBottomSheet>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  title: { fontSize: 21, fontWeight: '700', flexShrink: 1 },
  label: { fontSize: 16, fontWeight: '600', flexShrink: 1 },
  body: { fontSize: 16, lineHeight: 24, flexShrink: 1 },
  content: { gap: 14, paddingVertical: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  button: {
    borderRadius: 14,
    borderCurve: 'continuous',
    minHeight: 46,
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 8,
  },
  buttonLabel: { fontWeight: '600', fontSize: 15, textAlign: 'center' },
  link: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  confirmBox: { gap: 12, borderRadius: 16, borderCurve: 'continuous', padding: 14 },
  segment: {
    flexDirection: 'row',
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingBottom: 8,
  },
  stamp: { fontVariant: ['tabular-nums'], fontSize: 14, fontWeight: '600' },
});

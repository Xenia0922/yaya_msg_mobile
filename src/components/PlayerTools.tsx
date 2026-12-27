import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import * as Sharing from 'expo-sharing';
import * as MediaLibrary from 'expo-media-library';
import { useI18n } from '../i18n';
import { usePalette } from '../theme/colors';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { usePlayerStore } from '../player/store/playerStore';
import type { PlayerSource } from '../player/types';
import { useUiStore } from '../store';
import { AppleBottomSheet } from './AppleSheet';
import { IOS_MODAL_KB_DONE_ID } from './IosKeyboardDoneAccessory';
import { ScalePressable, FadeInView } from './Motion';
import { LiveAiSettings } from './LiveAiSettings';
import { prepareClip, supportsClips } from '../services/replayClip';
import {
  checkTranscriptMode,
  finishLiveTranscript,
  liveTranscript,
  replayTranscript,
  canCaptureLiveAudio,
} from '../services/liveTranscript';
import { loadLiveAiConfig, summarizeLive } from '../services/liveAi';
import { chatEndpoint, type LiveAiResult, type LiveTranscriptSegment } from '../utils/liveAi';
import { formatClockMs, parseClockToMs, validateTrimWindow } from '../utils/mediaTrim';
import type { MediaTrimResult } from '../native/MediaTrim';

export type PlayerTool = 'clip' | 'notes' | 'settings' | 'transcript';
type Props = {
  tool: PlayerTool | null;
  open: (tool: PlayerTool | null) => void;
  source: PlayerSource;
  name: string;
};
type ConfirmState =
  null | { kind: 'transcribe'; engine: string } | { kind: 'summarize'; host: string };
const clock = (s: number) => formatClockMs(Math.round(s * 1000));

export function PlayerTools({ tool, open, source, name }: Props) {
  const { t } = useI18n();
  const p = usePalette();
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight(!!tool);
  const live = source.kind === 'live';
  const duration = usePlayerStore((s) => s.duration);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [result, setResult] = useState<MediaTrimResult>();
  const [rows, setRows] = useState<LiveTranscriptSegment[]>([]);
  const [summary, setSummary] = useState<LiveAiResult>();
  const [job, setJob] = useState<'clip' | 'transcribe' | 'summarize' | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const [note, setNote] = useState('');
  const [progress, setProgress] = useState(0);
  const [ready, setReady] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const stoppingRef = useRef(false);
  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  const preset = useRef<[number, number] | null>(null);
  const shown = useRef(tool);
  shown.current = tool;
  const close = () => open(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controller.current?.abort();
    };
  }, []);
  useEffect(() => {
    setNote('');
    setConfirm(null);
  }, [tool]);
  useEffect(() => {
    if (!tool) {
      setReady(false);
      return;
    }
    const timer = setTimeout(() => setReady(true), Platform.OS === 'ios' ? 330 : 0);
    return () => clearTimeout(timer);
  }, [tool]);
  useEffect(() => {
    if (tool !== 'clip') return;
    const st = usePlayerStore.getState();
    const a = preset.current?.[0] ?? st.abLoopStart ?? Math.floor(st.position);
    let b =
      preset.current?.[1] ?? st.abLoopEnd ?? (st.duration ? Math.min(st.duration, a + 30) : a + 30);
    if (b <= a) {
      b = st.duration ? Math.min(st.duration, a + 30) : a + 30;
    }
    preset.current = null;
    setResult(undefined);
    setStart(clock(a));
    setEnd(clock(b));
  }, [tool]);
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
  const notify = (text: string) => {
    if (mountedRef.current) setNote(text);
    if (!shown.current) useUiStore.getState().showToast(text);
  };
  async function run(
    task: NonNullable<typeof job>,
    operation: (signal: AbortSignal) => Promise<void>,
  ) {
    if (controller.current) return;
    const pending = new AbortController();
    controller.current = pending;
    setJob(task);
    setProgress(0);
    setNote('');
    try {
      await operation(pending.signal);
    } catch (e) {
      if (!pending.signal.aborted)
        notify(
          e instanceof Error && !/https?:|file:|Bearer /i.test(e.message)
            ? e.message
            : t('操作失败'),
        );
    } finally {
      controller.current = null;
      if (mountedRef.current) setJob(null);
    }
  }
  function seek(seconds: number, until?: number) {
    const st = usePlayerStore.getState();
    st.clearAbLoop();
    if (until !== undefined) {
      st.setAbLoopStart(seconds);
      st.setAbLoopEnd(until);
    }
    st.setSeekTarget(Math.max(0.001, seconds));
    st.setState('playing');
    close();
  }
  const range = validateTrimWindow(parseClockToMs(start), parseClockToMs(end), duration * 1000);
  function exportClip() {
    if (!range.ok) return;
    void run('clip', async (signal) => {
      setResult(undefined);
      const clip = await prepareClip(
        source,
        range.startMs,
        range.endMs,
        name + '_' + Date.now(),
        false,
        signal,
        setProgress,
      );
      if (!signal.aborted) {
        if (mountedRef.current) setResult(clip);
        notify(
          Platform.OS === 'android' && clip.publicUri
            ? t('切片已导出至系统下载目录')
            : t('切片导出成功'),
        );
      }
    });
  }
  function transcribe() {
    if (controller.current) return;
    let engine: string;
    try {
      engine = checkTranscriptMode();
    } catch (e) {
      setNote((e as Error).message);
      return;
    }
    setNote('');
    setConfirm({ kind: 'transcribe', engine });
  }
  function executeTranscribe(engine: string) {
    setConfirm(null);
    void run('transcribe', async (signal) => {
      const verifiedEngine = checkTranscriptMode();
      if (verifiedEngine !== engine) {
        throw new Error(t('转写方式已改变，请重新开始'));
      }
      let count = 0;
      let replaced = false;
      const append = (items: LiveTranscriptSegment[], fraction: number) => {
        if (!mountedRef.current) return;
        if (!replaced) {
          replaced = true;
          setRows(items);
          setSummary(undefined);
        } else if (items.length) {
          setRows((old) => old.concat(items));
        }
        count += items.length;
        setProgress(fraction);
      };
      if (live) {
        const reason = await liveTranscript(source.url, verifiedEngine, signal, append);
        if (!signal.aborted) {
          if (reason === 'release' && count === 0) notify(t('实时转写已中断'));
          else if (reason === 'release') notify(t('实时转写已结束'));
          else notify(count ? t('转写完成') : t('未识别到语音'));
        }
      } else {
        await replayTranscript(source, duration, verifiedEngine, signal, append);
        if (!signal.aborted) notify(count ? t('转写完成') : t('未识别到语音'));
      }
    });
  }
  async function summarize() {
    if (controller.current) return;
    let cfg;
    try {
      cfg = await loadLiveAiConfig();
    } catch (e) {
      setNote(e instanceof Error ? e.message : t('请检查 AI 设置'));
      return;
    }
    if (!mountedRef.current) return;
    if (!cfg.enabled) {
      open('settings');
      return;
    }
    let host = '';
    try {
      host = new URL(chatEndpoint(cfg.endpoint)).host;
    } catch (e) {
      setNote(e instanceof Error ? e.message : t('请检查 AI 设置'));
      return;
    }
    setNote('');
    setConfirm({ kind: 'summarize', host });
  }
  function executeSummarize() {
    setConfirm(null);
    void run('summarize', async (signal) => {
      const output = await summarizeLive(rows, signal);
      if (!signal.aborted) {
        if (mountedRef.current) setSummary(output);
        notify(t('总结已生成'));
      }
    });
  }
  const timeField = (label: string, value: string, set: (s: string) => void) => (
    <View style={styles.row}>
      <Text style={[styles.label, { color: p.label }]}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        style={[styles.time, { color: p.label, backgroundColor: p.fill2 }]}
        value={value}
        editable={!job}
        keyboardType="numbers-and-punctuation"
        inputAccessoryViewID={Platform.OS === 'ios' ? IOS_MODAL_KB_DONE_ID : undefined}
        onChangeText={(v) => {
          setResult(undefined);
          set(v);
        }}
        autoCorrect={false}
        placeholder="00:00"
        placeholderTextColor={p.labelSecondary}
      />
      {action(
        t('当前时间'),
        () => {
          setResult(undefined);
          set(clock(usePlayerStore.getState().position));
        },
        false,
        !!job,
      )}
    </View>
  );
  const title =
    tool === 'clip'
      ? t('裁剪片段')
      : tool === 'settings'
        ? t('AI 设置')
        : tool === 'transcript'
          ? t('文字稿')
          : t('AI 总结');
  const clipView = tool === 'clip';
  const label =
    job === 'clip' ? t('正在导出') : job === 'summarize' ? t('正在总结') : t('正在转写');
  const bottomPad = Math.max(12, insets.bottom, keyboard);
  const scrollMaxHeight = Math.max(
    100,
    Math.min(height * 0.74, height - insets.top - 96 - bottomPad),
  );
  return (
    <AppleBottomSheet
      visible={!!tool && ready}
      onClose={close}
      sheetStyle={{ paddingBottom: bottomPad, paddingHorizontal: 18 }}
    >
      <View style={styles.head}>
        <Text accessibilityRole="header" style={[styles.title, { color: p.label }]}>
          {title}
        </Text>
        <ScalePressable
          accessibilityRole="button"
          style={styles.link}
          onPress={() => (tool === 'settings' || tool === 'transcript' ? open('notes') : close())}
        >
          <Text style={[styles.label, { color: p.tint }]}>
            {tool === 'settings' || tool === 'transcript' ? t('返回') : t('完成')}
          </Text>
        </ScalePressable>
      </View>
      <ScrollView
        style={{ maxHeight: scrollMaxHeight }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
      >
        {job ? (
          <View style={styles.row}>
            <ActivityIndicator color={p.tint} />
            <Text style={[styles.body, { color: p.label }]}>
              {label}
              {progress > 0 ? ' ' + Math.round(progress * 100) + '%' : ''}
            </Text>
            {live && job === 'transcribe'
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
        ) : null}
        {note ? (
          <Text accessibilityLiveRegion="polite" style={{ color: p.labelSecondary }}>
            {note}
          </Text>
        ) : null}
        {confirm ? (
          <View style={[styles.confirmBox, { backgroundColor: p.fill2 }]}>
            <Text style={[styles.body, { color: p.label }]}>
              {confirm.kind === 'transcribe'
                ? confirm.engine === 'cloud'
                  ? t('音频将分段发送至已配置的语音识别服务，可能产生费用。')
                  : t('使用当前语音识别设置处理音频。重新开始会替换本次文字稿。')
                : t('将文字稿发送至 {host}，可能产生费用。', { host: confirm.host })}
            </Text>
            <View style={styles.row}>
              {action(t('取消'), () => setConfirm(null))}
              {action(
                confirm.kind === 'transcribe' ? t('开始转写') : t('生成总结'),
                () => {
                  if (confirm.kind === 'transcribe') executeTranscribe(confirm.engine);
                  else executeSummarize();
                },
                true,
              )}
            </View>
          </View>
        ) : null}
        {tool === 'settings' ? <LiveAiSettings onSaved={() => open('notes')} /> : null}
        {clipView ? (
          <FadeInView style={styles.content}>
            {timeField(t('开始时间'), start, setStart)}
            {timeField(t('结束时间'), end, setEnd)}
            <Text style={{ color: p.labelSecondary }}>
              {range.ok
                ? t('片段时长 {time}，起点可能对齐至前一个关键帧。', {
                    time: formatClockMs(range.endMs - range.startMs),
                  })
                : t(range.reason)}
            </Text>
            <View style={styles.row}>
              {action(
                t('循环预览'),
                () => {
                  if (range.ok) seek(range.startMs / 1000, range.endMs / 1000);
                },
                false,
                !range.ok || !!job,
              )}
              {action(t('导出视频'), exportClip, true, !range.ok || !!job)}
            </View>
            {result ? (
              <View style={styles.row}>
                {action(
                  t('保存到相册'),
                  () => {
                    if (savingRef.current) return;
                    savingRef.current = true;
                    setSaving(true);
                    void (async () => {
                      try {
                        const permission = await MediaLibrary.requestPermissionsAsync(true);
                        if (permission.granted) {
                          await MediaLibrary.saveToLibraryAsync(result.cacheUri);
                          notify(t('已保存到相册'));
                        } else notify(t('请允许访问相册'));
                      } catch {
                        notify(t('保存失败'));
                      } finally {
                        savingRef.current = false;
                        if (mountedRef.current) setSaving(false);
                      }
                    })();
                  },
                  false,
                  saving,
                )}
                {action(t('分享切片'), () => {
                  void (async () => {
                    try {
                      const available = await Sharing.isAvailableAsync();
                      if (!available) {
                        notify(t('当前设备不支持分享'));
                        return;
                      }
                      await Sharing.shareAsync(result.cacheUri, {
                        mimeType: 'video/mp4',
                        ...(Platform.OS === 'ios' ? { UTI: 'public.mpeg-4' } : {}),
                      });
                    } catch {
                      notify(t('分享失败'));
                    }
                  })();
                })}
              </View>
            ) : null}
          </FadeInView>
        ) : null}
        {tool === 'notes' ? (
          <>
            <Text style={[styles.body, { color: p.labelSecondary }]}>
              {live
                ? t('从现在开始转写正在播放的直播。关闭播放器后清除本次文字稿。')
                : t('先转写录播，再生成总结和精彩时间点。关闭播放器后清除本次文字稿。')}
            </Text>
            {live && !canCaptureLiveAudio ? (
              <Text style={{ color: p.labelSecondary }}>{t('当前播放内核不支持实时转写')}</Text>
            ) : null}
            <View style={styles.row}>
              {action(
                live ? t('实时转写') : t('转写录播'),
                transcribe,
                false,
                !!job || (live ? !canCaptureLiveAudio : !supportsClips),
              )}
              {action(t('AI 设置'), () => open('settings'), false, !!job)}
            </View>
            {rows.length ? (
              <View style={styles.row}>
                {action(t('文字稿') + ' · ' + rows.length, () => open('transcript'))}
                {action(t('生成总结'), () => void summarize(), true, !!job)}
              </View>
            ) : null}
            {job === 'transcribe' && rows.length ? (
              <Text style={[styles.body, { color: p.label }]}>{rows[rows.length - 1].text}</Text>
            ) : null}
            {summary ? (
              <FadeInView style={styles.content}>
                <Text selectable style={[styles.body, { color: p.label }]}>
                  {summary.summary}
                </Text>
                {summary.highlights.map((h, i) => (
                  <View key={i} style={[styles.highlight, { backgroundColor: p.fill2 }]}>
                    <Text style={[styles.label, { color: p.label }]}>{h.title}</Text>
                    <Text style={{ color: p.labelSecondary }}>
                      {clock(h.startSec)} – {clock(h.endSec)}
                    </Text>
                    {!live ? (
                      <View style={styles.row}>
                        {action(t('跳转播放'), () => seek(h.startSec))}
                        {supportsClips
                          ? action(
                              t('裁剪片段'),
                              () => {
                                preset.current = [h.startSec, h.endSec];
                                open('clip');
                              },
                              true,
                              !!job,
                            )
                          : null}
                      </View>
                    ) : null}
                  </View>
                ))}
              </FadeInView>
            ) : null}
          </>
        ) : null}
        {tool === 'transcript'
          ? rows.map((r, i) => (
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
            ))
          : null}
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
  time: {
    minHeight: 46,
    borderRadius: 12,
    fontSize: 16,
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
    flex: 1.3,
    padding: 6,
  },
  link: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  confirmBox: { gap: 12, borderRadius: 16, borderCurve: 'continuous', padding: 14 },
  highlight: { gap: 8, borderRadius: 16, borderCurve: 'continuous', padding: 14 },
  segment: {
    flexDirection: 'row',
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingBottom: 8,
  },
  stamp: { fontVariant: ['tabular-nums'], fontSize: 14, fontWeight: '600' },
});

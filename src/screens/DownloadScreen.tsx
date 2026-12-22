import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { useFocusedBackHandler } from '../hooks/useFocusedBackHandler';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect, useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import Clipboard from '@react-native-clipboard/clipboard';
import * as FileSystem from 'expo-file-system/legacy';
import * as ScreenOrientation from 'expo-screen-orientation';
import * as Sharing from 'expo-sharing';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { showDialog } from '../components/AppDialog';
import DanmakuListSheet, {
  type DanmakuListEntry,
  type DanmakuListSheetProps,
} from '../components/DanmakuListSheet';
import DanmakuSettingsSheet from '../components/DanmakuSettingsSheet';
import { GlassSegmentedScroll } from '../components/GlassSegmented';
import { GlassSurface } from '../components/GlassSurface';
import { HeaderAction } from '../components/HeaderAction';
import { ScalePressable } from '../components/Motion';
import { NetworkImage } from '../components/NetworkImage';
import { PerfFlatList } from '../components/PerfFlatList';
import ScreenHeader from '../components/ScreenHeader';
import { EmptyState } from '../components/StateViews';
import { UserProfileSheet, type UserProfileTarget } from '../components/UserProfileSheet';
import { VoiceMessageBar } from '../components/VoiceMessageBar';
import { useDockInset } from '../hooks/useDockInset';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { useI18n } from '../i18n';
import { setLiveImmersiveMode } from '../native/LivePlayer';
import { isMediaTrimAvailable, trimMp4Clip, type MediaTrimResult } from '../native/MediaTrim';
import { extractVideoThumbnail, peekVideoThumbnail } from '../native/VideoSnapshot';
import { formatClockMs, parseClockToMs, validateTrimWindow } from '../utils/mediaTrim';
import PlayerScreen from '../player';
import { usePlayerStore } from '../player/store/playerStore';
import {
  attachDanmakuToDownload,
  clearFinishedDownloads,
  deleteDownloadItem,
  DownloadItem,
  enqueueDownload,
  exportExistingDownload,
  loadDownloadItems,
  openDownloadItem,
  pauseDownloadItem,
  peekDownloadItems,
  resolveDownloadItemUri,
  resumeDownloadItem,
  saveDownloadItemToGallery,
  subscribeDownloads,
} from '../services/downloads';
import {
  extractLiveIdFromReplayUrl,
  fetchReplayDanmakuItems,
  loadLocalReplayDanmaku,
} from '../services/replayDanmaku';
import { mutateFollowedIdShared } from '../services/pocketSharedData';
import { useVoiceAsrStore, type TranscriptCacheEntry } from '../services/voiceAsr';
import type { RootStackParamList } from '../navigation/types';
import { useSettingsStore, useUiStore } from '../store';
import { fontFamily, radii, usePalette } from '../theme';
import type { DanmakuItem } from '../utils/danmaku';
import {
  downloadCategoryOfItem,
  pickDefaultDownloadCategory,
  type DownloadCategoryKey,
} from '../utils/downloadCategories';
import { formatDuration, formatTimestamp } from '../utils/format';
import { formatReplayDateTag, stripMediaExtension } from '../utils/hlsParse';
import { thumbUrl } from '../utils/imageThumb';
import {
  getResumePosition,
  saveResumePosition,
  clearResumePosition,
  saveRecentWatch,
  removeRecentWatch,
} from '../utils/resumePosition';
import { isBatteryOptimizationIgnored, requestBatteryWhitelist } from '../utils/batteryWhitelist';

type CategoryKey = DownloadCategoryKey;

const BATTERY_BANNER_DISMISSED_KEY = 'yaya_download_battery_banner_dismissed_v1';

const DownloadVideoThumb = React.memo(function DownloadVideoThumb({
  sourceUri,
  tint,
  tintSoft,
}: {
  sourceUri: string;
  tint: string;
  tintSoft: string;
}) {
  const [thumbUri, setThumbUri] = useState<string>(() => peekVideoThumbnail(sourceUri)?.uri || '');

  useEffect(() => {
    const clean = String(sourceUri || '').trim();
    if (!clean) {
      setThumbUri('');
      return undefined;
    }
    const peeked = peekVideoThumbnail(clean);
    if (peeked?.uri) {
      setThumbUri(peeked.uri);
      return undefined;
    }
    let alive = true;
    void extractVideoThumbnail(clean).then((res) => {
      if (alive && res?.uri) setThumbUri(res.uri);
    });
    return () => {
      alive = false;
    };
  }, [sourceUri]);

  if (!thumbUri) {
    return (
      <View style={[styles.taskThumb, styles.taskThumbIcon, { backgroundColor: tintSoft }]}>
        <MaterialCommunityIcons name="video-outline" size={22} color={tint} />
      </View>
    );
  }

  return (
    <View style={[styles.taskThumb, styles.taskThumbVideoWrap, { backgroundColor: tintSoft }]}>
      <Image
        source={{ uri: thumbUri }}
        style={StyleSheet.absoluteFill}
        resizeMode="cover"
        fadeDuration={0}
        onError={() => setThumbUri('')}
      />
      <View style={styles.taskThumbPlayBadge}>
        <MaterialCommunityIcons name="play" size={14} color="#FFFFFF" style={{ marginLeft: 1 }} />
      </View>
    </View>
  );
});

function formatBytes(value?: number) {
  if (value === undefined || value === null) return '--';
  const bytes = Number(value) || 0;
  if (bytes <= 0) return '0 B';
  if (bytes > 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (bytes > 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes > 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function sortDownloadItems(list: DownloadItem[]): DownloadItem[] {
  const order: Record<string, number> = {
    downloading: 0,
    queued: 1,
    paused: 2,
    failed: 3,
    done: 4,
  };
  return [...list].sort(
    (a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || b.createdAt - a.createdAt,
  );
}

function typeIcon(type: DownloadItem['type']): string {
  if (type === 'image') return 'image';
  if (type === 'video') return 'video';
  if (type === 'audio' || type === 'voice') return 'microphone';
  if (type === 'replay') return 'play-box-multiple';
  return 'file';
}

const DownloadDanmakuSheet = React.memo(function DownloadDanmakuSheet(
  props: Omit<DanmakuListSheetProps, 'currentTime'>,
) {
  const danmakuClock = usePlayerStore((s) => (props.visible ? s.position : 0));
  return <DanmakuListSheet {...props} currentTime={danmakuClock} />;
});

interface DownloadTaskRowProps {
  task: DownloadItem;
  activeCategory: CategoryKey;
  imageTileSize: number;
  palette: ReturnType<typeof usePalette>;
  t: ReturnType<typeof useI18n>['t'];
  onPreviewImage: (task: DownloadItem) => void;
  onRetry: (task: DownloadItem) => void;
  onPause: (task: DownloadItem) => void;
  onRemove: (task: DownloadItem) => void;
  onOpenPlayer: (task: DownloadItem) => void;
  onOpenExternal: (task: DownloadItem) => void;
  onOpenTrim: (task: DownloadItem) => void;
  onExport: (task: DownloadItem) => void;
  onShareImage: (task: DownloadItem) => void;
  onExportTranscript: (task: DownloadItem, entry: TranscriptCacheEntry) => void;
}

const DownloadTaskRow = React.memo(function DownloadTaskRow({
  task,
  activeCategory,
  imageTileSize,
  palette,
  t,
  onPreviewImage,
  onRetry,
  onPause,
  onRemove,
  onOpenPlayer,
  onOpenExternal,
  onOpenTrim,
  onExport,
  onShareImage,
  onExportTranscript,
}: DownloadTaskRowProps) {
  const isAudioDone = (task.type === 'audio' || task.type === 'voice') && task.status === 'done';
  const audioPlayableUri = task.localUri || task.publicUri || task.url;
  const audioTranscript = useVoiceAsrStore((s) => {
    if (!isAudioDone) return undefined;
    return (
      (audioPlayableUri && s.transcriptsByUrl[audioPlayableUri]) ||
      (task.localUri && s.transcriptsByUrl[task.localUri]) ||
      (task.publicUri && s.transcriptsByUrl[task.publicUri]) ||
      (task.url && s.transcriptsByUrl[task.url]) ||
      undefined
    );
  });

  const progress = Math.round((task.progress || 0) * 100);

  if (activeCategory === 'image') {
    const uri = task.localUri || task.url;
    return (
      <View style={{ width: imageTileSize }}>
        <ScalePressable
          style={[
            styles.imageTile,
            {
              backgroundColor: palette.fill2,
              borderColor: palette.hairline,
            },
          ]}
          pressedScale={0.97}
          onPress={() => {
            if (task.status === 'done') onPreviewImage(task);
            else if (task.status === 'failed' || task.status === 'paused') onRetry(task);
          }}
          onLongPress={() => onRemove(task)}
        >
          {uri ? (
            <NetworkImage
              source={{ uri }}
              style={styles.imageTileImg}
              resizeMode="cover"
              thumbnail={300}
            />
          ) : (
            <View style={styles.imagePlaceholder}>
              <MaterialCommunityIcons
                name="image-outline"
                size={28}
                color={palette.labelTertiary}
              />
            </View>
          )}

          {task.status === 'downloading' || task.status === 'queued' ? (
            <View style={styles.imageStateOverlay}>
              <ActivityIndicator size="small" color="#FFFFFF" />
              <Text style={styles.imageStateText}>{progress}%</Text>
            </View>
          ) : task.status === 'paused' ? (
            <View style={styles.imageStateOverlay}>
              <MaterialCommunityIcons name="play-circle-outline" size={22} color="#FFFFFF" />
              <Text style={styles.imageStateText}>{t('继续')}</Text>
            </View>
          ) : task.status === 'failed' ? (
            <View style={styles.imageStateOverlay}>
              <MaterialCommunityIcons name="refresh" size={22} color="#FF6B6B" />
              <Text style={styles.imageStateText}>{t('重试')}</Text>
            </View>
          ) : null}
        </ScalePressable>
      </View>
    );
  }

  if (activeCategory === 'replay') {
    const dateTag =
      formatReplayDateTag(task.startTime) || formatTimestamp(task.createdAt).slice(0, 10);
    const metaLine = [
      task.nickname,
      dateTag,
      task.durationSec ? formatDuration(task.durationSec) : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const cleanName = stripMediaExtension(task.name);
    const subtitleDiffers =
      task.nickname && cleanName.startsWith(task.nickname)
        ? cleanName.slice(task.nickname.length).replace(/^[_\-\s]+/, '')
        : cleanName;

    return (
      <GlassSurface
        radius={22}
        role="card"
        frostedOnly
        style={[
          styles.replayCard,
          {
            backgroundColor: 'transparent',
            borderColor: palette.innerStroke,
          },
        ]}
      >
        <ScalePressable
          style={styles.replayMainTap}
          pressedScale={0.985}
          disabled={task.status !== 'done'}
          onPress={() => onOpenPlayer(task)}
        >
          <View style={[styles.replayCoverWrap, { backgroundColor: palette.fill3 }]}>
            {task.cover ? (
              <NetworkImage
                source={{ uri: thumbUrl(task.cover, 360) }}
                style={styles.replayCoverImg}
                resizeMode="cover"
              />
            ) : (
              <View style={[styles.replayCoverFallback, { backgroundColor: palette.tintSoft }]}>
                <MaterialCommunityIcons name="play-box-multiple" size={26} color={palette.tint} />
              </View>
            )}
            {task.status === 'done' ? (
              <View style={styles.replayPlayBadge}>
                <MaterialCommunityIcons name="play" size={18} color="#FFFFFF" />
              </View>
            ) : null}
            {task.durationSec && task.durationSec > 0 ? (
              <View style={styles.replayDurPill}>
                <Text style={styles.replayDurText}>{formatDuration(task.durationSec)}</Text>
              </View>
            ) : null}
          </View>

          <View style={styles.replayBody}>
            <Text style={[styles.replayTitle, { color: palette.label }]} numberOfLines={2}>
              {subtitleDiffers || cleanName}
            </Text>
            {metaLine ? (
              <Text
                style={[styles.replayMeta, { color: palette.labelSecondary }]}
                numberOfLines={1}
              >
                {metaLine}
              </Text>
            ) : null}

            {task.status === 'done' ? (
              <View style={styles.replayPills}>
                {task.danmakuCount && task.danmakuCount > 0 ? (
                  <View style={[styles.replayPill, { backgroundColor: palette.tintSoft }]}>
                    <MaterialCommunityIcons
                      name="comment-text-multiple-outline"
                      size={11}
                      color={palette.tint}
                    />
                    <Text style={[styles.replayPillText, { color: palette.tint }]}>
                      {t('{count} 弹幕', { count: task.danmakuCount })}
                    </Text>
                  </View>
                ) : null}
                <View style={[styles.replayPill, { backgroundColor: palette.fill2 }]}>
                  <Text style={[styles.replayPillText, { color: palette.labelSecondary }]}>
                    {formatBytes(task.totalBytes || task.downloadedBytes)}
                  </Text>
                </View>
                <View style={[styles.replayPill, { backgroundColor: palette.fill2 }]}>
                  <Text style={[styles.replayPillText, { color: palette.labelSecondary }]}>
                    {task.publicUri ? t('已存系统下载') : t('本地已缓存')}
                  </Text>
                </View>
              </View>
            ) : (
              <>
                <View style={[styles.progressTrack, { backgroundColor: palette.fill3 }]}>
                  <View
                    style={[
                      styles.progressFill,
                      {
                        backgroundColor:
                          task.status === 'failed'
                            ? palette.danger
                            : task.status === 'paused'
                              ? palette.labelTertiary
                              : palette.tint,
                        width: `${progress}%`,
                      },
                    ]}
                  />
                </View>
                <View style={styles.taskMetaRow}>
                  <Text
                    style={[
                      styles.taskStatus,
                      {
                        color: task.status === 'failed' ? palette.danger : palette.labelSecondary,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {task.status === 'failed'
                      ? t('失败：{msg}', { msg: task.error || '' })
                      : task.status === 'paused'
                        ? task.downloadedBytes && task.downloadedBytes > 0
                          ? t('已暂停 · {downloaded} / {total}', {
                              downloaded: formatBytes(task.downloadedBytes),
                              total: formatBytes(task.totalBytes),
                            })
                          : t('已暂停 · 点击继续')
                        : task.status === 'queued'
                          ? t('排队中')
                          : t('下载中 {downloaded} / {total}', {
                              downloaded: formatBytes(task.downloadedBytes),
                              total: formatBytes(task.totalBytes),
                            })}
                  </Text>
                  <Text style={[styles.taskPercent, { color: palette.labelTertiary }]}>
                    {progress}%
                  </Text>
                </View>
              </>
            )}
          </View>
        </ScalePressable>

        <View style={styles.replayActions}>
          {task.status === 'done' &&
          Platform.OS === 'android' &&
          isMediaTrimAvailable &&
          (task.localUri || task.publicUri) ? (
            <ScalePressable
              accessibilityRole="button"
              accessibilityLabel={t('无损切片导出')}
              onPress={() => onOpenTrim(task)}
              style={[styles.actionBtn, { backgroundColor: palette.tintSoft }]}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <MaterialCommunityIcons name="content-cut" size={16} color={palette.tint} />
            </ScalePressable>
          ) : null}
          {task.status === 'done' && Platform.OS === 'android' && !task.publicUri ? (
            <ScalePressable
              accessibilityRole="button"
              accessibilityLabel={t('保存到系统下载目录')}
              onPress={() => onExport(task)}
              style={[styles.actionBtn, { backgroundColor: palette.tintSoft }]}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <MaterialCommunityIcons
                name="folder-download-outline"
                size={16}
                color={palette.tint}
              />
            </ScalePressable>
          ) : null}
          {task.status === 'downloading' || task.status === 'queued' ? (
            <ScalePressable
              accessibilityRole="button"
              accessibilityLabel={t('暂停下载')}
              onPress={() => onPause(task)}
              style={[styles.actionBtn, { backgroundColor: palette.tintSoft }]}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <MaterialCommunityIcons name="pause" size={16} color={palette.tint} />
            </ScalePressable>
          ) : null}
          {task.status === 'paused' || task.status === 'failed' ? (
            <ScalePressable
              accessibilityRole="button"
              accessibilityLabel={task.status === 'paused' ? t('继续下载') : t('重试')}
              onPress={() => onRetry(task)}
              style={[styles.actionBtn, { backgroundColor: palette.tintSoft }]}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <MaterialCommunityIcons
                name={task.status === 'paused' ? 'play' : 'refresh'}
                size={16}
                color={palette.tint}
              />
            </ScalePressable>
          ) : null}
          <ScalePressable
            onPress={() => onRemove(task)}
            style={styles.actionBtn}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <MaterialCommunityIcons
              name={
                task.status === 'done' || task.status === 'failed' || task.status === 'paused'
                  ? 'delete-outline'
                  : 'close'
              }
              size={17}
              color={palette.danger}
            />
          </ScalePressable>
        </View>
      </GlassSurface>
    );
  }

  const isVideo = task.type === 'video';
  if (isAudioDone) {
    const cleanAudioName = stripMediaExtension(task.name);
    const audioTimeTag = task.startTime
      ? formatTimestamp(task.startTime).slice(0, 16)
      : task.createdAt
        ? formatTimestamp(task.createdAt).slice(0, 16)
        : '';
    const showAudioNick =
      Boolean(task.nickname) && !cleanAudioName.includes(String(task.nickname || ''));
    const audioMeta = [
      showAudioNick ? task.nickname : '',
      audioTimeTag,
      task.streamMode === 'small' ? t('小房间') : task.streamMode === 'big' ? t('大房间') : '',
      task.durationSec ? formatDuration(task.durationSec) : '',
      formatBytes(task.totalBytes || task.downloadedBytes),
      task.publicUri ? t('已存系统下载') : t('仅保存在应用内'),
    ]
      .filter(Boolean)
      .join(' · ');
    const canExportPublic =
      Platform.OS === 'android' && Number(Platform.Version) >= 29 && !task.publicUri;
    return (
      <GlassSurface
        radius={22}
        role="card"
        frostedOnly
        style={[
          styles.audioCard,
          {
            backgroundColor: 'transparent',
            borderColor: palette.innerStroke,
          },
        ]}
      >
        <View style={styles.audioTopRow}>
          {task.avatar ? (
            <NetworkImage
              source={{ uri: thumbUrl(task.avatar, 128) }}
              style={styles.audioAvatar}
              resizeMode="cover"
            />
          ) : (
            <View
              style={[
                styles.taskThumb,
                styles.taskThumbIcon,
                { backgroundColor: palette.tintSoft },
              ]}
            >
              <MaterialCommunityIcons name={typeIcon(task.type)} size={22} color={palette.tint} />
            </View>
          )}
          <View style={styles.taskBody}>
            <Text style={[styles.taskName, { color: palette.label }]} numberOfLines={2}>
              {cleanAudioName}
            </Text>
            <Text style={[styles.taskDoneSub, { color: palette.labelSecondary }]} numberOfLines={1}>
              {audioMeta}
            </Text>
          </View>
          <View style={styles.taskActions}>
            {audioTranscript?.text ? (
              <ScalePressable
                accessibilityRole="button"
                accessibilityLabel={t('导出转写纪要')}
                onPress={() => onExportTranscript(task, audioTranscript)}
                style={[styles.actionBtn, { backgroundColor: palette.tintSoft }]}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <MaterialCommunityIcons
                  name="file-document-outline"
                  size={16}
                  color={palette.tint}
                />
              </ScalePressable>
            ) : null}
            {canExportPublic ? (
              <ScalePressable
                accessibilityRole="button"
                accessibilityLabel={t('保存到系统下载目录')}
                onPress={() => onExport(task)}
                style={[styles.actionBtn, { backgroundColor: palette.tintSoft }]}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <MaterialCommunityIcons
                  name="folder-download-outline"
                  size={16}
                  color={palette.tint}
                />
              </ScalePressable>
            ) : (
              <ScalePressable
                accessibilityRole="button"
                accessibilityLabel={t('分享保存')}
                onPress={() => onShareImage(task)}
                style={[styles.actionBtn, { backgroundColor: palette.tintSoft }]}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <MaterialCommunityIcons
                  name="share-variant-outline"
                  size={16}
                  color={palette.tint}
                />
              </ScalePressable>
            )}
            <ScalePressable
              onPress={() => onRemove(task)}
              style={styles.actionBtn}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <MaterialCommunityIcons name="delete-outline" size={17} color={palette.danger} />
            </ScalePressable>
          </View>
        </View>
        {audioPlayableUri ? (
          <View style={styles.audioBarWrap}>
            <VoiceMessageBar
              fullWidth
              url={audioPlayableUri}
              duration={task.durationSec || 0}
              onFallbackPlay={() => onOpenExternal(task)}
            />
          </View>
        ) : null}
      </GlassSurface>
    );
  }

  return (
    <GlassSurface
      radius={22}
      role="card"
      frostedOnly
      style={[
        styles.task,
        {
          backgroundColor: 'transparent',
          borderColor: palette.innerStroke,
        },
      ]}
    >
      <ScalePressable
        style={styles.taskMainTap}
        pressedScale={0.985}
        disabled={task.status !== 'done'}
        onPress={() => {
          if (isVideo) onOpenPlayer(task);
          else onOpenExternal(task);
        }}
      >
        {isVideo ? (
          <DownloadVideoThumb
            sourceUri={task.localUri || task.publicUri || task.url}
            tint={palette.tint}
            tintSoft={palette.tintSoft}
          />
        ) : (
          <View
            style={[styles.taskThumb, styles.taskThumbIcon, { backgroundColor: palette.tintSoft }]}
          >
            <MaterialCommunityIcons name={typeIcon(task.type)} size={22} color={palette.tint} />
          </View>
        )}
        <View style={styles.taskBody}>
          <Text style={[styles.taskName, { color: palette.label }]} numberOfLines={1}>
            {stripMediaExtension(task.name)}
          </Text>
          {task.status === 'done' ? (
            <Text style={[styles.taskDoneSub, { color: palette.labelSecondary }]} numberOfLines={1}>
              {[
                task.startTime
                  ? formatTimestamp(task.startTime).slice(0, 16)
                  : task.createdAt
                    ? formatTimestamp(task.createdAt).slice(0, 16)
                    : '',
                formatBytes(task.totalBytes || task.downloadedBytes),
                task.publicUri ? t('已存系统下载') : t('仅保存在应用内'),
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          ) : (
            <>
              <View style={[styles.progressTrack, { backgroundColor: palette.fill3 }]}>
                <View
                  style={[
                    styles.progressFill,
                    {
                      backgroundColor:
                        task.status === 'failed'
                          ? palette.danger
                          : task.status === 'paused'
                            ? palette.labelTertiary
                            : palette.tint,
                      width: `${progress}%`,
                    },
                  ]}
                />
              </View>
              <View style={styles.taskMetaRow}>
                <Text
                  style={[
                    styles.taskStatus,
                    {
                      color: task.status === 'failed' ? palette.danger : palette.labelSecondary,
                    },
                  ]}
                  numberOfLines={1}
                >
                  {task.status === 'failed'
                    ? t('失败：{msg}', { msg: task.error || '' })
                    : task.status === 'paused'
                      ? task.downloadedBytes && task.downloadedBytes > 0
                        ? t('已暂停 · {downloaded} / {total}', {
                            downloaded: formatBytes(task.downloadedBytes),
                            total: formatBytes(task.totalBytes),
                          })
                        : t('已暂停 · 点击继续')
                      : task.status === 'queued'
                        ? t('排队中')
                        : t('下载中 {downloaded} / {total}', {
                            downloaded: formatBytes(task.downloadedBytes),
                            total: formatBytes(task.totalBytes),
                          })}
                </Text>
                <Text style={[styles.taskPercent, { color: palette.labelTertiary }]}>
                  {progress}%
                </Text>
              </View>
            </>
          )}
        </View>
      </ScalePressable>

      <View style={styles.taskActions}>
        {task.status === 'done' &&
        Platform.OS === 'android' &&
        isMediaTrimAvailable &&
        isVideo &&
        (task.localUri || task.publicUri) ? (
          <ScalePressable
            accessibilityRole="button"
            accessibilityLabel={t('无损切片导出')}
            onPress={() => onOpenTrim(task)}
            style={[styles.actionBtn, { backgroundColor: palette.tintSoft }]}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <MaterialCommunityIcons name="content-cut" size={16} color={palette.tint} />
          </ScalePressable>
        ) : null}
        {task.status === 'done' && Platform.OS === 'android' && !task.publicUri ? (
          <ScalePressable
            accessibilityRole="button"
            accessibilityLabel={t('保存到系统下载目录')}
            onPress={() => onExport(task)}
            style={[styles.actionBtn, { backgroundColor: palette.tintSoft }]}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <MaterialCommunityIcons name="folder-download-outline" size={16} color={palette.tint} />
          </ScalePressable>
        ) : null}
        {task.status === 'downloading' || task.status === 'queued' ? (
          <ScalePressable
            accessibilityRole="button"
            accessibilityLabel={t('暂停下载')}
            onPress={() => onPause(task)}
            style={[styles.actionBtn, { backgroundColor: palette.tintSoft }]}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <MaterialCommunityIcons name="pause" size={16} color={palette.tint} />
          </ScalePressable>
        ) : null}
        {task.status === 'paused' || task.status === 'failed' ? (
          <ScalePressable
            accessibilityRole="button"
            accessibilityLabel={task.status === 'paused' ? t('继续下载') : t('重试')}
            onPress={() => onRetry(task)}
            style={[styles.actionBtn, { backgroundColor: palette.tintSoft }]}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <MaterialCommunityIcons
              name={task.status === 'paused' ? 'play' : 'refresh'}
              size={16}
              color={palette.tint}
            />
          </ScalePressable>
        ) : null}
        <ScalePressable
          onPress={() => onRemove(task)}
          style={styles.actionBtn}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <MaterialCommunityIcons
            name={
              task.status === 'done' || task.status === 'failed' || task.status === 'paused'
                ? 'delete-outline'
                : 'close'
            }
            size={17}
            color={palette.danger}
          />
        </ScalePressable>
      </View>
    </GlassSurface>
  );
});

export default function DownloadScreen() {
  const navigation = useNavigation<any>();
  const route = useRoute<RouteProp<RootStackParamList, 'DownloadScreen'>>();
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const { width: winW } = useWindowDimensions();
  const imageTileSize = Math.max(80, Math.floor((winW - 20 - 16) / 3));
  const token = useSettingsStore((s) => s.settings.p48Token);
  const showToast = useUiStore((s) => s.showToast);
  useEffect(() => {
    void useVoiceAsrStore.getState().hydrate();
  }, []);

  const [items, setItems] = useState<DownloadItem[]>(() => {
    const cached = peekDownloadItems();
    return cached ? sortDownloadItems(cached) : [];
  });
  const [loadedOnce, setLoadedOnce] = useState(() => peekDownloadItems() !== null);
  const [category, setCategory] = useState<CategoryKey>(() => {
    const cached = peekDownloadItems();
    return cached?.length ? pickDefaultDownloadCategory(cached) : 'replay';
  });
  const userPickedCategoryRef = useRef(false);
  const [imgPreview, setImgPreview] = useState<DownloadItem | null>(null);
  const [savingGallery, setSavingGallery] = useState(false);
  const [batteryWhitelisted, setBatteryWhitelisted] = useState(true);
  const [batteryBannerDismissed, setBatteryBannerDismissed] = useState(true);

  useEffect(() => {
    let alive = true;
    AsyncStorage.getItem(BATTERY_BANNER_DISMISSED_KEY)
      .then((val) => {
        if (alive) setBatteryBannerDismissed(val === '1');
      })
      .catch(() => {
        if (alive) setBatteryBannerDismissed(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const refreshBatteryWhitelist = useCallback(async () => {
    if (Platform.OS !== 'android') return;
    const ignored = await isBatteryOptimizationIgnored();
    setBatteryWhitelisted(ignored);
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    void refreshBatteryWhitelist();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refreshBatteryWhitelist();
    });
    return () => sub.remove();
  }, [refreshBatteryWhitelist]);

  const handleRequestBatteryWhitelist = useCallback(async () => {
    const result = await requestBatteryWhitelist();
    if (result === 'already_ignored') {
      setBatteryWhitelisted(true);
      showToast(t('已加入电池白名单'));
    } else if (result === 'settings') {
      showToast(t('请在电池或耗电管理中允许后台运行'));
    } else if (result === 'unavailable') {
      showToast(t('无法打开系统电池设置，请手动前往应用设置开启'));
    }
  }, [showToast, t]);

  const handleDismissBatteryBanner = useCallback(() => {
    setBatteryBannerDismissed(true);
    void AsyncStorage.setItem(BATTERY_BANNER_DISMISSED_KEY, '1').catch(() => {});
  }, []);

  const [playingTask, setPlayingTask] = useState<{
    item: DownloadItem;
    uri: string;
    danmaku: DanmakuItem[];
    resumeAt: number;
  } | null>(null);
  const [showDanmakuList, setShowDanmakuList] = useState(false);
  const [showDanmakuSettings, setShowDanmakuSettings] = useState(false);
  const [danmakuProfile, setDanmakuProfile] = useState<UserProfileTarget | null>(null);
  const playingTaskRef = useRef(playingTask);
  playingTaskRef.current = playingTask;

  const [trimTask, setTrimTask] = useState<DownloadItem | null>(null);
  const [trimStartText, setTrimStartText] = useState('00:00');
  const [trimEndText, setTrimEndText] = useState('01:00');
  const [trimBusy, setTrimBusy] = useState(false);
  const [trimResult, setTrimResult] = useState<MediaTrimResult | null>(null);

  const openTrimModal = useCallback(
    (task: DownloadItem, presetStartMs?: number, presetEndMs?: number) => {
      const durSec = Number(task.durationSec || 0);
      const defaultEndMs = durSec > 1 ? Math.min(60_000, Math.round(durSec * 1000)) : 60_000;
      const startMs =
        typeof presetStartMs === 'number' && Number.isFinite(presetStartMs) && presetStartMs >= 0
          ? Math.round(presetStartMs)
          : 0;
      const endMs =
        typeof presetEndMs === 'number' &&
        Number.isFinite(presetEndMs) &&
        presetEndMs > startMs + 400
          ? Math.round(presetEndMs)
          : defaultEndMs;
      setTrimTask(task);
      setTrimStartText(formatClockMs(startMs));
      setTrimEndText(formatClockMs(endMs));
      setTrimBusy(false);
      setTrimResult(null);
    },
    [],
  );

  const shiftTrimInput = useCallback(
    (which: 'start' | 'end', deltaMs: number) => {
      const getter = which === 'start' ? trimStartText : trimEndText;
      const setter = which === 'start' ? setTrimStartText : setTrimEndText;
      const cur = parseClockToMs(getter) ?? 0;
      const next = Math.max(0, cur + deltaMs);
      setter(formatClockMs(next));
    },
    [trimEndText, trimStartText],
  );

  const runTrimExport = useCallback(async () => {
    if (!trimTask || trimBusy) return;
    const srcUri = trimTask.localUri || trimTask.publicUri;
    if (!srcUri) {
      showToast(t('未找到本地视频文件'));
      return;
    }
    const durMs =
      Number(trimTask.durationSec || 0) > 0
        ? Math.round(Number(trimTask.durationSec || 0) * 1000)
        : undefined;
    const v = validateTrimWindow(parseClockToMs(trimStartText), parseClockToMs(trimEndText), durMs);
    if (!v.ok) {
      showToast(t(v.reason));
      return;
    }
    setTrimBusy(true);
    try {
      const res = await trimMp4Clip(srcUri, v.startMs, v.endMs, trimTask.name);
      setTrimResult(res);
      showToast(res.publicUri ? t('切片已导出至系统下载目录') : t('切片导出成功'));
    } catch (e: any) {
      showToast(t('切片失败：{msg}', { msg: String(e?.message || e || '') }));
    } finally {
      setTrimBusy(false);
    }
  }, [trimTask, trimBusy, trimStartText, trimEndText, showToast, t]);

  const listBottomInset = useDockInset(24, false, 'DownloadScreen');

  const applyItems = useCallback((list: DownloadItem[]) => {
    const sorted = sortDownloadItems(list);
    setItems(sorted);
    setLoadedOnce(true);
    if (!userPickedCategoryRef.current && sorted.length > 0) {
      setCategory(pickDefaultDownloadCategory(sorted));
    }
  }, []);

  // 下载服务在进度阶段约每 300ms 推送一次；这里再按 300ms 节流全量排序 + setState，
  // 避免大列表在 220ms 级进度事件下反复重排卡顿。done/failed 由服务端立即推送。
  const applyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingItemsRef = useRef<DownloadItem[] | null>(null);
  const lastApplyAtRef = useRef(0);
  const scheduleApplyItems = useCallback(
    (list: DownloadItem[]) => {
      pendingItemsRef.current = list;
      const now = Date.now();
      const elapsed = now - lastApplyAtRef.current;
      if (elapsed >= 300 && !applyTimerRef.current) {
        lastApplyAtRef.current = now;
        const latest = pendingItemsRef.current;
        pendingItemsRef.current = null;
        if (latest) applyItems(latest);
        return;
      }
      if (applyTimerRef.current) return;
      applyTimerRef.current = setTimeout(
        () => {
          applyTimerRef.current = null;
          lastApplyAtRef.current = Date.now();
          const latest = pendingItemsRef.current;
          pendingItemsRef.current = null;
          if (latest) applyItems(latest);
        },
        Math.max(0, 300 - elapsed),
      );
    },
    [applyItems],
  );

  useEffect(() => {
    return () => {
      if (applyTimerRef.current) clearTimeout(applyTimerRef.current);
      applyTimerRef.current = null;
    };
  }, []);

  const refresh = useCallback(async () => {
    const list = await loadDownloadItems();
    applyItems(list);
  }, [applyItems]);

  useFocusEffect(
    useCallback(() => {
      void refresh();
      const unsub = subscribeDownloads((list) => {
        scheduleApplyItems(list);
      });
      return unsub;
    }, [refresh, scheduleApplyItems]),
  );

  const lastRefreshRef = useRef(0);
  const throttledRefresh = useCallback(() => {
    const now = Date.now();
    if (now - lastRefreshRef.current < 400) return;
    lastRefreshRef.current = now;
    // 进度回调直接用内存快照，避免每 400ms 读一次 AsyncStorage 再全量排序。
    const cached = peekDownloadItems();
    if (cached) applyItems(cached);
    else void refresh();
  }, [applyItems, refresh]);

  // Persist playback resume position periodically & on exit
  useEffect(() => {
    if (!playingTask) return;
    const item = playingTask.item;
    const resumeId = item.liveId || item.id;
    const trackRecentWatch = item.type === 'replay' || item.type === 'video';
    const syncWatch = () => {
      const st = usePlayerStore.getState();
      const pos = st.position;
      if (pos >= 2) void saveResumePosition(resumeId, pos);
      if (trackRecentWatch && pos >= 3) {
        void saveRecentWatch({
          id: `download:${resumeId}`,
          sourceType: 'download',
          downloadId: item.id,
          liveId: item.liveId,
          title: stripMediaExtension(item.name),
          memberName: item.nickname,
          cover: item.cover,
          positionSec: pos,
          durationSec: st.duration || Number(item.durationSec) || 0,
        });
      }
    };
    const id = setInterval(syncWatch, 5000);
    return () => {
      clearInterval(id);
      const st = usePlayerStore.getState();
      if (st.position >= 2) void saveResumePosition(resumeId, st.position, true);
      if (trackRecentWatch) {
        const dur = st.duration || Number(item.durationSec) || 0;
        if (dur > 10 && st.position >= dur - 8) {
          void removeRecentWatch(`download:${resumeId}`);
        } else if (st.position >= 3) {
          void saveRecentWatch({
            id: `download:${resumeId}`,
            sourceType: 'download',
            downloadId: item.id,
            liveId: item.liveId,
            title: stripMediaExtension(item.name),
            memberName: item.nickname,
            cover: item.cover,
            positionSec: st.position,
            durationSec: dur,
          });
        }
      }
    };
  }, [playingTask]);

  useEffect(() => {
    return () => {
      setLiveImmersiveMode(false);
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    };
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (!playingTaskRef.current) return;
      if (state === 'active') {
        const wantLandscape = usePlayerStore.getState().fullscreen;
        ScreenOrientation.lockAsync(
          wantLandscape
            ? ScreenOrientation.OrientationLock.LANDSCAPE
            : ScreenOrientation.OrientationLock.PORTRAIT_UP,
        ).catch(() => {});
      }
    });
    return () => sub.remove();
  }, []);

  const closePlayer = useCallback(() => {
    const cur = playingTaskRef.current;
    if (cur) {
      const key = cur.item.liveId || cur.item.id;
      const pos = usePlayerStore.getState().position;
      const dur = usePlayerStore.getState().duration || Number(cur.item.durationSec) || 0;
      const trackRecentWatch = cur.item.type === 'replay' || cur.item.type === 'video';
      if (pos >= 2 && (dur <= 0 || pos < dur - 8)) {
        void saveResumePosition(key, pos, true);
        if (trackRecentWatch && pos >= 3) {
          void saveRecentWatch({
            id: `download:${key}`,
            sourceType: 'download',
            downloadId: cur.item.id,
            liveId: cur.item.liveId,
            title: stripMediaExtension(cur.item.name),
            memberName: cur.item.nickname,
            cover: cur.item.cover,
            positionSec: pos,
            durationSec: dur,
          });
        }
      } else if (dur > 0 && pos >= dur - 8) {
        void clearResumePosition(key);
        if (trackRecentWatch) void removeRecentWatch(`download:${key}`);
      }
    }
    if (usePlayerStore.getState().fullscreen) {
      usePlayerStore.getState().setFullscreen(false);
    }
    setShowDanmakuList(false);
    setShowDanmakuSettings(false);
    setDanmakuProfile(null);
    setLiveImmersiveMode(false);
    ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    setPlayingTask(null);
  }, []);

  useFocusedBackHandler(() => {
    if (!playingTaskRef.current) return false;
    if (usePlayerStore.getState().fullscreen) {
      usePlayerStore.getState().setFullscreen(false);
      return true;
    }
    closePlayer();
    return true;
  });

  const openInAppPlayer = useCallback(
    async (task: DownloadItem) => {
      const playableUri = await resolveDownloadItemUri(task);
      if (!playableUri) {
        showToast(t('本地文件不存在，请重新下载'));
        return;
      }
      const savedResume = await getResumePosition(task.liveId || task.id).catch(() => 0);
      const resumeAt =
        task.durationSec && task.durationSec > 10 && savedResume >= task.durationSec - 8
          ? 0
          : savedResume;
      let initialDanmaku: DanmakuItem[] = [];
      if (task.type === 'replay' && task.danmakuLocalUri) {
        initialDanmaku = await loadLocalReplayDanmaku(task.danmakuLocalUri);
      }
      setShowDanmakuList(false);
      setShowDanmakuSettings(false);
      setDanmakuProfile(null);
      setPlayingTask({
        item: task,
        uri: playableUri,
        danmaku: initialDanmaku,
        resumeAt,
      });

      const resolvedLiveId = task.liveId || extractLiveIdFromReplayUrl(task.url);
      if (task.type === 'replay' && !initialDanmaku.length && (resolvedLiveId || task.danmakuUrl)) {
        void fetchReplayDanmakuItems({
          liveId: resolvedLiveId,
          lrcUrl: task.danmakuUrl,
        })
          .then(async (fetched) => {
            if (!fetched.length) return;
            setPlayingTask((prev) =>
              prev && prev.item.id === task.id ? { ...prev, danmaku: fetched } : prev,
            );
            const savedUri = await attachDanmakuToDownload(task.id, fetched, {
              liveId: resolvedLiveId,
            });
            if (savedUri) void refresh();
          })
          .catch(() => {});
      }
    },
    [refresh, showToast, t],
  );

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const danmakuBackfillAttemptedRef = useRef<Set<string>>(new Set());
  const danmakuBackfillRunningRef = useRef(false);
  useEffect(() => {
    if (danmakuBackfillRunningRef.current) return;
    const candidates = items.filter(
      (it) =>
        it.type === 'replay' &&
        it.status === 'done' &&
        !(it.danmakuCount && it.danmakuCount > 0) &&
        !danmakuBackfillAttemptedRef.current.has(it.id),
    );
    if (!candidates.length) return;
    danmakuBackfillRunningRef.current = true;
    void (async () => {
      let updatedAny = false;
      try {
        for (const task of candidates) {
          if (!mountedRef.current) break;
          danmakuBackfillAttemptedRef.current.add(task.id);
          // 1) 优先恢复磁盘上已存在但漏写 danmakuCount 的本地弹幕 sidecar
          if (task.danmakuLocalUri) {
            const localEntries = await loadLocalReplayDanmaku(task.danmakuLocalUri);
            if (!mountedRef.current) break;
            if (localEntries.length > 0) {
              const saved = await attachDanmakuToDownload(task.id, localEntries);
              if (saved) updatedAny = true;
              continue;
            }
          }
          // 2) 否则用 liveId（或从录播流 URL 反推 liveId）联网补拉官方 LRC 弹幕并回写
          const resolvedLiveId = task.liveId || extractLiveIdFromReplayUrl(task.url);
          if (!resolvedLiveId && !task.danmakuUrl) continue;
          const fetched = await fetchReplayDanmakuItems({
            liveId: resolvedLiveId,
            lrcUrl: task.danmakuUrl,
          }).catch(() => []);
          if (!mountedRef.current) break;
          if (fetched.length > 0) {
            const saved = await attachDanmakuToDownload(task.id, fetched, {
              liveId: resolvedLiveId,
            });
            if (saved) updatedAny = true;
          }
        }
      } finally {
        danmakuBackfillRunningRef.current = false;
        if (mountedRef.current && updatedAny) {
          void refresh();
        }
      }
    })();
  }, [items, refresh]);

  const openInAppPlayerRef = useRef(openInAppPlayer);
  openInAppPlayerRef.current = openInAppPlayer;
  const handledPlayParamRef = useRef('');
  useEffect(() => {
    const targetId = String(route.params?.playDownloadId || '').trim();
    if (!targetId) return;
    const reqKey = `${targetId}:${route.params?.playNonce || 0}`;
    if (handledPlayParamRef.current === reqKey) return;
    const target = items.find((it) => it.id === targetId && it.status === 'done');
    if (!target) return;
    handledPlayParamRef.current = reqKey;
    void openInAppPlayerRef.current(target);
  }, [items, route.params?.playDownloadId, route.params?.playNonce]);

  const handleOpenExternal = useCallback(
    async (item: DownloadItem) => {
      try {
        await openDownloadItem(item);
      } catch (e: any) {
        showToast(t('打开失败：{msg}', { msg: e?.message || e }));
      }
    },
    [showToast, t],
  );

  const handleExport = useCallback(
    async (item: DownloadItem) => {
      try {
        await exportExistingDownload(item);
        showToast(t('已保存到系统下载目录'));
        await refresh();
      } catch (error: any) {
        showToast(t('保存失败：{msg}', { msg: error?.message || error }));
      }
    },
    [refresh, showToast, t],
  );

  const handleSaveImageToGallery = useCallback(
    async (item: DownloadItem) => {
      if (savingGallery) return;
      setSavingGallery(true);
      try {
        const updated = await saveDownloadItemToGallery(item);
        setImgPreview((prev) => (prev && prev.id === updated.id ? updated : prev));
        showToast(t('已保存到系统相册'));
        if (
          updated.galleryUri !== item.galleryUri ||
          updated.galleryAssetId !== item.galleryAssetId
        ) {
          await refresh();
        }
      } catch (e: any) {
        const msg = String(e?.message || e || '');
        showToast(msg === '需要相册权限' ? t('需要相册权限') : t('保存失败：{msg}', { msg }));
      } finally {
        setSavingGallery(false);
      }
    },
    [refresh, savingGallery, showToast, t],
  );

  const handleShareImage = useCallback(
    async (item: DownloadItem) => {
      const uri = item.localUri || item.publicUri;
      if (!uri) {
        showToast(t('本地文件不存在，请重新下载'));
        return;
      }
      try {
        if (await Sharing.isAvailableAsync()) {
          await Sharing.shareAsync(uri);
        } else {
          await handleOpenExternal(item);
        }
      } catch {
        showToast(t('分享失败'));
      }
    },
    [handleOpenExternal, showToast, t],
  );

  const handleExportTranscript = useCallback(
    async (task: DownloadItem, entry: TranscriptCacheEntry) => {
      const title = stripMediaExtension(task.name);
      const lines: string[] = [`# ${title}`, ''];
      if (task.durationSec) lines.push(`- ${t('时长')}：${formatDuration(task.durationSec)}`);
      if (entry.modelId) lines.push(`- ${t('模型')}：${entry.modelId}`);
      lines.push('');
      if (Array.isArray(entry.segments) && entry.segments.length > 0) {
        for (const seg of entry.segments) {
          lines.push(
            `[${formatDuration(seg.startSec)} - ${formatDuration(seg.endSec)}] ${seg.text}`,
          );
        }
      } else {
        lines.push(entry.text);
      }
      const md = lines.join('\n');
      try {
        const dir = FileSystem.cacheDirectory || FileSystem.documentDirectory;
        if (dir && (await Sharing.isAvailableAsync().catch(() => false))) {
          const safeName = title.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || 'transcript';
          const outUri = `${dir}${safeName}-transcript-${Date.now()}.md`;
          await FileSystem.writeAsStringAsync(outUri, md);
          await Sharing.shareAsync(outUri, { mimeType: 'text/markdown' });
          return;
        }
        Clipboard.setString(md);
        showToast(t('已复制转写纪要到剪贴板'));
      } catch {
        Clipboard.setString(md);
        showToast(t('已复制转写纪要到剪贴板'));
      }
    },
    [showToast, t],
  );

  const retryTask = useCallback(
    async (task: DownloadItem) => {
      try {
        const isResuming = task.status === 'paused' || task.status === 'failed';
        showToast(
          isResuming
            ? t('已继续后台下载，可在「下载管理」查看进度')
            : t('已开始后台下载，可在「下载管理」查看进度'),
        );
        const isReplay = task.type === 'replay';
        const resolvedLiveId = task.liveId || extractLiveIdFromReplayUrl(task.url);
        const resolveDanmaku =
          isReplay && (resolvedLiveId || task.danmakuUrl)
            ? () => fetchReplayDanmakuItems({ liveId: resolvedLiveId, lrcUrl: task.danmakuUrl })
            : undefined;
        const result = isResuming
          ? await resumeDownloadItem(task.id, {
              resolveDanmaku,
              onProgress: throttledRefresh,
            })
          : await enqueueDownload({
              url: task.url,
              type: task.type,
              name: task.name,
              replayMeta: isReplay
                ? {
                    liveId: task.liveId,
                    title: stripMediaExtension(task.name),
                    nickname: task.nickname,
                    avatar: task.avatar,
                    cover: task.cover,
                    startTime: task.startTime,
                    durationSec: task.durationSec,
                    danmakuUrl: task.danmakuUrl,
                    hostUserId: task.hostUserId,
                  }
                : undefined,
              resolveDanmaku,
              onProgress: throttledRefresh,
            });
        // enqueueDownload/resumeDownloadItem 若因暂停或仍排队而返回非 done 终态，不能提示“下载完成”。
        if (result?.status !== 'done') return;
        showToast(t('下载完成'));
      } catch (error: any) {
        showToast(t('重试失败：{msg}', { msg: error?.message || error }));
      } finally {
        void refresh();
      }
    },
    [refresh, showToast, t, throttledRefresh],
  );

  const pauseTask = useCallback(
    async (task: DownloadItem) => {
      try {
        await pauseDownloadItem(task.id);
      } catch {}
      void refresh();
    },
    [refresh],
  );

  const remove = useCallback(
    (task: DownloadItem, afterDelete?: () => void) => {
      const active = task.status === 'downloading' || task.status === 'queued';
      showDialog(
        active ? t('取消下载') : t('删除下载'),
        active ? t('确定取消当前下载任务并清理临时文件？') : t('将删除该下载项及本地文件，确定？'),
        [
          { text: t('取消'), style: 'cancel' },
          {
            text: active ? t('停止下载') : t('删除'),
            style: 'destructive',
            onPress: async () => {
              try {
                await deleteDownloadItem(task.id);
              } catch {}
              afterDelete?.();
              void refresh();
            },
          },
        ],
      );
    },
    [refresh, t],
  );

  const clearDone = useCallback(() => {
    showDialog(t('清理完成'), t('将删除所有已完成和失败的下载项及本地文件，确定？'), [
      { text: t('取消'), style: 'cancel' },
      {
        text: t('清理'),
        style: 'destructive',
        onPress: async () => {
          try {
            await clearFinishedDownloads();
          } catch {}
          void refresh();
        },
      },
    ]);
  }, [refresh, t]);

  const counts = useMemo(() => {
    const map: Record<CategoryKey, number> = { replay: 0, onmic: 0, video: 0, image: 0, other: 0 };
    for (const item of items) {
      map[downloadCategoryOfItem(item)] += 1;
    }
    return map;
  }, [items]);

  const activeCategory: CategoryKey = category;

  const segmentOptions = useMemo(() => {
    const hasDownloading = (key: CategoryKey) =>
      items.some(
        (i) =>
          downloadCategoryOfItem(i) === key &&
          (i.status === 'downloading' || i.status === 'queued'),
      );
    return [
      {
        key: 'replay' as const,
        label: counts.replay ? `${t('录播')} (${counts.replay})` : t('录播'),
        dot: hasDownloading('replay'),
      },
      {
        key: 'onmic' as const,
        label: counts.onmic ? `${t('上麦录制')} (${counts.onmic})` : t('上麦录制'),
        dot: hasDownloading('onmic'),
      },
      {
        key: 'video' as const,
        label: counts.video ? `${t('普通视频')} (${counts.video})` : t('普通视频'),
        dot: hasDownloading('video'),
      },
      {
        key: 'image' as const,
        label: counts.image ? `${t('图片')} (${counts.image})` : t('图片'),
        dot: hasDownloading('image'),
      },
      {
        key: 'other' as const,
        label: counts.other ? `${t('语音/文件')} (${counts.other})` : t('语音/文件'),
        dot: hasDownloading('other'),
      },
    ];
  }, [counts.image, counts.onmic, counts.other, counts.replay, counts.video, items, t]);

  const filteredItems = useMemo(
    () => items.filter((item) => downloadCategoryOfItem(item) === activeCategory),
    [activeCategory, items],
  );

  const otherActiveDownload = useMemo(() => {
    return (
      items.find(
        (i) =>
          downloadCategoryOfItem(i) !== activeCategory &&
          (i.status === 'downloading' || i.status === 'queued'),
      ) || null
    );
  }, [activeCategory, items]);

  const hasAnyActiveDownload = useMemo(
    () => items.some((i) => i.status === 'downloading' || i.status === 'queued'),
    [items],
  );

  const totalCategoryBytes = useMemo(
    () =>
      filteredItems.reduce((sum, i) => {
        const b = Number(i.totalBytes || i.downloadedBytes || 0);
        return sum + (Number.isFinite(b) && b > 0 ? b : 0);
      }, 0),
    [filteredItems],
  );

  const doneOrFailedTotal = useMemo(
    () => items.filter((item) => item.status === 'done' || item.status === 'failed').length,
    [items],
  );

  const danmakuListEntries = useMemo<DanmakuListEntry[]>(() => {
    if (!playingTask || playingTask.item.type !== 'replay') return [];
    return playingTask.danmaku.map((d, index) => ({
      id: `dl-dm-${index}-${d.time}`,
      time: d.time,
      nick: d.nick || '',
      text: d.text,
      userId: d.userId,
      avatar: d.avatar,
    }));
  }, [playingTask]);

  const handleSelectCategory = useCallback((next: CategoryKey) => {
    userPickedCategoryRef.current = true;
    setCategory(next);
  }, []);

  const emptyConfig = useMemo(() => {
    if (activeCategory === 'replay') {
      return {
        icon: 'play-box-multiple-outline',
        title: t('暂无已下载的录播'),
        hint: t('可在「直播/回放」长按录播卡片，或播放页点击下载图标保存'),
      };
    }
    if (activeCategory === 'onmic') {
      return {
        icon: 'microphone-outline',
        title: t('暂无上麦录制'),
        hint: t('在上麦房间开启音频录制并保存后，会显示在这里'),
      };
    }
    if (activeCategory === 'video') {
      return {
        icon: 'video-outline',
        title: t('暂无已下载的视频'),
        hint: t('保存房间或动态中的视频后会显示在这里'),
      };
    }
    if (activeCategory === 'image') {
      return {
        icon: 'image-multiple-outline',
        title: t('暂无已下载的图片'),
        hint: t('保存成员图集或消息图片后会显示在这里'),
      };
    }
    return {
      icon: 'folder-outline',
      title: t('暂无语音或文件'),
      hint: t('保存的语音消息或文件会显示在这里'),
    };
  }, [activeCategory, t]);

  const handleOpenTaskPlayer = useCallback(
    (task: DownloadItem) => {
      void openInAppPlayer(task);
    },
    [openInAppPlayer],
  );
  const handleOpenTaskExternal = useCallback(
    (task: DownloadItem) => {
      void handleOpenExternal(task);
    },
    [handleOpenExternal],
  );
  const handleRetryTask = useCallback(
    (task: DownloadItem) => {
      void retryTask(task);
    },
    [retryTask],
  );
  const handlePauseTask = useCallback(
    (task: DownloadItem) => {
      void pauseTask(task);
    },
    [pauseTask],
  );
  const handleExportTask = useCallback(
    (task: DownloadItem) => {
      void handleExport(task);
    },
    [handleExport],
  );
  const handleShareTaskImage = useCallback(
    (task: DownloadItem) => {
      void handleShareImage(task);
    },
    [handleShareImage],
  );
  const handleExportTaskTranscript = useCallback(
    (task: DownloadItem, entry: TranscriptCacheEntry) => {
      void handleExportTranscript(task, entry);
    },
    [handleExportTranscript],
  );

  const renderDownloadItem = useCallback(
    ({ item: task }: { item: DownloadItem }) => (
      <DownloadTaskRow
        task={task}
        activeCategory={activeCategory}
        imageTileSize={imageTileSize}
        palette={palette}
        t={t}
        onPreviewImage={setImgPreview}
        onRetry={handleRetryTask}
        onPause={handlePauseTask}
        onRemove={remove}
        onOpenPlayer={handleOpenTaskPlayer}
        onOpenExternal={handleOpenTaskExternal}
        onOpenTrim={openTrimModal}
        onExport={handleExportTask}
        onShareImage={handleShareTaskImage}
        onExportTranscript={handleExportTaskTranscript}
      />
    ),
    [
      activeCategory,
      handleExportTask,
      handleExportTaskTranscript,
      handleOpenTaskExternal,
      handleOpenTaskPlayer,
      handlePauseTask,
      handleRetryTask,
      handleShareTaskImage,
      imageTileSize,
      openTrimModal,
      palette,
      remove,
      t,
    ],
  );

  if (playingTask) {
    const isReplay = playingTask.item.type === 'replay';
    return (
      <View style={styles.playerPage}>
        <PlayerScreen
          source={{
            kind: 'vod',
            url: playingTask.uri,
            liveId: playingTask.item.liveId,
            coverPortrait: true,
          }}
          meta={{
            title: stripMediaExtension(playingTask.item.name),
            cover: playingTask.item.cover,
          }}
          pocket={
            isReplay
              ? {
                  name: playingTask.item.nickname || stripMediaExtension(playingTask.item.name),
                  avatar: playingTask.item.avatar,
                  liveId: playingTask.item.liveId,
                  replayComments: playingTask.danmaku,
                  onHostPress:
                    playingTask.item.hostUserId || playingTask.item.nickname
                      ? () =>
                          setDanmakuProfile({
                            nick: playingTask.item.nickname,
                            avatar: playingTask.item.avatar,
                            userId: playingTask.item.hostUserId,
                          })
                      : undefined,
                  onCommentPress: (entry) =>
                    setDanmakuProfile({
                      nick: entry.nick,
                      avatar: entry.avatar,
                      userId: entry.userId ? String(entry.userId) : undefined,
                      missingIdMessage: t('录播弹幕未提供用户 ID，无法加载完整资料'),
                    }),
                }
              : undefined
          }
          danmaku={isReplay ? { type: 'lrc', lrcUrl: '' } : { type: 'none' }}
          features={{
            rate: true,
            danmaku: isReplay,
            kernelSwitch: true,
            resume: true,
          }}
          resumeAt={playingTask.resumeAt}
          onTrimAbLoop={
            isMediaTrimAvailable &&
            (playingTask.item.type === 'replay' || playingTask.item.type === 'video')
              ? (startSec, endSec) => {
                  const target = playingTask.item;
                  closePlayer();
                  openTrimModal(target, Math.round(startSec * 1000), Math.round(endSec * 1000));
                }
              : undefined
          }
          extraActions={[
            ...(isReplay
              ? [
                  {
                    key: 'danmaku',
                    icon: 'cog',
                    label: t('弹幕设置'),
                    onPress: () => setShowDanmakuSettings(true),
                  },
                  {
                    key: 'danmakuList',
                    icon: 'format-list-bulleted',
                    label: t('弹幕列表'),
                    active: showDanmakuList,
                    onPress: () => setShowDanmakuList((v) => !v),
                  },
                ]
              : []),
            ...(/^https?:\/\//i.test(String(playingTask.item.url || ''))
              ? [
                  {
                    key: 'redownload',
                    icon: 'download-outline',
                    label: t('重新下载'),
                    onPress: () => {
                      const targetTask = playingTask.item;
                      showDialog(
                        t('重新下载'),
                        t('将清除当前播放进度并重新下载该文件，确定继续吗？'),
                        [
                          { text: t('取消'), style: 'cancel' },
                          {
                            text: t('重新下载'),
                            style: 'destructive',
                            onPress: () => {
                              closePlayer();
                              void clearResumePosition(targetTask.liveId || targetTask.id);
                              void retryTask(targetTask);
                            },
                          },
                        ],
                      );
                    },
                  },
                ]
              : []),
            {
              key: 'externalOpen',
              icon: 'open-in-new',
              label: t('外部播放'),
              onPress: () => void handleOpenExternal(playingTask.item),
            },
          ]}
          onClose={closePlayer}
          persistent
        >
          {isReplay ? (
            <DownloadDanmakuSheet
              visible={showDanmakuList}
              onClose={() => setShowDanmakuList(false)}
              entries={danmakuListEntries}
              onSeek={(sec) => usePlayerStore.getState().setSeekTarget(sec)}
              live={false}
              loading={false}
              onOpenProfile={(entry) =>
                setDanmakuProfile({
                  nick: entry.nick,
                  avatar: entry.avatar,
                  userId: entry.userId != null ? String(entry.userId) : undefined,
                })
              }
            />
          ) : null}
        </PlayerScreen>

        <UserProfileSheet
          visible={!!danmakuProfile}
          target={danmakuProfile}
          appearance="dark"
          onClose={() => setDanmakuProfile(null)}
          onOpenChat={({ id, name }) => {
            setDanmakuProfile(null);
            navigation.navigate('PrivateMessagesScreen', {
              targetUserId: id,
              targetName: name,
              nonce: Date.now(),
            });
          }}
          onOpenMemberPage={({ memberId, name, avatar, member }) => {
            if (usePlayerStore.getState().fullscreen) {
              usePlayerStore.getState().setFullscreen(false);
            }
            setDanmakuProfile(null);
            navigation.navigate('ProfileScreen', {
              memberId,
              memberName: name,
              memberAvatar: avatar,
              member,
              nonce: Date.now(),
            });
          }}
          onFollowChanged={(id, following) => {
            mutateFollowedIdShared(token, id, following);
          }}
        />
        <DanmakuSettingsSheet
          staticFeed
          visible={showDanmakuSettings}
          onClose={() => setShowDanmakuSettings(false)}
        />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <ScreenHeader
        title={t('下载管理')}
        right={
          <HeaderAction label={t('清理')} onPress={clearDone} disabled={doneOrFailedTotal === 0} />
        }
      />

      <View style={{ flex: 1 }}>
        <View style={styles.topTabsWrap}>
          <GlassSegmentedScroll
            options={segmentOptions}
            value={activeCategory}
            onChange={handleSelectCategory}
            labelFontSize={13}
            cellPaddingHorizontal={11}
          />

          {otherActiveDownload ? (
            <ScalePressable
              onPress={() => handleSelectCategory(downloadCategoryOfItem(otherActiveDownload))}
              pressedScale={0.98}
              style={[
                styles.crossNotice,
                { backgroundColor: palette.tintSoft, borderColor: palette.innerStroke },
              ]}
            >
              <ActivityIndicator size="small" color={palette.tint} />
              <Text style={[styles.crossNoticeText, { color: palette.label }]} numberOfLines={1}>
                {t('{name} 正在下载 ({pct}%) · 点击查看', {
                  name: stripMediaExtension(otherActiveDownload.name),
                  pct: Math.round((otherActiveDownload.progress || 0) * 100),
                })}
              </Text>
              <MaterialCommunityIcons name="chevron-right" size={16} color={palette.tint} />
            </ScalePressable>
          ) : null}

          {filteredItems.length > 0 ? (
            <View style={styles.summaryRow}>
              <Text style={[styles.summaryText, { color: palette.labelSecondary }]}>
                {t('{count} 项', { count: filteredItems.length })}
                {totalCategoryBytes > 0 ? ` · ${formatBytes(totalCategoryBytes)}` : ''}
              </Text>
              {activeCategory === 'replay' ? (
                <Text style={[styles.summaryHint, { color: palette.labelTertiary }]}>
                  {t('点击使用内置播放器（含弹幕）')}
                </Text>
              ) : activeCategory === 'image' ? (
                <Text style={[styles.summaryHint, { color: palette.labelTertiary }]}>
                  {t('长按图片可快速删除')}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>

        {Platform.OS === 'android' &&
        hasAnyActiveDownload &&
        !batteryWhitelisted &&
        !batteryBannerDismissed ? (
          <View style={styles.batteryBannerWrap}>
            <View
              style={[
                styles.crossNotice,
                { backgroundColor: palette.warningSoft, borderColor: palette.innerStroke },
              ]}
            >
              <ScalePressable
                onPress={() => void handleRequestBatteryWhitelist()}
                pressedScale={0.98}
                style={styles.batteryBannerTap}
                accessibilityRole="button"
                accessibilityLabel={t('切后台易中断下载 · 点此加入电池白名单')}
              >
                <MaterialCommunityIcons
                  name="battery-alert-variant-outline"
                  size={15}
                  color={palette.warning}
                />
                <Text style={[styles.crossNoticeText, { color: palette.label }]} numberOfLines={1}>
                  {t('切后台易中断下载 · 点此加入电池白名单')}
                </Text>
              </ScalePressable>
              <TouchableOpacity
                onPress={handleDismissBatteryBanner}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel={t('关闭')}
                style={styles.batteryBannerClose}
              >
                <MaterialCommunityIcons name="close" size={15} color={palette.labelSecondary} />
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        <PerfFlatList
          key={activeCategory === 'image' ? 'dl-grid-image' : 'dl-list-media'}
          data={filteredItems}
          numColumns={activeCategory === 'image' ? 3 : 1}
          columnWrapperStyle={activeCategory === 'image' ? styles.imageGridRow : undefined}
          keyExtractor={(item) => item.id}
          contentContainerStyle={[
            activeCategory === 'image' ? styles.imageGridList : styles.list,
            { paddingBottom: listBottomInset },
          ]}
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={7}
          ListEmptyComponent={
            loadedOnce ? (
              <EmptyState
                icon={emptyConfig.icon}
                title={emptyConfig.title}
                hint={emptyConfig.hint}
              />
            ) : null
          }
          renderItem={renderDownloadItem}
        />
      </View>

      {imgPreview ? (
        <Modal
          visible
          transparent
          animationType="fade"
          statusBarTranslucent
          navigationBarTranslucent
          onRequestClose={() => setImgPreview(null)}
        >
          <View style={styles.imgModal}>
            <TouchableOpacity
              style={[styles.imgCloseTop, { top: Math.max(insets.top + 10, 18) }]}
              onPress={() => setImgPreview(null)}
              accessibilityLabel={t('关闭')}
            >
              <MaterialCommunityIcons name="close" size={22} color="#FFFFFF" />
            </TouchableOpacity>
            <ScalePressable
              style={styles.imgStage}
              activeOpacity={1}
              onPress={() => setImgPreview(null)}
            >
              <NetworkImage
                source={{ uri: imgPreview.localUri || imgPreview.url }}
                style={styles.imgFull}
                resizeMode="contain"
              />
            </ScalePressable>
            <View
              style={[styles.imgActionBar, { paddingBottom: Math.max(insets.bottom + 14, 24) }]}
            >
              <TouchableOpacity
                style={styles.imgActionBtn}
                disabled={savingGallery}
                onPress={() => void handleSaveImageToGallery(imgPreview)}
              >
                <MaterialCommunityIcons name="content-save-outline" size={20} color="#FFFFFF" />
                <Text style={styles.imgActionText}>{t('存到相册')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.imgActionBtn}
                onPress={() => void handleShareImage(imgPreview)}
              >
                <MaterialCommunityIcons name="share-variant-outline" size={20} color="#FFFFFF" />
                <Text style={styles.imgActionText}>{t('分享')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.imgActionBtn}
                onPress={() =>
                  remove(imgPreview, () => {
                    setImgPreview(null);
                  })
                }
              >
                <MaterialCommunityIcons name="delete-outline" size={20} color="#FF6B6B" />
                <Text style={[styles.imgActionText, { color: '#FF6B6B' }]}>{t('删除')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>
      ) : null}

      <Modal
        visible={Boolean(trimTask)}
        transparent
        statusBarTranslucent
        navigationBarTranslucent
        animationType="slide"
        onRequestClose={() => {
          if (!trimBusy) setTrimTask(null);
        }}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.trimShade}
        >
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => {
              if (!trimBusy) setTrimTask(null);
            }}
          />
          <View
            style={[
              styles.trimSheet,
              { backgroundColor: palette.surface, paddingBottom: Math.max(insets.bottom, 18) },
            ]}
          >
            <View style={styles.trimHeader}>
              <Text style={[styles.trimTitle, { color: palette.label }]}>{t('无损切片导出')}</Text>
              <TouchableOpacity
                onPress={() => {
                  if (!trimBusy) setTrimTask(null);
                }}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <MaterialCommunityIcons name="close" size={20} color={palette.labelSecondary} />
              </TouchableOpacity>
            </View>
            {trimTask ? (
              <Text style={[styles.trimSub, { color: palette.labelSecondary }]} numberOfLines={2}>
                {stripMediaExtension(trimTask.name)}
              </Text>
            ) : null}
            <View style={styles.trimFieldRow}>
              <Text style={[styles.trimFieldLabel, { color: palette.labelSecondary }]}>
                {t('开始时间')}
              </Text>
              <View style={styles.trimInputGroup}>
                <ScalePressable
                  onPress={() => shiftTrimInput('start', -10_000)}
                  style={[styles.trimStepBtn, { backgroundColor: palette.fill2 }]}
                >
                  <Text style={[styles.trimStepText, { color: palette.label }]}>-10s</Text>
                </ScalePressable>
                <TextInput
                  style={[
                    styles.trimInput,
                    { color: palette.label, backgroundColor: palette.fill2 },
                  ]}
                  value={trimStartText}
                  onChangeText={setTrimStartText}
                  placeholder="00:00"
                  placeholderTextColor={palette.labelTertiary}
                />
                <ScalePressable
                  onPress={() => shiftTrimInput('start', 10_000)}
                  style={[styles.trimStepBtn, { backgroundColor: palette.fill2 }]}
                >
                  <Text style={[styles.trimStepText, { color: palette.label }]}>+10s</Text>
                </ScalePressable>
              </View>
            </View>
            <View style={styles.trimFieldRow}>
              <Text style={[styles.trimFieldLabel, { color: palette.labelSecondary }]}>
                {t('结束时间')}
              </Text>
              <View style={styles.trimInputGroup}>
                <ScalePressable
                  onPress={() => shiftTrimInput('end', -10_000)}
                  style={[styles.trimStepBtn, { backgroundColor: palette.fill2 }]}
                >
                  <Text style={[styles.trimStepText, { color: palette.label }]}>-10s</Text>
                </ScalePressable>
                <TextInput
                  style={[
                    styles.trimInput,
                    { color: palette.label, backgroundColor: palette.fill2 },
                  ]}
                  value={trimEndText}
                  onChangeText={setTrimEndText}
                  placeholder="01:00"
                  placeholderTextColor={palette.labelTertiary}
                />
                <ScalePressable
                  onPress={() => shiftTrimInput('end', 10_000)}
                  style={[styles.trimStepBtn, { backgroundColor: palette.fill2 }]}
                >
                  <Text style={[styles.trimStepText, { color: palette.label }]}>+10s</Text>
                </ScalePressable>
              </View>
            </View>
            <Text style={[styles.trimHint, { color: palette.labelTertiary }]}>
              {t('直接重封装原流音视频轨，不重编码；实际起点会自动对齐最近关键帧')}
            </Text>
            {trimResult ? (
              <View style={[styles.trimResultBox, { backgroundColor: palette.tintSoft }]}>
                <Text style={[styles.trimResultText, { color: palette.tint }]} numberOfLines={2}>
                  {trimResult.fileName} · {formatBytes(trimResult.sizeBytes)}
                </Text>
                <TouchableOpacity
                  style={[styles.trimShareBtn, { backgroundColor: palette.tint }]}
                  onPress={() => {
                    void Sharing.shareAsync(trimResult.cacheUri, { mimeType: 'video/mp4' }).catch(
                      () => {},
                    );
                  }}
                >
                  <Text style={[styles.trimShareText, { color: palette.onTint }]}>
                    {t('分享切片')}
                  </Text>
                </TouchableOpacity>
              </View>
            ) : null}
            <TouchableOpacity
              style={[
                styles.trimExportBtn,
                { backgroundColor: palette.tint, opacity: trimBusy ? 0.65 : 1 },
              ]}
              disabled={trimBusy}
              onPress={() => void runTrimExport()}
            >
              {trimBusy ? (
                <ActivityIndicator size="small" color={palette.onTint} />
              ) : (
                <Text style={[styles.trimExportText, { color: palette.onTint }]}>
                  {t('开始无损导出')}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  playerPage: { flex: 1, backgroundColor: '#000000' },
  topTabsWrap: { paddingHorizontal: 14, paddingTop: 4, paddingBottom: 6, gap: 8 },
  crossNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  crossNoticeText: { flex: 1, fontSize: 12, fontFamily: fontFamily.system, fontWeight: '600' },
  batteryBannerWrap: { paddingHorizontal: 14, paddingBottom: 6 },
  batteryBannerTap: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  batteryBannerClose: {
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
  },
  summaryText: { fontSize: 12, fontFamily: fontFamily.system, fontWeight: '600' },
  summaryHint: { fontSize: 11, fontFamily: fontFamily.system },

  list: { paddingHorizontal: 12, paddingTop: 4 },
  imageGridList: { paddingHorizontal: 10, paddingTop: 4 },
  imageGridRow: { gap: 8, marginBottom: 8 },
  imageTile: {
    width: '100%',
    aspectRatio: 1,
    borderRadius: 16,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  imageTileImg: { width: '100%', height: '100%' },
  imagePlaceholder: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  imageStateOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.52)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  imageStateText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },

  replayCard: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
    padding: 10,
    borderRadius: radii.lg,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  replayMainTap: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  replayCoverWrap: {
    width: 76,
    height: 92,
    borderRadius: 14,
    borderCurve: 'continuous',
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  replayCoverImg: { width: '100%', height: '100%' },
  replayCoverFallback: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  replayPlayBadge: {
    position: 'absolute',
    width: 32,
    height: 32,
    borderRadius: 16,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(0,0,0,0.54)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  replayDurPill: {
    position: 'absolute',
    right: 4,
    bottom: 4,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 6,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(0,0,0,0.68)',
  },
  replayDurText: {
    color: '#FFFFFF',
    fontSize: 9.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  replayBody: { flex: 1, minWidth: 0 },
  replayTitle: {
    fontSize: 14.5,
    lineHeight: 20,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  replayMeta: { fontSize: 12, fontFamily: fontFamily.system, marginTop: 3 },
  replayPills: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 7 },
  replayPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  replayPillText: { fontSize: 10.5, fontFamily: fontFamily.system, fontWeight: '600' },
  replayActions: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginLeft: 8,
  },

  task: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
    padding: 12,
    borderRadius: radii.lg,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  audioCard: {
    marginBottom: 8,
    padding: 12,
    borderRadius: radii.lg,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  audioTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  audioAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderCurve: 'continuous',
    marginRight: 12,
  },
  audioBarWrap: {
    width: '100%',
  },
  taskMainTap: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center' },
  taskThumb: {
    width: 48,
    height: 48,
    borderRadius: 12,
    borderCurve: 'continuous',
    marginRight: 12,
  },
  taskThumbIcon: { alignItems: 'center', justifyContent: 'center' },
  taskThumbVideoWrap: {
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  taskThumbPlayBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(0,0,0,0.52)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  taskBody: { flex: 1, minWidth: 0 },
  taskName: { fontSize: 14, fontFamily: fontFamily.system, fontWeight: '600' },
  taskDoneSub: { fontSize: 12, fontFamily: fontFamily.system, marginTop: 4 },
  progressTrack: {
    height: 4,
    marginTop: 8,
    borderRadius: 2,
    borderCurve: 'continuous',
    overflow: 'hidden',
    backgroundColor: 'transparent',
  },
  progressFill: { height: 4, borderRadius: 2, borderCurve: 'continuous' },
  taskMetaRow: { flexDirection: 'row', alignItems: 'center', marginTop: 6 },
  taskStatus: { fontSize: 11, fontFamily: fontFamily.system, flex: 1 },
  taskPercent: { fontSize: 11, fontWeight: '800' },
  taskActions: { flexDirection: 'row', alignItems: 'center', gap: 8, marginLeft: 10 },
  actionBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },

  imgModal: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.95)',
  },
  imgCloseTop: {
    position: 'absolute',
    right: 16,
    zIndex: 10,
    width: 38,
    height: 38,
    borderRadius: 19,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  imgStage: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  imgFull: { width: '100%', height: '82%' },
  imgActionBar: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 18,
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  imgActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  imgActionText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  trimShade: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.52)',
    justifyContent: 'flex-end',
  },
  trimSheet: {
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderCurve: 'continuous',
    paddingHorizontal: 16,
    paddingTop: 14,
  },
  trimHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  trimTitle: {
    fontSize: 16,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  trimSub: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    marginBottom: 14,
  },
  trimFieldRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
    gap: 10,
  },
  trimFieldLabel: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    minWidth: 64,
  },
  trimInputGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  trimStepBtn: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderCurve: 'continuous',
  },
  trimStepText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  trimInput: {
    flex: 1,
    height: 38,
    borderRadius: 10,
    borderCurve: 'continuous',
    paddingHorizontal: 10,
    textAlign: 'center',
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  trimHint: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    lineHeight: 16,
    marginBottom: 12,
  },
  trimResultBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderCurve: 'continuous',
    marginBottom: 12,
  },
  trimResultText: {
    flex: 1,
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  trimShareBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    borderCurve: 'continuous',
  },
  trimShareText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  trimExportBtn: {
    height: 44,
    borderRadius: 14,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  trimExportText: {
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
});

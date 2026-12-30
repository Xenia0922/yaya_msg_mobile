import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Linking, StyleSheet, Text, TextInput, View } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useI18n } from '../i18n';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { enqueueDownload } from '../services/downloads';
import {
  buildChatExportMarkdown,
  ensureStarredVoicesCached,
  exportMarkdownFile,
  formatStarredSourceLabel,
  useStarredMessagesStore,
  type StarredMessage,
} from '../services/starredMessages';
import { useVoiceAsrStore } from '../services/voiceAsr';
import { useUiStore } from '../store';
import { fontFamily, usePalette } from '../theme';
import { formatTimestamp } from '../utils/format';
import { hapticSelection } from '../utils/haptics';
import { AppleBottomSheet } from './AppleSheet';
import { FadeInView, ScalePressable } from './Motion';
import { NetworkImage } from './NetworkImage';
import { VoiceMessageBar } from './VoiceMessageBar';
import ZoomImageModal from './ZoomImageModal';

type SourceFilter = 'all' | 'room' | 'pm' | 'voice';

const starredKeyExtractor = (item: StarredMessage) => item.id;

const StarredMessageRow = React.memo(function StarredMessageRow({
  item,
  liveTranscript,
  palette,
  t,
  onPreviewImage,
  onSaveVoice,
  onCopy,
  onRemove,
}: {
  item: StarredMessage;
  liveTranscript: string;
  palette: ReturnType<typeof usePalette>;
  t: ReturnType<typeof useI18n>['t'];
  onPreviewImage: (url: string) => void;
  onSaveVoice: (item: StarredMessage) => void;
  onCopy: (text: string) => void;
  onRemove: (id: string) => void;
}) {
  const playableVoiceUrl = item.voiceLocalUri || item.voiceUrl || '';
  const asrKey = item.voiceUrl || item.voiceLocalUri || '';
  const effectiveTranscript = liveTranscript || item.voiceTranscript || '';
  const copyBody = [item.text, effectiveTranscript].filter(Boolean).join('\n');
  const showStaticTranscript = Boolean(
    item.voiceTranscript && (!playableVoiceUrl || !liveTranscript),
  );
  const hasAnyMediaOrText = Boolean(
    item.text || playableVoiceUrl || item.imageUrl || item.videoUrl || item.voiceTranscript,
  );
  const sourceTitle = formatStarredSourceLabel(item.roomName, item.senderName);
  return (
    <View
      style={[styles.card, { backgroundColor: palette.fill2, borderColor: palette.innerStroke }]}
    >
      <View style={styles.cardTop}>
        <View style={styles.cardTopLeft}>
          <Text style={[styles.cardSource, { color: palette.tint }]} numberOfLines={1}>
            {sourceTitle}
          </Text>
          {item.voiceLocalUri ? (
            <View style={[styles.cachedBadge, { backgroundColor: palette.tintSoft }]}>
              <MaterialCommunityIcons name="check-circle-outline" size={11} color={palette.tint} />
              <Text style={[styles.cachedBadgeText, { color: palette.tint }]}>{t('已缓存')}</Text>
            </View>
          ) : null}
        </View>
        <Text style={[styles.cardTime, { color: palette.labelTertiary }]}>
          {formatTimestamp(item.createdAt || item.starredAt)}
        </Text>
      </View>
      {item.text ? (
        <Text style={[styles.cardText, { color: palette.label }]}>{item.text}</Text>
      ) : null}
      {playableVoiceUrl ? (
        <VoiceMessageBar
          url={playableVoiceUrl}
          asrUrl={asrKey}
          duration={item.voiceDuration}
          fullWidth
          asrScene={item.source === 'pm' ? 'pm' : 'room'}
        />
      ) : null}
      {showStaticTranscript ? (
        <View style={[styles.transcriptBox, { borderLeftColor: palette.tint }]}>
          <Text style={[styles.transcriptText, { color: palette.labelSecondary }]}>
            {item.voiceTranscript}
          </Text>
        </View>
      ) : null}
      {item.imageUrl ? (
        <ScalePressable
          pressedScale={0.97}
          activeOpacity={0.85}
          onPress={() => {
            hapticSelection();
            onPreviewImage(item.imageUrl || '');
          }}
          style={styles.imageThumbWrap}
        >
          <NetworkImage
            source={{ uri: item.imageUrl }}
            style={[styles.imageThumb, { backgroundColor: palette.fill3 }]}
            resizeMode="cover"
          />
        </ScalePressable>
      ) : null}
      {item.videoUrl ? (
        <ScalePressable
          pressedScale={0.96}
          onPress={() => {
            hapticSelection();
            if (item.videoUrl) void Linking.openURL(item.videoUrl).catch(() => {});
          }}
          style={[
            styles.videoPill,
            { backgroundColor: palette.fill3, borderColor: palette.innerStroke },
          ]}
        >
          <MaterialCommunityIcons name="play-circle-outline" size={18} color={palette.tint} />
          <Text style={[styles.videoPillText, { color: palette.label }]}>{t('视频')}</Text>
        </ScalePressable>
      ) : null}
      {!hasAnyMediaOrText ? (
        <View style={[styles.fallbackPill, { backgroundColor: palette.fill3 }]}>
          <MaterialCommunityIcons name="file-outline" size={14} color={palette.labelTertiary} />
          <Text style={[styles.fallbackText, { color: palette.labelTertiary }]}>
            {t('媒体消息')}
          </Text>
        </View>
      ) : null}
      <View style={styles.cardActions}>
        {playableVoiceUrl ? (
          <ScalePressable
            pressedScale={0.94}
            onPress={() => onSaveVoice(item)}
            style={[styles.cardBtn, { backgroundColor: palette.fill3 }]}
          >
            <MaterialCommunityIcons
              name="download-outline"
              size={13}
              color={palette.labelSecondary}
            />
            <Text style={[styles.cardBtnText, { color: palette.labelSecondary }]}>{t('保存')}</Text>
          </ScalePressable>
        ) : null}
        {copyBody ? (
          <ScalePressable
            pressedScale={0.94}
            onPress={() => onCopy(copyBody)}
            style={[styles.cardBtn, { backgroundColor: palette.fill3 }]}
          >
            <MaterialCommunityIcons name="content-copy" size={13} color={palette.labelSecondary} />
            <Text style={[styles.cardBtnText, { color: palette.labelSecondary }]}>{t('复制')}</Text>
          </ScalePressable>
        ) : null}
        <ScalePressable
          pressedScale={0.94}
          onPress={() => onRemove(item.id)}
          style={styles.cardBtn}
        >
          <MaterialCommunityIcons name="star-off-outline" size={14} color={palette.danger} />
          <Text style={[styles.cardBtnText, { color: palette.danger }]}>{t('移除')}</Text>
        </ScalePressable>
      </View>
    </View>
  );
});

export function StarredMessagesModal({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const kbHeight = useKeyboardHeight(visible);
  const showToast = useUiStore((s) => s.showToast);
  const items = useStarredMessagesStore((s) => s.items);
  const removeStar = useStarredMessagesStore((s) => s.removeStar);
  const asrTranscripts = useVoiceAsrStore((s) => s.transcriptsByUrl);

  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [query, setQuery] = useState('');
  const [previewImage, setPreviewImage] = useState<string>('');

  useEffect(() => {
    if (visible) {
      void useStarredMessagesStore
        .getState()
        .hydrate()
        .then(() => ensureStarredVoicesCached());
    } else {
      setPreviewImage('');
    }
  }, [visible]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (sourceFilter === 'voice') {
        if (!item.voiceUrl && !item.voiceLocalUri) return false;
      } else if (sourceFilter !== 'all' && item.source !== sourceFilter) {
        return false;
      }
      if (!q) return true;
      const liveTranscript = item.voiceUrl ? asrTranscripts[item.voiceUrl]?.text || '' : '';
      const hay =
        `${item.roomName} ${item.senderName} ${item.text} ${item.voiceTranscript || ''} ${liveTranscript}`.toLowerCase();
      return hay.includes(q);
    });
  }, [asrTranscripts, items, query, sourceFilter]);

  const handleExportAll = () => {
    hapticSelection();
    if (!filtered.length) {
      showToast(t('暂无可导出的收藏内容'));
      return;
    }
    const md = buildChatExportMarkdown({
      title: t('收藏夹'),
      subtitle: t('共 {count} 条精选记录', { count: filtered.length }),
      items: filtered.map((item) => {
        const liveTranscript = item.voiceUrl ? asrTranscripts[item.voiceUrl]?.text : undefined;
        return {
          sender: formatStarredSourceLabel(item.roomName, item.senderName),
          time: formatTimestamp(item.createdAt || item.starredAt),
          text: item.text,
          transcript: liveTranscript || item.voiceTranscript,
          mediaLabel:
            item.voiceUrl || item.voiceLocalUri
              ? t('语音')
              : item.imageUrl
                ? t('图片')
                : item.videoUrl
                  ? t('视频')
                  : undefined,
        };
      }),
    });
    void exportMarkdownFile('yaya-starred-quotes', md)
      .then((mode) => {
        if (mode === 'copied') showToast(t('已复制收藏 Markdown 到剪贴板'));
      })
      .catch(() => showToast(t('导出失败')));
  };

  const handleSaveVoice = useCallback(
    (item: StarredMessage) => {
      hapticSelection();
      const targetUrl = item.voiceUrl || item.voiceLocalUri || '';
      if (!targetUrl) return;
      const label = formatStarredSourceLabel(item.roomName, item.senderName) || t('语音');
      const stamp = formatTimestamp(item.createdAt || item.starredAt).replace(/[:\s/]+/g, '-');
      void enqueueDownload({
        type: 'voice',
        url: targetUrl,
        name: `${label}_${stamp}`,
      })
        .then(() => showToast(t('已加入下载队列')))
        .catch(() => showToast(t('导出失败')));
    },
    [showToast, t],
  );

  const handleCopyItem = useCallback(
    (text: string) => {
      hapticSelection();
      Clipboard.setString(text);
      showToast(t('已复制'));
    },
    [showToast, t],
  );

  const handleRemoveItem = useCallback(
    (id: string) => {
      hapticSelection();
      void removeStar(id);
    },
    [removeStar],
  );

  const renderStarredItem = useCallback(
    ({ item }: { item: StarredMessage }) => {
      const asrKey = item.voiceUrl || item.voiceLocalUri || '';
      const liveTranscript = asrKey ? asrTranscripts[asrKey]?.text || '' : '';
      return (
        <StarredMessageRow
          item={item}
          liveTranscript={liveTranscript}
          palette={palette}
          t={t}
          onPreviewImage={setPreviewImage}
          onSaveVoice={handleSaveVoice}
          onCopy={handleCopyItem}
          onRemove={handleRemoveItem}
        />
      );
    },
    [asrTranscripts, handleCopyItem, handleRemoveItem, handleSaveVoice, palette, t],
  );

  return (
    <>
      <AppleBottomSheet
        visible={visible}
        onClose={onClose}
        onRequestClose={() => {
          if (previewImage) {
            setPreviewImage('');
            return;
          }
          onClose();
        }}
        backdropColor="rgba(0,0,0,0.48)"
        radius={24}
        sheetStyle={[
          styles.panel,
          {
            backgroundColor: palette.surfaceElevated,
            paddingBottom: kbHeight > 0 ? kbHeight + 12 : Math.max(20, insets.bottom + 12),
          },
        ]}
      >
        <View style={styles.header}>
          <Text style={[styles.title, { color: palette.label }]}>{t('收藏夹')}</Text>
          <View style={styles.headerRight}>
            <ScalePressable
              pressedScale={0.95}
              onPress={handleExportAll}
              style={[styles.exportBtn, { backgroundColor: palette.tintSoft }]}
            >
              <MaterialCommunityIcons name="export-variant" size={14} color={palette.tint} />
              <Text style={[styles.exportBtnText, { color: palette.tint }]}>{t('导出全部')}</Text>
            </ScalePressable>
            <ScalePressable
              pressedScale={0.92}
              onPress={() => {
                hapticSelection();
                onClose();
              }}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityRole="button"
              accessibilityLabel={t('关闭')}
            >
              <MaterialCommunityIcons name="close" size={22} color={palette.labelSecondary} />
            </ScalePressable>
          </View>
        </View>

        <View style={[styles.searchBox, { backgroundColor: palette.fill2 }]}>
          <MaterialCommunityIcons name="magnify" size={17} color={palette.labelTertiary} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={t('搜索收藏、成员或语音转写…')}
            placeholderTextColor={palette.labelTertiary}
            style={[styles.searchInput, { color: palette.label }]}
          />
          {query ? (
            <ScalePressable
              pressedScale={0.9}
              onPress={() => {
                hapticSelection();
                setQuery('');
              }}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityRole="button"
              accessibilityLabel={t('清除')}
            >
              <MaterialCommunityIcons name="close-circle" size={16} color={palette.labelTertiary} />
            </ScalePressable>
          ) : null}
        </View>

        <View style={styles.filterRow}>
          {(
            [
              { key: 'all', label: t('全部') },
              { key: 'room', label: t('房间') },
              { key: 'pm', label: t('私信') },
              { key: 'voice', label: t('语音') },
            ] as const
          ).map((opt) => {
            const active = sourceFilter === opt.key;
            return (
              <ScalePressable
                key={opt.key}
                pressedScale={0.95}
                onPress={() => {
                  hapticSelection();
                  setSourceFilter(opt.key);
                }}
                style={[
                  styles.filterChip,
                  {
                    backgroundColor: active ? palette.tint : palette.fill2,
                    borderColor: active ? palette.tint : palette.innerStroke,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.filterChipText,
                    { color: active ? palette.onTint : palette.labelSecondary },
                  ]}
                >
                  {opt.label}
                </Text>
              </ScalePressable>
            );
          })}
        </View>

        {filtered.length === 0 ? (
          <FadeInView style={styles.emptyBox} distance={8} duration={190}>
            <MaterialCommunityIcons
              name={items.length > 0 ? 'filter-off-outline' : 'star-outline'}
              size={34}
              color={palette.labelTertiary}
            />
            <Text style={[styles.emptyText, { color: palette.labelTertiary }]}>
              {items.length > 0
                ? t('当前筛选暂无收藏')
                : t('长按房间或私信消息点击「收藏」，即可保存至此')}
            </Text>
            {items.length > 0 ? (
              <ScalePressable
                pressedScale={0.95}
                onPress={() => {
                  hapticSelection();
                  setSourceFilter('all');
                  setQuery('');
                }}
                style={[styles.exportBtn, { backgroundColor: palette.tintSoft }]}
              >
                <Text style={[styles.exportBtnText, { color: palette.tint }]}>{t('查看全部')}</Text>
              </ScalePressable>
            ) : null}
          </FadeInView>
        ) : (
          <FlatList
            style={styles.list}
            data={filtered}
            keyExtractor={starredKeyExtractor}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            removeClippedSubviews={false}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.listContent}
            renderItem={renderStarredItem}
          />
        )}
      </AppleBottomSheet>

      <ZoomImageModal url={previewImage} onClose={() => setPreviewImage('')} />
    </>
  );
}

const styles = StyleSheet.create({
  panel: {
    paddingHorizontal: 16,
    height: '88%',
    maxHeight: '88%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  title: {
    fontSize: 17,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  exportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  exportBtnText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 38,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderCurve: 'continuous',
    marginBottom: 10,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    fontFamily: fontFamily.system,
    paddingVertical: 0,
  },
  filterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
  },
  filterChip: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  filterChipText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  list: {
    flex: 1,
  },
  listContent: {
    gap: 10,
    paddingBottom: 14,
  },
  card: {
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 8,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardTopLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  cardSource: {
    flexShrink: 1,
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  cachedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  cachedBadgeText: {
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  cardTime: {
    fontSize: 11,
    fontFamily: fontFamily.system,
  },
  cardText: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: fontFamily.system,
  },
  transcriptBox: {
    borderLeftWidth: 2,
    paddingLeft: 8,
  },
  transcriptText: {
    fontSize: 13,
    lineHeight: 19,
    fontFamily: fontFamily.system,
  },
  imageThumbWrap: {
    alignSelf: 'flex-start',
  },
  imageThumb: {
    width: 168,
    height: 168,
    borderRadius: 12,
    borderCurve: 'continuous',
  },
  videoPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  videoPillText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  fallbackPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    borderCurve: 'continuous',
  },
  fallbackText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
  },
  cardActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 2,
  },
  cardBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
    borderCurve: 'continuous',
  },
  cardBtnText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  emptyBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
    gap: 10,
  },
  emptyText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    textAlign: 'center',
    paddingHorizontal: 24,
  },
});

import React, { useEffect, useMemo, useState } from 'react';
import { FlatList, Modal, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useI18n } from '../i18n';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import {
  buildChatExportMarkdown,
  exportMarkdownFile,
  useStarredMessagesStore,
  type StarredMessage,
} from '../services/starredMessages';
import { useUiStore } from '../store';
import { fontFamily, usePalette } from '../theme';
import { formatTimestamp } from '../utils/format';
import { ScalePressable } from './Motion';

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

  const [sourceFilter, setSourceFilter] = useState<'all' | 'room' | 'pm'>('all');
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (visible) {
      void useStarredMessagesStore.getState().hydrate();
    }
  }, [visible]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (sourceFilter !== 'all' && item.source !== sourceFilter) return false;
      if (!q) return true;
      const hay =
        `${item.roomName} ${item.senderName} ${item.text} ${item.voiceTranscript || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [items, query, sourceFilter]);

  const handleExportAll = () => {
    if (!filtered.length) {
      showToast(t('暂无可导出的收藏内容'));
      return;
    }
    const md = buildChatExportMarkdown({
      title: t('收藏夹'),
      subtitle: t('共 {count} 条精选记录', { count: filtered.length }),
      items: filtered.map((item) => ({
        sender: `${item.senderName} (${item.roomName})`,
        time: formatTimestamp(item.createdAt || item.starredAt),
        text: item.text,
        transcript: item.voiceTranscript,
        mediaLabel: item.voiceUrl ? t('语音') : item.imageUrl ? t('图片') : undefined,
      })),
    });
    void exportMarkdownFile('yaya-starred-quotes', md)
      .then((mode) => {
        if (mode === 'copied') showToast(t('已复制收藏 Markdown 到剪贴板'));
      })
      .catch(() => showToast(t('导出失败')));
  };

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.shade}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View
          style={[
            styles.panel,
            {
              backgroundColor: palette.surfaceElevated,
              paddingBottom: kbHeight > 0 ? kbHeight + 12 : Math.max(20, insets.bottom + 12),
            },
          ]}
        >
          <View style={[styles.handleBar, { backgroundColor: palette.fill3 }]} />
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
              <TouchableOpacity
                onPress={onClose}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <MaterialCommunityIcons name="close" size={22} color={palette.labelSecondary} />
              </TouchableOpacity>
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
              <TouchableOpacity onPress={() => setQuery('')}>
                <MaterialCommunityIcons
                  name="close-circle"
                  size={16}
                  color={palette.labelTertiary}
                />
              </TouchableOpacity>
            ) : null}
          </View>

          <View style={styles.filterRow}>
            {(
              [
                { key: 'all', label: t('全部') },
                { key: 'room', label: t('房间') },
                { key: 'pm', label: t('私信') },
              ] as const
            ).map((opt) => {
              const active = sourceFilter === opt.key;
              return (
                <ScalePressable
                  key={opt.key}
                  pressedScale={0.95}
                  onPress={() => setSourceFilter(opt.key)}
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
            <View style={styles.emptyBox}>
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
                    setSourceFilter('all');
                    setQuery('');
                  }}
                  style={[styles.exportBtn, { backgroundColor: palette.tintSoft }]}
                >
                  <Text style={[styles.exportBtnText, { color: palette.tint }]}>
                    {t('查看全部')}
                  </Text>
                </ScalePressable>
              ) : null}
            </View>
          ) : (
            <FlatList
              data={filtered}
              keyExtractor={(item: StarredMessage) => item.id}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.listContent}
              renderItem={({ item }) => {
                const copyBody = [item.text, item.voiceTranscript].filter(Boolean).join('\n');
                return (
                  <View
                    style={[
                      styles.card,
                      { backgroundColor: palette.fill2, borderColor: palette.innerStroke },
                    ]}
                  >
                    <View style={styles.cardTop}>
                      <Text style={[styles.cardSource, { color: palette.tint }]} numberOfLines={1}>
                        {item.roomName} · {item.senderName}
                      </Text>
                      <Text style={[styles.cardTime, { color: palette.labelTertiary }]}>
                        {formatTimestamp(item.createdAt || item.starredAt)}
                      </Text>
                    </View>
                    {item.text ? (
                      <Text style={[styles.cardText, { color: palette.label }]}>{item.text}</Text>
                    ) : null}
                    {item.voiceTranscript ? (
                      <View style={[styles.transcriptBox, { borderLeftColor: palette.tint }]}>
                        <Text style={[styles.transcriptText, { color: palette.labelSecondary }]}>
                          {item.voiceTranscript}
                        </Text>
                      </View>
                    ) : null}
                    <View style={styles.cardActions}>
                      {copyBody ? (
                        <ScalePressable
                          pressedScale={0.94}
                          onPress={() => {
                            Clipboard.setString(copyBody);
                            showToast(t('已复制'));
                          }}
                          style={[styles.cardBtn, { backgroundColor: palette.fill3 }]}
                        >
                          <MaterialCommunityIcons
                            name="content-copy"
                            size={13}
                            color={palette.labelSecondary}
                          />
                          <Text style={[styles.cardBtnText, { color: palette.labelSecondary }]}>
                            {t('复制')}
                          </Text>
                        </ScalePressable>
                      ) : null}
                      <ScalePressable
                        pressedScale={0.94}
                        onPress={() => void removeStar(item.id)}
                        style={styles.cardBtn}
                      >
                        <MaterialCommunityIcons
                          name="star-off-outline"
                          size={14}
                          color={palette.danger}
                        />
                        <Text style={[styles.cardBtnText, { color: palette.danger }]}>
                          {t('移除')}
                        </Text>
                      </ScalePressable>
                    </View>
                  </View>
                );
              }}
            />
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  shade: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.48)',
    justifyContent: 'flex-end',
  },
  panel: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderCurve: 'continuous',
    paddingTop: 12,
    paddingHorizontal: 16,
    maxHeight: '88%',
    minHeight: '55%',
  },
  handleBar: {
    width: 38,
    height: 4,
    borderRadius: 2,
    borderCurve: 'continuous',
    alignSelf: 'center',
    marginBottom: 10,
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
  listContent: {
    gap: 10,
    paddingBottom: 14,
  },
  card: {
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 6,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardSource: {
    flex: 1,
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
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

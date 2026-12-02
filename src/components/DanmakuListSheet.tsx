import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Modal,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useI18n } from '../i18n';
import { fontFamily } from '../theme';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';

export interface DanmakuListEntry {
  id: string;

  time: number;

  nick: string;

  text: string;

  kind?: string;

  userId?: number | string;

  avatar?: string;
}

export interface DanmakuListSheetProps {
  visible: boolean;
  onClose: () => void;

  entries: DanmakuListEntry[];

  currentTime?: number;

  onSeek?: (time: number) => void;

  live?: boolean;

  loading?: boolean;

  title?: string;

  onOpenProfile?: (entry: DanmakuListEntry) => void;
}

const ROW_H = 40;

const USER_TOP = 60;
const FOLLOW_KEY = 'yaya_danmu_list_follow_v1';

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(ss)}` : `${pad(m)}:${pad(ss)}`;
}

function kindColor(kind: string | undefined): string | null {
  switch (kind) {
    case 'member':
    case 'superman':
    case 'gift':
    case 'pay':
    case 'starwo':
      return '#FF6FA5';
    case 'enter':
    case 'system':
      return 'rgba(255,255,255,0.45)';
    default:
      return null;
  }
}

export function DanmakuListSheet({
  visible,
  onClose,
  entries,
  currentTime = 0,
  onSeek,
  live = false,
  loading = false,
  title,
  onOpenProfile,
}: DanmakuListSheetProps) {
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const { height: screenH } = useWindowDimensions();

  const MIN_H = Math.round(screenH * 0.3);
  const MAX_H = Math.round(screenH * 0.86);
  const [panelH, setPanelH] = useState(Math.round(screenH * 0.52));
  const panelHRef = useRef(panelH);
  panelHRef.current = panelH;

  const [query, setQuery] = useState('');
  const [nickFilter, setNickFilter] = useState('');
  const [tab, setTab] = useState<'list' | 'users'>('list');
  const [follow, setFollow] = useState(false);
  const listRef = useRef<FlatList<DanmakuListEntry> | null>(null);

  useEffect(() => {
    AsyncStorage.getItem(FOLLOW_KEY)
      .then((v) => setFollow(v === '1'))
      .catch(() => undefined);
  }, []);
  const toggleFollow = useCallback(() => {
    setFollow((prev) => {
      const next = !prev;
      AsyncStorage.setItem(FOLLOW_KEY, next ? '1' : '0').catch(() => undefined);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!visible) {
      setQuery('');
      setNickFilter('');
      setTab('list');
    }
  }, [visible]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const nick = nickFilter.toLowerCase();
    if (!q && !nick) return entries;
    return entries.filter((item) => {
      if (nick && item.nick.toLowerCase() !== nick) return false;
      if (!q) return true;
      return item.text.toLowerCase().includes(q) || item.nick.toLowerCase().includes(q);
    });
  }, [entries, query, nickFilter]);

  const users = useMemo(() => {
    const map = new Map<
      string,
      { nick: string; count: number; first: number; userId?: number | string; avatar?: string }
    >();
    for (const item of entries) {
      const nick = item.nick || t('匿名');
      const cur = map.get(nick);
      if (cur) {
        cur.count += 1;
        if (cur.userId == null && item.userId != null) cur.userId = item.userId;
        if (!cur.avatar && item.avatar) cur.avatar = item.avatar;
      } else
        map.set(nick, {
          nick,
          count: 1,
          first: item.time,
          userId: item.userId,
          avatar: item.avatar,
        });
    }
    return Array.from(map.values())
      .sort((a, b) => b.count - a.count || a.first - b.first)
      .slice(0, USER_TOP);
  }, [entries, t]);

  const activeIndex = useMemo(() => {
    if (live || !filtered.length) return -1;
    const target = currentTime + 0.05;
    let lo = 0;
    let hi = filtered.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (filtered[mid].time <= target) {
        idx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return idx;
  }, [filtered, currentTime, live]);

  useEffect(() => {
    if (!visible || !follow || activeIndex < 0) return;
    const list = listRef.current;
    if (!list) return;
    try {
      list.scrollToIndex({
        index: Math.max(0, activeIndex - 2),
        animated: false,
        viewPosition: 0,
      });
    } catch {}
  }, [activeIndex, follow, visible]);

  const jumpTo = useCallback(
    (item: DanmakuListEntry) => {
      if (live || !onSeek) return;
      onSeek(item.time);
    },
    [live, onSeek],
  );

  const filterByUser = useCallback((nick: string) => {
    setNickFilter(nick);
    setQuery('');
    setTab('list');
  }, []);

  const dragStartRef = useRef(panelH);
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          dragStartRef.current = panelHRef.current;
        },
        onPanResponderMove: (_e, g) => {
          const next = Math.min(MAX_H, Math.max(MIN_H, dragStartRef.current - g.dy));
          setPanelH(next);
        },
      }),
    [MAX_H, MIN_H],
  );

  const renderRow = useCallback(
    ({ item, index }: { item: DanmakuListEntry; index: number }) => {
      const accent = kindColor(item.kind);
      const isActive = index === activeIndex;
      return (
        <Pressable
          onPress={() => jumpTo(item)}
          style={({ pressed }) => [
            styles.row,
            isActive && styles.rowActive,
            pressed && { backgroundColor: 'rgba(255,255,255,0.1)' },
          ]}
        >
          {isActive ? <View style={styles.activeBar} /> : null}
          {live ? null : (
            <Text style={[styles.time, isActive && { color: '#FF6FA5' }]}>
              {fmtTime(item.time)}
            </Text>
          )}
          <Text style={styles.rowText}>
            <Text
              style={[styles.nick, accent ? { color: accent } : null]}
              onPress={(e) => {
                e?.stopPropagation?.();
                if (!item.nick) return;
                if (onOpenProfile) onOpenProfile(item);
                else filterByUser(item.nick);
              }}
              suppressHighlighting
            >
              {item.nick ? `${item.nick}：` : ''}
            </Text>
            <Text style={accent ? { color: accent } : undefined}>{item.text}</Text>
          </Text>
        </Pressable>
      );
    },
    [activeIndex, filterByUser, jumpTo, live, onOpenProfile],
  );

  const renderUserRow = useCallback(
    ({
      item,
    }: {
      item: {
        nick: string;
        count: number;
        first: number;
        userId?: number | string;
        avatar?: string;
      };
    }) => (
      <TouchableOpacity
        style={styles.row}
        activeOpacity={0.75}

        onPress={() => filterByUser(item.nick)}
      >
        <MaterialCommunityIcons
          name="account-outline"
          size={15}
          color="rgba(255,255,255,0.6)"
          style={{ marginRight: 8 }}
        />
        <Text
          style={[styles.rowText, { flex: 1 }]}
          numberOfLines={1}
          onPress={(e) => {
            e?.stopPropagation?.();
            if (onOpenProfile)
              onOpenProfile({
                id: '',
                time: item.first,
                nick: item.nick,
                text: '',
                userId: item.userId,
                avatar: item.avatar,
              });
          }}
          suppressHighlighting
        >
          <Text style={styles.nick}>{item.nick}</Text>
        </Text>
        <Text style={styles.count}>{t('{n} 条', { n: item.count })}</Text>
        <MaterialCommunityIcons
          name="filter-variant"
          size={15}
          color="rgba(255,255,255,0.5)"
          style={{ marginLeft: 6 }}
        />
      </TouchableOpacity>
    ),
    [filterByUser, onOpenProfile, t],
  );

  const kbHeight = useKeyboardHeight(visible);
  const body = (
    <View
      style={[
        styles.sheet,
        {
          height: panelH,
          paddingBottom: Math.max(insets.bottom, 8) + (kbHeight > 0 ? kbHeight : 0),
        },
      ]}
    >
      <View {...pan.panHandlers} style={styles.handleArea}>
        <View style={styles.handle} />
      </View>
      <View style={styles.headerRow}>
        <MaterialCommunityIcons
          name="comment-text-multiple-outline"
          size={15}
          color="rgba(255,255,255,0.85)"
        />
        <Text style={styles.title} numberOfLines={1}>
          {title || t('弹幕列表')}
        </Text>
        <Text style={styles.total}>
          {filtered.length === entries.length
            ? t('{n} 条', { n: entries.length })
            : `${filtered.length}/${entries.length}`}
        </Text>
        {!live && onSeek ? (
          <TouchableOpacity
            onPress={toggleFollow}
            activeOpacity={0.75}
            style={[styles.followBtn, follow && styles.followBtnOn]}
          >
            <MaterialCommunityIcons
              name={follow ? 'crosshairs-gps' : 'crosshairs'}
              size={12}
              color={follow ? '#fff' : 'rgba(255,255,255,0.75)'}
            />
            <Text style={[styles.followText, follow && { color: '#fff' }]}>{t('跟随')}</Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          onPress={onClose}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          activeOpacity={0.7}
        >
          <MaterialCommunityIcons name="close" size={18} color="rgba(255,255,255,0.85)" />
        </TouchableOpacity>
      </View>

      <View style={styles.tabRow}>
        {(['list', 'users'] as const).map((key) => {
          const on = tab === key;
          return (
            <TouchableOpacity
              key={key}
              activeOpacity={0.8}
              onPress={() => setTab(key)}
              style={[styles.tab, on && styles.tabOn]}
            >
              <Text style={[styles.tabText, on && styles.tabTextOn]}>
                {key === 'list' ? t('弹幕') : t('发送者')}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {tab === 'list' ? (
        <>
          <View style={styles.searchRow}>
            <MaterialCommunityIcons name="magnify" size={15} color="rgba(255,255,255,0.55)" />
            <TextInput
              style={styles.searchInput}
              value={query}
              onChangeText={setQuery}
              placeholder={t('搜索内容 / 发送者')}
              placeholderTextColor="rgba(255,255,255,0.4)"
              returnKeyType="search"
            />
            {query ? (
              <TouchableOpacity
                onPress={() => setQuery('')}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <MaterialCommunityIcons
                  name="close-circle"
                  size={14}
                  color="rgba(255,255,255,0.5)"
                />
              </TouchableOpacity>
            ) : null}
          </View>
          {nickFilter ? (
            <View style={styles.filterRow}>
              <Text style={styles.filterLabel} numberOfLines={1}>
                {t('只看：{name}', { name: nickFilter })}
              </Text>
              <TouchableOpacity
                onPress={() => setNickFilter('')}
                hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              >
                <Text style={styles.filterClear}>{t('清除')}</Text>
              </TouchableOpacity>
            </View>
          ) : null}
          <FlatList
            ref={listRef}
            data={filtered}
            renderItem={renderRow}
            keyExtractor={(item) => item.id}
            extraData={activeIndex}
            style={{ flex: 1 }}
            contentContainerStyle={styles.listContent}
            initialNumToRender={16}
            maxToRenderPerBatch={16}
            windowSize={9}
            keyboardShouldPersistTaps="handled"
            onScrollToIndexFailed={({ index, averageItemLength }) => {
              try {
                listRef.current?.scrollToOffset({
                  offset: Math.max(0, index * (averageItemLength || ROW_H)),
                  animated: false,
                });
                setTimeout(() => {
                  try {
                    listRef.current?.scrollToIndex({
                      index,
                      animated: false,
                      viewPosition: 0,
                    });
                  } catch {}
                }, 80);
              } catch {}
            }}

            onScrollBeginDrag={() => follow && toggleFollow()}
            ListEmptyComponent={
              <Text style={styles.empty}>
                {loading
                  ? t('弹幕加载中…')
                  : entries.length
                    ? t('没有匹配的弹幕')
                    : live
                      ? t('暂无弹幕')
                      : t('该视频暂无弹幕')}
              </Text>
            }
          />
          <TouchableOpacity
            style={styles.scrollBottomBtn}
            onPress={() => {
              if (live) listRef.current?.scrollToOffset({ offset: 0, animated: true });
              else listRef.current?.scrollToEnd({ animated: true });
            }}
            activeOpacity={0.85}
            accessibilityLabel={t('回到底部')}
          >
            <MaterialCommunityIcons name="chevron-down" size={22} color="#FFFFFF" />
          </TouchableOpacity>
        </>
      ) : (
        <FlatList
          data={users}
          renderItem={renderUserRow}
          keyExtractor={(item) => item.nick}
          style={{ flex: 1 }}
          contentContainerStyle={styles.listContent}
          initialNumToRender={16}
          maxToRenderPerBatch={16}
          windowSize={9}
          ListEmptyComponent={<Text style={styles.empty}>{t('暂无弹幕')}</Text>}
        />
      )}
    </View>
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.root}>
        <Pressable style={styles.backdrop} onPress={onClose} />
        {body}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrollBottomBtn: {
    position: 'absolute',
    right: 14,
    bottom: 14,
    width: 36,
    height: 36,
    borderRadius: 18,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(40,40,46,0.85)',
    elevation: 4,
  },
  root: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.42)' },
  sheet: {
    backgroundColor: 'rgba(18,18,20,0.96)',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },

  handleArea: { alignItems: 'center', justifyContent: 'center', height: 22 },
  handle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.35)',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingBottom: 8,
  },
  title: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    color: 'rgba(255,255,255,0.94)',
    flexShrink: 1,
  },
  total: { fontSize: 11, color: 'rgba(255,255,255,0.5)', marginLeft: 'auto' },
  followBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  followBtnOn: { backgroundColor: '#FF6FA5' },
  followText: {
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    color: 'rgba(255,255,255,0.75)',
  },
  tabRow: { flexDirection: 'row', gap: 6, paddingHorizontal: 14, paddingBottom: 8 },
  tab: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  tabOn: { backgroundColor: 'rgba(255,255,255,0.9)' },
  tabText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    color: 'rgba(255,255,255,0.75)',
  },
  tabTextOn: { color: '#111' },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginHorizontal: 14,
    paddingHorizontal: 10,
    height: 34,
    borderRadius: 999,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  searchInput: {
    flex: 1,
    fontSize: 12,
    fontFamily: fontFamily.system,
    color: 'rgba(255,255,255,0.94)',
    padding: 0,
  },
  filterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  filterLabel: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    color: 'rgba(255,255,255,0.7)',
    flexShrink: 1,
  },
  filterClear: { fontSize: 11, fontWeight: '700', color: '#FF6FA5' },
  listContent: { paddingTop: 6, paddingBottom: 12 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',

    minHeight: ROW_H,
    paddingHorizontal: 14,
    paddingVertical: 4,
  },
  rowActive: { backgroundColor: 'rgba(255,111,165,0.16)' },
  activeBar: {
    position: 'absolute',
    left: 0,
    top: 6,
    bottom: 6,
    width: 3,
    borderRadius: 2,
    borderCurve: 'continuous',
    backgroundColor: '#FF6FA5',
  },
  time: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    color: 'rgba(255,255,255,0.45)',
    width: 52,
    fontVariant: ['tabular-nums'],
  },
  rowText: { flex: 1, fontSize: 12.5, lineHeight: 18, color: 'rgba(255,255,255,0.92)' },
  nick: { fontWeight: '700', color: 'rgba(255,255,255,0.72)' },
  count: { fontSize: 11, color: 'rgba(255,255,255,0.5)' },
  empty: {
    textAlign: 'center',
    fontSize: 12,
    fontFamily: fontFamily.system,
    color: 'rgba(255,255,255,0.5)',
    paddingVertical: 28,
  },
});

export default DanmakuListSheet;

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { runWhenIdle } from '../utils/idle';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { StackNavigationProp } from '@react-navigation/stack';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import pocketApi from '../api/pocket48';
import { showDialog } from '../components/AppDialog';
import { AppRefreshControl } from '../components/AppRefreshControl';
import { Button } from '../components/Button';
import { GlassSegmented } from '../components/GlassSegmented';
import { GlassSurface } from '../components/GlassSurface';
import { HeaderAction } from '../components/HeaderAction';
import { ScalePressable } from '../components/Motion';
import { NetworkImage } from '../components/NetworkImage';
import { PerfFlatList } from '../components/PerfFlatList';
import ScreenHeader from '../components/ScreenHeader';
import { EmptyState } from '../components/StateViews';
import { UserProfileSheet, type UserProfileTarget } from '../components/UserProfileSheet';
import { useDockInset } from '../hooks/useDockInset';
import { translate, useI18n } from '../i18n';
import type { RootStackParamList } from '../navigation/types';
import { mutateFollowedIdShared } from '../services/pocketSharedData';
import { useMemberStore, useSettingsStore, useUiStore } from '../store';
import { fontFamily, getPageBackground, radii, spacing, usePalette } from '../theme';

type Palette = ReturnType<typeof usePalette>;
import type { Member } from '../types';
import { errorMessage } from '../utils/data';
import { hapticSelection } from '../utils/haptics';
import {
  applyFollowChangeToLists,
  filterSocialRelations,
  formatRelationDate,
  mergeSocialRelationPages,
  parseSelfRelationCounts,
  parseSocialRelationPage,
  type SocialRelationFilter,
  type SocialRelationItem,
  type SocialRelationTab,
} from '../utils/socialRelations';

type NavProp = StackNavigationProp<RootStackParamList, 'SocialRelationsScreen'>;
type RouteType = RouteProp<RootStackParamList, 'SocialRelationsScreen'>;

const PAGE_SIZE = 30;
const CACHE_TTL_MS = 60_000;

interface SocialSnapshot {
  token: string;
  at: number;
  followingList: SocialRelationItem[];
  followersList: SocialRelationItem[];
  followingNext: string;
  followersNext: string;
  followingCount: number | null;
  followersCount: number | null;
}

let socialCache: SocialSnapshot | null = null;

export function clearSocialRelationsCache(): void {
  socialCache = null;
}

function readSocialCache(token: string): SocialSnapshot | null {
  if (!token || !socialCache || socialCache.token !== token) return null;
  if (Date.now() - socialCache.at > CACHE_TTL_MS) return null;
  return socialCache;
}

interface RelationRowProps {
  item: SocialRelationItem;
  matchedMember?: Member;
  isBusy: boolean;
  palette: Palette;
  t: (key: string, vars?: Record<string, string | number>) => string;
  onOpenProfile: (item: SocialRelationItem) => void;
  onActionPress: (item: SocialRelationItem) => void;
}

const SocialRelationRow = React.memo(function SocialRelationRow({
  item,
  matchedMember,
  isBusy,
  palette,
  t,
  onOpenProfile,
  onActionPress,
}: RelationRowProps) {
  const dateLabel = formatRelationDate(item.createAt);
  let subtitleText = `ID ${item.userId}`;
  if (matchedMember?.team || matchedMember?.groupName) {
    subtitleText = [matchedMember.groupName, matchedMember.team].filter(Boolean).join(' · ');
  } else if (item.signature) {
    subtitleText = item.signature;
  }

  const actionLabel = !item.following
    ? item.followedBy
      ? t('回关')
      : t('关注')
    : item.mutual
      ? t('互相关注')
      : t('已关注');
  const isPrimaryAction = !item.following;
  const isMutualBadge = item.following && item.mutual;

  return (
    <GlassSurface radius={20} role="card" frostedOnly style={styles.rowCard}>
      <Pressable
        onPress={() => {
          hapticSelection();
          onOpenProfile(item);
        }}
        style={({ pressed }) => [styles.rowPress, pressed ? { opacity: 0.78 } : null]}
      >
        <View style={[styles.avatarWrap, { backgroundColor: palette.fill2 }]}>
          {item.avatar ? (
            <NetworkImage source={{ uri: item.avatar }} style={styles.avatarImg} thumbnail={96} />
          ) : (
            <MaterialCommunityIcons name="account" size={22} color={palette.labelTertiary} />
          )}
        </View>

        <View style={styles.rowInfo}>
          {/* 第一行：让昵称独占整行左侧，彻底避免被标签挤占截断 */}
          <Text numberOfLines={1} style={[styles.nickname, { color: palette.label }]}>
            {item.nickname}
          </Text>

          {/* 第二行：身份/等级小徽章 + 副信息（分团队伍/ID/日期） */}
          <View style={styles.metaLine}>
            <View
              style={[
                styles.rolePill,
                { backgroundColor: item.isStar ? palette.tintSoft : palette.fill2 },
              ]}
            >
              <Text
                style={[
                  styles.rolePillText,
                  { color: item.isStar ? palette.tint : palette.labelSecondary },
                ]}
              >
                {item.isStar ? t('成员') : t('聚聚')}
              </Text>
            </View>
            {item.level > 0 ? (
              <View style={[styles.levelPill, { backgroundColor: palette.fill2 }]}>
                <Text style={[styles.levelPillText, { color: palette.labelSecondary }]}>
                  Lv.{item.level}
                </Text>
              </View>
            ) : null}
            <Text numberOfLines={1} style={[styles.subText, { color: palette.labelSecondary }]}>
              {subtitleText}
            </Text>
          </View>
        </View>

        <View style={styles.actionCol}>
          <ScalePressable
            pressedScale={0.94}
            disabled={isBusy}
            hitSlop={8}
            onPress={() => {
              hapticSelection();
              onActionPress(item);
            }}
            accessibilityRole="button"
            accessibilityLabel={actionLabel}
            style={[
              styles.actionBtn,
              isPrimaryAction
                ? { backgroundColor: palette.tint }
                : isMutualBadge
                  ? { backgroundColor: palette.tintSoft }
                  : { backgroundColor: palette.fill2 },
              isBusy ? { opacity: 0.65 } : null,
            ]}
          >
            {isBusy ? (
              <ActivityIndicator
                size="small"
                color={isPrimaryAction ? palette.onTint : palette.tint}
              />
            ) : (
              <Text
                numberOfLines={1}
                style={[
                  styles.actionBtnText,
                  {
                    color: isPrimaryAction
                      ? palette.onTint
                      : isMutualBadge
                        ? palette.tint
                        : palette.labelSecondary,
                  },
                ]}
              >
                {actionLabel}
              </Text>
            )}
          </ScalePressable>
          {dateLabel ? (
            <Text numberOfLines={1} style={[styles.dateText, { color: palette.labelSecondary }]}>
              {dateLabel}
            </Text>
          ) : null}
        </View>
      </Pressable>
    </GlassSurface>
  );
});

export default function SocialRelationsScreen() {
  const palette = usePalette();
  const { t } = useI18n();
  const navigation = useNavigation<NavProp>();
  const route = useRoute<RouteType>();
  const bottomInset = useDockInset();
  const p48Token = useSettingsStore((s) => s.settings.p48Token);
  const members = useMemberStore((s) => s.members);
  const showToast = useUiStore((s) => s.showToast);

  const initialTab: SocialRelationTab =
    route.params?.initialTab === 'followers' ? 'followers' : 'following';

  const cached = useMemo(() => readSocialCache(p48Token), [p48Token]);

  const [tab, setTab] = useState<SocialRelationTab>(initialTab);
  const [filter, setFilter] = useState<SocialRelationFilter>('all');
  const [query, setQuery] = useState('');

  const [followingList, setFollowingList] = useState<SocialRelationItem[]>(
    () => cached?.followingList ?? [],
  );
  const [followersList, setFollowersList] = useState<SocialRelationItem[]>(
    () => cached?.followersList ?? [],
  );
  const [followingNext, setFollowingNext] = useState(() => cached?.followingNext ?? '');
  const [followersNext, setFollowersNext] = useState(() => cached?.followersNext ?? '');
  const [followingCount, setFollowingCount] = useState<number | null>(
    () => cached?.followingCount ?? null,
  );
  const [followersCount, setFollowersCount] = useState<number | null>(
    () => cached?.followersCount ?? null,
  );

  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [tabError, setTabError] = useState('');
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [profileTarget, setProfileTarget] = useState<UserProfileTarget | null>(null);

  const loadedTabsRef = useRef<Set<SocialRelationTab>>(new Set());
  const reqSeqRef = useRef(0);
  const tokenEpochRef = useRef(0);
  const listRef = useRef<any>(null);
  const lastTokenRef = useRef(p48Token);
  const followingListRef = useRef(followingList);
  followingListRef.current = followingList;
  const followersListRef = useRef(followersList);
  followersListRef.current = followersList;

  const { memberIdSet, membersByUserId } = useMemo(() => {
    const idSet = new Set<string>();
    const map = new Map<string, Member>();
    for (const m of members) {
      if (!m) continue;
      for (const raw of [m.userId, m.memberId, m.id]) {
        const clean = String(raw || '').trim();
        if (!clean || clean === '0') continue;
        idSet.add(clean);
        if (!map.has(clean)) map.set(clean, m);
      }
    }
    return { memberIdSet: idSet, membersByUserId: map };
  }, [members]);

  useEffect(() => {
    if (lastTokenRef.current !== p48Token) {
      lastTokenRef.current = p48Token;
      socialCache = null;
      reqSeqRef.current += 1;
      tokenEpochRef.current += 1;
      loadedTabsRef.current.clear();
      setFollowingList([]);
      setFollowersList([]);
      setFollowingNext('');
      setFollowersNext('');
      setFollowingCount(null);
      setFollowersCount(null);
      setTabError('');
      setLoading(false);
      setRefreshing(false);
      setLoadingMore(false);
      setBusyIds({});
      setProfileTarget(null);
    }
  }, [p48Token]);

  const updateCache = useCallback(
    (patch: Partial<Omit<SocialSnapshot, 'token' | 'at'>>) => {
      if (!p48Token) return;
      const base: SocialSnapshot =
        socialCache && socialCache.token === p48Token
          ? socialCache
          : {
              token: p48Token,
              at: Date.now(),
              followingList: followingListRef.current,
              followersList: followersListRef.current,
              followingNext: '',
              followersNext: '',
              followingCount: null,
              followersCount: null,
            };
      socialCache = { ...base, ...patch, token: p48Token, at: Date.now() };
    },
    [p48Token],
  );

  const loadCounts = useCallback(
    async (seq: number, reqToken: string) => {
      try {
        const infoRes = await pocketApi.getUserHomeInfo().catch(() => pocketApi.loginCheckToken());
        if (
          seq !== reqSeqRef.current ||
          useSettingsStore.getState().settings.p48Token !== reqToken
        ) {
          return;
        }
        const counts = parseSelfRelationCounts(infoRes);
        if (counts.followingCount !== null) setFollowingCount(counts.followingCount);
        if (counts.followersCount !== null) setFollowersCount(counts.followersCount);
        updateCache({
          ...(counts.followingCount !== null ? { followingCount: counts.followingCount } : {}),
          ...(counts.followersCount !== null ? { followersCount: counts.followersCount } : {}),
        });
      } catch {
        // Optional total counts; list still works without them
      }
    },
    [updateCache],
  );

  const loadTab = useCallback(
    async (targetTab: SocialRelationTab, force = false) => {
      if (!p48Token) return;
      const reqToken = p48Token;
      const alreadyLoaded = loadedTabsRef.current.has(targetTab);
      if (!force && alreadyLoaded) return;

      const seq = ++reqSeqRef.current;
      if (force) setRefreshing(true);
      else setLoading(true);
      setTabError('');

      try {
        const tasks: Promise<void>[] = [];
        if (force || followingCount === null || followersCount === null) {
          tasks.push(loadCounts(seq, reqToken));
        }
        tasks.push(
          (async () => {
            const res =
              targetTab === 'following'
                ? await pocketApi.getFollowingList(0, PAGE_SIZE)
                : await pocketApi.getFollowersList(0, PAGE_SIZE);
            if (
              seq !== reqSeqRef.current ||
              useSettingsStore.getState().settings.p48Token !== reqToken
            ) {
              return;
            }
            const parsed = parseSocialRelationPage(res, targetTab, memberIdSet);
            if (targetTab === 'following') {
              setFollowingList(parsed.items);
              setFollowingNext(parsed.nextCursor);
              updateCache({ followingList: parsed.items, followingNext: parsed.nextCursor });
            } else {
              setFollowersList(parsed.items);
              setFollowersNext(parsed.nextCursor);
              updateCache({ followersList: parsed.items, followersNext: parsed.nextCursor });
            }
            loadedTabsRef.current.add(targetTab);
          })(),
        );
        await Promise.all(tasks);
      } catch (e: any) {
        if (
          seq === reqSeqRef.current &&
          useSettingsStore.getState().settings.p48Token === reqToken
        ) {
          const msg = errorMessage(e) || translate('加载失败，请稍后重试');
          setTabError(msg);
          showToast(msg, 'error');
        }
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [followersCount, followingCount, loadCounts, memberIdSet, p48Token, showToast, updateCache],
  );

  useEffect(() => {
    if (!p48Token) return;
    const task = runWhenIdle(() => {
      void loadTab(tab, false);
    });
    return () => task.cancel();
  }, [loadTab, p48Token, tab]);

  const activeItems = tab === 'following' ? followingList : followersList;
  const activeNext = tab === 'following' ? followingNext : followersNext;

  const handleLoadMore = useCallback(async () => {
    if (!p48Token || !activeNext || loading || refreshing || loadingMore) return;
    const reqToken = p48Token;
    const targetTab = tab;
    const cursor = activeNext;
    const seq = reqSeqRef.current;
    setLoadingMore(true);
    try {
      const res =
        targetTab === 'following'
          ? await pocketApi.getFollowingList(cursor, PAGE_SIZE)
          : await pocketApi.getFollowersList(cursor, PAGE_SIZE);
      if (seq !== reqSeqRef.current || useSettingsStore.getState().settings.p48Token !== reqToken) {
        return;
      }
      const parsed = parseSocialRelationPage(res, targetTab, memberIdSet);
      const nextCursor = parsed.nextCursor === cursor ? '' : parsed.nextCursor;
      if (targetTab === 'following') {
        const merged = mergeSocialRelationPages(followingListRef.current, parsed.items);
        setFollowingList(merged);
        setFollowingNext(nextCursor);
        updateCache({ followingList: merged, followingNext: nextCursor });
      } else {
        const merged = mergeSocialRelationPages(followersListRef.current, parsed.items);
        setFollowersList(merged);
        setFollowersNext(nextCursor);
        updateCache({ followersList: merged, followersNext: nextCursor });
      }
    } catch (e: any) {
      if (seq === reqSeqRef.current && useSettingsStore.getState().settings.p48Token === reqToken) {
        showToast(errorMessage(e) || translate('加载更多失败'), 'error');
      }
    } finally {
      if (seq === reqSeqRef.current) {
        setLoadingMore(false);
      }
    }
  }, [
    activeNext,
    loading,
    loadingMore,
    memberIdSet,
    p48Token,
    refreshing,
    showToast,
    tab,
    updateCache,
  ]);

  const syncLocalFollowChange = useCallback(
    (item: SocialRelationItem, nextFollowing: boolean) => {
      const res = applyFollowChangeToLists(
        followingListRef.current,
        followersListRef.current,
        item,
        nextFollowing,
      );
      setFollowingList(res.followingList);
      setFollowersList(res.followersList);
      setFollowingCount((prev) => {
        if (prev === null) return null;
        return Math.max(0, prev + (nextFollowing ? 1 : -1));
      });
      updateCache({ followingList: res.followingList, followersList: res.followersList });
      if (p48Token) {
        mutateFollowedIdShared(p48Token, item.userId, nextFollowing);
      }
    },
    [p48Token, updateCache],
  );

  const executeFollowAction = useCallback(
    async (item: SocialRelationItem, nextFollowing: boolean) => {
      if (busyIds[item.userId]) return;
      const reqToken = useSettingsStore.getState().settings.p48Token;
      if (!reqToken) return;
      const startEpoch = tokenEpochRef.current;
      setBusyIds((prev) => ({ ...prev, [item.userId]: true }));
      try {
        if (nextFollowing) {
          await pocketApi.followMember(item.userId);
        } else {
          await pocketApi.unfollowMember(item.userId);
        }
        if (
          tokenEpochRef.current !== startEpoch ||
          useSettingsStore.getState().settings.p48Token !== reqToken
        ) {
          return;
        }
        syncLocalFollowChange(item, nextFollowing);
        if (nextFollowing) {
          showToast(
            item.followedBy
              ? t('已回关 {name}', { name: item.nickname })
              : t('已关注 {name}', { name: item.nickname }),
          );
        } else {
          showToast(t('已取消关注 {name}', { name: item.nickname }));
        }
      } catch (e: any) {
        if (
          tokenEpochRef.current === startEpoch &&
          useSettingsStore.getState().settings.p48Token === reqToken
        ) {
          showToast(t('操作失败：{msg}', { msg: errorMessage(e) }), 'error');
        }
      } finally {
        if (tokenEpochRef.current === startEpoch) {
          setBusyIds((prev) => {
            const next = { ...prev };
            delete next[item.userId];
            return next;
          });
        }
      }
    },
    [busyIds, showToast, syncLocalFollowChange, t],
  );

  const handleActionPress = useCallback(
    (item: SocialRelationItem) => {
      if (busyIds[item.userId]) return;
      if (!item.following) {
        void executeFollowAction(item, true);
        return;
      }
      showDialog(t('取消关注'), t('确定取消关注 {name} 吗？', { name: item.nickname }), [
        { text: t('取消'), style: 'cancel' },
        {
          text: t('确定'),
          style: 'destructive',
          onPress: () => void executeFollowAction(item, false),
        },
      ]);
    },
    [busyIds, executeFollowAction, t],
  );

  const handleOpenProfile = useCallback(
    (item: SocialRelationItem) => {
      const matchedMember = membersByUserId.get(item.userId);
      setProfileTarget({
        userId: item.userId,
        memberId: matchedMember?.id ? String(matchedMember.id) : undefined,
        member: matchedMember,
        nick: item.nickname,
        avatar: item.avatar,
      });
    },
    [membersByUserId],
  );

  const handleTabChange = useCallback((nextTab: SocialRelationTab) => {
    setTab(nextTab);
    setFilter((cur) => (nextTab === 'following' && cur === 'unfollowed' ? 'all' : cur));
    listRef.current?.scrollToOffset?.({ offset: 0, animated: false });
  }, []);

  const filteredItems = useMemo(
    () =>
      filterSocialRelations(activeItems, {
        filter,
        query,
        membersByUserId,
      }),
    [activeItems, filter, membersByUserId, query],
  );

  const trimmedQuery = query.trim();
  const isNumericQueryId = /^\d{4,}$/.test(trimmedQuery);
  const queryHasExactIdMatch = useMemo(
    () => isNumericQueryId && activeItems.some((item) => item.userId === trimmedQuery),
    [activeItems, isNumericQueryId, trimmedQuery],
  );

  const tabOptions = useMemo(
    () => [
      {
        key: 'following' as const,
        label:
          followingCount !== null
            ? `${t('关注')} ${followingCount}`
            : followingList.length
              ? `${t('关注')} ${followingList.length}`
              : t('关注'),
      },
      {
        key: 'followers' as const,
        label:
          followersCount !== null
            ? `${t('粉丝')} ${followersCount}`
            : followersList.length
              ? `${t('粉丝')} ${followersList.length}`
              : t('粉丝'),
      },
    ],
    [followersCount, followersList.length, followingCount, followingList.length, t],
  );

  const filterChips = useMemo<Array<{ key: SocialRelationFilter; label: string }>>(() => {
    if (tab === 'followers') {
      return [
        { key: 'all', label: t('全部') },
        { key: 'unfollowed', label: t('未回关') },
        { key: 'mutual', label: t('互相关注') },
        { key: 'idol', label: t('成员') },
        { key: 'fan', label: t('聚聚') },
      ];
    }
    return [
      { key: 'all', label: t('全部') },
      { key: 'idol', label: t('成员') },
      { key: 'fan', label: t('聚聚') },
      { key: 'mutual', label: t('互相关注') },
    ];
  }, [t, tab]);

  const renderItem = useCallback(
    ({ item }: { item: SocialRelationItem }) => (
      <SocialRelationRow
        item={item}
        matchedMember={membersByUserId.get(item.userId)}
        isBusy={Boolean(busyIds[item.userId])}
        palette={palette}
        t={t}
        onOpenProfile={handleOpenProfile}
        onActionPress={handleActionPress}
      />
    ),
    [busyIds, handleActionPress, handleOpenProfile, membersByUserId, palette, t],
  );

  const keyExtractor = useCallback((item: SocialRelationItem) => `${tab}:${item.userId}`, [tab]);

  const listFooter = useMemo(() => {
    if (!activeItems.length) return null;
    if (activeNext) {
      return (
        <View style={styles.footerWrap}>
          <Button
            title={loadingMore ? t('加载中…') : t('加载更多')}
            variant="tinted"
            loading={loadingMore}
            onPress={() => void handleLoadMore()}
          />
        </View>
      );
    }
    return (
      <Text style={[styles.footerDone, { color: palette.labelSecondary }]}>
        {t('已加载全部 {count} 人', { count: activeItems.length })}
      </Text>
    );
  }, [activeItems.length, activeNext, handleLoadMore, loadingMore, palette.labelSecondary, t]);

  return (
    <View style={[styles.container, { backgroundColor: getPageBackground() }]}>
      <ScreenHeader
        title={t('关注与粉丝')}
        right={
          p48Token ? (
            <HeaderAction
              icon="refresh"
              label={t('刷新')}
              onPress={() => {
                hapticSelection();
                void loadTab(tab, true);
              }}
              loading={refreshing || loading}
            />
          ) : undefined
        }
      />

      {!p48Token ? (
        <View style={styles.loginWrap}>
          <GlassSurface radius={22} role="card" frostedOnly style={styles.loginCard}>
            <MaterialCommunityIcons name="account-heart-outline" size={38} color={palette.tint} />
            <Text style={[styles.loginTitle, { color: palette.label }]}>
              {t('登录后查看关注与粉丝')}
            </Text>
            <Text style={[styles.loginHint, { color: palette.labelSecondary }]}>
              {t('可查看已关注的成员与聚聚、粉丝列表，并支持关注、回关与取消关注')}
            </Text>
            <Button
              title={t('前往登录')}
              onPress={() => navigation.navigate('LoginScreen')}
              style={styles.loginBtn}
            />
          </GlassSurface>
        </View>
      ) : (
        <>
          {/* 固定顶部筛选与搜索区：避免输入框随 FlatList 重建闪烁，且省去重复统计大卡片 */}
          <View style={styles.controlsBlock}>
            <GlassSegmented
              options={tabOptions}
              value={tab}
              onChange={handleTabChange}
              height={38}
              frostedOnly
            />

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filterRow}
            >
              {filterChips.map((chip) => {
                const active = filter === chip.key;
                return (
                  <ScalePressable
                    key={chip.key}
                    pressedScale={0.95}
                    hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                    onPress={() => {
                      hapticSelection();
                      setFilter(chip.key);
                    }}
                    style={[
                      styles.filterChip,
                      { backgroundColor: active ? palette.tint : palette.fill2 },
                    ]}
                  >
                    <Text
                      style={[
                        styles.filterChipText,
                        { color: active ? palette.onTint : palette.labelSecondary },
                      ]}
                    >
                      {chip.label}
                    </Text>
                  </ScalePressable>
                );
              })}
            </ScrollView>

            <View
              style={[
                styles.searchBox,
                { backgroundColor: palette.fill2, borderColor: palette.hairline },
              ]}
            >
              <MaterialCommunityIcons name="magnify" size={16} color={palette.labelTertiary} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder={t('搜索昵称 / 拼音首字母 / 用户 ID')}
                placeholderTextColor={palette.labelTertiary}
                style={[styles.searchInput, { color: palette.label }]}
                autoCapitalize="none"
                autoCorrect={false}
              />
              {query ? (
                <ScalePressable
                  onPress={() => {
                    hapticSelection();
                    setQuery('');
                  }}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <MaterialCommunityIcons
                    name="close-circle"
                    size={15}
                    color={palette.labelSecondary}
                  />
                </ScalePressable>
              ) : null}
            </View>

            {isNumericQueryId && !queryHasExactIdMatch ? (
              <GlassSurface radius={18} role="card" frostedOnly style={styles.lookupCard}>
                <Pressable
                  onPress={() => {
                    hapticSelection();
                    const matchedMember = membersByUserId.get(trimmedQuery);
                    setProfileTarget({
                      userId: trimmedQuery,
                      memberId: matchedMember?.id ? String(matchedMember.id) : undefined,
                      member: matchedMember,
                      nick: matchedMember?.ownerName || `ID ${trimmedQuery}`,
                      avatar: matchedMember?.avatar || '',
                    });
                  }}
                  style={styles.lookupRow}
                >
                  <MaterialCommunityIcons
                    name="account-search-outline"
                    size={18}
                    color={palette.tint}
                  />
                  <Text numberOfLines={1} style={[styles.lookupText, { color: palette.label }]}>
                    {t('查看用户 ID {id} 的资料并关注', { id: trimmedQuery })}
                  </Text>
                  <View style={[styles.lookupPill, { backgroundColor: palette.tintSoft }]}>
                    <Text style={[styles.lookupPillText, { color: palette.tint }]}>
                      {t('查看资料')}
                    </Text>
                  </View>
                </Pressable>
              </GlassSurface>
            ) : null}

            {tabError ? (
              <GlassSurface radius={18} role="card" frostedOnly style={styles.errorBanner}>
                <MaterialCommunityIcons
                  name="alert-circle-outline"
                  size={18}
                  color={palette.danger}
                />
                <Text numberOfLines={2} style={[styles.errorText, { color: palette.danger }]}>
                  {tabError}
                </Text>
                <Pressable
                  onPress={() => {
                    hapticSelection();
                    void loadTab(tab, true);
                  }}
                  style={[styles.retryChip, { backgroundColor: palette.tintSoft }]}
                >
                  <Text style={[styles.retryChipText, { color: palette.tint }]}>{t('重试')}</Text>
                </Pressable>
              </GlassSurface>
            ) : null}
          </View>

          <PerfFlatList
            ref={listRef}
            data={filteredItems}
            keyExtractor={keyExtractor}
            renderItem={renderItem}
            ListFooterComponent={listFooter}
            ListEmptyComponent={
              !loading && !refreshing ? (
                <EmptyState
                  icon={tab === 'following' ? 'account-heart-outline' : 'account-group-outline'}
                  title={
                    filter !== 'all' || trimmedQuery
                      ? t('当前筛选下暂无用户')
                      : tab === 'following'
                        ? t('暂无关注记录')
                        : t('暂无粉丝记录')
                  }
                  style={styles.emptyBox}
                />
              ) : null
            }
            onEndReached={() => {
              if (activeNext && !loadingMore && !loading && !refreshing) {
                void handleLoadMore();
              }
            }}
            onEndReachedThreshold={0.4}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            initialNumToRender={10}
            maxToRenderPerBatch={8}
            windowSize={7}
            contentContainerStyle={[
              styles.listContent,
              { paddingBottom: Math.max(bottomInset, 28) },
            ]}
            refreshControl={
              <AppRefreshControl
                refreshing={refreshing}
                onRefresh={() => void loadTab(tab, true)}
              />
            }
          />
        </>
      )}

      {profileTarget ? (
        <UserProfileSheet
          visible
          target={profileTarget}
          onClose={() => setProfileTarget(null)}
          onOpenChat={({ id, name }) => {
            setProfileTarget(null);
            navigation.navigate('PrivateMessagesScreen', {
              targetUserId: id,
              targetName: name,
              nonce: Date.now(),
            });
          }}
          onOpenMemberPage={({ memberId, name, avatar, member }) => {
            setProfileTarget(null);
            navigation.navigate('ProfileScreen', {
              memberId,
              memberName: name,
              memberAvatar: avatar,
              member,
              nonce: Date.now(),
            });
          }}
          onFollowChanged={(id, nextFollowing) => {
            const existing =
              followingListRef.current.find((x) => x.userId === id) ||
              followersListRef.current.find((x) => x.userId === id);
            if (existing) {
              syncLocalFollowChange(existing, nextFollowing);
            } else {
              const matchedMember = membersByUserId.get(id);
              syncLocalFollowChange(
                {
                  userId: id,
                  nickname: profileTarget?.nick || matchedMember?.ownerName || `ID ${id}`,
                  avatar: profileTarget?.avatar || matchedMember?.avatar || '',
                  level: 0,
                  vip: false,
                  isStar: Boolean(matchedMember),
                  userRole: matchedMember ? 3 : 0,
                  signature: '',
                  teamLogo: '',
                  channelId: String(matchedMember?.channelId || ''),
                  createAt: Date.now(),
                  following: nextFollowing,
                  followedBy: false,
                  mutual: false,
                },
                nextFollowing,
              );
            }
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  controlsBlock: {
    paddingHorizontal: spacing.lg,
    paddingTop: 4,
    paddingBottom: 8,
    gap: 8,
  },
  listContent: {
    paddingHorizontal: spacing.lg,
    paddingTop: 2,
    gap: 9,
  },
  filterRow: {
    flexDirection: 'row',
    gap: 8,
    paddingVertical: 1,
  },
  filterChip: {
    minHeight: 32,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  filterChipText: {
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 36,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchInput: {
    flex: 1,
    fontSize: 13.5,
    fontFamily: fontFamily.system,
    paddingVertical: 0,
  },
  lookupCard: {
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  lookupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  lookupText: {
    flex: 1,
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  lookupPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  lookupPillText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    fontFamily: fontFamily.system,
  },
  retryChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  retryChipText: {
    fontSize: 12,
    fontWeight: '700',
    fontFamily: fontFamily.system,
  },
  rowCard: {
    overflow: 'hidden',
  },
  rowPress: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingHorizontal: 13,
    paddingVertical: 11,
  },
  avatarWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderCurve: 'continuous',
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  avatarImg: {
    width: 44,
    height: 44,
  },
  rowInfo: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  nickname: {
    fontSize: 14.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  metaLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minWidth: 0,
  },
  rolePill: {
    paddingHorizontal: 5.5,
    paddingVertical: 1.5,
    borderRadius: 5,
    borderCurve: 'continuous',
    flexShrink: 0,
  },
  rolePillText: {
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  levelPill: {
    paddingHorizontal: 4.5,
    paddingVertical: 1.5,
    borderRadius: 5,
    borderCurve: 'continuous',
    flexShrink: 0,
  },
  levelPillText: {
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  subText: {
    flex: 1,
    minWidth: 0,
    fontSize: 11.5,
    fontFamily: fontFamily.system,
  },
  actionCol: {
    alignItems: 'center',
    gap: 3,
    flexShrink: 0,
  },
  dateText: {
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  actionBtn: {
    minWidth: 66,
    minHeight: 34,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  actionBtnText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  footerWrap: {
    paddingTop: 6,
    paddingBottom: 8,
  },
  footerDone: {
    textAlign: 'center',
    fontSize: 12,
    fontFamily: fontFamily.system,
    paddingVertical: 12,
  },
  emptyBox: {
    marginTop: 28,
  },
  loginWrap: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
  },
  loginCard: {
    padding: 24,
    alignItems: 'center',
    gap: 10,
    marginTop: 12,
  },
  loginTitle: {
    fontSize: 17,
    fontWeight: '700',
    fontFamily: fontFamily.system,
  },
  loginHint: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    fontFamily: fontFamily.system,
  },
  loginBtn: {
    marginTop: 6,
    minWidth: 160,
  },
});

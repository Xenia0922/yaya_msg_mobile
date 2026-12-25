import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useNavigation } from '@react-navigation/native';
import { AppRefreshControl } from '../components/AppRefreshControl';
import { FadeInView } from '../components/Motion';
import ScreenHeader from '../components/ScreenHeader';
import { GlassSegmented } from '../components/GlassSegmented';
import MemberPicker from '../components/MemberPicker';
import { PerfFlatList } from '../components/PerfFlatList';
import { NetworkImage } from '../components/NetworkImage';
import pocketApi from '../api/pocket48';
import { useI18n } from '../i18n';
import { errorMessage, normalizeUrl } from '../utils/data';
import { Member } from '../types';
import {
  buildMeleeWeekList,
  extractCharmInfo,
  extractNextId,
  extractRankList,
  extractWeeks,
  getMeleeBaseUser,
  getMeleeContributionUser,
  getMeleeContributionValue,
  getMeleeRankNumber,
  getMeleeRankValue,
  getMeleeTopUser,
  getMeleeUserAvatar,
  getMeleeUserName,
  getMeleeUserTeam,
  matchesMeleeMember,
  mergeMeleeRankItems,
  WeekItem,
} from '../utils/meleeParse';
import { usePalette, radiiAlias, fontFamily } from '../theme';
import { EmptyState, ErrorState } from '../components/StateViews';
import { Skeleton } from '../components/Skeleton';
import { GlassSurface } from '../components/GlassSurface';
import { useDockInset } from '../hooks/useDockInset';
import { useMemberStore } from '../store';
import { hapticSelection } from '../utils/haptics';

type ViewMode = 'week' | 'members' | 'contribution';
type ScanStatus = 'idle' | 'scanning' | 'done' | 'cancelled' | 'error';

interface ScanHit {
  week: WeekItem;
  item: any;
  fallbackRank: number;
}

interface ScanState {
  status: ScanStatus;
  memberKey: string;
  total: number;
  done: number;
  hits: ScanHit[];
  error: string;
}

const INITIAL_SCAN_STATE: ScanState = {
  status: 'idle',
  memberKey: '',
  total: 0,
  done: 0,
  hits: [],
  error: '',
};

const SCAN_CONCURRENCY = 5;
const MAX_SCAN_PAGES_PER_WEEK = 20;

function toMemberKey(member: Member | null): string {
  if (!member) return '';
  return String(member.id || member.userId || member.ownerName || '');
}

function formatMeleeCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 10000) {
    const wan = value / 10000;
    return `${wan >= 100 ? wan.toFixed(0) : wan.toFixed(1)}w`;
  }
  return String(Math.round(value));
}

function displayMemberName(member: Member): string {
  return String(member.ownerName || member.id || '');
}

function withTransientRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastErr: any;
  const run = async (): Promise<T> => {
    for (let i = 0; i < attempts; i += 1) {
      try {
        return await fn();
      } catch (e: any) {
        lastErr = e;
        const msg = String(e?.message || e || '');
        const transient =
          /timeout|timed out|超时|network|Network|failed to fetch|50[0-9]|Unexpected end|JSON/i.test(
            msg,
          );
        if (!transient || i === attempts - 1) throw e;
        await new Promise((resolve) => setTimeout(resolve, i === 0 ? 400 : 900));
      }
    }
    throw lastErr;
  };
  return run();
}

function sortHitsDesc(hits: ScanHit[]): ScanHit[] {
  return hits.slice().sort((a, b) => Number(b.week.weekRankId) - Number(a.week.weekRankId));
}

export default function MeleeRankScreen() {
  const navigation = useNavigation<any>();
  const palette = usePalette();
  const { t } = useI18n();
  const bottomInset = useDockInset(24, false, 'MeleeRankScreen');

  const [mode, setMode] = useState<ViewMode>('week');
  const [member, setMember] = useState<Member | null>(null);

  const [weeks, setWeeks] = useState<WeekItem[]>([]);
  const [selectedWeek, setSelectedWeek] = useState<WeekItem | null>(null);
  const [weekListLoading, setWeekListLoading] = useState(true);
  const [weekListError, setWeekListError] = useState('');
  const [rankItems, setRankItems] = useState<any[]>([]);
  const [weekLoading, setWeekLoading] = useState(false);
  const [weekRefreshing, setWeekRefreshing] = useState(false);
  const [weekLoadingMore, setWeekLoadingMore] = useState(false);
  const [rankError, setRankError] = useState('');

  const [scanState, setScanState] = useState<ScanState>(INITIAL_SCAN_STATE);

  const [contribution, setContribution] = useState<any[]>([]);
  const [contributionLoading, setContributionLoading] = useState(false);
  const [contributionRefreshing, setContributionRefreshing] = useState(false);
  const [contributionError, setContributionError] = useState('');

  const memberRef = useRef<Member | null>(null);
  memberRef.current = member;
  const weeksRef = useRef<WeekItem[]>([]);
  weeksRef.current = weeks;
  const selectedWeekRef = useRef<WeekItem | null>(null);
  selectedWeekRef.current = selectedWeek;
  const scanStateRef = useRef<ScanState>(INITIAL_SCAN_STATE);
  scanStateRef.current = scanState;

  const weeksPromiseRef = useRef<Promise<WeekItem[]> | null>(null);
  const weekListReqRef = useRef(0);
  const weekReqRef = useRef(0);
  const moreReqRef = useRef(0);
  const nextIdRef = useRef('');
  const hasMoreRef = useRef(false);

  const scanSeqRef = useRef(0);
  const scanMemberKeyRef = useRef('');

  const personSeqRef = useRef(0);
  const contributionMemberKeyRef = useRef('');

  const fetchWeeks = useCallback(async (force = false): Promise<WeekItem[]> => {
    if (!force) {
      if (weeksRef.current.length) return weeksRef.current;
      if (weeksPromiseRef.current) return weeksPromiseRef.current;
    }
    const task = (async () => {
      const res = await withTransientRetry(() => pocketApi.getMeleeRankPage());
      return buildMeleeWeekList(extractWeeks(res));
    })();
    weeksPromiseRef.current = task;
    try {
      return await task;
    } finally {
      if (weeksPromiseRef.current === task) weeksPromiseRef.current = null;
    }
  }, []);

  const loadWeekRank = useCallback(
    async (week: WeekItem, options: { refreshing?: boolean } = {}) => {
      const token = ++weekReqRef.current;
      moreReqRef.current += 1;
      setWeekLoadingMore(false);
      nextIdRef.current = '';
      hasMoreRef.current = false;
      setRankError('');
      if (options.refreshing) {
        setWeekRefreshing(true);
      } else {
        setWeekLoading(true);
        setRankItems([]);
      }
      try {
        const res = await withTransientRetry(() => pocketApi.getMeleeWeekRank(week.weekRankId));
        if (token !== weekReqRef.current) return;
        const list = extractRankList(res);
        setRankItems(list);
        const nextId = extractNextId(res);
        nextIdRef.current = nextId;
        hasMoreRef.current = !!nextId && list.length > 0;
      } catch (e: any) {
        if (token !== weekReqRef.current) return;
        setRankError(errorMessage(e));
        if (!options.refreshing) setRankItems([]);
      } finally {
        if (token === weekReqRef.current) {
          setWeekLoading(false);
          setWeekRefreshing(false);
        }
      }
    },
    [],
  );

  const bootWeek = useCallback(
    async (force = false) => {
      const token = ++weekListReqRef.current;
      setWeekListError('');
      if (force || !weeksRef.current.length) setWeekListLoading(true);
      if (force && weeksRef.current.length) setWeekRefreshing(true);
      try {
        const built = await fetchWeeks(force);
        if (token !== weekListReqRef.current) return;
        setWeeks(built);
        weeksRef.current = built;
        const previous = selectedWeekRef.current;
        const next =
          (previous && built.find((week) => week.weekRankId === previous.weekRankId)) ||
          built[0] ||
          null;
        setSelectedWeek(next);
        selectedWeekRef.current = next;
        if (next) {
          await loadWeekRank(next, force ? { refreshing: true } : {});
        } else {
          setRankItems([]);
          setWeekLoading(false);
        }
      } catch (e: any) {
        if (token !== weekListReqRef.current) return;
        setWeekListError(errorMessage(e));
        if (!weeksRef.current.length) {
          setWeeks([]);
          setSelectedWeek(null);
          setRankItems([]);
        }
      } finally {
        if (token === weekListReqRef.current) {
          setWeekListLoading(false);
          setWeekRefreshing(false);
        }
      }
    },
    [fetchWeeks, loadWeekRank],
  );

  const loadMoreRank = useCallback(async () => {
    if (mode !== 'week' || weekLoading || weekLoadingMore) return;
    const week = selectedWeekRef.current;
    const nextId = nextIdRef.current;
    if (!week || !nextId || !hasMoreRef.current) return;
    const token = ++moreReqRef.current;
    const baseToken = weekReqRef.current;
    setWeekLoadingMore(true);
    try {
      const res = await withTransientRetry(
        () => pocketApi.getMeleeWeekRank(week.weekRankId, nextId),
        2,
      );
      if (token !== moreReqRef.current || baseToken !== weekReqRef.current) return;
      const list = extractRankList(res);
      if (list.length) {
        setRankItems((previous) => mergeMeleeRankItems(previous, list) as any[]);
      }
      const next = extractNextId(res);
      if (!next || next === nextId || !list.length) {
        nextIdRef.current = '';
        hasMoreRef.current = false;
      } else {
        nextIdRef.current = next;
        hasMoreRef.current = true;
      }
    } catch {
      /* 单次加载更多失败保持原有 nextId，下滑可重试 */
    } finally {
      if (token === moreReqRef.current) setWeekLoadingMore(false);
    }
  }, [mode, weekLoading, weekLoadingMore]);

  const startMemberScan = useCallback(
    async (target: Member, force = false) => {
      const key = toMemberKey(target);
      if (!key) return;
      if (
        !force &&
        scanStateRef.current.status === 'scanning' &&
        scanMemberKeyRef.current === key
      ) {
        return;
      }
      const token = ++scanSeqRef.current;
      scanMemberKeyRef.current = key;
      setScanState({
        status: 'scanning',
        memberKey: key,
        total: 0,
        done: 0,
        hits: [],
        error: '',
      });

      let weekList: WeekItem[];
      try {
        weekList = await fetchWeeks();
      } catch (e: any) {
        if (token !== scanSeqRef.current) return;
        setScanState({
          status: 'error',
          memberKey: key,
          total: 0,
          done: 0,
          hits: [],
          error: errorMessage(e),
        });
        return;
      }
      if (token !== scanSeqRef.current) return;

      const total = weekList.length;
      if (!total) {
        setScanState({
          status: 'done',
          memberKey: key,
          total: 0,
          done: 0,
          hits: [],
          error: '',
        });
        return;
      }

      setScanState((previous) => ({ ...previous, total }));
      const hits: ScanHit[] = [];
      let cursor = 0;
      let done = 0;

      const worker = async (): Promise<void> => {
        while (token === scanSeqRef.current) {
          const index = cursor;
          cursor += 1;
          if (index >= weekList.length) return;
          const week = weekList[index];
          try {
            let cursorNextId = '';
            let weekItems: any[] = [];
            for (
              let page = 0;
              page < MAX_SCAN_PAGES_PER_WEEK && token === scanSeqRef.current;
              page += 1
            ) {
              const res = await withTransientRetry(
                () => pocketApi.getMeleeWeekRank(week.weekRankId, cursorNextId || undefined),
                2,
              );
              if (token !== scanSeqRef.current) return;
              const list = extractRankList(res);
              if (list.length) {
                weekItems = mergeMeleeRankItems(weekItems, list);
                const hitIndex = weekItems.findIndex((item) => matchesMeleeMember(item, target));
                if (hitIndex >= 0) {
                  hits.push({ week, item: weekItems[hitIndex], fallbackRank: hitIndex + 1 });
                  break;
                }
              }
              const next = extractNextId(res);
              if (!next || next === cursorNextId || !list.length) break;
              cursorNextId = next;
            }
          } catch {
            /* 单周失败不影响整体扫描 */
          }
          done += 1;
          if (token !== scanSeqRef.current) return;
          const snapshot = sortHitsDesc(hits);
          setScanState((previous) =>
            previous.status === 'scanning' && previous.memberKey === key
              ? { ...previous, done, hits: snapshot }
              : previous,
          );
        }
      };

      const workerCount = Math.min(SCAN_CONCURRENCY, weekList.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
      if (token !== scanSeqRef.current) return;
      setScanState({
        status: 'done',
        memberKey: key,
        total,
        done,
        hits: sortHitsDesc(hits),
        error: '',
      });
    },
    [fetchWeeks],
  );

  const cancelMemberScan = useCallback(() => {
    scanSeqRef.current += 1;
    setScanState((previous) =>
      previous.status === 'scanning' ? { ...previous, status: 'cancelled' } : previous,
    );
  }, []);

  const loadContribution = useCallback(
    async (target: Member, refresh = false) => {
      const key = toMemberKey(target);
      if (!key) return;
      if (
        !refresh &&
        contributionMemberKeyRef.current === key &&
        (contributionLoading || contribution.length > 0)
      ) {
        return;
      }
      const token = ++personSeqRef.current;
      contributionMemberKeyRef.current = key;
      setContributionError('');
      if (refresh) {
        setContributionRefreshing(true);
      } else {
        setContributionLoading(true);
        setContribution([]);
      }
      try {
        const res = await withTransientRetry(() =>
          pocketApi.getPersonMeleeRankPage(Number(target.id)),
        );
        if (token !== personSeqRef.current) return;
        setContribution(extractCharmInfo(res));
      } catch (e: any) {
        if (token !== personSeqRef.current) return;
        setContributionError(errorMessage(e));
        if (!refresh) setContribution([]);
      } finally {
        if (token === personSeqRef.current) {
          setContributionLoading(false);
          setContributionRefreshing(false);
        }
      }
    },
    [contribution.length, contributionLoading],
  );

  useEffect(() => {
    void bootWeek();
  }, [bootWeek]);

  useEffect(
    () => () => {
      weekListReqRef.current += 1;
      weekReqRef.current += 1;
      moreReqRef.current += 1;
      scanSeqRef.current += 1;
      personSeqRef.current += 1;
    },
    [],
  );

  const rankMax = useMemo(() => {
    let max = 1;
    for (const item of rankItems) {
      const value = getMeleeRankValue(item);
      if (value > max) max = value;
    }
    return max;
  }, [rankItems]);

  const contributionMax = useMemo(() => {
    let max = 1;
    for (const item of contribution) {
      const value = getMeleeContributionValue(item);
      if (value > max) max = value;
    }
    return max;
  }, [contribution]);

  const contributionTotal = useMemo(
    () => contribution.reduce((sum, item) => sum + getMeleeContributionValue(item), 0),
    [contribution],
  );

  const bestScanRank = useMemo(() => {
    let best = 0;
    for (const hit of scanState.hits) {
      const rank = getMeleeRankNumber(hit.item, hit.fallbackRank);
      if (rank > 0 && (best === 0 || rank < best)) best = rank;
    }
    return best;
  }, [scanState.hits]);

  const modeOptions = useMemo(
    () => [
      { key: 'week' as ViewMode, label: t('总榜') },
      { key: 'members' as ViewMode, label: t('历史排名') },
      { key: 'contribution' as ViewMode, label: t('贡献榜') },
    ],
    [t],
  );
  const modeHint =
    mode === 'week'
      ? t('每周成员鸡腿排名')
      : mode === 'members'
        ? t('查询成员历届周榜排名')
        : t('选择成员查看鸡腿贡献用户');

  const selectWeek = useCallback(
    (week: WeekItem) => {
      if (selectedWeekRef.current?.weekRankId === week.weekRankId) return;
      selectedWeekRef.current = week;
      setSelectedWeek(week);
      void loadWeekRank(week);
    },
    [loadWeekRank],
  );

  const handleSelectMember = (nextMember: Member) => {
    const nextKey = toMemberKey(nextMember);
    const previousKey = toMemberKey(memberRef.current);
    memberRef.current = nextMember;
    setMember(nextMember);
    if (nextKey === previousKey) {
      if (mode === 'members') {
        const status = scanStateRef.current.status;
        if (status === 'error' || status === 'cancelled') void startMemberScan(nextMember, true);
      } else if (mode === 'contribution' && contributionError) {
        void loadContribution(nextMember, true);
      }
      return;
    }
    if (mode === 'members') {
      void startMemberScan(nextMember, true);
    } else if (mode === 'contribution') {
      void loadContribution(nextMember);
    }
  };

  const switchMode = (nextMode: ViewMode) => {
    if (nextMode === mode) return;
    Keyboard.dismiss();
    setMode(nextMode);
    if (nextMode === 'week') {
      if (!weeksRef.current.length) {
        void bootWeek();
      } else if (!selectedWeekRef.current) {
        const latest = weeksRef.current[0];
        selectedWeekRef.current = latest;
        setSelectedWeek(latest);
        void loadWeekRank(latest);
      }
    } else if (nextMode === 'members') {
      const currentMember = memberRef.current;
      if (currentMember) {
        const status = scanStateRef.current.status;
        if (status === 'idle' || scanStateRef.current.memberKey !== toMemberKey(currentMember)) {
          void startMemberScan(currentMember, true);
        }
      }
    } else if (nextMode === 'contribution') {
      const currentMember = memberRef.current;
      if (
        currentMember &&
        (contributionMemberKeyRef.current !== toMemberKey(currentMember) ||
          (!contribution.length && !contributionLoading))
      ) {
        void loadContribution(currentMember);
      }
    }
  };

  const handleOpenMemberHistory = useCallback(
    (rawItem: any) => {
      const user = getMeleeBaseUser(rawItem);
      const rawUid = String(
        user?.userId || user?.id || rawItem?.userId || rawItem?.resId || '',
      ).trim();
      const rawName = getMeleeUserName(user).trim();
      const allMembers = useMemberStore.getState().members;
      const matched =
        (rawUid
          ? allMembers.find(
              (m) =>
                String(m.id || '') === rawUid ||
                String(m.userId || '') === rawUid ||
                String(m.memberId || '') === rawUid,
            )
          : undefined) ||
        (rawName
          ? allMembers.find(
              (m) =>
                m.ownerName === rawName ||
                (m.ownerName.split('-').pop() || m.ownerName) === rawName,
            )
          : undefined);
      const target: Member = matched || {
        id: rawUid || rawName,
        userId: rawUid || undefined,
        ownerName: rawName || rawUid,
        serverId: '',
        channelId: '',
        yklzId: '',
        team: getMeleeUserTeam(user) || '',
        pinyin: '',
        isInGroup: true,
        avatar: normalizeUrl(getMeleeUserAvatar(user)) || '',
        groupName: '',
        teamId: '',
      };
      if (!target.id && !target.ownerName) return;
      Keyboard.dismiss();
      memberRef.current = target;
      setMember(target);
      setMode('members');
      void startMemberScan(target, true);
    },
    [startMemberScan],
  );

  const renderRankItem = useCallback(
    ({ item, index }: { item: any; index: number }) => (
      <RankRow item={item} index={index} max={rankMax} onPress={handleOpenMemberHistory} />
    ),
    [handleOpenMemberHistory, rankMax],
  );

  const handleOpenScanHitWeek = useCallback(
    (week: WeekItem) => {
      setMode('week');
      setSelectedWeek(week);
      void loadWeekRank(week);
    },
    [loadWeekRank],
  );

  const renderScanHit = useCallback(
    ({ item }: { item: ScanHit }) => (
      <ScanHitRow hit={item} onPress={() => handleOpenScanHitWeek(item.week)} />
    ),
    [handleOpenScanHitWeek],
  );

  const renderContributionItem = useCallback(
    ({ item, index }: { item: any; index: number }) => (
      <ContributionRow item={item} index={index} max={contributionMax} />
    ),
    [contributionMax],
  );

  const weekInitialLoading =
    mode === 'week' && (weekListLoading || weekLoading) && rankItems.length === 0;
  const weekEmpty =
    !weekListLoading && !weekLoading && !rankError && !weekListError && rankItems.length === 0;

  const contributionSkeleton = contributionLoading && contribution.length === 0;

  return (
    <View style={styles.container}>
      <ScreenHeader title={t('鸡腿榜')} onBack={() => navigation.goBack()} />

      <View style={styles.modeRow}>
        <GlassSegmented options={modeOptions} value={mode} onChange={switchMode} />
        <Text style={[styles.modeHint, { color: palette.labelSecondary }]}>{modeHint}</Text>
      </View>

      {mode === 'week' ? (
        <View style={styles.flex}>
          {weeks.length > 0 ? (
            <WeekRail
              weeks={weeks}
              selectedWeekId={selectedWeek?.weekRankId ?? 0}
              latestWeekId={weeks[0]?.weekRankId ?? 0}
              onSelect={selectWeek}
            />
          ) : null}

          {weekInitialLoading ? (
            <WeekSkeleton showRail={weeks.length === 0} />
          ) : (
            <PerfFlatList
              data={rankItems}
              keyExtractor={(item: any, index: number) =>
                String(
                  getMeleeBaseUser(item)?.userId ||
                    item?.resId ||
                    item?.id ||
                    `week-${getMeleeRankNumber(item, index + 1)}-${index}`,
                )
              }
              contentContainerStyle={[styles.listContent, { paddingBottom: bottomInset }]}
              initialNumToRender={12}
              maxToRenderPerBatch={12}
              windowSize={7}
              renderItem={renderRankItem}
              onEndReached={loadMoreRank}
              onEndReachedThreshold={0.35}
              refreshControl={
                <AppRefreshControl
                  refreshing={weekRefreshing}
                  onRefresh={() => void bootWeek(true)}
                />
              }
              ListHeaderComponent={
                rankItems.length > 0 ? (
                  <>
                    {rankError || weekListError ? (
                      <InlineErrorBanner
                        message={rankError || weekListError}
                        onRetry={() => {
                          if (weekListError) void bootWeek(true);
                          else if (selectedWeek)
                            void loadWeekRank(selectedWeek, { refreshing: true });
                        }}
                      />
                    ) : null}
                    <Podium
                      ranks={rankItems.slice(0, 3)}
                      weekName={selectedWeek?.weekRankName}
                      onSelectMember={handleOpenMemberHistory}
                    />
                  </>
                ) : null
              }
              ListEmptyComponent={
                rankError || weekListError ? (
                  <ErrorState
                    title={t('加载失败')}
                    hint={rankError || weekListError}
                    onAction={() => {
                      if (weekListError) void bootWeek(true);
                      else if (selectedWeek) void loadWeekRank(selectedWeek);
                    }}
                  />
                ) : weekEmpty ? (
                  <EmptyState
                    icon="trophy-outline"
                    title={t('暂无排名数据')}
                    hint={weeks.length ? t('这一期没有榜单数据') : undefined}
                  />
                ) : null
              }
              ListFooterComponent={
                rankItems.length > 0 ? (
                  <ListFooter loadingMore={weekLoadingMore} hasMore={hasMoreRef.current} />
                ) : null
              }
            />
          )}
        </View>
      ) : null}

      {mode === 'members' || mode === 'contribution' ? (
        <View style={styles.pickerWrap}>
          <MemberPicker
            compact
            collapsible
            activeOnly
            selectedMember={member}
            onSelect={handleSelectMember}
            placeholder={mode === 'members' ? t('搜索成员...') : t('搜索成员查看鸡腿贡献...')}
          />
        </View>
      ) : null}

      {mode === 'members' ? (
        member ? (
          <PerfFlatList
            data={scanState.hits}
            keyExtractor={(item: ScanHit) => String(item.week.weekRankId)}
            contentContainerStyle={[styles.listContent, { paddingBottom: bottomInset }]}
            initialNumToRender={12}
            maxToRenderPerBatch={12}
            windowSize={7}
            renderItem={renderScanHit}
            refreshControl={
              <AppRefreshControl
                refreshing={scanState.status === 'scanning'}
                onRefresh={() => {
                  if (member && scanState.status !== 'scanning') {
                    void startMemberScan(member, true);
                  }
                }}
              />
            }
            ListHeaderComponent={
              <MemberScanHeader
                member={member}
                state={scanState}
                bestRank={bestScanRank}
                onCancel={cancelMemberScan}
                onRetry={() => void startMemberScan(member, true)}
              />
            }
            ListEmptyComponent={
              scanState.status === 'done' && scanState.hits.length === 0 ? (
                <EmptyState icon="account-search-outline" title={t('未找到该成员的历史周榜记录')} />
              ) : null
            }
          />
        ) : (
          <EmptyState icon="account-search-outline" title={t('请选择成员查看历史排名')} />
        )
      ) : null}

      {mode === 'contribution' ? (
        member ? (
          contributionSkeleton ? (
            <SkeletonRankList />
          ) : (
            <PerfFlatList
              data={contribution}
              keyExtractor={(item: any, index: number) =>
                String(
                  getMeleeContributionUser(item)?.userId ||
                    getMeleeContributionUser(item)?.id ||
                    `contribution-${index}`,
                )
              }
              contentContainerStyle={[styles.listContent, { paddingBottom: bottomInset }]}
              initialNumToRender={12}
              maxToRenderPerBatch={12}
              windowSize={7}
              renderItem={renderContributionItem}
              refreshControl={
                <AppRefreshControl
                  refreshing={contributionRefreshing}
                  onRefresh={() => void loadContribution(member, true)}
                />
              }
              ListHeaderComponent={
                contribution.length > 0 ? (
                  <>
                    {contributionError ? (
                      <InlineErrorBanner
                        message={contributionError}
                        onRetry={() => void loadContribution(member, true)}
                      />
                    ) : null}
                    <ContributionSummary
                      member={member}
                      total={contributionTotal}
                      count={contribution.length}
                    />
                  </>
                ) : null
              }
              ListEmptyComponent={
                contributionError ? (
                  <ErrorState
                    title={t('加载失败')}
                    hint={contributionError}
                    onAction={() => void loadContribution(member, true)}
                  />
                ) : (
                  <EmptyState icon="account-heart" title={t('暂无鸡腿贡献数据')} />
                )
              }
            />
          )
        ) : (
          <EmptyState icon="account-heart" title={t('请选择成员查看贡献榜')} />
        )
      ) : null}
    </View>
  );
}

const WeekRail = React.memo(function WeekRail({
  weeks,
  selectedWeekId,
  latestWeekId,
  onSelect,
}: {
  weeks: WeekItem[];
  selectedWeekId: number;
  latestWeekId: number;
  onSelect: (week: WeekItem) => void;
}) {
  const palette = usePalette();
  const { t } = useI18n();
  const keyExtractor = useCallback((item: WeekItem) => String(item.weekRankId), []);
  const renderWeek = useCallback(
    ({ item }: { item: WeekItem }) => {
      const active = item.weekRankId === selectedWeekId;
      const latest = item.weekRankId === latestWeekId;
      return (
        <Pressable
          onPress={() => {
            hapticSelection();
            onSelect(item);
          }}
          accessibilityRole="button"
          accessibilityLabel={item.weekRankName}
          accessibilityState={{ selected: active }}
          style={({ pressed }) => [
            styles.weekCard,
            {
              backgroundColor: active ? palette.tint : palette.fill2,
              borderColor: active ? 'rgba(255,255,255,0.22)' : palette.hairline,
              opacity: pressed && !active ? 0.78 : 1,
            },
          ]}
        >
          <Text
            numberOfLines={1}
            style={[
              styles.weekKicker,
              { color: active ? 'rgba(255,255,255,0.82)' : palette.labelSecondary },
            ]}
          >
            {latest ? t('最新周榜') : t('历史周榜')}
          </Text>
          <Text
            numberOfLines={1}
            style={[styles.weekTitle, { color: active ? palette.onTint : palette.label }]}
          >
            {item.weekRankName}
          </Text>
        </Pressable>
      );
    },
    [
      latestWeekId,
      onSelect,
      palette.fill2,
      palette.hairline,
      palette.label,
      palette.labelSecondary,
      palette.onTint,
      palette.tint,
      selectedWeekId,
      t,
    ],
  );

  return (
    <PerfFlatList
      horizontal
      data={weeks}
      keyExtractor={keyExtractor}
      renderItem={renderWeek}
      style={styles.weekRail}
      contentContainerStyle={styles.weekRailContent}
      showsHorizontalScrollIndicator={false}
      removeClippedSubviews={false}
      initialNumToRender={10}
      windowSize={5}
    />
  );
});

function ListFooter({ loadingMore, hasMore }: { loadingMore: boolean; hasMore: boolean }) {
  const palette = usePalette();
  const { t } = useI18n();
  if (!loadingMore && !hasMore) {
    return (
      <Text style={[styles.footerText, { color: palette.labelSecondary }]}>{t('没有更多了')}</Text>
    );
  }
  return (
    <View style={styles.footerLoading}>
      {loadingMore ? <ActivityIndicator size="small" color={palette.tint} /> : null}
      <Text style={[styles.footerText, { color: palette.labelSecondary }]}>
        {loadingMore ? t('加载中…') : ''}
      </Text>
    </View>
  );
}

function InlineErrorBanner({ message, onRetry }: { message: string; onRetry: () => void }) {
  const palette = usePalette();
  const { t } = useI18n();
  return (
    <View
      style={[
        styles.inlineError,
        { backgroundColor: palette.dangerSoft, borderColor: palette.danger },
      ]}
    >
      <MaterialCommunityIcons name="alert-circle-outline" size={16} color={palette.danger} />
      <Text style={[styles.inlineErrorText, { color: palette.danger }]} numberOfLines={2}>
        {message}
      </Text>
      <Pressable
        onPress={() => {
          hapticSelection();
          onRetry();
        }}
        style={styles.actionPress}
        accessibilityRole="button"
        accessibilityLabel={t('重试')}
      >
        <Text style={[styles.progressAction, { color: palette.tint }]}>{t('重试')}</Text>
      </Pressable>
    </View>
  );
}

const Podium = React.memo(function Podium({
  ranks,
  weekName,
  onSelectMember,
}: {
  ranks: any[];
  weekName?: string;
  onSelectMember?: (item: any) => void;
}) {
  const palette = usePalette();
  const { t } = useI18n();
  const order = [
    { item: ranks[1], rank: 2 },
    { item: ranks[0], rank: 1 },
    { item: ranks[2], rank: 3 },
  ].filter((slot) => !!slot.item);

  return (
    <FadeInView key={weekName || 'podium'} duration={160} distance={4}>
      <GlassSurface
        radius={radiiAlias.card}
        role="card"
        frostedOnly
        tintColor={palette.surface}
        style={[styles.podiumCard, { borderColor: palette.innerStroke }]}
      >
        <View style={styles.podiumHead}>
          <Text style={[styles.podiumTitle, { color: palette.label }]}>{t('领奖台')}</Text>
          {weekName ? (
            <Text style={[styles.podiumWeek, { color: palette.labelSecondary }]} numberOfLines={1}>
              {weekName}
            </Text>
          ) : null}
        </View>
        <View style={styles.podiumRow}>
          {order.map(({ item, rank }) => {
            const user = getMeleeBaseUser(item);
            const name = getMeleeUserName(user) || t('用户 {rank}', { rank });
            const avatar = normalizeUrl(getMeleeUserAvatar(user));
            const melee = getMeleeRankValue(item);
            const isFirst = rank === 1;
            const avatarSize = isFirst ? 62 : 50;
            const barHeight = rank === 1 ? 54 : rank === 2 ? 40 : 32;
            return (
              <Pressable
                key={rank}
                accessibilityRole="button"
                accessibilityLabel={name}
                onPress={() => {
                  hapticSelection();
                  onSelectMember?.(item);
                }}
                style={({ pressed }) => [
                  styles.podiumCell,
                  { flex: isFirst ? 1.16 : 1, opacity: pressed ? 0.72 : 1 },
                ]}
              >
                <View
                  style={[
                    styles.podiumAvatarWrap,
                    {
                      width: avatarSize,
                      height: avatarSize,
                      borderRadius: avatarSize / 2,
                      borderCurve: 'continuous',
                      backgroundColor: isFirst ? palette.tintSoft : palette.fill2,
                    },
                  ]}
                >
                  {avatar ? (
                    <NetworkImage
                      source={{ uri: avatar }}
                      style={{ width: avatarSize, height: avatarSize }}
                      thumbnail={160}
                    />
                  ) : (
                    <MaterialCommunityIcons
                      name="account"
                      size={isFirst ? 28 : 22}
                      color={palette.labelTertiary}
                    />
                  )}
                </View>
                <MaterialCommunityIcons
                  name={isFirst ? 'trophy' : 'medal-outline'}
                  size={isFirst ? 20 : 16}
                  color={isFirst ? palette.warning : palette.labelSecondary}
                  style={styles.podiumMedal}
                />
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.78}
                  style={[
                    styles.podiumName,
                    { color: palette.label, fontWeight: isFirst ? '800' : '600' },
                  ]}
                >
                  {name}
                </Text>
                <View
                  style={[
                    styles.podiumBar,
                    {
                      height: barHeight,
                      backgroundColor: isFirst ? palette.tintSoft : palette.fill2,
                    },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.podiumMelee,
                      { color: isFirst ? palette.tint : palette.labelSecondary },
                    ]}
                  >
                    {formatMeleeCount(melee)}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      </GlassSurface>
    </FadeInView>
  );
});

const RankRow = React.memo(function RankRow({
  item,
  index,
  max,
  onPress,
}: {
  item: any;
  index: number;
  max: number;
  onPress?: (item: any) => void;
}) {
  const palette = usePalette();
  const { t } = useI18n();
  const rankNum = getMeleeRankNumber(item, index + 1);
  const user = getMeleeBaseUser(item);
  const topUser = getMeleeTopUser(item);
  const name = getMeleeUserName(user) || t('用户 {rank}', { rank: rankNum });
  const avatar = normalizeUrl(getMeleeUserAvatar(user));
  const team = getMeleeUserTeam(user);
  const topName = getMeleeUserName(topUser) || t('匿名用户');
  const melee = getMeleeRankValue(item);
  const isTop = rankNum <= 3;
  const percent = max > 0 ? Math.max(2, Math.min(100, (melee / max) * 100)) : 2;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      onPress={() => {
        hapticSelection();
        onPress?.(item);
      }}
      style={({ pressed }) => (pressed ? { opacity: 0.78 } : undefined)}
    >
      <GlassSurface
        radius={radiiAlias.card}
        role="card"
        frostedOnly
        tintColor={palette.surface}
        style={[styles.rankCard, { borderColor: palette.innerStroke }]}
      >
        <View style={styles.rankTopRow}>
          <View
            style={[
              styles.rankBadge,
              {
                backgroundColor:
                  rankNum === 1 ? palette.tint : isTop ? palette.tintSoft : palette.fill2,
              },
            ]}
          >
            <Text
              style={[
                styles.rankBadgeText,
                {
                  color:
                    rankNum === 1 ? palette.onTint : isTop ? palette.tint : palette.labelSecondary,
                  fontSize: isTop ? 15 : 13,
                },
              ]}
            >
              {rankNum}
            </Text>
          </View>
          {avatar ? (
            <NetworkImage
              source={{ uri: avatar }}
              style={[styles.avatar, { backgroundColor: palette.fill2 }]}
              thumbnail={96}
            />
          ) : (
            <View
              style={[styles.avatar, styles.avatarPlaceholder, { backgroundColor: palette.fill3 }]}
            >
              <MaterialCommunityIcons name="account" size={20} color={palette.labelTertiary} />
            </View>
          )}
          <View style={styles.rankInfo}>
            <Text style={[styles.rankName, { color: palette.label }]} numberOfLines={1}>
              {name}
            </Text>
          </View>
        </View>
        <View style={styles.rankMetaRow}>
          {team ? (
            <View style={[styles.teamPill, { backgroundColor: palette.fill3 }]}>
              <Text style={[styles.teamText, { color: palette.labelSecondary }]} numberOfLines={1}>
                {team}
              </Text>
            </View>
          ) : null}
          <MaterialCommunityIcons name="crown" size={11} color={palette.warning} />
          <Text style={[styles.rankMeta, { color: palette.labelSecondary }]} numberOfLines={1}>
            {t('榜首: {topUser}', { topUser: topName })}
          </Text>
          <View style={styles.meleeWrap}>
            <MaterialCommunityIcons name="food-drumstick-outline" size={15} color={palette.tint} />
            <Text style={[styles.meleeValue, { color: palette.tint }]} numberOfLines={1}>
              {formatMeleeCount(melee)}
            </Text>
          </View>
        </View>
        <View style={[styles.miniTrack, { backgroundColor: palette.fill3 }]}>
          <View
            style={[styles.miniFill, { backgroundColor: palette.tint, width: `${percent}%` }]}
          />
        </View>
      </GlassSurface>
    </Pressable>
  );
});

function StatCell({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  const palette = usePalette();
  return (
    <View style={styles.statCell}>
      <Text style={[styles.statLabel, { color: palette.labelSecondary }]} numberOfLines={1}>
        {label}
      </Text>
      <Text
        style={[styles.statValue, { color: accent ? palette.tint : palette.label }]}
        numberOfLines={1}
      >
        {value}
      </Text>
    </View>
  );
}

function MemberIdentity({ member }: { member: Member }) {
  const palette = usePalette();
  const { t } = useI18n();
  const avatar = normalizeUrl(member.avatar || '');
  const team = Array.from(new Set([member.groupName, member.team].filter(Boolean))).join(' · ');
  return (
    <View style={styles.memberHeader}>
      {avatar ? (
        <NetworkImage
          source={{ uri: avatar }}
          style={[styles.memberAvatar, { backgroundColor: palette.fill2 }]}
          thumbnail={96}
        />
      ) : (
        <View
          style={[
            styles.memberAvatar,
            styles.avatarPlaceholder,
            { backgroundColor: palette.tintSoft },
          ]}
        >
          <MaterialCommunityIcons name="account" size={20} color={palette.tint} />
        </View>
      )}
      <View style={styles.memberMeta}>
        <Text style={[styles.memberKicker, { color: palette.labelSecondary }]} numberOfLines={1}>
          {t('查询成员')}
        </Text>
        <Text style={[styles.memberName, { color: palette.label }]} numberOfLines={1}>
          {displayMemberName(member)}
        </Text>
        {team ? (
          <Text style={[styles.memberSub, { color: palette.labelSecondary }]} numberOfLines={1}>
            {team}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function MemberScanHeader({
  member,
  state,
  bestRank,
  onCancel,
  onRetry,
}: {
  member: Member;
  state: ScanState;
  bestRank: number;
  onCancel: () => void;
  onRetry: () => void;
}) {
  const palette = usePalette();
  const { t } = useI18n();
  const progress = state.total > 0 ? Math.min(1, state.done / state.total) : 0;
  return (
    <View style={styles.headerStack}>
      <GlassSurface
        radius={radiiAlias.card}
        role="card"
        frostedOnly
        tintColor={palette.surface}
        style={[styles.summaryCard, { borderColor: palette.innerStroke }]}
      >
        <MemberIdentity member={member} />
        <View style={styles.statRow}>
          <StatCell label={t('历史周榜')} value={String(state.total)} />
          <StatCell label={t('命中次数')} value={String(state.hits.length)} />
          <StatCell
            label={t('最高排名')}
            value={bestRank > 0 ? t('第 {rank} 名', { rank: bestRank }) : '--'}
            accent
          />
        </View>
      </GlassSurface>

      {state.status === 'scanning' ? (
        <GlassSurface
          radius={radiiAlias.cardCompact}
          role="card"
          frostedOnly
          tintColor={palette.surface}
          style={[styles.progressCard, { borderColor: palette.innerStroke }]}
        >
          <View style={styles.progressHead}>
            <ActivityIndicator size="small" color={palette.tint} />
            <Text
              style={[styles.progressText, { color: palette.labelSecondary }]}
              numberOfLines={2}
            >
              {t('正在查询历史周榜… {done}/{total}', {
                done: state.done,
                total: state.total || '--',
              })}
            </Text>
            <Pressable
              onPress={() => {
                hapticSelection();
                onCancel();
              }}
              style={styles.actionPress}
              accessibilityRole="button"
              accessibilityLabel={t('取消')}
            >
              <Text style={[styles.progressAction, { color: palette.tint }]}>{t('取消')}</Text>
            </Pressable>
          </View>
          <View style={[styles.progressTrack, { backgroundColor: palette.fill3 }]}>
            <View
              style={[
                styles.progressFill,
                { backgroundColor: palette.tint, width: `${Math.max(3, progress * 100)}%` },
              ]}
            />
          </View>
        </GlassSurface>
      ) : null}

      {state.status === 'cancelled' || state.status === 'error' ? (
        <View style={[styles.inlineNotice, { backgroundColor: palette.fill2 }]}>
          <Text
            style={[styles.inlineNoticeText, { color: palette.labelSecondary }]}
            numberOfLines={2}
          >
            {state.status === 'cancelled' ? t('已取消扫描') : state.error || t('加载失败')}
          </Text>
          <Pressable
            onPress={() => {
              hapticSelection();
              onRetry();
            }}
            style={styles.actionPress}
            accessibilityRole="button"
            accessibilityLabel={state.status === 'cancelled' ? t('重新扫描') : t('重试')}
          >
            <Text style={[styles.progressAction, { color: palette.tint }]}>
              {state.status === 'cancelled' ? t('重新扫描') : t('重试')}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const ScanHitRow = React.memo(function ScanHitRow({
  hit,
  onPress,
}: {
  hit: ScanHit;
  onPress?: () => void;
}) {
  const palette = usePalette();
  const { t } = useI18n();
  const rank = getMeleeRankNumber(hit.item, hit.fallbackRank);
  const melee = getMeleeRankValue(hit.item);
  return (
    <Pressable
      onPress={() => {
        hapticSelection();
        onPress?.();
      }}
      accessibilityRole="button"
      accessibilityLabel={hit.week.weekRankName}
      style={({ pressed }) => (pressed ? { opacity: 0.82 } : undefined)}
    >
      <GlassSurface
        radius={radiiAlias.cardCompact}
        role="card"
        frostedOnly
        tintColor={palette.surface}
        style={[styles.hitRow, { borderColor: palette.innerStroke }]}
      >
        <View
          style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}
        >
          <Text style={[styles.hitWeekText, { color: palette.label, flex: 1 }]} numberOfLines={1}>
            {hit.week.weekRankName}
          </Text>
          <MaterialCommunityIcons name="chevron-right" size={16} color={palette.labelSecondary} />
        </View>
        <View style={styles.hitBottomRow}>
          <Text style={[styles.hitRank, { color: palette.labelSecondary }]}>
            {rank > 0 ? t('第 {rank} 名', { rank }) : '--'}
          </Text>
          <View style={styles.meleeWrap}>
            <MaterialCommunityIcons name="food-drumstick-outline" size={14} color={palette.tint} />
            <Text style={[styles.meleeValue, { color: palette.tint }]} numberOfLines={1}>
              {formatMeleeCount(melee)}
            </Text>
          </View>
        </View>
      </GlassSurface>
    </Pressable>
  );
});

function ContributionSummary({
  member,
  total,
  count,
}: {
  member: Member;
  total: number;
  count: number;
}) {
  const palette = usePalette();
  const { t } = useI18n();
  return (
    <FadeInView duration={160} distance={4}>
      <GlassSurface
        radius={radiiAlias.card}
        role="card"
        frostedOnly
        tintColor={palette.surface}
        style={[styles.summaryCard, { borderColor: palette.innerStroke }]}
      >
        <MemberIdentity member={member} />
        <View style={styles.statRow}>
          <StatCell label={t('总贡献值')} value={formatMeleeCount(total)} accent />
          <StatCell label={t('贡献人数')} value={String(count)} />
        </View>
      </GlassSurface>
    </FadeInView>
  );
}

const ContributionRow = React.memo(function ContributionRow({
  item,
  index,
  max,
}: {
  item: any;
  index: number;
  max: number;
}) {
  const palette = usePalette();
  const { t } = useI18n();
  const user = getMeleeContributionUser(item);
  const rankNum = getMeleeRankNumber(item, index + 1);
  const name = getMeleeUserName(user) || t('匿名用户');
  const avatar = normalizeUrl(getMeleeUserAvatar(user));
  const userId = String(user.userId || user.id || '');
  const privacy = !!item?.privacy || !!item?.isPrivacy;
  const charm = getMeleeContributionValue(item);
  const isTop = rankNum <= 3;
  const percent = max > 0 ? Math.max(2, Math.min(100, (charm / max) * 100)) : 2;

  return (
    <GlassSurface
      radius={radiiAlias.card}
      role="card"
      frostedOnly
      tintColor={palette.surface}
      style={[styles.rankCard, { borderColor: palette.innerStroke }]}
    >
      <View style={styles.rankTopRow}>
        <View
          style={[
            styles.rankBadge,
            {
              backgroundColor:
                rankNum === 1 ? palette.tint : isTop ? palette.tintSoft : palette.fill2,
            },
          ]}
        >
          <Text
            style={[
              styles.rankBadgeText,
              {
                color:
                  rankNum === 1 ? palette.onTint : isTop ? palette.tint : palette.labelSecondary,
                fontSize: isTop ? 15 : 13,
              },
            ]}
          >
            {rankNum}
          </Text>
        </View>
        {avatar ? (
          <NetworkImage
            source={{ uri: avatar }}
            style={[styles.avatar, { backgroundColor: palette.fill2 }]}
            thumbnail={96}
          />
        ) : (
          <View
            style={[styles.avatar, styles.avatarPlaceholder, { backgroundColor: palette.fill3 }]}
          >
            <MaterialCommunityIcons name="account" size={20} color={palette.labelTertiary} />
          </View>
        )}
        <View style={styles.rankInfo}>
          <Text style={[styles.rankName, { color: palette.label }]} numberOfLines={1}>
            {name}
          </Text>
        </View>
      </View>
      <View style={styles.rankMetaRow}>
        <Text
          style={[styles.contributionMeta, { color: palette.labelSecondary }]}
          numberOfLines={1}
        >
          {t('用户 ID')}: {userId || '--'}
          {privacy ? t(' · 隐私用户') : ''}
        </Text>
        <View style={styles.meleeWrap}>
          <MaterialCommunityIcons name="food-drumstick-outline" size={15} color={palette.tint} />
          <Text style={[styles.meleeValue, { color: palette.tint }]} numberOfLines={1}>
            {formatMeleeCount(charm)}
          </Text>
        </View>
      </View>
      <View style={[styles.miniTrack, { backgroundColor: palette.fill3 }]}>
        <View style={[styles.miniFill, { backgroundColor: palette.tint, width: `${percent}%` }]} />
      </View>
    </GlassSurface>
  );
});

function WeekSkeleton({ showRail = true }: { showRail?: boolean }) {
  const palette = usePalette();
  return (
    <FadeInView duration={160} distance={4} style={styles.skeletonWrap}>
      {showRail ? (
        <View style={styles.weekSkeletonRail}>
          {[0, 1, 2].map((index) => (
            <View key={index} style={styles.weekSkeletonCell}>
              <Skeleton height={58} radius={16} />
            </View>
          ))}
        </View>
      ) : null}
      <View style={[styles.skeletonPodium, { backgroundColor: palette.surface }]}>
        <Skeleton width="30%" height={14} radius={6} />
        <View style={styles.skeletonPodiumRow}>
          {[0, 1, 2].map((index) => (
            <View key={index} style={styles.skeletonPodiumCell}>
              <Skeleton width={index === 1 ? 62 : 50} height={index === 1 ? 62 : 50} radius={31} />
              <Skeleton width="70%" height={11} radius={5} style={{ marginTop: 8 }} />
              <Skeleton
                width="100%"
                height={index === 1 ? 54 : 38}
                radius={12}
                style={{ marginTop: 8 }}
              />
            </View>
          ))}
        </View>
      </View>
      <View style={{ gap: 6 }}>
        {[0, 1, 2].map((index) => (
          <View key={index} style={[styles.skeletonRow, { backgroundColor: palette.surface }]}>
            <Skeleton width={28} height={28} radius={9} />
            <Skeleton width={42} height={42} radius={21} />
            <View style={styles.skeletonRowInfo}>
              <Skeleton width="62%" height={13} radius={6} />
              <Skeleton width="82%" height={4} radius={2} style={{ marginTop: 8 }} />
            </View>
            <Skeleton width={48} height={13} radius={6} />
          </View>
        ))}
      </View>
    </FadeInView>
  );
}

function SkeletonRankList() {
  const palette = usePalette();
  return (
    <FadeInView duration={160} distance={4} style={styles.skeletonWrap}>
      <View style={{ gap: 6 }}>
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <View key={index} style={[styles.skeletonRow, { backgroundColor: palette.surface }]}>
            <Skeleton width={28} height={28} radius={9} />
            <Skeleton width={42} height={42} radius={21} />
            <View style={styles.skeletonRowInfo}>
              <Skeleton width="58%" height={13} radius={6} />
              <Skeleton width="80%" height={4} radius={2} style={{ marginTop: 8 }} />
            </View>
            <Skeleton width={48} height={13} radius={6} />
          </View>
        ))}
      </View>
    </FadeInView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  flex: { flex: 1 },
  modeRow: { paddingHorizontal: 16, marginBottom: 8 },
  modeHint: {
    fontSize: 11,
    lineHeight: 16,
    marginTop: 6,
    paddingHorizontal: 2,
    fontFamily: fontFamily.system,
  },

  weekRail: { height: 66, marginBottom: 8, flexGrow: 0 },
  weekRailContent: { paddingHorizontal: 16, alignItems: 'center', gap: 8 },
  weekCard: {
    width: 140,
    height: 58,
    borderRadius: 16,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 8,
    justifyContent: 'center',
  },
  weekKicker: { fontSize: 10, lineHeight: 13, fontWeight: '700' },
  weekTitle: { fontSize: 12, lineHeight: 16, fontWeight: '700', marginTop: 2 },

  listContent: { paddingHorizontal: 16, paddingTop: 2, flexGrow: 1 },

  rankCard: {
    borderRadius: radiiAlias.card,
    borderCurve: 'continuous',
    paddingHorizontal: 12,
    paddingVertical: 11,
    marginBottom: 6,
    borderWidth: StyleSheet.hairlineWidth,
    backgroundColor: 'transparent',
  },
  rankTopRow: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  rankBadge: {
    width: 28,
    height: 28,
    borderRadius: 9,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  rankBadgeText: { fontWeight: '900' },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: radiiAlias.avatar,
    borderCurve: 'continuous',
    flexShrink: 0,
  },
  avatarPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  rankInfo: { flex: 1, minWidth: 0 },
  rankName: { fontSize: 14, fontFamily: fontFamily.system, fontWeight: '700', flexShrink: 1 },
  teamPill: {
    flexShrink: 0,
    maxWidth: 88,
    borderRadius: 999,
    borderCurve: 'continuous',
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  teamText: { fontSize: 10.5, lineHeight: 13, fontWeight: '700' },
  rankMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 7 },
  rankMeta: { fontSize: 11, lineHeight: 14, flex: 1 },
  miniTrack: {
    height: 4,
    borderRadius: 2,
    borderCurve: 'continuous',
    overflow: 'hidden',
    marginTop: 6,
    width: '100%',
  },
  miniFill: { height: 4, borderRadius: 2, borderCurve: 'continuous' },
  meleeWrap: { flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0 },
  meleeValue: { fontSize: 13, fontFamily: fontFamily.system, fontWeight: '800' },

  podiumCard: {
    borderRadius: radiiAlias.card,
    borderCurve: 'continuous',
    padding: 14,
    marginBottom: 8,
    borderWidth: StyleSheet.hairlineWidth,
    backgroundColor: 'transparent',
  },
  podiumHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 12,
  },
  podiumTitle: { fontSize: 14, fontFamily: fontFamily.system, fontWeight: '800' },
  podiumWeek: { fontSize: 11, flexShrink: 1, textAlign: 'right' },
  podiumRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 6 },
  podiumCell: { alignItems: 'center', minWidth: 0 },
  podiumAvatarWrap: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  podiumMedal: { marginTop: 5 },
  podiumName: {
    fontSize: 11,
    lineHeight: 14,
    fontFamily: fontFamily.system,
    marginTop: 3,
    width: '100%',
    textAlign: 'center',
  },
  podiumBar: {
    marginTop: 6,
    width: '100%',
    borderRadius: 12,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 30,
  },
  podiumMelee: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    maxWidth: '92%',
    textAlign: 'center',
  },

  pickerWrap: { paddingHorizontal: 16, paddingBottom: 4 },
  summaryCard: {
    borderRadius: radiiAlias.card,
    borderCurve: 'continuous',
    padding: 14,
    marginBottom: 8,
    borderWidth: StyleSheet.hairlineWidth,
    backgroundColor: 'transparent',
  },
  memberHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  memberAvatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderCurve: 'continuous',
    flexShrink: 0,
  },
  memberMeta: { flex: 1, minWidth: 0 },
  memberKicker: { fontSize: 10.5, lineHeight: 14, fontWeight: '600' },
  memberName: { fontSize: 15, fontFamily: fontFamily.system, fontWeight: '700' },
  memberSub: { fontSize: 11, marginTop: 2 },
  statRow: { flexDirection: 'row', alignItems: 'stretch', gap: 8, marginTop: 12 },
  statCell: { flex: 1, minWidth: 0 },
  statLabel: { fontSize: 10.5, lineHeight: 14, fontWeight: '600' },
  statValue: { fontSize: 15, lineHeight: 20, fontWeight: '800', marginTop: 2 },

  headerStack: { marginBottom: 2 },
  progressCard: {
    borderRadius: radiiAlias.cardCompact,
    borderCurve: 'continuous',
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 8,
    borderWidth: StyleSheet.hairlineWidth,
    backgroundColor: 'transparent',
  },
  progressHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  progressText: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 16 },
  progressAction: { fontSize: 12, fontWeight: '700' },
  actionPress: { minWidth: 44, minHeight: 32, alignItems: 'center', justifyContent: 'center' },
  progressTrack: {
    height: 5,
    borderRadius: 3,
    borderCurve: 'continuous',
    overflow: 'hidden',
    marginTop: 8,
  },
  progressFill: { height: 5, borderRadius: 3, borderCurve: 'continuous' },
  inlineNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    borderRadius: radiiAlias.cardCompact,
    borderCurve: 'continuous',
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 8,
  },
  inlineNoticeText: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 16 },

  hitRow: {
    borderRadius: radiiAlias.cardCompact,
    borderCurve: 'continuous',
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 6,
    borderWidth: StyleSheet.hairlineWidth,
    backgroundColor: 'transparent',
  },
  hitWeekText: { fontSize: 13, lineHeight: 17, fontWeight: '700' },
  hitBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 5,
  },
  hitRank: { fontSize: 12, fontWeight: '600' },

  contributionMeta: { fontSize: 11, lineHeight: 14, flex: 1, minWidth: 0 },

  footerText: { fontSize: 12, textAlign: 'center', paddingVertical: 12 },
  footerLoading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: radiiAlias.cardCompact,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 8,
  },
  inlineErrorText: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 16 },

  skeletonWrap: { paddingHorizontal: 16, paddingTop: 2 },
  weekSkeletonRail: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  weekSkeletonCell: { flex: 1 },
  skeletonPodium: {
    borderRadius: radiiAlias.card,
    borderCurve: 'continuous',
    padding: 14,
    marginBottom: 8,
  },
  skeletonPodiumRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginTop: 14 },
  skeletonPodiumCell: { flex: 1, alignItems: 'center' },
  skeletonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    borderRadius: radiiAlias.card,
    borderCurve: 'continuous',
    paddingHorizontal: 11,
    paddingVertical: 11,
    marginBottom: 6,
  },
  skeletonRowInfo: { flex: 1, minWidth: 0 },
});

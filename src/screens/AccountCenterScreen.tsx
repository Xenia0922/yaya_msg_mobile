import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { runWhenIdle } from '../utils/idle';
import { useNavigation } from '@react-navigation/native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { AppRefreshControl } from '../components/AppRefreshControl';
import ScreenHeader, { getScreenHeaderOffset } from '../components/ScreenHeader';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { HeaderAction } from '../components/HeaderAction';
import { GlassSurface } from '../components/GlassSurface';
import { GlassSegmented } from '../components/GlassSegmented';
import { GlassToggle } from '../components/GlassToggle';
import { SectionTitle } from '../components/SectionTitle';
import { NetworkImage } from '../components/NetworkImage';
import { EmptyState } from '../components/StateViews';
import { Button } from '../components/Button';
import { FadeInView, SlidingNumber } from '../components/Motion';
import { ListBottomSpacer } from '../components/ListBottomSpacer';
import RoomShareCleanupModal from '../components/RoomShareCleanupModal';
import { useSettingsStore, useUiStore } from '../store';
import { saveSettings } from '../services/settings';
import { usePalette, fontFamily, radii, spacing, getPageBackground } from '../theme';
import { hapticSelection } from '../utils/haptics';
import { translate, useI18n } from '../i18n';
import pocketApi from '../api/pocket48';
import {
  loadArea48LastRun,
  runArea48ExperienceAutomation,
  type Area48LastRun,
} from '../services/area48Experience';
import {
  parseBadgesPayload,
  parseExpLogPayload,
  parseExpPayload,
  parseMoneyBalancePayload,
  parseMoneyLogPayload,
  parsePrivacyPayload,
  parseSupportLogPayload,
  type BadgeEntry,
  type BadgeWallState,
  type ExpLogEntry,
  type ExpState,
  type LedgerEntry,
  type MoneyBalanceState,
  type PrivacyEntry,
} from '../utils/accountCenter';

type CenterTab = 'exp' | 'ledger' | 'badges' | 'privacy';
type LedgerKind = 'money' | 'support';
type BadgeFilter = 'unlocked' | 'level' | 'achievement';

const PAGE_SIZE = 20;
const ACH_PAGE_STEP = 36;
const ACCOUNT_CACHE_TTL_MS = 60_000;

interface AccountCenterSnapshot {
  token: string;
  at: number;
  expState: ExpState | null;
  expLogs: ExpLogEntry[];
  expNext: string | null;
  moneyBalance: MoneyBalanceState | null;
  supportBalance: number | null;
}

let accountCenterCache: AccountCenterSnapshot | null = null;
const area48LastRunByToken = new Map<string, Area48LastRun>();

export function clearAccountCenterCache(): void {
  accountCenterCache = null;
  area48LastRunByToken.clear();
}

function readAccountCache(token: string): AccountCenterSnapshot | null {
  if (!token || !accountCenterCache || accountCenterCache.token !== token) return null;
  if (Date.now() - accountCenterCache.at > ACCOUNT_CACHE_TTL_MS) return null;
  return accountCenterCache;
}

export default function AccountCenterScreen() {
  const navigation = useNavigation<any>();
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const headerOffset = getScreenHeaderOffset(insets.top);
  const { t } = useI18n();
  const p48Token = useSettingsStore((s) => s.settings.p48Token);
  const autoArea48Enabled = useSettingsStore((s) =>
    Boolean(s.settings.yaya_auto_area48_experience_enabled),
  );
  const autoArea48LastDate = useSettingsStore(
    (s) => s.settings.yaya_auto_area48_experience_last_date,
  );
  const setSettings = useSettingsStore((s) => s.setSettings);
  const showToast = useUiStore((s) => s.showToast);

  const [tab, setTab] = useState<CenterTab>('exp');
  const [ledgerKind, setLedgerKind] = useState<LedgerKind>('support');
  const [badgeFilter, setBadgeFilter] = useState<BadgeFilter>('level');
  const [achVisibleCount, setAchVisibleCount] = useState<number>(ACH_PAGE_STEP);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [tabError, setTabError] = useState<string>('');

  const initialSnap = useMemo(() => readAccountCache(p48Token), [p48Token]);
  const [expState, setExpState] = useState<ExpState | null>(() => initialSnap?.expState ?? null);
  const [expLogs, setExpLogs] = useState<ExpLogEntry[]>(() => initialSnap?.expLogs ?? []);
  const [expNext, setExpNext] = useState<string | null>(() => initialSnap?.expNext ?? null);
  const [expLoadingMore, setExpLoadingMore] = useState(false);

  const [moneyBalance, setMoneyBalance] = useState<MoneyBalanceState | null>(
    () => initialSnap?.moneyBalance ?? null,
  );
  const [moneyLogs, setMoneyLogs] = useState<LedgerEntry[]>([]);
  const [moneyNext, setMoneyNext] = useState<string | null>(null);
  const [moneyLoadingMore, setMoneyLoadingMore] = useState(false);

  const [supportBalance, setSupportBalance] = useState<number | null>(
    () => initialSnap?.supportBalance ?? null,
  );
  const [supportLogs, setSupportLogs] = useState<LedgerEntry[]>([]);
  const [supportNext, setSupportNext] = useState<string | null>(null);
  const [supportLoadingMore, setSupportLoadingMore] = useState(false);

  const [badgeWall, setBadgeWall] = useState<BadgeWallState | null>(null);
  const [selectedBadge, setSelectedBadge] = useState<BadgeEntry | null>(null);
  const [savingBadgeId, setSavingBadgeId] = useState<string | null>(null);

  const [privacyList, setPrivacyList] = useState<PrivacyEntry[]>([]);
  const [savingPrivacyType, setSavingPrivacyType] = useState<string | null>(null);
  const [area48AutoRunning, setArea48AutoRunning] = useState(false);
  const [area48AutoText, setArea48AutoText] = useState('');
  const [area48LastRun, setArea48LastRun] = useState<{ token: string; run: Area48LastRun } | null>(
    () => {
      if (!p48Token) return null;
      const run = area48LastRunByToken.get(p48Token);
      return run ? { token: p48Token, run } : null;
    },
  );
  const [shareCleanupOpen, setShareCleanupOpen] = useState(false);
  const initialArea48HydratedRef = useRef(false);

  const reqSeqRef = useRef(0);
  const loadMoreSeqRef = useRef({ exp: 0, money: 0, support: 0 });
  const tokenEpochRef = useRef(0);
  const summaryLoadedTokenRef = useRef('');
  const loadedTabsRef = useRef<Set<CenterTab>>(new Set());
  const scrollRef = useRef<ScrollView>(null);
  const expRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (expRefreshTimerRef.current) {
        clearTimeout(expRefreshTimerRef.current);
        expRefreshTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!p48Token || initialArea48HydratedRef.current) return;
    initialArea48HydratedRef.current = true;
    const cachedRun = area48LastRunByToken.get(p48Token);
    if (cachedRun) {
      setArea48LastRun({ token: p48Token, run: cachedRun });
      return;
    }
    const reqToken = p48Token;
    const startEpoch = tokenEpochRef.current;
    let alive = true;
    void loadArea48LastRun().then((lastRun) => {
      if (
        !alive ||
        !lastRun ||
        tokenEpochRef.current !== startEpoch ||
        useSettingsStore.getState().settings.p48Token !== reqToken
      ) {
        return;
      }
      area48LastRunByToken.set(reqToken, lastRun);
      setArea48LastRun({ token: reqToken, run: lastRun });
    });
    return () => {
      alive = false;
    };
  }, [p48Token]);

  const prevTokenRef = useRef(p48Token);
  useEffect(() => {
    if (prevTokenRef.current === p48Token) return;
    prevTokenRef.current = p48Token;
    accountCenterCache = null;
    reqSeqRef.current += 1;
    loadMoreSeqRef.current.exp += 1;
    loadMoreSeqRef.current.money += 1;
    loadMoreSeqRef.current.support += 1;
    tokenEpochRef.current += 1;
    summaryLoadedTokenRef.current = '';
    loadedTabsRef.current.clear();
    if (expRefreshTimerRef.current) {
      clearTimeout(expRefreshTimerRef.current);
      expRefreshTimerRef.current = null;
    }
    setExpState(null);
    setExpLogs([]);
    setExpNext(null);
    setExpLoadingMore(false);
    setMoneyBalance(null);
    setMoneyLogs([]);
    setMoneyNext(null);
    setMoneyLoadingMore(false);
    setSupportBalance(null);
    setSupportLogs([]);
    setSupportNext(null);
    setSupportLoadingMore(false);
    setBadgeWall(null);
    setSelectedBadge(null);
    setSavingBadgeId(null);
    setPrivacyList([]);
    setSavingPrivacyType(null);
    setArea48AutoRunning(false);
    setArea48AutoText('');
    const nextLastRun = p48Token ? area48LastRunByToken.get(p48Token) : undefined;
    setArea48LastRun(nextLastRun && p48Token ? { token: p48Token, run: nextLastRun } : null);
    setTabError('');
    setLoading(false);
    setRefreshing(false);
    setAchVisibleCount(ACH_PAGE_STEP);
  }, [p48Token]);

  const loadSummaryStrip = useCallback(
    async (seq: number, token: string, epoch?: number, skipExp = false) => {
      const [expRes, moneyRes, supportRes] = await Promise.allSettled([
        skipExp ? Promise.resolve(null) : pocketApi.getUserExp(),
        pocketApi.getUserMoney(),
        pocketApi.getUserSupportLog('0', 1),
      ]);
      if (epoch !== undefined ? epoch !== tokenEpochRef.current : seq !== reqSeqRef.current) return;
      let anyFulfilled = false;
      let nextExp: ExpState | null | undefined;
      let nextMoney: MoneyBalanceState | null | undefined;
      let nextSupport: number | null | undefined;
      if (!skipExp && expRes.status === 'fulfilled' && expRes.value) {
        anyFulfilled = true;
        nextExp = parseExpPayload(expRes.value);
        setExpState(nextExp);
      }
      if (moneyRes.status === 'fulfilled') {
        anyFulfilled = true;
        nextMoney = parseMoneyBalancePayload(moneyRes.value);
        setMoneyBalance(nextMoney);
      }
      if (supportRes.status === 'fulfilled') {
        anyFulfilled = true;
        const parsed = parseSupportLogPayload(supportRes.value, '0', true, 1);
        if (parsed.balance !== null) {
          nextSupport = parsed.balance;
          setSupportBalance(nextSupport);
        }
      }
      if (anyFulfilled) {
        summaryLoadedTokenRef.current = token;
        accountCenterCache = {
          token,
          at: Date.now(),
          expState: nextExp !== undefined ? nextExp : (accountCenterCache?.expState ?? null),
          expLogs: accountCenterCache?.token === token ? accountCenterCache.expLogs : [],
          expNext: accountCenterCache?.token === token ? accountCenterCache.expNext : null,
          moneyBalance:
            nextMoney !== undefined ? nextMoney : (accountCenterCache?.moneyBalance ?? null),
          supportBalance:
            nextSupport !== undefined ? nextSupport : (accountCenterCache?.supportBalance ?? null),
        };
      }
    },
    [],
  );

  const loadExpSection = useCallback(async (seq: number, epoch?: number) => {
    const [expRes, logRes] = await Promise.allSettled([
      pocketApi.getUserExp(),
      pocketApi.getUserExpLog('0', PAGE_SIZE),
    ]);
    if (epoch !== undefined ? epoch !== tokenEpochRef.current : seq !== reqSeqRef.current) return;
    let nextExp: ExpState | null | undefined;
    let nextLogs: ExpLogEntry[] | undefined;
    let nextCursor: string | null | undefined;
    if (expRes.status === 'fulfilled') {
      nextExp = parseExpPayload(expRes.value);
      setExpState(nextExp);
    }
    if (logRes.status === 'fulfilled') {
      const parsed = parseExpLogPayload(logRes.value, '0', PAGE_SIZE);
      nextLogs = parsed.entries;
      nextCursor = parsed.nextCursor;
      setExpLogs(parsed.entries);
      setExpNext(parsed.nextCursor);
    }
    if (nextExp !== undefined || nextLogs !== undefined) {
      const curToken = useSettingsStore.getState().settings.p48Token;
      if (curToken) {
        accountCenterCache = {
          token: curToken,
          at: Date.now(),
          expState: nextExp !== undefined ? nextExp : (accountCenterCache?.expState ?? null),
          expLogs: nextLogs !== undefined ? nextLogs : (accountCenterCache?.expLogs ?? []),
          expNext: nextCursor !== undefined ? nextCursor : (accountCenterCache?.expNext ?? null),
          moneyBalance:
            accountCenterCache?.token === curToken ? accountCenterCache.moneyBalance : null,
          supportBalance:
            accountCenterCache?.token === curToken ? accountCenterCache.supportBalance : null,
        };
      }
    }
    if (expRes.status === 'rejected' && logRes.status === 'rejected') {
      throw expRes.reason || logRes.reason;
    }
  }, []);

  const loadMoneyLogs = useCallback(async (cursor = '0', append = false, seq?: number) => {
    const res = await pocketApi.getUserMoneyLog(cursor, PAGE_SIZE);
    if (seq !== undefined && seq !== reqSeqRef.current) return;
    const parsed = parseMoneyLogPayload(res, cursor, PAGE_SIZE, translate('鸡腿变动'));
    setMoneyNext(parsed.nextCursor);
    setMoneyLogs((prev) => {
      if (!append) return parsed.entries;
      const seen = new Set(prev.map((e) => e.id));
      return [...prev, ...parsed.entries.filter((e) => !seen.has(e.id))];
    });
  }, []);

  const loadSupportLogs = useCallback(async (cursor = '0', append = false, seq?: number) => {
    const res = await pocketApi.getUserSupportLog(cursor, PAGE_SIZE);
    if (seq !== undefined && seq !== reqSeqRef.current) return;
    const parsed = parseSupportLogPayload(
      res,
      cursor,
      !append && cursor === '0',
      PAGE_SIZE,
      translate('鸡翅变动'),
    );
    if (parsed.balance !== null) setSupportBalance(parsed.balance);
    setSupportNext(parsed.nextCursor);
    setSupportLogs((prev) => {
      if (!append) return parsed.entries;
      const seen = new Set(prev.map((e) => e.id));
      return [...prev, ...parsed.entries.filter((e) => !seen.has(e.id))];
    });
  }, []);

  const loadLedgerSection = useCallback(
    async (seq: number) => {
      const [balRes, moneyRes, supportRes] = await Promise.allSettled([
        pocketApi.getUserMoney(),
        loadMoneyLogs('0', false, seq),
        loadSupportLogs('0', false, seq),
      ]);
      if (seq !== reqSeqRef.current) return;
      if (balRes.status === 'fulfilled') {
        setMoneyBalance(parseMoneyBalancePayload(balRes.value));
      }
      if (moneyRes.status === 'rejected' && supportRes.status === 'rejected') {
        throw supportRes.reason || moneyRes.reason;
      }
    },
    [loadMoneyLogs, loadSupportLogs],
  );

  const loadBadgesSection = useCallback(async (seq: number) => {
    const res = await pocketApi.getUserBadges();
    if (seq !== reqSeqRef.current) return;
    const wall = parseBadgesPayload(res);
    setBadgeWall(wall);
    setSelectedBadge((prev) => {
      if (prev) {
        const rebound = wall.allBadges.find((b) => b.id === prev.id);
        if (rebound) return rebound;
      }
      return (
        wall.allBadges.find((b) => b.unlocked) || wall.levelBadges[0] || wall.allBadges[0] || null
      );
    });
  }, []);

  const loadPrivacySection = useCallback(async (seq: number) => {
    const res = await pocketApi.getPrivacyList();
    if (seq !== reqSeqRef.current) return;
    setPrivacyList(parsePrivacyPayload(res));
  }, []);

  const loadTabData = useCallback(
    async (targetTab: CenterTab, isPullRefresh = false) => {
      if (!p48Token) return;
      const needSummary = summaryLoadedTokenRef.current !== p48Token || isPullRefresh;
      const needTab = !loadedTabsRef.current.has(targetTab) || isPullRefresh;
      if (!needSummary && !needTab) {
        setTabError('');
        return;
      }
      const seq = ++reqSeqRef.current;
      if (needTab && targetTab === 'exp') {
        loadMoreSeqRef.current.exp += 1;
        setExpLoadingMore(false);
      } else if (needTab && targetTab === 'ledger') {
        loadMoreSeqRef.current.money += 1;
        loadMoreSeqRef.current.support += 1;
        setMoneyLoadingMore(false);
        setSupportLoadingMore(false);
      }
      setTabError('');
      if (isPullRefresh) setRefreshing(true);
      else setLoading(true);
      try {
        const tasks: Array<Promise<unknown>> = [];
        if (needSummary) {
          tasks.push(loadSummaryStrip(seq, p48Token, undefined, needTab && targetTab === 'exp'));
        }
        if (needTab) {
          if (targetTab === 'exp') {
            tasks.push(loadExpSection(seq));
          } else if (targetTab === 'ledger') {
            tasks.push(loadLedgerSection(seq));
          } else if (targetTab === 'badges') {
            tasks.push(loadBadgesSection(seq));
          } else if (targetTab === 'privacy') {
            tasks.push(loadPrivacySection(seq));
          }
        }
        await Promise.all(tasks);
        if (seq === reqSeqRef.current && needTab) {
          loadedTabsRef.current.add(targetTab);
        }
      } catch (e: any) {
        if (seq === reqSeqRef.current) {
          const msg = String(e?.message || translate('加载失败，请稍后重试'));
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
    [
      loadBadgesSection,
      loadExpSection,
      loadLedgerSection,
      loadPrivacySection,
      loadSummaryStrip,
      p48Token,
      showToast,
    ],
  );

  useEffect(
    () =>
      navigation.addListener('focus', () => {
        if (!p48Token || summaryLoadedTokenRef.current !== p48Token) return;
        loadedTabsRef.current.delete('exp');
        loadedTabsRef.current.delete('ledger');
        const shouldRefresh = tab === 'exp' || tab === 'ledger';
        void loadTabData(tab, shouldRefresh);
      }),
    [navigation, loadTabData, p48Token, tab],
  );

  useEffect(() => {
    if (!p48Token) return;
    const task = runWhenIdle(() => {
      void loadTabData(tab, false);
    });
    return () => task.cancel();
  }, [loadTabData, p48Token, tab]);

  const handleLoadMoreExp = useCallback(async () => {
    if (!expNext || expLoadingMore) return;
    const seq = reqSeqRef.current;
    const moreSeq = ++loadMoreSeqRef.current.exp;
    const startEpoch = tokenEpochRef.current;
    setExpLoadingMore(true);
    try {
      const res = await pocketApi.getUserExpLog(expNext, PAGE_SIZE);
      if (
        tokenEpochRef.current !== startEpoch ||
        moreSeq !== loadMoreSeqRef.current.exp ||
        seq !== reqSeqRef.current
      ) {
        return;
      }
      const parsed = parseExpLogPayload(res, expNext, PAGE_SIZE);
      setExpNext(parsed.nextCursor);
      setExpLogs((prev) => {
        const seen = new Set(prev.map((e) => e.id));
        return [...prev, ...parsed.entries.filter((e) => !seen.has(e.id))];
      });
    } catch (e: any) {
      if (
        tokenEpochRef.current === startEpoch &&
        moreSeq === loadMoreSeqRef.current.exp &&
        seq === reqSeqRef.current
      ) {
        showToast(e?.message || translate('加载更多失败'), 'error');
      }
    } finally {
      if (tokenEpochRef.current === startEpoch && moreSeq === loadMoreSeqRef.current.exp) {
        setExpLoadingMore(false);
      }
    }
  }, [expLoadingMore, expNext, showToast]);

  const handleLoadMoreMoney = useCallback(async () => {
    if (!moneyNext || moneyLoadingMore) return;
    const seq = reqSeqRef.current;
    const moreSeq = ++loadMoreSeqRef.current.money;
    const startEpoch = tokenEpochRef.current;
    setMoneyLoadingMore(true);
    try {
      await loadMoneyLogs(moneyNext, true, seq);
    } catch (e: any) {
      if (
        tokenEpochRef.current === startEpoch &&
        moreSeq === loadMoreSeqRef.current.money &&
        seq === reqSeqRef.current
      ) {
        showToast(e?.message || translate('加载更多失败'), 'error');
      }
    } finally {
      if (tokenEpochRef.current === startEpoch && moreSeq === loadMoreSeqRef.current.money) {
        setMoneyLoadingMore(false);
      }
    }
  }, [loadMoneyLogs, moneyLoadingMore, moneyNext, showToast]);

  const handleLoadMoreSupport = useCallback(async () => {
    if (!supportNext || supportLoadingMore) return;
    const seq = reqSeqRef.current;
    const moreSeq = ++loadMoreSeqRef.current.support;
    const startEpoch = tokenEpochRef.current;
    setSupportLoadingMore(true);
    try {
      await loadSupportLogs(supportNext, true, seq);
    } catch (e: any) {
      if (
        tokenEpochRef.current === startEpoch &&
        moreSeq === loadMoreSeqRef.current.support &&
        seq === reqSeqRef.current
      ) {
        showToast(e?.message || translate('加载更多失败'), 'error');
      }
    } finally {
      if (tokenEpochRef.current === startEpoch && moreSeq === loadMoreSeqRef.current.support) {
        setSupportLoadingMore(false);
      }
    }
  }, [loadSupportLogs, showToast, supportLoadingMore, supportNext]);

  const handleToggleBadgeShow = useCallback(
    async (badge: BadgeEntry) => {
      if (!badge.unlocked || savingBadgeId) return;
      const reqToken = useSettingsStore.getState().settings.p48Token;
      if (!reqToken) return;
      const startEpoch = tokenEpochRef.current;
      const seq = reqSeqRef.current;
      setSavingBadgeId(badge.id);
      try {
        if (badge.isShown) {
          await pocketApi.hideUserBadge(badge.id);
          if (
            tokenEpochRef.current !== startEpoch ||
            useSettingsStore.getState().settings.p48Token !== reqToken
          ) {
            return;
          }
          showToast(translate('已取消徽章展示'), 'success');
        } else {
          await pocketApi.showUserBadge(badge.id);
          if (
            tokenEpochRef.current !== startEpoch ||
            useSettingsStore.getState().settings.p48Token !== reqToken
          ) {
            return;
          }
          showToast(translate('已设为展示徽章'), 'success');
        }
        await loadBadgesSection(seq);
      } catch (e: any) {
        if (
          tokenEpochRef.current === startEpoch &&
          useSettingsStore.getState().settings.p48Token === reqToken
        ) {
          showToast(e?.message || translate('更新徽章展示失败'), 'error');
        }
      } finally {
        if (tokenEpochRef.current === startEpoch) {
          setSavingBadgeId(null);
        }
      }
    },
    [loadBadgesSection, savingBadgeId, showToast],
  );

  const handleTogglePrivacy = useCallback(
    async (entry: PrivacyEntry, nextValue: boolean) => {
      if (savingPrivacyType) return;
      const reqToken = useSettingsStore.getState().settings.p48Token;
      if (!reqToken) return;
      const startEpoch = tokenEpochRef.current;
      setSavingPrivacyType(entry.type);
      setPrivacyList((prev) =>
        prev.map((item) => (item.type === entry.type ? { ...item, value: nextValue } : item)),
      );
      try {
        await pocketApi.setPrivacy(entry.type, nextValue);
        if (
          tokenEpochRef.current !== startEpoch ||
          useSettingsStore.getState().settings.p48Token !== reqToken
        ) {
          return;
        }
        showToast(translate('隐私设置已更新'), 'success');
      } catch (e: any) {
        if (
          tokenEpochRef.current === startEpoch &&
          useSettingsStore.getState().settings.p48Token === reqToken
        ) {
          setPrivacyList((prev) =>
            prev.map((item) => (item.type === entry.type ? { ...item, value: entry.value } : item)),
          );
          showToast(e?.message || translate('更新隐私设置失败'), 'error');
        }
      } finally {
        if (tokenEpochRef.current === startEpoch) {
          setSavingPrivacyType(null);
        }
      }
    },
    [savingPrivacyType, showToast],
  );

  const handleToggleAutoArea48 = useCallback(
    async (next: boolean) => {
      const prev = Boolean(
        useSettingsStore.getState().settings.yaya_auto_area48_experience_enabled,
      );
      setSettings({ yaya_auto_area48_experience_enabled: next });
      try {
        await saveSettings({ yaya_auto_area48_experience_enabled: next });
        showToast(t('设置已保存'));
      } catch (e: any) {
        if (
          Boolean(useSettingsStore.getState().settings.yaya_auto_area48_experience_enabled) === next
        ) {
          setSettings({ yaya_auto_area48_experience_enabled: prev });
        }
        showToast(t('保存失败：{msg}', { msg: e?.message || String(e) }), 'error');
      }
    },
    [setSettings, showToast, t],
  );

  const handleArea48Auto = useCallback(async () => {
    if (area48AutoRunning) return;
    const reqToken = useSettingsStore.getState().settings.p48Token;
    if (!reqToken) return;
    const startEpoch = tokenEpochRef.current;
    setArea48AutoRunning(true);
    setArea48AutoText(t('正在自动赞评…'));
    try {
      const result = await runArea48ExperienceAutomation({
        maxPosts: 1,
        onProgress: (progress) => {
          if (
            tokenEpochRef.current !== startEpoch ||
            useSettingsStore.getState().settings.p48Token !== reqToken
          ) {
            return;
          }
          if (progress.phase === 'post') {
            setArea48AutoText(
              t('正在处理第 {index}/{total} 帖…', {
                index: progress.index,
                total: progress.total,
              }),
            );
          }
        },
      });
      if (
        tokenEpochRef.current !== startEpoch ||
        useSettingsStore.getState().settings.p48Token !== reqToken
      ) {
        return;
      }
      if (!result.attempted) {
        setArea48AutoText(t('今天没有可处理的社区帖子'));
        showToast(t('今天没有可处理的社区帖子'), 'info');
      } else {
        if (result.items.length) {
          const runRecord: Area48LastRun = { at: Date.now(), items: result.items };
          area48LastRunByToken.set(reqToken, runRecord);
          setArea48LastRun({ token: reqToken, run: runRecord });
        }
        const text = t('已处理 {n} 帖：点赞 {likes} · 评论 {comments}', {
          n: result.attempted,
          likes: result.likes,
          comments: result.comments,
        });
        const failDetail = result.lastError ? `（${result.lastError}）` : '';
        const failNote = result.failures
          ? `，${t('失败 {n}', { n: result.failures })}${failDetail}`
          : '';
        setArea48AutoText(text + failNote);
        showToast(text + failNote, result.failures ? 'info' : 'success');
        void loadExpSection(reqSeqRef.current, startEpoch).catch(() => {});
        void loadSummaryStrip(reqSeqRef.current, reqToken, startEpoch).catch(() => {});
        if (expRefreshTimerRef.current) clearTimeout(expRefreshTimerRef.current);
        expRefreshTimerRef.current = setTimeout(() => {
          expRefreshTimerRef.current = null;
          if (
            tokenEpochRef.current !== startEpoch ||
            useSettingsStore.getState().settings.p48Token !== reqToken
          ) {
            return;
          }
          void loadExpSection(reqSeqRef.current, startEpoch).catch(() => {});
          void loadSummaryStrip(reqSeqRef.current, reqToken, startEpoch).catch(() => {});
        }, 1800);
      }
    } catch (e: any) {
      if (
        tokenEpochRef.current === startEpoch &&
        useSettingsStore.getState().settings.p48Token === reqToken
      ) {
        const text = e?.message || t('自动赞评失败');
        setArea48AutoText(text);
        showToast(text, 'error');
      }
    } finally {
      if (tokenEpochRef.current === startEpoch) {
        setArea48AutoRunning(false);
      }
    }
  }, [area48AutoRunning, loadExpSection, loadSummaryStrip, showToast, t]);

  const tabOptions = useMemo(
    () => [
      { key: 'exp' as const, label: t('成长') },
      { key: 'ledger' as const, label: t('流水') },
      { key: 'badges' as const, label: t('徽章') },
      { key: 'privacy' as const, label: t('隐私') },
    ],
    [t],
  );

  const ledgerOptions = useMemo(
    () => [
      { key: 'support' as const, label: t('鸡翅流水') },
      { key: 'money' as const, label: t('鸡腿明细') },
    ],
    [t],
  );

  const badgeFilterOptions = useMemo(
    () => [
      {
        key: 'level' as const,
        label: `${t('等级徽章')} (${badgeWall?.levelBadges.length ?? 0})`,
      },
      {
        key: 'unlocked' as const,
        label: `${t('已解锁')} (${badgeWall?.unlockedCount ?? 0})`,
      },
      {
        key: 'achievement' as const,
        label: `${t('成就徽章')} (${badgeWall?.achievementBadges.length ?? 0})`,
      },
    ],
    [
      badgeWall?.achievementBadges.length,
      badgeWall?.levelBadges.length,
      badgeWall?.unlockedCount,
      t,
    ],
  );

  const visibleBadges = useMemo(() => {
    if (!badgeWall) return [];
    if (badgeFilter === 'unlocked') return badgeWall.allBadges.filter((b) => b.unlocked);
    if (badgeFilter === 'level') return badgeWall.levelBadges;
    return badgeWall.achievementBadges.slice(0, achVisibleCount);
  }, [achVisibleCount, badgeFilter, badgeWall]);

  const hasMoreAchBadges =
    badgeFilter === 'achievement' &&
    Boolean(badgeWall && badgeWall.achievementBadges.length > achVisibleCount);

  const activeLogs = ledgerKind === 'money' ? moneyLogs : supportLogs;
  const activeHasMore = ledgerKind === 'money' ? Boolean(moneyNext) : Boolean(supportNext);
  const activeLoadingMore = ledgerKind === 'money' ? moneyLoadingMore : supportLoadingMore;

  return (
    <View style={[styles.container, { backgroundColor: getPageBackground() }]}>
      <ScreenHeader
        floating
        title={t('成长与资产中心')}
        right={
          p48Token ? (
            <HeaderAction
              icon="refresh"
              label={t('刷新')}
              onPress={() => {
                hapticSelection();
                void loadTabData(tab, true);
              }}
              loading={refreshing || loading}
            />
          ) : undefined
        }
      />

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[styles.scrollContent, { paddingTop: headerOffset + 8 }]}
        refreshControl={
          <AppRefreshControl
            refreshing={refreshing}
            progressViewOffset={headerOffset}
            onRefresh={() => void loadTabData(tab, true)}
          />
        }
      >
        {!p48Token ? (
          <GlassSurface radius={22} role="card" frostedOnly style={styles.loginCard}>
            <MaterialCommunityIcons name="account-lock-outline" size={38} color={palette.tint} />
            <Text style={[styles.loginTitle, { color: palette.label }]}>
              {t('登录后查看成长与资产')}
            </Text>
            <Text style={[styles.loginHint, { color: palette.labelSecondary }]}>
              {t('可查看成长等级任务、鸡腿与鸡翅流水、徽章墙及官方隐私开关')}
            </Text>
            <Button
              title={t('前往登录')}
              onPress={() => navigation.navigate('LoginScreen')}
              style={styles.loginBtn}
            />
          </GlassSurface>
        ) : (
          <>
            <View style={styles.summaryRow}>
              <GlassSurface radius={18} role="card" frostedOnly style={styles.summaryTile}>
                <Text
                  style={[styles.summaryLabel, { color: palette.labelSecondary }]}
                  numberOfLines={1}
                >
                  {t('口袋等级')}
                </Text>
                {expState ? (
                  <SlidingNumber
                    prefix="Lv."
                    value={expState.level}
                    style={[styles.summaryVal, { color: palette.tint }]}
                  />
                ) : (
                  <Text style={[styles.summaryVal, { color: palette.tint }]} numberOfLines={1}>
                    --
                  </Text>
                )}
              </GlassSurface>
              <GlassSurface radius={18} role="card" frostedOnly style={styles.summaryTile}>
                <Text
                  style={[styles.summaryLabel, { color: palette.labelSecondary }]}
                  numberOfLines={1}
                >
                  {t('鸡腿余额')}
                </Text>
                {moneyBalance ? (
                  <SlidingNumber
                    value={moneyBalance.total}
                    style={[styles.summaryVal, { color: palette.label }]}
                  />
                ) : (
                  <Text style={[styles.summaryVal, { color: palette.label }]} numberOfLines={1}>
                    --
                  </Text>
                )}
                <Pressable
                  onPress={() => {
                    hapticSelection();
                    navigation.navigate('RechargeScreen');
                  }}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={t('去充值')}
                  style={[styles.rechargePill, { backgroundColor: palette.tintSoft }]}
                >
                  <Text style={[styles.rechargePillText, { color: palette.tint }]}>
                    {t('去充值')}
                  </Text>
                </Pressable>
              </GlassSurface>
              <GlassSurface radius={18} role="card" frostedOnly style={styles.summaryTile}>
                <Text
                  style={[styles.summaryLabel, { color: palette.labelSecondary }]}
                  numberOfLines={1}
                >
                  {t('鸡翅')}
                </Text>
                {supportBalance !== null ? (
                  <SlidingNumber
                    value={supportBalance}
                    style={[styles.summaryVal, { color: palette.label }]}
                  />
                ) : (
                  <Text style={[styles.summaryVal, { color: palette.label }]} numberOfLines={1}>
                    --
                  </Text>
                )}
              </GlassSurface>
            </View>

            <GlassSegmented
              options={tabOptions}
              value={tab}
              onChange={(nextTab) => {
                setTab(nextTab);
                scrollRef.current?.scrollTo({ y: 0, animated: false });
              }}
              height={38}
              frostedOnly
              style={styles.segmented}
            />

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
                    void loadTabData(tab, true);
                  }}
                  style={[styles.retryChip, { backgroundColor: palette.tintSoft }]}
                >
                  <Text style={[styles.retryChipText, { color: palette.tint }]}>{t('重试')}</Text>
                </Pressable>
              </GlassSurface>
            ) : null}

            {tab === 'exp' ? (
              <View style={styles.sectionStack}>
                <GlassSurface radius={22} role="card" frostedOnly style={styles.heroCard}>
                  <View style={styles.heroTopRow}>
                    <View style={[styles.levelBadge, { backgroundColor: palette.tintSoft }]}>
                      <Text style={[styles.levelBadgeText, { color: palette.tint }]}>
                        Lv.{expState?.level ?? 0}
                      </Text>
                    </View>
                    <View style={styles.heroStatWrap}>
                      <Text style={[styles.heroLabel, { color: palette.labelSecondary }]}>
                        {t('当前经验值')}
                      </Text>
                      <SlidingNumber
                        value={expState?.exp ?? 0}
                        style={[styles.heroValue, { color: palette.label }]}
                      />
                    </View>
                    <SlidingNumber
                      value={expState?.progressPercent ?? 0}
                      suffix="%"
                      style={[styles.heroPct, { color: palette.tint }]}
                    />
                  </View>

                  <View style={[styles.progressTrack, { backgroundColor: palette.fill2 }]}>
                    <View
                      style={[
                        styles.progressFill,
                        {
                          backgroundColor: palette.tint,
                          width: `${expState?.progressPercent ?? 0}%`,
                        },
                      ]}
                    />
                  </View>

                  <View style={styles.progressMetaRow}>
                    <Text style={[styles.metaSmall, { color: palette.labelSecondary }]}>
                      {expState?.isMaxLevel
                        ? t('已达当前最高等级')
                        : t('还差 {n} 升级 Lv.{lv}', {
                            n: expState?.remainingExp ?? 0,
                            lv: (expState?.level ?? 0) + 1,
                          })}
                    </Text>
                    <Text style={[styles.metaSmall, { color: palette.labelSecondary }]}>
                      {t('下一等级目标')} {expState?.nextLevelTarget ?? 0}
                    </Text>
                  </View>
                </GlassSurface>

                <SectionTitle title={t('经验获取记录')} />
                {expLogs.length ? (
                  <FadeInView duration={160} distance={4} style={styles.sectionStack}>
                    <GlassSurface radius={22} role="card" frostedOnly style={styles.groupCard}>
                      {expLogs.map((entry, idx) => (
                        <View
                          key={entry.id}
                          style={[
                            styles.ledgerRow,
                            idx > 0 && {
                              borderTopWidth: StyleSheet.hairlineWidth,
                              borderTopColor: palette.separator,
                            },
                          ]}
                        >
                          <View style={styles.ledgerMain}>
                            <Text
                              numberOfLines={1}
                              style={[styles.ledgerTitle, { color: palette.label }]}
                            >
                              {entry.sourceName}
                            </Text>
                            {entry.timeText ? (
                              <Text style={[styles.ledgerTime, { color: palette.labelSecondary }]}>
                                {entry.timeText}
                              </Text>
                            ) : null}
                          </View>
                          <Text style={[styles.ledgerDelta, { color: palette.success }]}>
                            +{entry.addExp} EXP
                          </Text>
                        </View>
                      ))}
                    </GlassSurface>
                    {expNext ? (
                      <Button
                        title={expLoadingMore ? t('加载中…') : t('加载更多')}
                        variant="tinted"
                        loading={expLoadingMore}
                        onPress={() => void handleLoadMoreExp()}
                      />
                    ) : null}
                  </FadeInView>
                ) : !loading ? (
                  <EmptyState
                    icon="chart-timeline-variant"
                    title={t('暂无经验记录')}
                    style={styles.emptyBox}
                  />
                ) : null}

                {expState?.rules.length ? (
                  <>
                    <SectionTitle title={t('成长获取方式')} />
                    <GlassSurface radius={22} role="card" frostedOnly style={styles.groupCard}>
                      {expState.rules.map((rule, idx) => (
                        <View
                          key={rule.id}
                          style={[
                            styles.taskRow,
                            idx > 0 && {
                              borderTopWidth: StyleSheet.hairlineWidth,
                              borderTopColor: palette.separator,
                            },
                          ]}
                        >
                          <Text style={[styles.taskTitle, { color: palette.label }]}>
                            {rule.title}
                          </Text>
                          {rule.reward ? (
                            <View style={[styles.taskPill, { backgroundColor: palette.tintSoft }]}>
                              <Text style={[styles.taskPillText, { color: palette.tint }]}>
                                {rule.reward}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      ))}
                    </GlassSurface>
                  </>
                ) : null}

                <SectionTitle title={t('经验任务助手')} />
                <GlassSurface radius={22} role="card" frostedOnly style={styles.autoCard}>
                  <View style={styles.autoToggleRow}>
                    <View style={styles.autoToggleText}>
                      <Text style={[styles.autoTitle, { color: palette.label }]}>
                        {t('自动赞评')}
                      </Text>
                      <Text style={[styles.autoNote, { color: palette.labelSecondary }]}>
                        {autoArea48Enabled
                          ? t('上次运行：{date}', {
                              date: autoArea48LastDate || t('尚未执行'),
                            })
                          : t('启动时自动为社区最新帖子点赞与评论，每天一次')}
                      </Text>
                    </View>
                    <GlassToggle
                      value={autoArea48Enabled}
                      onValueChange={(next) => void handleToggleAutoArea48(next)}
                      accessibilityLabel={t('自动赞评')}
                    />
                  </View>
                  <View style={[styles.autoDivider, { backgroundColor: palette.separator }]} />
                  <Text style={[styles.autoNote, { color: palette.labelSecondary }]}>
                    {area48AutoText || t('一次最多处理 1 条新帖，操作间隔约 1.2 秒')}
                  </Text>
                  <Button
                    title={area48AutoRunning ? t('正在自动赞评…') : t('一键赞评')}
                    variant="tinted"
                    loading={area48AutoRunning}
                    onPress={() => void handleArea48Auto()}
                  />
                  <Button
                    title={t('清理房间转发消息')}
                    variant="tinted"
                    onPress={() => setShareCleanupOpen(true)}
                  />
                  {area48LastRun &&
                  area48LastRun.token === p48Token &&
                  area48LastRun.run.items.length ? (
                    <View style={styles.lastRunBox}>
                      {area48LastRun.run.items.map((item) => (
                        <Text
                          key={item.postId}
                          style={[styles.autoNote, { color: palette.labelSecondary }]}
                        >
                          {t('上次操作：{postId} · 评论「{text}」', {
                            postId: item.postId,
                            text: item.commentText,
                          })}
                        </Text>
                      ))}
                    </View>
                  ) : null}
                </GlassSurface>
              </View>
            ) : null}

            {tab === 'ledger' ? (
              <View style={styles.sectionStack}>
                <GlassSegmented
                  options={ledgerOptions}
                  value={ledgerKind}
                  onChange={setLedgerKind}
                  height={34}
                  frostedOnly
                />

                {ledgerKind === 'money' && moneyBalance ? (
                  <View style={styles.moneyBreakdownRow}>
                    <Text style={[styles.metaSmall, { color: palette.labelSecondary }]}>
                      {t('充值鸡腿')} {moneyBalance.pay}
                    </Text>
                    <Text style={[styles.metaSmall, { color: palette.labelSecondary }]}>
                      {t('赠送鸡腿')} {moneyBalance.free}
                    </Text>
                  </View>
                ) : null}

                {activeLogs.length ? (
                  <FadeInView duration={160} distance={4}>
                    <GlassSurface radius={22} role="card" frostedOnly style={styles.groupCard}>
                      {activeLogs.map((entry, idx) => (
                        <View
                          key={entry.id}
                          style={[
                            styles.ledgerRow,
                            idx > 0 && {
                              borderTopWidth: StyleSheet.hairlineWidth,
                              borderTopColor: palette.separator,
                            },
                          ]}
                        >
                          <View style={styles.ledgerMain}>
                            <View style={styles.ledgerTitleRow}>
                              <Text
                                numberOfLines={1}
                                style={[styles.ledgerTitle, { color: palette.label }]}
                              >
                                {entry.title}
                              </Text>
                              {entry.tag ? (
                                <View
                                  style={[styles.ledgerTag, { backgroundColor: palette.fill2 }]}
                                >
                                  <Text
                                    style={[
                                      styles.ledgerTagText,
                                      { color: palette.labelSecondary },
                                    ]}
                                  >
                                    {entry.tag}
                                  </Text>
                                </View>
                              ) : null}
                            </View>
                            {entry.timeText ? (
                              <Text style={[styles.ledgerTime, { color: palette.labelSecondary }]}>
                                {entry.timeText}
                              </Text>
                            ) : null}
                          </View>
                          <Text
                            style={[
                              styles.ledgerDelta,
                              {
                                color: entry.delta >= 0 ? palette.success : palette.tint,
                              },
                            ]}
                          >
                            {entry.deltaText}
                          </Text>
                        </View>
                      ))}
                    </GlassSurface>
                  </FadeInView>
                ) : !loading ? (
                  <EmptyState icon="receipt" title={t('暂无账单记录')} style={styles.emptyBox} />
                ) : null}

                {activeHasMore ? (
                  <Button
                    title={activeLoadingMore ? t('加载中…') : t('加载更多')}
                    variant="tinted"
                    loading={activeLoadingMore}
                    onPress={() =>
                      void (ledgerKind === 'money'
                        ? handleLoadMoreMoney()
                        : handleLoadMoreSupport())
                    }
                  />
                ) : null}
              </View>
            ) : null}

            {tab === 'badges' ? (
              <View style={styles.sectionStack}>
                <GlassSurface radius={18} role="card" frostedOnly style={styles.balanceBanner}>
                  <Text style={[styles.balanceLabel, { color: palette.labelSecondary }]}>
                    {t('已解锁徽章')}
                  </Text>
                  <Text style={[styles.balanceValue, { color: palette.tint }]}>
                    {badgeWall?.unlockedCount ?? 0} / {badgeWall?.totalCount ?? 0}
                  </Text>
                </GlassSurface>

                <GlassSegmented
                  options={badgeFilterOptions}
                  value={badgeFilter}
                  onChange={(next) => {
                    setBadgeFilter(next);
                    if (next === 'achievement') setAchVisibleCount(ACH_PAGE_STEP);
                  }}
                  height={34}
                  labelFontSize={12}
                  frostedOnly
                />

                {selectedBadge ? (
                  <GlassSurface radius={20} role="card" frostedOnly style={styles.badgeDetail}>
                    <View style={styles.badgeDetailRow}>
                      {selectedBadge.imageUrl ? (
                        <NetworkImage
                          source={{ uri: selectedBadge.imageUrl }}
                          style={styles.badgeDetailImg}
                          resizeMode="contain"
                        />
                      ) : (
                        <MaterialCommunityIcons
                          name="medal-outline"
                          size={44}
                          color={palette.tint}
                        />
                      )}
                      <View style={styles.badgeDetailText}>
                        <View style={styles.badgeTitleRow}>
                          <Text style={[styles.badgeDetailName, { color: palette.label }]}>
                            {selectedBadge.name}
                          </Text>
                          <View
                            style={[
                              styles.badgeStatusPill,
                              {
                                backgroundColor: selectedBadge.isShown
                                  ? palette.tintSoft
                                  : selectedBadge.unlocked
                                    ? palette.successSoft
                                    : palette.fill2,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.badgeStatusText,
                                {
                                  color: selectedBadge.isShown
                                    ? palette.tint
                                    : selectedBadge.unlocked
                                      ? palette.success
                                      : palette.labelSecondary,
                                },
                              ]}
                            >
                              {selectedBadge.isShown
                                ? t('展示中')
                                : selectedBadge.unlocked
                                  ? t('已解锁')
                                  : t('未解锁')}
                            </Text>
                          </View>
                        </View>
                        {selectedBadge.description ? (
                          <Text style={[styles.badgeDetailSub, { color: palette.labelSecondary }]}>
                            {selectedBadge.description}
                          </Text>
                        ) : null}
                        {selectedBadge.condition ? (
                          <Text style={[styles.badgeDetailCond, { color: palette.labelSecondary }]}>
                            {t('获取条件')}：{selectedBadge.condition}
                          </Text>
                        ) : null}
                        {selectedBadge.unlockedAtText ? (
                          <Text style={[styles.badgeDetailCond, { color: palette.labelSecondary }]}>
                            {t('解锁时间')}：{selectedBadge.unlockedAtText}
                          </Text>
                        ) : null}
                      </View>
                    </View>
                    {selectedBadge.unlocked ? (
                      <Button
                        title={selectedBadge.isShown ? t('取消展示') : t('设为展示')}
                        variant={selectedBadge.isShown ? 'tinted' : 'filled'}
                        size="sm"
                        loading={savingBadgeId === selectedBadge.id}
                        disabled={savingBadgeId !== null}
                        onPress={() => void handleToggleBadgeShow(selectedBadge)}
                        style={styles.badgeActionBtn}
                      />
                    ) : null}
                  </GlassSurface>
                ) : null}

                {visibleBadges.length ? (
                  <FadeInView duration={160} distance={4} style={styles.sectionStack}>
                    <View style={styles.badgeGrid}>
                      {visibleBadges.map((badge) => {
                        const active = selectedBadge?.id === badge.id;
                        return (
                          <Pressable
                            key={badge.id}
                            onPress={() => {
                              hapticSelection();
                              setSelectedBadge(badge);
                            }}
                            style={styles.badgeCellWrap}
                          >
                            <GlassSurface
                              radius={18}
                              role="card"
                              frostedOnly
                              style={[
                                styles.badgeCell,
                                active && {
                                  borderColor: palette.tint,
                                  borderWidth: 1.5,
                                },
                              ]}
                            >
                              {badge.isShown ? (
                                <View
                                  style={[styles.shownDot, { backgroundColor: palette.tint }]}
                                />
                              ) : null}
                              <View style={!badge.unlocked ? styles.badgeLocked : undefined}>
                                {badge.imageUrl ? (
                                  <NetworkImage
                                    source={{ uri: badge.imageUrl }}
                                    style={styles.badgeImg}
                                    resizeMode="contain"
                                  />
                                ) : (
                                  <MaterialCommunityIcons
                                    name="medal-outline"
                                    size={34}
                                    color={palette.labelTertiary}
                                  />
                                )}
                              </View>
                              <Text
                                numberOfLines={1}
                                style={[styles.badgeName, { color: palette.label }]}
                              >
                                {badge.name}
                              </Text>
                            </GlassSurface>
                          </Pressable>
                        );
                      })}
                    </View>
                    {hasMoreAchBadges ? (
                      <Button
                        title={t('展开更多徽章')}
                        variant="tinted"
                        onPress={() => setAchVisibleCount((c) => c + ACH_PAGE_STEP)}
                      />
                    ) : null}
                  </FadeInView>
                ) : !loading ? (
                  <EmptyState
                    icon="medal-outline"
                    title={t('暂无徽章数据')}
                    style={styles.emptyBox}
                  />
                ) : null}
              </View>
            ) : null}

            {tab === 'privacy' ? (
              <View style={styles.sectionStack}>
                <SectionTitle title={t('官方账号隐私开关')} />
                {privacyList.length ? (
                  <FadeInView duration={160} distance={4}>
                    <GlassSurface radius={22} role="card" frostedOnly style={styles.groupCard}>
                      {privacyList.map((item, idx) => (
                        <View
                          key={item.type || String(idx)}
                          style={[
                            styles.privacyRow,
                            idx > 0 && {
                              borderTopWidth: StyleSheet.hairlineWidth,
                              borderTopColor: palette.separator,
                            },
                          ]}
                        >
                          <View style={styles.privacyBody}>
                            <Text style={[styles.privacyName, { color: palette.label }]}>
                              {item.name}
                            </Text>
                            <Text style={[styles.privacySub, { color: palette.labelSecondary }]}>
                              {item.value ? t('已开启') : t('已关闭')}
                            </Text>
                          </View>
                          <GlassToggle
                            value={item.value}
                            disabled={savingPrivacyType !== null}
                            onValueChange={(next) => void handleTogglePrivacy(item, next)}
                            accessibilityLabel={item.name}
                          />
                        </View>
                      ))}
                    </GlassSurface>
                  </FadeInView>
                ) : !loading ? (
                  <EmptyState
                    icon="shield-account-outline"
                    title={t('暂无可配置的隐私项')}
                    style={styles.emptyBox}
                  />
                ) : null}
              </View>
            ) : null}
          </>
        )}

        <ListBottomSpacer base={28} hasDock={false} />
      </ScrollView>

      {shareCleanupOpen ? (
        <RoomShareCleanupModal visible onClose={() => setShareCleanupOpen(false)} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scrollContent: { paddingHorizontal: spacing.md, paddingTop: 8 },
  summaryRow: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  summaryTile: {
    flex: 1,
    minHeight: 64,
    paddingHorizontal: 10,
    paddingVertical: 11,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  summaryLabel: { fontSize: 11, fontWeight: '600', fontFamily: fontFamily.system },
  summaryVal: {
    fontSize: 17,
    fontWeight: '800',
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  rechargePill: {
    marginTop: 2,
    paddingHorizontal: 9,
    paddingVertical: 2.5,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  rechargePillText: {
    fontSize: 10.5,
    fontWeight: '700',
    fontFamily: fontFamily.system,
  },
  segmented: { marginBottom: 14 },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 12,
  },
  errorText: { flex: 1, fontSize: 12, lineHeight: 17, fontFamily: fontFamily.system },
  retryChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  retryChipText: { fontSize: 12, fontWeight: '700', fontFamily: fontFamily.system },
  sectionStack: { gap: 12 },
  loginCard: {
    padding: 24,
    alignItems: 'center',
    gap: 10,
    marginTop: 12,
  },
  loginTitle: { fontSize: 17, fontWeight: '700', fontFamily: fontFamily.system },
  loginHint: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    fontFamily: fontFamily.system,
  },
  loginBtn: { marginTop: 6, minWidth: 160 },
  heroCard: { padding: 18, gap: 12 },
  heroTopRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  levelBadge: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  levelBadgeText: {
    fontSize: 18,
    fontWeight: '800',
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  heroStatWrap: { flex: 1 },
  heroLabel: { fontSize: 12, fontFamily: fontFamily.system },
  heroValue: {
    fontSize: 22,
    fontWeight: '800',
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  heroPct: {
    fontSize: 15,
    fontWeight: '800',
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  progressTrack: {
    height: 8,
    borderRadius: 4,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  progressFill: { height: 8, borderRadius: 4, borderCurve: 'continuous' },
  progressMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  metaSmall: {
    flexShrink: 1,
    fontSize: 12,
    fontWeight: '600',
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  groupCard: { overflow: 'hidden' },
  taskRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  taskTitle: { fontSize: 14, fontWeight: '600', fontFamily: fontFamily.system, flex: 1 },
  taskPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  taskPillText: {
    fontSize: 11,
    fontWeight: '700',
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  balanceBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  moneyBreakdownRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 6,
    gap: 8,
  },
  balanceLabel: { fontSize: 13, fontWeight: '600', fontFamily: fontFamily.system },
  balanceValue: {
    fontSize: 18,
    fontWeight: '800',
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  ledgerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  ledgerMain: { flex: 1, gap: 3 },
  ledgerTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  ledgerTitle: { fontSize: 14, fontWeight: '600', fontFamily: fontFamily.system, flexShrink: 1 },
  ledgerTag: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  ledgerTagText: { fontSize: 10, fontWeight: '600', fontFamily: fontFamily.system },
  ledgerTime: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  ledgerDelta: {
    fontSize: 14,
    fontWeight: '700',
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  badgeDetail: { padding: 14, gap: 10 },
  badgeDetailRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  badgeDetailImg: { width: 52, height: 52 },
  badgeDetailText: { flex: 1, gap: 3 },
  badgeTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  badgeDetailName: {
    fontSize: 15,
    fontWeight: '700',
    fontFamily: fontFamily.system,
    flexShrink: 1,
  },
  badgeStatusPill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  badgeStatusText: { fontSize: 10.5, fontWeight: '700', fontFamily: fontFamily.system },
  badgeDetailSub: { fontSize: 12, lineHeight: 17, fontFamily: fontFamily.system },
  badgeDetailCond: { fontSize: 11, lineHeight: 16, fontFamily: fontFamily.system },
  badgeActionBtn: { alignSelf: 'flex-start' },
  badgeGrid: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -5 },
  badgeCellWrap: { width: '33.3333%', padding: 5 },
  badgeCell: {
    paddingVertical: 12,
    paddingHorizontal: 8,
    alignItems: 'center',
    gap: 6,
  },
  shownDot: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 7,
    height: 7,
    borderRadius: 3.5,
    borderCurve: 'continuous',
  },
  badgeLocked: { opacity: 0.42 },
  badgeImg: { width: 44, height: 44 },
  badgeName: {
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
    fontFamily: fontFamily.system,
  },
  privacyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 12,
  },
  privacyBody: { flex: 1, gap: 2 },
  privacyName: { fontSize: 15, fontWeight: '600', fontFamily: fontFamily.system },
  privacySub: { fontSize: 12, fontFamily: fontFamily.system },
  autoCard: { padding: 14, gap: 10 },
  autoToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  autoToggleText: { flex: 1, gap: 2 },
  autoDivider: { height: StyleSheet.hairlineWidth },
  autoTitle: { fontSize: 14, fontWeight: '600', fontFamily: fontFamily.system },
  autoNote: { fontSize: 12, lineHeight: 17, fontFamily: fontFamily.system },
  lastRunBox: { gap: 2 },
  emptyBox: { paddingVertical: 32 },
});

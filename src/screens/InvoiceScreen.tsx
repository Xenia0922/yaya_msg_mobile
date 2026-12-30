import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { runWhenIdle } from '../utils/idle';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Clipboard from '@react-native-clipboard/clipboard';
import { useNavigation } from '@react-navigation/native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { showDialog } from '../components/AppDialog';
import { AppRefreshControl } from '../components/AppRefreshControl';
import { useSettingsStore, useUiStore } from '../store';
import ScreenHeader from '../components/ScreenHeader';
import { HeaderAction } from '../components/HeaderAction';
import { Button } from '../components/Button';
import { SearchBar } from '../components/SearchBar';
import { Skeleton } from '../components/Skeleton';
import { PerfFlatList } from '../components/PerfFlatList';
import { ScalePressable, SpringDisclosure } from '../components/Motion';
import { EmptyState, ErrorState } from '../components/StateViews';
import pocketApi from '../api/pocket48';
import { errorMessage, unwrapList } from '../utils/data';
import {
  canSelectInvoiceOrder,
  extractNextInvoiceCursor,
  formatInvoiceCents,
  formatInvoiceCompanyName,
  formatInvoiceMonthLabel,
  getCurrentYearMonth,
  getInvoiceHistoryMonths,
  normalizeInvoiceRecords,
  orderCompanyKey,
  parseInvoiceFeeCents,
  resolveInvoiceOrderConfig,
  resolveOrderInvoiceStatus,
  resolveRecordCompanyName,
  shiftInvoiceYearMonth,
  sumSelectedInvoiceCents,
  validateInvoiceOrderSelection,
  type InvoiceCompanyConfig,
  type InvoiceRecord,
} from '../utils/invoice';
import { usePalette, radiiAlias, fontFamily } from '../theme';
import { useI18n } from '../i18n';
import { AppleModalCard } from '../components/AppleSheet';
import { GlassSurface } from '../components/GlassSurface';
import { GlassSegmented } from '../components/GlassSegmented';
import { useDockInset } from '../hooks/useDockInset';
import { useFocusedBackHandler } from '../hooks/useFocusedBackHandler';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { hapticSelection } from '../utils/haptics';
import { IOS_KB_DONE_ID } from '../components/IosKeyboardDoneAccessory';

const SAVED_PROFILE_KEY_PREFIX = 'yaya_invoice_saved_profile_v1';
const AUTO_PAGINATE_MAX_PAGES = 50;
const AUTO_RECORD_MAX_PAGES = 10;
const HISTORY_MONTHS_COUNT = 12;
const MIN_YEAR = 2020;
const SUBMIT_REFRESH_DELAY_MS = 800;

type InvoiceStep = 'orders' | 'records' | 'form';
type OrderStatusFilter = 'all' | 'selectable' | 'pending' | 'issued';
type RecordStatusFilter = 'all' | 'pending' | 'success' | 'failed';
type MonthMode = 'recent' | 'month' | 'all';

const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BASIC_PHONE_RE = /^\+?[\d\s-]{6,20}$/;

function isInvoiceRecordsUnavailableError(e: any): boolean {
  if (!e) return false;
  if (e.status === 404 || e.apiStatus === 404) return true;
  const msg = String(e.message || e.rawMessage || e || '');
  return /\b404\b|接口暂不可用|not found/i.test(msg);
}

function hashAccountKey(raw: string): string {
  const input = String(raw || '').trim();
  if (!input) return '';
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function getScopedProfileKey(token: string): string {
  const scope = hashAccountKey(token);
  return scope ? `${SAVED_PROFILE_KEY_PREFIX}_${scope}` : '';
}

interface OrderItem {
  dataId: string;
  goodsName: string;
  summary: string;
  totalFee: string;
  tradeTime: string;
  tradeTimeLong: string;
  invoiceStatus: number;
  invoiceNo: string;
  companyId: number;
  selected: boolean;
}

function InvoiceSkeletonList() {
  return (
    <View style={styles.skeletonList}>
      {[0, 1, 2, 3].map((idx) => (
        <GlassSurface key={idx} radius={22} role="card" frostedOnly style={styles.skeletonCard}>
          <View style={styles.skeletonRow}>
            <Skeleton width={22} height={22} radius={11} />
            <View style={{ flex: 1, gap: 6 }}>
              <Skeleton width="72%" height={14} radius={7} />
              <Skeleton width="48%" height={11} radius={6} />
            </View>
            <Skeleton width={56} height={18} radius={9} />
          </View>
        </GlassSurface>
      ))}
    </View>
  );
}

function normalizeConfigs(raw: any): InvoiceCompanyConfig[] {
  const list = raw?.content ?? raw?.data ?? raw;
  if (!Array.isArray(list)) return [];
  return list
    .filter((c) => c && typeof c === 'object')
    .map((c) => ({
      companyId: Number(c.companyId || 0),
      saleName: String(c.saleName || '').trim(),
      defaultFlag: c.defaultFlag != null ? Number(c.defaultFlag) : undefined,
      maxFee: c.maxFee != null ? Number(c.maxFee) : undefined,
    }));
}

function mapRawOrders(rawList: unknown): OrderItem[] {
  const list = Array.isArray(rawList) ? rawList : [];
  const mapped: OrderItem[] = [];
  for (const item of list as any[]) {
    const dataId = String(item?.dataId || item?.id || '').trim();
    if (!dataId) continue;
    mapped.push({
      dataId,
      goodsName: String(item.goodsName || item.name || item.summary || ''),
      summary: String(item.summary || ''),
      totalFee: String(item.totalFee || item.fee || '0'),
      tradeTime: String(item.tradeTime || item.time || ''),
      tradeTimeLong: String(item.tradeTimeLong || ''),
      invoiceStatus: Number(item.invoiceStatus ?? item.status ?? 0),
      invoiceNo: String(item.invoiceNo || '').trim(),
      companyId: Number(item.companyId || 0),
      selected: false,
    });
  }
  return mapped;
}

function mergeOrderItems(prev: OrderItem[], incoming: OrderItem[]): OrderItem[] {
  const byId = new Map<string, OrderItem>();
  for (const item of prev) {
    if (!item.dataId) continue;
    byId.set(item.dataId, item);
  }
  for (const item of incoming) {
    if (!item.dataId) continue;
    const prevItem = byId.get(item.dataId);
    byId.set(
      item.dataId,
      prevItem ? { ...item, selected: prevItem.selected && canSelectInvoiceOrder(item) } : item,
    );
  }
  return Array.from(byId.values());
}

function mergeInvoiceRecords(prev: InvoiceRecord[], incoming: InvoiceRecord[]): InvoiceRecord[] {
  const byKey = new Map<string, InvoiceRecord>();
  for (const r of prev) {
    const k = r.invoiceNo || r.invoiceId;
    if (k) byKey.set(k, r);
  }
  for (const r of incoming) {
    const k = r.invoiceNo || r.invoiceId;
    if (k) byKey.set(k, r);
  }
  return Array.from(byKey.values());
}

export default function InvoiceScreen() {
  const navigation = useNavigation<any>();
  const palette = usePalette();
  const { t } = useI18n();
  const bottomInset = useDockInset(20, false, 'InvoiceScreen');
  const showToast = useUiStore((state) => state.showToast);
  const token = useSettingsStore((state) => state.settings.p48Token);
  const profileKey = useMemo(() => getScopedProfileKey(token), [token]);

  const currentYearMonth = useMemo(() => getCurrentYearMonth(), []);
  const currentYear = Number(currentYearMonth.slice(0, 4));
  const currentMonth = Number(currentYearMonth.slice(5, 7));

  const [step, setStep] = useState<InvoiceStep>('orders');
  const [statusFilter, setStatusFilter] = useState<OrderStatusFilter>('selectable');
  const [monthMode, setMonthMode] = useState<MonthMode>('recent');
  const [selectedMonth, setSelectedMonth] = useState<string>(currentYearMonth);
  const [monthPickerOpen, setMonthPickerOpen] = useState(false);
  const [pickerYear, setPickerYear] = useState<number>(currentYear);
  const [searchQuery, setSearchQuery] = useState('');
  const [orders, setOrders] = useState<OrderItem[]>([]);
  const [configs, setConfigs] = useState<InvoiceCompanyConfig[]>([]);
  const [nextTime, setNextTime] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [error, setError] = useState('');

  const [records, setRecords] = useState<InvoiceRecord[]>([]);
  const [recordsNextCursor, setRecordsNextCursor] = useState('');
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [recordsRefreshing, setRecordsRefreshing] = useState(false);
  const [recordsLoadingMore, setRecordsLoadingMore] = useState(false);
  const [recordsError, setRecordsError] = useState('');
  const [recordsApiUnavailable, setRecordsApiUnavailable] = useState(false);
  const [recordSearchQuery, setRecordSearchQuery] = useState('');
  const [recordStatusFilter, setRecordStatusFilter] = useState<RecordStatusFilter>('all');
  const [activeRecord, setActiveRecord] = useState<InvoiceRecord | null>(null);
  const lastActiveRecordRef = useRef<InvoiceRecord | null>(null);
  if (activeRecord) lastActiveRecordRef.current = activeRecord;
  const displayRecord = activeRecord ?? lastActiveRecordRef.current;

  const [buyerType, setBuyerType] = useState(0);
  const [buyerName, setBuyerName] = useState('');
  const [buyerTaxNo, setBuyerTaxNo] = useState('');
  const [buyerAddress, setBuyerAddress] = useState('');
  const [buyerPhone, setBuyerPhone] = useState('');
  const [buyerBankName, setBuyerBankName] = useState('');
  const [buyerBankAccount, setBuyerBankAccount] = useState('');
  const [notifyEmail, setNotifyEmail] = useState('');
  const [notifyMobile, setNotifyMobile] = useState('');
  const [formError, setFormError] = useState('');
  const [invalidField, setInvalidField] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const mountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const recordsSeqRef = useRef(0);
  const tokenEpochRef = useRef(0);
  const nextTimeRef = useRef('');
  const recordsCursorRef = useRef('');
  const loadingMoreRef = useRef(false);
  const recordsLoadingMoreRef = useRef(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const formKeyboardHeight = useKeyboardHeight(step === 'form');
  const buyerTaxNoRef = useRef<TextInput>(null);
  const buyerAddressRef = useRef<TextInput>(null);
  const buyerPhoneRef = useRef<TextInput>(null);
  const buyerBankNameRef = useRef<TextInput>(null);
  const buyerBankAccountRef = useRef<TextInput>(null);
  const notifyEmailRef = useRef<TextInput>(null);
  const notifyMobileRef = useRef<TextInput>(null);
  const activeQueryMonth =
    monthMode === 'recent' ? '' : monthMode === 'all' ? 'ALL' : selectedMonth;
  const activeQueryMonthRef = useRef(activeQueryMonth);
  activeQueryMonthRef.current = activeQueryMonth;

  useFocusedBackHandler(() => {
    if (activeRecord) {
      setActiveRecord(null);
      return true;
    }
    if (monthPickerOpen) {
      setMonthPickerOpen(false);
      return true;
    }
    if (step === 'form' || step === 'records') {
      setStep('orders');
      return true;
    }
    return false;
  });

  useEffect(() => {
    if (Platform.OS !== 'ios') return undefined;
    navigation.setOptions({
      gestureEnabled: !(step !== 'orders' || activeRecord || monthPickerOpen),
    });
    return () => {
      navigation.setOptions({ gestureEnabled: true });
    };
  }, [activeRecord, monthPickerOpen, navigation, step]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      fetchSeqRef.current += 1;
      recordsSeqRef.current += 1;
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
  }, []);

  const resetProfileFields = useCallback(() => {
    setBuyerType(0);
    setBuyerName('');
    setBuyerTaxNo('');
    setBuyerAddress('');
    setBuyerPhone('');
    setBuyerBankName('');
    setBuyerBankAccount('');
    setNotifyEmail('');
    setNotifyMobile('');
    setFormError('');
    setInvalidField('');
  }, []);

  // 按账号隔离加载保存的开票抬头，切账号立即清空旧数据防止泄露
  useEffect(() => {
    let active = true;
    fetchSeqRef.current += 1;
    recordsSeqRef.current += 1;
    tokenEpochRef.current += 1;
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
    loadingMoreRef.current = false;
    recordsLoadingMoreRef.current = false;
    resetProfileFields();
    setOrders([]);
    setConfigs([]);
    setRecords([]);
    setRecordsNextCursor('');
    recordsCursorRef.current = '';
    setRecordsError('');
    setRecordsApiUnavailable(false);
    setActiveRecord(null);
    lastActiveRecordRef.current = null;
    setMonthPickerOpen(false);
    setNextTime('');
    nextTimeRef.current = '';
    setError('');
    setProgressText('');
    setSearchQuery('');
    setRecordSearchQuery('');
    setStatusFilter('selectable');
    setRecordStatusFilter('all');
    setLoading(Boolean(token));
    setRefreshing(false);
    setLoadingMore(false);
    setRecordsLoading(false);
    setRecordsRefreshing(false);
    setRecordsLoadingMore(false);
    setSubmitting(false);
    setStep('orders');

    if (!profileKey) return;
    void AsyncStorage.getItem(profileKey)
      .then((raw) => {
        if (!active || !mountedRef.current || !raw) return;
        let saved: any = null;
        try {
          saved = JSON.parse(raw);
        } catch {
          void AsyncStorage.removeItem(profileKey).catch(() => {});
          return;
        }
        if (!saved || typeof saved !== 'object') {
          void AsyncStorage.removeItem(profileKey).catch(() => {});
          return;
        }
        if (saved.buyerType === 0 || saved.buyerType === 1) setBuyerType(saved.buyerType);
        if (typeof saved.buyerName === 'string') setBuyerName(saved.buyerName);
        if (typeof saved.buyerTaxNo === 'string') setBuyerTaxNo(saved.buyerTaxNo);
        if (typeof saved.buyerAddress === 'string') setBuyerAddress(saved.buyerAddress);
        if (typeof saved.buyerPhone === 'string') setBuyerPhone(saved.buyerPhone);
        if (typeof saved.buyerBankName === 'string') setBuyerBankName(saved.buyerBankName);
        if (typeof saved.buyerBankAccount === 'string') setBuyerBankAccount(saved.buyerBankAccount);
        if (typeof saved.notifyEmail === 'string') setNotifyEmail(saved.notifyEmail);
        if (typeof saved.notifyMobile === 'string') setNotifyMobile(saved.notifyMobile);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [profileKey, resetProfileFields, token]);

  const fallbackRecords = useMemo<InvoiceRecord[]>(() => {
    if (!recordsApiUnavailable) return [];
    const out: InvoiceRecord[] = [];
    const seen = new Set<string>();
    for (const o of orders) {
      const st = Number(o.invoiceStatus ?? 0);
      const hasNo = Boolean(o.invoiceNo);
      if (st !== 1 && st !== 2 && !hasNo) continue;
      const key = o.invoiceNo || o.dataId;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const isIssued = st === 2 || hasNo;
      out.push({
        invoiceId: o.dataId,
        invoiceNo: o.invoiceNo,
        buyerName: o.goodsName || o.summary || '',
        buyerTaxNo: '',
        totalFee: String(o.totalFee || '0'),
        applyTime: o.tradeTime || '',
        successTime: '',
        invoiceStatus: isIssued ? '已开票' : '申请中',
        statusKind: isIssued ? 'success' : 'pending',
        invoicePdfUrl: '',
        saleName: formatInvoiceCompanyName(o, configs, t('主体')),
        companyId: o.companyId || 0,
        notifyEmail: '',
        notifyMobile: '',
        failReason: '',
      });
    }
    return out;
  }, [configs, orders, recordsApiUnavailable, t]);

  const effectiveRecords = useMemo(
    () => (records.length > 0 ? records : fallbackRecords),
    [fallbackRecords, records],
  );

  const recordByNo = useMemo(() => {
    const map = new Map<string, InvoiceRecord>();
    for (const r of effectiveRecords) {
      if (r.invoiceNo) map.set(r.invoiceNo, r);
    }
    return map;
  }, [effectiveRecords]);

  const canInvoice = useMemo(() => orders.filter((o) => canSelectInvoiceOrder(o)).length, [orders]);
  const visibleOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return orders.filter((o) => {
      const resolved = resolveOrderInvoiceStatus(o, recordByNo);
      if (statusFilter === 'selectable' && resolved.bucket !== 'selectable') return false;
      if (statusFilter === 'pending' && resolved.bucket !== 'pending') return false;
      if (
        statusFilter === 'issued' &&
        resolved.bucket !== 'issued' &&
        resolved.bucket !== 'failed'
      ) {
        return false;
      }
      if (!q) return true;
      const companyName = formatInvoiceCompanyName(o, configs, t('主体'));
      const hay =
        `${o.goodsName} ${o.summary} ${o.tradeTime} ${o.totalFee} ${o.invoiceNo} ${companyName} ${resolved.label}`.toLowerCase();
      return hay.includes(q);
    });
  }, [configs, orders, recordByNo, searchQuery, statusFilter, t]);

  const visibleRecords = useMemo(() => {
    const q = recordSearchQuery.trim().toLowerCase();
    return effectiveRecords.filter((r) => {
      if (recordStatusFilter === 'pending' && r.statusKind !== 'pending') return false;
      if (recordStatusFilter === 'success' && r.statusKind !== 'success') return false;
      if (recordStatusFilter === 'failed' && r.statusKind !== 'failed') return false;
      if (!q) return true;
      const company = resolveRecordCompanyName(r, orders, configs, t('主体'));
      const hay =
        `${r.invoiceNo} ${r.buyerName} ${r.totalFee} ${r.applyTime} ${r.invoiceStatus} ${company} ${r.failReason}`.toLowerCase();
      return hay.includes(q);
    });
  }, [configs, effectiveRecords, orders, recordSearchQuery, recordStatusFilter, t]);

  const activeRecordOrders = useMemo(() => {
    if (!displayRecord?.invoiceNo) return [];
    return orders.filter((o) => o.invoiceNo === displayRecord.invoiceNo);
  }, [displayRecord, orders]);

  const selectedOrders = useMemo(
    () => orders.filter((o) => o.selected && canSelectInvoiceOrder(o)),
    [orders],
  );
  const selectedCount = selectedOrders.length;
  const selectedTotalText = useMemo(
    () => formatInvoiceCents(sumSelectedInvoiceCents(selectedOrders)),
    [selectedOrders],
  );
  const selectedCompanyKey = useMemo(() => {
    if (!selectedOrders.length) return '';
    return orderCompanyKey(selectedOrders[0], configs);
  }, [selectedOrders, configs]);
  const selectedCompanyName = useMemo(() => {
    if (!selectedOrders.length) return '';
    return formatInvoiceCompanyName(selectedOrders[0], configs, t('主体'));
  }, [selectedOrders, configs, t]);

  const fetchMonthPages = useCallback(
    async (
      yearMonth: string,
      initialCursor: string,
      seq: number,
      onProgress?: (page: number) => void,
      replaceFirst = false,
      onItems?: (count: number) => void,
    ): Promise<{ items: OrderItem[]; remainingCursor: string; cancelled: boolean }> => {
      let cursor = String(initialCursor || '0');
      let page = 0;
      const seenCursors = new Set<string>();
      const collected: OrderItem[] = [];

      while (cursor && !seenCursors.has(cursor) && page < AUTO_PAGINATE_MAX_PAGES) {
        if (!mountedRef.current || seq !== fetchSeqRef.current) {
          return { items: collected, remainingCursor: '', cancelled: true };
        }
        page += 1;
        seenCursors.add(cursor);
        onProgress?.(page);

        const orderRes = await pocketApi.getInvoiceOrderList(cursor, yearMonth);
        if (!mountedRef.current || seq !== fetchSeqRef.current) {
          return { items: collected, remainingCursor: '', cancelled: true };
        }

        const data = orderRes?.content || orderRes?.data || {};
        const list = unwrapList(data?.orderList || data?.list || data?.data || data);
        const mapped = mapRawOrders(list);
        collected.push(...mapped);
        if (mapped.length > 0) {
          onItems?.(mapped.length);
        }

        if (replaceFirst && page === 1) {
          setOrders(mapped);
        } else if (mapped.length > 0) {
          setOrders((prev) => mergeOrderItems(prev, mapped));
        }

        const nextCursor = String(data?.nextTime || '').trim();
        if (!nextCursor || nextCursor === '0' || nextCursor === cursor || mapped.length === 0) {
          cursor = '';
        } else {
          cursor = nextCursor;
        }
      }

      return { items: collected, remainingCursor: cursor, cancelled: false };
    },
    [],
  );

  const fetchOrders = useCallback(
    async (reset = true, isPull = false, targetOverride?: string) => {
      const targetMonth =
        targetOverride !== undefined ? targetOverride : activeQueryMonthRef.current;

      if (!reset) {
        if (loadingMoreRef.current) return;
        const resumeCursor = nextTimeRef.current;
        if (!resumeCursor || targetMonth === 'ALL') return;
        loadingMoreRef.current = true;
        setLoadingMore(true);
        const seq = fetchSeqRef.current;
        try {
          const result = await fetchMonthPages(targetMonth, resumeCursor, seq, (page) => {
            if (mountedRef.current && seq === fetchSeqRef.current) {
              setProgressText(t('正在加载第 {page} 页…', { page }));
            }
          });
          if (!result.cancelled && mountedRef.current && seq === fetchSeqRef.current) {
            nextTimeRef.current = result.remainingCursor;
            setNextTime(result.remainingCursor);
            setProgressText('');
          }
        } catch (e: any) {
          if (mountedRef.current && seq === fetchSeqRef.current) {
            setProgressText('');
            showToast(errorMessage(e));
          }
        } finally {
          if (seq === fetchSeqRef.current) {
            loadingMoreRef.current = false;
            if (mountedRef.current) setLoadingMore(false);
          }
        }
        return;
      }

      const seq = ++fetchSeqRef.current;
      loadingMoreRef.current = false;
      setLoadingMore(false);
      nextTimeRef.current = '';
      setNextTime('');
      setError('');
      if (!isPull) setOrders([]);
      setProgressText('');

      if (isPull) setRefreshing(true);
      else setLoading(true);

      let partialLoaded = 0;
      try {
        const configRes = await pocketApi.getInvoiceConfig().catch(() => null);
        if (!mountedRef.current || seq !== fetchSeqRef.current) return;
        if (configRes) {
          const parsedConfigs = normalizeConfigs(configRes);
          if (parsedConfigs.length) setConfigs(parsedConfigs);
        }

        if (targetMonth === 'ALL') {
          const months = getInvoiceHistoryMonths(HISTORY_MONTHS_COUNT);
          for (let i = 0; i < months.length; i += 1) {
            if (!mountedRef.current || seq !== fetchSeqRef.current) return;
            const ym = months[i];
            setProgressText(
              t('正在加载 {current}/{total}（{month}）…', {
                current: i + 1,
                total: months.length,
                month: ym,
              }),
            );
            const res = await fetchMonthPages(
              ym,
              '0',
              seq,
              undefined,
              isPull && i === 0,
              (count) => {
                partialLoaded += count;
              },
            );
            if (res.cancelled) return;
          }
          if (mountedRef.current && seq === fetchSeqRef.current) {
            nextTimeRef.current = '';
            setNextTime('');
            setProgressText('');
          }
        } else {
          const res = await fetchMonthPages(
            targetMonth,
            '0',
            seq,
            (page) => {
              if (mountedRef.current && seq === fetchSeqRef.current) {
                setProgressText(page > 1 ? t('正在加载第 {page} 页…', { page }) : '');
              }
            },
            isPull,
            (count) => {
              partialLoaded += count;
            },
          );
          if (res.cancelled) return;
          if (mountedRef.current && seq === fetchSeqRef.current) {
            nextTimeRef.current = res.remainingCursor;
            setNextTime(res.remainingCursor);
            setProgressText('');
          }
        }
      } catch (e: any) {
        if (mountedRef.current && seq === fetchSeqRef.current) {
          const errMsg = errorMessage(e);
          setProgressText('');
          setError(errMsg);
          if (partialLoaded > 0 || isPull) {
            showToast(errMsg);
          }
        }
      } finally {
        if (seq === fetchSeqRef.current && mountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [fetchMonthPages, showToast, t],
  );

  const fetchInvoiceRecords = useCallback(
    async (reset = true, isPull = false) => {
      if (!reset) {
        if (recordsLoadingMoreRef.current) return;
        const resume = recordsCursorRef.current;
        if (!resume) return;
        recordsLoadingMoreRef.current = true;
        setRecordsLoadingMore(true);
        const seq = recordsSeqRef.current;
        try {
          const res = await pocketApi.getInvoiceRecordList(resume);
          if (!mountedRef.current || seq !== recordsSeqRef.current) return;
          const mapped = normalizeInvoiceRecords(res);
          if (mapped.length) setRecords((prev) => mergeInvoiceRecords(prev, mapped));
          const nextCursor = extractNextInvoiceCursor(res, resume, mapped);
          recordsCursorRef.current = nextCursor;
          setRecordsNextCursor(nextCursor);
        } catch (e: any) {
          if (mountedRef.current && seq === recordsSeqRef.current) {
            if (isInvoiceRecordsUnavailableError(e)) {
              setRecordsApiUnavailable(true);
              recordsCursorRef.current = '';
              setRecordsNextCursor('');
            } else {
              showToast(errorMessage(e));
            }
          }
        } finally {
          if (seq === recordsSeqRef.current) {
            recordsLoadingMoreRef.current = false;
            if (mountedRef.current) setRecordsLoadingMore(false);
          }
        }
        return;
      }

      const seq = ++recordsSeqRef.current;
      recordsLoadingMoreRef.current = false;
      setRecordsLoadingMore(false);
      recordsCursorRef.current = '';
      setRecordsNextCursor('');
      setRecordsError('');
      setRecordsApiUnavailable(false);
      if (isPull) setRecordsRefreshing(true);
      else setRecordsLoading(true);

      try {
        let cursor = '0';
        const seenCursors = new Set<string>();
        let acc: InvoiceRecord[] = [];
        for (let page = 0; page < AUTO_RECORD_MAX_PAGES; page += 1) {
          if (!mountedRef.current || seq !== recordsSeqRef.current) return;
          if (!cursor || seenCursors.has(cursor)) {
            cursor = '';
            break;
          }
          seenCursors.add(cursor);
          const res = await pocketApi.getInvoiceRecordList(cursor);
          if (!mountedRef.current || seq !== recordsSeqRef.current) return;
          const mapped = normalizeInvoiceRecords(res);
          acc = mergeInvoiceRecords(acc, mapped);
          setRecords(acc);
          const nextCursor = extractNextInvoiceCursor(res, cursor, mapped);
          cursor = nextCursor;
          if (!cursor) break;
        }
        if (mountedRef.current && seq === recordsSeqRef.current) {
          recordsCursorRef.current = cursor;
          setRecordsNextCursor(cursor);
          setRecordsApiUnavailable(false);
        }
      } catch (e: any) {
        if (mountedRef.current && seq === recordsSeqRef.current) {
          if (isInvoiceRecordsUnavailableError(e)) {
            setRecordsApiUnavailable(true);
            setRecordsError('');
            recordsCursorRef.current = '';
            setRecordsNextCursor('');
          } else {
            setRecordsError(errorMessage(e));
          }
        }
      } finally {
        if (seq === recordsSeqRef.current && mountedRef.current) {
          setRecordsLoading(false);
          setRecordsRefreshing(false);
        }
      }
    },
    [showToast],
  );

  useEffect(() => {
    if (!token) {
      fetchSeqRef.current += 1;
      recordsSeqRef.current += 1;
      setLoading(false);
      setRefreshing(false);
      setLoadingMore(false);
      setRecordsLoading(false);
      setRecordsRefreshing(false);
      setRecordsLoadingMore(false);
      return;
    }
    const task = runWhenIdle(() => {
      void fetchOrders(true, false, activeQueryMonth);
    });
    return () => task.cancel();
  }, [activeQueryMonth, fetchOrders, token]);

  useEffect(() => {
    if (!token) return;
    const task = runWhenIdle(() => {
      void fetchInvoiceRecords(true, false);
    });
    return () => task.cancel();
  }, [fetchInvoiceRecords, token]);

  const handleMonthModeChange = useCallback(
    (nextMode: MonthMode) => {
      if (nextMode === monthMode) return;
      hapticSelection();
      if (nextMode === 'month') {
        const fallbackYm = selectedMonth || currentYearMonth;
        setSelectedMonth(fallbackYm);
      }
      setMonthMode(nextMode);
    },
    [currentYearMonth, monthMode, selectedMonth],
  );

  const shiftSelectedMonth = useCallback((delta: number) => {
    hapticSelection();
    setSelectedMonth((prev) => shiftInvoiceYearMonth(prev, delta));
  }, []);

  const canShiftPrev = useMemo(
    () => shiftInvoiceYearMonth(selectedMonth, -1) !== selectedMonth,
    [selectedMonth],
  );
  const canShiftNext = useMemo(
    () => shiftInvoiceYearMonth(selectedMonth, 1) !== selectedMonth,
    [selectedMonth],
  );

  const toggleOrder = useCallback(
    (dataId: string) => {
      if (!dataId) return;
      const target = orders.find((o) => o.dataId === dataId);
      if (!target || !canSelectInvoiceOrder(target)) return;

      if (!target.selected) {
        const check = validateInvoiceOrderSelection(selectedOrders, target, configs);
        if (!check.ok) {
          if (check.reason === 'DIFFERENT_COMPANY') {
            showToast(t('订单开具公司不一致，无法合并开票'));
          } else {
            showToast(t('单张发票最大可开票金额 ¥{maxFee}', { maxFee: check.maxFee }));
          }
          return;
        }
      }

      hapticSelection();
      setOrders((prev) =>
        prev.map((o) => {
          if (o.dataId !== dataId || !canSelectInvoiceOrder(o)) return o;
          return { ...o, selected: !o.selected };
        }),
      );
    },
    [configs, orders, selectedOrders, showToast, t],
  );

  const clearSelection = useCallback(() => {
    hapticSelection();
    setOrders((prev) => prev.map((o) => (o.selected ? { ...o, selected: false } : o)));
  }, []);

  const copyInvoiceNo = useCallback(
    (invoiceNo: string) => {
      const cleaned = invoiceNo.trim();
      if (!cleaned) return;
      hapticSelection();
      Clipboard.setString(cleaned);
      showToast(t('已复制发票号'));
    },
    [showToast, t],
  );

  const openPdfUrl = useCallback(
    async (rawUrl: string) => {
      const url = String(rawUrl || '').trim();
      if (!url) {
        showToast(t('暂无电子发票下载链接'));
        return;
      }
      try {
        await Linking.openURL(url);
      } catch {
        Clipboard.setString(url);
        showToast(t('无法直接打开，已复制发票链接'));
      }
    },
    [showToast, t],
  );

  const copyPdfUrl = useCallback(
    (rawUrl: string) => {
      const url = String(rawUrl || '').trim();
      if (!url) return;
      hapticSelection();
      Clipboard.setString(url);
      showToast(t('已复制电子发票链接'));
    },
    [showToast, t],
  );

  const clearFieldError = (field: string) => {
    if (invalidField === field) {
      setInvalidField('');
      setFormError('');
    }
  };

  const handleSubmit = async () => {
    if (submitting) return;
    setFormError('');
    setInvalidField('');
    if (!selectedOrders.length) {
      setFormError(t('请选择要开票的订单'));
      setStep('orders');
      showToast(t('请选择要开票的订单'));
      return;
    }

    const baseKey = orderCompanyKey(selectedOrders[0], configs);
    if (selectedOrders.some((o) => orderCompanyKey(o, configs) !== baseKey)) {
      setFormError(t('订单开具公司不一致，无法合并开票'));
      return;
    }
    const baseCfg = resolveInvoiceOrderConfig(selectedOrders[0], configs);
    const maxFee = Number(baseCfg?.maxFee) || 0;
    if (maxFee > 0) {
      const totalCents = selectedOrders.reduce(
        (acc, o) => acc + parseInvoiceFeeCents(o.totalFee),
        0,
      );
      if (totalCents > Math.round(maxFee * 100)) {
        setFormError(t('单张发票最大可开票金额 ¥{maxFee}', { maxFee }));
        return;
      }
    }

    if (!buyerName.trim()) {
      setInvalidField('buyerName');
      setFormError(t('请填写发票抬头'));
      return;
    }
    const normalizedTaxNo = buyerTaxNo.trim().toUpperCase();
    if (buyerType === 1) {
      if (!/^[A-Z0-9]{6,20}$/.test(normalizedTaxNo)) {
        setInvalidField('buyerTaxNo');
        setFormError(t('请填写正确的纳税人识别号'));
        return;
      }
      if (
        !buyerAddress.trim() ||
        !buyerPhone.trim() ||
        !buyerBankName.trim() ||
        !buyerBankAccount.trim()
      ) {
        setInvalidField('enterprise');
        setFormError(t('请填写完整的企业开票信息'));
        return;
      }
    }
    const email = notifyEmail.trim();
    if (!email) {
      setInvalidField('notifyEmail');
      setFormError(t('请填写接收邮箱'));
      return;
    }
    if (!BASIC_EMAIL_RE.test(email)) {
      setInvalidField('notifyEmail');
      setFormError(t('请填写正确的接收邮箱'));
      return;
    }
    const mobile = notifyMobile.trim();
    if (!mobile) {
      setInvalidField('notifyMobile');
      setFormError(t('请填写手机号'));
      return;
    }
    const digitsOnly = mobile.replace(/\D/g, '');
    if (!BASIC_PHONE_RE.test(mobile) || digitsOnly.length < 7) {
      setInvalidField('notifyMobile');
      setFormError(t('请填写正确的手机号'));
      return;
    }

    const submittedIds = selectedOrders.map((o) => o.dataId);
    const submittedIdSet = new Set(submittedIds);
    const reqToken = useSettingsStore.getState().settings.p48Token;
    const startEpoch = tokenEpochRef.current;

    setSubmitting(true);
    try {
      const payload = {
        buyerType,
        buyerName: buyerName.trim(),
        buyerTaxNo: normalizedTaxNo,
        buyerAddress: buyerAddress.trim(),
        buyerPhone: buyerPhone.trim(),
        buyerBankName: buyerBankName.trim(),
        buyerBankAccount: buyerBankAccount.trim(),
        notifyEmail: email,
        notifyMobile: mobile,
      };
      await pocketApi.applyElectronicInvoice({
        ...payload,
        orderDataId: submittedIds,
      });
      if (profileKey) {
        void AsyncStorage.setItem(profileKey, JSON.stringify(payload)).catch(() => {});
      }
      if (
        !mountedRef.current ||
        tokenEpochRef.current !== startEpoch ||
        useSettingsStore.getState().settings.p48Token !== reqToken
      ) {
        return;
      }
      // 乐观标记为申请中，避免后端落库前重复提交
      setOrders((prev) =>
        prev.map((o) =>
          submittedIdSet.has(o.dataId) ? { ...o, invoiceStatus: 1, selected: false } : o,
        ),
      );
      showToast(t('开票申请已提交'));
      setStep('records');
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => {
        refreshTimerRef.current = null;
        if (
          mountedRef.current &&
          tokenEpochRef.current === startEpoch &&
          useSettingsStore.getState().settings.p48Token === reqToken
        ) {
          void fetchOrders(true);
          void fetchInvoiceRecords(true);
        }
      }, SUBMIT_REFRESH_DELAY_MS);
    } catch (e: any) {
      if (
        mountedRef.current &&
        tokenEpochRef.current === startEpoch &&
        useSettingsStore.getState().settings.p48Token === reqToken
      ) {
        showDialog(t('提交失败'), errorMessage(e));
      }
    } finally {
      if (mountedRef.current && tokenEpochRef.current === startEpoch) {
        setSubmitting(false);
      }
    }
  };

  const renderOrder = useCallback(
    ({ item }: { item: OrderItem }) => {
      const selectable = canSelectInvoiceOrder(item);
      const itemCompanyKey = orderCompanyKey(item, configs);
      const companyName = formatInvoiceCompanyName(item, configs, t('主体'));
      const incompatibleCompany =
        selectable && !item.selected && selectedCount > 0 && itemCompanyKey !== selectedCompanyKey;
      const disabled = !selectable;
      const selected = item.selected;
      const resolvedStatus = resolveOrderInvoiceStatus(item, recordByNo);
      const statusLabel =
        resolvedStatus.bucket === 'selectable'
          ? t('可开票')
          : resolvedStatus.bucket === 'issued'
            ? t('已开票')
            : resolvedStatus.bucket === 'pending' && resolvedStatus.label === '申请中'
              ? t('申请中')
              : resolvedStatus.label;
      const statusColor =
        resolvedStatus.bucket === 'selectable'
          ? palette.success
          : resolvedStatus.bucket === 'pending'
            ? palette.warning
            : resolvedStatus.bucket === 'failed'
              ? palette.danger
              : palette.labelTertiary;
      const statusBg =
        resolvedStatus.bucket === 'selectable'
          ? palette.successSoft
          : resolvedStatus.bucket === 'pending'
            ? palette.warningSoft
            : resolvedStatus.bucket === 'failed'
              ? palette.dangerSoft
              : palette.fill2;
      const cfg = resolveInvoiceOrderConfig(item, configs);
      const metaText = [
        item.summary && item.summary !== item.goodsName ? item.summary : '',
        item.tradeTime,
        cfg?.saleName || companyName,
      ]
        .filter(Boolean)
        .join(' · ');

      const cardContent = (
        <GlassSurface
          radius={22}
          role="card"
          frostedOnly
          style={[
            styles.orderCard,
            {
              backgroundColor: 'transparent',
              borderColor: selected ? palette.tint : palette.innerStroke,
              borderWidth: selected ? 1.5 : StyleSheet.hairlineWidth,
            },
            (disabled || incompatibleCompany) && styles.cardDisabled,
          ]}
        >
          <View
            style={[
              styles.checkbox,
              {
                borderColor: selected
                  ? palette.tint
                  : disabled
                    ? palette.hairline
                    : palette.labelTertiary,
                backgroundColor: selected ? palette.tint : 'transparent',
              },
            ]}
          >
            {selected ? (
              <MaterialCommunityIcons name="check" size={14} color={palette.onTint} />
            ) : null}
          </View>

          <View style={styles.orderInfo}>
            <Text style={[styles.orderName, { color: palette.label }]} numberOfLines={2}>
              {item.goodsName}
            </Text>
            <Text style={[styles.orderMeta, { color: palette.labelSecondary }]} numberOfLines={2}>
              {metaText}
            </Text>
            {item.invoiceNo ? (
              <Pressable
                onPress={() => {
                  const matched = recordByNo.get(item.invoiceNo);
                  if (matched) setActiveRecord(matched);
                  else copyInvoiceNo(item.invoiceNo);
                }}
                onLongPress={() => copyInvoiceNo(item.invoiceNo)}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel={t('复制发票号')}
                style={[styles.invoiceNoBadge, { backgroundColor: palette.fill2 }]}
              >
                <MaterialCommunityIcons
                  name={recordByNo.has(item.invoiceNo) ? 'file-document-outline' : 'content-copy'}
                  size={11}
                  color={recordByNo.has(item.invoiceNo) ? palette.tint : palette.labelSecondary}
                />
                <Text
                  style={[
                    styles.invoiceNoText,
                    {
                      color: recordByNo.has(item.invoiceNo) ? palette.tint : palette.labelSecondary,
                    },
                  ]}
                  numberOfLines={1}
                >
                  {item.invoiceNo}
                </Text>
              </Pressable>
            ) : null}
          </View>

          <View style={styles.orderRightCol}>
            <Text style={[styles.orderAmount, { color: selected ? palette.tint : palette.label }]}>
              ¥{item.totalFee}
            </Text>
            <View
              style={[
                styles.statusPill,
                {
                  backgroundColor: statusBg,
                },
              ]}
            >
              <Text
                style={[
                  styles.statusPillText,
                  {
                    color: statusColor,
                    opacity: resolvedStatus.bucket === 'issued' ? 0.78 : 1,
                  },
                ]}
              >
                {statusLabel}
              </Text>
            </View>
          </View>
        </GlassSurface>
      );

      if (disabled) {
        return <View>{cardContent}</View>;
      }

      return (
        <ScalePressable
          pressedScale={0.985}
          onPress={() => toggleOrder(item.dataId)}
          accessibilityRole="checkbox"
          accessibilityLabel={`${item.goodsName} ¥${item.totalFee} ${statusLabel}`}
          accessibilityState={{ checked: selected, disabled: false }}
        >
          {cardContent}
        </ScalePressable>
      );
    },
    [
      configs,
      copyInvoiceNo,
      palette,
      recordByNo,
      selectedCompanyKey,
      selectedCount,
      t,
      toggleOrder,
    ],
  );

  const renderRecord = useCallback(
    ({ item }: { item: InvoiceRecord }) => {
      const companyName = resolveRecordCompanyName(item, orders, configs, t('主体'));
      const statusColor =
        item.statusKind === 'success'
          ? palette.success
          : item.statusKind === 'pending'
            ? palette.warning
            : item.statusKind === 'failed'
              ? palette.danger
              : palette.labelSecondary;
      const statusBg =
        item.statusKind === 'success'
          ? palette.successSoft
          : item.statusKind === 'pending'
            ? palette.warningSoft
            : item.statusKind === 'failed'
              ? palette.dangerSoft
              : palette.fill2;

      return (
        <ScalePressable
          pressedScale={0.985}
          onPress={() => {
            hapticSelection();
            setActiveRecord(item);
          }}
        >
          <GlassSurface
            radius={22}
            role="card"
            frostedOnly
            style={[
              styles.recordCard,
              { backgroundColor: 'transparent', borderColor: palette.innerStroke },
            ]}
          >
            <View style={styles.recordTopRow}>
              <Text style={[styles.recordAmount, { color: palette.label }]}>¥{item.totalFee}</Text>
              <View style={[styles.statusPill, { backgroundColor: statusBg }]}>
                <Text style={[styles.statusPillText, { color: statusColor }]}>
                  {item.invoiceStatus}
                </Text>
              </View>
            </View>

            {item.buyerName ? (
              <Text style={[styles.recordTitle, { color: palette.label }]} numberOfLines={1}>
                {item.buyerName}
              </Text>
            ) : null}

            <Text style={[styles.orderMeta, { color: palette.labelSecondary }]} numberOfLines={2}>
              {[item.applyTime, companyName].filter(Boolean).join(' · ') || '-'}
            </Text>

            {item.failReason ? (
              <Text style={[styles.recordFailText, { color: palette.danger }]} numberOfLines={2}>
                {item.failReason}
              </Text>
            ) : null}

            <View style={styles.recordBottomRow}>
              {item.invoiceNo ? (
                <Pressable
                  onPress={() => copyInvoiceNo(item.invoiceNo)}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 8 }}
                  style={[styles.invoiceNoBadge, { backgroundColor: palette.fill2, marginTop: 0 }]}
                >
                  <MaterialCommunityIcons
                    name="content-copy"
                    size={11}
                    color={palette.labelSecondary}
                  />
                  <Text
                    style={[styles.invoiceNoText, { color: palette.labelSecondary }]}
                    numberOfLines={1}
                  >
                    {item.invoiceNo}
                  </Text>
                </Pressable>
              ) : (
                <View />
              )}

              {item.invoicePdfUrl ? (
                <Pressable
                  onPress={() => void openPdfUrl(item.invoicePdfUrl)}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                  style={[styles.pdfChip, { backgroundColor: palette.tintSoft }]}
                >
                  <MaterialCommunityIcons name="file-pdf-box" size={13} color={palette.tint} />
                  <Text style={[styles.pdfChipText, { color: palette.tint }]}>
                    {t('查看电子发票')}
                  </Text>
                </Pressable>
              ) : (
                <MaterialCommunityIcons
                  name="chevron-right"
                  size={18}
                  color={palette.labelTertiary}
                />
              )}
            </View>
          </GlassSurface>
        </ScalePressable>
      );
    },
    [configs, copyInvoiceNo, openPdfUrl, orders, palette, t],
  );

  const inputStyle = (field: string) => [
    styles.input,
    {
      backgroundColor: palette.fill2,
      color: palette.label,
      borderColor: invalidField === field ? palette.danger : 'transparent',
    },
  ];

  const openMonthPicker = () => {
    hapticSelection();
    const parsedYear = Number(selectedMonth.slice(0, 4));
    setPickerYear(
      Number.isFinite(parsedYear) && parsedYear >= MIN_YEAR && parsedYear <= currentYear
        ? parsedYear
        : currentYear,
    );
    setMonthPickerOpen(true);
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={styles.container}
    >
      <View style={styles.container}>
        <ScreenHeader
          title={t('电子发票')}
          onBack={() => navigation.goBack()}
          right={
            <HeaderAction
              label={t('刷新')}
              loading={step === 'records' ? recordsRefreshing : refreshing}
              onPress={() => {
                if (step === 'records') {
                  void fetchInvoiceRecords(true, true);
                  if (recordsApiUnavailable) void fetchOrders(true, false);
                } else {
                  void fetchOrders(true, true);
                  void fetchInvoiceRecords(true, false);
                }
              }}
            />
          }
        />

        <View style={styles.stepBarWrap}>
          <GlassSegmented
            role="chip"
            height={36}
            frostedOnly
            options={[
              {
                key: 'orders',
                label: canInvoice > 0 ? t('订单 ({count})', { count: canInvoice }) : t('订单'),
              },
              {
                key: 'records',
                label:
                  effectiveRecords.length > 0
                    ? t('开票记录 ({count})', { count: effectiveRecords.length })
                    : t('开票记录'),
              },
              { key: 'form', label: t('开票信息') },
            ]}
            value={step}
            onChange={(k) => {
              hapticSelection();
              setStep(k as InvoiceStep);
            }}
          />
        </View>

        {step === 'orders' ? (
          <>
            <View style={styles.filterBlock}>
              <GlassSegmented
                role="chip"
                height={32}
                frostedOnly
                options={[
                  { key: 'recent', label: t('最近一月') },
                  { key: 'month', label: t('按月查看') },
                  { key: 'all', label: t('全部历史') },
                ]}
                value={monthMode}
                onChange={(k) => handleMonthModeChange(k as MonthMode)}
              />

              {monthMode === 'month' ? (
                <SpringDisclosure style={styles.monthStepper}>
                  <Pressable
                    onPress={() => shiftSelectedMonth(-1)}
                    disabled={!canShiftPrev}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={t('上个月')}
                    style={[
                      styles.monthArrowBtn,
                      {
                        backgroundColor: palette.fill2,
                        opacity: canShiftPrev ? 1 : 0.35,
                      },
                    ]}
                  >
                    <MaterialCommunityIcons name="chevron-left" size={18} color={palette.label} />
                  </Pressable>

                  <Pressable
                    onPress={openMonthPicker}
                    accessibilityRole="button"
                    accessibilityLabel={formatInvoiceMonthLabel(selectedMonth)}
                    style={[
                      styles.monthCenterPill,
                      {
                        backgroundColor: palette.tintSoft,
                        borderColor: palette.tintBorder,
                      },
                    ]}
                  >
                    <MaterialCommunityIcons
                      name="calendar-month-outline"
                      size={14}
                      color={palette.tint}
                    />
                    <Text style={[styles.monthCenterText, { color: palette.tint }]}>
                      {formatInvoiceMonthLabel(selectedMonth)}
                    </Text>
                    <MaterialCommunityIcons name="chevron-down" size={14} color={palette.tint} />
                  </Pressable>

                  <Pressable
                    onPress={() => shiftSelectedMonth(1)}
                    disabled={!canShiftNext}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={t('下个月')}
                    style={[
                      styles.monthArrowBtn,
                      {
                        backgroundColor: palette.fill2,
                        opacity: canShiftNext ? 1 : 0.35,
                      },
                    ]}
                  >
                    <MaterialCommunityIcons name="chevron-right" size={18} color={palette.label} />
                  </Pressable>
                </SpringDisclosure>
              ) : null}

              <SearchBar
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder={t('搜索')}
              />
              <GlassSegmented
                role="chip"
                height={32}
                frostedOnly
                options={[
                  { key: 'selectable', label: t('可开票') },
                  { key: 'all', label: t('全部') },
                  { key: 'pending', label: t('申请中') },
                  { key: 'issued', label: t('已开票') },
                ]}
                value={statusFilter}
                onChange={(k) => {
                  hapticSelection();
                  setStatusFilter(k as OrderStatusFilter);
                }}
              />

              <View style={styles.metaNoteRow}>
                <Text
                  style={[styles.metaNoteText, { color: palette.labelTertiary }]}
                  numberOfLines={2}
                >
                  {progressText ||
                    `${t('共 {count} 笔订单', { count: orders.length })} · ${t(
                      '仅支持合并同一开票主体订单，受单张发票最高金额限制',
                    )}`}
                </Text>
              </View>
            </View>

            {loading && orders.length === 0 ? (
              <InvoiceSkeletonList />
            ) : error && orders.length === 0 ? (
              <ErrorState
                title={t('加载失败')}
                hint={error}
                onAction={() => void fetchOrders(true)}
              />
            ) : (
              <PerfFlatList
                data={visibleOrders}
                keyExtractor={(item, idx) => item.dataId || `${item.tradeTime}-${idx}`}
                renderItem={renderOrder}
                contentContainerStyle={[
                  styles.listContent,
                  { paddingBottom: bottomInset + (orders.length > 0 ? 92 : 16) },
                ]}
                refreshControl={
                  <AppRefreshControl
                    refreshing={refreshing}
                    onRefresh={() => void fetchOrders(true, true)}
                  />
                }
                ListEmptyComponent={
                  <EmptyState
                    icon="receipt"
                    title={statusFilter === 'selectable' ? t('暂无可开票订单') : t('暂无订单')}
                  />
                }
                ListFooterComponent={
                  nextTime ? (
                    <Button
                      title={loadingMore ? t('加载中...') : t('加载更多订单')}
                      onPress={() => void fetchOrders(false)}
                      disabled={loadingMore}
                      loading={loadingMore}
                      variant="tinted"
                      size="sm"
                      fullWidth
                      style={styles.loadMoreBtn}
                    />
                  ) : null
                }
              />
            )}

            {orders.length > 0 ? (
              <View
                style={[styles.stickyFooterWrap, { paddingBottom: Math.max(bottomInset - 6, 12) }]}
              >
                <GlassSurface
                  radius={22}
                  role="bar"
                  frostedOnly
                  style={[
                    styles.stickyFooter,
                    {
                      borderColor: selectedCount > 0 ? palette.tintBorder : palette.innerStroke,
                    },
                  ]}
                >
                  <View style={styles.summaryLeft}>
                    <View style={styles.summaryCountRow}>
                      <Text
                        style={[styles.summaryLabel, { color: palette.label }]}
                        numberOfLines={1}
                      >
                        {selectedCount > 0
                          ? t('已选 {count} 单', { count: selectedCount })
                          : t('请选择要开票的订单')}
                      </Text>
                      {selectedCount > 0 ? (
                        <Pressable
                          onPress={clearSelection}
                          hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
                          accessibilityRole="button"
                          accessibilityLabel={t('清空')}
                          style={[styles.clearChip, { backgroundColor: palette.fill2 }]}
                        >
                          <Text style={[styles.clearChipText, { color: palette.labelSecondary }]}>
                            {t('清空')}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                    <View style={styles.stickyAmountRow}>
                      <Text
                        style={[
                          styles.summaryAmount,
                          { color: selectedCount > 0 ? palette.tint : palette.labelSecondary },
                        ]}
                      >
                        ¥{selectedTotalText}
                      </Text>
                      {selectedCompanyName ? (
                        <Text
                          style={[styles.summaryCompany, { color: palette.labelTertiary }]}
                          numberOfLines={1}
                        >
                          · {selectedCompanyName}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                  <Button
                    title={t('去开票')}
                    onPress={() => setStep('form')}
                    disabled={selectedCount === 0}
                    variant="filled"
                    size="sm"
                  />
                </GlassSurface>
              </View>
            ) : null}
          </>
        ) : step === 'records' ? (
          <>
            <View style={styles.filterBlock}>
              <SearchBar
                value={recordSearchQuery}
                onChangeText={setRecordSearchQuery}
                placeholder={t('搜索抬头、单号、主体或金额')}
              />
              <GlassSegmented
                role="chip"
                height={32}
                frostedOnly
                options={[
                  { key: 'all', label: t('全部') },
                  { key: 'pending', label: t('开票中') },
                  { key: 'success', label: t('开票成功') },
                  { key: 'failed', label: t('失败') },
                ]}
                value={recordStatusFilter}
                onChange={(k) => {
                  hapticSelection();
                  setRecordStatusFilter(k as RecordStatusFilter);
                }}
              />
              <View style={styles.metaNoteRow}>
                <Text
                  style={[styles.metaNoteText, { color: palette.labelTertiary }]}
                  numberOfLines={2}
                >
                  {t('共 {count} 条开票记录 · 点击查看详情或下载电子发票', {
                    count: effectiveRecords.length,
                  })}
                </Text>
              </View>
            </View>

            {recordsLoading && effectiveRecords.length === 0 ? (
              <InvoiceSkeletonList />
            ) : recordsError && effectiveRecords.length === 0 ? (
              <ErrorState
                title={t('加载失败')}
                hint={recordsError}
                onAction={() => void fetchInvoiceRecords(true)}
              />
            ) : (
              <PerfFlatList
                data={visibleRecords}
                keyExtractor={(item, idx) => item.invoiceNo || item.invoiceId || `${idx}`}
                renderItem={renderRecord}
                contentContainerStyle={[styles.listContent, { paddingBottom: bottomInset + 16 }]}
                refreshControl={
                  <AppRefreshControl
                    refreshing={recordsRefreshing}
                    onRefresh={() => {
                      void fetchInvoiceRecords(true, true);
                      if (recordsApiUnavailable) void fetchOrders(true, false);
                    }}
                  />
                }
                ListEmptyComponent={
                  <EmptyState
                    icon="receipt"
                    title={t('暂无开票记录')}
                    hint={t('含上海丝芭、重庆美踏等所有主体的电子发票申请记录')}
                  />
                }
                ListFooterComponent={
                  recordsNextCursor ? (
                    <Button
                      title={recordsLoadingMore ? t('加载中...') : t('加载更多记录')}
                      onPress={() => void fetchInvoiceRecords(false)}
                      disabled={recordsLoadingMore}
                      loading={recordsLoadingMore}
                      variant="tinted"
                      size="sm"
                      fullWidth
                      style={styles.loadMoreBtn}
                    />
                  ) : null
                }
              />
            )}
          </>
        ) : (
          <ScrollView
            contentContainerStyle={[
              styles.scroll,
              {
                paddingBottom:
                  Platform.OS === 'android' && formKeyboardHeight > 0
                    ? formKeyboardHeight + 24
                    : bottomInset,
              },
            ]}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          >
            <GlassSurface
              radius={20}
              role="card"
              frostedOnly
              style={[
                styles.summaryBar,
                {
                  backgroundColor: 'transparent',
                  borderColor: selectedCount > 0 ? palette.tintBorder : palette.innerStroke,
                },
              ]}
            >
              <View style={styles.summaryLeft}>
                <Text style={[styles.summaryLabel, { color: palette.label }]} numberOfLines={1}>
                  {selectedCount > 0
                    ? t('已选 {count} 单', { count: selectedCount })
                    : t('请选择要开票的订单')}
                </Text>
                {selectedCompanyName ? (
                  <Text
                    style={[styles.summaryCompany, { color: palette.labelTertiary }]}
                    numberOfLines={1}
                  >
                    {selectedCompanyName}
                  </Text>
                ) : null}
              </View>
              <View style={styles.summaryRight}>
                <Text style={[styles.summaryAmountLabel, { color: palette.labelSecondary }]}>
                  {t('累计金额')}
                </Text>
                <Text
                  style={[
                    styles.summaryAmount,
                    { color: selectedCount > 0 ? palette.tint : palette.label },
                  ]}
                >
                  ¥{selectedTotalText}
                </Text>
              </View>
            </GlassSurface>

            <GlassSurface
              radius={22}
              role="card"
              frostedOnly
              style={[
                styles.formCard,
                {
                  backgroundColor: 'transparent',
                  borderColor: palette.innerStroke,
                },
              ]}
            >
              <View style={styles.typeRow}>
                <GlassSegmented
                  role="chip"
                  height={36}
                  frostedOnly
                  options={[
                    { key: '0', label: t('个人') },
                    { key: '1', label: t('企业') },
                  ]}
                  value={String(buyerType)}
                  onChange={(k) => {
                    hapticSelection();
                    setBuyerType(Number(k) === 1 ? 1 : 0);
                    setInvalidField('');
                    setFormError('');
                  }}
                />
              </View>

              {formError ? (
                <View style={[styles.inlineError, { backgroundColor: palette.dangerSoft }]}>
                  <MaterialCommunityIcons
                    name="alert-circle-outline"
                    size={15}
                    color={palette.danger}
                  />
                  <Text style={[styles.inlineErrorText, { color: palette.danger }]}>
                    {formError}
                  </Text>
                </View>
              ) : null}

              <Text style={[styles.label, { color: palette.labelSecondary }]}>{t('发票抬头')}</Text>
              <TextInput
                style={inputStyle('buyerName')}
                value={buyerName}
                onChangeText={(v) => {
                  setBuyerName(v);
                  clearFieldError('buyerName');
                }}
                placeholder={t('输入发票抬头')}
                placeholderTextColor={palette.labelTertiary}
                keyboardAppearance={palette.name}
                inputAccessoryViewID={Platform.OS === 'ios' ? IOS_KB_DONE_ID : undefined}
                maxLength={80}
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => {
                  if (buyerType === 1) buyerTaxNoRef.current?.focus();
                  else notifyEmailRef.current?.focus();
                }}
              />

              {buyerType === 1 && (
                <>
                  <Text style={[styles.label, { color: palette.labelSecondary }]}>
                    {t('纳税人识别号')}
                  </Text>
                  <TextInput
                    ref={buyerTaxNoRef}
                    style={inputStyle('buyerTaxNo')}
                    value={buyerTaxNo}
                    onChangeText={(v) => {
                      setBuyerTaxNo(v);
                      clearFieldError('buyerTaxNo');
                    }}
                    placeholder={t('输入纳税人识别号')}
                    placeholderTextColor={palette.labelTertiary}
                    keyboardAppearance={palette.name}
                    inputAccessoryViewID={Platform.OS === 'ios' ? IOS_KB_DONE_ID : undefined}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    maxLength={24}
                    returnKeyType="next"
                    blurOnSubmit={false}
                    onSubmitEditing={() => buyerAddressRef.current?.focus()}
                  />
                  <Text style={[styles.label, { color: palette.labelSecondary }]}>
                    {t('企业地址')}
                  </Text>
                  <TextInput
                    ref={buyerAddressRef}
                    style={inputStyle('enterprise')}
                    value={buyerAddress}
                    onChangeText={(v) => {
                      setBuyerAddress(v);
                      clearFieldError('enterprise');
                    }}
                    placeholder={t('输入企业地址')}
                    placeholderTextColor={palette.labelTertiary}
                    keyboardAppearance={palette.name}
                    inputAccessoryViewID={Platform.OS === 'ios' ? IOS_KB_DONE_ID : undefined}
                    maxLength={120}
                    returnKeyType="next"
                    blurOnSubmit={false}
                    onSubmitEditing={() => buyerPhoneRef.current?.focus()}
                  />
                  <Text style={[styles.label, { color: palette.labelSecondary }]}>
                    {t('企业电话')}
                  </Text>
                  <TextInput
                    ref={buyerPhoneRef}
                    style={inputStyle('enterprise')}
                    value={buyerPhone}
                    onChangeText={(v) => {
                      setBuyerPhone(v);
                      clearFieldError('enterprise');
                    }}
                    placeholder={t('输入企业电话')}
                    placeholderTextColor={palette.labelTertiary}
                    keyboardAppearance={palette.name}
                    inputAccessoryViewID={Platform.OS === 'ios' ? IOS_KB_DONE_ID : undefined}
                    keyboardType="phone-pad"
                    maxLength={24}
                    returnKeyType="next"
                    blurOnSubmit={false}
                    onSubmitEditing={() => buyerBankNameRef.current?.focus()}
                  />
                  <Text style={[styles.label, { color: palette.labelSecondary }]}>
                    {t('开户银行')}
                  </Text>
                  <TextInput
                    ref={buyerBankNameRef}
                    style={inputStyle('enterprise')}
                    value={buyerBankName}
                    onChangeText={(v) => {
                      setBuyerBankName(v);
                      clearFieldError('enterprise');
                    }}
                    placeholder={t('输入开户银行')}
                    placeholderTextColor={palette.labelTertiary}
                    keyboardAppearance={palette.name}
                    inputAccessoryViewID={Platform.OS === 'ios' ? IOS_KB_DONE_ID : undefined}
                    maxLength={80}
                    returnKeyType="next"
                    blurOnSubmit={false}
                    onSubmitEditing={() => buyerBankAccountRef.current?.focus()}
                  />
                  <Text style={[styles.label, { color: palette.labelSecondary }]}>
                    {t('银行账号')}
                  </Text>
                  <TextInput
                    ref={buyerBankAccountRef}
                    style={inputStyle('enterprise')}
                    value={buyerBankAccount}
                    onChangeText={(v) => {
                      setBuyerBankAccount(v);
                      clearFieldError('enterprise');
                    }}
                    placeholder={t('输入银行账号')}
                    placeholderTextColor={palette.labelTertiary}
                    keyboardAppearance={palette.name}
                    inputAccessoryViewID={Platform.OS === 'ios' ? IOS_KB_DONE_ID : undefined}
                    keyboardType="numeric"
                    maxLength={32}
                    returnKeyType="next"
                    blurOnSubmit={false}
                    onSubmitEditing={() => notifyEmailRef.current?.focus()}
                  />
                </>
              )}

              <Text style={[styles.label, { color: palette.labelSecondary }]}>{t('接收邮箱')}</Text>
              <TextInput
                ref={notifyEmailRef}
                style={inputStyle('notifyEmail')}
                value={notifyEmail}
                onChangeText={(v) => {
                  setNotifyEmail(v);
                  clearFieldError('notifyEmail');
                }}
                placeholder={t('输入邮箱地址')}
                placeholderTextColor={palette.labelTertiary}
                keyboardAppearance={palette.name}
                inputAccessoryViewID={Platform.OS === 'ios' ? IOS_KB_DONE_ID : undefined}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="email"
                maxLength={80}
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => notifyMobileRef.current?.focus()}
              />
              <Text style={[styles.label, { color: palette.labelSecondary }]}>{t('手机号')}</Text>
              <TextInput
                ref={notifyMobileRef}
                style={inputStyle('notifyMobile')}
                value={notifyMobile}
                onChangeText={(v) => {
                  setNotifyMobile(v);
                  clearFieldError('notifyMobile');
                }}
                placeholder={t('输入手机号')}
                placeholderTextColor={palette.labelTertiary}
                keyboardAppearance={palette.name}
                inputAccessoryViewID={Platform.OS === 'ios' ? IOS_KB_DONE_ID : undefined}
                keyboardType="phone-pad"
                autoComplete="tel"
                maxLength={20}
                returnKeyType="done"
                onSubmitEditing={() => {
                  if (selectedCount > 0 && !submitting) void handleSubmit();
                }}
              />

              <Button
                title={
                  submitting
                    ? t('提交中...')
                    : selectedCount > 0
                      ? t('提交申请 (已选 {count} 单 · ¥{amount})', {
                          count: selectedCount,
                          amount: selectedTotalText,
                        })
                      : t('提交申请 (已选 {count} 单)', { count: selectedCount })
                }
                onPress={handleSubmit}
                disabled={submitting || !selectedCount}
                loading={submitting}
                variant="filled"
                size="md"
                fullWidth
                style={styles.submitBtn}
              />
            </GlassSurface>
          </ScrollView>
        )}

        <AppleModalCard
          visible={Boolean(activeRecord)}
          onClose={() => setActiveRecord(null)}
          backdropColor="rgba(0,0,0,0.42)"
          cardStyle={styles.detailModalOuter}
        >
          <GlassSurface
            radius={22}
            role="card"
            frostedOnly
            style={[styles.modalCard, { borderColor: palette.innerStroke }]}
          >
            {displayRecord ? (
              <ScrollView showsVerticalScrollIndicator={false} style={styles.detailScroll}>
                <View style={styles.detailHeader}>
                  <Text style={[styles.detailHeading, { color: palette.label }]}>
                    {t('开票详情')}
                  </Text>
                  <Pressable
                    onPress={() => {
                      hapticSelection();
                      setActiveRecord(null);
                    }}
                    hitSlop={10}
                    accessibilityRole="button"
                  >
                    <MaterialCommunityIcons name="close" size={20} color={palette.labelSecondary} />
                  </Pressable>
                </View>

                <View style={[styles.detailList, { borderColor: palette.hairline }]}>
                  <View style={[styles.detailRow, { borderBottomColor: palette.hairline }]}>
                    <Text style={[styles.detailKey, { color: palette.labelSecondary }]}>
                      {t('开票金额')}
                    </Text>
                    <Text style={[styles.detailAmountVal, { color: palette.tint }]}>
                      ¥{displayRecord.totalFee}
                    </Text>
                  </View>
                  <View style={[styles.detailRow, { borderBottomColor: palette.hairline }]}>
                    <Text style={[styles.detailKey, { color: palette.labelSecondary }]}>
                      {t('开票状态')}
                    </Text>
                    <Text style={[styles.detailVal, { color: palette.label }]}>
                      {displayRecord.invoiceStatus}
                    </Text>
                  </View>
                  {displayRecord.buyerName ? (
                    <View style={[styles.detailRow, { borderBottomColor: palette.hairline }]}>
                      <Text style={[styles.detailKey, { color: palette.labelSecondary }]}>
                        {t('发票抬头')}
                      </Text>
                      <Text style={[styles.detailVal, { color: palette.label }]}>
                        {displayRecord.buyerName}
                      </Text>
                    </View>
                  ) : null}
                  {displayRecord.buyerTaxNo ? (
                    <View style={[styles.detailRow, { borderBottomColor: palette.hairline }]}>
                      <Text style={[styles.detailKey, { color: palette.labelSecondary }]}>
                        {t('纳税人识别号')}
                      </Text>
                      <Text style={[styles.detailVal, { color: palette.label }]}>
                        {displayRecord.buyerTaxNo}
                      </Text>
                    </View>
                  ) : null}
                  {resolveRecordCompanyName(displayRecord, orders, configs, t('主体')) ? (
                    <View style={[styles.detailRow, { borderBottomColor: palette.hairline }]}>
                      <Text style={[styles.detailKey, { color: palette.labelSecondary }]}>
                        {t('开票主体')}
                      </Text>
                      <Text style={[styles.detailVal, { color: palette.label }]}>
                        {resolveRecordCompanyName(displayRecord, orders, configs, t('主体'))}
                      </Text>
                    </View>
                  ) : null}
                  {displayRecord.applyTime ? (
                    <View style={[styles.detailRow, { borderBottomColor: palette.hairline }]}>
                      <Text style={[styles.detailKey, { color: palette.labelSecondary }]}>
                        {t('申请时间')}
                      </Text>
                      <Text style={[styles.detailVal, { color: palette.label }]}>
                        {displayRecord.applyTime}
                      </Text>
                    </View>
                  ) : null}
                  {displayRecord.successTime ? (
                    <View style={[styles.detailRow, { borderBottomColor: palette.hairline }]}>
                      <Text style={[styles.detailKey, { color: palette.labelSecondary }]}>
                        {t('开票时间')}
                      </Text>
                      <Text style={[styles.detailVal, { color: palette.label }]}>
                        {displayRecord.successTime}
                      </Text>
                    </View>
                  ) : null}
                  {displayRecord.invoiceNo ? (
                    <Pressable
                      onPress={() => copyInvoiceNo(displayRecord.invoiceNo)}
                      style={[styles.detailRow, { borderBottomColor: palette.hairline }]}
                    >
                      <Text style={[styles.detailKey, { color: palette.labelSecondary }]}>
                        {t('开票单号')}
                      </Text>
                      <View style={styles.detailCopyVal}>
                        <Text style={[styles.detailVal, { color: palette.label }]}>
                          {displayRecord.invoiceNo}
                        </Text>
                        <MaterialCommunityIcons
                          name="content-copy"
                          size={13}
                          color={palette.tint}
                        />
                      </View>
                    </Pressable>
                  ) : null}
                  {displayRecord.notifyEmail ? (
                    <View style={[styles.detailRow, { borderBottomColor: palette.hairline }]}>
                      <Text style={[styles.detailKey, { color: palette.labelSecondary }]}>
                        {t('接收邮箱')}
                      </Text>
                      <Text style={[styles.detailVal, { color: palette.label }]}>
                        {displayRecord.notifyEmail}
                      </Text>
                    </View>
                  ) : null}
                  {displayRecord.notifyMobile ? (
                    <View style={[styles.detailRow, { borderBottomColor: palette.hairline }]}>
                      <Text style={[styles.detailKey, { color: palette.labelSecondary }]}>
                        {t('手机号')}
                      </Text>
                      <Text style={[styles.detailVal, { color: palette.label }]}>
                        {displayRecord.notifyMobile}
                      </Text>
                    </View>
                  ) : null}
                  {displayRecord.failReason || displayRecord.statusKind === 'failed' ? (
                    <View style={[styles.detailRow, { borderBottomWidth: 0 }]}>
                      <Text style={[styles.detailKey, { color: palette.danger }]}>
                        {t('备注说明')}
                      </Text>
                      <Text style={[styles.detailVal, { color: palette.danger }]}>
                        {displayRecord.failReason ||
                          t(
                            '服务端未返回失败原因（可能为开票主体通道异常，关联订单暂被锁定，请联系口袋48客服处理）',
                          )}
                      </Text>
                    </View>
                  ) : null}
                </View>

                {activeRecordOrders.length > 0 ? (
                  <View style={styles.linkedOrdersWrap}>
                    <Text style={[styles.linkedOrdersTitle, { color: palette.labelSecondary }]}>
                      {t('关联订单 ({count})', { count: activeRecordOrders.length })}
                    </Text>
                    {activeRecordOrders.map((o) => (
                      <View
                        key={o.dataId}
                        style={[styles.linkedOrderRow, { backgroundColor: palette.fill2 }]}
                      >
                        <Text
                          style={[styles.linkedOrderName, { color: palette.label }]}
                          numberOfLines={1}
                        >
                          {o.goodsName} · {o.tradeTime}
                        </Text>
                        <Text style={[styles.linkedOrderFee, { color: palette.label }]}>
                          ¥{o.totalFee}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}

                {displayRecord.invoicePdfUrl ? (
                  <View style={styles.detailActionCol}>
                    <Button
                      title={t('查看 / 下载电子发票 (PDF)')}
                      onPress={() => void openPdfUrl(displayRecord.invoicePdfUrl)}
                      variant="filled"
                      size="md"
                      fullWidth
                    />
                    <Button
                      title={t('复制电子发票链接')}
                      onPress={() => copyPdfUrl(displayRecord.invoicePdfUrl)}
                      variant="tinted"
                      size="sm"
                      fullWidth
                    />
                  </View>
                ) : displayRecord.invoiceNo ? (
                  <View style={styles.detailActionCol}>
                    <Button
                      title={t('复制发票号')}
                      onPress={() => copyInvoiceNo(displayRecord.invoiceNo)}
                      variant="tinted"
                      size="sm"
                      fullWidth
                    />
                  </View>
                ) : null}
              </ScrollView>
            ) : null}
          </GlassSurface>
        </AppleModalCard>

        <AppleModalCard
          visible={monthPickerOpen}
          onClose={() => setMonthPickerOpen(false)}
          backdropColor="rgba(0,0,0,0.42)"
          cardStyle={styles.modalCardOuter}
        >
          <GlassSurface
            radius={22}
            role="card"
            frostedOnly
            style={[styles.modalCard, { borderColor: palette.innerStroke }]}
          >
            <View style={styles.modalYearRow}>
              <Pressable
                onPress={() => {
                  hapticSelection();
                  setPickerYear((y) => Math.max(MIN_YEAR, y - 1));
                }}
                disabled={pickerYear <= MIN_YEAR}
                hitSlop={8}
                style={[
                  styles.monthArrowBtn,
                  {
                    backgroundColor: palette.fill2,
                    opacity: pickerYear <= MIN_YEAR ? 0.35 : 1,
                  },
                ]}
              >
                <MaterialCommunityIcons name="chevron-left" size={18} color={palette.label} />
              </Pressable>
              <Text style={[styles.modalYearText, { color: palette.label }]}>
                {`${pickerYear}年`}
              </Text>
              <Pressable
                onPress={() => {
                  hapticSelection();
                  setPickerYear((y) => Math.min(currentYear, y + 1));
                }}
                disabled={pickerYear >= currentYear}
                hitSlop={8}
                style={[
                  styles.monthArrowBtn,
                  {
                    backgroundColor: palette.fill2,
                    opacity: pickerYear >= currentYear ? 0.35 : 1,
                  },
                ]}
              >
                <MaterialCommunityIcons name="chevron-right" size={18} color={palette.label} />
              </Pressable>
            </View>

            <View style={styles.monthGrid}>
              {Array.from({ length: 12 }, (_, idx) => {
                const m = idx + 1;
                const ym = `${pickerYear}-${String(m).padStart(2, '0')}`;
                const isFuture =
                  pickerYear > currentYear || (pickerYear === currentYear && m > currentMonth);
                const isActive = ym === selectedMonth;
                return (
                  <Pressable
                    key={ym}
                    disabled={isFuture}
                    onPress={() => {
                      hapticSelection();
                      setSelectedMonth(ym);
                      setMonthMode('month');
                      setMonthPickerOpen(false);
                    }}
                    style={[
                      styles.monthGridItem,
                      {
                        backgroundColor: isActive ? palette.tint : palette.fill2,
                        opacity: isFuture ? 0.35 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.monthGridText,
                        { color: isActive ? palette.onTint : palette.label },
                      ]}
                    >
                      {`${m}月`}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </GlassSurface>
        </AppleModalCard>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  stepBarWrap: { paddingHorizontal: 16, marginBottom: 8 },
  filterBlock: { paddingHorizontal: 16, gap: 8, marginBottom: 8 },
  monthStepper: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  monthArrowBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthCenterPill: {
    flex: 1,
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: radiiAlias.chip,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
  },
  monthCenterText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  metaNoteRow: {
    paddingHorizontal: 2,
  },
  metaNoteText: {
    fontSize: 11,
    lineHeight: 15,
    minHeight: 30,
    fontFamily: fontFamily.system,
  },
  listContent: { paddingHorizontal: 16, paddingTop: 2, gap: 8 },
  skeletonList: { paddingHorizontal: 16, gap: 8 },
  skeletonCard: { padding: 14 },
  skeletonRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  summaryBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 20,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  stickyFooterWrap: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 0,
  },
  stickyFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  stickyAmountRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
    minWidth: 0,
  },
  summaryLeft: { flex: 1, minWidth: 0, gap: 2 },
  summaryCountRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 },
  summaryLabel: { fontSize: 13, fontFamily: fontFamily.system, fontWeight: '600', flexShrink: 1 },
  summaryCompany: { fontSize: 11, fontFamily: fontFamily.system, flexShrink: 1 },
  clearChip: {
    borderRadius: radiiAlias.chip,
    borderCurve: 'continuous',
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  clearChipText: { fontSize: 11, fontFamily: fontFamily.system, fontWeight: '600' },
  summaryRight: { flexDirection: 'row', alignItems: 'baseline', gap: 6, flexShrink: 0 },
  summaryAmountLabel: { fontSize: 12, fontFamily: fontFamily.system, fontWeight: '600' },
  summaryAmount: {
    fontSize: 16,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  scroll: { paddingHorizontal: 16, paddingTop: 4 },
  orderCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: radiiAlias.card,
    borderCurve: 'continuous',
    padding: 13,
  },
  cardDisabled: { opacity: 0.6 },
  orderInfo: { flex: 1, minWidth: 0 },
  orderName: { fontSize: 14, fontFamily: fontFamily.system, fontWeight: '600', lineHeight: 19 },
  orderMeta: { fontSize: 11.5, fontFamily: fontFamily.system, marginTop: 3, lineHeight: 16 },
  invoiceNoBadge: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 5,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: radiiAlias.chip,
    borderCurve: 'continuous',
  },
  invoiceNoText: {
    fontSize: 10.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  orderRightCol: { alignItems: 'flex-end', gap: 5, flexShrink: 0 },
  orderAmount: {
    fontSize: 15,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  statusPill: {
    borderRadius: radiiAlias.chip,
    borderCurve: 'continuous',
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  statusPillText: { fontSize: 11, fontFamily: fontFamily.system, fontWeight: '700' },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderCurve: 'continuous',
    borderWidth: 1.8,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  loadMoreBtn: { marginTop: 6, marginBottom: 4 },
  formCard: {
    marginTop: 10,
    padding: 16,
    borderRadius: radiiAlias.card,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  typeRow: { marginBottom: 10 },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderCurve: 'continuous',
    marginBottom: 4,
  },
  inlineErrorText: {
    flex: 1,
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  label: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    marginBottom: 4,
    marginTop: 10,
  },
  input: {
    minHeight: 42,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: radiiAlias.input,
    borderCurve: 'continuous',
    borderWidth: 1,
    fontSize: 14,
    fontFamily: fontFamily.system,
    textAlignVertical: 'center',
    includeFontPadding: false,
  },
  submitBtn: { marginTop: 18 },
  modalCardOuter: {
    width: '86%',
    maxWidth: 320,
    backgroundColor: 'transparent',
  },
  modalCard: {
    padding: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  modalYearRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  modalYearText: {
    fontSize: 16,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  monthGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  monthGridItem: {
    width: '31%',
    minHeight: 40,
    borderRadius: 12,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthGridText: {
    fontSize: 13.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  recordCard: {
    borderRadius: radiiAlias.card,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 5,
  },
  recordTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  recordAmount: {
    fontSize: 17,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  recordTitle: {
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  recordFailText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    lineHeight: 16,
  },
  recordBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 4,
  },
  pdfChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: radiiAlias.chip,
    borderCurve: 'continuous',
  },
  pdfChipText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  detailModalOuter: {
    width: '88%',
    maxWidth: 380,
    maxHeight: '82%',
    backgroundColor: 'transparent',
  },
  detailScroll: {
    maxHeight: 520,
  },
  detailHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  detailHeading: {
    fontSize: 16,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  detailList: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  detailKey: {
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    flexShrink: 0,
  },
  detailVal: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    flexShrink: 1,
    textAlign: 'right',
  },
  detailAmountVal: {
    fontSize: 16,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  detailCopyVal: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexShrink: 1,
  },
  linkedOrdersWrap: {
    marginTop: 12,
    gap: 6,
  },
  linkedOrdersTitle: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  linkedOrderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    borderCurve: 'continuous',
  },
  linkedOrderName: {
    flex: 1,
    fontSize: 11.5,
    fontFamily: fontFamily.system,
  },
  linkedOrderFee: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  detailActionCol: {
    marginTop: 14,
    gap: 8,
  },
});

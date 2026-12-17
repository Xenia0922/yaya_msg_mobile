import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useNavigation } from '@react-navigation/native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { showDialog } from '../components/AppDialog';
import { useUiStore } from '../store';
import ScreenHeader from '../components/ScreenHeader';
import { HeaderAction } from '../components/HeaderAction';
import { Button } from '../components/Button';
import { SearchBar } from '../components/SearchBar';
import { Skeleton } from '../components/Skeleton';
import { PerfFlatList } from '../components/PerfFlatList';
import { ScalePressable } from '../components/Motion';
import { EmptyState, ErrorState } from '../components/StateViews';
import pocketApi from '../api/pocket48';
import { errorMessage, unwrapList } from '../utils/data';
import {
  canSelectInvoiceOrder,
  formatInvoiceCents,
  formatInvoiceCompanyName,
  resolveInvoiceOrderConfig,
  sumSelectedInvoiceCents,
  validateInvoiceOrderSelection,
  type InvoiceCompanyConfig,
} from '../utils/invoice';
import { usePalette, radiiAlias, fontFamily } from '../theme';
import { useI18n } from '../i18n';
import { GlassSurface } from '../components/GlassSurface';
import { GlassSegmented } from '../components/GlassSegmented';
import { useDockInset } from '../hooks/useDockInset';

const SAVED_PROFILE_KEY = 'yaya_invoice_saved_profile_v1';

type InvoiceStep = 'orders' | 'form';
type OrderStatusFilter = 'all' | 'selectable' | 'pending' | 'issued';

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

export default function InvoiceScreen() {
  const navigation = useNavigation<any>();
  const palette = usePalette();
  const { t } = useI18n();
  const bottomInset = useDockInset(20, false, 'InvoiceScreen');
  const showToast = useUiStore((state) => state.showToast);
  const statusLabels = useMemo(() => [t('可开票'), t('申请中'), t('已开票')], [t]);

  const [step, setStep] = useState<InvoiceStep>('orders');
  const [statusFilter, setStatusFilter] = useState<OrderStatusFilter>('selectable');
  const [searchQuery, setSearchQuery] = useState('');
  const [orders, setOrders] = useState<OrderItem[]>([]);
  const [configs, setConfigs] = useState<InvoiceCompanyConfig[]>([]);
  const [nextTime, setNextTime] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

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
  const nextTimeRef = useRef('');
  nextTimeRef.current = nextTime;

  useEffect(() => {
    let active = true;
    void AsyncStorage.getItem(SAVED_PROFILE_KEY)
      .then((raw) => {
        if (!active || !raw) return;
        let saved: any = null;
        try {
          saved = JSON.parse(raw);
        } catch {
          void AsyncStorage.removeItem(SAVED_PROFILE_KEY).catch(() => {});
          return;
        }
        if (!saved || typeof saved !== 'object') {
          void AsyncStorage.removeItem(SAVED_PROFILE_KEY).catch(() => {});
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
  }, []);

  const canInvoice = useMemo(() => orders.filter((o) => canSelectInvoiceOrder(o)).length, [orders]);
  const visibleOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return orders.filter((o) => {
      if (statusFilter === 'selectable' && !canSelectInvoiceOrder(o)) return false;
      if (statusFilter === 'pending' && (o.invoiceNo || o.invoiceStatus !== 1)) return false;
      if (statusFilter === 'issued' && !o.invoiceNo && o.invoiceStatus !== 2) return false;
      if (!q) return true;
      const hay = `${o.goodsName} ${o.summary} ${o.tradeTime} ${o.totalFee}`.toLowerCase();
      return hay.includes(q);
    });
  }, [orders, statusFilter, searchQuery]);

  const selectedOrders = useMemo(
    () => orders.filter((o) => o.selected && canSelectInvoiceOrder(o)),
    [orders],
  );
  const selectedCount = selectedOrders.length;
  const selectedTotalText = useMemo(
    () => formatInvoiceCents(sumSelectedInvoiceCents(selectedOrders)),
    [selectedOrders],
  );
  const selectedCompanyName = useMemo(() => {
    if (!selectedOrders.length) return '';
    return formatInvoiceCompanyName(selectedOrders[0], configs, t('主体'));
  }, [selectedOrders, configs, t]);

  const fetchOrders = useCallback(
    async (reset = true, isPull = false) => {
      if (reset) {
        if (isPull) setRefreshing(true);
        else setLoading(true);
        setError('');
      } else {
        setLoadingMore(true);
      }
      try {
        const cursor = reset ? '0' : nextTimeRef.current || '0';
        const [configRes, orderRes] = await Promise.all([
          reset ? pocketApi.getInvoiceConfig().catch(() => null) : Promise.resolve(null),
          pocketApi.getInvoiceOrderList(cursor),
        ]);
        if (configRes) {
          const parsedConfigs = normalizeConfigs(configRes);
          if (parsedConfigs.length) setConfigs(parsedConfigs);
        }
        const data = orderRes?.content || orderRes?.data || {};
        const list = unwrapList(data?.orderList || data?.list || data?.data || data);
        const nextCursor = String(data?.nextTime || '').trim();
        const mapped: OrderItem[] = (Array.isArray(list) ? list : []).map((item: any) => ({
          dataId: String(item.dataId || item.id || ''),
          goodsName: String(item.goodsName || item.name || item.summary || ''),
          summary: String(item.summary || ''),
          totalFee: String(item.totalFee || item.fee || '0'),
          tradeTime: String(item.tradeTime || item.time || ''),
          tradeTimeLong: String(item.tradeTimeLong || ''),
          invoiceStatus: Number(item.invoiceStatus ?? item.status ?? 0),
          invoiceNo: String(item.invoiceNo || ''),
          companyId: Number(item.companyId || 0),
          selected: false,
        }));
        setOrders((prev) => {
          if (reset) return mapped;
          const byId = new Map(prev.map((o) => [o.dataId, o]));
          for (const item of mapped) {
            if (!item.dataId) continue;
            const prevItem = byId.get(item.dataId);
            byId.set(
              item.dataId,
              prevItem
                ? { ...item, selected: prevItem.selected && canSelectInvoiceOrder(item) }
                : item,
            );
          }
          return Array.from(byId.values());
        });
        setNextTime(!nextCursor || nextCursor === cursor || mapped.length === 0 ? '' : nextCursor);
      } catch (e: any) {
        if (reset) setError(errorMessage(e));
        else showToast(errorMessage(e));
      } finally {
        if (reset) {
          setLoading(false);
          setRefreshing(false);
        } else {
          setLoadingMore(false);
        }
      }
    },
    [showToast],
  );

  useEffect(() => {
    void fetchOrders(true);
  }, [fetchOrders]);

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
    setOrders((prev) => prev.map((o) => (o.selected ? { ...o, selected: false } : o)));
  }, []);

  const clearFieldError = (field: string) => {
    if (invalidField === field) {
      setInvalidField('');
      setFormError('');
    }
  };

  const handleSubmit = async () => {
    setFormError('');
    setInvalidField('');
    if (!selectedOrders.length) {
      setFormError(t('请选择要开票的订单'));
      setStep('orders');
      showToast(t('请选择要开票的订单'));
      return;
    }
    const baseCompany = formatInvoiceCompanyName(selectedOrders[0], configs, t('主体'));
    if (
      selectedOrders.some((o) => formatInvoiceCompanyName(o, configs, t('主体')) !== baseCompany)
    ) {
      setFormError(t('订单开具公司不一致，无法合并开票'));
      return;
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
    if (!notifyEmail.trim()) {
      setInvalidField('notifyEmail');
      setFormError(t('请填写接收邮箱'));
      return;
    }
    if (!notifyMobile.trim()) {
      setInvalidField('notifyMobile');
      setFormError(t('请填写手机号'));
      return;
    }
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
        notifyEmail: notifyEmail.trim(),
        notifyMobile: notifyMobile.trim(),
      };
      void AsyncStorage.setItem(SAVED_PROFILE_KEY, JSON.stringify(payload)).catch(() => {});
      await pocketApi.applyElectronicInvoice({
        ...payload,
        orderDataId: selectedOrders.map((o) => o.dataId),
      });
      showToast(t('开票申请已提交'));
      setStep('orders');
      void fetchOrders(true);
    } catch (e: any) {
      showDialog(t('提交失败'), errorMessage(e));
    } finally {
      setSubmitting(false);
    }
  };

  const renderOrder = useCallback(
    ({ item }: { item: OrderItem }) => {
      const selectable = canSelectInvoiceOrder(item);
      const companyName = formatInvoiceCompanyName(item, configs, t('主体'));
      const incompatibleCompany =
        selectable &&
        !item.selected &&
        Boolean(selectedCompanyName) &&
        companyName !== selectedCompanyName;
      const disabled = !selectable;
      const selected = item.selected;
      const statusLabel = item.invoiceNo
        ? t('已开票')
        : statusLabels[item.invoiceStatus] || t('未知');
      const statusColor = selectable ? palette.success : palette.labelTertiary;
      const cfg = resolveInvoiceOrderConfig(item, configs);
      const metaText = [
        item.summary && item.summary !== item.goodsName ? item.summary : '',
        item.tradeTime,
        cfg?.saleName || companyName,
      ]
        .filter(Boolean)
        .join(' · ');

      return (
        <ScalePressable
          pressedScale={disabled ? 1 : 0.985}
          disabled={disabled}
          onPress={!disabled ? () => toggleOrder(item.dataId) : undefined}
          accessibilityRole="checkbox"
          accessibilityLabel={`${item.goodsName} ¥${item.totalFee} ${statusLabel}`}
          accessibilityState={{ checked: selected, disabled }}
        >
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
            </View>

            <View style={styles.orderRightCol}>
              <Text
                style={[styles.orderAmount, { color: selected ? palette.tint : palette.label }]}
              >
                ¥{item.totalFee}
              </Text>
              <View
                style={[
                  styles.statusPill,
                  {
                    backgroundColor: selectable ? palette.successSoft : palette.fill2,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.statusPillText,
                    { color: statusColor, opacity: !selectable ? 0.72 : 1 },
                  ]}
                >
                  {statusLabel}
                </Text>
              </View>
            </View>
          </GlassSurface>
        </ScalePressable>
      );
    },
    [configs, palette, selectedCompanyName, statusLabels, t, toggleOrder],
  );

  const inputStyle = (field: string) => [
    styles.input,
    {
      backgroundColor: palette.fill2,
      color: palette.label,
      borderColor: invalidField === field ? palette.danger : 'transparent',
    },
  ];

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
              loading={refreshing}
              onPress={() => void fetchOrders(true, true)}
            />
          }
        />

        <View style={styles.stepBarWrap}>
          <GlassSegmented
            role="chip"
            height={36}
            frostedOnly
            options={[
              { key: 'orders', label: t('可开票订单 ({count})', { count: canInvoice }) },
              { key: 'form', label: t('开票信息') },
            ]}
            value={step}
            onChange={(k) => setStep(k as InvoiceStep)}
          />
        </View>

        {step === 'orders' ? (
          <>
            <View style={styles.filterBlock}>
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
                onChange={(k) => setStatusFilter(k as OrderStatusFilter)}
              />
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
                  <RefreshControl
                    refreshing={refreshing}
                    onRefresh={() => void fetchOrders(true, true)}
                    tintColor={palette.tint}
                  />
                }
                ListEmptyComponent={
                  <EmptyState
                    icon="receipt-outline"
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
        ) : (
          <ScrollView
            contentContainerStyle={[styles.scroll, { paddingBottom: bottomInset }]}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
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
                  onChange={(k) => setBuyerType(Number(k) === 1 ? 1 : 0)}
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
                maxLength={80}
                returnKeyType="next"
              />

              {buyerType === 1 && (
                <>
                  <Text style={[styles.label, { color: palette.labelSecondary }]}>
                    {t('纳税人识别号')}
                  </Text>
                  <TextInput
                    style={inputStyle('buyerTaxNo')}
                    value={buyerTaxNo}
                    onChangeText={(v) => {
                      setBuyerTaxNo(v);
                      clearFieldError('buyerTaxNo');
                    }}
                    placeholder={t('输入纳税人识别号')}
                    placeholderTextColor={palette.labelTertiary}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    maxLength={24}
                    returnKeyType="next"
                  />
                  <Text style={[styles.label, { color: palette.labelSecondary }]}>
                    {t('企业地址')}
                  </Text>
                  <TextInput
                    style={inputStyle('enterprise')}
                    value={buyerAddress}
                    onChangeText={(v) => {
                      setBuyerAddress(v);
                      clearFieldError('enterprise');
                    }}
                    placeholder={t('输入企业地址')}
                    placeholderTextColor={palette.labelTertiary}
                    maxLength={120}
                    returnKeyType="next"
                  />
                  <Text style={[styles.label, { color: palette.labelSecondary }]}>
                    {t('企业电话')}
                  </Text>
                  <TextInput
                    style={inputStyle('enterprise')}
                    value={buyerPhone}
                    onChangeText={(v) => {
                      setBuyerPhone(v);
                      clearFieldError('enterprise');
                    }}
                    placeholder={t('输入企业电话')}
                    placeholderTextColor={palette.labelTertiary}
                    keyboardType="phone-pad"
                    maxLength={24}
                    returnKeyType="next"
                  />
                  <Text style={[styles.label, { color: palette.labelSecondary }]}>
                    {t('开户银行')}
                  </Text>
                  <TextInput
                    style={inputStyle('enterprise')}
                    value={buyerBankName}
                    onChangeText={(v) => {
                      setBuyerBankName(v);
                      clearFieldError('enterprise');
                    }}
                    placeholder={t('输入开户银行')}
                    placeholderTextColor={palette.labelTertiary}
                    maxLength={80}
                    returnKeyType="next"
                  />
                  <Text style={[styles.label, { color: palette.labelSecondary }]}>
                    {t('银行账号')}
                  </Text>
                  <TextInput
                    style={inputStyle('enterprise')}
                    value={buyerBankAccount}
                    onChangeText={(v) => {
                      setBuyerBankAccount(v);
                      clearFieldError('enterprise');
                    }}
                    placeholder={t('输入银行账号')}
                    placeholderTextColor={palette.labelTertiary}
                    keyboardType="numeric"
                    maxLength={32}
                    returnKeyType="next"
                  />
                </>
              )}

              <Text style={[styles.label, { color: palette.labelSecondary }]}>{t('接收邮箱')}</Text>
              <TextInput
                style={inputStyle('notifyEmail')}
                value={notifyEmail}
                onChangeText={(v) => {
                  setNotifyEmail(v);
                  clearFieldError('notifyEmail');
                }}
                placeholder={t('输入邮箱地址')}
                placeholderTextColor={palette.labelTertiary}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="email"
                maxLength={80}
                returnKeyType="next"
              />
              <Text style={[styles.label, { color: palette.labelSecondary }]}>{t('手机号')}</Text>
              <TextInput
                style={inputStyle('notifyMobile')}
                value={notifyMobile}
                onChangeText={(v) => {
                  setNotifyMobile(v);
                  clearFieldError('notifyMobile');
                }}
                placeholder={t('输入手机号')}
                placeholderTextColor={palette.labelTertiary}
                keyboardType="phone-pad"
                autoComplete="tel"
                maxLength={20}
                returnKeyType="done"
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
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  stepBarWrap: { paddingHorizontal: 16, marginBottom: 8 },
  filterBlock: { paddingHorizontal: 16, gap: 8, marginBottom: 8 },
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
  cardDisabled: { opacity: 0.55 },
  orderInfo: { flex: 1, minWidth: 0 },
  orderName: { fontSize: 14, fontFamily: fontFamily.system, fontWeight: '600', lineHeight: 19 },
  orderMeta: { fontSize: 11.5, fontFamily: fontFamily.system, marginTop: 3, lineHeight: 16 },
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
});

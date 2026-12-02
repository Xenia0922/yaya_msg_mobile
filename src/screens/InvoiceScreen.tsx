import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { showDialog } from '../components/AppDialog';
import { useUiStore } from '../store';
import ScreenHeader from '../components/ScreenHeader';
import { HeaderAction } from '../components/HeaderAction';
import { Button } from '../components/Button';
import { Pill } from '../components/Pill';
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
import { useDockInset } from '../hooks/useDockInset';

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
  const bottomInset = useDockInset(28, false, 'InvoiceScreen');
  const showToast = useUiStore((state) => state.showToast);
  const statusLabels = [t('可开票'), t('申请中'), t('已开票')];
  const [orders, setOrders] = useState<OrderItem[]>([]);
  const [configs, setConfigs] = useState<InvoiceCompanyConfig[]>([]);
  const [nextTime, setNextTime] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [invoiceableOnly, setInvoiceableOnly] = useState(false);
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
  const [submitting, setSubmitting] = useState(false);
  const nextTimeRef = useRef('');
  nextTimeRef.current = nextTime;

  const canInvoice = useMemo(() => orders.filter((o) => canSelectInvoiceOrder(o)).length, [orders]);
  const visibleOrders = useMemo(
    () => (invoiceableOnly ? orders.filter((o) => canSelectInvoiceOrder(o)) : orders),
    [orders, invoiceableOnly],
  );
  const selectedOrders = useMemo(() => orders.filter((o) => o.selected), [orders]);
  const selectedCount = selectedOrders.length;
  const selectedTotalText = useMemo(
    () => formatInvoiceCents(sumSelectedInvoiceCents(orders)),
    [orders],
  );
  const selectedCompanyName = useMemo(() => {
    if (!selectedOrders.length) return '';
    return formatInvoiceCompanyName(selectedOrders[0], configs, t('主体'));
  }, [selectedOrders, configs, t]);

  const fetchOrders = useCallback(
    async (reset = true) => {
      if (reset) {
        setLoading(true);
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
            byId.set(item.dataId, prevItem ? { ...item, selected: prevItem.selected } : item);
          }
          return Array.from(byId.values());
        });
        setNextTime(!nextCursor || nextCursor === cursor || mapped.length === 0 ? '' : nextCursor);
      } catch (e: any) {
        if (reset) setError(errorMessage(e));
        else showToast(errorMessage(e));
      } finally {
        if (reset) setLoading(false);
        else setLoadingMore(false);
      }
    },
    [showToast],
  );

  useEffect(() => {
    void fetchOrders(true);
  }, [fetchOrders]);

  const toggleOrder = (dataId: string) => {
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
  };

  const clearSelection = () => {
    setOrders((prev) => prev.map((o) => (o.selected ? { ...o, selected: false } : o)));
  };

  const handleSubmit = async () => {
    if (!selectedOrders.length) {
      showDialog(t('提示'), t('请选择要开票的订单'));
      return;
    }
    const baseCompany = formatInvoiceCompanyName(selectedOrders[0], configs, t('主体'));
    if (
      selectedOrders.some((o) => formatInvoiceCompanyName(o, configs, t('主体')) !== baseCompany)
    ) {
      showDialog(t('提示'), t('订单开具公司不一致，无法合并开票'));
      return;
    }
    if (!buyerName.trim()) {
      showDialog(t('提示'), t('请填写发票抬头'));
      return;
    }
    if (!notifyEmail.trim()) {
      showDialog(t('提示'), t('请填写接收邮箱'));
      return;
    }
    if (!notifyMobile.trim()) {
      showDialog(t('提示'), t('请填写手机号'));
      return;
    }
    const normalizedTaxNo = buyerTaxNo.trim().toUpperCase();
    if (buyerType === 1) {
      if (!/^[A-Z0-9]{6,20}$/.test(normalizedTaxNo)) {
        showDialog(t('提示'), t('请填写正确的纳税人识别号'));
        return;
      }
      if (
        !buyerAddress.trim() ||
        !buyerPhone.trim() ||
        !buyerBankName.trim() ||
        !buyerBankAccount.trim()
      ) {
        showDialog(t('提示'), t('请填写完整的企业开票信息'));
        return;
      }
    }
    setSubmitting(true);
    try {
      await pocketApi.applyElectronicInvoice({
        buyerType,
        buyerName: buyerName.trim(),
        buyerTaxNo: normalizedTaxNo,
        buyerAddress: buyerAddress.trim(),
        buyerPhone: buyerPhone.trim(),
        buyerBankName: buyerBankName.trim(),
        buyerBankAccount: buyerBankAccount.trim(),
        notifyEmail: notifyEmail.trim(),
        notifyMobile: notifyMobile.trim(),
        orderDataId: selectedOrders.map((o) => o.dataId),
      });
      showToast(t('开票申请已提交'));
      void fetchOrders(true);
    } catch (e: any) {
      showDialog(t('提交失败'), errorMessage(e));
    } finally {
      setSubmitting(false);
    }
  };

  const renderOrder = ({ item, index }: { item: OrderItem; index: number }) => {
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
      <GlassSurface
        key={item.dataId || `${item.tradeTime}-${index}`}
        radius={22}
        role="card"
        frostedOnly
        style={[
          styles.orderCard,
          {
            backgroundColor: 'transparent',
            borderColor: selected ? palette.tint : palette.innerStroke,
            borderWidth: StyleSheet.hairlineWidth,
          },
          (disabled || incompatibleCompany) && styles.cardDisabled,
        ]}
      >
        <Pressable
          onPress={!disabled ? () => toggleOrder(item.dataId) : undefined}
          disabled={disabled}
          style={styles.orderCardMain}
        >
          <View style={styles.orderInfo}>
            <Text style={[styles.orderName, { color: palette.label }]} numberOfLines={2}>
              {item.goodsName}
            </Text>
            <Text style={[styles.orderMeta, { color: palette.labelSecondary }]} numberOfLines={2}>
              {metaText}
            </Text>
          </View>

          <Text style={[styles.orderAmount, { color: selected ? palette.tint : palette.label }]}>
            ¥{item.totalFee}
          </Text>

          <View
            style={[
              styles.statusPill,
              {
                backgroundColor: selectable ? 'rgba(52,199,89,0.14)' : palette.fill2,
              },
            ]}
          >
            <Text
              style={[
                styles.statusPillText,
                { color: statusColor, opacity: !selectable ? 0.65 : 1 },
              ]}
            >
              {statusLabel}
            </Text>
          </View>
        </Pressable>

        {!disabled ? (
          <Pill
            label={selected ? t('已选') : t('去开票')}
            selected={selected}
            onPress={() => toggleOrder(item.dataId)}
            style={styles.actionPill}
          />
        ) : (
          <View
            style={[
              styles.checkbox,
              {
                borderColor: palette.labelTertiary,
                backgroundColor: 'transparent',
                width: 24,
                height: 24,
              },
            ]}
          />
        )}
      </GlassSurface>
    );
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
          right={<HeaderAction label={t('刷新')} onPress={() => void fetchOrders(true)} />}
        />
        {orders.length > 0 ? (
          <GlassSurface
            radius={18}
            role="card"
            style={[
              styles.summaryBar,
              {
                backgroundColor: 'transparent',
                borderColor: selectedCount > 0 ? palette.tint : palette.hairline,
              },
            ]}
          >
            <View style={styles.summaryLeft}>
              <View style={styles.summaryLeftText}>
                <View style={styles.summaryCountRow}>
                  <Text
                    style={[styles.summaryLabel, { color: palette.labelSecondary }]}
                    numberOfLines={1}
                  >
                    {selectedCount > 0
                      ? t('已选 {count} 单', { count: selectedCount })
                      : t('可开票订单 ({count})', { count: canInvoice })}
                  </Text>
                  {selectedCount > 0 ? (
                    <Pressable
                      onPress={clearSelection}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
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
                {selectedCompanyName ? (
                  <Text
                    style={[styles.summaryCompany, { color: palette.labelTertiary }]}
                    numberOfLines={1}
                  >
                    {selectedCompanyName}
                  </Text>
                ) : null}
              </View>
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
        ) : null}
        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingBottom: bottomInset }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.sectionHeaderRow}>
            <Text style={[styles.sectionTitle, { color: palette.label, marginBottom: 0 }]}>
              {t('可开票订单 ({count})', { count: canInvoice })}
            </Text>
            <Pill
              label={t('只显示可开票')}
              selected={invoiceableOnly}
              onPress={() => setInvoiceableOnly((v) => !v)}
            />
          </View>
          {error ? (
            <ErrorState
              title={t('加载失败')}
              hint={error}
              onAction={() => void fetchOrders(true)}
            />
          ) : null}
          {visibleOrders.map((item, index) => renderOrder({ item, index }))}
          {!loading && visibleOrders.length === 0 && !error ? (
            <EmptyState
              icon="receipt-outline"
              title={invoiceableOnly ? t('暂无可开票订单') : t('暂无订单')}
            />
          ) : null}
          {nextTime ? (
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
          ) : null}

          <GlassSurface
            radius={22}
            role="card"
            style={[
              styles.formCard,
              {
                backgroundColor: 'transparent',
                borderColor: palette.hairline,
              },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: palette.label }]}>{t('开票信息')}</Text>

            <View style={styles.typeRow}>
              <Pill
                label={t('个人')}
                selected={buyerType === 0}
                onPress={() => setBuyerType(0)}
                style={styles.typeBtn}
              />
              <Pill
                label={t('企业')}
                selected={buyerType === 1}
                onPress={() => setBuyerType(1)}
                style={styles.typeBtn}
              />
            </View>

            <Text style={[styles.label, { color: palette.labelSecondary }]}>{t('发票抬头')}</Text>
            <TextInput
              style={[
                styles.input,
                styles.fillInput,
                { backgroundColor: palette.fill2, color: palette.label },
              ]}
              value={buyerName}
              onChangeText={setBuyerName}
              placeholder={t('输入发票抬头')}
              placeholderTextColor={palette.labelTertiary}
            />

            {buyerType === 1 && (
              <>
                <Text style={[styles.label, { color: palette.labelSecondary }]}>
                  {t('纳税人识别号')}
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    styles.fillInput,
                    { backgroundColor: palette.fill2, color: palette.label },
                  ]}
                  value={buyerTaxNo}
                  onChangeText={setBuyerTaxNo}
                  placeholder={t('输入纳税人识别号')}
                  placeholderTextColor={palette.labelTertiary}
                  autoCapitalize="characters"
                />
                <Text style={[styles.label, { color: palette.labelSecondary }]}>
                  {t('企业地址')}
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    styles.fillInput,
                    { backgroundColor: palette.fill2, color: palette.label },
                  ]}
                  value={buyerAddress}
                  onChangeText={setBuyerAddress}
                  placeholder={t('输入企业地址')}
                  placeholderTextColor={palette.labelTertiary}
                />
                <Text style={[styles.label, { color: palette.labelSecondary }]}>
                  {t('企业电话')}
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    styles.fillInput,
                    { backgroundColor: palette.fill2, color: palette.label },
                  ]}
                  value={buyerPhone}
                  onChangeText={setBuyerPhone}
                  placeholder={t('输入企业电话')}
                  placeholderTextColor={palette.labelTertiary}
                  keyboardType="phone-pad"
                />
                <Text style={[styles.label, { color: palette.labelSecondary }]}>
                  {t('开户银行')}
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    styles.fillInput,
                    { backgroundColor: palette.fill2, color: palette.label },
                  ]}
                  value={buyerBankName}
                  onChangeText={setBuyerBankName}
                  placeholder={t('输入开户银行')}
                  placeholderTextColor={palette.labelTertiary}
                />
                <Text style={[styles.label, { color: palette.labelSecondary }]}>
                  {t('银行账号')}
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    styles.fillInput,
                    { backgroundColor: palette.fill2, color: palette.label },
                  ]}
                  value={buyerBankAccount}
                  onChangeText={setBuyerBankAccount}
                  placeholder={t('输入银行账号')}
                  placeholderTextColor={palette.labelTertiary}
                  keyboardType="numeric"
                />
              </>
            )}

            <Text style={[styles.label, { color: palette.labelSecondary }]}>{t('接收邮箱')}</Text>
            <TextInput
              style={[
                styles.input,
                styles.fillInput,
                { backgroundColor: palette.fill2, color: palette.label },
              ]}
              value={notifyEmail}
              onChangeText={setNotifyEmail}
              placeholder={t('输入邮箱地址')}
              placeholderTextColor={palette.labelTertiary}
              keyboardType="email-address"
            />
            <Text style={[styles.label, { color: palette.labelSecondary }]}>{t('手机号')}</Text>
            <TextInput
              style={[
                styles.input,
                styles.fillInput,
                { backgroundColor: palette.fill2, color: palette.label },
              ]}
              value={notifyMobile}
              onChangeText={setNotifyMobile}
              placeholder={t('输入手机号')}
              placeholderTextColor={palette.labelTertiary}
              keyboardType="phone-pad"
            />

            <View style={[styles.formSummaryRow, { borderTopColor: palette.hairline }]}>
              <View style={styles.formSummaryLeft}>
                <Text style={[styles.formSummaryCount, { color: palette.labelSecondary }]}>
                  {selectedCount > 0
                    ? t('已选 {count} 单', { count: selectedCount })
                    : t('请选择要开票的订单')}
                </Text>
                {selectedCompanyName ? (
                  <Text
                    style={[styles.formSummaryCompany, { color: palette.labelTertiary }]}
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
                    styles.formSummaryAmount,
                    { color: selectedCount > 0 ? palette.tint : palette.label },
                  ]}
                >
                  ¥{selectedTotalText}
                </Text>
              </View>
            </View>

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
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  summaryBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginHorizontal: 16,
    marginTop: 4,
    marginBottom: 4,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 18,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  summaryLeft: { flex: 1, minWidth: 0, paddingRight: 8 },
  summaryLeftText: { gap: 2, minWidth: 0 },
  summaryCountRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 },
  summaryLabel: { fontSize: 13, fontFamily: fontFamily.system, fontWeight: '600' },
  summaryCompany: { fontSize: 11, fontFamily: fontFamily.system },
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
    fontSize: 17,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  scroll: { paddingHorizontal: 16, paddingTop: 10 },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  sectionTitle: { fontSize: 15, fontFamily: fontFamily.system, fontWeight: '800', marginBottom: 8 },
  orderCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: radiiAlias.card,
    borderCurve: 'continuous',
    padding: 12,
    marginBottom: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  orderCardMain: { flex: 1, flexDirection: 'row', alignItems: 'center', minWidth: 0 },
  cardDisabled: { opacity: 0.5 },
  orderInfo: { flex: 1, minWidth: 0, paddingRight: 8 },
  orderName: { fontSize: 13, fontFamily: fontFamily.system, fontWeight: '600' },
  orderMeta: { fontSize: 11, marginTop: 3 },
  orderAmount: {
    flexShrink: 0,
    fontSize: 15,
    fontWeight: '800',
    marginRight: 10,
    fontVariant: ['tabular-nums'],
  },
  statusPill: {
    flexShrink: 0,
    borderRadius: radiiAlias.chip,
    borderCurve: 'continuous',
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  statusPillText: { fontSize: 10, fontFamily: fontFamily.system, fontWeight: '700' },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 7,
    borderCurve: 'continuous',
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 0,
  },
  actionPill: { flexShrink: 0, marginLeft: 10 },
  loadMoreBtn: { marginTop: 6, marginBottom: 4 },
  formCard: {
    marginTop: 12,
    padding: 14,
    borderRadius: radiiAlias.card,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  typeRow: { flexDirection: 'row', marginBottom: 12, gap: 6 },
  typeBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radiiAlias.button,
    borderCurve: 'continuous',
  },
  label: { fontSize: 13, fontWeight: '600', marginBottom: 4, marginTop: 8 },
  input: {
    padding: 10,
    borderRadius: radiiAlias.input,
    borderCurve: 'continuous',
    fontSize: 14,
    fontFamily: fontFamily.system,
  },
  fillInput: {},
  formSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  formSummaryLeft: { flex: 1, minWidth: 0, paddingRight: 8, gap: 2 },
  formSummaryCount: { fontSize: 13, fontFamily: fontFamily.system, fontWeight: '600' },
  formSummaryCompany: { fontSize: 11, fontFamily: fontFamily.system },
  formSummaryAmount: {
    fontSize: 16,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  submitBtn: { marginTop: 12 },
});

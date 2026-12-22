export interface InvoiceCompanyConfig {
  companyId: number;
  saleName: string;
  defaultFlag?: number;
  maxFee?: number;
}

export interface InvoiceOrderLike {
  dataId?: string;
  companyId?: string | number;
  invoiceStatus?: number;
  invoiceNo?: string;
  totalFee?: string | number | null;
  selected?: boolean;
}

export type InvoiceRecordStatusKind = 'success' | 'pending' | 'failed' | 'unknown';

export interface InvoiceRecord {
  invoiceId: string;
  invoiceNo: string;
  buyerName: string;
  buyerTaxNo: string;
  totalFee: string;
  applyTime: string;
  successTime: string;
  invoiceStatus: string;
  statusKind: InvoiceRecordStatusKind;
  invoicePdfUrl: string;
  saleName: string;
  companyId: number;
  notifyEmail: string;
  notifyMobile: string;
  failReason: string;
}

export type OrderInvoiceBucket = 'selectable' | 'pending' | 'issued' | 'failed';

export interface ResolvedOrderInvoiceStatus {
  bucket: OrderInvoiceBucket;
  label: string;
  record?: InvoiceRecord;
}

export function parseInvoiceFeeCents(raw: string | number | null | undefined): number {
  const cleaned = String(raw ?? '')
    .replace(/[¥￥,\s]/g, '')
    .trim();
  if (!cleaned) return 0;
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 100);
}

export function sumSelectedInvoiceCents(
  orders: ReadonlyArray<{ selected?: boolean; totalFee?: string | number | null }>,
): number {
  let totalCents = 0;
  for (const order of orders) {
    if (!order?.selected) continue;
    totalCents += parseInvoiceFeeCents(order.totalFee);
  }
  return totalCents;
}

export function formatInvoiceCents(cents: number): string {
  if (!Number.isFinite(cents) || cents <= 0) return '0.00';
  return (Math.round(cents) / 100).toFixed(2);
}

export function canSelectInvoiceOrder(order: InvoiceOrderLike | null | undefined): boolean {
  if (!order) return false;
  const id = String(order.dataId || '').trim();
  const invoiceNo = String(order.invoiceNo || '').trim();
  return Boolean(id && !invoiceNo && Number(order.invoiceStatus ?? 0) === 0);
}

export function resolveInvoiceOrderConfig(
  order: InvoiceOrderLike | null | undefined,
  configs: ReadonlyArray<InvoiceCompanyConfig>,
): InvoiceCompanyConfig | null {
  if (!order || !Array.isArray(configs) || configs.length === 0) return null;
  const cid = Number(order.companyId || 0);
  if (cid > 0) {
    const matched = configs.find((c) => Number(c.companyId) === cid);
    if (matched) return matched;
  }
  return configs.find((c) => Number(c.defaultFlag) === 1) || null;
}

export function formatInvoiceCompanyName(
  order: InvoiceOrderLike | null | undefined,
  configs: ReadonlyArray<InvoiceCompanyConfig>,
  fallbackPrefix = '主体',
): string {
  if (!order) return '';
  const cfg = resolveInvoiceOrderConfig(order, configs);
  const saleName = String(cfg?.saleName || '').trim();
  if (saleName) return saleName;
  const cid = Number(order.companyId || 0);
  return cid > 0 ? `${fallbackPrefix} ${cid}` : '';
}

export function orderCompanyKey(
  order: InvoiceOrderLike,
  configs: ReadonlyArray<InvoiceCompanyConfig>,
): string {
  const cfg = resolveInvoiceOrderConfig(order, configs);
  const saleName = String(cfg?.saleName || '').trim();
  if (saleName) return saleName;
  const cid = Number(order.companyId || 0);
  return cid > 0 ? String(cid) : '';
}

export type InvoiceSelectionValidation =
  | { ok: true }
  | { ok: false; reason: 'DIFFERENT_COMPANY'; currentCompany: string; candidateCompany: string }
  | { ok: false; reason: 'EXCEEDS_MAX_FEE'; maxFee: number };

export function validateInvoiceOrderSelection(
  selectedOrders: ReadonlyArray<InvoiceOrderLike>,
  candidate: InvoiceOrderLike,
  configs: ReadonlyArray<InvoiceCompanyConfig>,
): InvoiceSelectionValidation {
  const candidateCompany = orderCompanyKey(candidate, configs);
  for (const existing of selectedOrders) {
    const existingCompany = orderCompanyKey(existing, configs);
    if (existingCompany !== candidateCompany) {
      return {
        ok: false,
        reason: 'DIFFERENT_COMPANY',
        currentCompany: existingCompany,
        candidateCompany,
      };
    }
  }

  const candidateCfg = resolveInvoiceOrderConfig(candidate, configs);
  const maxFee = Number(candidateCfg?.maxFee) || 0;
  if (maxFee > 0) {
    const nextCents =
      sumSelectedInvoiceCents(
        selectedOrders.map((o) => ({ selected: true, totalFee: o.totalFee })),
      ) + parseInvoiceFeeCents(candidate.totalFee);
    if (nextCents > Math.round(maxFee * 100)) {
      return { ok: false, reason: 'EXCEEDS_MAX_FEE', maxFee };
    }
  }

  return { ok: true };
}

const INVOICE_MIN_YEAR = 2020;
const INVOICE_MIN_MONTH = 1;
const YEAR_MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function getCurrentYearMonth(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function formatInvoiceMonthLabel(yearMonth: string): string {
  const value = String(yearMonth ?? '').trim();
  if (!value) return '最近一个月';
  if (value === 'ALL') return '全部历史';
  const match = YEAR_MONTH_RE.exec(value);
  if (match) return `${match[1]}年${match[2]}月`;
  return value;
}

export function shiftInvoiceYearMonth(
  yearMonth: string,
  deltaMonths: number,
  now: Date = new Date(),
): string {
  const maxYm = getCurrentYearMonth(now);
  const maxMatch = YEAR_MONTH_RE.exec(maxYm);
  const maxTotal = maxMatch
    ? Number(maxMatch[1]) * 12 + (Number(maxMatch[2]) - 1)
    : now.getFullYear() * 12 + now.getMonth();
  const minTotal = INVOICE_MIN_YEAR * 12 + (INVOICE_MIN_MONTH - 1);

  const match = YEAR_MONTH_RE.exec(String(yearMonth ?? '').trim());
  const baseTotal = match ? Number(match[1]) * 12 + (Number(match[2]) - 1) : maxTotal;
  const delta = Number.isFinite(deltaMonths) ? Math.trunc(deltaMonths) : 0;
  const clamped = Math.min(maxTotal, Math.max(minTotal, baseTotal + delta));
  const year = Math.floor(clamped / 12);
  const month = (clamped % 12) + 1;
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function getInvoiceHistoryMonths(monthsBack = 12, now: Date = new Date()): string[] {
  const count = Number.isFinite(monthsBack) ? Math.trunc(monthsBack) : 0;
  if (count <= 0) return [];
  const currentYm = getCurrentYearMonth(now);
  const curMatch = YEAR_MONTH_RE.exec(currentYm);
  let year = curMatch ? Number(curMatch[1]) : now.getFullYear();
  let month = curMatch ? Number(curMatch[2]) : now.getMonth() + 1;
  const months: string[] = [];

  while (
    months.length < count &&
    (year > INVOICE_MIN_YEAR || (year === INVOICE_MIN_YEAR && month >= INVOICE_MIN_MONTH))
  ) {
    months.push(`${year}-${String(month).padStart(2, '0')}`);
    month -= 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
  }

  return months;
}

export function classifyInvoiceRecordStatus(
  rawStatus: unknown,
  pdfUrl = '',
): InvoiceRecordStatusKind {
  const text = String(rawStatus ?? '').trim();
  const upper = text.toUpperCase();
  if (
    /失败|作废|冲红|驳回|拒绝|取消|异常|FAIL|ERROR|CANCEL|VOID|REJECT/.test(upper) ||
    text === '3' ||
    text === '-1'
  ) {
    return 'failed';
  }
  if (
    /成功|已开票|已完成|已发|SUCCESS|ISSUED|DONE/.test(upper) ||
    text === '2' ||
    (Boolean(String(pdfUrl || '').trim()) && !/开票中|申请中|处理中|审核中|排队/.test(text))
  ) {
    return 'success';
  }
  if (
    /开票中|申请中|处理中|待开票|审核中|排队|队列|PENDING|PROCESSING|APPLY/.test(upper) ||
    text === '0' ||
    text === '1'
  ) {
    return 'pending';
  }
  return 'unknown';
}

function formatInvoiceRecordStatusLabel(rawStatus: unknown, kind: InvoiceRecordStatusKind): string {
  const text = String(rawStatus ?? '').trim();
  if (text && !/^-?\d+$/.test(text)) return text;
  if (kind === 'success') return '开票成功';
  if (kind === 'pending') return '开票中';
  if (kind === 'failed') return '开票失败';
  return text ? `状态 ${text}` : '未知';
}

export function normalizeInvoiceRecords(raw: unknown): InvoiceRecord[] {
  const root = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const content = root.content ?? root.data ?? root;
  const list = Array.isArray(content?.data)
    ? content.data
    : Array.isArray(content?.list)
      ? content.list
      : Array.isArray(content?.invoiceList)
        ? content.invoiceList
        : Array.isArray(content)
          ? content
          : [];

  const out: InvoiceRecord[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const invoiceId = String(item.invoiceId ?? item.id ?? item.dataId ?? '').trim();
    const invoiceNo = String(item.invoiceNo ?? item.orderNo ?? item.applyNo ?? '').trim();
    const key = invoiceNo || invoiceId;
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const invoicePdfUrl = String(
      item.invoicePdfUrl ?? item.pdfUrl ?? item.invoiceUrl ?? item.downloadUrl ?? '',
    ).trim();
    const rawStatus = item.invoiceStatus ?? item.status ?? item.state ?? '';
    const statusKind = classifyInvoiceRecordStatus(rawStatus, invoicePdfUrl);

    out.push({
      invoiceId,
      invoiceNo,
      buyerName: String(item.buyerName ?? item.title ?? item.invoiceTitle ?? '').trim(),
      buyerTaxNo: String(item.buyerTaxNo ?? item.taxNo ?? '').trim(),
      totalFee: String(item.totalFee ?? item.amount ?? item.fee ?? '0').trim(),
      applyTime: String(item.applyTime ?? item.createTime ?? item.invoiceTime ?? '').trim(),
      successTime: String(item.successTime ?? item.issueTime ?? item.finishTime ?? '').trim(),
      invoiceStatus: formatInvoiceRecordStatusLabel(rawStatus, statusKind),
      statusKind,
      invoicePdfUrl,
      saleName: String(item.saleName ?? item.companyName ?? item.sellerName ?? '').trim(),
      companyId: Number(item.companyId || 0) || 0,
      notifyEmail: String(item.notifyEmail ?? item.email ?? '').trim(),
      notifyMobile: String(item.notifyMobile ?? item.mobile ?? item.phone ?? '').trim(),
      failReason: String(item.failReason ?? item.reason ?? item.remark ?? item.errMsg ?? '').trim(),
    });
  }
  return out;
}

export function extractNextInvoiceCursor(
  raw: unknown,
  prevCursor: string,
  pageRecords: ReadonlyArray<InvoiceRecord>,
): string {
  if (!pageRecords.length) return '';
  const root = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const content = root.content ?? root.data ?? root;
  const rawNext = String(
    content?.nextInvoiceId ?? content?.nextId ?? content?.nextTime ?? '',
  ).trim();
  if (!rawNext || rawNext === '0' || rawNext === String(prevCursor || '').trim()) return '';
  return rawNext;
}

export function resolveOrderInvoiceStatus(
  order: InvoiceOrderLike | null | undefined,
  recordByNo: ReadonlyMap<string, InvoiceRecord>,
): ResolvedOrderInvoiceStatus {
  if (!order) return { bucket: 'issued', label: '未知' };
  if (canSelectInvoiceOrder(order)) {
    return { bucket: 'selectable', label: '可开票' };
  }
  const invoiceNo = String(order.invoiceNo || '').trim();
  const record = invoiceNo ? recordByNo.get(invoiceNo) : undefined;
  if (record) {
    if (record.statusKind === 'pending') {
      return { bucket: 'pending', label: record.invoiceStatus || '开票中', record };
    }
    if (record.statusKind === 'failed') {
      return { bucket: 'failed', label: record.invoiceStatus || '开票失败', record };
    }
    if (record.statusKind === 'success') {
      return { bucket: 'issued', label: '已开票', record };
    }
  }
  const st = Number(order.invoiceStatus ?? 0);
  if (st === 2) return { bucket: 'issued', label: '已开票', record };
  if (st === 3 || st === -1) return { bucket: 'failed', label: '开票失败', record };
  if (st === 1 && !invoiceNo) return { bucket: 'pending', label: '申请中', record };
  if (invoiceNo) return { bucket: 'issued', label: '已开票', record };
  return { bucket: 'pending', label: '申请中', record };
}

export function resolveRecordCompanyName(
  record: InvoiceRecord,
  orders: ReadonlyArray<InvoiceOrderLike>,
  configs: ReadonlyArray<InvoiceCompanyConfig>,
  fallbackPrefix = '主体',
): string {
  if (record.saleName) return record.saleName;
  if (record.companyId > 0) {
    return formatInvoiceCompanyName({ companyId: record.companyId }, configs, fallbackPrefix);
  }
  if (record.invoiceNo) {
    const matchedOrder = orders.find(
      (o) => String(o?.invoiceNo || '').trim() === record.invoiceNo,
    );
    if (matchedOrder) {
      return formatInvoiceCompanyName(matchedOrder, configs, fallbackPrefix);
    }
  }
  return '';
}

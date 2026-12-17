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

function orderCompanyKey(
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

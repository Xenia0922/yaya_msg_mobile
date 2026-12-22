import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = readFileSync(new URL('../src/utils/invoice.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const module = { exports: {} };
vm.runInNewContext(code, { module, exports: module.exports });
const {
  parseInvoiceFeeCents,
  sumSelectedInvoiceCents,
  formatInvoiceCents,
  canSelectInvoiceOrder,
  resolveInvoiceOrderConfig,
  formatInvoiceCompanyName,
  validateInvoiceOrderSelection,
  orderCompanyKey,
  getCurrentYearMonth,
  formatInvoiceMonthLabel,
  shiftInvoiceYearMonth,
  getInvoiceHistoryMonths,
  classifyInvoiceRecordStatus,
  normalizeInvoiceRecords,
  extractNextInvoiceCursor,
  resolveOrderInvoiceStatus,
  resolveRecordCompanyName,
} = module.exports;

assert.equal(parseInvoiceFeeCents('68'), 6800);
assert.equal(parseInvoiceFeeCents('¥1,234.50'), 123450);
assert.equal(parseInvoiceFeeCents('￥0.1'), 10);
assert.equal(parseInvoiceFeeCents('-10'), 0);
assert.equal(parseInvoiceFeeCents('invalid'), 0);
assert.equal(parseInvoiceFeeCents(null), 0);

const orders = [
  { selected: true, totalFee: '0.1' },
  { selected: true, totalFee: '0.2' },
  { selected: false, totalFee: '999.00' },
  { selected: true, totalFee: '¥1,000.55' },
  { selected: true, totalFee: '' },
];
const totalCents = sumSelectedInvoiceCents(orders);
assert.equal(totalCents, 100085);
assert.equal(formatInvoiceCents(totalCents), '1000.85');
assert.equal(formatInvoiceCents(0), '0.00');
assert.equal(formatInvoiceCents(-5), '0.00');

const configs = [
  { companyId: 1, saleName: '上海丝芭演艺管理有限公司', defaultFlag: 1, maxFee: 100 },
  { companyId: 2, saleName: '重庆美踏创宇人工智能科技有限公司', defaultFlag: 0, maxFee: 500 },
];
const o1 = { dataId: 'd1', companyId: 1, invoiceStatus: 0, invoiceNo: '', totalFee: '48.00' };
const o2 = { dataId: 'd2', companyId: 1, invoiceStatus: 0, invoiceNo: '', totalFee: '5.00' };
const o3 = { dataId: 'd3', companyId: 2, invoiceStatus: 0, invoiceNo: '', totalFee: '30.00' };
const o4 = { dataId: 'd4', companyId: 1, invoiceStatus: 0, invoiceNo: '', totalFee: '60.00' };
const oDone = {
  dataId: 'd5',
  companyId: 1,
  invoiceStatus: 0,
  invoiceNo: 'INV123',
  totalFee: '10.00',
};

assert.equal(canSelectInvoiceOrder(o1), true);
assert.equal(canSelectInvoiceOrder(oDone), false);
assert.equal(resolveInvoiceOrderConfig(o3, configs)?.saleName, '重庆美踏创宇人工智能科技有限公司');
assert.equal(formatInvoiceCompanyName(o1, configs), '上海丝芭演艺管理有限公司');
assert.equal(
  formatInvoiceCompanyName({ dataId: 'dx', companyId: 99 }, configs),
  '上海丝芭演艺管理有限公司',
);
assert.equal(formatInvoiceCompanyName({ dataId: 'dy', companyId: 99 }, []), '主体 99');

assert.equal(validateInvoiceOrderSelection([o1], o2, configs).ok, true);
assert.equal(validateInvoiceOrderSelection([o1], o3, configs).reason, 'DIFFERENT_COMPANY');
assert.equal(validateInvoiceOrderSelection([o1], o4, configs).reason, 'EXCEEDS_MAX_FEE');

// 月份工具与开票主体 key 回归测试
const fixedNow = new Date(2026, 11, 21); // 2026-12-21
assert.equal(getCurrentYearMonth(fixedNow), '2026-12');
assert.equal(formatInvoiceMonthLabel(''), '最近一个月');
assert.equal(formatInvoiceMonthLabel('ALL'), '全部历史');
assert.equal(formatInvoiceMonthLabel('2026-08'), '2026年08月');
assert.equal(shiftInvoiceYearMonth('2026-12', -1, fixedNow), '2026-11');
assert.equal(shiftInvoiceYearMonth('2026-12', 1, fixedNow), '2026-12', '不能超过当前月份');
assert.equal(shiftInvoiceYearMonth('2020-01', -1, fixedNow), '2020-01', '不能早于 2020-01');
assert.equal(shiftInvoiceYearMonth('2026-01', -1, fixedNow), '2025-12', '跨年回退应正确');
const hist = Array.from(getInvoiceHistoryMonths(3, fixedNow));
assert.deepEqual(hist, ['2026-12', '2026-11', '2026-10']);
assert.equal(orderCompanyKey(o1, []), '1');
assert.equal(orderCompanyKey(o3, []), '2');
assert.notEqual(orderCompanyKey(o1, []), orderCompanyKey(o3, []));

// 官方开票记录列表解析与订单状态联动测试
assert.equal(classifyInvoiceRecordStatus('开票成功'), 'success');
assert.equal(classifyInvoiceRecordStatus('开票中'), 'pending');
assert.equal(classifyInvoiceRecordStatus('开票失败'), 'failed');
assert.equal(classifyInvoiceRecordStatus('', 'https://fp.example.com/a.pdf'), 'success');

const rawRecordResp = {
  status: 200,
  content: {
    nextInvoiceId: '9988',
    data: [
      {
        invoiceId: '1001',
        invoiceNo: 'kd_2026122100000013',
        buyerName: '个人',
        totalFee: '35.00',
        applyTime: '2026-12-21 18:10:00',
        invoiceStatus: '开票中',
        invoicePdfUrl: '',
      },
      {
        invoiceId: '1002',
        invoiceNo: 'kd_2026121800000002',
        buyerName: '个人',
        totalFee: '100.00',
        applyTime: '2026-12-18 11:00:00',
        invoiceStatus: '开票成功',
        invoicePdfUrl: 'https://invoice.48.cn/pdf/1002.pdf',
      },
    ],
  },
};
const records = normalizeInvoiceRecords(rawRecordResp);
assert.equal(records.length, 2);
assert.equal(records[0].statusKind, 'pending');
assert.equal(records[1].statusKind, 'success');
assert.equal(records[1].invoicePdfUrl, 'https://invoice.48.cn/pdf/1002.pdf');
assert.equal(extractNextInvoiceCursor(rawRecordResp, '0', records), '9988');
assert.equal(extractNextInvoiceCursor(rawRecordResp, '9988', records), '');

const recordMap = new Map(records.map((r) => [r.invoiceNo, r]));
const cqPendingOrder = {
  dataId: 'd_cq_1',
  companyId: 2,
  invoiceStatus: 1,
  invoiceNo: 'kd_2026122100000013',
  totalFee: '30.00',
};
const cqDoneOrder = {
  dataId: 'd_cq_2',
  companyId: 2,
  invoiceStatus: 1,
  invoiceNo: 'kd_2026121800000002',
  totalFee: '100.00',
};
assert.equal(resolveOrderInvoiceStatus(cqPendingOrder, recordMap).bucket, 'pending');
assert.equal(resolveOrderInvoiceStatus(cqDoneOrder, recordMap).bucket, 'issued');
assert.equal(
  resolveRecordCompanyName(records[0], [cqPendingOrder, cqDoneOrder], configs),
  '重庆美踏创宇人工智能科技有限公司',
);

console.log('发票累计金额、开具公司、开票记录与月份筛选测试通过');

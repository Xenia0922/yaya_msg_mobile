import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const ts = createRequire(import.meta.url)('typescript');

const SEED_GIFTS = [
  { id: '1', name: '荧光棒', cost: 5 },
  { id: '5', name: '玫瑰花', cost: 100 },
  { id: '12', name: '鸡腿', cost: 10 },
];

function loadTsModule(relPath, extraRequires = {}, extraGlobals = {}) {
  const source = readFileSync(new URL(relPath, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(compiled, {
    module: mod,
    exports: mod.exports,
    require: (id) => {
      if (id in extraRequires) return extraRequires[id];
      throw new Error(`Unexpected require: ${id}`);
    },
    console,
    Date,
    Map,
    Set,
    Promise,
    JSON,
    Number,
    String,
    Array,
    Object,
    RegExp,
    Error,
    Math,
    ...extraGlobals,
  });
  return mod.exports;
}

const giftPricing = loadTsModule('../src/utils/giftPricing.ts', {
  '../constants': { POCKET_GIFT_DATA: SEED_GIFTS },
});

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * @param {{
 *   initialStorage?: Record<string, string> | null,
 *   token?: string,
 *   remoteImpl?: (url: any, options: any, timeoutMs: any) => Promise<any>,
 *   officialImpl?: (memberId: any, businessCode: any) => Promise<any>,
 *   nowImpl?: () => number,
 * }} [opts]
 */
function createCatalogHarness({
  initialStorage = null,
  token = 'test-token',
  remoteImpl,
  officialImpl,
  nowImpl = () => Date.now(),
} = {}) {
  const storage = new Map();
  if (initialStorage) {
    for (const [k, v] of Object.entries(initialStorage)) {
      storage.set(k, v);
    }
  }
  const calls = {
    remote: 0,
    official: /** @type {Array<{ memberId: any, businessCode: any }>} */ ([]),
    storageSet: /** @type {Array<{ key: any, value: any }>} */ ([]),
  };

  const mockDate = class extends Date {
    /** @param {...any} args */
    constructor(...args) {
      if (args.length === 0) super(nowImpl());
      else super(/** @type {any} */ (args[0]));
    }
    static now() {
      return nowImpl();
    }
  };

  const mod = loadTsModule(
    '../src/services/giftPriceCatalog.ts',
    {
      '@react-native-async-storage/async-storage': {
        __esModule: true,
        default: {
          async getItem(key) {
            return storage.has(key) ? storage.get(key) : null;
          },
          async setItem(key, value) {
            calls.storageSet.push({ key, value });
            storage.set(key, value);
          },
        },
      },
      '../api/pocket48': {
        __esModule: true,
        default: {
          async getOfficialGiftCatalog(memberId, businessCode) {
            calls.official.push({ memberId, businessCode });
            if (officialImpl) return officialImpl(memberId, businessCode);
            return { status: 200, content: [] };
          },
        },
      },
      '../store': {
        useSettingsStore: {
          getState: () => ({ settings: { p48Token: token } }),
        },
      },
      '../utils/network': {
        async fetchWithTimeout(url, options, timeoutMs) {
          calls.remote += 1;
          if (remoteImpl) return remoteImpl(url, options, timeoutMs);
          return {
            ok: false,
            status: 503,
            headers: { get: () => null },
            text: async () => '',
          };
        },
      },
      '../utils/pocketToken': {
        normalizePocketToken: (v) => String(v || '').trim(),
      },
      '../utils/giftPricing': giftPricing,
    },
    { Date: mockDate },
  );

  return { mod, storage, calls };
}

test('isScoringGift detects vote, score, typeId 888, free, and ticket gifts safely', () => {
  assert.equal(giftPricing.isScoringGift({ giftName: '荧光棒', money: 5 }), false);
  assert.equal(giftPricing.isScoringGift({ giftName: '鸡腿', cost: 10 }), false);
  assert.equal(giftPricing.isScoringGift({ giftName: '皇冠', money: 500 }), false);

  assert.equal(giftPricing.isScoringGift({ giftName: '应援票', money: 10 }), true);
  assert.equal(giftPricing.isScoringGift({ giftName: '投票券', money: 1 }), true);
  assert.equal(giftPricing.isScoringGift({ giftName: '积分礼包', money: 100 }), true);
  assert.equal(giftPricing.isScoringGift({ giftName: '免费荧光棒', money: 0 }), true);
  assert.equal(giftPricing.isScoringGift({ giftName: '星梦礼物', money: 0 }), true);
  assert.equal(giftPricing.isScoringGift({ giftName: '普通礼物', money: 10, isVote: 1 }), true);
  assert.equal(giftPricing.isScoringGift({ giftName: '普通礼物', money: 10, isVote: true }), true);
  assert.equal(giftPricing.isScoringGift({ giftName: '普通礼物', money: 10, typeId: 888 }), true);
  assert.equal(giftPricing.isScoringGift({ giftName: '普通礼物', money: 10, giftType: 2 }), true);
  assert.equal(giftPricing.isScoringGift(null), false);
});

test('extractOfficialCatalogRows filters invalid, backpack, scoring, and conflicting entries', () => {
  const groups = [
    {
      typeId: 888,
      giftList: [{ giftId: '99', giftName: '活动分组礼物', money: 50 }],
    },
    {
      typeId: 1,
      giftList: [
        { giftId: 101, giftName: '新星光', money: 66 },
        { giftId: '102', giftName: '背包礼物', money: 20, isPocketGift: 1 },
        { giftId: '103', giftName: '投票礼物', money: 10, isVote: 1 },
        { giftId: '104', giftName: '应援票', money: 1 },
        { giftId: '105', giftName: '零元免费', money: 0 },
        { giftId: '0', giftName: '无效ID', money: 10 },
        { giftId: '106', giftName: '小数价格', money: 12.5 },
        { giftId: 9007199254740993, giftName: '不安全整数ID', money: 10 },
        { giftId: '107', giftName: 'typeId888礼物', money: 10, typeId: 888 },
        // Same id:name with identical cost -> deduplicated cleanly
        { giftId: '108', giftName: '流星雨', money: 300 },
        { giftId: '108', giftName: '流星雨', money: 300 },
        // Same id:name with conflicting cost -> dropped completely
        { giftId: '109', giftName: '冲突礼物', money: 100 },
        { giftId: '109', giftName: '冲突礼物', money: 200 },
      ],
    },
  ];

  const rows = giftPricing.extractOfficialCatalogRows(groups);
  assert.deepEqual(plain(rows), [
    { id: '101', name: '新星光', cost: 66, source: 'official' },
    { id: '108', name: '流星雨', cost: 300, source: 'official' },
  ]);
});

test('mergeGiftPriceSnapshot keeps base unchanged when nothing changes and flags modified costs', () => {
  const base = giftPricing.createSeedGiftPriceSnapshot();
  const same = giftPricing.mergeGiftPriceSnapshot(
    base,
    [{ giftId: '1', giftName: '荧光棒', money: 5 }],
    Date.parse('2026-01-01T00:00:00.000Z'),
  );
  assert.equal(same, base);

  const updated = giftPricing.mergeGiftPriceSnapshot(
    base,
    [
      { giftId: '1', giftName: '荧光棒', money: 8 },
      { giftId: '999', giftName: '宇宙蛋糕', money: 520 },
    ],
    Date.parse('2026-02-01T00:00:00.000Z'),
  );
  assert.notEqual(updated, base);
  assert.equal(updated.updatedAt, '2026-02-01T00:00:00.000Z');
  const stick = updated.prices.find((p) => p.id === '1');
  assert.equal(stick.cost, 8);
  assert.equal(stick.source, 'official');
  assert.equal(stick.requiresDateReview, true);
  assert.deepEqual(plain(updated.prices.find((p) => p.id === '999')), {
    id: '999',
    name: '宇宙蛋糕',
    cost: 520,
    source: 'official',
  });
});

test('resolveGiftUnitCostFromSnapshot prioritizes id+name, unique id, exact name, then seed fallback', () => {
  const snapshot = {
    updatedAt: '2026-03-01T00:00:00.000Z',
    prices: [
      { id: '10', name: '星辰', cost: 500, source: 'remote' },
      { id: '10', name: '星辰Pro', cost: 800, source: 'official' },
      { id: '20', name: '独角兽', cost: 999, source: 'remote' },
      { id: '21', name: '独角兽', cost: 1200, source: 'remote' },
      { id: '30', name: '唯一ID礼物', cost: 250, source: 'official' },
      { id: '31', name: '唯一名称礼物', cost: 320, source: 'official' },
    ],
  };

  // Exact id + name
  assert.equal(
    giftPricing.resolveGiftUnitCostFromSnapshot(snapshot, { giftId: '10', giftName: '星辰Pro' }),
    800,
  );
  // Ambiguous id with unknown name -> null
  assert.equal(
    giftPricing.resolveGiftUnitCostFromSnapshot(snapshot, { giftId: '10', giftName: '未知' }),
    null,
  );
  // Unique id
  assert.equal(
    giftPricing.resolveGiftUnitCostFromSnapshot(snapshot, { id: '30', name: '改名后' }),
    250,
  );
  // Exact unique name
  assert.equal(
    giftPricing.resolveGiftUnitCostFromSnapshot(snapshot, { giftName: '唯一名称礼物' }),
    320,
  );
  // Ambiguous name with conflicting costs -> null
  assert.equal(giftPricing.resolveGiftUnitCostFromSnapshot(snapshot, { giftName: '独角兽' }), null);
  // Fallback to POCKET_GIFT_DATA
  assert.equal(
    giftPricing.resolveGiftUnitCostFromSnapshot(snapshot, { giftId: '12', giftName: '鸡腿' }),
    10,
  );
  assert.equal(giftPricing.resolveGiftUnitCostFromSnapshot(snapshot, { giftName: '荧光棒' }), 5);
  // Scoring gift returns null
  assert.equal(
    giftPricing.resolveGiftUnitCostFromSnapshot(snapshot, { giftName: '应援票', money: 1 }),
    null,
  );
});

test('syncGiftPriceCatalog merges remote + official in parallel, deduplicates inflight, persists, and respects 1h TTL', async () => {
  let clock = Date.parse('2026-06-01T12:00:00.000Z');
  /** @type {(() => void) | undefined} */
  let releaseRemote;
  /** @type {Promise<void>} */
  const remoteGate = new Promise((resolve) => {
    releaseRemote = () => resolve();
  });

  const { mod, calls, storage } = createCatalogHarness({
    nowImpl: () => clock,
    remoteImpl: async () => {
      await remoteGate;
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () =>
          JSON.stringify({
            updatedAt: '2026-06-01T11:00:00.000Z',
            prices: [
              { id: '200', name: '远端礼物', cost: 188, source: 'remote' },
              { id: '201', name: '共享礼物', cost: 50, source: 'remote' },
            ],
          }),
      };
    },
    officialImpl: async (memberId, businessCode) => {
      if (businessCode === 5) {
        return {
          status: 200,
          content: [{ typeId: 1, giftList: [{ giftId: '201', giftName: '共享礼物', money: 60 }] }],
        };
      }
      return {
        status: 200,
        content: [{ typeId: 2, giftList: [{ giftId: '202', giftName: '官方礼物', money: 999 }] }],
      };
    },
  });

  let notifications = 0;
  const unsub = mod.subscribeGiftPriceCatalog(() => {
    notifications += 1;
  });

  // Trigger two concurrent syncs -> deduplicated into one remote + one pair of official calls
  const p1 = mod.syncGiftPriceCatalog();
  const p2 = mod.syncGiftPriceCatalog();
  releaseRemote?.();
  const [s1, s2] = await Promise.all([p1, p2]);

  assert.equal(calls.remote, 1);
  assert.deepEqual(calls.official, [
    { memberId: '113443136', businessCode: 5 },
    { memberId: '113443136', businessCode: 0 },
  ]);
  assert.equal(s1, s2);
  assert.equal(notifications, 1);
  assert.equal(mod.resolveGiftUnitCost({ giftId: '200', giftName: '远端礼物' }), 188);
  // Official overrides remote for same id:name
  assert.equal(mod.resolveGiftUnitCost({ giftId: '201', giftName: '共享礼物' }), 60);
  assert.equal(mod.resolveGiftUnitCost({ giftId: '202', giftName: '官方礼物' }), 999);
  assert.ok(storage.has(mod.GIFT_PRICE_STORAGE_KEY));

  // Within 1h TTL -> no refetch
  clock += 30 * 60 * 1000;
  await mod.syncGiftPriceCatalog();
  assert.equal(calls.remote, 1);

  // Force refresh bypasses TTL and uses custom memberId
  await mod.syncGiftPriceCatalog({ force: true, memberId: '987654321' });
  assert.equal(calls.remote, 2);
  assert.deepEqual(calls.official.slice(-2), [
    { memberId: '987654321', businessCode: 5 },
    { memberId: '987654321', businessCode: 0 },
  ]);

  unsub();
});

test('syncGiftPriceCatalog skips official fetch when logged out and guards oversized remote payload', async () => {
  const { mod, calls } = createCatalogHarness({
    token: '',
    remoteImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-length' ? '6000000' : null) },
      text: async () => '{}',
    }),
  });

  const snap = await mod.syncGiftPriceCatalog({ force: true });
  assert.equal(calls.remote, 1);
  assert.equal(calls.official.length, 0);
  // Seed snapshot remains intact
  assert.equal(snap.prices.length, SEED_GIFTS.length);
  assert.equal(mod.resolveGiftUnitCost({ giftId: '12', giftName: '鸡腿' }), 10);
});

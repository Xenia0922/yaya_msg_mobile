import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const req = createRequire(import.meta.url);
const ts = req('typescript');

function createAsyncStorageMock(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    async getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async setItem(key, value) {
      map.set(key, String(value));
    },
    async removeItem(key) {
      map.delete(key);
    },
  };
}

function loadVodFavoritesStore(storageMock = createAsyncStorageMock()) {
  const source = readFileSync(
    new URL('../src/store/vodFavoritesStore.ts', import.meta.url),
    'utf8',
  );
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;

  const module = { exports: {} };
  const zustand = req('zustand');
  const imports = {
    '@react-native-async-storage/async-storage': { __esModule: true, default: storageMock },
    zustand,
  };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    require: (id) => {
      if (id in imports) return imports[id];
      throw new Error(`Unexpected require: ${id}`);
    },
    Date,
    Math,
    Set,
    Map,
    JSON,
    console,
    Promise,
    Number,
    String,
    Object,
    Array,
  });
  return { api: module.exports, storage: storageMock };
}

const { api, storage } = loadVodFavoritesStore();
const {
  VOD_FAVORITES_STORAGE_KEY,
  MAX_VOD_FAVORITES,
  normalizeVodFavoriteId,
  normalizeVodFavoriteAccountKey,
  deriveVodFavoriteAccountKey,
  toVodFavoriteRecord,
  toVodItemFromFavorite,
  filterVodFavorites,
  upsertVodFavorite,
  parseVodFavoritesStorage,
  buildVodFavoriteIdsSet,
  useVodFavoritesStore,
} = api;

// 1. Storage key & ID / account normalization
assert.equal(VOD_FAVORITES_STORAGE_KEY, 'yaya_vod_favorites_v1');
assert.equal(MAX_VOD_FAVORITES, 500);
assert.equal(normalizeVodFavoriteId('  123456  '), '123456');
assert.equal(normalizeVodFavoriteId(987654), '987654');
assert.equal(normalizeVodFavoriteId(null), '');
assert.equal(normalizeVodFavoriteAccountKey(''), 'guest');
assert.equal(normalizeVodFavoriteAccountKey('   '), 'guest');
assert.equal(normalizeVodFavoriteAccountKey('user-42'), 'user-42');
assert.equal(deriveVodFavoriteAccountKey(''), 'guest');
const acctA = deriveVodFavoriteAccountKey('token-alpha');
const acctB = deriveVodFavoriteAccountKey('token-beta');
assert.notEqual(acctA, 'guest');
assert.notEqual(acctA, acctB);
assert.equal(acctA, deriveVodFavoriteAccountKey('token-alpha'));

// 2. Compact record extraction & round-trip to VODItem
const rec = toVodFavoriteRecord(
  {
    liveId: ' 10086 ',
    title: '周末电台回放',
    liveCover: 'https://example.com/cover.jpg',
    nickname: 'GNZ48-鲍雨欣',
    userInfo: {
      memberId: '327579',
      userId: '888001',
      teamName: 'Team NIII',
      starTeam: 'NIII',
      starTeamColor: '#F39800',
    },
    startTime: 1730000000000,
    endTime: 1730003600000,
    liveType: 2,
    liveMode: 1,
    onlineNum: 4321,
    playStreamPath: 'https://example.com/stream.m3u8',
    playUrl: 'https://example.com/play.m3u8',
    playPath: '/replay/10086.m3u8',
  },
  1730009999000,
);
assert.ok(rec);
assert.equal(rec.liveId, '10086');
assert.equal(rec.title, '周末电台回放');
assert.equal(rec.coverPath, 'https://example.com/cover.jpg');
assert.equal(rec.nickname, 'GNZ48-鲍雨欣');
assert.equal(rec.memberId, '327579');
assert.equal(rec.userId, '888001');
assert.equal(rec.groupName, 'GNZ48');
assert.equal(rec.teamName, 'Team NIII');
assert.equal(rec.starTeam, 'NIII');
assert.equal(rec.starTeamColor, '#F39800');
assert.equal(rec.liveType, 2);
assert.equal(rec.liveMode, 1);
assert.equal(rec.onlineNum, 4321);
assert.equal(rec.playStreamPath, 'https://example.com/stream.m3u8');
assert.equal(rec.playUrl, 'https://example.com/play.m3u8');
assert.equal(rec.playPath, '/replay/10086.m3u8');
assert.equal(rec.savedAt, 1730009999000);
assert.equal(toVodFavoriteRecord({ title: 'no id' }), null);

const vodItem = toVodItemFromFavorite(rec);
assert.equal(vodItem.liveId, '10086');
assert.equal(vodItem.liveCover, 'https://example.com/cover.jpg');
assert.equal(vodItem.liveRoomTitle, '周末电台回放');
assert.equal(vodItem.groupId, 3);
assert.equal(vodItem.playStreamPath, 'https://example.com/stream.m3u8');
assert.equal(vodItem.playUrl, 'https://example.com/play.m3u8');
assert.equal(vodItem.playPath, '/replay/10086.m3u8');

// 3. Dedup + newest-first + cap at 500
let capped = [];
for (let i = 1; i <= 505; i += 1) {
  capped = upsertVodFavorite(
    capped,
    toVodFavoriteRecord({ liveId: String(i), title: `T${i}`, startTime: i }, i),
    MAX_VOD_FAVORITES,
  );
}
assert.equal(capped.length, 500);
assert.equal(capped[0].liveId, '505');
assert.equal(capped[499].liveId, '6');

// Re-inserting an existing liveId moves it to the top without duplicating
const moved = upsertVodFavorite(
  capped,
  toVodFavoriteRecord({ liveId: '100', title: 'Updated 100' }, 9999),
  MAX_VOD_FAVORITES,
);
assert.equal(moved.length, 500);
assert.equal(moved[0].liveId, '100');
assert.equal(moved[0].title, 'Updated 100');
assert.equal(buildVodFavoriteIdsSet(moved).size, 500);

// 4. Filtering (group, mediaType, search, followed)
const sample = [
  toVodFavoriteRecord({
    liveId: '111001',
    title: '公演后聊天',
    nickname: 'SNH48-张三',
    userId: 'u1',
    groupId: 1,
    liveType: 1,
  }),
  toVodFavoriteRecord({
    liveId: '222002',
    title: '深夜电台',
    nickname: 'GNZ48-李四',
    userId: 'u2',
    groupId: 3,
    liveType: 2,
  }),
  toVodFavoriteRecord({
    liveId: '333003',
    title: '排练vlog',
    nickname: 'BEJ48-王五',
    userId: 'u3',
    groupId: 2,
    liveType: 1,
  }),
];
assert.equal(filterVodFavorites(sample, {}).length, 3);
assert.equal(filterVodFavorites(sample, { mediaType: 'radio' }).length, 1);
assert.equal(filterVodFavorites(sample, { mediaType: 'radio' })[0].liveId, '222002');
assert.equal(filterVodFavorites(sample, { mediaType: 'video' }).length, 2);
assert.equal(filterVodFavorites(sample, { groupMatch: 'SNH48' }).length, 1);
assert.equal(filterVodFavorites(sample, { search: '排练' })[0].liveId, '333003');
assert.equal(filterVodFavorites(sample, { search: '222002' })[0].liveId, '222002');
assert.equal(
  filterVodFavorites(sample, { groupId: -1, followedIds: new Set(['u3']) })[0].liveId,
  '333003',
);
assert.equal(
  filterVodFavorites(sample, { groupId: -1, followedNames: new Set(['李四']) })[0].liveId,
  '222002',
);

// 5. Defensive storage parser
assert.equal(Object.keys(parseVodFavoritesStorage('not-json')).length, 0);
assert.equal(Object.keys(parseVodFavoritesStorage(null)).length, 0);
const parsed = parseVodFavoritesStorage(
  JSON.stringify({
    version: 1,
    accounts: {
      guest: [{ liveId: '1', title: 'A' }, { liveId: '1', title: 'dup' }, { title: 'missing' }],
    },
  }),
);
assert.equal(parsed.guest.length, 1);
assert.equal(parsed.guest[0].title, 'A');

// 6. Store lifecycle + account isolation + persistence
await useVodFavoritesStore.getState().hydrateForAccount('acct-1');
assert.equal(useVodFavoritesStore.getState().items.length, 0);
assert.equal(
  useVodFavoritesStore.getState().toggleFavorite({ liveId: 'vod-1', title: 'First', liveType: 1 }),
  true,
);
assert.equal(useVodFavoritesStore.getState().isFavorited('vod-1'), true);
assert.equal(useVodFavoritesStore.getState().items.length, 1);

// Switching to acct-2 isolates favorites
await useVodFavoritesStore.getState().hydrateForAccount('acct-2');
assert.equal(useVodFavoritesStore.getState().isFavorited('vod-1'), false);
assert.equal(
  useVodFavoritesStore.getState().toggleFavorite({ liveId: 'vod-2', title: 'Second', liveType: 2 }),
  true,
);

// Wait for persist chain, then reload in a fresh store instance sharing the same AsyncStorage
await new Promise((r) => setTimeout(r, 15));
const persistedRaw = await storage.getItem(VOD_FAVORITES_STORAGE_KEY);
assert.ok(persistedRaw);
const reloaded = loadVodFavoritesStore(storage);
await reloaded.api.useVodFavoritesStore.getState().hydrateForAccount('acct-1');
assert.equal(reloaded.api.useVodFavoritesStore.getState().isFavorited('vod-1'), true);
assert.equal(reloaded.api.useVodFavoritesStore.getState().isFavorited('vod-2'), false);
await reloaded.api.useVodFavoritesStore.getState().hydrateForAccount('acct-2');
assert.equal(reloaded.api.useVodFavoritesStore.getState().isFavorited('vod-2'), true);
assert.equal(reloaded.api.useVodFavoritesStore.getState().isFavorited('vod-1'), false);

await useVodFavoritesStore.getState().hydrateForAccount('acct-1');
assert.equal(useVodFavoritesStore.getState().isFavorited('vod-1'), true);
assert.equal(useVodFavoritesStore.getState().isFavorited('vod-2'), false);
assert.equal(useVodFavoritesStore.getState().toggleFavorite({ liveId: 'vod-1' }), false);
assert.equal(useVodFavoritesStore.getState().isFavorited('vod-1'), false);

useVodFavoritesStore.getState().toggleFavorite({ liveId: 'vod-3', title: 'Third' });
useVodFavoritesStore.getState().removeFavorite('vod-3');
assert.equal(useVodFavoritesStore.getState().items.length, 0);

useVodFavoritesStore.getState().toggleFavorite({ liveId: 'vod-4', title: 'Fourth' });
useVodFavoritesStore.getState().clearFavorites();
assert.equal(useVodFavoritesStore.getState().items.length, 0);

// 7. Verify clear persisted empty list cleanly
await new Promise((r) => setTimeout(r, 15));
const finalEnvelope = JSON.parse(await storage.getItem(VOD_FAVORITES_STORAGE_KEY));
assert.equal(finalEnvelope.version, 1);
assert.equal(finalEnvelope.accounts['acct-1'].length, 0);
assert.equal(finalEnvelope.accounts['acct-2'].length, 1);

// 8. Verify unhydrated toggle merges safely instead of clobbering existing persisted items
const preHydrateStorage = createAsyncStorageMock({
  [VOD_FAVORITES_STORAGE_KEY]: JSON.stringify({
    version: 1,
    accounts: {
      'acct-merge': [{ liveId: 'existing-1', title: 'Existing', savedAt: 100 }],
    },
  }),
});
const freshStore = loadVodFavoritesStore(preHydrateStorage);
const p1 = freshStore.api.useVodFavoritesStore.getState().hydrateForAccount('acct-merge');
freshStore.api.useVodFavoritesStore.getState().toggleFavorite({ liveId: 'new-2', title: 'New' });
await p1;
await new Promise((r) => setTimeout(r, 15));
assert.equal(freshStore.api.useVodFavoritesStore.getState().isFavorited('existing-1'), true);
assert.equal(freshStore.api.useVodFavoritesStore.getState().isFavorited('new-2'), true);

// 9. Verify stale hydrate does not overwrite a newer account switch
const raceStorage = createAsyncStorageMock({
  [VOD_FAVORITES_STORAGE_KEY]: JSON.stringify({
    version: 1,
    accounts: {
      'acct-slow': [{ liveId: 'slow-1', title: 'Slow', savedAt: 100 }],
      'acct-fast': [{ liveId: 'fast-1', title: 'Fast', savedAt: 200 }],
    },
  }),
});
/** @type {(() => void) | undefined} */
let releaseFirstGet;
/** @type {Promise<void>} */
const firstGetStarted = new Promise((resolve) => {
  const origGetItem = raceStorage.getItem.bind(raceStorage);
  let firstCall = true;
  raceStorage.getItem = async (key) => {
    if (firstCall) {
      firstCall = false;
      await new Promise((r) => {
        releaseFirstGet = () => r(undefined);
        resolve();
      });
    }
    return origGetItem(key);
  };
});
const raceStore = loadVodFavoritesStore(raceStorage);
const slowHydrate = raceStore.api.useVodFavoritesStore.getState().hydrateForAccount('acct-slow');
const fastHydrate = raceStore.api.useVodFavoritesStore.getState().hydrateForAccount('acct-fast');
await firstGetStarted;
releaseFirstGet?.();
await Promise.all([slowHydrate, fastHydrate]);
assert.equal(raceStore.api.useVodFavoritesStore.getState().accountKey, 'acct-fast');
assert.equal(raceStore.api.useVodFavoritesStore.getState().isFavorited('fast-1'), true);
assert.equal(raceStore.api.useVodFavoritesStore.getState().isFavorited('slow-1'), false);

// 10. Verify unhydrated removeFavorite targets activeHydrateKey, does not pollute guest, and does not rebound
const rmStorage = createAsyncStorageMock({
  [VOD_FAVORITES_STORAGE_KEY]: JSON.stringify({
    version: 1,
    accounts: {
      guest: [{ liveId: 'guest-keep', title: 'Guest Keep', savedAt: 50 }],
      'acct-rm': [
        { liveId: 'rm-1', title: 'Remove Me', savedAt: 100 },
        { liveId: 'rm-2', title: 'Keep Me', savedAt: 200 },
      ],
    },
  }),
});
const rmStore = loadVodFavoritesStore(rmStorage);
const rmHydrate = rmStore.api.useVodFavoritesStore.getState().hydrateForAccount('acct-rm');
rmStore.api.useVodFavoritesStore.getState().removeFavorite('rm-1');
await rmHydrate;
await new Promise((r) => setTimeout(r, 15));
assert.equal(rmStore.api.useVodFavoritesStore.getState().accountKey, 'acct-rm');
assert.equal(rmStore.api.useVodFavoritesStore.getState().hydrated, true);
assert.equal(rmStore.api.useVodFavoritesStore.getState().isFavorited('rm-1'), false);
assert.equal(rmStore.api.useVodFavoritesStore.getState().isFavorited('rm-2'), true);
const rmEnv = JSON.parse(await rmStorage.getItem(VOD_FAVORITES_STORAGE_KEY));
assert.deepEqual(
  rmEnv.accounts['acct-rm'].map((it) => it.liveId),
  ['rm-2'],
);
assert.deepEqual(
  rmEnv.accounts.guest.map((it) => it.liveId),
  ['guest-keep'],
);

// 10b. Verify chained unhydrated toggleFavorite -> removeFavorite does not rebound or pollute guest
const chainRmStorage = createAsyncStorageMock({
  [VOD_FAVORITES_STORAGE_KEY]: JSON.stringify({
    version: 1,
    accounts: {
      guest: [{ liveId: 'guest-keep', title: 'Guest Keep', savedAt: 50 }],
      'acct-chain': [{ liveId: 'keep-1', title: 'Keep 1', savedAt: 100 }],
    },
  }),
});
const chainRmStore = loadVodFavoritesStore(chainRmStorage);
const chainHydrate = chainRmStore.api.useVodFavoritesStore
  .getState()
  .hydrateForAccount('acct-chain');
chainRmStore.api.useVodFavoritesStore.getState().toggleFavorite({ liveId: 'tmp-1', title: 'Tmp' });
chainRmStore.api.useVodFavoritesStore.getState().removeFavorite('tmp-1');
await chainHydrate;
await new Promise((r) => setTimeout(r, 15));
assert.equal(chainRmStore.api.useVodFavoritesStore.getState().accountKey, 'acct-chain');
assert.equal(chainRmStore.api.useVodFavoritesStore.getState().hydrated, true);
assert.equal(chainRmStore.api.useVodFavoritesStore.getState().isFavorited('tmp-1'), false);
assert.equal(chainRmStore.api.useVodFavoritesStore.getState().isFavorited('keep-1'), true);
const chainRmEnv = JSON.parse(await chainRmStorage.getItem(VOD_FAVORITES_STORAGE_KEY));
assert.deepEqual(
  chainRmEnv.accounts['acct-chain'].map((it) => it.liveId),
  ['keep-1'],
);
assert.deepEqual(
  chainRmEnv.accounts.guest.map((it) => it.liveId),
  ['guest-keep'],
);

// 11. Verify unhydrated clearFavorites targets activeHydrateKey, does not pollute guest, and does not rebound
const clrStorage = createAsyncStorageMock({
  [VOD_FAVORITES_STORAGE_KEY]: JSON.stringify({
    version: 1,
    accounts: {
      guest: [{ liveId: 'guest-safe', title: 'Guest Safe', savedAt: 50 }],
      'acct-clr': [{ liveId: 'clr-1', title: 'Clear Me', savedAt: 100 }],
    },
  }),
});
const clrStore = loadVodFavoritesStore(clrStorage);
const clrHydrate = clrStore.api.useVodFavoritesStore.getState().hydrateForAccount('acct-clr');
clrStore.api.useVodFavoritesStore.getState().clearFavorites();
await clrHydrate;
await new Promise((r) => setTimeout(r, 15));
assert.equal(clrStore.api.useVodFavoritesStore.getState().accountKey, 'acct-clr');
assert.equal(clrStore.api.useVodFavoritesStore.getState().hydrated, true);
assert.equal(clrStore.api.useVodFavoritesStore.getState().items.length, 0);
const clrEnv = JSON.parse(await clrStorage.getItem(VOD_FAVORITES_STORAGE_KEY));
assert.deepEqual(clrEnv.accounts['acct-clr'], []);
assert.deepEqual(
  clrEnv.accounts.guest.map((it) => it.liveId),
  ['guest-safe'],
);

// 11b. Verify chained unhydrated toggleFavorite -> clearFavorites ends empty without rebound
const chainClrStorage = createAsyncStorageMock({
  [VOD_FAVORITES_STORAGE_KEY]: JSON.stringify({
    version: 1,
    accounts: {
      guest: [{ liveId: 'guest-safe', title: 'Guest Safe', savedAt: 50 }],
      'acct-clr2': [{ liveId: 'clr-2', title: 'Clear Me 2', savedAt: 100 }],
    },
  }),
});
const chainClrStore = loadVodFavoritesStore(chainClrStorage);
const chainClrHydrate = chainClrStore.api.useVodFavoritesStore
  .getState()
  .hydrateForAccount('acct-clr2');
chainClrStore.api.useVodFavoritesStore
  .getState()
  .toggleFavorite({ liveId: 'tmp-2', title: 'Tmp2' });
chainClrStore.api.useVodFavoritesStore.getState().clearFavorites();
await chainClrHydrate;
await new Promise((r) => setTimeout(r, 15));
assert.equal(chainClrStore.api.useVodFavoritesStore.getState().accountKey, 'acct-clr2');
assert.equal(chainClrStore.api.useVodFavoritesStore.getState().hydrated, true);
assert.equal(chainClrStore.api.useVodFavoritesStore.getState().items.length, 0);
const chainClrEnv = JSON.parse(await chainClrStorage.getItem(VOD_FAVORITES_STORAGE_KEY));
assert.deepEqual(chainClrEnv.accounts['acct-clr2'], []);
assert.deepEqual(
  chainClrEnv.accounts.guest.map((it) => it.liveId),
  ['guest-safe'],
);

console.log('vod-favorites.test.mjs: all assertions passed');

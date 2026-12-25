import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const { sanitizeHeaderValue } = require('./write-build-channel.js');

const PRIMARY_URL = 'https://seine48.com/api/music-config.json';
const FALLBACK_URL = 'https://dl.seine48.com/config/music-config.json';
const DEFAULT_UA = 'PocketFansTest/1.0';

function plain(obj) {
  return obj && typeof obj === 'object' ? { ...obj } : obj;
}

function createHarness(opts = {}) {
  const storage = new Map(Object.entries(opts.initialStorage || {}));
  const removedKeys = [];
  const nativeCalls = [];
  const fetchCalls = [];
  let fakeNow = opts.startTime ?? 1_700_000_000_000;
  let buildUa = opts.buildUa ?? '';
  let buildReferer = opts.buildReferer ?? '';
  const fetchImpl =
    opts.fetchImpl ||
    (async () => ({
      ok: false,
      status: 500,
      text: async () => '',
    }));

  const source = readFileSync(
    new URL('../src/services/musicRemoteConfig.ts', import.meta.url),
    'utf8',
  );
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;

  class FakeDate extends Date {
    constructor(value) {
      super(value === undefined ? fakeNow : value);
    }
    static now() {
      return fakeNow;
    }
  }

  const moduleObj = { exports: {} };
  vm.runInNewContext(compiled, {
    module: moduleObj,
    exports: moduleObj.exports,
    Date: FakeDate,
    Math,
    Number,
    String,
    Array,
    Set,
    Promise,
    JSON,
    Object,
    require: (name) => {
      if (name === '@react-native-async-storage/async-storage') {
        const api = {
          getItem: async (k) => (storage.has(k) ? storage.get(k) : null),
          setItem: async (k, v) => {
            storage.set(k, v);
          },
          removeItem: async (k) => {
            removedKeys.push(k);
            storage.delete(k);
          },
        };
        return { default: api, ...api };
      }
      if (name === '../constants') {
        return {
          MUSIC_CONFIG_URL: PRIMARY_URL,
          MUSIC_CONFIG_FALLBACK_URL: FALLBACK_URL,
        };
      }
      if (name === '../constants/buildChannel') {
        return {
          get BUILD_R2_MUSIC_UA() {
            return buildUa;
          },
          get BUILD_R2_MUSIC_REFERER() {
            return buildReferer;
          },
        };
      }
      if (name === '../native/RadioExo') {
        return {
          exoSetR2MusicHeaders: (ua, referer) => {
            nativeCalls.push({ ua, referer });
          },
        };
      }
      if (name === '../utils/network') {
        return {
          fetchWithTimeout: async (url, reqOpts, timeoutMs) => {
            fetchCalls.push({ url, reqOpts, timeoutMs });
            return fetchImpl(url, reqOpts, timeoutMs);
          },
        };
      }
      throw new Error(`Unexpected import: ${name}`);
    },
  });

  return {
    mod: moduleObj.exports,
    storage,
    removedKeys,
    nativeCalls,
    fetchCalls,
    advanceTime: (ms) => {
      fakeNow += ms;
    },
    setBuildDefaults: (ua, referer) => {
      buildUa = ua;
      buildReferer = referer;
    },
  };
}

test('sanitizeMusicHeaderValue strips CR/LF/control chars and enforces maxLen', () => {
  const { mod } = createHarness();
  assert.equal(
    mod.sanitizeMusicHeaderValue('  abc\r\nX-Evil: 1\0\x1f\x7fdef  ', 200),
    'abcX-Evil: 1def',
  );
  assert.equal(mod.sanitizeMusicHeaderValue('a'.repeat(250), 200).length, 200);
  assert.equal(mod.sanitizeMusicHeaderValue('b'.repeat(300), 256).length, 256);
  assert.equal(mod.sanitizeMusicHeaderValue(null, 200), '');
  assert.equal(mod.sanitizeMusicHeaderValue(12345, 200), '');
  assert.equal(mod.sanitizeMusicHeaderValue('abc', 0), '');
  // Match build script sanitizer behavior
  assert.equal(sanitizeHeaderValue('  ua\r\n\tval\x7f ', 200), 'uaval');
  assert.equal(sanitizeHeaderValue('x'.repeat(260), 200).length, 200);
});

test('resolveEffectiveMusicConfig follows remote > build-time > empty precedence', () => {
  const { mod } = createHarness({ buildUa: 'BuildUA/1', buildReferer: 'https://build.example/' });
  assert.deepEqual(
    plain(
      mod.resolveEffectiveMusicConfig(
        { userAgent: 'RemoteUA/2', referer: 'https://remote.example/', updatedAt: '2026-01-01' },
        { userAgent: 'BuildUA/1', referer: 'https://build.example/' },
      ),
    ),
    { userAgent: 'RemoteUA/2', referer: 'https://remote.example/' },
  );
  assert.deepEqual(
    plain(
      mod.resolveEffectiveMusicConfig(
        { userAgent: '', referer: 'https://remote.example/', updatedAt: '2026-01-01' },
        { userAgent: 'BuildUA/1', referer: 'https://build.example/' },
      ),
    ),
    { userAgent: 'BuildUA/1', referer: 'https://remote.example/' },
  );
  assert.deepEqual(plain(mod.resolveEffectiveMusicConfig(null)), {
    userAgent: 'BuildUA/1',
    referer: 'https://build.example/',
  });
  assert.deepEqual(plain(mod.resolveEffectiveMusicConfig(null, { userAgent: '', referer: '' })), {
    userAgent: '',
    referer: '',
  });
});

test('buildR2MusicRequestHeaders never emits Origin and omits empty Referer', async () => {
  const h = createHarness();
  assert.deepEqual(plain(h.mod.buildR2MusicRequestHeaders(DEFAULT_UA)), {
    'User-Agent': DEFAULT_UA,
  });
  assert.equal('Origin' in h.mod.buildR2MusicRequestHeaders(DEFAULT_UA), false);
  assert.equal('Referer' in h.mod.buildR2MusicRequestHeaders(DEFAULT_UA), false);

  h.storage.set(
    h.mod.R2_MUSIC_CONFIG_STORAGE_KEY,
    JSON.stringify({
      userAgent: 'HotUA/3\r\nInjected: nope',
      referer: 'https://ref.example/',
      updatedAt: '2026-12-23T00:00:00Z',
    }),
  );
  await h.mod.hydrateR2MusicConfig();
  const headers = plain(h.mod.buildR2MusicRequestHeaders(DEFAULT_UA));
  assert.deepEqual(headers, {
    'User-Agent': 'HotUA/3Injected: nope',
    Referer: 'https://ref.example/',
  });
  assert.equal('Origin' in headers, false);
});

test('hydrateR2MusicConfig loads AsyncStorage, pushes to native, notifies listeners, ignores corrupt JSON', async () => {
  const h = createHarness({
    initialStorage: {
      yaya_r2_music_config_v1: JSON.stringify({
        userAgent: 'CachedUA/1',
        referer: '',
        updatedAt: '2026-12-01',
      }),
    },
  });
  let notified = 0;
  const unsub = h.mod.subscribeR2MusicConfig(() => {
    notified += 1;
  });

  const eff = plain(await h.mod.hydrateR2MusicConfig());
  assert.deepEqual(eff, { userAgent: 'CachedUA/1', referer: '' });
  assert.equal(notified, 1);
  assert.deepEqual(h.nativeCalls, [{ ua: 'CachedUA/1', referer: '' }]);
  unsub();

  const corrupt = createHarness({
    buildUa: 'BuildFallback/1',
    initialStorage: { yaya_r2_music_config_v1: '{not json' },
  });
  const fallbackEff = plain(await corrupt.mod.hydrateR2MusicConfig());
  assert.deepEqual(fallbackEff, { userAgent: 'BuildFallback/1', referer: '' });
  assert.deepEqual(corrupt.nativeCalls, [{ ua: 'BuildFallback/1', referer: '' }]);
  assert.deepEqual(corrupt.removedKeys, ['yaya_r2_music_config_v1']);
  assert.equal(corrupt.storage.has('yaya_r2_music_config_v1'), false);

  const invalidShape = createHarness({
    buildUa: 'BuildFallback/2',
    initialStorage: { yaya_r2_music_config_v1: JSON.stringify({ unexpected: true }) },
  });
  const shapeEff = plain(await invalidShape.mod.hydrateR2MusicConfig());
  assert.deepEqual(shapeEff, { userAgent: 'BuildFallback/2', referer: '' });
  assert.deepEqual(invalidShape.removedKeys, ['yaya_r2_music_config_v1']);
  assert.equal(invalidShape.storage.has('yaya_r2_music_config_v1'), false);
});

test('refreshR2MusicConfig deduplicates inflight, honors 30-min TTL, supports force and fallback URL', async () => {
  let mode = 'primary-ok';
  /** @type {(value?: unknown) => void} */
  let releasePrimary = () => {};
  const h = createHarness({
    fetchImpl: async (url) => {
      if (mode === 'primary-delayed' && url.startsWith(PRIMARY_URL)) {
        await new Promise((resolve) => {
          releasePrimary = resolve;
        });
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              userAgent: 'LiveUA/1',
              referer: 'https://live.example/',
              updatedAt: '2026-12-23',
            }),
        };
      }
      if (mode === 'fallback' && url.startsWith(PRIMARY_URL)) {
        return { ok: false, status: 502, text: async () => 'bad gateway' };
      }
      if (mode === 'fallback' && url.startsWith(FALLBACK_URL)) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              userAgent: 'FallbackUA/2',
              referer: '',
              updatedAt: '2026-12-24',
            }),
        };
      }
      if (mode === 'invalid') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ error: 'unexpected payload' }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            userAgent: 'RefreshedUA/3',
            referer: 'https://refreshed.example/',
            updatedAt: '2026-12-25',
          }),
      };
    },
  });

  // 1) In-flight deduplication + 8s timeout
  mode = 'primary-delayed';
  const p1 = h.mod.refreshR2MusicConfig();
  const p2 = h.mod.refreshR2MusicConfig();
  assert.equal(h.fetchCalls.length, 1);
  assert.equal(h.fetchCalls[0].timeoutMs, 8000);
  releasePrimary();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual(plain(r1), { userAgent: 'LiveUA/1', referer: 'https://live.example/' });
  assert.deepEqual(plain(r2), plain(r1));
  assert.deepEqual(h.nativeCalls.at(-1), { ua: 'LiveUA/1', referer: 'https://live.example/' });
  assert.ok(h.storage.has(h.mod.R2_MUSIC_CONFIG_STORAGE_KEY));

  // 2) Within 30-min TTL: no new network fetch
  h.advanceTime(29 * 60 * 1000);
  const cachedRes = plain(await h.mod.refreshR2MusicConfig());
  assert.equal(h.fetchCalls.length, 1);
  assert.deepEqual(cachedRes, { userAgent: 'LiveUA/1', referer: 'https://live.example/' });

  // 3) Fallback URL on primary error when force=true
  mode = 'fallback';
  const fbRes = plain(await h.mod.refreshR2MusicConfig({ force: true }));
  assert.equal(h.fetchCalls.length, 3);
  assert.ok(h.fetchCalls[1].url.startsWith(PRIMARY_URL));
  assert.ok(h.fetchCalls[2].url.startsWith(FALLBACK_URL));
  assert.deepEqual(fbRes, { userAgent: 'FallbackUA/2', referer: '' });
  assert.deepEqual(h.nativeCalls.at(-1), { ua: 'FallbackUA/2', referer: '' });

  // 4) Invalid payload does not overwrite valid cached config
  mode = 'invalid';
  const afterInvalid = plain(await h.mod.refreshR2MusicConfig({ force: true }));
  assert.deepEqual(afterInvalid, { userAgent: 'FallbackUA/2', referer: '' });
  assert.deepEqual(
    JSON.parse(h.storage.get(h.mod.R2_MUSIC_CONFIG_STORAGE_KEY)).userAgent,
    'FallbackUA/2',
  );

  // 5) After 30-min TTL expires: fetches primary again automatically
  h.advanceTime(31 * 60 * 1000);
  mode = 'primary-ok';
  const finalRes = plain(await h.mod.refreshR2MusicConfig());
  assert.deepEqual(finalRes, {
    userAgent: 'RefreshedUA/3',
    referer: 'https://refreshed.example/',
  });
});

test('refreshR2MusicConfig applies escalating failure backoff (60s -> 2min -> 5min) and force bypass', async () => {
  let shouldSucceed = false;
  const h = createHarness({
    buildUa: 'BuildDefault/1',
    fetchImpl: async () => {
      if (!shouldSucceed) {
        throw new Error('offline');
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            userAgent: 'RecoveredUA/1',
            referer: 'https://recovered.example/',
            updatedAt: '2026-12-26',
          }),
      };
    },
  });

  // Failure #1 (primary + fallback = 2 calls) -> 60s backoff
  assert.deepEqual(plain(await h.mod.refreshR2MusicConfig()), {
    userAgent: 'BuildDefault/1',
    referer: '',
  });
  assert.equal(h.fetchCalls.length, 2);

  // Within 60s window: skipped
  h.advanceTime(30 * 1000);
  await h.mod.refreshR2MusicConfig();
  assert.equal(h.fetchCalls.length, 2);

  // Past 60s window -> Failure #2 (2 more calls = 4) -> 2min backoff
  h.advanceTime(31 * 1000);
  await h.mod.refreshR2MusicConfig();
  assert.equal(h.fetchCalls.length, 4);

  // Within 2min window: skipped
  h.advanceTime(90 * 1000);
  await h.mod.refreshR2MusicConfig();
  assert.equal(h.fetchCalls.length, 4);

  // Past 2min window -> Failure #3 (2 more calls = 6) -> 5min backoff
  h.advanceTime(31 * 1000);
  await h.mod.refreshR2MusicConfig();
  assert.equal(h.fetchCalls.length, 6);

  // Within 5min window: skipped
  h.advanceTime(4 * 60 * 1000);
  await h.mod.refreshR2MusicConfig();
  assert.equal(h.fetchCalls.length, 6);

  // force=true bypasses backoff -> Failure #4 (2 more calls = 8) -> capped at 5min backoff
  await h.mod.refreshR2MusicConfig({ force: true });
  assert.equal(h.fetchCalls.length, 8);
  h.advanceTime(4 * 60 * 1000);
  await h.mod.refreshR2MusicConfig();
  assert.equal(h.fetchCalls.length, 8);

  // After 5min passes and network recovers -> succeeds and resets backoff
  h.advanceTime(61 * 1000);
  shouldSucceed = true;
  const recovered = plain(await h.mod.refreshR2MusicConfig());
  assert.equal(h.fetchCalls.length, 9);
  assert.deepEqual(recovered, {
    userAgent: 'RecoveredUA/1',
    referer: 'https://recovered.example/',
  });
});

test('public buildChannel.ts keeps empty default R2 music header constants', () => {
  const src = readFileSync(new URL('../src/constants/buildChannel.ts', import.meta.url), 'utf8');
  assert.match(src, /export const BUILD_R2_MUSIC_UA = '';/);
  assert.match(src, /export const BUILD_R2_MUSIC_REFERER = '';/);
});

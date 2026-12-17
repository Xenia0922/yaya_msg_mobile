import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const source = readFileSync(new URL('../src/store/musicCacheStore.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

const create = (init) => {
  let state;
  const set = (update) => {
    state = { ...state, ...(typeof update === 'function' ? update(state) : update) };
  };
  const get = () => state;
  state = init(set, get);
  return Object.assign(() => state, {
    getState: get,
    setState: set,
  });
};

let snapshotMock = {
  usedBytes: 4200000,
  limitMb: 300,
  fullyCachedUrls: ['https://music.gnz.hk/a.mp3'],
  partialUrls: ['https://music.gnz.hk/b.mp3'],
  activeUrl: 'https://music.gnz.hk/b.mp3',
  queuedCount: 1,
};

let removedUrl = '';
const moduleObj = { exports: {} };
vm.runInNewContext(compiled, {
  module: moduleObj,
  exports: moduleObj.exports,
  Date,
  Math,
  Number,
  String,
  Array,
  Set,
  Promise,
  require: (name) => {
    if (name === 'zustand') return { create };
    if (name === '../native/RadioExo') {
      return {
        exoGetCachedMusicSnapshot: async () => snapshotMock,
        exoPrecacheTracks: async (urls) => ({ queued: urls.length, skipped: 0 }),
        exoRemoveCachedTrack: async (url) => {
          removedUrl = url;
          return {
            ...snapshotMock,
            fullyCachedUrls: snapshotMock.fullyCachedUrls.filter((u) => u !== url),
          };
        },
      };
    }
    throw new Error(`Unexpected import: ${name}`);
  },
});

const { useMusicCacheStore } = moduleObj.exports;

const initialSnap = await useMusicCacheStore.getState().refreshSnapshot(true);
assert.equal(initialSnap.fullyCachedUrls.length, 1);
assert.equal(useMusicCacheStore.getState().fullyCachedSet.has('https://music.gnz.hk/a.mp3'), true);
assert.equal(useMusicCacheStore.getState().partialSet.has('https://music.gnz.hk/b.mp3'), true);
assert.equal(useMusicCacheStore.getState().activeUrl, 'https://music.gnz.hk/b.mp3');

const revBefore = useMusicCacheStore.getState().revision;
useMusicCacheStore.getState().applyNativeCacheEvent({
  url: 'https://music.gnz.hk/b.mp3',
  full: true,
  usedBytes: 9100000,
  activeUrl: '',
  queuedCount: 0,
});
assert.equal(useMusicCacheStore.getState().fullyCachedSet.has('https://music.gnz.hk/b.mp3'), true);
assert.equal(useMusicCacheStore.getState().partialSet.has('https://music.gnz.hk/b.mp3'), false);
assert.equal(useMusicCacheStore.getState().usedBytes, 9100000);
assert.ok(useMusicCacheStore.getState().revision > revBefore);

await useMusicCacheStore.getState().removeCachedUrl('https://music.gnz.hk/a.mp3');
assert.equal(removedUrl, 'https://music.gnz.hk/a.mp3');
assert.equal(useMusicCacheStore.getState().fullyCachedSet.has('https://music.gnz.hk/a.mp3'), false);

useMusicCacheStore.getState().applyNativeCacheEvent({
  cleared: true,
  usedBytes: 0,
  activeUrl: '',
  queuedCount: 0,
});
assert.equal(useMusicCacheStore.getState().fullyCachedSet.size, 0);
assert.equal(useMusicCacheStore.getState().usedBytes, 0);

// Regression guard: PocketCommentFeed inverted list must keep rows left-aligned on Android (scale: -1)
const chromeSrc = readFileSync(
  new URL('../src/player/chrome/PlayerChrome.tsx', import.meta.url),
  'utf8',
);
const historyMatch = chromeSrc.match(/pocketHistoryContent:\s*\{([\s\S]*?)\}/);
assert.ok(historyMatch, 'pocketHistoryContent style block exists');
assert.equal(/alignItems:\s*'flex-start'/.test(historyMatch[1]), false);
const commentMatch = chromeSrc.match(/pocketComment:\s*\{([\s\S]*?)\}/);
assert.ok(commentMatch, 'pocketComment style block exists');
assert.equal(/alignSelf:\s*'flex-start'/.test(commentMatch[1]), true);

console.log('music-cache-offline tests passed');

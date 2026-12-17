import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);

function compileTs(relPath) {
  return ts.transpileModule(fs.readFileSync(path.resolve(relPath), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

const storage = new Map();
const calls = [];
const shareCalls = [];
const mockApi = {
  getUserExp: async () => ({
    content: { exp: 100, level: 1, levelExpInfo: [0, 200], taskList: [] },
  }),
  getArea48Newest: async () => ({
    success: true,
    status: 200,
    content: {
      nextId: 123,
      list: [
        { type: 'BANNER', data: { postId: 'banner-x' } },
        {
          type: 'POSTS',
          data: {
            postsInfo: {
              postId: 'p1',
              title: 't1',
              postContent: 'hello',
              user: { nickName: 'u1' },
              hasPraise: false,
              commentCount: 2,
              likeCount: 3,
            },
          },
        },
        { type: 'POSTS', data: { postsInfo: { postId: 'p2', postContent: 'world' } } },
      ],
    },
  }),
  getArea48Recommend: async () => ({
    success: true,
    content: {
      list: [{ type: 'POSTS', data: { postsInfo: { postId: 'p2', postContent: 'world' } } }],
    },
  }),
  getArea48PostDetails: async (postId) => ({
    success: true,
    content: { postsInfo: { postId, hasPraise: false } },
  }),
  likeArea48Post: async (postId) => {
    calls.push(['like', postId]);
    return { success: true, status: 200 };
  },
  addArea48Comment: async (postId, text) => {
    calls.push(['comment', postId, text]);
    return { success: true, status: 200 };
  },
  shareArea48Post: async (postId) => {
    calls.push(['share', postId]);
    return { success: true, status: 200 };
  },
  getArea48ShareTargets: async () => ({
    success: true,
    content: { shareChannelList: [{ channelId: 'c1', serverId: 's1', serverName: 'group' }] },
  }),
  sendArea48ShareMessage: async (postId, target, extra) => {
    shareCalls.push([postId, target.channelId, extra?.shareDesc]);
    return { success: true, status: 200 };
  },
};

const mockAsyncStorage = {
  getItem: async (key) => storage.get(key) ?? null,
  setItem: async (key, value) => void storage.set(key, value),
  removeItem: async (key) => void storage.delete(key),
};

const mod = { exports: {} };
vm.runInNewContext(compileTs('src/services/area48Experience.ts'), {
  module: mod,
  exports: mod.exports,
  require: (id) => {
    if (id === '@react-native-async-storage/async-storage')
      return { __esModule: true, default: mockAsyncStorage };
    if (id === '../api/pocket48') return { __esModule: true, default: mockApi };
    if (id === '../utils/accountCenter')
      return { parseExpPayload: (res) => ({ exp: Number(res?.content?.exp ?? 0) }) };
    if (id === '../utils/runtimeLog') return { logInfo: () => {} };
    return require(id);
  },
  setTimeout,
  clearTimeout,
  console,
});

const {
  collectArea48Posts,
  extractArea48NextId,
  extractArea48ShareTargets,
  area48PostFromDetail,
  runArea48ExperienceAutomation,
  loadArea48LastRun,
} = mod.exports;

const parsed = collectArea48Posts({
  content: {
    list: [
      { type: 'BANNER', data: { postId: 'b' } },
      { type: 'POSTS', data: { postsInfo: { postId: '1', hasPraise: 1, likeCount: 7 } } },
      { type: 'POSTS', data: { postsInfo: { postId: '1', hasPraise: 0 } } },
    ],
  },
});
assert.equal(parsed.length, 1);
assert.equal(parsed[0].postId, '1');
assert.equal(parsed[0].hasPraise, true);
assert.equal(parsed[0].likeCount, 7);
assert.equal(extractArea48NextId({ content: { nextId: '99' } }), 99);
assert.equal(
  area48PostFromDetail({ content: { postsInfo: { postId: '9', hasPraise: true } } }).hasPraise,
  true,
);

const first = await runArea48ExperienceAutomation({ maxPosts: 2, delayMs: 0 });
assert.equal(first.scanned, 2);
assert.equal(first.attempted, 2);
assert.equal(first.likes, 2);
assert.equal(first.comments, 2);
assert.equal(first.shares, 2);
assert.equal(first.failures, 0);
assert.deepEqual(
  calls.map((c) => c[0] + ':' + c[1]),
  ['like:p1', 'comment:p1', 'share:p1', 'like:p2', 'comment:p2', 'share:p2'],
);
assert.equal(
  extractArea48ShareTargets({
    content: { shareChannelList: [{ channelId: 1, serverId: 2, serverName: 'g' }] },
  })[0].channelId,
  '1',
);
assert.deepEqual(shareCalls, [
  ['p1', 'c1', 'hello'],
  ['p2', 'c1', 'world'],
]);
assert.equal(first.items[0].commentText, '来打卡啦，感谢分享～');
assert.equal(first.items[0].commented, true);
const lastRun = await loadArea48LastRun();
assert.equal(lastRun.items.length, 2);
assert.equal(lastRun.items[0].commentText, '来打卡啦，感谢分享～');

const second = await runArea48ExperienceAutomation({ maxPosts: 2, delayMs: 0 });
assert.equal(second.attempted, 0);

console.log('✅ area48 experience automation tests passed');

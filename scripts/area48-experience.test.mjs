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
let getShareTargetCalls = 0;
/** @type {Record<string, any>} */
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
  getArea48ShareTargets: async () => {
    getShareTargetCalls += 1;
    return {
      success: true,
      content: { shareChannelList: [{ channelId: 'c1', serverId: 's1', serverName: 'group' }] },
    };
  },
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

let currentToken = 'token-account-a';
const mod = { exports: {} };
vm.runInNewContext(compileTs('src/services/area48Experience.ts'), {
  module: mod,
  exports: mod.exports,
  require: (id) => {
    if (id === '@react-native-async-storage/async-storage')
      return { __esModule: true, default: mockAsyncStorage };
    if (id === '../api/pocket48') return { __esModule: true, default: mockApi };
    if (id === '../store')
      return {
        useSettingsStore: {
          getState: () => ({ settings: { p48Token: currentToken } }),
        },
      };
    if (id === '../utils/accountCenter')
      return { parseExpPayload: (res) => ({ exp: Number(res?.content?.exp ?? 0) }) };
    if (id === '../utils/runtimeLog') return { logInfo: () => {}, logWarn: () => {} };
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
assert.equal(first.shares, 0);
assert.equal(first.failures, 0);
assert.deepEqual(
  calls.map((c) => c[0] + ':' + c[1]),
  ['like:p1', 'comment:p1', 'like:p2', 'comment:p2'],
);
assert.equal(
  extractArea48ShareTargets({
    content: { shareChannelList: [{ channelId: 1, serverId: 2, serverName: 'g' }] },
  })[0].channelId,
  '1',
);
assert.equal(getShareTargetCalls, 0, '不得调用 getArea48ShareTargets');
assert.equal(shareCalls.length, 0, '不得调用 sendArea48ShareMessage 向成员房间发送消息');
assert.equal(first.items[0].commentText, '1');
assert.equal(first.items[0].commented, true);
const lastRun = await loadArea48LastRun();
assert.equal(lastRun.items.length, 2);
assert.equal(lastRun.items[0].commentText, '1');

const second = await runArea48ExperienceAutomation({ maxPosts: 2, delayMs: 0 });
assert.equal(second.attempted, 0);

// 外层 PostInfo / PostDetailBean 的 hasPraise（postsInfo 自身无 hasPraise 字段）必须准确识别
const outerParsed = collectArea48Posts({
  content: {
    list: [
      {
        type: 'POSTS',
        data: { hasPraise: true, postsInfo: { postId: 'p-liked', title: 'liked' } },
      },
      { type: 'POSTS', data: { praise: 1, postsInfo: { postId: 'p-praise-int' } } },
      { type: 'POSTS', data: { hasPraise: false, postsInfo: { postId: 'p-fresh' } } },
    ],
  },
});
assert.equal(outerParsed[0].hasPraise, true, '外层 data.hasPraise=true 应识别为已赞');
assert.equal(outerParsed[1].hasPraise, true, '外层 data.praise=1 应识别为已赞');
assert.equal(outerParsed[2].hasPraise, false);
assert.equal(
  area48PostFromDetail({ content: { hasPraise: true, postsInfo: { postId: 'd-1' } } }).hasPraise,
  true,
  'PostDetailBean 外层 content.hasPraise=true 应识别为已赞',
);

// 主帖点赞失败时自动顺延候选池中的下一条未赞帖子补赞
storage.clear();
calls.length = 0;
mockApi.getArea48Newest = async () => ({
  success: true,
  status: 200,
  content: {
    list: [
      { type: 'POSTS', data: { hasPraise: true, postsInfo: { postId: 'already-liked' } } },
      { type: 'POSTS', data: { hasPraise: false, postsInfo: { postId: 'fail-like' } } },
      { type: 'POSTS', data: { hasPraise: false, postsInfo: { postId: 'fallback-ok' } } },
    ],
  },
});
mockApi.getArea48Recommend = async () => ({ success: true, content: { list: [] } });
mockApi.getArea48PostDetails = async (postId) => ({
  success: true,
  content: { hasPraise: postId === 'already-liked', postsInfo: { postId } },
});
mockApi.likeArea48Post = async (postId) => {
  calls.push(['like', postId]);
  if (postId === 'fail-like') throw new Error('重复点赞');
  return { success: true, status: 200 };
};
const retryRes = await runArea48ExperienceAutomation({ maxPosts: 1, delayMs: 0 });
assert.equal(retryRes.attempted, 1);
assert.equal(retryRes.likes, 1, '主帖点赞失败后应顺延补赞成功');
assert.equal(retryRes.comments, 1);
assert.equal(retryRes.shares, 0);
assert.equal(retryRes.failures, 0);
assert.deepEqual(
  calls.filter((c) => c[0] === 'like').map((c) => c[1]),
  ['fail-like', 'fallback-ok'],
  '应跳过 already-liked 并从 fail-like 顺延到 fallback-ok',
);

// 账号隔离：A 的已完成记录不影响 B；运行途中切换账号立即中止且不污染新账号记录
storage.clear();
calls.length = 0;
currentToken = 'token-acc-A';
mockApi.getArea48Newest = async () => ({
  success: true,
  status: 200,
  content: {
    list: [
      { type: 'POSTS', data: { hasPraise: false, postsInfo: { postId: 'iso-1' } } },
      { type: 'POSTS', data: { hasPraise: false, postsInfo: { postId: 'iso-2' } } },
    ],
  },
});
mockApi.getArea48PostDetails = async (postId) => ({
  success: true,
  content: { hasPraise: false, postsInfo: { postId } },
});
mockApi.likeArea48Post = async (postId) => {
  calls.push(['like', postId]);
  return { success: true, status: 200 };
};
const accARes = await runArea48ExperienceAutomation({ maxPosts: 1, delayMs: 0 });
assert.equal(accARes.attempted, 1);

currentToken = 'token-acc-B';
const accBLastRun = await loadArea48LastRun();
assert.equal(accBLastRun, null, 'account B must not see account A last run');
mockApi.likeArea48Post = async (postId) => {
  calls.push(['like', postId]);
  currentToken = 'token-acc-C'; // switch account mid-run
  return { success: true, status: 200 };
};
calls.length = 0;
const abortedRes = await runArea48ExperienceAutomation({ maxPosts: 2, delayMs: 0 });
assert.equal(abortedRes.attempted, 0, 'mid-run account switch must abort without recording items');
assert.equal(
  calls.filter((c) => c[0] === 'comment').length,
  0,
  'mid-run account switch must not post comment under new account',
);
currentToken = 'token-acc-B';
assert.equal(await loadArea48LastRun(), null, 'aborted run must not persist lastRun for account B');
currentToken = 'token-acc-C';
assert.equal(await loadArea48LastRun(), null, 'aborted run must not persist lastRun for account C');

// Empty token must return early without hitting network or writing unscoped storage keys
storage.clear();
calls.length = 0;
currentToken = '';
const emptyTokenRes = await runArea48ExperienceAutomation({ maxPosts: 1, delayMs: 0 });
assert.equal(emptyTokenRes.attempted, 0);
assert.equal(emptyTokenRes.scanned, 0);
assert.equal(calls.length, 0);
assert.equal(storage.size, 0, 'empty token must not write unscoped storage');
assert.equal(await loadArea48LastRun(), null);

console.log('✅ area48 experience automation tests passed');

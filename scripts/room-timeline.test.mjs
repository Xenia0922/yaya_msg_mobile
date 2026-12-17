import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);

function compileTs(relPath) {
  const source = fs.readFileSync(path.resolve(relPath), 'utf8');
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

function runModule(code, extraRequire = {}) {
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    require: (id) => {
      if (id in extraRequire) return extraRequire[id];
      return require(id);
    },
  };
  vm.runInNewContext(code, sandbox);
  return /** @type {any} */ (mod.exports);
}

const roomCacheLogicMod = runModule(compileTs('src/utils/roomCacheLogic.ts'));
const {
  classifyRoomMessageKind,
  computeRoomMessageTypeCounts,
  formatLocalDateKey,
  getIndexedRoomMessageDateKey,
  getRoomDateFilterFloorMs,
  matchesRoomDateFilter,
  matchesRoomMessageTypeFilter,
  matchesRoomMessageTypeFilters,
} = runModule(compileTs('src/utils/roomTimeline.ts'), {
  './roomCacheLogic': roomCacheLogicMod,
});

assert.equal(classifyRoomMessageKind({ msgType: 'TEXT', bodys: 'hi' }), 'text');
assert.equal(classifyRoomMessageKind({ msgType: 'IMAGE', bodys: '{}' }), 'image');
assert.equal(classifyRoomMessageKind({ msgType: 'AUDIO', bodys: '{}' }), 'voice');
assert.equal(classifyRoomMessageKind({ msgType: 'VIDEO', bodys: '{}' }), 'video');
assert.equal(
  classifyRoomMessageKind({ msgType: 'LIVEPUSH', bodys: JSON.stringify({ liveId: '12' }) }),
  'live',
);
assert.equal(
  classifyRoomMessageKind({
    msgType: 'FLIPCARD',
    bodys: JSON.stringify({ questionId: '9', text: '晚上吃火锅' }),
  }),
  'flip',
);
assert.equal(classifyRoomMessageKind({ msgType: 'EXPRESSIMAGE', bodys: '{}' }), 'sticker');
assert.equal(classifyRoomMessageKind({ msgType: 'PRESENT_TEXT', giftInfo: {} }), 'gift');

assert.equal(matchesRoomMessageTypeFilter({ msgType: 'TEXT', bodys: '晚安' }, 'all'), true);
assert.equal(matchesRoomMessageTypeFilter({ msgType: 'TEXT', bodys: '晚安' }, 'text'), true);
assert.equal(matchesRoomMessageTypeFilter({ msgType: 'IMAGE', bodys: '{}' }, 'image'), true);
assert.equal(matchesRoomMessageTypeFilter({ msgType: 'AUDIO', bodys: '{}' }, 'voice'), true);
assert.equal(
  matchesRoomMessageTypeFilter(
    {
      msgType: 'FLIPCARD',
      bodys: JSON.stringify({ questionId: '9', voiceInfo: { url: 'https://x/a.amr' } }),
    },
    'voice',
  ),
  true,
);
assert.equal(
  matchesRoomMessageTypeFilter(
    { msgType: 'FLIPCARD', bodys: JSON.stringify({ questionId: '9', text: '答' }) },
    'flip',
  ),
  true,
);
assert.equal(
  matchesRoomMessageTypeFilter(
    { msgType: 'LIVEPUSH', bodys: JSON.stringify({ liveId: '1' }) },
    'live',
  ),
  true,
);
assert.equal(
  matchesRoomMessageTypeFilter({ msgType: 'PRESENT_TEXT', giftInfo: { giftId: '1' } }, 'gift'),
  true,
);
assert.equal(
  matchesRoomMessageTypeFilter(
    {
      msgType: 'GIFTREPLY',
      bodys: JSON.stringify({
        giftReplyInfo: { replyName: '粉丝', replyText: '送礼物' },
        text: '谢谢！',
      }),
    },
    'gift',
  ),
  true,
);
assert.equal(
  matchesRoomMessageTypeFilter(
    {
      msgType: 'FLIPCARD',
      bodys: JSON.stringify({
        flipCardInfo: { questionId: '99', answerAudio: 'https://x/flip.amr' },
      }),
    },
    'voice',
  ),
  true,
);
assert.equal(
  matchesRoomMessageTypeFilter(
    {
      msgType: 'FLIPCARD',
      bodys: JSON.stringify({
        flipCardInfo: { questionId: '99', answerAudio: 'https://x/flip.amr' },
      }),
    },
    'flip',
  ),
  true,
);
assert.equal(
  matchesRoomMessageTypeFilter(
    {
      msgType: 'IMAGE',
      bodys: JSON.stringify({ extInfo: { imgUrl: 'https://x/pic.jpg' } }),
    },
    'image',
  ),
  true,
);
assert.equal(matchesRoomMessageTypeFilter({ msgType: 'VIDEO', bodys: '{}' }, 'video'), true);
assert.equal(matchesRoomMessageTypeFilter({ msgType: 'TEXT', bodys: '晚安' }, 'gift'), false);

// 无后缀云信 NOSDN 串门/QChat 媒体附件（含历史误标 TEXT 缓存）类型识别
const nosImageUrl = 'https://kd48-nosdn.yunxinsvr.com/NDA5MzEwOA==/img_hash';
assert.equal(
  classifyRoomMessageKind({
    msgType: 'IMAGE',
    bodys: JSON.stringify({ size: 63422, ext: 'jpg', w: 971, h: 1109, url: nosImageUrl }),
  }),
  'image',
);
assert.equal(
  classifyRoomMessageKind({
    msgType: 'TEXT',
    bodys: { size: 63422, ext: 'jpg', w: 971, h: 1109, url: nosImageUrl, text: '' },
  }),
  'image',
);
assert.equal(
  matchesRoomMessageTypeFilter(
    {
      msgType: 'TEXT',
      bodys: { size: 63422, ext: 'jpg', w: 971, h: 1109, url: nosImageUrl, text: '' },
    },
    'image',
  ),
  true,
);
assert.equal(
  classifyRoomMessageKind({
    msgType: 'TEXT',
    bodys: { ext: 'aac', dur: 4200, url: 'https://kd48-nosdn.yunxinsvr.com/a/h', text: '' },
  }),
  'voice',
);
assert.equal(
  classifyRoomMessageKind({
    msgType: 'TEXT',
    bodys: {
      ext: 'mp4',
      w: 720,
      h: 1280,
      dur: 5000,
      url: 'https://kd48-nosdn.yunxinsvr.com/v/h',
      text: '',
    },
  }),
  'video',
);

// 多选类型叠加过滤测试
assert.equal(matchesRoomMessageTypeFilters({ msgType: 'TEXT', bodys: 'hi' }, []), true);
assert.equal(
  matchesRoomMessageTypeFilters({ msgType: 'IMAGE', bodys: '{}' }, ['image', 'video']),
  true,
);
assert.equal(
  matchesRoomMessageTypeFilters({ msgType: 'VIDEO', bodys: '{}' }, ['image', 'video']),
  true,
);
assert.equal(
  matchesRoomMessageTypeFilters({ msgType: 'TEXT', bodys: 'hi' }, ['image', 'video']),
  false,
);

// 日期过滤与时间下界测试
const refNow = new Date(2026, 6, 15, 16, 30, 0).getTime();
const msgToday = { msgTime: new Date(2026, 6, 15, 9, 0, 0).getTime(), bodys: '今天' };
const msgThreeDaysAgo = { msgTime: new Date(2026, 6, 12, 10, 0, 0).getTime(), bodys: '三天前' };
const msgTenDaysAgo = { msgTime: new Date(2026, 6, 5, 10, 0, 0).getTime(), bodys: '十天前' };
const msgTwoMonthsAgo = { msgTime: new Date(2026, 4, 1, 10, 0, 0).getTime(), bodys: '两个月前' };

assert.equal(formatLocalDateKey(msgToday.msgTime), '2026-07-15');
assert.equal(getRoomDateFilterFloorMs('all', refNow), 0);
assert.equal(getRoomDateFilterFloorMs('today', refNow), new Date(2026, 6, 15).getTime());
assert.equal(matchesRoomDateFilter(msgToday, 'today', refNow), true);
assert.equal(matchesRoomDateFilter(msgThreeDaysAgo, 'today', refNow), false);
assert.equal(matchesRoomDateFilter(msgThreeDaysAgo, '7d', refNow), true);
assert.equal(matchesRoomDateFilter(msgTenDaysAgo, '7d', refNow), false);
assert.equal(matchesRoomDateFilter(msgTenDaysAgo, '30d', refNow), true);
assert.equal(matchesRoomDateFilter(msgTwoMonthsAgo, '30d', refNow), false);
assert.equal(matchesRoomDateFilter(msgTenDaysAgo, '2026-07-05', refNow), true);
assert.equal(matchesRoomDateFilter(msgTenDaysAgo, '2026-07-06', refNow), false);
assert.equal(getIndexedRoomMessageDateKey(msgToday), '2026-07-15');

const countsBatch = [
  { msgType: 'TEXT', bodys: '晚安' },
  { msgType: 'IMAGE', bodys: '{}' },
  { msgType: 'VIDEO', bodys: '{}' },
  {
    msgType: 'FLIPCARD',
    bodys: JSON.stringify({ questionId: '99', voiceInfo: { url: 'https://x/a.amr' } }),
  },
  {
    msgType: 'GIFTREPLY',
    bodys: JSON.stringify({ giftReplyInfo: { replyName: '粉丝' }, text: '谢谢' }),
  },
];
const counted = computeRoomMessageTypeCounts(countsBatch);
assert.equal(counted.all, 5);
assert.equal(counted.text, 2);
assert.equal(counted.image, 1);
assert.equal(counted.video, 1);
assert.equal(counted.flip, 1);
assert.equal(counted.voice, 1);
assert.equal(counted.gift, 1);

console.log('房间消息类型与日期筛选测试通过');

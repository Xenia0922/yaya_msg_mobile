import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const ts = createRequire(import.meta.url)('typescript');

function loadTsModule(relPath, extraRequires = {}) {
  const source = readFileSync(new URL(relPath, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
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
  });
  return mod.exports;
}

const roomCacheLogic = loadTsModule('../src/utils/roomCacheLogic.ts');
const {
  parseRoomGateResponse,
  getErrorApiStatus,
  isRoomPermissionDeniedError,
  isRoomChannelMissingError,
  isPollutedSmallPreview,
} = loadTsModule('../src/utils/roomGate.ts', {
  './roomCacheLogic': roomCacheLogic,
});

// 1. parseRoomGateResponse: 200 开放
const openGate = parseRoomGateResponse({ status: 200, message: 'OK', content: {} });
assert.equal(openGate.kind, 'open');
assert.equal(Object.keys(openGate).length, 1);

// 2. parseRoomGateResponse: 2001 暗号问答 JSON
const qGate = parseRoomGateResponse({
  status: 2001,
  message: '{"questionId":"1034","question":"两个高级马卡龙翻牌问哟❤️"}',
  content: {},
});
assert.equal(qGate.kind, 'question');
assert.equal(qGate.questionId, '1034');
assert.equal(qGate.question, '两个高级马卡龙翻牌问哟❤️');
assert.equal(qGate.status, 2001);

// 3. parseRoomGateResponse: 2002 鸡腿礼物门槛
const giftGate = parseRoomGateResponse({
  status: 2002,
  message: '最近30天内赠送过鸡腿礼物可访问频道(*每30分钟整点刷新)',
});
assert.equal(giftGate.kind, 'gift');
assert.equal(giftGate.status, 2002);
assert.ok(giftGate.message.includes('鸡腿'));

// 4. parseRoomGateResponse: 2003 贡献/守护门槛
const guardGate = parseRoomGateResponse({
  status: 2003,
  message: '需满足守护条件才可进入',
});
assert.equal(guardGate.kind, 'guard');
assert.equal(guardGate.status, 2003);

// 5. parseRoomGateResponse: 403 / 500
const forbiddenGate = parseRoomGateResponse({
  status: 403,
  message: '暂无权限访问该频道',
});
assert.equal(forbiddenGate.kind, 'forbidden');
assert.equal(forbiddenGate.status, 403);

const missingGate = parseRoomGateResponse({
  status: 500,
  message: '频道不存在',
});
assert.equal(missingGate.kind, 'missing');
assert.equal(missingGate.status, 500);

// 6. Error classification helpers
const apiErr403 = Object.assign(new Error('暂无权限访问该频道 (403)'), { apiStatus: 403 });
assert.equal(getErrorApiStatus(apiErr403), 403);
assert.equal(isRoomPermissionDeniedError(apiErr403), true);
assert.equal(isRoomPermissionDeniedError(new Error('get room messages failed (2001)')), true);
assert.equal(isRoomPermissionDeniedError(new Error('暂无权限访问该频道')), true);
assert.equal(isRoomPermissionDeniedError(new Error('network timeout')), false);

assert.equal(isRoomChannelMissingError(new Error('频道不存在 (500)')), true);
assert.equal(isRoomChannelMissingError(new Error('房间不存在')), true);
assert.equal(isRoomChannelMissingError(new Error('internal server error (500)')), false);

// 7. isPollutedSmallPreview checks
assert.equal(
  isPollutedSmallPreview(
    { channelId: '1230636', msgContent: 'hi', msgTime: 1700000000000 },
    { channelId: '1230636', msgContent: 'hi', msgTime: 1700000000000 },
    '1230636',
    '42062791',
  ),
  true,
  '显式命中大房间 channelId 应识别为污染',
);

assert.equal(
  isPollutedSmallPreview(
    { msgIdClient: 'c-101', bodys: '大房间文案', msgTime: 1700000000111 },
    { msgIdClient: 'c-101', bodys: '大房间文案', msgTime: 1700000000111 },
    '1230636',
    '42062791',
  ),
  true,
  '相同 msgIdClient 应识别为污染',
);

assert.equal(
  isPollutedSmallPreview(
    { msgIdServer: 'srv-9', bodys: '同文本', msgTime: 1700000000222 },
    { msgIdServer: 'srv-9', bodys: '同文本', msgTime: 1700000000222 },
  ),
  true,
  '相同 msgIdServer 应识别为污染',
);

assert.equal(
  isPollutedSmallPreview(
    { bodys: '重复文本', msgTime: 1700000000999 },
    { msgContent: '重复文本', msgTime: 1700000000999 },
  ),
  true,
  '完全同时间戳且同内容应识别为污染',
);

assert.equal(
  isPollutedSmallPreview(
    { channelId: 23726029, msgContent: '[图片消息]', msgTime: 0 },
    { channelId: 23512768, msgContent: '[图片消息]', msgTime: 0 },
    '23512768',
    '23726029',
  ),
  false,
  'classic/last/message/get 返回的相同占位文案小房间预览不应误判为污染',
);

assert.equal(
  isPollutedSmallPreview(
    { msgContent: '[图片消息]', msgTime: 0 },
    { msgContent: '[图片消息]', msgTime: 0 },
  ),
  false,
  '无消息ID且msgTime为0的纯文本预览不应误判',
);

console.log('小房间门禁解析与污染预览识别测试通过');

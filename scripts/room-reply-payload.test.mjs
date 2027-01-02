import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const ts = createRequire(import.meta.url)('typescript');
const source = readFileSync(new URL('../src/utils/data.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const htmlSrc = readFileSync(new URL('../src/utils/html.ts', import.meta.url), 'utf8');
const htmlMod = { exports: {} };
vm.runInNewContext(
  ts.transpileModule(htmlSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText,
  { module: htmlMod, exports: htmlMod.exports },
);
const jsonSrc = readFileSync(new URL('../src/utils/json.ts', import.meta.url), 'utf8');
const jsonMod = { exports: {} };
vm.runInNewContext(
  ts.transpileModule(jsonSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText,
  { module: jsonMod, exports: jsonMod.exports },
);
const sandbox = {
  exports: {},
  require: (n) => {
    if (n === './html') return htmlMod.exports;
    if (n === './json') return jsonMod.exports;
    return { translate: (s) => s };
  },
};
vm.runInNewContext(compiled, sandbox);
const { messagePayload, messageText, messagePreviewText, humanizeRawMessageText } = sandbox.exports;

// 实时推送（QChat）把官方 bodys 原文塞在 bodys.text 里：REPLY 是一整段 JSON。
const replyBody = JSON.stringify({
  replyInfo: {
    replyMessageId: 'ecc350d5553b45aeaad4c5c84bbfa61',
    replyName: '从来单推得人心',
    replyText: 'iq拿什么打gen，十零开，百零开，万零开！',
    text: '超孝子佳霞！先突破4强',
    userId: 0,
  },
  messageType: 'REPLY',
});
const pushed = {
  msgType: 'REPLY',
  bodys: {
    text: replyBody,
    messageType: 'REPLY',
    user: { userId: 123, nickName: '最爱纯纯的小N' },
  },
};

const payload = messagePayload(pushed);
assert.ok(payload.replyInfo, 'bodys.text 里的 replyInfo 应被解析出来');
assert.equal(payload.replyInfo.replyName, '从来单推得人心');
assert.equal(payload.messageType, 'REPLY');
assert.equal(payload.user.nickName, '最爱纯纯的小N', '外层 user 不能被覆盖');

const shown = messageText(pushed);
assert.ok(!shown.includes('"replyInfo"'), `气泡不应显示原始 JSON，实际=${shown}`);
assert.ok(shown.includes('超孝子佳霞'), `应显示回复正文，实际=${shown}`);
assert.ok(shown.includes('从来单推得人心'), `应显示被回复者，实际=${shown}`);

// 普通文本里长得像 JSON 的内容不能被误改。
const plain = { msgType: 'TEXT', bodys: { text: '{不是JSON', messageType: 'TEXT' } };
assert.equal(messageText(plain), '{不是JSON');

// HTTP 轮询拿到的 bodys 本身是 JSON 字符串，走原有解析分支。
const polled = { msgType: 'REPLY', bodys: replyBody };
assert.ok(messagePayload(polled).replyInfo);
assert.ok(!messageText(polled).includes('"replyInfo"'));

// 别人把 REPLY 原文当文本粘贴出来时，复制/引用不能再把整段 JSON 带出去。
assert.equal(humanizeRawMessageText(replyBody), '超孝子佳霞！先突破4强');
assert.equal(humanizeRawMessageText('普通文本'), '普通文本');
assert.equal(humanizeRawMessageText('{坏JSON'), '{坏JSON');

// 礼物回复（GIFTREPLY / AUDIO_GIFT_REPLY）带语音解析
const giftReplyAudioBody = JSON.stringify({
  messageType: 'AUDIO_GIFT_REPLY',
  giftReplyInfo: {
    replyName: '柠檬茴香',
    replyText: '送给 周文迪 1个琴音生花',
    voiceUrl: '/voice/2026/11/16/zwd_flower.m4a',
    duration: '5',
    replyGiftInfo: {
      giftName: '琴音生花',
      giftNum: 1,
      picPath: '/mediasource/gift/flower.png',
    },
  },
});
const giftReplyMsg = {
  msgType: 'GIFTREPLY',
  bodys: giftReplyAudioBody,
};
const giftPayload = messagePayload(giftReplyMsg);
assert.ok(giftPayload.giftReplyInfo, 'giftReplyInfo 应被成功解析');
assert.equal(giftPayload.giftReplyInfo.replyName, '柠檬茴香');
assert.equal(giftPayload.giftReplyInfo.voiceUrl, '/voice/2026/11/16/zwd_flower.m4a');

// DELETE 控制消息 / 墓碑识别、ID 提取、房间过滤与预览跳过
{
  /** @param {string} relPath @param {Record<string, any>} imports */
  function loadTs(relPath, imports) {
    const src = readFileSync(new URL(relPath, import.meta.url), 'utf8');
    const out = ts.transpileModule(src, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        esModuleInterop: true,
      },
    }).outputText;
    const mod = { exports: {} };
    vm.runInNewContext(out, {
      module: mod,
      exports: mod.exports,
      require: (/** @type {string} */ id) => {
        if (!(id in imports)) throw new Error(`Unexpected require("${id}") in ${relPath}`);
        return imports[id];
      },
      console,
    });
    return mod.exports;
  }

  const imageThumbMod = loadTs('../src/utils/imageThumb.ts', {});
  const mediaUrlMod = loadTs('../src/utils/mediaUrl.ts', {});
  const dataMod = loadTs('../src/utils/data.ts', {
    '../i18n': { translate: (/** @type {any} */ s) => s },
    './html': htmlMod.exports,
    './imageThumb': imageThumbMod,
    './json': jsonMod.exports,
    './emojiMap': { __esModule: true, default: {} },
  });
  const streamResolverMod = loadTs('../src/player/resolve/streamResolver.ts', {
    '../../utils/data': dataMod,
    '../../constants': { USER_AGENT: '' },
  });
  const mediaUtilsMod = loadTs('../src/screens/followedRooms/mediaUtils.ts', {
    '../../utils/data': dataMod,
    '../../utils/mediaUrl': mediaUrlMod,
    '../../player/resolve/streamResolver': streamResolverMod,
  });
  const formatMod = loadTs('../src/utils/format.ts', {});
  const messageUtils = loadTs('../src/screens/followedRooms/messageUtils.ts', {
    '../../utils/data': dataMod,
    '../../utils/format': formatMod,
    '../../i18n': { t: (/** @type {any} */ s) => s },
  });
  const roomDomain = loadTs('../src/screens/followedRooms/roomDomain.ts', {
    '../../i18n': {
      t: (/** @type {any} */ s, /** @type {any} */ vars) =>
        vars
          ? String(s).replace(/\{(\w+)\}/g, (_m, k) =>
              vars[k] !== undefined ? String(vars[k]) : `{${k}}`,
            )
          : s,
    },
    '../../utils/data': dataMod,
    './messageUtils': messageUtils,
  });

  // (a) QChat pushed DELETE control message
  const qchatDel = {
    msgType: 'DELETE',
    msgTime: 1732400002000,
    bodys: {
      text: '',
      messageType: 'DELETE',
      deleteInfo: { msgIdClient: 'orig-1' },
      user: { userId: 123, nickName: '测试' },
    },
  };
  assert.equal(dataMod.isDeletedMessage(qchatDel), true);
  assert.equal(dataMod.isHiddenControlMessage(qchatDel), true);
  assert.equal(dataMod.messageText(qchatDel), '');
  assert.equal(dataMod.extractDeletedMessageIds(qchatDel).includes('orig-1'), true);

  // (b) HTTP tombstone DELETE + raw 'DELETE' string + extInfo DELETE
  const httpDel = {
    msgType: 'DELETE',
    msgIdClient: 'orig-2',
    bodys: '{"messageType":"DELETE"}',
  };
  assert.equal(dataMod.isDeletedMessage(httpDel), true);
  assert.equal(dataMod.messageText(httpDel), '');
  assert.equal(dataMod.extractDeletedMessageIds(httpDel).includes('orig-2'), true);

  const rawStringDel = { bodys: 'DELETE' };
  assert.equal(dataMod.isDeletedMessage(rawStringDel), true);
  assert.equal(dataMod.messageText(rawStringDel), '');

  const extInfoDel = {
    msgIdClient: 'orig-3',
    extInfo: '{"messageType":"DELETE"}',
    bodys: { text: '', user: { userId: 1 } },
  };
  assert.equal(dataMod.isDeletedMessage(extInfoDel), true);
  assert.equal(dataMod.messageText(extInfoDel), '');
  assert.equal(dataMod.extractDeletedMessageIds(extInfoDel).includes('orig-3'), true);

  // (c) TEAM_VOICE / VOICE_OPERATE / ESSENCE_OPERATE hidden control but not DELETE
  const teamVoice = {
    msgType: 'TEAM_VOICE',
    bodys: { messageType: 'TEAM_VOICE', operateType: 'openVoice' },
  };
  const personalVoice = {
    msgType: 'PERSONAL_VOICE',
    fromAccount: '20260917212815_ggut1bmq27vx7kj',
    bodys: { messageType: 'PERSONAL_VOICE', personalVoiceInfo: { operateType: 'close' } },
  };
  const voiceOp = {
    msgType: 'VOICE_OPERATE',
    bodys: { messageType: 'VOICE_OPERATE' },
  };
  const essenceOp = {
    msgType: 'ESSENCE_OPERATE',
    fromAccount: '20260917212816_z5shnflm',
    bodys: { messageType: 'ESSENCE_OPERATE' },
  };
  const topOp = {
    msgType: 'TOP_OPERATE',
    bodys: { messageType: 'TOP_OPERATE' },
  };
  assert.equal(dataMod.isDeletedMessage(teamVoice), false);
  assert.equal(dataMod.isHiddenControlMessage(teamVoice), true);
  assert.equal(dataMod.messageText(teamVoice), '');
  assert.equal(dataMod.isDeletedMessage(personalVoice), false);
  assert.equal(dataMod.isHiddenControlMessage(personalVoice), true);
  assert.equal(dataMod.messageText(personalVoice), '');
  assert.equal(dataMod.messagePreviewText(personalVoice), '');
  assert.equal(dataMod.isDeletedMessage(voiceOp), false);
  assert.equal(dataMod.isHiddenControlMessage(voiceOp), true);
  assert.equal(dataMod.messageText(voiceOp), '');
  assert.equal(dataMod.isDeletedMessage(essenceOp), false);
  assert.equal(dataMod.isHiddenControlMessage(essenceOp), true);
  assert.equal(dataMod.messageText(essenceOp), '');
  assert.equal(dataMod.messagePreviewText(essenceOp), '');
  assert.equal(dataMod.isHiddenControlMessage(topOp), true);
  assert.equal(dataMod.messageText(topOp), '');

  // (c2) resolveMemberDisplayName skips synthetic placeholder names & isIdolMessage matches accId
  assert.equal(
    roomDomain.resolveMemberDisplayName(
      '用户 20260917212816_z5shnflm',
      '20260917212816_z5shnflm',
      'GNZ48-周文迪',
    ),
    'GNZ48-周文迪',
    '缺昵称合成的占位名应回退到成员真实名称',
  );
  assert.equal(
    roomDomain.resolveMemberDisplayName('未知用户', '100', 'GNZ48-周文迪'),
    'GNZ48-周文迪',
  );
  assert.equal(
    roomDomain.resolveMemberDisplayName('周文迪小号', '100', 'GNZ48-周文迪'),
    '周文迪小号',
    '真实昵称应原样保留',
  );
  assert.equal(
    roomDomain.isIdolMessage(
      { fromAccount: '20260917212816_z5shnflm', bodys: { text: '早安' } },
      { id: '999', ownerName: 'GNZ48-周文迪', accId: '20260917212816_z5shnflm' },
      true,
    ),
    true,
    '仅带云信 fromAccount 的成员消息应通过 accId 识别为房主',
  );

  // (d) Normal user TEXT literal 'DELETE' must NOT be treated as DELETE control
  const userTextObj = { msgType: 'TEXT', bodys: { text: 'DELETE', messageType: 'TEXT' } };
  const userTextStr = { msgType: 'TEXT', bodys: 'DELETE' };
  assert.equal(dataMod.isDeletedMessage(userTextObj), false);
  assert.equal(dataMod.isHiddenControlMessage(userTextObj), false);
  assert.equal(dataMod.messageText(userTextObj), 'DELETE');
  assert.equal(dataMod.isDeletedMessage(userTextStr), false);
  assert.equal(dataMod.isHiddenControlMessage(userTextStr), false);
  assert.equal(dataMod.messageText(userTextStr), 'DELETE');

  // (e) qchatToRoomMessage preserves msgIdClient and messageKey resolves it
  const mappedLive = messageUtils.qchatToRoomMessage({
    uuid: 'client-uuid-99',
    serverId: 10,
    channelId: 20,
    fromAccount: 'acc',
    fromNick: 'Tester',
    time: 1732400001000,
    text: 'hello',
    messageType: 'TEXT',
    attachment: {},
    ext: { user: { userId: 77, nickName: 'Tester' } },
  });
  assert.equal(mappedLive.msgIdClient, 'client-uuid-99');
  assert.equal(roomDomain.messageKey({ msgIdClient: 'only-client-1' }), 'only-client-1');

  // (f) mergeMessages evicts deleted target by msgIdClient without inserting DELETE tombstone
  const existing = {
    msgIdClient: 'orig-1',
    msgTime: 1732400001000,
    msgType: 'TEXT',
    bodys: { text: '准备撤回的消息', messageType: 'TEXT' },
  };
  const kept = {
    msgId: 'keep-1',
    msgTime: 1732400000000,
    msgType: 'TEXT',
    bodys: { text: '保留消息', messageType: 'TEXT' },
  };
  const afterMerge = roomDomain.mergeMessages([existing, kept], [qchatDel]);
  assert.deepEqual(
    Array.from(afterMerge, (/** @type {any} */ m) => m.msgId || m.msgIdClient),
    ['keep-1'],
    '收到带 msgIdClient 的 DELETE 后必须移除原消息且不残留 DELETE 气泡',
  );

  // (g) filterVisibleRoomMessages strips DELETE + TEAM_VOICE and evicts target messages
  const filteredRes = roomDomain.filterVisibleRoomMessages([
    {
      msgIdClient: 'orig-2',
      msgTime: 1732400001500,
      msgType: 'TEXT',
      bodys: { text: '将被过滤', messageType: 'TEXT' },
    },
    httpDel,
    teamVoice,
    kept,
  ]);
  assert.equal(filteredRes.deletedIdsFound.includes('orig-2'), true);
  assert.deepEqual(
    Array.from(filteredRes.visible, (/** @type {any} */ m) => m.msgId || m.msgIdClient),
    ['keep-1'],
  );

  // (h) findLastMessage / findSmallLastMessage skip DELETE records
  const member = { id: '77', channelId: '20', yklzId: '21' };
  const bigMsgs = [
    { ...qchatDel, channelId: '20', userId: '77' },
    { ...kept, channelId: '20', userId: '77', msgTime: 1732400000500 },
  ];
  const smallMsgs = [
    { ...httpDel, channelId: '21', userId: '77' },
    {
      msgId: 'small-keep',
      channelId: '21',
      userId: '77',
      msgType: 'TEXT',
      bodys: { text: '小房间消息' },
    },
  ];
  assert.equal(messageUtils.findLastMessage(bigMsgs, member)?.msgId, 'keep-1');
  assert.equal(messageUtils.findSmallLastMessage(smallMsgs, member)?.msgId, 'small-keep');

  // (i) messagePreviewText preserves media labels for room list rows while messageText remains empty
  const imgMsg = {
    msgId: 'img-1',
    msgType: 'IMAGE',
    bodys: JSON.stringify({ url: 'https://source.48.cn/a.jpg', width: 100, height: 100 }),
  };
  const audioMsg = {
    msgId: 'aud-1',
    msgType: 'AUDIO',
    bodys: JSON.stringify({ url: 'https://source.48.cn/a.m4a', dur: 3000 }),
  };
  const videoMsg = {
    msgId: 'vid-1',
    msgType: 'VIDEO',
    bodys: JSON.stringify({ url: 'https://source.48.cn/a.mp4' }),
  };
  const captionedImg = {
    msgId: 'img-2',
    msgType: 'IMAGE',
    bodys: { text: '早安图', url: 'https://source.48.cn/b.jpg' },
  };
  assert.equal(messageText(imgMsg), '', 'chat bubble skips redundant [图片消息]');
  assert.equal(messagePreviewText(imgMsg), '[图片消息]', 'room list keeps [图片消息]');
  assert.equal(messagePreviewText(audioMsg), '[语音消息]');
  assert.equal(messagePreviewText(videoMsg), '[视频消息]');
  assert.equal(messagePreviewText(captionedImg), '早安图');
  assert.equal(messagePreviewText(httpDel), '', 'deleted control msg stays empty in preview');

  // (j) 礼物消息在 QChat(__live) 与 HTTP(msgidClient/msgidServer) 双轨并行时的去重与 1-to-1 对账
  const makeLiveGift = (uuid, serverIdStr, time, giftName = '荧光棒', userId = 88) =>
    messageUtils.qchatToRoomMessage({
      uuid,
      msgIdClient: uuid,
      msgIdServer: serverIdStr,
      serverId: 10,
      channelId: 20,
      fromAccount: 'fan',
      fromNick: '粉丝',
      time,
      text: '',
      messageType: 'PRESENT_TEXT',
      attachment: {},
      ext: { user: { userId, nickName: '粉丝' }, giftInfo: { giftName, giftNum: 1 } },
    });
  const makeHttpGift = (msgidClient, msgidServer, time, giftName = '荧光棒', userId = '88') => ({
    msgidClient,
    msgidServer,
    msgTime: time,
    msgType: 'GIFT_TEXT',
    senderUserId: userId,
    senderName: '粉丝',
    bodys: JSON.stringify({ giftInfo: { giftName, giftNum: 1 } }),
  });

  const liveGiftA = makeLiveGift('gift-uuid-1', 'srv-100', 1732400100000);
  assert.equal(liveGiftA.msgIdClient, 'gift-uuid-1');
  assert.equal(liveGiftA.msgidClient, 'gift-uuid-1');
  assert.equal(liveGiftA.msgIdServer, 'srv-100');
  assert.equal(liveGiftA.msgidServer, 'srv-100');

  const httpGiftA = makeHttpGift('gift-uuid-1', 'srv-100', 1732400100020);
  const dedupByClient = roomDomain.mergeMessages([liveGiftA], [httpGiftA]);
  assert.equal(dedupByClient.length, 1, '同 clientId 的 QChat 与 HTTP 礼物应合并为 1 条');
  assert.equal(dedupByClient[0].__live, undefined, '合并后应保留权威 HTTP 礼物记录');

  const liveSrvOnly = makeLiveGift('live-diff-client', 'srv-only-2', 1732400200000);
  const httpSrvOnly = makeHttpGift('http-diff-client', 'srv-only-2', 1732400200030);
  assert.equal(
    roomDomain.mergeMessages([liveSrvOnly], [httpSrvOnly]).length,
    1,
    '仅共享 msgidServer 的礼物消息也应去重',
  );

  // 不同 ID 但同一发送者/礼物/数量在 2.5s 内的跨源礼物，1-to-1 对账；连送 2 个相同礼物则保留 2 条
  const liveG1 = makeLiveGift('live-rand-1', 'srv-r1', 1732400300100, '荧光棒-X');
  const liveG2 = makeLiveGift('live-rand-2', 'srv-r2', 1732400300600, '荧光棒-X');
  const httpG1 = makeHttpGift('http-diff-1', 'srv-h1', 1732400300150, '荧光棒-X');
  const httpG2 = makeHttpGift('http-diff-2', 'srv-h2', 1732400300650, '荧光棒-X');
  const semanticSingle = roomDomain.mergeMessages([liveG1], [httpG1]);
  assert.equal(semanticSingle.length, 1, '跨源不同 ID 同礼物在窗口内应 1-to-1 消重');
  assert.equal(semanticSingle[0].msgidClient, 'http-diff-1');

  const rapidTwo = roomDomain.mergeMessages([liveG1, liveG2], [httpG1, httpG2]);
  assert.equal(rapidTwo.length, 2, '连送两个相同礼物经跨源合并后必须精确保留 2 条');

  const selfHealed = roomDomain.mergeMessages([liveGiftA, httpGiftA], []);
  assert.equal(selfHealed.length, 1, 'prev 中已存在的重复礼物在 merge 时应自愈');

  // 大时钟偏差（4.5s）跨源礼物 & 本地缓存同列自愈（正序/反序）
  const liveSkewed = makeLiveGift('live-skew-1', 'srv-skew-l', 1732400400100, '荧光棒-B');
  const httpSkewed = makeHttpGift('http-skew-1', 'srv-skew-h', 1732400404600, '荧光棒-B');
  assert.equal(
    roomDomain.mergeMessages([], [liveSkewed, httpSkewed]).length,
    1,
    '缓存数组中已混入的 4.5s 时差 live+http 同礼物应自愈为 1 条',
  );
  const healedHttpFirst = roomDomain.mergeMessages([], [httpSkewed, liveSkewed]);
  assert.equal(healedHttpFirst.length, 1, 'http 在前的重复缓存也应自愈为 1 条');
  assert.equal(healedHttpFirst[0].__live, undefined);

  // QChat userId=0 缺失但同 senderName / fromAccount 的礼物与 HTTP 礼物去重
  const liveMissingUid = messageUtils.qchatToRoomMessage({
    uuid: 'live-zero-uid',
    msgIdClient: 'live-zero-uid',
    msgIdServer: 'srv-z-l',
    serverId: 10,
    channelId: 20,
    fromAccount: '',
    fromNick: '仙欲喵',
    time: 1732400500123,
    text: '',
    messageType: 'PRESENT_TEXT',
    attachment: {},
    ext: {
      user: { userId: 0, nickName: '仙欲喵' },
      giftInfo: { giftName: '荧光棒-NIII', giftNum: 1 },
    },
  });
  const httpNamed = {
    msgidClient: 'http-named-1',
    msgidServer: 'srv-z-h',
    msgTime: 1732400501200,
    msgType: 'GIFT_TEXT',
    senderUserId: '888',
    senderName: '仙欲喵',
    bodys: JSON.stringify({ giftInfo: { giftName: '荧光棒-NIII', giftNum: 1 } }),
  };
  const zeroUidMerged = roomDomain.mergeMessages([liveMissingUid], [httpNamed]);
  assert.equal(zeroUidMerged.length, 1, 'QChat userId 缺失时应通过 senderName 合并 HTTP 礼物');
  assert.equal(zeroUidMerged[0].msgidClient, 'http-named-1');

  // 同毫秒同源回声折叠 vs 500ms 连送保留 2 条
  const httpEcho1 = makeHttpGift('http-echo-1', 'srv-e1', 1732400600123, '巧克力');
  const httpEcho2 = makeHttpGift('http-echo-2', 'srv-e2', 1732400600123, '巧克力');
  assert.equal(
    roomDomain.mergeMessages([httpEcho1], [httpEcho2]).length,
    1,
    '同毫秒同源礼物回声应折叠为 1 条',
  );
  const httpTap1 = makeHttpGift('http-tap-1', 'srv-t1', 1732400700123, '巧克力');
  const httpTap2 = makeHttpGift('http-tap-2', 'srv-t2', 1732400700623, '巧克力');
  assert.equal(
    roomDomain.mergeMessages([httpTap1], [httpTap2]).length,
    2,
    '500ms 连续点击两次礼物必须保留 2 条',
  );

  // QChat 缺少 userId 但携带非数字 fromAccount（云信 accid）与 HTTP 数字 userId 跨命名空间合并
  const liveAccOnly = messageUtils.qchatToRoomMessage({
    uuid: 'live-acc-only',
    msgIdClient: 'live-acc-only',
    msgIdServer: 'srv-acc-l',
    serverId: 10,
    channelId: 20,
    fromAccount: '20260917212815_fanacc1',
    fromNick: '房日兔',
    time: 1732400800120,
    text: '',
    messageType: 'PRESENT_TEXT',
    attachment: {},
    ext: {
      user: { userId: 0, nickName: '房日兔' },
      giftInfo: { giftName: '皇冠', giftNum: 1, money: 5000 },
    },
  });
  const httpCrown = {
    msgidClient: 'http-crown-1',
    msgidServer: 'srv-acc-h',
    msgTime: 1732400800450,
    msgType: 'GIFT_TEXT',
    senderUserId: '567890',
    senderName: '房日兔',
    bodys: JSON.stringify({ giftInfo: { giftName: '皇冠', giftNum: 1, money: 5000 } }),
  };
  const crossNamespaceMerged = roomDomain.mergeMessages([liveAccOnly], [httpCrown]);
  assert.equal(
    crossNamespaceMerged.length,
    1,
    'QChat 仅带云信 fromAccount 与 HTTP 数字 userId 的同一粉丝礼物应去重为 1 条',
  );
  assert.equal(crossNamespaceMerged[0].msgidClient, 'http-crown-1');

  // 两个不同数字 userId 的同名粉丝送相同礼物不能误合并
  const httpOtherFan = {
    msgidClient: 'http-crown-other',
    msgidServer: 'srv-other-h',
    msgTime: 1732400800450,
    msgType: 'GIFT_TEXT',
    senderUserId: '999999',
    senderName: '房日兔',
    bodys: JSON.stringify({ giftInfo: { giftName: '皇冠', giftNum: 1, money: 5000 } }),
  };
  assert.equal(
    roomDomain.mergeMessages([httpCrown], [httpOtherFan]).length,
    2,
    '不同数字 userId 的同名粉丝送礼不能误合并',
  );

  // QChat 实时推送 (__live: true) 与 QChat 历史拉取 ({ live: false }) 的同礼物不同 ID 应去重
  const qchatLiveGift = messageUtils.qchatToRoomMessage({
    uuid: 'qc-live-1',
    msgIdClient: 'qc-live-1',
    msgIdServer: 'qc-srv-1',
    serverId: 10,
    channelId: 20,
    fromAccount: '20260917212815_fanacc1',
    fromNick: '房日兔',
    time: 1732400900100,
    text: '',
    messageType: 'PRESENT_TEXT',
    attachment: {},
    ext: {
      user: { userId: 567890, nickName: '房日兔' },
      giftInfo: { giftName: '皇冠', giftNum: 1, money: 5000 },
    },
  });
  const qchatHistGift = messageUtils.qchatToRoomMessage(
    {
      uuid: 'qc-hist-1',
      msgIdClient: 'qc-hist-1',
      msgIdServer: 'qc-srv-2',
      serverId: 10,
      channelId: 20,
      fromAccount: '20260917212815_fanacc1',
      fromNick: '房日兔',
      time: 1732400900350,
      text: '',
      messageType: 'PRESENT_TEXT',
      attachment: {},
      ext: {
        user: { userId: 567890, nickName: '房日兔' },
        giftInfo: { giftName: '皇冠', giftNum: 1, money: 5000 },
      },
    },
    { live: false },
  );
  assert.equal(qchatHistGift.__live, undefined, 'QChat 历史消息不应带 __live 标记');
  const qchatLiveVsHist = roomDomain.mergeMessages([qchatLiveGift], [qchatHistGift]);
  assert.equal(qchatLiveVsHist.length, 1, 'QChat 实时与 QChat 历史同礼物应合并为 1 条');
  assert.equal(qchatLiveVsHist[0].msgIdClient, 'qc-hist-1');

  // 同源双类型大礼物回声（如 PRESENT_TEXT + PRESENT_GLOBAL）应去重并保留常规礼物消息
  const qchatGlobalEcho = messageUtils.qchatToRoomMessage(
    {
      uuid: 'qc-global-1',
      msgIdClient: 'qc-global-1',
      msgIdServer: 'qc-srv-g1',
      serverId: 10,
      channelId: 20,
      fromAccount: '20260917212815_fanacc1',
      fromNick: '房日兔',
      time: 1732400900420,
      text: '',
      messageType: 'PRESENT_GLOBAL',
      attachment: {},
      ext: {
        user: { userId: 567890, nickName: '房日兔' },
        giftInfo: { giftName: '皇冠', giftNum: 1, money: 5000 },
      },
    },
    { live: false },
  );
  const dualTypeMerged = roomDomain.mergeMessages([qchatGlobalEcho], [qchatHistGift]);
  assert.equal(dualTypeMerged.length, 1, '同源 PRESENT_GLOBAL 与 PRESENT_TEXT 大礼物应折叠为 1 条');
  assert.equal(dualTypeMerged[0].msgType, 'PRESENT_TEXT');

  // 整秒时间戳（timeMs % 1000 === 0）同源精确回声也应折叠为 1 条
  const wholeSec1 = makeHttpGift('http-sec-1', 'srv-s1', 1732401000000, '皇冠');
  const wholeSec2 = makeHttpGift('http-sec-2', 'srv-s2', 1732401000000, '皇冠');
  assert.equal(
    roomDomain.mergeMessages([wholeSec1], [wholeSec2]).length,
    1,
    '整秒时间戳的同源礼物精确回声应折叠为 1 条',
  );

  // 同毫秒 PRESENT_GLOBAL 先到 + PRESENT_TEXT 后到，应保留 PRESENT_TEXT
  const qchatGlobalSameMs = messageUtils.qchatToRoomMessage(
    {
      uuid: 'qc-global-same-ms',
      msgIdClient: 'qc-global-same-ms',
      msgIdServer: 'qc-srv-gsm',
      serverId: 10,
      channelId: 20,
      fromAccount: '20260917212815_fanacc1',
      fromNick: '房日兔',
      time: 1732400900350,
      text: '',
      messageType: 'PRESENT_GLOBAL',
      attachment: {},
      ext: {
        user: { userId: 567890, nickName: '房日兔' },
        giftInfo: { giftName: '皇冠', giftNum: 1, money: 5000 },
      },
    },
    { live: false },
  );
  const dualSameMs = roomDomain.mergeMessages([qchatGlobalSameMs], [qchatHistGift]);
  assert.equal(dualSameMs.length, 1, '同毫秒 PRESENT_GLOBAL 与 PRESENT_TEXT 应折叠为 1 条');
  assert.equal(dualSameMs[0].msgType, 'PRESENT_TEXT', '同毫秒双类型回声应保留 PRESENT_TEXT');

  // 口袋48 大礼物在 QChat 历史/实时中会同时发出 GIFT_TEXT + PRESENT_FULLSCREEN / PRESENT_FULLSCREEN_TWO / PRESENT_NORMAL / PRESENT_GLOBAL，
  // 即使时间戳相差 2 秒以上或三包并发，特效触发包必须全部过滤，仅保留 1 条正式 GIFT_TEXT 气泡
  const qchatGiftBubble = messageUtils.qchatToRoomMessage(
    {
      uuid: 'qc-big-bubble',
      msgIdClient: 'qc-big-bubble',
      msgIdServer: 'qc-srv-bubble',
      serverId: 10,
      channelId: 20,
      fromAccount: '20260917212815_fanacc1',
      fromNick: '房日兔',
      time: 1732400950000,
      text: '',
      messageType: 'GIFT_TEXT',
      attachment: {},
      ext: {
        user: { userId: 567890, nickName: '房日兔' },
        giftInfo: { giftName: '皇冠', giftNum: 1, money: 5000 },
      },
    },
    { live: false },
  );
  const effectTypes = [
    'PRESENT',
    'PRESENT_NORMAL',
    'PRESENT_FULLSCREEN',
    'PRESENT_FULLSCREEN_TWO',
    'PRESENT_EMOTION',
    'PRESENT_GLOBAL',
    'PRESENT_GLOBAL_V2',
  ];
  const effectMessages = effectTypes.map((tp, idx) =>
    messageUtils.qchatToRoomMessage(
      {
        uuid: `qc-effect-${idx}`,
        msgIdClient: `qc-effect-${idx}`,
        msgIdServer: `qc-srv-effect-${idx}`,
        serverId: 10,
        channelId: 20,
        fromAccount: 'pocket48_gift_bot',
        fromNick: '房日兔',
        time: 1732400950000 + (idx + 1) * 1800,
        text: '',
        messageType: tp,
        attachment: {},
        ext: {
          user: { id: 567890, nickName: '房日兔' },
          giftInfo: { giftName: '皇冠 ', giftNum: 1, money: 5000 },
        },
      },
      { live: false },
    ),
  );
  const bigGiftMerged = roomDomain.mergeMessages(effectMessages, [qchatGiftBubble]);
  assert.equal(
    bigGiftMerged.length,
    1,
    '所有房间礼物特效触发包（PRESENT_FULLSCREEN / PRESENT_NORMAL / PRESENT_GLOBAL 等）均应被过滤，仅留 1 条 GIFT_TEXT',
  );
  assert.equal(bigGiftMerged[0].msgType, 'GIFT_TEXT');

  // 历史礼物 3 秒后用户再次送出同名实时礼物，不应被误当成跨源重复吞掉
  const laterLiveGift = messageUtils.qchatToRoomMessage(
    {
      uuid: 'qc-live-later',
      msgIdClient: 'qc-live-later',
      msgIdServer: 'qc-srv-later',
      serverId: 10,
      channelId: 20,
      fromAccount: '20260917212815_fanacc1',
      fromNick: '房日兔',
      time: 1732400903350,
      text: '',
      messageType: 'PRESENT_TEXT',
      attachment: {},
      ext: {
        user: { userId: 567890, nickName: '房日兔' },
        giftInfo: { giftName: '皇冠', giftNum: 1, money: 5000 },
      },
    },
    { live: true },
  );
  assert.equal(
    roomDomain.mergeMessages([qchatHistGift], [laterLiveGift]).length,
    2,
    '历史礼物 3 秒后的新实时礼物应保留为 2 条',
  );

  // (k) findLastMessage / findSmallLastMessage 过滤粉丝发言与礼物，仅保留偶像/合法兜底预览
  const member77 = { id: '77', userId: '77', channelId: '20', yklzId: '21' };
  const fanTextMsg = {
    msgId: 'fan-1',
    channelId: '20',
    ownerId: '77',
    msgType: 'TEXT',
    extInfo: JSON.stringify({ user: { userId: '999', nickName: '路人粉', roleId: 1 } }),
    bodys: { text: '粉丝在房间说话了' },
  };
  const fanRoleOnlyMsg = {
    msgId: 'fan-2',
    channelId: '20',
    msgType: 'TEXT',
    bodys: { text: '仅有 roleId=1 的粉丝发言', user: { roleId: 1 } },
  };
  const fanGiftMsg = {
    msgId: 'fan-gift-1',
    channelId: '20',
    msgType: 'GIFT_TEXT',
    bodys: { giftInfo: { giftName: '荧光棒', giftNum: 1 } },
  };
  const idolKeepMsg = {
    msgId: 'idol-1',
    channelId: '20',
    userId: '77',
    msgType: 'TEXT',
    bodys: { text: '晚安啦大家' },
  };
  const smallFanMsg = {
    msgId: 'small-fan-1',
    channelId: '21',
    senderUserId: '555',
    msgType: 'TEXT',
    bodys: { text: '小房间粉丝发言' },
  };
  const smallIdolMsg = {
    msgId: 'small-idol-1',
    channelId: '21',
    senderUserId: '77',
    msgType: 'TEXT',
    bodys: { text: '小房间成员消息' },
  };
  assert.equal(
    messageUtils.findLastMessage([fanTextMsg, fanRoleOnlyMsg, fanGiftMsg, idolKeepMsg], member77)
      ?.msgId,
    'idol-1',
    '大房间列表预览必须跳过粉丝发言和礼物消息',
  );
  assert.equal(
    messageUtils.findLastMessage([fanTextMsg, fanGiftMsg], member77),
    null,
    '仅有粉丝发言/礼物时不应回显到大房间预览',
  );
  assert.equal(
    messageUtils.findSmallLastMessage([smallFanMsg, smallIdolMsg], member77)?.msgId,
    'small-idol-1',
    '小房间列表预览同样必须跳过粉丝发言',
  );
  const minimalLastMsg = {
    msgId: 'min-1',
    channelId: '20',
    ownerId: '77',
    bodys: { text: '接口精简预览字段' },
  };
  assert.equal(
    messageUtils.findLastMessage([minimalLastMsg], member77)?.msgId,
    'min-1',
    '未携带发送者 ID/fan 标记的精简 lastMsgList 记录仍应允许显示',
  );

  // (l) 串门成员实时 QChat 图片（无后缀 kd48-nosdn URL + ext:"jpg" + size:63422）与旧缓存误标 TEXT 自愈
  const nosImageUrl = 'https://kd48-nosdn.yunxinsvr.com/NDA5MzEwOA==/bmltYV8xMTMzMjAxMzQwNjdfMTc5';
  const visitingQChatImage = messageUtils.qchatToRoomMessage({
    uuid: 'visit-img-qchat',
    msgIdClient: 'visit-img-qchat',
    msgIdServer: 'srv-visit-img',
    serverId: 2312098,
    channelId: 2770185,
    fromAccount: '20221009034056_idr46zdqlz1pk21',
    fromNick: 'SNH48-谭思慧',
    time: 1796208471646,
    text: '',
    messageType: 'IMAGE',
    attachment: {
      size: 63422,
      ext: 'jpg',
      w: 971,
      h: 1109,
      md5: 'ab00561fa00c965b0c58f582ce1d479a',
      url: nosImageUrl,
    },
    ext: {
      module: 'QCHAT',
      channelRole: '3',
      user: { userId: 89653513, nickName: 'SNH48-谭思慧', roleId: 3 },
    },
  });
  assert.equal(dataMod.messageText(visitingQChatImage), '', '图片消息不应泄露 size 数字');
  assert.equal(dataMod.messagePreviewText(visitingQChatImage), '[图片消息]');
  const liveImageUrls = mediaUtilsMod.pickPlayableUrls([
    visitingQChatImage,
    messageUtils.extraInfo(visitingQChatImage),
    messageUtils.messageBody(visitingQChatImage),
  ]);
  assert.equal(liveImageUrls[0], nosImageUrl);
  assert.equal(
    mediaUtilsMod.classifyMedia(
      liveImageUrls[0],
      'IMAGE',
      dataMod.messageText(visitingQChatImage),
      messageUtils.messageBody(visitingQChatImage),
    ),
    'image',
  );

  // 本地缓存曾错误写死 messageType:'TEXT' 时仍应自愈为图片而非输出 '63422' / 'SNH48-谭思慧' 或 'link'
  const cachedBrokenQChatImage = {
    msgIdClient: 'visit-img-cached',
    msgTime: 1796208471646,
    msgType: 'TEXT',
    bodys: {
      size: 63422,
      ext: 'jpg',
      w: 971,
      h: 1109,
      md5: 'ab00561fa00c965b0c58f582ce1d479a',
      url: nosImageUrl,
      text: '',
      messageType: 'TEXT',
      user: { userId: 89653513, nickName: 'SNH48-谭思慧', roleId: 3 },
    },
  };
  assert.equal(
    dataMod.messageText(cachedBrokenQChatImage),
    '',
    '旧缓存 msgType=TEXT 图片不能泄露 63422 或发送者昵称',
  );
  assert.equal(dataMod.messagePreviewText(cachedBrokenQChatImage), '[图片消息]');
  const cachedBody = messageUtils.messageBody(cachedBrokenQChatImage);
  const cachedImageUrls = mediaUtilsMod.pickPlayableUrls([cachedBrokenQChatImage, cachedBody]);
  assert.equal(
    mediaUtilsMod.classifyMedia(
      cachedImageUrls[0],
      'TEXT',
      dataMod.messageText(cachedBrokenQChatImage),
      cachedBody,
    ),
    'image',
  );

  // 无后缀 NOSDN 音频 / 视频兼容（含缓存 TEXT）
  const cachedBrokenAudio = {
    msgType: 'TEXT',
    bodys: {
      ext: 'aac',
      dur: 4200,
      size: 12000,
      url: 'https://kd48-nosdn.yunxinsvr.com/a/audio_blob',
      text: '',
      messageType: 'TEXT',
    },
  };
  assert.equal(dataMod.messageText(cachedBrokenAudio), '');
  assert.equal(dataMod.messagePreviewText(cachedBrokenAudio), '[语音消息]');
  assert.equal(
    mediaUtilsMod.classifyMedia(cachedBrokenAudio.bodys.url, 'TEXT', '', cachedBrokenAudio.bodys),
    'audio',
  );

  const cachedBrokenVideo = {
    msgType: 'TEXT',
    bodys: {
      ext: 'mp4',
      w: 720,
      h: 1280,
      dur: 5000,
      size: 987654,
      url: 'https://kd48-nosdn.yunxinsvr.com/v/video_blob',
      text: '',
      messageType: 'TEXT',
    },
  };
  assert.equal(dataMod.messageText(cachedBrokenVideo), '');
  assert.equal(dataMod.messagePreviewText(cachedBrokenVideo), '[视频消息]');
  assert.equal(
    mediaUtilsMod.classifyMedia(cachedBrokenVideo.bodys.url, 'TEXT', '', cachedBrokenVideo.bodys),
    'video',
  );

  // 旧版 TEXT(type=0) 塞入 JSON REPLY 的消息必须正常解包，绝不泄漏原始 JSON
  const legacyTextReply = {
    msgType: 'TEXT',
    bodys: {
      text: replyBody,
      messageType: 'TEXT',
    },
  };
  const legacyShown = dataMod.messageText(legacyTextReply);
  assert.ok(
    !legacyShown.includes('"replyInfo"'),
    `旧版 TEXT 回复不应泄漏 JSON，实际=${legacyShown}`,
  );
  assert.ok(legacyShown.includes('超孝子佳霞'), `旧版 TEXT 回复应保留正文，实际=${legacyShown}`);

  // 嵌套 JSON replyText 递归解包
  const nestedReplyBody = JSON.stringify({
    messageType: 'REPLY',
    replyInfo: {
      replyMessageId: 'm2',
      replyName: 'A',
      replyText: replyBody,
      text: '二次回复内容',
    },
  });
  assert.equal(dataMod.humanizeRawMessageText(nestedReplyBody), '二次回复内容');

  // SHARE_POSTS + <a href="vote://..."> 投票链接：绝不误判为直播，且剥离原始 HTML <a> 标签
  const sharePostItem = {
    msgType: 'SHARE_POSTS',
    bodys: {
      shareType: 'SHARE_POSTS',
      jumpPath: 'post/detail?id=767484092250656768',
      shareTitle: '动态',
      shareDesc: '<a href="vote://767484092250656768">【投票】最佳公演舞台评选</a>',
    },
  };
  assert.equal(
    mediaUtilsMod.extractLiveIdFromText(sharePostItem.bodys),
    '',
    'SHARE_POSTS 不应提取出 liveId',
  );
  assert.equal(
    mediaUtilsMod.extractLiveIdFromText('post/detail?id=767484092250656768'),
    '',
    'post/detail?id= 不应匹配为 liveId',
  );
  assert.equal(
    mediaUtilsMod.extractLiveIdFromText('<a href="vote://767484092250656768">投票</a>'),
    '',
    'vote:// 不应匹配为 liveId',
  );
  assert.equal(
    mediaUtilsMod.extractLiveIdFromText(
      'https://h5.48.cn/2019appshare/memberLiveShare/index.html?id=123456789',
    ),
    '123456789',
    '真实直播分享链接仍应提取出 liveId',
  );
  assert.equal(
    mediaUtilsMod.extractLiveIdFromText('https://h5.48.cn/live/987654321'),
    '987654321',
    '/live/{id} 仍应提取出 liveId',
  );
  const sharePostShown = dataMod.messageText(sharePostItem);
  assert.ok(!sharePostShown.includes('<a '), `不应泄漏原始 HTML 标签，实际=${sharePostShown}`);
  assert.ok(
    sharePostShown.includes('【投票】最佳公演舞台评选'),
    `应保留投票锚点可读文案，实际=${sharePostShown}`,
  );

  // 普通聊天含 "live"/"video" + 外部 http URL 不应被误判为 live/video 媒体卡
  assert.equal(
    mediaUtilsMod.classifyMedia(
      'https://example.com/article/123',
      'TEXT',
      'check this live news',
      {},
    ),
    'link',
  );
  assert.equal(
    mediaUtilsMod.classifyMedia('https://example.com/page', 'TEXT', 'watch my video later', {}),
    'link',
  );
}

// sendRoomTextMessage：回复走 qchatSendCustom(type=100) + 官方 ReplyAttachment 结构；普通文本走 qchatSend
{
  const sendCalls = [];
  const customCalls = [];
  const qchatSrc = readFileSync(
    new URL('../src/services/pocketNim/qchat.ts', import.meta.url),
    'utf8',
  );
  const qchatCode = ts.transpileModule(qchatSrc, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const qchatMod = { exports: {} };
  vm.runInNewContext(qchatCode, {
    module: qchatMod,
    exports: qchatMod.exports,
    console,
    setTimeout,
    clearTimeout,
    Date,
    Promise,
    require: (id) => {
      if (id.includes('PocketNimQChat')) {
        return {
          isPocketNimQChatAvailable: () => true,
          qchatConnect: async () => true,
          qchatDisconnect: () => {},
          qchatSend: async (...args) => {
            sendCalls.push(args);
            return 'cid-text';
          },
          qchatSendCustom: async (...args) => {
            customCalls.push(args);
            return 'cid-custom';
          },
          qchatStatus: async () => ({
            state: 'connected',
            connected: true,
            nimState: 'connected',
            nimConnected: true,
          }),
          qchatSubscribe: async () => true,
          qchatSubscribeBatch: async () => true,
          onQChatMessage: () => () => {},
          onQChatStatus: () => () => {},
          onQChatNimStatus: () => () => {},
          onQChatCustomNotification: () => () => {},
        };
      }
      if (id.includes('credentials')) {
        const creds = {
          appKey: 'appkey',
          accid: '10001',
          token: 'tok',
          userId: 10001,
          nickName: '测试用户',
          avatar: '',
        };
        return {
          loadNimCredentials: async () => creds,
          peekNimCredentials: () => creds,
          loadSelfProfile: async () => ({
            userId: 10001,
            nickName: '测试用户',
            avatar: '',
            roleId: 1,
          }),
        };
      }
      if (id.includes('pocket48')) {
        return { default: { getUserInfo: async () => ({}), deleteTeamMsg: async () => ({}) } };
      }
      if (id.includes('store')) {
        return {
          useSettingsStore: {
            getState: () => ({
              settings: { p48Token: 'tok', userInfo: { userId: 10001, nickname: '测试用户' } },
            }),
          },
        };
      }
      if (id.includes('types')) {
        return { NimModule: { QCHAT: 'QCHAT', SESSION: 'SESSION' } };
      }
      if (id.includes('identityFeatures')) {
        return { ALLOW_VIP_STICKERS: false };
      }
      if (id.includes('runtimeLog')) {
        return { logInfo: () => {}, logWarn: () => {}, logError: () => {} };
      }
      if (id.includes('json')) return jsonMod.exports;
      return {};
    },
  });

  const { sendRoomTextMessage } = qchatMod.exports;
  await sendRoomTextMessage({ serverId: '111', channelId: '222' }, '普通发言');
  assert.equal(sendCalls.length, 1, '普通发言应走 qchatSend');
  assert.equal(customCalls.length, 0);

  await sendRoomTextMessage({ serverId: '111', channelId: '222' }, '回复正文', {
    replyMessageId: 'msg-999',
    replyName: '成员A',
    replyText: '原消息',
  });
  assert.equal(sendCalls.length, 1, '回复消息不应走 qchatSend(type=0)');
  assert.equal(customCalls.length, 1, '回复消息应走 qchatSendCustom(type=100)');
  const parsedAttach = JSON.parse(customCalls[0][2]);
  assert.equal(parsedAttach.messageType, 'REPLY');
  assert.deepEqual(parsedAttach.replyInfo, {
    replyMessageId: 'msg-999',
    replyName: '成员A',
    replyText: '原消息',
    text: '回复正文',
  });
  assert.equal(
    'userId' in parsedAttach.replyInfo,
    false,
    '官方 ReplyAttachment 不应硬编码 userId: 0',
  );
}

console.log('房间 REPLY / GIFTREPLY 与 DELETE 控制消息过滤测试通过');

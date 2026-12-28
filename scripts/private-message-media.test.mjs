import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const ts = createRequire(import.meta.url)('typescript');

function loadTs(relPath, imports = {}) {
  const source = readFileSync(new URL(relPath, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    require: (id) => {
      if (id in imports) return imports[id];
      throw new Error(`Unexpected import "${id}" from ${relPath}`);
    },
    console,
  });
  return module.exports;
}

const mediaUrlMod = loadTs('../src/utils/mediaUrl.ts');
const { normalizePrivateMediaUrl, deepFindImageUrl, isImageLikeUrl, resolvePrivateAvatar } =
  mediaUrlMod;

// 绝对地址：原样（http 升级 https）
assert.equal(
  normalizePrivateMediaUrl('https://source.48.cn/a/b.jpg', 'source'),
  'https://source.48.cn/a/b.jpg',
);
assert.equal(
  normalizePrivateMediaUrl('http://source.48.cn/a/b.jpg', 'source'),
  'https://source.48.cn/a/b.jpg',
);
// 相对路径：图片走 source，音视频走 mp4
assert.equal(
  normalizePrivateMediaUrl('/filesystem/upload/x.jpg', 'source'),
  'https://source.48.cn/filesystem/upload/x.jpg',
);
assert.equal(
  normalizePrivateMediaUrl('2026/11/pic.jpg', 'source'),
  'https://source.48.cn/2026/11/pic.jpg',
);
assert.equal(
  normalizePrivateMediaUrl('/mediasource/a.webp', 'mp4'),
  'https://source.48.cn/mediasource/a.webp',
);
assert.equal(normalizePrivateMediaUrl('voice/a.mp3', 'mp4'), 'https://mp4.48.cn/voice/a.mp3');

// imgUrl 是私信图片的实际字段名
const message = {
  messageType: 'IMAGE',
  imgUrl: '/filesystem/upload/2026/11/03/abc.jpg',
  imgWidth: 1080,
  imgHeight: 1440,
};
assert.ok(isImageLikeUrl(message.imgUrl));
assert.equal(deepFindImageUrl(message), message.imgUrl, '必须能从 imgUrl 取到图片地址');
assert.equal(
  deepFindImageUrl({
    messageType: 'IMAGE',
    content: { imageInfo: JSON.stringify({ imgUrl: 'https://source.48.cn/x.png' }) },
  }),
  'https://source.48.cn/x.png',
);
assert.equal(
  deepFindImageUrl({ bodys: JSON.stringify({ picUrl: 'https://source.48.cn/y.png' }) }),
  'https://source.48.cn/y.png',
);
assert.equal(deepFindImageUrl({ text: 'hello' }), '', '没有图片地址时返回空串');
// 视频对象的 cover 不得被 deepFindImageUrl 误抓取为图片消息
assert.equal(
  deepFindImageUrl({
    messageType: 'FLIPCARD_ANSWER',
    answerType: 3,
    content: {
      text: JSON.stringify({
        url: '/2026/11/reply.mp4',
        cover: '/2026/11/thumb.jpg',
        duration: 35,
      }),
    },
  }),
  '',
  '视频封面图不得被误判为纯图片消息',
);
// 头像/徽章不是本条消息的媒体
assert.equal(
  deepFindImageUrl({
    messageType: 'TEXT',
    text: '在吗',
    user: { avatar: 'https://source.48.cn/avatar/u1.jpg' },
  }),
  '',
  '用户头像不能被当成消息图片',
);
assert.equal(
  deepFindImageUrl({
    messageType: 'TEXT',
    text: '在吗',
    starInfo: { headImg: 'https://source.48.cn/avatar/u2.jpg' },
  }),
  '',
  '成员头像不能被当成消息图片',
);
assert.ok(isImageLikeUrl('https://source.48.cn/a.jpg?x=1'));
assert.ok(!isImageLikeUrl('https://source.48.cn/a.mp4'));

// 头像优先级
assert.equal(
  resolvePrivateAvatar({ avatar: '/avatar/u1.jpg' }, null, null),
  'https://source.48.cn/avatar/u1.jpg',
);
assert.equal(
  resolvePrivateAvatar(
    { avatar: '/avatar/msg.jpg' },
    { user: { avatar: '/avatar/conv.jpg' } },
    null,
  ),
  'https://source.48.cn/avatar/msg.jpg',
  '消息发送者头像优先',
);
assert.equal(
  resolvePrivateAvatar(
    null,
    { user: { avatar: 'https://source.48.cn/avatar/conv.jpg' } },
    { avatar: '/avatar/member.jpg' },
  ),
  'https://source.48.cn/avatar/conv.jpg',
  '会话没有消息级头像时用会话头像',
);
assert.equal(
  resolvePrivateAvatar(null, {}, { avatar: '/avatar/member.jpg' }),
  'https://source.48.cn/avatar/member.jpg',
  '成员库兜底',
);
assert.equal(resolvePrivateAvatar({}, {}, {}), '', '都没有时返回空串');

// --- 私信翻牌解析与视频/语音/文字提取测试 ---
const durationMod = loadTs('../src/utils/duration.ts');
const translate = (key, vars) => {
  if (!vars) return key;
  return Object.entries(vars).reduce(
    (acc, [k, v]) => acc.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v)),
    key,
  );
};
const parseMaybeJson = (value) => {
  if (!value) return null;
  if (typeof value === 'object') return value;
  if (typeof value !== 'string') return null;
  try {
    return JSON.parse(String(value).replace(/:\s*([0-9]{15,})/g, ':"$1"'));
  } catch {
    return null;
  }
};
const getPath = (obj, path) => path.split('.').reduce((acc, k) => acc?.[k], obj);
const pickText = (obj, paths, fb = '') => {
  for (const p of paths) {
    const v = getPath(obj, p);
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v);
  }
  return fb;
};
const dataStub = {
  parseMaybeJson,
  pickText,
  messagePayload(item) {
    const raw = item?.bodys ?? item?.body ?? item?.msgContent ?? item?.content ?? item?.message;
    const body = parseMaybeJson(raw);
    if (body?.message) return parseMaybeJson(body.message);
    if (body?.msg) return parseMaybeJson(body.msg);
    if (body && typeof body === 'object') return body;
    return typeof raw === 'string' ? raw : null;
  },
  messageText(item) {
    const body = dataStub.messagePayload(item);
    if (typeof body === 'string') return body;
    return pickText(body, ['text', 'messageText', 'replyText', 'content'], '');
  },
};
const parserMod = loadTs('../src/utils/privateMessageParser.ts', {
  '../i18n': { translate },
  './duration': durationMod,
  './mediaUrl': mediaUrlMod,
  './data': dataStub,
});

const {
  privateMessageMedia,
  normalizePrivateFlipPrices,
  extractPrivateFlipCard,
  privateMessageText,
  formatPrivateMessageSummary,
  formatPrivateConversationPreview,
} = parserMod;

const tiers = normalizePrivateFlipPrices([
  null,
  { answerType: '1', privateCost: '12' },
  { answerType: 2, privateCost: 0, normalCost: 55 },
  { answerType: 1, privateCost: 20 },
  { answerType: '3', privateCost: 'Infinity' },
]);
assert.equal(tiers.length, 3);
assert.equal(tiers[0].answerType, 1);
assert.equal(tiers[0].privateCost, 12);
assert.equal(tiers[1].privateCost, 0);
assert.equal(tiers[2].privateCost, 0);

const fallbackTiers = normalizePrivateFlipPrices([
  { questionType: '1', secretCost: 0 },
  { type: 1, secretCost: '33' },
  { questionType: 2, price: 44 },
  { type: 3, cost: '66' },
  { answerType: 2, privateCost: 0 },
]);
assert.equal(fallbackTiers.length, 3);
assert.equal(fallbackTiers[0].answerType, 1);
assert.equal(fallbackTiers[0].privateCost, 33);
assert.equal(fallbackTiers[1].answerType, 2);
assert.equal(fallbackTiers[1].privateCost, 44);
assert.equal(fallbackTiers[2].answerType, 3);
assert.equal(fallbackTiers[2].privateCost, 66);

const pmScreenSrc = readFileSync(
  new URL('../src/screens/PrivateMessagesScreen.tsx', import.meta.url),
  'utf8',
);
assert.equal(
  (pmScreenSrc.match(/tokenRef\.current\s*[!=]==\s*submitToken/g) || []).length,
  0,
  'PrivateMessagesScreen.tsx 与 submitToken 比较前必须 trim tokenRef.current',
);

// 1. 新版文字私密翻牌回复（回复在 content.text，提问在 content.question）
const newTextFlip = {
  messageId: 'm1',
  messageType: 'FLIPCARD_ANSWER',
  content: {
    messageType: 'FLIPCARD_ANSWER',
    question: '哈喽呀!我来袭😋💕💕',
    questionId: '9988776655',
    answerType: 1,
    cost: 66,
    text: '哈哈来啦！今天过得开心吗',
  },
};
const mediaTextFlip = privateMessageMedia(newTextFlip);
assert.equal(mediaTextFlip, null, '纯文字翻牌不应误识别出媒体');
const cardTextFlip = extractPrivateFlipCard(newTextFlip, mediaTextFlip, false);
assert.ok(cardTextFlip, '新版文字翻牌应生成翻牌卡片');
assert.equal(cardTextFlip.question, '哈喽呀!我来袭😋💕💕');
assert.equal(cardTextFlip.answerText, '哈哈来啦！今天过得开心吗');
assert.equal(cardTextFlip.answerType, 1);
assert.equal(cardTextFlip.cost, 66);
assert.equal(
  privateMessageText(newTextFlip),
  '问：哈喽呀!我来袭😋💕💕\n答：哈哈来啦！今天过得开心吗',
);

// 2. 新版语音私密翻牌回复（音频 JSON 放在 content.text）
const newAudioFlip = {
  messageId: 'm2',
  messageType: 'FLIPCARD_ANSWER',
  content: {
    messageType: 'FLIPCARD_ANSWER',
    question: '鲍鲍11月快乐！',
    answerType: 2,
    text: JSON.stringify({ url: '/voice/2026/11/reply.mp3', duration: 60 }),
  },
};
const mediaAudioFlip = privateMessageMedia(newAudioFlip);
assert.ok(mediaAudioFlip);
assert.equal(mediaAudioFlip.type, 'audio');
assert.equal(mediaAudioFlip.url, 'https://mp4.48.cn/voice/2026/11/reply.mp3');
assert.equal(mediaAudioFlip.duration, 60);
const cardAudioFlip = extractPrivateFlipCard(newAudioFlip, mediaAudioFlip, false);
assert.equal(cardAudioFlip.answerType, 2);
assert.equal(cardAudioFlip.answerText, '');

// 3. 新版视频私密翻牌回复（同时带 cover 和 mp4 url —— 绝不能误识别成图片！）
const newVideoFlip = {
  messageId: 'm3',
  messageType: 'FLIPCARD_ANSWER',
  content: {
    messageType: 'FLIPCARD_ANSWER',
    question: '可以拍一段小视频吗？',
    answerType: 3,
    flipCardVideoInfo: JSON.stringify({
      question: '可以拍一段小视频吗？',
      answerType: 3,
      cost: 520,
      answer: JSON.stringify({
        url: '/video/2026/11/flip.mp4',
        cover: '/mediasource/2026/11/flip_cover.jpg',
        duration: 35,
      }),
    }),
  },
};
const mediaVideoFlip = privateMessageMedia(newVideoFlip);
assert.ok(mediaVideoFlip, '视频翻牌必须解析出媒体');
assert.equal(mediaVideoFlip.type, 'video', '带 cover 的视频翻牌不能被误判为 image');
assert.equal(mediaVideoFlip.url, 'https://mp4.48.cn/video/2026/11/flip.mp4');
assert.equal(mediaVideoFlip.cover, 'https://source.48.cn/mediasource/2026/11/flip_cover.jpg');
assert.equal(mediaVideoFlip.duration, 35);
const cardVideoFlip = extractPrivateFlipCard(newVideoFlip, mediaVideoFlip, false);
assert.equal(cardVideoFlip.answerType, 3);
assert.equal(cardVideoFlip.cost, 520);
assert.equal(cardVideoFlip.answerText, '');

// 4. 早期无 question 字段的旧私密文字回复 / 语音回复：保持独立消息展示（flipCard 为 null）
const legacyTextReply = {
  messageId: 'm4',
  messageType: 'TEXT',
  content: {
    messageType: 'TEXT',
    text: '嘿嘿谢谢你 过生日真的超开心！',
  },
};
const legacyMedia = privateMessageMedia(legacyTextReply);
assert.equal(legacyMedia, null);
assert.equal(extractPrivateFlipCard(legacyTextReply, legacyMedia, false), null);
assert.equal(privateMessageText(legacyTextReply), '嘿嘿谢谢你 过生日真的超开心！');

// 5. 粉丝发送的 FLIPCARD_QUESTION 不得被渲染成带引用框的翻牌回复卡片
const sentFlipQuestion = {
  messageId: 'm5',
  messageType: 'FLIPCARD_QUESTION',
  content: {
    messageType: 'FLIPCARD_QUESTION',
    question: '兔子画的头像好可爱',
    text: '兔子画的头像好可爱',
  },
};
assert.equal(
  extractPrivateFlipCard(sentFlipQuestion, null, true),
  null,
  'FLIPCARD_QUESTION 不得渲染为翻牌回复卡片',
);
assert.equal(privateMessageText(sentFlipQuestion), '兔子画的头像好可爱');

// 6. 私信列表（外层会话行）翻牌摘要与缓存回显解析
assert.equal(
  formatPrivateMessageSummary(newTextFlip, false),
  '私密翻牌 · 哈哈来啦！今天过得开心吗',
);
assert.equal(formatPrivateMessageSummary(newAudioFlip, false), '私密翻牌 · 语音回复');
assert.equal(formatPrivateMessageSummary(newVideoFlip, false), '私密翻牌 · 视频回复');

assert.equal(
  formatPrivateConversationPreview({
    newestMessage: JSON.stringify({
      question: '今晚吃什么',
      answer: '吃了火锅呀！',
      answerType: 1,
    }),
  }),
  '私密翻牌 · 吃了火锅呀！',
);
assert.equal(
  formatPrivateConversationPreview(
    { newestMessage: '[私密翻牌]', newestMessagetime: 1700000100000 },
    { time: 1700000100000, text: '私密翻牌 · 哈哈来啦！今天过得开心吗' },
    1700000100000,
  ),
  '私密翻牌 · 哈哈来啦！今天过得开心吗',
);
assert.equal(formatPrivateConversationPreview({ newestMessage: '晚安好梦～' }), '晚安好梦～');

// 7. 纯图片消息占位文本（带括号与不带括号）均应识别为占位，避免在图片上方渲染「图片消息」
assert.equal(parserMod.isMediaPlaceholderText('图片消息'), true);
assert.equal(parserMod.isMediaPlaceholderText('[图片消息]'), true);
assert.equal(parserMod.isMediaPlaceholderText('语音消息'), true);
assert.equal(parserMod.isMediaPlaceholderText('视频消息'), true);
assert.equal(parserMod.isMediaPlaceholderText('这张拍得好看'), false);

console.log('私信媒体与私密翻牌解析（文字/语音/视频/封面/旧版兼容/提问/列表摘要）测试通过');

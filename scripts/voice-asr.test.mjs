import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const ts = createRequire(import.meta.url)('typescript');
const source = readFileSync(new URL('../src/utils/asrRules.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const mod = { exports: {} };
vm.runInNewContext(compiled, { module: mod, exports: mod.exports });
const {
  evaluateAsrPermission,
  resolveActiveLocalAsrModel,
  resolveCloudAsrEndpoint,
  cleanAsrTranscript,
  formatAsrModelShortLabel,
  formatAsrElapsed,
  isTranscriptModelStale,
  normalizeAsrLanguage,
  resolveCloudAsrLanguageParam,
  resolveLocalAsrEngine,
  buildIdolAsrHotwords,
} = /** @type {any} */ (mod.exports);

// 1. 默认关闭态拦截
assert.equal(evaluateAsrPermission({ yaya_asr_mode: 'off' }, 'room').reasonCode, 'ASR_OFF');

// 2. 本地模式对房间 / 翻牌 / 私信均允许
assert.deepEqual(
  { ...evaluateAsrPermission({ yaya_asr_mode: 'local' }, 'flip') },
  {
    allowed: true,
    engine: 'local',
  },
);

// 3. 云端未同意 15s 声明拦截
assert.equal(
  evaluateAsrPermission(
    {
      yaya_asr_mode: 'cloud',
      yaya_asr_cloud_consent_version: 0,
      yaya_asr_cloud_api_key: 'sk-test',
    },
    'room',
  ).reasonCode,
  'CONSENT_REQUIRED',
);

// 4. 云端已同意时默认阻止翻牌/私信走云端，允许房间语音走云端
assert.equal(
  evaluateAsrPermission(
    {
      yaya_asr_mode: 'cloud',
      yaya_asr_cloud_consent_version: 1,
      yaya_asr_cloud_block_private: true,
      yaya_asr_cloud_api_key: 'sk-test',
    },
    'flip',
  ).reasonCode,
  'PRIVATE_BLOCKED_ON_CLOUD',
);
assert.equal(
  evaluateAsrPermission(
    {
      yaya_asr_mode: 'cloud',
      yaya_asr_cloud_consent_version: 1,
      yaya_asr_cloud_block_private: true,
      yaya_asr_cloud_api_key: 'sk-test',
    },
    'pm',
  ).reasonCode,
  'PRIVATE_BLOCKED_ON_CLOUD',
);
assert.deepEqual(
  {
    ...evaluateAsrPermission(
      {
        yaya_asr_mode: 'cloud',
        yaya_asr_cloud_consent_version: 1,
        yaya_asr_cloud_block_private: true,
        yaya_asr_cloud_api_key: 'sk-test',
      },
      'room',
    ),
  },
  { allowed: true, engine: 'cloud' },
);

// 5. 缺 Key 与端点规范化
assert.equal(
  evaluateAsrPermission(
    {
      yaya_asr_mode: 'cloud',
      yaya_asr_cloud_consent_version: 1,
      yaya_asr_cloud_block_private: false,
      yaya_asr_cloud_api_key: '   ',
    },
    'flip',
  ).reasonCode,
  'MISSING_API_KEY',
);

const sf = resolveCloudAsrEndpoint({ yaya_asr_cloud_provider: 'siliconflow' });
assert.equal(sf.endpoint, 'https://api.siliconflow.cn/v1/audio/transcriptions');
const custom = resolveCloudAsrEndpoint({
  yaya_asr_cloud_provider: 'custom',
  yaya_asr_cloud_base_url: 'https://my-asr.example.com/',
});
assert.equal(custom.endpoint, 'https://my-asr.example.com/v1/audio/transcriptions');

// 6. SenseVoice / Qwen3-ASR 特殊控制标记与截断前缀清理
assert.equal(
  cleanAsrTranscript('<|zh|><|HAPPY|><|Speech|><|withitn|>今天公演见呀！  '),
  '今天公演见呀！',
);
assert.equal(cleanAsrTranscript('language'), '');
assert.equal(cleanAsrTranscript('language Chinese'), '');
assert.equal(cleanAsrTranscript('language Chinese<asr_text>晚安'), '晚安');
assert.equal(cleanAsrTranscript('language language来尝试一下这把'), '来尝试一下这把');
assert.equal(cleanAsrTranscript('This language is fun'), 'This language is fun');

// 7. 本地 ASR 引擎路由与成员热词构造
assert.equal(resolveLocalAsrEngine('qwen3-asr-0.6b-int8'), 'qwen3-asr');
assert.equal(resolveLocalAsrEngine('firered-asr2-ctc-zh-en-int8'), 'firered-ctc');
assert.equal(resolveLocalAsrEngine('sensevoice-int8'), 'sensevoice');
assert.equal(resolveLocalAsrEngine('zipformer-small'), 'zipformer-ctc');
assert.equal(resolveLocalAsrEngine(''), 'zipformer-ctc');

const hw = buildIdolAsrHotwords(['SNH48-袁一琦', 'GNZ48-郑丹妮', '袁一琦', 'A'], 240);
assert.ok(hw.includes('口袋48'));
assert.ok(hw.includes('袁一琦'));
assert.ok(hw.includes('郑丹妮'));
assert.equal(hw.split('袁一琦').length - 1, 1);
assert.ok(!hw.includes('SNH48-袁一琦'));
assert.ok(!hw.split(',').includes('A'));
assert.ok(buildIdolAsrHotwords(['SNH48-袁一琦'], 20).length <= 20);

// 8. 本地已安装模型解析与回退
const manifestOrder = [
  { id: 'qwen3-asr-0.6b-int8', role: 'asr' },
  { id: 'firered-asr2-ctc-int8', role: 'asr' },
  { id: 'zipformer-small', role: 'asr' },
  { id: 'sensevoice-int8', role: 'asr' },
  { id: 'punct-ct-transformer', role: 'punctuation' },
];
assert.equal(
  resolveActiveLocalAsrModel(
    'sensevoice-int8',
    [
      { id: 'firered-asr2-ctc-int8', ready: true },
      { id: 'sensevoice-int8', ready: true },
    ],
    manifestOrder,
  ),
  'sensevoice-int8',
);
assert.equal(
  resolveActiveLocalAsrModel(
    'zipformer-small',
    [
      { id: 'punct-ct-transformer', ready: true },
      { id: 'qwen3-asr-0.6b-int8', ready: false },
      { id: 'firered-asr2-ctc-int8', ready: true },
    ],
    manifestOrder,
  ),
  'firered-asr2-ctc-int8',
);
assert.equal(
  resolveActiveLocalAsrModel(
    'qwen3-asr-0.6b-int8',
    [{ id: 'punct-ct-transformer', ready: true }],
    manifestOrder,
  ),
  '',
);

// 9. ASR 模型短标签格式化
assert.equal(formatAsrModelShortLabel('qwen3-asr-0.6b-int8'), 'Qwen3');
assert.equal(formatAsrModelShortLabel('firered-asr2-ctc-int8'), 'FireRed');
assert.equal(formatAsrModelShortLabel('sensevoice-int8'), 'SenseVoice');
assert.equal(formatAsrModelShortLabel('zipformer-small'), 'Zipformer');
assert.equal(formatAsrModelShortLabel('FunAudioLLM/SenseVoiceSmall'), 'SenseVoiceSmall');
assert.equal(formatAsrModelShortLabel(''), '');

// 10. 退化复读护栏：3 次及以上连续短语复读收敛为 1 次，保留正常双次强调
assert.equal(cleanAsrTranscript('晚上好呀 就是这样就是这样就是这样好吧'), '晚上好呀 就是这样好吧');
assert.equal(cleanAsrTranscript('好想你，好想你呀'), '好想你，好想你呀');

// 11. 耗时格式化与模型更新提示检测
assert.equal(formatAsrElapsed(0), '');
assert.equal(formatAsrElapsed(420), '420ms');
assert.equal(formatAsrElapsed(4230), '4.2s');
assert.equal(formatAsrElapsed(75000), '1m15s');

assert.equal(
  isTranscriptModelStale(
    { engine: 'local', modelId: 'zipformer-small' },
    { yaya_asr_mode: 'off', yaya_asr_local_model: 'qwen3-asr-0.6b-int8' },
  ),
  false,
);
assert.equal(
  isTranscriptModelStale(
    { engine: 'local', modelId: 'zipformer-small' },
    { yaya_asr_mode: 'cloud', yaya_asr_local_model: 'qwen3-asr-0.6b-int8' },
  ),
  true,
);
assert.equal(
  isTranscriptModelStale(
    { engine: 'local', modelId: 'zipformer-small' },
    { yaya_asr_mode: 'local', yaya_asr_local_model: 'qwen3-asr-0.6b-int8' },
  ),
  true,
);
assert.equal(
  isTranscriptModelStale(
    { engine: 'local', modelId: 'qwen3-asr-0.6b-int8' },
    { yaya_asr_mode: 'local', yaya_asr_local_model: 'qwen3-asr-0.6b-int8' },
  ),
  false,
);
assert.equal(
  isTranscriptModelStale(
    { engine: 'local' },
    { yaya_asr_mode: 'local', yaya_asr_local_model: 'qwen3-asr-0.6b-int8' },
  ),
  false,
);

// 12. 识别语言偏好规范化与 CTC 单字空格/标点清理
assert.equal(normalizeAsrLanguage(undefined), 'auto');
assert.equal(normalizeAsrLanguage(' YUE '), 'yue');
assert.equal(normalizeAsrLanguage('ja'), 'ja');
assert.equal(normalizeAsrLanguage('invalid'), 'auto');
assert.equal(resolveCloudAsrLanguageParam('auto'), '');
assert.equal(resolveCloudAsrLanguageParam('yue'), 'zh');
assert.equal(resolveCloudAsrLanguageParam('ko'), 'ko');

assert.equal(cleanAsrTranscript('晚 上 好 呀'), '晚上好呀');
assert.equal(cleanAsrTranscript('晚上好呀 就是这样好吧'), '晚上好呀 就是这样好吧');
assert.equal(cleanAsrTranscript('你好 ， 今天'), '你好，今天');
assert.equal(cleanAsrTranscript('哈哈，，好了。。'), '哈哈，好了。');

// 13. 云端服务商跨平台模型隔离（防止 custom / 其他厂商模型名污染）
assert.equal(
  resolveCloudAsrEndpoint({
    yaya_asr_cloud_provider: 'siliconflow',
    yaya_asr_cloud_model: 'whisper-1',
  }).model,
  'FunAudioLLM/SenseVoiceSmall',
);
assert.equal(
  resolveCloudAsrEndpoint({
    yaya_asr_cloud_provider: 'siliconflow',
    yaya_asr_cloud_model: 'TeleAI/TeleSpeechASR',
  }).model,
  'TeleAI/TeleSpeechASR',
);
assert.equal(
  resolveCloudAsrEndpoint({
    yaya_asr_cloud_provider: 'groq',
    yaya_asr_cloud_model: 'TeleAI/TeleSpeechASR',
  }).model,
  'whisper-large-v3-turbo',
);
assert.equal(
  resolveCloudAsrEndpoint({
    yaya_asr_cloud_provider: 'groq',
    yaya_asr_cloud_model: 'whisper-large-v3',
  }).model,
  'whisper-large-v3',
);
assert.equal(
  resolveCloudAsrEndpoint({
    yaya_asr_cloud_provider: 'custom',
    yaya_asr_cloud_base_url: 'https://my-asr.example.com/v1/audio/transcriptions',
    yaya_asr_cloud_model: 'my-model',
  }).model,
  'my-model',
);

// 14. FunASR-Nano 引擎路由与短标签
assert.equal(resolveLocalAsrEngine('funasr-nano-int8'), 'funasr-nano');
assert.equal(resolveLocalAsrEngine('fun-asr-nano-2512'), 'funasr-nano');
assert.equal(formatAsrModelShortLabel('funasr-nano-int8'), 'FunASR-Nano');

// 15. VAD 辅助插件绝不能被选中为当前 ASR 模型
const manifestWithVad = [...manifestOrder, { id: 'custom-vad-pack', role: 'vad' }];
assert.equal(
  resolveActiveLocalAsrModel(
    'custom-vad-pack',
    [
      { id: 'custom-vad-pack', ready: true },
      { id: 'vad-ten-int8', ready: true },
      { id: 'silero_vad', ready: true },
    ],
    manifestWithVad,
  ),
  '',
);
assert.equal(
  resolveActiveLocalAsrModel(
    'vad-ten-int8',
    [
      { id: 'vad-ten-int8', ready: true },
      { id: 'silero_vad', ready: true },
      { id: 'sensevoice-int8', ready: true },
    ],
    manifestWithVad,
  ),
  'sensevoice-int8',
);

// 16. 自定义热词优先级、去重、关注成员保留、长度限制与确定性
const hwCustom = buildIdolAsrHotwords(['SNH48-袁一琦', 'GNZ48-郑丹妮'], 240, '小偶像, 公演，剧场');
assert.ok(hwCustom.startsWith('小偶像,公演,剧场,'));
assert.equal(hwCustom.split('公演').length - 1, 1);
assert.ok(hwCustom.includes('袁一琦'));
assert.ok(hwCustom.includes('郑丹妮'));
assert.ok(hwCustom.includes('上麦'));
assert.ok(hwCustom.includes('预备生'));
assert.ok(
  buildIdolAsrHotwords(['SNH48-袁一琦', 'GNZ48-郑丹妮'], 20, '小偶像, 公演，剧场').length <= 20,
);
assert.equal(
  buildIdolAsrHotwords(['SNH48-袁一琦', 'GNZ48-郑丹妮'], 240, '小偶像, 公演，剧场'),
  hwCustom,
);

console.log('语音转文字规则与隐私保护测试通过');

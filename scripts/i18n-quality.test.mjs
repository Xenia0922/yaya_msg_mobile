#!/usr/bin/env node
/**
 * Multi-language i18n quality, regional orthography (zh-TW vs zh-HK),
 * Pocket48/48G glossary consistency, placeholder parity, and locale-routing tests.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const I18N_DIR = path.join(ROOT, 'src/i18n');

/** @param {string} fileName @returns {Record<string, string>} */
function loadDict(fileName) {
  const src = fs.readFileSync(path.join(I18N_DIR, fileName), 'utf8');
  const start = src.indexOf('{');
  const end = src.lastIndexOf('}');
  assert.ok(start >= 0 && end > start, `${fileName} should contain an object literal`);
  return /** @type {Record<string, string>} */ (
    new Function(`return (${src.slice(start, end + 1)});`)()
  );
}

/** @param {string} text @returns {string} */
function extractVars(text) {
  return [...String(text).matchAll(/\{([a-zA-Z0-9_]+)\}/g)]
    .map((m) => m[1])
    .sort()
    .join(',');
}

/** @param {string} rawLocale */
function simulateDetectSystemLanguage(rawLocale) {
  const locale = rawLocale.replace(/_/g, '-').toLowerCase();
  if (locale.startsWith('zh')) {
    if (/(?:^|-)hk(?:-|$)|(?:^|-)mo(?:-|$)/i.test(locale)) return 'zh-HK';
    if (/(?:^|-)tw(?:-|$)|(?:^|-)hant(?:-|$)/i.test(locale)) return 'zh-TW';
    return 'zh-Hans';
  }
  if (locale.startsWith('ja')) return 'ja';
  if (locale.startsWith('ko')) return 'ko';
  return 'en';
}

const zhTw = loadDict('zh-TW.ts');
const zhHk = loadDict('zh-HK.ts');
const en = loadDict('en.ts');
const ja = loadDict('ja.ts');
const ko = loadDict('ko.ts');

const dicts = { 'zh-TW': zhTw, 'zh-HK': zhHk, en, ja, ko };
const baseKeys = Object.keys(zhTw);

// 1. Key parity & placeholder parity across all 5 dictionaries
for (const [lang, dict] of Object.entries(dicts)) {
  const keys = Object.keys(dict);
  assert.equal(keys.length, baseKeys.length, `${lang} key count should match zh-TW`);
  for (const k of baseKeys) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(dict, k) &&
        typeof dict[k] === 'string' &&
        dict[k].length > 0,
      `${lang} missing or empty value for key: ${k}`,
    );
    assert.equal(
      extractVars(dict[k]),
      extractVars(k),
      `Placeholder mismatch in ${lang} for "${k}": got "${dict[k]}"`,
    );
  }
}

// 2. zh-TW vs zh-HK genuine regional differentiation & zero Simplified leaks
let diffCount = 0;
const simpOnlyRe = /[这个为与从动发对开时来没说进还]/;
for (const k of baseKeys) {
  if (zhTw[k] !== zhHk[k]) diffCount++;
  assert.ok(!simpOnlyRe.test(zhTw[k]), `Simplified char leak in zh-TW["${k}"] => "${zhTw[k]}"`);
  assert.ok(!simpOnlyRe.test(zhHk[k]), `Simplified char leak in zh-HK["${k}"] => "${zhHk[k]}"`);
}
assert.ok(diffCount >= 400, `Expected >= 400 zh-TW vs zh-HK diffs, got ${diffCount}`);

/** @type {Array<[string, string, string]>} */
const regionalChecks = [
  ['软件名称', '軟體名稱', '軟件名稱'],
  ['鸡腿充值', '雞腿儲值', '雞腿增值'],
  ['系统画中画', '系統子母畫面', '系統畫中畫'],
  ['保存二维码', '儲存 QR Code', '儲存二維碼'],
  ['电池优化白名单', '電池最佳化白名單', '電池優化白名單'],
  ['开源与隐私', '開源與隱私', '開源與私隱'],
  ['清理缓存', '清除快取', '清除緩存'],
  ['下载与推送', '下載與推播', '下載與推送'],
  ['消息提醒与后台', '訊息提醒與背景', '訊息提醒與後台'],
];
for (const [key, expectedTw, expectedHk] of regionalChecks) {
  assert.equal(zhTw[key], expectedTw, `zh-TW["${key}"] mismatch`);
  assert.equal(zhHk[key], expectedHk, `zh-HK["${key}"] mismatch`);
}

// 3. Zero Han leaks in en/ko; zero raw B站 / 口袋48 leaks in ja/ko
for (const k of baseKeys) {
  assert.ok(!/[\u4e00-\u9fff]/.test(en[k]), `Chinese character leaked into en["${k}"]: "${en[k]}"`);
  assert.ok(!/[\u4e00-\u9fff]/.test(ko[k]), `Chinese character leaked into ko["${k}"]: "${ko[k]}"`);
  assert.ok(!/B站|口袋48/.test(ja[k]), `Raw Chinese brand leaked into ja["${k}"]: "${ja[k]}"`);
  assert.ok(!/B站|口袋48/.test(ko[k]), `Raw Chinese brand leaked into ko["${k}"]: "${ko[k]}"`);
}

// 4. Canonical Pocket48 / 48G glossary & compact mobile UI label guardrails
assert.equal(en['翻牌'], 'Q&A');
assert.equal(ja['翻牌'], 'Q&A');
assert.equal(ko['翻牌'], 'Q&A');
assert.equal(en['未翻牌'], 'Pending');
assert.equal(ja['未翻牌'], '未返信');
assert.equal(ko['未翻牌'], '미답변');
assert.equal(en['大房间'], 'Main Room');
assert.equal(en['小房间'], 'Sub Room');
assert.equal(ja['大房间'], 'メインルーム');
assert.equal(ja['小房间'], 'サブルーム');
assert.equal(ko['大房间'], '메인 룸');
assert.equal(ko['小房间'], '서브 룸');

for (const tabKey of ['主页', '直播', '房间', '设置']) {
  assert.ok(en[tabKey].length <= 10, `en tab "${tabKey}" too long: "${en[tabKey]}"`);
  assert.ok(ja[tabKey].length <= 6, `ja tab "${tabKey}" too long: "${ja[tabKey]}"`);
  assert.ok(ko[tabKey].length <= 6, `ko tab "${tabKey}" too long: "${ko[tabKey]}"`);
}
assert.ok(en['验证码'].length <= 10, `en login tab "验证码" too long: "${en['验证码']}"`);

// 5. System locale routing + legacy zh-Hant migration check
const i18nIndexSrc = fs.readFileSync(path.join(I18N_DIR, 'index.ts'), 'utf8');
assert.ok(i18nIndexSrc.includes("value: 'zh-TW'"), 'LANGUAGE_OPTIONS must include zh-TW');
assert.ok(i18nIndexSrc.includes("value: 'zh-HK'"), 'LANGUAGE_OPTIONS must include zh-HK');
assert.ok(
  i18nIndexSrc.includes("setting === 'zh-Hant'"),
  'normalizeLanguageSetting must migrate legacy zh-Hant',
);

assert.equal(simulateDetectSystemLanguage('zh-HK'), 'zh-HK');
assert.equal(simulateDetectSystemLanguage('zh-MO'), 'zh-HK');
assert.equal(simulateDetectSystemLanguage('zh-Hant-HK'), 'zh-HK');
assert.equal(simulateDetectSystemLanguage('zh_Hant_MO'), 'zh-HK');
assert.equal(simulateDetectSystemLanguage('zh-TW'), 'zh-TW');
assert.equal(simulateDetectSystemLanguage('zh-Hant-TW'), 'zh-TW');
assert.equal(simulateDetectSystemLanguage('zh-Hant'), 'zh-TW');
assert.equal(simulateDetectSystemLanguage('zh-CN'), 'zh-Hans');
assert.equal(simulateDetectSystemLanguage('zh-Hans-CN'), 'zh-Hans');
assert.equal(simulateDetectSystemLanguage('ja-JP'), 'ja');
assert.equal(simulateDetectSystemLanguage('ko-KR'), 'ko');
assert.equal(simulateDetectSystemLanguage('en-US'), 'en');

console.log(
  `PASS: i18n-quality (${baseKeys.length} keys × 5 dicts, ${diffCount} zh-TW/zh-HK diffs, 0 leaks, locale routing OK)`,
);

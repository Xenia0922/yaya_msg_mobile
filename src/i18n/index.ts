import { useCallback } from 'react';
import { useSettingsStore } from '../store';
import type { LanguageSetting } from '../types';

export type { LanguageSetting };

export type LanguageCode = 'zh-Hans' | 'zh-TW' | 'zh-HK' | 'en' | 'ja' | 'ko';

export const LANGUAGE_OPTIONS: { label: string; value: Exclude<LanguageSetting, 'zh-Hant'> }[] = [
  { label: '跟随系统', value: 'system' },
  { label: '简体中文', value: 'zh-Hans' },
  { label: '繁體中文（台灣）', value: 'zh-TW' },
  { label: '繁體中文（香港／澳門）', value: 'zh-HK' },
  { label: 'English', value: 'en' },
  { label: '日本語', value: 'ja' },
  { label: '한국어', value: 'ko' },
];

const EMPTY_DICT: Record<string, string> = {};
const dictCache: Partial<Record<LanguageCode, Record<string, string>>> = {
  'zh-Hans': EMPTY_DICT,
};

/** 兼容旧版持久化设置（'zh-Hant' 迁移为 'zh-TW'），避免升级后丢失繁体选择。 */
export function normalizeLanguageSetting(
  setting?: string | null,
): Exclude<LanguageSetting, 'zh-Hant'> {
  if (!setting || setting === 'system') return 'system';
  if (setting === 'zh-Hant' || setting === 'zh-TW' || setting.toLowerCase() === 'zh-tw') {
    return 'zh-TW';
  }
  if (
    setting === 'zh-HK' ||
    setting.toLowerCase() === 'zh-hk' ||
    setting.toLowerCase() === 'zh-mo'
  ) {
    return 'zh-HK';
  }
  if (setting === 'zh-Hans' || setting.toLowerCase() === 'zh-cn') return 'zh-Hans';
  if (setting === 'en' || setting === 'ja' || setting === 'ko') return setting;
  return 'system';
}

export function getLocaleTag(lang: LanguageCode): string {
  switch (lang) {
    case 'zh-TW':
      return 'zh-TW';
    case 'zh-HK':
      return 'zh-HK';
    case 'en':
      return 'en-US';
    case 'ja':
      return 'ja-JP';
    case 'ko':
      return 'ko-KR';
    default:
      return 'zh-CN';
  }
}

/** 按需加载非简体中文词典，避免默认简体中文冷启动时同步解析多语言包。 */
function getDict(lang: LanguageCode): Record<string, string> {
  const cached = dictCache[lang];
  if (cached) return cached;
  let loaded: Record<string, string> = EMPTY_DICT;
  try {
    if (lang === 'zh-TW') {
      loaded = (require('./zh-TW') as { zhTw: Record<string, string> }).zhTw || EMPTY_DICT;
    } else if (lang === 'zh-HK') {
      loaded = (require('./zh-HK') as { zhHk: Record<string, string> }).zhHk || EMPTY_DICT;
    } else if (lang === 'en') {
      loaded = (require('./en') as { en: Record<string, string> }).en || EMPTY_DICT;
    } else if (lang === 'ja') {
      loaded = (require('./ja') as { ja: Record<string, string> }).ja || EMPTY_DICT;
    } else if (lang === 'ko') {
      loaded = (require('./ko') as { ko: Record<string, string> }).ko || EMPTY_DICT;
    }
  } catch {
    loaded = EMPTY_DICT;
  }
  dictCache[lang] = loaded;
  return loaded;
}

export function detectSystemLanguage(localeOverride?: string): LanguageCode {
  try {
    const rawLocale =
      localeOverride !== undefined
        ? localeOverride
        : Intl.DateTimeFormat().resolvedOptions().locale || '';
    const locale = rawLocale.replace(/_/g, '-').toLowerCase();
    if (locale.startsWith('zh')) {
      if (/(?:^|-)hk(?:-|$)|(?:^|-)mo(?:-|$)/i.test(locale)) return 'zh-HK';
      if (/(?:^|-)tw(?:-|$)|(?:^|-)hant(?:-|$)/i.test(locale)) return 'zh-TW';
      return 'zh-Hans';
    }
    if (locale.startsWith('ja')) return 'ja';
    if (locale.startsWith('ko')) return 'ko';
    return 'en';
  } catch {
    return 'zh-Hans';
  }
}

export function resolveLanguage(setting: LanguageSetting | string | undefined): LanguageCode {
  const normalized = normalizeLanguageSetting(setting);
  return normalized === 'system' ? detectSystemLanguage() : normalized;
}

function render(text: string, vars?: Record<string, string | number>): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (match, key) => {
    const v = vars[key];
    return v === undefined || v === null ? match : String(v);
  });
}

export function translate(key: string, vars?: Record<string, string | number>): string {
  const setting = useSettingsStore.getState().settings.language ?? 'system';
  const text = getDict(resolveLanguage(setting))[key] || key;
  return render(text, vars);
}

export const t = translate;

export function useI18n() {
  const language = useSettingsStore((s) => s.settings.language ?? 'system');
  const lang = resolveLanguage(language);
  const t = useCallback(
    (key: string, vars?: Record<string, string | number>) =>
      render(getDict(lang)[key] || key, vars),
    [lang],
  );
  return { t, lang, localeTag: getLocaleTag(lang) };
}

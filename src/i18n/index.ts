import { useCallback } from 'react';
import { useSettingsStore } from '../store';
import type { LanguageSetting } from '../types';

export type { LanguageSetting };

export type LanguageCode = 'zh-Hans' | 'zh-Hant' | 'en' | 'ja' | 'ko';

export const LANGUAGE_OPTIONS: { label: string; value: LanguageSetting }[] = [
  { label: '跟随系统', value: 'system' },
  { label: '简体中文', value: 'zh-Hans' },
  { label: '繁體中文', value: 'zh-Hant' },
  { label: 'English', value: 'en' },
  { label: '日本語', value: 'ja' },
  { label: '한국어', value: 'ko' },
];

const EMPTY_DICT: Record<string, string> = {};
const dictCache: Partial<Record<LanguageCode, Record<string, string>>> = {
  'zh-Hans': EMPTY_DICT,
};

/** 按需加载非简体中文词典，避免默认简体中文冷启动时同步解析 640KB 多语言包。 */
function getDict(lang: LanguageCode): Record<string, string> {
  const cached = dictCache[lang];
  if (cached) return cached;
  let loaded: Record<string, string> = EMPTY_DICT;
  try {
    if (lang === 'zh-Hant') {
      loaded = (require('./zh-Hant') as { zhHant: Record<string, string> }).zhHant || EMPTY_DICT;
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

export function detectSystemLanguage(): LanguageCode {
  try {
    const locale = (Intl.DateTimeFormat().resolvedOptions().locale || '').toLowerCase();
    if (locale.startsWith('zh')) return /tw|hk|mo|hant/i.test(locale) ? 'zh-Hant' : 'zh-Hans';
    if (locale.startsWith('ja')) return 'ja';
    if (locale.startsWith('ko')) return 'ko';
    return 'en';
  } catch {
    return 'zh-Hans';
  }
}

export function resolveLanguage(setting: LanguageSetting): LanguageCode {
  return setting === 'system' ? detectSystemLanguage() : setting;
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
  return { t, lang };
}

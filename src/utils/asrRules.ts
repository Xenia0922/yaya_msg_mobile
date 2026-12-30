export const ASR_CLOUD_CONSENT_VERSION = 1;
export const ASR_CONSENT_MIN_SECONDS = 15;

export type AsrMode = 'off' | 'local' | 'cloud';
export type AsrScene = 'room' | 'flip' | 'pm';
export type AsrCloudProvider = 'siliconflow' | 'groq' | 'custom';
export type AsrLanguage = 'auto' | 'zh' | 'yue' | 'en' | 'ja' | 'ko';

export interface AsrSettingsSlice {
  yaya_asr_mode?: AsrMode;
  yaya_asr_local_model?: string;
  yaya_asr_language?: AsrLanguage;
  yaya_asr_hotwords?: string;
  yaya_asr_cloud_provider?: AsrCloudProvider;
  yaya_asr_cloud_base_url?: string;
  yaya_asr_cloud_model?: string;
  yaya_asr_cloud_api_key?: string;
  yaya_asr_cloud_block_private?: boolean;
  yaya_asr_cloud_consent_version?: number;
}

export const ASR_CLOUD_PROVIDERS: Record<
  AsrCloudProvider,
  {
    id: AsrCloudProvider;
    label: string;
    defaultEndpoint: string;
    defaultModel: string;
    models?: ReadonlyArray<{ id: string; label: string }>;
    hint: string;
  }
> = {
  siliconflow: {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow (免费额)',
    defaultEndpoint: 'https://api.siliconflow.cn/v1/audio/transcriptions',
    defaultModel: 'FunAudioLLM/SenseVoiceSmall',
    models: [
      { id: 'FunAudioLLM/SenseVoiceSmall', label: 'SenseVoiceSmall (免费)' },
      { id: 'TeleAI/TeleSpeechASR', label: 'TeleSpeechASR (中文方言)' },
    ],
    hint: '国内直连无需代理；SenseVoiceSmall 免费不消耗额度，TeleSpeechASR 对中文/方言准确率更高',
  },
  groq: {
    id: 'groq',
    label: 'Groq Whisper (免费高配额)',
    defaultEndpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
    defaultModel: 'whisper-large-v3-turbo',
    models: [
      { id: 'whisper-large-v3-turbo', label: 'Whisper v3 Turbo (极速)' },
      { id: 'whisper-large-v3', label: 'Whisper v3 (旗舰)' },
    ],
    hint: 'Whisper large-v3 系列准确率极高，免费层配额充裕（部分网络环境需自备代理）',
  },
  custom: {
    id: 'custom',
    label: '自定义 OpenAI 兼容接口',
    defaultEndpoint: '',
    defaultModel: 'whisper-1',
    hint: '填写完整 /v1/audio/transcriptions 地址与模型名，支持自建 Faster-Whisper / OneAPI',
  },
};

export function resolveCloudAsrEndpoint(settings: AsrSettingsSlice): {
  endpoint: string;
  model: string;
  provider: AsrCloudProvider;
} {
  const provider: AsrCloudProvider =
    settings.yaya_asr_cloud_provider === 'groq' || settings.yaya_asr_cloud_provider === 'custom'
      ? settings.yaya_asr_cloud_provider
      : 'siliconflow';
  const preset = ASR_CLOUD_PROVIDERS[provider];
  const customUrl = String(settings.yaya_asr_cloud_base_url || '').trim();
  let endpoint = preset.defaultEndpoint;
  if (provider === 'custom') {
    if (customUrl) {
      endpoint = customUrl.endsWith('/transcriptions')
        ? customUrl
        : `${customUrl.replace(/\/+$/, '')}/v1/audio/transcriptions`;
    } else {
      endpoint = '';
    }
  }
  const savedModel = String(settings.yaya_asr_cloud_model || '').trim();
  const model =
    provider === 'custom'
      ? savedModel || preset.defaultModel
      : preset.models?.some((m) => m.id === savedModel)
        ? savedModel
        : preset.defaultModel;
  return { endpoint, model, provider };
}

export type AsrPermissionResult =
  | { allowed: true; engine: 'local' | 'cloud' }
  | {
      allowed: false;
      reasonCode:
        | 'ASR_OFF'
        | 'CONSENT_REQUIRED'
        | 'PRIVATE_BLOCKED_ON_CLOUD'
        | 'MISSING_API_KEY'
        | 'MISSING_ENDPOINT';
      message: string;
    };

export function evaluateAsrPermission(
  settings: AsrSettingsSlice,
  scene: AsrScene,
): AsrPermissionResult {
  const mode: AsrMode =
    settings.yaya_asr_mode === 'local' || settings.yaya_asr_mode === 'cloud'
      ? settings.yaya_asr_mode
      : 'off';

  if (mode === 'off') {
    return {
      allowed: false,
      reasonCode: 'ASR_OFF',
      message: '请先在「设置 → 使用偏好 → 语音转文字」选择本地插件或云端 API 模式',
    };
  }

  if (mode === 'local') {
    return { allowed: true, engine: 'local' };
  }

  // 云端模式三重保护：知情同意 + 翻牌/私信禁止上传云端 + 用户自备 Key
  if ((Number(settings.yaya_asr_cloud_consent_version) || 0) < ASR_CLOUD_CONSENT_VERSION) {
    return {
      allowed: false,
      reasonCode: 'CONSENT_REQUIRED',
      message: '需先完整阅读 15 秒知情同意与免责声明后方可使用云端转文字',
    };
  }

  if ((scene === 'flip' || scene === 'pm') && settings.yaya_asr_cloud_block_private !== false) {
    return {
      allowed: false,
      reasonCode: 'PRIVATE_BLOCKED_ON_CLOUD',
      message:
        '已开启「翻牌 / 私信语音禁止上传云端」隐私保护；请切换本地离线插件或在偏好设置中调整',
    };
  }

  const key = String(settings.yaya_asr_cloud_api_key || '').trim();
  if (!key) {
    return {
      allowed: false,
      reasonCode: 'MISSING_API_KEY',
      message: '未配置个人云端 API Key，请到「使用偏好 → 语音转文字」填写后再试',
    };
  }

  const resolved = resolveCloudAsrEndpoint(settings);
  if (!resolved.endpoint || !/^https?:\/\//i.test(resolved.endpoint)) {
    return {
      allowed: false,
      reasonCode: 'MISSING_ENDPOINT',
      message: '自定义云端接口 URL 无效，请检查 https:// 地址',
    };
  }

  return { allowed: true, engine: 'cloud' };
}

const ASR_LEADING_LANG_CJK_RE =
  /^(?:language(?:\s+(?:chinese|english|cantonese|japanese|korean|none))?\s*)+(?=[\u4e00-\u9fff])/i;
const ASR_HEADER_ONLY_RE =
  /^(?:language(?:\s+(?:chinese|english|cantonese|japanese|korean|none))?\s*)+$/i;
const ASR_DEGENERATE_REPEAT_RE = /(.{4,40}?)(?:\s*\1){2,}/g;

/**
 * 清洗 SenseVoice / Qwen3-ASR / CTC 输出的语言、情绪与特殊标记（如 <|zh|>、<asr_text>、截断的 language 前缀）
 */
export function cleanAsrTranscript(raw: string): string {
  let s = String(raw || '').trim();
  if (!s) return '';
  const asrTagRe = /<asr_text>/gi;
  let lastTagEnd = -1;
  let match: RegExpExecArray | null;
  while ((match = asrTagRe.exec(s)) !== null) {
    lastTagEnd = match.index + match[0].length;
  }
  if (lastTagEnd >= 0) {
    s = s.slice(lastTagEnd);
  }
  s = s
    .replace(/<\|[^|>]*\|>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || ASR_HEADER_ONLY_RE.test(s)) return '';
  s = s
    .replace(ASR_LEADING_LANG_CJK_RE, '')
    .replace(
      /(^|[\s，。！？；：、])([\u4e00-\u9fff](?:\s+[\u4e00-\u9fff]){2,})(?=$|[\s，。！？；：、])/g,
      (_m, lead: string, run: string) => `${lead}${run.replace(/\s+/g, '')}`,
    )
    .replace(/\s+([，。！？；：、])/g, '$1')
    .replace(/([，。！？；：、])\s+(?=[\u4e00-\u9fff])/g, '$1')
    .replace(/([，。；：、])\1+/g, '$1')
    .replace(ASR_DEGENERATE_REPEAT_RE, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

export function normalizeAsrLanguage(raw?: string): AsrLanguage {
  const clean = String(raw || '')
    .trim()
    .toLowerCase();
  if (clean === 'zh' || clean === 'yue' || clean === 'en' || clean === 'ja' || clean === 'ko') {
    return clean;
  }
  return 'auto';
}

export function resolveCloudAsrLanguageParam(lang?: string): string {
  const normalized = normalizeAsrLanguage(lang);
  if (normalized === 'auto') return '';
  if (normalized === 'yue') return 'zh';
  return normalized;
}

export function formatAsrModelShortLabel(modelId?: string): string {
  const clean = String(modelId || '').trim();
  if (!clean) return '';
  if (clean.includes('/')) {
    const tail = clean.slice(clean.lastIndexOf('/') + 1).trim();
    if (tail) return tail.length > 18 ? `${tail.slice(0, 17)}…` : tail;
  }
  const lower = clean.toLowerCase();
  if (lower.includes('apple-speech')) return 'Apple 语音';
  if (lower.includes('qwen3')) return 'Qwen3';
  if (lower.includes('funasr') || lower.includes('fun-asr')) return 'FunASR-Nano';
  if (lower.includes('firered')) return 'FireRed';
  if (lower.includes('sensevoice')) return 'SenseVoice';
  if (lower.includes('zipformer')) return 'Zipformer';
  return clean.length > 18 ? `${clean.slice(0, 17)}…` : clean;
}

export function formatAsrElapsed(elapsedMs?: number): string {
  if (typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs) || elapsedMs <= 0) {
    return '';
  }
  if (elapsedMs < 1000) return `${Math.round(elapsedMs)}ms`;
  if (elapsedMs < 60_000) return `${(elapsedMs / 1000).toFixed(1)}s`;
  const mins = Math.floor(elapsedMs / 60_000);
  const secs = Math.round((elapsedMs % 60_000) / 1000);
  return secs >= 60 ? `${mins + 1}m0s` : `${mins}m${secs}s`;
}

export function isTranscriptModelStale(
  entry: { engine: 'local' | 'cloud'; modelId?: string } | null | undefined,
  settings: Pick<AsrSettingsSlice, 'yaya_asr_mode' | 'yaya_asr_local_model'>,
): boolean {
  if (!entry) return false;
  const mode = settings.yaya_asr_mode || 'off';
  if (mode === 'off') return false;
  if (mode === 'cloud') return entry.engine !== 'cloud';
  if (entry.engine !== 'local') return true;
  const activeLocalModel = String(settings.yaya_asr_local_model || '').trim() || 'zipformer-small';
  const entryModel = String(entry.modelId || '').trim();
  return Boolean(entryModel && entryModel !== activeLocalModel);
}

export type LocalAsrEngine =
  'qwen3-asr' | 'funasr-nano' | 'firered-ctc' | 'sensevoice' | 'zipformer-ctc';

export function resolveLocalAsrEngine(modelId: string): LocalAsrEngine {
  const normalized = String(modelId || '')
    .trim()
    .toLowerCase();
  if (normalized.includes('qwen3')) return 'qwen3-asr';
  if (normalized.includes('funasr') || normalized.includes('fun-asr')) return 'funasr-nano';
  if (normalized.includes('firered')) return 'firered-ctc';
  if (normalized.includes('sensevoice')) return 'sensevoice';
  return 'zipformer-ctc';
}

export function resolveActiveLocalAsrModel(
  preferredId: string,
  installed: ReadonlyArray<{ id: string; ready: boolean }>,
  manifestModels?: ReadonlyArray<{ id: string; role?: string }>,
): string {
  const auxManifestIds = new Set(
    (manifestModels || [])
      .filter((m) => m.role === 'punctuation' || m.role === 'vad')
      .map((m) => m.id),
  );
  const isAuxPlugin = (id: string) => {
    const lower = id.toLowerCase();
    return (
      lower.startsWith('punct') ||
      lower.startsWith('vad') ||
      lower.includes('ten-vad') ||
      lower.includes('silero-vad') ||
      lower.includes('silero_vad') ||
      auxManifestIds.has(id)
    );
  };

  const readyIds = installed
    .filter((item) => item && item.ready && item.id && !isAuxPlugin(item.id))
    .map((item) => item.id);

  if (readyIds.length === 0) return '';
  const cleanPreferred = String(preferredId || '').trim();
  if (cleanPreferred && readyIds.includes(cleanPreferred)) {
    return cleanPreferred;
  }
  if (manifestModels && manifestModels.length > 0) {
    const readySet = new Set(readyIds);
    for (const meta of manifestModels) {
      if (meta && meta.role !== 'punctuation' && meta.role !== 'vad' && readySet.has(meta.id)) {
        return meta.id;
      }
    }
  }
  return readyIds[0];
}

const DEFAULT_IDOL_ASR_HOTWORDS = [
  '口袋48',
  '丝芭',
  '翻牌',
  '公演',
  '电台',
  '连麦',
  '生诞',
  '总选',
  '鸡腿',
  '口袋房间',
  'SNH48',
  'GNZ48',
  'BEJ48',
  'CKG48',
  'CGT48',
  '塞纳河',
  '微打赏',
  '应援棒',
  '上麦',
  '云握手',
  '总决选',
  '鸡翅',
  '握手会',
  '预备生',
];

export function buildIdolAsrHotwords(
  memberNames: Iterable<string>,
  maxLen = 240,
  extraHotwords = '',
): string {
  const limit = Math.max(0, Math.floor(Number(maxLen) || 0));
  if (limit === 0) return '';
  const seen = new Set<string>();
  const words: string[] = [];
  let usedLen = 0;

  const tryPush = (raw: string): boolean => {
    const cleaned = String(raw || '')
      .replace(/^(SNH48|GNZ48|BEJ48|CKG48|CGT48)[-\s]*/i, '')
      .replace(/[\r\n,，]+/g, ' ')
      .trim();
    if (!cleaned || cleaned.length < 2 || seen.has(cleaned)) return true;
    const cost = words.length === 0 ? cleaned.length : cleaned.length + 1;
    if (usedLen + cost > limit) return false;
    seen.add(cleaned);
    words.push(cleaned);
    usedLen += cost;
    return true;
  };

  const customList = String(extraHotwords || '')
    .split(/[,，、;\n\r]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  for (const custom of customList) {
    if (!tryPush(custom) && usedLen >= limit - 3) break;
  }
  for (const preset of DEFAULT_IDOL_ASR_HOTWORDS) {
    tryPush(preset);
  }
  for (const member of memberNames || []) {
    if (!tryPush(member) && usedLen >= limit - 3) break;
  }
  return words.join(',');
}

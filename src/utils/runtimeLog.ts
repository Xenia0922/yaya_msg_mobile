import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, Platform } from 'react-native';
import { APP_VERSION } from '../constants';
import { BUILD_CHANNEL, BUILD_TAG } from '../constants/buildChannel';
import { consumeNativeCrashReports, getNativeDeviceSummary } from '../native/NativeCrash';

export function buildLabel(): string {
  return BUILD_TAG || BUILD_CHANNEL;
}

export type LogLevel = 'info' | 'warn' | 'error' | 'crash';

export interface LogEntry {
  id: string;
  t: number;
  level: LogLevel;
  msg: string;
  stack?: string;
  ctx?: string;
}

const STORAGE_KEY = 'yaya_runtime_log_v1';
const MAX_ENTRIES = 500;
const PERSIST_DEBOUNCE_MS = 20000;

let loaded = false;
let buffer: LogEntry[] = [];
let pending: LogEntry[] = [];
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let dirty = false;
let flushWhenLoaded = false;
let appStateInstalled = false;
let consoleInstalled = false;
let nativeDeviceSummary = '';
let nativeIngestPromise: Promise<number> | null = null;

const BENIGN_CONSOLE_WARN_RULES: Array<{ key: string; pattern: RegExp }> = [
  { key: 'rn-interaction-manager-deprecated', pattern: /InteractionManager has been deprecated/i },
];
const seenBenignConsoleWarns = new Set<string>();

function matchBenignConsoleWarn(text: string): string | null {
  for (const rule of BENIGN_CONSOLE_WARN_RULES) {
    if (rule.pattern.test(text)) return rule.key;
  }
  return null;
}

function genId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function flushNow() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!loaded) {
    if (pending.length > 0) {
      flushWhenLoaded = true;
    }
    return;
  }
  if (pending.length > 0) {
    buffer = trim(buffer.concat(pending));
    pending = [];
  }
  dirty = false;
  AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(buffer)).catch(() => {});
}

function persist(immediate = false) {
  if (immediate) {
    flushNow();
    return;
  }
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    flushNow();
  }, PERSIST_DEBOUNCE_MS);
}

function installAppStateFlush() {
  if (appStateInstalled) return;
  appStateInstalled = true;
  try {
    if (AppState && typeof AppState.addEventListener === 'function') {
      AppState.addEventListener('change', (nextState) => {
        if (
          (nextState === 'background' || nextState === 'inactive') &&
          (dirty || pending.length > 0)
        ) {
          flushNow();
        }
      });
    }
  } catch {}
}

function trim(arr: LogEntry[]): LogEntry[] {
  return arr.length > MAX_ENTRIES ? arr.slice(arr.length - MAX_ENTRIES) : arr;
}

function redactSensitive(value: string): string {
  return value
    .replace(/\bBearer\s+[^\s,;"']+/gi, 'Bearer [REDACTED]')
    .replace(/("(?:Set-)?Cookie"|"bilibiliCookie")(\s*:\s*")([^"]*)(")/gi, '$1$2[REDACTED]$4')
    .replace(/\b(?:Set-)?Cookie\b\s*[:=]\s*[^\r\n]+/gi, 'Cookie: [REDACTED]')
    .replace(
      /\b(SESSDATA|bili_jct|DedeUserID__ckMd5|DedeUserID|ac_time_value|bilibiliCookie|p48Token|access[_-]?token|refresh[_-]?token|authorization|cookie|ticket|token|appSign|appSecret|yaya_asr_cloud_api_key|x-api-key|api[_-]?key|mobilePwd|password|pwd|wsSecret|wSecret|wsTime)\b(["']?\s*(?:=|:|%3D)\s*["']?)([^&;\s"',}]+)/gi,
      '$1$2[REDACTED]',
    )
    .replace(
      /\b(accid|nimToken|imToken|nimPwd)\b(["']?\s*(?:=|:|%3D)\s*["']?)([^&;\s"',}]+)/gi,
      '$1$2[REDACTED]',
    )
    .replace(/([?&](?:wsSecret|wsTime|wSecret)=)[^&\s"']+/gi, '$1[REDACTED]');
}

function redactEntry(entry: LogEntry): LogEntry {
  return {
    ...entry,
    msg: redactSensitive(entry.msg),
    stack: entry.stack ? redactSensitive(entry.stack) : undefined,
    ctx: entry.ctx ? redactSensitive(entry.ctx) : undefined,
  };
}

function write(entry: LogEntry, immediate = false) {
  entry = redactEntry(entry);
  if (!loaded) {
    pending.push(entry);
    if (pending.length > MAX_ENTRIES) pending = trim(pending);
    return;
  }
  buffer.push(entry);
  buffer = trim(buffer);
  dirty = true;
  persist(immediate);
}

function stringifyArg(a: unknown): string {
  if (a instanceof Error) return a.message;
  if (typeof a === 'string') return a;
  try {
    return JSON.stringify(a);
  } catch {
    return String(a);
  }
}

function extractStack(args: unknown[]): string | undefined {
  const err = args.find((x) => x instanceof Error) as Error | undefined;
  return err?.stack;
}

function tee(
  level: 'info' | 'warn' | 'error',
  tag: string | undefined,
  msg: string,
  stack?: string,
) {
  try {
    const line = redactSensitive(tag ? `[${tag}] ${msg}` : msg);
    if (level === 'error')
      console.debug(`[ERR] ${line}${stack ? `\n${redactSensitive(stack)}` : ''}`);
    else console.debug(line);
  } catch {}
}

export function logInfo(msg: string, ctx?: string) {
  tee('info', ctx, msg);
  write({ id: genId(), t: Date.now(), level: 'info', msg, ctx });
}

export function logWarn(msg: string, ctx?: string) {
  tee('warn', ctx, msg);
  write({ id: genId(), t: Date.now(), level: 'warn', msg, ctx });
}

export function logError(err: unknown, ctx?: string) {
  const msg = err instanceof Error ? err.message : stringifyArg(err);
  const stack = err instanceof Error ? err.stack : undefined;
  tee('error', ctx, msg, stack);
  write({ id: genId(), t: Date.now(), level: 'error', msg, stack, ctx });
}

export function logCrash(err: unknown, ctx?: string) {
  const msg = err instanceof Error ? err.message : stringifyArg(err);
  const stack = err instanceof Error ? err.stack : undefined;
  write({ id: genId(), t: Date.now(), level: 'crash', msg, stack, ctx }, true);
}

export function getLogEntries(): LogEntry[] {
  return [...buffer].reverse().map(redactEntry);
}

export function getLogCounts(): Record<LogLevel, number> {
  const c: Record<LogLevel, number> = { info: 0, warn: 0, error: 0, crash: 0 };
  for (const e of buffer) c[e.level] += 1;
  return c;
}

export async function clearLog() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  dirty = false;
  flushWhenLoaded = false;
  buffer = [];
  pending = [];
  seenBenignConsoleWarns.clear();
  await AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
}

export function exportLogText(entries?: LogEntry[]): string {
  const src = (entries ?? buffer).slice().reverse().map(redactEntry);
  const os = nativeDeviceSummary || `${Platform.OS} ${String(Platform.Version)}`;
  const header = `牙牙消息 v${APP_VERSION} · ${buildLabel()} · ${os} · 日志导出 ${new Date().toLocaleString()}\n${'='.repeat(40)}`;
  const body = src
    .map((e) => {
      const d = new Date(e.t);
      const ts = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
      const tag = e.ctx ? `[${e.ctx}]` : '';
      const stack = e.stack ? `\n    ${e.stack.replace(/\n/g, '\n    ')}` : '';
      return `[${ts}] ${e.level.toUpperCase()} ${tag} ${e.msg}${stack}`;
    })
    .join('\n');
  return `${header}\n${body}\n`;
}

export async function ingestNativeCrashReports(): Promise<number> {
  if (Platform.OS !== 'android') return 0;
  if (nativeIngestPromise) return nativeIngestPromise;
  nativeIngestPromise = (async () => {
    try {
      const reports = await consumeNativeCrashReports();
      if (!reports.length) return 0;
      const seenIds = new Set(buffer.map((e) => e.id));
      let added = 0;
      for (const r of reports) {
        if (seenIds.has(r.id)) continue;
        seenIds.add(r.id);
        const entry = redactEntry({
          id: r.id,
          t: r.t,
          level: r.level,
          msg: r.msg,
          stack: r.stack,
          ctx: r.ctx,
        });
        if (!loaded) {
          pending.push(entry);
          if (pending.length > MAX_ENTRIES) pending = trim(pending);
        } else {
          buffer.push(entry);
        }
        added += 1;
      }
      if (added > 0 && loaded) {
        buffer.sort((a, b) => a.t - b.t);
        buffer = trim(buffer);
        dirty = true;
        persist(true);
      }
      return added;
    } catch {
      return 0;
    } finally {
      nativeIngestPromise = null;
    }
  })();
  return nativeIngestPromise;
}

export async function initRuntimeLog() {
  if (loaded) {
    const os = nativeDeviceSummary || `${Platform.OS} ${String(Platform.Version)}`;
    logInfo(`会话恢复 · 牙牙消息 v${APP_VERSION} · ${buildLabel()} · ${os}`);
    void ingestNativeCrashReports();
    return;
  }
  const [rawRes, summaryRes] = await Promise.allSettled([
    AsyncStorage.getItem(STORAGE_KEY),
    getNativeDeviceSummary(),
  ]);
  if (summaryRes.status === 'fulfilled' && summaryRes.value) {
    nativeDeviceSummary = summaryRes.value;
  }
  try {
    const raw = rawRes.status === 'fulfilled' ? rawRes.value : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) buffer = trim((parsed as LogEntry[]).map(redactEntry));
    }
  } catch {}
  loaded = true;
  if (pending.length) {
    const hasCrash = pending.some((e) => e.level === 'crash');
    buffer = trim(buffer.concat(pending));
    pending = [];
    dirty = true;
    if (hasCrash || flushWhenLoaded) {
      flushWhenLoaded = false;
      persist(true);
    }
  } else if (flushWhenLoaded) {
    flushWhenLoaded = false;
    if (dirty) persist(true);
  }
  installAppStateFlush();
  const os = nativeDeviceSummary || `${Platform.OS} ${String(Platform.Version)}`;
  logInfo(`会话开始 · 牙牙消息 v${APP_VERSION} · ${buildLabel()} · ${os}`);
  installConsoleCapture();
  await ingestNativeCrashReports();
}

function installConsoleCapture() {
  if (consoleInstalled) return;
  consoleInstalled = true;
  const origError = console.error.bind(console);
  const origWarn = console.warn.bind(console);

  console.error = (...args: unknown[]) => {
    const safeArgs = args.map((arg) => redactSensitive(stringifyArg(arg)));
    origError(...safeArgs);
    write({
      id: genId(),
      t: Date.now(),
      level: 'error',
      msg: safeArgs.join(' '),
      stack: extractStack(args),
      ctx: 'console',
    });
  };
  console.warn = (...args: unknown[]) => {
    const safeArgs = args.map((arg) => redactSensitive(stringifyArg(arg)));
    const text = safeArgs.join(' ');
    const benignKey = matchBenignConsoleWarn(text);
    if (benignKey) {
      if (seenBenignConsoleWarns.has(benignKey)) return;
      seenBenignConsoleWarns.add(benignKey);
      if (typeof __DEV__ !== 'undefined' && __DEV__) origWarn(...safeArgs);
      return;
    }
    origWarn(...safeArgs);
    write({
      id: genId(),
      t: Date.now(),
      level: 'warn',
      msg: text,
      ctx: 'console',
    });
  };

  const isRelease = typeof __DEV__ !== 'undefined' && !__DEV__;
  if (isRelease) return;

  const origInfo = console.info.bind(console);
  const origLog = console.log.bind(console);
  console.info = (...args: unknown[]) => {
    const safeArgs = args.map((arg) => redactSensitive(stringifyArg(arg)));
    origInfo(...safeArgs);
    write({
      id: genId(),
      t: Date.now(),
      level: 'info',
      msg: safeArgs.join(' '),
      ctx: 'console',
    });
  };
  console.log = (...args: unknown[]) => {
    const safeArgs = args.map((arg) => redactSensitive(stringifyArg(arg)));
    origLog(...safeArgs);

    const text = safeArgs.join(' ');
    if (text.length > 200) return;
    write({ id: genId(), t: Date.now(), level: 'info', msg: text, ctx: 'console' });
  };
}

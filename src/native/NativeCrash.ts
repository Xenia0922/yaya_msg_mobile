import { NativeModules, Platform } from 'react-native';

export interface NativeCrashReport {
  id: string;
  t: number;
  level: 'crash' | 'error' | 'warn';
  ctx: string;
  msg: string;
  stack?: string;
}

const NativeCrashModule = Platform.OS === 'android' ? NativeModules.NativeCrashModule : undefined;

export async function consumeNativeCrashReports(): Promise<NativeCrashReport[]> {
  if (Platform.OS !== 'android' || !NativeCrashModule?.consumePendingReports) return [];
  try {
    const raw = await NativeCrashModule.consumePendingReports();
    if (!Array.isArray(raw)) return [];
    const out: NativeCrashReport[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const msg = String((item as Record<string, unknown>).msg || '').trim();
      if (!msg) continue;
      const rawLevel = String((item as Record<string, unknown>).level || 'crash');
      const level: NativeCrashReport['level'] =
        rawLevel === 'warn' || rawLevel === 'error' ? rawLevel : 'crash';
      const t = Number((item as Record<string, unknown>).t);
      const stack = String((item as Record<string, unknown>).stack || '').trim();
      out.push({
        id: String((item as Record<string, unknown>).id || `native-${Date.now()}`),
        t: Number.isFinite(t) && t > 0 ? t : Date.now(),
        level,
        ctx: String((item as Record<string, unknown>).ctx || 'native.crash'),
        msg,
        ...(stack ? { stack } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function getNativeDeviceSummary(): Promise<string> {
  if (Platform.OS !== 'android' || !NativeCrashModule?.getDeviceBuildSummary) return '';
  try {
    const summary = await NativeCrashModule.getDeviceBuildSummary();
    return typeof summary === 'string' ? summary.trim() : '';
  } catch {
    return '';
  }
}

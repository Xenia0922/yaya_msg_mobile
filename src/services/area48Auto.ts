import { useSettingsStore } from '../store';
import { saveSettings } from './settings';
import { runArea48ExperienceAutomation } from './area48Experience';

function todayKey(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

function tokenFingerprint(token: string): string {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `token-hash:${(hash >>> 0).toString(36)}`;
}

let autoArea48InFlight: Promise<{ skipped: boolean; message: string }> | null = null;

/** 启动时自动执行一次“转赞评”。与自动签到一致：按账号+日期去重。 */
export function runAutoArea48ExperienceIfNeeded(): Promise<{ skipped: boolean; message: string }> {
  if (autoArea48InFlight) return autoArea48InFlight;
  const job = (async () => {
    const { settings, setSettings } = useSettingsStore.getState();
    const token = String(settings.p48Token || '').trim();
    if (!settings.yaya_auto_area48_experience_enabled || !token) {
      return { skipped: true, message: '自动转赞评未开启或未登录' };
    }
    const today = todayKey();
    const tokenFp = tokenFingerprint(token);
    if (
      settings.yaya_auto_area48_experience_last_date === today &&
      settings.yaya_auto_area48_experience_last_user === tokenFp
    ) {
      return { skipped: true, message: '今日已自动转赞评' };
    }
    try {
      const result = await runArea48ExperienceAutomation({ maxPosts: 1, delayMs: 1200 });
      const patch = {
        yaya_auto_area48_experience_last_date: today,
        yaya_auto_area48_experience_last_user: tokenFp,
      };
      setSettings(patch);
      await saveSettings(patch);
      return {
        skipped: false,
        message: `自动转赞评完成：${result.attempted} 帖 / 赞 ${result.likes} / 评 ${result.comments} / 转 ${result.shares}`,
      };
    } catch (e: any) {
      return { skipped: true, message: e?.message || '自动转赞评失败' };
    }
  })();
  const wrapped = job.finally(() => {
    if (autoArea48InFlight === wrapped) autoArea48InFlight = null;
  });
  autoArea48InFlight = wrapped;
  return wrapped;
}

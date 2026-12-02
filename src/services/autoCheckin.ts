import pocketApi from '../api/pocket48';
import { listSavedAccounts } from './accountVault';
import { saveSettings } from './settings';
import { useSettingsStore } from '../store';
import {
  dedupeCheckinAccounts,
  runBatchCheckin,
  type BatchCheckinSummary,
} from '../utils/batchCheckin';

function todayKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function tokenFingerprint(token: string): string {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `token-hash:${(hash >>> 0).toString(36)}`;
}

function pickCurrentUserId(res: any, token: string) {
  return String(
    res?.content?.userInfo?.userId ||
      res?.content?.baseUserInfo?.userId ||
      res?.content?.user?.userId ||
      res?.content?.userId ||
      res?.data?.userInfo?.userId ||
      res?.data?.userId ||
      (token ? tokenFingerprint(String(token)) : ''),
  );
}

function isAlreadyCheckedError(error: any) {
  const message = error?.message || error?.msg || String(error || '');
  return /\u5df2\u7b7e\u5230|\u91cd\u590d\u7b7e\u5230|\u5df2\u7ecf\u7b7e\u5230|\u5df2\u9886\u53d6|\u660e\u5929\u518d\u6765/.test(
    message,
  );
}

function isCheckedToday(res: any) {
  const content = res?.content ?? res?.data ?? res;
  if (!content) return false;
  if (typeof content === 'boolean') return content;
  const flags = [
    content.checked,
    content.isChecked,
    content.isCheckin,
    content.isCheckIn,
    content.checkin,
    content.checkIn,
    content.today,
    content.todayChecked,
    content.hasCheckin,
    content.hasChecked,
  ];
  if (flags.some((item) => item === true || item === 1 || item === '1')) return true;
  return /\u5df2\u7b7e\u5230|\u5df2\u7ecf\u7b7e\u5230|\u4eca\u65e5\u5df2\u7b7e/.test(
    JSON.stringify(content),
  );
}

async function maybeAutoBatchCheckin(today: string) {
  const { settings } = useSettingsStore.getState();
  if (!settings.yaya_auto_checkin_all_accounts) return;
  if (settings.yaya_auto_checkin_batch_last_date === today) return;
  try {
    await runBatchCheckinAllAccounts();
  } catch {}
}

export async function runBatchCheckinAllAccounts(): Promise<BatchCheckinSummary> {
  const { settings, setSettings } = useSettingsStore.getState();
  const saved = await listSavedAccounts().catch(() => []);
  const accounts = dedupeCheckinAccounts(
    settings.p48Token || '',
    settings.yaya_send_nickname || '当前账号',
    saved,
    settings.p48DeviceId,
  );
  if (!accounts.length) {
    return { total: 0, successCount: 0, alreadyCount: 0, failedCount: 0, items: [] };
  }

  const summary = await runBatchCheckin(accounts, {
    delayMs: 350,
    checkToday: async (acc) => {
      const stateRes = await pocketApi
        .getCheckinToday({ token: acc.token, deviceIdOverride: acc.deviceId })
        .catch(() => null);
      return isCheckedToday(stateRes);
    },
    doCheckin: async (acc) => {
      const res: any = await pocketApi.checkIn({
        token: acc.token,
        deviceIdOverride: acc.deviceId,
      });
      return {
        already: Boolean(res?.alreadyChecked),
        message: res?.alreadyChecked ? '今日已经签到过了' : res?.message || res?.msg || '签到成功',
      };
    },
  });

  const today = todayKey();
  const patch = { yaya_auto_checkin_batch_last_date: today };
  setSettings(patch);
  await saveSettings(patch);
  return summary;
}

export async function runAutoCheckinIfNeeded() {
  const { settings, setSettings } = useSettingsStore.getState();
  if (!settings.yaya_auto_checkin_enabled || !settings.p48Token)
    return { skipped: true, message: '自动签到未开启或未登录' };

  const today = todayKey();
  const profile = await pocketApi.getNimLoginInfo().catch(() => null);
  const user = pickCurrentUserId(profile, settings.p48Token);
  if (!user) return { skipped: true, message: '自动签到未获取到账号信息' };
  if (
    settings.yaya_auto_checkin_last_date === today &&
    settings.yaya_auto_checkin_last_user === user
  ) {
    await maybeAutoBatchCheckin(today);
    return { skipped: true, alreadyChecked: true, message: '今日已自动签到过' };
  }

  const todayState = await pocketApi.getCheckinToday().catch(() => null);
  if (isCheckedToday(todayState)) {
    const patch = {
      yaya_auto_checkin_last_date: today,
      yaya_auto_checkin_last_user: user,
    };
    setSettings(patch);
    await saveSettings(patch);
    await maybeAutoBatchCheckin(today);
    return { skipped: true, alreadyChecked: true, message: '今日已经签到过了' };
  }

  let message = '自动签到成功';
  try {
    const res: any = await pocketApi.checkIn();
    message = res?.alreadyChecked ? '今日已经签到过了' : res?.message || res?.msg || '自动签到成功';
  } catch (error: any) {
    if (isAlreadyCheckedError(error)) {
      message = '今日已经签到过了';
    } else {
      throw error;
    }
  }

  const patch = {
    yaya_auto_checkin_last_date: today,
    yaya_auto_checkin_last_user: user,
  };
  setSettings(patch);
  await saveSettings(patch);
  await maybeAutoBatchCheckin(today);
  return { success: true, message };
}

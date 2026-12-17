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

let batchCheckinInFlight: Promise<BatchCheckinSummary> | null = null;

async function maybeAutoBatchCheckin(today: string) {
  const { settings } = useSettingsStore.getState();
  if (!settings.yaya_auto_checkin_all_accounts) return;
  if (settings.yaya_auto_checkin_batch_last_date === today) return;
  if (batchCheckinInFlight) {
    try {
      await batchCheckinInFlight;
    } catch {}
    return;
  }
  try {
    await runBatchCheckinAllAccounts();
  } catch {}
}

export async function runBatchCheckinAllAccounts(): Promise<BatchCheckinSummary> {
  if (batchCheckinInFlight) return batchCheckinInFlight;
  const job = (async (): Promise<BatchCheckinSummary> => {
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
          message: res?.alreadyChecked
            ? '今日已经签到过了'
            : res?.message || res?.msg || '签到成功',
        };
      },
    });

    // Only lock today's batch date when not every account failed (so transient offline boots retry later).
    if (summary.failedCount === 0 || summary.successCount + summary.alreadyCount > 0) {
      const today = todayKey();
      const patch = { yaya_auto_checkin_batch_last_date: today };
      setSettings(patch);
      await saveSettings(patch);
    }
    return summary;
  })();
  batchCheckinInFlight = job.finally(() => {
    if (batchCheckinInFlight === job) batchCheckinInFlight = null;
  });
  return batchCheckinInFlight;
}

type AutoCheckinResult =
  { skipped: true; message: string; alreadyChecked?: boolean } | { success: true; message: string };

let autoCheckinInFlight: Promise<AutoCheckinResult> | null = null;

export async function runAutoCheckinIfNeeded(): Promise<AutoCheckinResult> {
  if (autoCheckinInFlight) return autoCheckinInFlight;
  const run = (async (): Promise<AutoCheckinResult> => {
    const { settings, setSettings } = useSettingsStore.getState();
    const startToken = String(settings.p48Token || '');
    if (!settings.yaya_auto_checkin_enabled || !startToken)
      return { skipped: true, message: '自动签到未开启或未登录' };

    const today = todayKey();
    const tokenFp = tokenFingerprint(startToken);
    const lastUser = String(settings.yaya_auto_checkin_last_user || '');
    if (
      settings.yaya_auto_checkin_last_date === today &&
      (lastUser === tokenFp || lastUser.endsWith(`|${tokenFp}`))
    ) {
      await maybeAutoBatchCheckin(today);
      return { skipped: true, alreadyChecked: true, message: '今日已自动签到过' };
    }

    const profile = await pocketApi.getNimLoginInfo().catch(() => null);
    if (useSettingsStore.getState().settings.p48Token !== startToken) {
      return { skipped: true, message: '账号已切换，取消本次自动签到' };
    }
    const user = pickCurrentUserId(profile, startToken);
    if (!user) return { skipped: true, message: '自动签到未获取到账号信息' };
    const userKey = user === tokenFp ? user : `${user}|${tokenFp}`;
    if (
      settings.yaya_auto_checkin_last_date === today &&
      (lastUser === user || lastUser === userKey)
    ) {
      if (lastUser !== userKey) {
        const upgradePatch = { yaya_auto_checkin_last_user: userKey };
        setSettings(upgradePatch);
        await saveSettings(upgradePatch);
      }
      await maybeAutoBatchCheckin(today);
      return { skipped: true, alreadyChecked: true, message: '今日已自动签到过' };
    }

    const todayState = await pocketApi.getCheckinToday().catch(() => null);
    if (useSettingsStore.getState().settings.p48Token !== startToken) {
      return { skipped: true, message: '账号已切换，取消本次自动签到' };
    }
    if (isCheckedToday(todayState)) {
      const patch = {
        yaya_auto_checkin_last_date: today,
        yaya_auto_checkin_last_user: userKey,
      };
      setSettings(patch);
      await saveSettings(patch);
      await maybeAutoBatchCheckin(today);
      return { skipped: true, alreadyChecked: true, message: '今日已经签到过了' };
    }

    let message = '自动签到成功';
    try {
      const res: any = await pocketApi.checkIn();
      message = res?.alreadyChecked
        ? '今日已经签到过了'
        : res?.message || res?.msg || '自动签到成功';
    } catch (error: any) {
      if (isAlreadyCheckedError(error)) {
        message = '今日已经签到过了';
      } else {
        throw error;
      }
    }

    if (useSettingsStore.getState().settings.p48Token !== startToken) {
      return { skipped: true, message: '账号已切换，取消本次自动签到' };
    }
    const patch = {
      yaya_auto_checkin_last_date: today,
      yaya_auto_checkin_last_user: userKey,
    };
    setSettings(patch);
    await saveSettings(patch);
    await maybeAutoBatchCheckin(today);
    return { success: true, message };
  })();

  const ref: { p: Promise<AutoCheckinResult> | null } = { p: null };
  const wrapped = run.finally(() => {
    if (autoCheckinInFlight === ref.p) {
      autoCheckinInFlight = null;
    }
  });
  ref.p = wrapped;
  autoCheckinInFlight = wrapped;
  return wrapped;
}

export interface BatchCheckinAccount {
  id: string;
  label: string;
  token: string;
  deviceId?: string;
}

export interface BatchCheckinItemResult {
  id: string;
  label: string;
  status: 'success' | 'already' | 'failed';
  message: string;
}

export interface BatchCheckinSummary {
  total: number;
  successCount: number;
  alreadyCount: number;
  failedCount: number;
  items: BatchCheckinItemResult[];
}

export interface BatchCheckinRunners {
  checkToday: (acc: BatchCheckinAccount) => Promise<boolean>;
  doCheckin: (acc: BatchCheckinAccount) => Promise<{ already?: boolean; message?: string }>;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export function dedupeCheckinAccounts(
  currentToken: string,
  currentLabel: string,
  savedAccounts: ReadonlyArray<{
    id?: string;
    label?: string;
    token?: string;
    deviceId?: string;
  }>,
  currentDeviceId?: string,
): BatchCheckinAccount[] {
  const result: BatchCheckinAccount[] = [];
  const seenTokens = new Set<string>();

  const curTok = String(currentToken || '').trim();
  if (curTok) {
    seenTokens.add(curTok);
    result.push({
      id: 'current',
      label: String(currentLabel || '').trim() || '当前账号',
      token: curTok,
      deviceId: currentDeviceId,
    });
  }

  for (const item of savedAccounts || []) {
    const tok = String(item?.token || '').trim();
    if (!tok || seenTokens.has(tok)) continue;
    seenTokens.add(tok);
    result.push({
      id: String(item.id || tok.slice(-6)),
      label: String(item.label || '').trim() || `账号 ${tok.slice(-4)}`,
      token: tok,
      deviceId: item.deviceId,
    });
  }

  return result;
}

function isAlreadyCheckedErr(err: unknown): boolean {
  const msg = String((err as any)?.message || (err as any)?.msg || err || '');
  return /\u5df2\u7b7e\u5230|\u91cd\u590d\u7b7e\u5230|\u5df2\u7ecf\u7b7e\u5230|\u5df2\u9886\u53d6|\u660e\u5929\u518d\u6765/.test(
    msg,
  );
}

export async function runBatchCheckin(
  accounts: ReadonlyArray<BatchCheckinAccount>,
  runners: BatchCheckinRunners,
): Promise<BatchCheckinSummary> {
  const items: BatchCheckinItemResult[] = [];
  let successCount = 0;
  let alreadyCount = 0;
  let failedCount = 0;

  const delayMs = runners.delayMs ?? 350;
  const sleepFn =
    runners.sleep || ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  for (let i = 0; i < accounts.length; i += 1) {
    const acc = accounts[i];
    try {
      const checked = await runners.checkToday(acc).catch(() => false);
      if (checked) {
        alreadyCount += 1;
        items.push({ id: acc.id, label: acc.label, status: 'already', message: '今日已签到' });
      } else {
        const res = await runners.doCheckin(acc);
        if (res?.already) {
          alreadyCount += 1;
          items.push({
            id: acc.id,
            label: acc.label,
            status: 'already',
            message: res.message || '今日已签到',
          });
        } else {
          successCount += 1;
          items.push({
            id: acc.id,
            label: acc.label,
            status: 'success',
            message: res?.message || '签到成功',
          });
        }
      }
    } catch (err) {
      if (isAlreadyCheckedErr(err)) {
        alreadyCount += 1;
        items.push({ id: acc.id, label: acc.label, status: 'already', message: '今日已签到' });
      } else {
        failedCount += 1;
        items.push({
          id: acc.id,
          label: acc.label,
          status: 'failed',
          message: String((err as any)?.message || err || '签到失败'),
        });
      }
    }

    if (i < accounts.length - 1 && delayMs > 0) {
      await sleepFn(delayMs);
    }
  }

  return {
    total: accounts.length,
    successCount,
    alreadyCount,
    failedCount,
    items,
  };
}

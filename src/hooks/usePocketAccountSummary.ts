import { useEffect, useState } from 'react';
import pocketApi from '../api/pocket48';
import { getLiveUserAvatar, normalizeLiveAvatar } from '../services/liveAvatarCache';

export interface PocketAccountSummary {
  userId?: string;
  name: string;
  avatar: string;
}

const accountCache = new Map<string, PocketAccountSummary>();
const inflightMap = new Map<string, Promise<PocketAccountSummary | null>>();

export function clearPocketAccountSummaryCache(token?: string): void {
  if (token !== undefined) {
    const trimmed = String(token || '').trim();
    accountCache.delete(trimmed);
    inflightMap.delete(trimmed);
    return;
  }
  accountCache.clear();
  inflightMap.clear();
}

async function fetchAccountSummary(token: string): Promise<PocketAccountSummary | null> {
  const existing = inflightMap.get(token);
  if (existing) return existing;

  const task = pocketApi
    .loginCheckToken(token)
    .then(async (res: any) => {
      const c: any = res?.content || res?.data || res || {};
      const u: any = c.userInfo || c.user || c.baseUserInfo || c.userList?.[0] || c;
      const base: any = u?.baseUserInfo || {};
      const userId = String(base.userId || u.userId || u.id || c.userId || '').trim();
      const name = String(
        base.nickname ||
          u.nickname ||
          u.nickName ||
          u.name ||
          u.userName ||
          c.nickname ||
          c.nickName ||
          '',
      ).trim();
      let avatar = normalizeLiveAvatar(
        base.avatar ||
          base.faceImage ||
          u.avatar ||
          u.userAvatar ||
          u.headImg ||
          u.avatarUrl ||
          c.avatar ||
          c.userAvatar ||
          '',
      );
      if (!avatar && userId) avatar = await getLiveUserAvatar(userId).catch(() => '');
      if (!name && !avatar && !userId) return null;
      const summary: PocketAccountSummary = {
        userId: userId || undefined,
        name,
        avatar,
      };
      accountCache.set(token, summary);
      return summary;
    })
    .catch(() => null)
    .finally(() => {
      inflightMap.delete(token);
    });

  inflightMap.set(token, task);
  return task;
}

export function usePocketAccountSummary(token?: string): PocketAccountSummary | null {
  const trimmed = String(token || '').trim();
  const [state, setState] = useState<{ token: string; summary: PocketAccountSummary | null }>(
    () => ({
      token: trimmed,
      summary: trimmed ? (accountCache.get(trimmed) ?? null) : null,
    }),
  );

  useEffect(() => {
    if (!trimmed) {
      setState({ token: '', summary: null });
      return;
    }
    const cached = accountCache.get(trimmed);
    if (cached) {
      setState({ token: trimmed, summary: cached });
      return;
    }
    // 切换账号后先同步清空旧账号状态，防止在新凭证返回前短暂返回上一个账号的 userId/name。
    setState((prev) =>
      prev.token === trimmed && prev.summary === null ? prev : { token: trimmed, summary: null },
    );
    let alive = true;
    fetchAccountSummary(trimmed).then((summary) => {
      if (alive) setState({ token: trimmed, summary });
    });
    return () => {
      alive = false;
    };
  }, [trimmed]);

  if (!trimmed) return null;
  if (state.token === trimmed) return state.summary;
  return accountCache.get(trimmed) ?? null;
}

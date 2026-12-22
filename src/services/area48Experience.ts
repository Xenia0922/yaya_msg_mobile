import AsyncStorage from '@react-native-async-storage/async-storage';
import pocketApi from '../api/pocket48';
import { useSettingsStore } from '../store';
import { parseExpPayload } from '../utils/accountCenter';
import { logInfo, logWarn } from '../utils/runtimeLog';

/**
 * 社区帖子“赞评”经验任务。
 * 接口取自官方 Android 包 classes4.dex：praise/api/v1/praise/source（点赞）、
 * praise/api/v1/share/source（分享上报）；sourceType 为 POST，action 1 点赞 / 0 取消。
 */
export interface Area48PostSummary {
  postId: string;
  title: string;
  text: string;
  author: string;
  hasPraise: boolean;
  commentCount: number;
  likeCount: number;
}

export interface Area48ShareTarget {
  channelId: string;
  serverId: string;
  serverName: string;
}

export interface Area48AutomationProgress {
  phase: 'fetch' | 'post' | 'done';
  index: number;
  total: number;
  postId?: string;
  message?: string;
}

export interface Area48AutomationItemResult {
  postId: string;
  title: string;
  commentText: string;
  liked: boolean;
  commented: boolean;
  shared: boolean;
}

export interface Area48LastRun {
  at: number;
  items: Area48AutomationItemResult[];
}

export interface Area48AutomationResult {
  scanned: number;
  attempted: number;
  likes: number;
  comments: number;
  shares: number;
  failures: number;
  expBefore: number;
  expAfter: number;
  items: Area48AutomationItemResult[];
  lastError?: string;
}

const STORAGE_KEY = 'yaya:area48:experience:v1';
const LAST_RUN_KEY = 'yaya:area48:experience:lastrun:v1';
const DEFAULT_COMMENT_TEXTS = ['1'];

function readCurrentToken(): string {
  try {
    return String(useSettingsStore.getState()?.settings?.p48Token || '').trim();
  } catch {
    return '';
  }
}

function tokenFingerprint(token: string): string {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function scopedKeys(token: string): { stateKey: string; lastRunKey: string } {
  const clean = String(token || '').trim();
  if (!clean) {
    return { stateKey: STORAGE_KEY, lastRunKey: LAST_RUN_KEY };
  }
  const fp = tokenFingerprint(clean);
  return {
    stateKey: `${STORAGE_KEY}:${fp}`,
    lastRunKey: `${LAST_RUN_KEY}:${fp}`,
  };
}

interface AutomationState {
  date: string;
  done: Record<string, true>;
}

function todayKey(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

async function loadAutomationState(token: string): Promise<AutomationState> {
  try {
    const { stateKey } = scopedKeys(token);
    const raw = await AsyncStorage.getItem(stateKey);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object' && typeof parsed.date === 'string') {
      return {
        date: parsed.date,
        done: parsed.done && typeof parsed.done === 'object' ? parsed.done : {},
      };
    }
  } catch {}
  return { date: todayKey(), done: {} };
}

async function saveAutomationState(state: AutomationState, token: string): Promise<void> {
  try {
    const { stateKey } = scopedKeys(token);
    await AsyncStorage.setItem(stateKey, JSON.stringify(state));
  } catch {}
}

function toFlag(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || String(value).toLowerCase() === 'true';
}

function pickPostId(item: any): string {
  const data = item?.data || item;
  const post = data?.postsInfo || data?.post || data || {};
  return String(post.postId || post.postID || data.postId || item?.postId || '').trim();
}

function pickHasPraise(...objs: any[]): boolean {
  for (const obj of objs) {
    if (!obj || typeof obj !== 'object') continue;
    for (const key of ['hasPraise', 'isPraise', 'isLiked', 'liked', 'praiseStatus', 'praise']) {
      if (obj[key] !== undefined && obj[key] !== null) {
        if (toFlag(obj[key])) return true;
      }
    }
  }
  return false;
}

function errMsgOf(err: unknown, res?: any): string {
  if (err && typeof err === 'object' && 'message' in err && (err as any).message) {
    return String((err as any).message).slice(0, 80);
  }
  if (err) return String(err).slice(0, 80);
  const raw = res?.message || res?.msg || res?.error || res?.statusDesc || '';
  return raw ? String(raw).slice(0, 80) : '';
}

export function collectArea48Posts(res: any): Area48PostSummary[] {
  const content = res?.content ?? res?.data ?? res ?? {};
  const lists: any[] = [];
  if (Array.isArray(content?.list)) lists.push(...content.list);
  if (Array.isArray(content?.data)) lists.push(...content.data);
  if (Array.isArray(content?.postsInfo)) lists.push(...content.postsInfo);
  if (Array.isArray(content?.data?.list)) lists.push(...content.data.list);

  const seen = new Set<string>();
  const out: Area48PostSummary[] = [];
  for (const item of lists) {
    const type = String(item?.type || '').toUpperCase();
    if (type && type !== 'POSTS' && type !== 'POST') continue;
    const data = item?.data || item;
    const post = data?.postsInfo || data?.post || data || {};
    const postId = pickPostId(item);
    if (!postId || seen.has(postId)) continue;
    const user = post.user || data?.user || {};
    seen.add(postId);
    out.push({
      postId,
      title: String(post.title || '').trim(),
      text: String(post.postContent || post.previewText || post.content || '').trim(),
      author: String(user.nickName || user.nickname || user.realNickName || user.name || '').trim(),
      hasPraise: pickHasPraise(data, item, post),
      commentCount: Number(post.commentCount ?? post.commentNum ?? data?.commentCount ?? 0) || 0,
      likeCount: Number(post.likeCount ?? post.praiseCount ?? post.praiseNum ?? 0) || 0,
    });
  }
  return out;
}

export function extractArea48ShareTargets(res: any): Area48ShareTarget[] {
  const content = res?.content ?? res?.data ?? res ?? {};
  const list = Array.isArray(content?.shareChannelList)
    ? content.shareChannelList
    : Array.isArray(content?.list)
      ? content.list
      : Array.isArray(content?.data)
        ? content.data
        : [];
  return list
    .map((item: any) => ({
      channelId: String(item?.channelId ?? item?.channelID ?? '').trim(),
      serverId: String(item?.serverId ?? item?.serverID ?? '').trim(),
      serverName: String(item?.serverName ?? item?.name ?? '').trim(),
    }))
    .filter((item: Area48ShareTarget) => Boolean(item.channelId && item.serverId));
}

export function extractArea48NextId(res: any): number {
  const content = res?.content ?? res?.data ?? res ?? {};
  const raw = content?.nextId ?? content?.nextTime ?? content?.next ?? 0;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function area48PostFromDetail(res: any): Area48PostSummary | null {
  const content = res?.content ?? res?.data ?? res ?? {};
  const post = content?.postsInfo || content?.post || content;
  const postId = String(post?.postId || post?.postID || '').trim();
  if (!postId) return null;
  const user = post?.user || {};
  return {
    postId,
    title: String(post?.title || '').trim(),
    text: String(post?.postContent || post?.previewText || post?.content || '').trim(),
    author: String(user.nickName || user.nickname || user.realNickName || user.name || '').trim(),
    hasPraise: pickHasPraise(content, res, post),
    commentCount: Number(post?.commentCount ?? post?.commentNum ?? 0) || 0,
    likeCount: Number(post?.likeCount ?? post?.praiseCount ?? post?.praiseNum ?? 0) || 0,
  };
}

function responseOk(res: any): boolean {
  if (!res) return false;
  if (res.success === true) return true;
  const status = Number(res.status ?? res.code ?? 0);
  return status === 200;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomBetween(min: number, max: number): number {
  return min + Math.floor(Math.random() * Math.max(1, max - min + 1));
}

export async function loadArea48LastRun(): Promise<Area48LastRun | null> {
  try {
    const token = readCurrentToken();
    if (!token) return null;
    const { stateKey, lastRunKey } = scopedKeys(token);
    const raw = await AsyncStorage.getItem(lastRunKey);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && Array.isArray(parsed.items)) return parsed as Area48LastRun;

    // 旧版本只写了 done 列表；按当时的固定评论轮换顺序还原，便于查看上次评论内容。
    const stateRaw = await AsyncStorage.getItem(stateKey);
    const state = stateRaw ? JSON.parse(stateRaw) : null;
    const ids = state?.done && typeof state.done === 'object' ? Object.keys(state.done) : [];
    if (ids.length) {
      return {
        at: 0,
        items: ids.map((postId, i) => ({
          postId,
          title: '',
          commentText: DEFAULT_COMMENT_TEXTS[i % DEFAULT_COMMENT_TEXTS.length],
          liked: false,
          commented: false,
          shared: false,
        })),
      };
    }
  } catch {}
  return null;
}

let activeAutomationPromise: Promise<Area48AutomationResult> | null = null;

export function runArea48ExperienceAutomation(options?: {
  maxPosts?: number;
  delayMs?: number;
  commentTexts?: string[];
  onProgress?: (progress: Area48AutomationProgress) => void;
}): Promise<Area48AutomationResult> {
  if (activeAutomationPromise) return activeAutomationPromise;
  const run = runArea48ExperienceAutomationInner(options);
  const wrapped = run.finally(() => {
    if (activeAutomationPromise === wrapped) activeAutomationPromise = null;
  });
  activeAutomationPromise = wrapped;
  return wrapped;
}

async function runArea48ExperienceAutomationInner(options?: {
  maxPosts?: number;
  delayMs?: number;
  commentTexts?: string[];
  onProgress?: (progress: Area48AutomationProgress) => void;
}): Promise<Area48AutomationResult> {
  const startToken = readCurrentToken();
  if (!startToken) {
    return {
      scanned: 0,
      attempted: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      failures: 0,
      expBefore: 0,
      expAfter: 0,
      items: [],
      lastError: '未登录口袋48账号',
    };
  }
  const isAccountSwitched = () => readCurrentToken() !== startToken;
  const maxPosts = Math.max(1, Math.min(20, options?.maxPosts ?? 5));
  const delayMs = Math.max(0, options?.delayMs ?? 1200);
  const commentTexts = options?.commentTexts?.length ? options.commentTexts : DEFAULT_COMMENT_TEXTS;
  const onProgress = options?.onProgress;

  const expBeforeRaw = await pocketApi.getUserExp().catch(() => null);
  if (isAccountSwitched()) {
    return {
      scanned: 0,
      attempted: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      failures: 0,
      expBefore: 0,
      expAfter: 0,
      items: [],
      lastError: '账号已切换，任务已中止',
    };
  }
  const expBefore = expBeforeRaw ? parseExpPayload(expBeforeRaw).exp : 0;

  onProgress?.({ phase: 'fetch', index: 0, total: 0, message: '获取社区最新动态' });
  const newestRes = await pocketApi.getArea48Newest(0);
  const recommendRes = await pocketApi.getArea48Recommend(0).catch(() => null);
  if (isAccountSwitched()) {
    return {
      scanned: 0,
      attempted: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      failures: 0,
      expBefore,
      expAfter: expBefore,
      items: [],
      lastError: '账号已切换，任务已中止',
    };
  }
  const seen = new Set<string>();
  const posts: Area48PostSummary[] = [];
  for (const p of [...collectArea48Posts(newestRes), ...collectArea48Posts(recommendRes)]) {
    if (seen.has(p.postId)) continue;
    seen.add(p.postId);
    posts.push(p);
  }

  const state = await loadAutomationState(startToken);
  if (isAccountSwitched()) {
    return {
      scanned: posts.length,
      attempted: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      failures: 0,
      expBefore,
      expAfter: expBefore,
      items: [],
      lastError: '账号已切换，任务已中止',
    };
  }
  const today = todayKey();
  if (state.date !== today) {
    state.date = today;
    state.done = {};
  }
  const remainingPool = posts.filter((p) => !state.done[p.postId]);
  const unlikedPool = remainingPool.filter((p) => !p.hasPraise);
  const candidates = (unlikedPool.length ? unlikedPool : remainingPool).slice(0, maxPosts);
  const candidateIds = new Set(candidates.map((p) => p.postId));
  const likeFallbackQueue = unlikedPool.filter((p) => !candidateIds.has(p.postId));
  if (!candidates.length) {
    onProgress?.({ phase: 'done', index: 0, total: 0, message: '没有可处理的社区帖子' });
    return {
      scanned: posts.length,
      attempted: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      failures: 0,
      expBefore,
      expAfter: expBefore,
      items: [],
    };
  }

  logInfo('[area48] 仅执行点赞与评论，不转发也不上报分享', 'area48');

  let likes = 0;
  let comments = 0;
  const shares = 0;
  let failures = 0;
  let lastError = '';
  const items: Area48AutomationItemResult[] = [];

  for (let i = 0; i < candidates.length; i += 1) {
    if (isAccountSwitched()) {
      lastError = '账号已切换，任务已中止';
      logWarn('[area48] 检测到账号切换或登出，中止当前经验任务', 'area48');
      break;
    }
    const candidate = candidates[i];
    const total = candidates.length;
    onProgress?.({
      phase: 'post',
      index: i + 1,
      total,
      postId: candidate.postId,
      message: `处理第 ${i + 1}/${total} 条`,
    });

    let hasPraise = candidate.hasPraise;
    try {
      const detail = area48PostFromDetail(await pocketApi.getArea48PostDetails(candidate.postId));
      if (detail) hasPraise = hasPraise || detail.hasPraise;
    } catch {
      // detail is optional; still try the action if not known
    }
    if (isAccountSwitched()) {
      lastError = '账号已切换，任务已中止';
      logWarn('[area48] 检测到账号切换或登出，中止当前经验任务', 'area48');
      break;
    }

    let liked = false;
    let commented = false;
    const shared = false;
    const commentText = commentTexts[i % commentTexts.length];

    if (!hasPraise) {
      try {
        const res = await pocketApi.likeArea48Post(candidate.postId, true);
        if (responseOk(res)) {
          likes += 1;
          liked = true;
        } else {
          const msg = errMsgOf(null, res);
          if (msg) lastError = msg;
          logWarn(`[area48] 点赞失败(${candidate.postId}): ${msg || 'non-200'}`, 'area48');
        }
      } catch (e) {
        const msg = errMsgOf(e);
        if (msg) lastError = msg;
        logWarn(`[area48] 点赞异常(${candidate.postId}): ${msg || 'error'}`, 'area48');
      }
      if (delayMs) await sleep(randomBetween(delayMs, Math.min(delayMs * 2, 4000)));
      if (isAccountSwitched()) {
        lastError = '账号已切换，任务已中止';
        logWarn('[area48] 检测到账号切换或登出，中止当前经验任务', 'area48');
        break;
      }
    }

    // 若当前帖已赞或点赞失败，顺延尝试候选池中的下一条未赞帖子补赞（最多 3 次）
    if (!liked && likeFallbackQueue.length > 0) {
      let fallbackAttempts = 0;
      while (!liked && likeFallbackQueue.length > 0 && fallbackAttempts < 3) {
        if (isAccountSwitched()) break;
        const alt = likeFallbackQueue.shift()!;
        fallbackAttempts += 1;
        let altPraised = alt.hasPraise;
        try {
          const altDetail = area48PostFromDetail(await pocketApi.getArea48PostDetails(alt.postId));
          if (altDetail) altPraised = altPraised || altDetail.hasPraise;
        } catch {}
        if (isAccountSwitched()) break;
        if (altPraised) continue;
        try {
          const altRes = await pocketApi.likeArea48Post(alt.postId, true);
          if (responseOk(altRes)) {
            likes += 1;
            liked = true;
            lastError = '';
            logInfo(`[area48] 顺延点赞成功(${alt.postId})`, 'area48');
          } else {
            const msg = errMsgOf(null, altRes);
            if (msg) lastError = msg;
            logWarn(`[area48] 顺延点赞失败(${alt.postId}): ${msg || 'non-200'}`, 'area48');
          }
        } catch (e) {
          const msg = errMsgOf(e);
          if (msg) lastError = msg;
          logWarn(`[area48] 顺延点赞异常(${alt.postId}): ${msg || 'error'}`, 'area48');
        }
        if (delayMs && !liked) await sleep(randomBetween(delayMs, Math.min(delayMs * 2, 4000)));
      }
    }
    if (isAccountSwitched()) {
      lastError = '账号已切换，任务已中止';
      logWarn('[area48] 检测到账号切换或登出，中止当前经验任务', 'area48');
      break;
    }
    if (!liked && !hasPraise) {
      failures += 1;
    }

    try {
      const res = await pocketApi.addArea48Comment(candidate.postId, commentText);
      if (responseOk(res)) {
        comments += 1;
        commented = true;
      } else {
        failures += 1;
        const msg = errMsgOf(null, res);
        if (msg) lastError = msg;
        logWarn(`[area48] 评论失败(${candidate.postId}): ${msg || 'non-200'}`, 'area48');
      }
    } catch (e) {
      failures += 1;
      const msg = errMsgOf(e);
      if (msg) lastError = msg;
      logWarn(`[area48] 评论异常(${candidate.postId}): ${msg || 'error'}`, 'area48');
    }
    if (isAccountSwitched()) {
      lastError = '账号已切换，任务已中止';
      logWarn('[area48] 检测到账号切换或登出，中止当前经验任务', 'area48');
      break;
    }
    if (delayMs) await sleep(randomBetween(delayMs, Math.min(delayMs * 2, 4000)));

    items.push({
      postId: candidate.postId,
      title: candidate.title,
      commentText,
      liked,
      commented,
      shared,
    });
    logInfo(
      `[area48] ${candidate.postId} 评论「${commentText}」 赞=${liked} 评=${commented}`,
      'area48',
    );
    if (isAccountSwitched()) {
      lastError = '账号已切换，任务已中止';
      logWarn('[area48] 检测到账号切换或登出，中止当前经验任务', 'area48');
      break;
    }
    state.done[candidate.postId] = true;
    await saveAutomationState(state, startToken);
    if (delayMs) await sleep(randomBetween(delayMs, Math.min(delayMs * 2, 4000)));
  }

  if (isAccountSwitched()) {
    onProgress?.({
      phase: 'done',
      index: items.length,
      total: candidates.length,
      message: '账号已切换，已中止',
    });
    return {
      scanned: posts.length,
      attempted: items.length,
      likes,
      comments,
      shares,
      failures,
      expBefore,
      expAfter: expBefore,
      items,
      lastError: lastError || '账号已切换，任务已中止',
    };
  }

  try {
    const { lastRunKey } = scopedKeys(startToken);
    await AsyncStorage.setItem(lastRunKey, JSON.stringify({ at: Date.now(), items }));
  } catch {}

  logInfo(
    `[area48] 完成 ${candidates.length} 帖：赞 ${likes} / 评 ${comments} / 失败 ${failures}`,
    'area48',
  );
  const expAfterRaw = await pocketApi.getUserExp().catch(() => null);
  const expAfter = expAfterRaw ? parseExpPayload(expAfterRaw).exp : expBefore;
  onProgress?.({
    phase: 'done',
    index: candidates.length,
    total: candidates.length,
    message: `完成 ${candidates.length} 帖`,
  });

  return {
    scanned: posts.length,
    attempted: candidates.length,
    likes,
    comments,
    shares,
    failures,
    expBefore,
    expAfter,
    items,
    ...(lastError ? { lastError } : {}),
  };
}

export async function resetArea48ExperienceAutomationState(): Promise<void> {
  try {
    const token = readCurrentToken();
    if (!token) return;
    const { stateKey, lastRunKey } = scopedKeys(token);
    await AsyncStorage.removeItem(stateKey);
    await AsyncStorage.removeItem(lastRunKey);
  } catch {}
}

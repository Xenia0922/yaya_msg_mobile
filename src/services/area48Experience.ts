import AsyncStorage from '@react-native-async-storage/async-storage';
import pocketApi from '../api/pocket48';
import { parseExpPayload } from '../utils/accountCenter';
import { logInfo } from '../utils/runtimeLog';

/**
 * 社区帖子“转赞评”经验任务。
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
}

const STORAGE_KEY = 'yaya:area48:experience:v1';
const LAST_RUN_KEY = 'yaya:area48:experience:lastrun:v1';
const DEFAULT_COMMENT_TEXTS = [
  '来打卡啦，感谢分享～',
  '看一眼留个脚印～',
  '谢谢分享，支持一下～',
  '路过看看，挺好的～',
];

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

async function loadAutomationState(): Promise<AutomationState> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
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

async function saveAutomationState(state: AutomationState): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(state));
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
      hasPraise: toFlag(
        post.hasPraise ?? post.isPraise ?? post.isLiked ?? post.liked ?? post.praiseStatus,
      ),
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
    hasPraise: toFlag(post?.hasPraise ?? post?.isPraise ?? post?.isLiked ?? post?.liked),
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
    const raw = await AsyncStorage.getItem(LAST_RUN_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && Array.isArray(parsed.items)) return parsed as Area48LastRun;

    // 旧版本只写了 done 列表；按当时的固定评论轮换顺序还原，便于查看上次评论内容。
    const stateRaw = await AsyncStorage.getItem(STORAGE_KEY);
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

export async function runArea48ExperienceAutomation(options?: {
  maxPosts?: number;
  delayMs?: number;
  commentTexts?: string[];
  onProgress?: (progress: Area48AutomationProgress) => void;
}): Promise<Area48AutomationResult> {
  const maxPosts = Math.max(1, Math.min(20, options?.maxPosts ?? 5));
  const delayMs = Math.max(0, options?.delayMs ?? 1200);
  const commentTexts = options?.commentTexts?.length ? options.commentTexts : DEFAULT_COMMENT_TEXTS;
  const onProgress = options?.onProgress;

  const expBeforeRaw = await pocketApi.getUserExp().catch(() => null);
  const expBefore = expBeforeRaw ? parseExpPayload(expBeforeRaw).exp : 0;

  onProgress?.({ phase: 'fetch', index: 0, total: 0, message: '获取社区最新动态' });
  const newestRes = await pocketApi.getArea48Newest(0);
  const recommendRes = await pocketApi.getArea48Recommend(0).catch(() => null);
  const seen = new Set<string>();
  const posts: Area48PostSummary[] = [];
  for (const p of [...collectArea48Posts(newestRes), ...collectArea48Posts(recommendRes)]) {
    if (seen.has(p.postId)) continue;
    seen.add(p.postId);
    posts.push(p);
  }

  const state = await loadAutomationState();
  const today = todayKey();
  if (state.date !== today) {
    state.date = today;
    state.done = {};
  }
  const candidates = posts.filter((p) => !state.done[p.postId]).slice(0, maxPosts);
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

  let shareTarget: Area48ShareTarget | null = null;
  try {
    shareTarget = extractArea48ShareTargets(await pocketApi.getArea48ShareTargets())[0] || null;
  } catch {
    shareTarget = null;
  }
  logInfo(
    `[area48] 分享目标：${shareTarget ? shareTarget.serverName || shareTarget.channelId : '无'}`,
    'area48',
  );

  let likes = 0;
  let comments = 0;
  let shares = 0;
  let failures = 0;
  const items: Area48AutomationItemResult[] = [];

  for (let i = 0; i < candidates.length; i += 1) {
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
      if (detail) hasPraise = detail.hasPraise;
    } catch {
      // detail is optional; still try the action if not known
    }

    let liked = false;
    let commented = false;
    let shared = false;
    const commentText = commentTexts[i % commentTexts.length];

    if (!hasPraise) {
      try {
        const res = await pocketApi.likeArea48Post(candidate.postId, true);
        if (responseOk(res)) {
          likes += 1;
          liked = true;
        } else failures += 1;
      } catch {
        failures += 1;
      }
      if (delayMs) await sleep(randomBetween(delayMs, Math.min(delayMs * 2, 4000)));
    }

    try {
      const res = await pocketApi.addArea48Comment(candidate.postId, commentText);
      if (responseOk(res)) {
        comments += 1;
        commented = true;
      } else failures += 1;
    } catch {
      failures += 1;
    }
    if (delayMs) await sleep(randomBetween(delayMs, Math.min(delayMs * 2, 4000)));

    if (shareTarget) {
      try {
        const sent = await pocketApi.sendArea48ShareMessage(candidate.postId, shareTarget, {
          shareDesc: candidate.text,
          shareTitle: candidate.title || '动态',
        });
        if (responseOk(sent)) {
          const res = await pocketApi.shareArea48Post(candidate.postId);
          if (responseOk(res)) {
            shares += 1;
            shared = true;
          } else failures += 1;
        } else failures += 1;
      } catch {
        failures += 1;
      }
    } else {
      try {
        const res = await pocketApi.shareArea48Post(candidate.postId);
        if (responseOk(res)) {
          shares += 1;
          shared = true;
        } else failures += 1;
      } catch {
        failures += 1;
      }
    }

    items.push({
      postId: candidate.postId,
      title: candidate.title,
      commentText,
      liked,
      commented,
      shared,
    });
    logInfo(
      `[area48] ${candidate.postId} 评论「${commentText}」 赞=${liked} 评=${commented} 转=${shared}`,
      'area48',
    );
    state.done[candidate.postId] = true;
    await saveAutomationState(state);
    if (delayMs) await sleep(randomBetween(delayMs, Math.min(delayMs * 2, 4000)));
  }

  try {
    await AsyncStorage.setItem(LAST_RUN_KEY, JSON.stringify({ at: Date.now(), items }));
  } catch {}

  logInfo(
    `[area48] 完成 ${candidates.length} 帖：赞 ${likes} / 评 ${comments} / 转 ${shares} / 失败 ${failures}`,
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
  };
}

export async function resetArea48ExperienceAutomationState(): Promise<void> {
  try {
    await AsyncStorage.removeItem(STORAGE_KEY);
  } catch {}
}

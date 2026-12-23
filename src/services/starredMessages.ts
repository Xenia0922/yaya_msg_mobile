import AsyncStorage from '@react-native-async-storage/async-storage';
import Clipboard from '@react-native-clipboard/clipboard';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { create } from 'zustand';
import { USER_AGENT } from '../constants';

const STARRED_KEY = 'yaya_starred_messages_v1';
const MAX_STARRED_ITEMS = 500;
const STARRED_MEDIA_DIR = FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}starred_media/`
  : '';

export interface StarredMessage {
  id: string;
  source: 'room' | 'pm';
  roomId?: string;
  roomName: string;
  senderName: string;
  senderAvatar?: string;
  text: string;
  voiceUrl?: string;
  voiceLocalUri?: string;
  voiceDuration?: number;
  voiceTranscript?: string;
  imageUrl?: string;
  videoUrl?: string;
  createdAt: number;
  starredAt: number;
}

interface StarredMessagesState {
  loaded: boolean;
  items: StarredMessage[];
  hydrate: () => Promise<void>;
  toggleStar: (msg: Omit<StarredMessage, 'starredAt'>) => Promise<boolean>;
  removeStar: (id: string) => Promise<void>;
  updateVoiceLocalUri: (id: string, localUri: string | undefined) => Promise<void>;
  replaceAll: (items: StarredMessage[]) => Promise<void>;
  clearAll: () => Promise<void>;
}

let hydratedOnce = false;
let hydratePromise: Promise<void> | null = null;
let persistChain: Promise<void> = Promise.resolve();
const activeVoiceDownloads = new Map<string, Promise<string | null>>();

function hashString32(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function inferAudioExt(url: string): string {
  const clean = String(url || '').split(/[?#]/)[0];
  const m = clean.match(/\.([a-z0-9]{2,5})$/i);
  if (m && /^(aac|mp3|m4a|wav|ogg|amr|opus|flac)$/i.test(m[1])) {
    return m[1].toLowerCase();
  }
  return 'aac';
}

export function parseVoiceDurationSeconds(raw: unknown): number | undefined {
  if (raw == null || raw === '') return undefined;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 6000 ? Math.round(raw / 1000) : Math.round(raw);
  }
  const str = String(raw).trim();
  if (!str) return undefined;
  const colonMatch = str.match(/^(\d+):(\d{1,2})$/);
  if (colonMatch) {
    const total = Number(colonMatch[1]) * 60 + Number(colonMatch[2]);
    return total > 0 ? total : undefined;
  }
  const num = Number(str.replace(/[^\d.]/g, ''));
  if (!Number.isFinite(num) || num <= 0) return undefined;
  return num > 6000 ? Math.round(num / 1000) : Math.round(num);
}

export function formatStarredSourceLabel(roomName?: string, senderName?: string): string {
  const room = String(roomName || '').trim();
  const sender = String(senderName || '').trim();
  if (!room) return sender;
  if (!sender) return room;
  if (room === sender) return sender;
  if (sender.includes(room)) return sender;
  if (room.includes(sender)) return room;
  return `${room} · ${sender}`;
}

async function deleteLocalFileQuietly(uri?: string): Promise<void> {
  const clean = String(uri || '').trim();
  if (!clean || !clean.startsWith('file://')) return;
  if (STARRED_MEDIA_DIR && !clean.startsWith(STARRED_MEDIA_DIR)) return;
  try {
    await FileSystem.deleteAsync(clean, { idempotent: true });
  } catch {}
}

export async function cacheStarredVoiceFile(
  id: string,
  voiceUrl: string,
): Promise<string | null> {
  const cleanUrl = String(voiceUrl || '').trim();
  if (!STARRED_MEDIA_DIR || !/^https?:\/\//i.test(cleanUrl)) return null;
  const inflight = activeVoiceDownloads.get(id);
  if (inflight) return inflight;

  const task = (async (): Promise<string | null> => {
    try {
      await FileSystem.makeDirectoryAsync(STARRED_MEDIA_DIR, { intermediates: true }).catch(
        () => {},
      );
      const ext = inferAudioExt(cleanUrl);
      const targetUri = `${STARRED_MEDIA_DIR}voice_${hashString32(`${id}|${cleanUrl}`)}.${ext}`;
      const existing = await FileSystem.getInfoAsync(targetUri).catch(() => null);
      if (existing?.exists && Number((existing as { size?: number }).size || 0) > 0) {
        await useStarredMessagesStore.getState().updateVoiceLocalUri(id, targetUri);
        return targetUri;
      }
      const res = await FileSystem.downloadAsync(cleanUrl, targetUri, {
        headers: {
          'User-Agent': USER_AGENT,
          Referer: 'https://h5.48.cn/',
          Origin: 'https://h5.48.cn',
        },
      });
      if (res.status >= 200 && res.status < 300) {
        const info = await FileSystem.getInfoAsync(res.uri).catch(() => null);
        if (info?.exists && Number((info as { size?: number }).size || 0) > 0) {
          // Ensure item wasn't removed while downloading
          const stillStarred = useStarredMessagesStore.getState().items.some((x) => x.id === id);
          if (!stillStarred) {
            await deleteLocalFileQuietly(res.uri);
            return null;
          }
          await useStarredMessagesStore.getState().updateVoiceLocalUri(id, res.uri);
          return res.uri;
        }
      }
      await deleteLocalFileQuietly(targetUri);
      return null;
    } catch {
      return null;
    } finally {
      activeVoiceDownloads.delete(id);
    }
  })();

  activeVoiceDownloads.set(id, task);
  return task;
}

export async function ensureStarredVoicesCached(): Promise<void> {
  await useStarredMessagesStore.getState().hydrate();
  const snapshot = useStarredMessagesStore.getState().items;
  const targets = snapshot.filter((item) => item.voiceUrl && /^https?:\/\//i.test(item.voiceUrl));
  for (const item of targets) {
    if (item.voiceLocalUri) {
      const info = await FileSystem.getInfoAsync(item.voiceLocalUri).catch(() => null);
      if (info?.exists && Number((info as { size?: number }).size || 0) > 0) {
        continue;
      }
      await useStarredMessagesStore.getState().updateVoiceLocalUri(item.id, undefined);
    }
    if (item.voiceUrl) {
      void cacheStarredVoiceFile(item.id, item.voiceUrl);
    }
  }
}

function persistStarred(items: StarredMessage[]): Promise<void> {
  const sliced = items.slice(0, MAX_STARRED_ITEMS);
  persistChain = persistChain
    .catch(() => undefined)
    .then(async () => {
      try {
        await AsyncStorage.setItem(STARRED_KEY, JSON.stringify(sliced));
      } catch {}
    });
  return persistChain;
}

export const useStarredMessagesStore = create<StarredMessagesState>((set, get) => ({
  loaded: false,
  items: [],

  hydrate: async () => {
    if (hydratedOnce) return;
    if (hydratePromise) return hydratePromise;
    hydratePromise = (async () => {
      try {
        const raw = await AsyncStorage.getItem(STARRED_KEY);
        if (hydratedOnce) return;
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            const valid = parsed
              .filter((x) => x && typeof x.id === 'string' && typeof x.roomName === 'string')
              .slice(0, MAX_STARRED_ITEMS) as StarredMessage[];
            set({ items: valid, loaded: true });
            hydratedOnce = true;
            return;
          }
        }
      } catch {}
      if (hydratedOnce) return;
      set({ loaded: true });
      hydratedOnce = true;
    })();
    try {
      await hydratePromise;
    } finally {
      hydratePromise = null;
    }
  },

  toggleStar: async (msg) => {
    await get().hydrate();
    const cur = get().items;
    const existing = cur.find((x) => x.id === msg.id);
    const next = existing
      ? cur.filter((x) => x.id !== msg.id)
      : [{ ...msg, starredAt: Date.now() }, ...cur].slice(0, MAX_STARRED_ITEMS);
    set({ items: next });
    await persistStarred(next);
    if (existing) {
      if (existing.voiceLocalUri) void deleteLocalFileQuietly(existing.voiceLocalUri);
    } else if (msg.voiceUrl && /^https?:\/\//i.test(msg.voiceUrl)) {
      void cacheStarredVoiceFile(msg.id, msg.voiceUrl);
    }
    return !existing;
  },

  removeStar: async (id) => {
    await get().hydrate();
    const removed = get().items.find((x) => x.id === id);
    const next = get().items.filter((x) => x.id !== id);
    set({ items: next });
    await persistStarred(next);
    if (removed?.voiceLocalUri) {
      void deleteLocalFileQuietly(removed.voiceLocalUri);
    }
  },

  updateVoiceLocalUri: async (id, localUri) => {
    const cur = get().items;
    const idx = cur.findIndex((x) => x.id === id);
    if (idx < 0) return;
    if (cur[idx].voiceLocalUri === localUri) return;
    const next = cur.slice();
    next[idx] = { ...cur[idx], voiceLocalUri: localUri };
    set({ items: next });
    await persistStarred(next);
  },

  replaceAll: async (items) => {
    const prev = get().items;
    const valid = (Array.isArray(items) ? items : [])
      .filter((x) => x && typeof x.id === 'string' && typeof x.roomName === 'string')
      .slice(0, MAX_STARRED_ITEMS)
      .map((x) => {
        const { voiceLocalUri: _drop, ...rest } = x;
        return rest as StarredMessage;
      });
    hydratedOnce = true;
    set({ items: valid, loaded: true });
    await persistStarred(valid);
    for (const old of prev) {
      if (old.voiceLocalUri) void deleteLocalFileQuietly(old.voiceLocalUri);
    }
  },

  clearAll: async () => {
    const prev = get().items;
    hydratedOnce = true;
    set({ items: [], loaded: true });
    await persistStarred([]);
    for (const old of prev) {
      if (old.voiceLocalUri) void deleteLocalFileQuietly(old.voiceLocalUri);
    }
  },
}));

export interface ChatExportLine {
  sender: string;
  time: string;
  text?: string;
  transcript?: string;
  mediaLabel?: string;
}

export function buildChatExportMarkdown(params: {
  title: string;
  subtitle?: string;
  items: ChatExportLine[];
}): string {
  const lines: string[] = [`# ${params.title}`];
  if (params.subtitle) {
    lines.push('', `> ${params.subtitle}`);
  }
  lines.push('');
  for (const item of params.items) {
    const head = `### ${item.sender}${item.time ? ` · ${item.time}` : ''}`;
    lines.push(head);
    const body = String(item.text || '').trim();
    if (body) lines.push(body);
    if (item.mediaLabel && !body) lines.push(`[${item.mediaLabel}]`);
    const transcript = String(item.transcript || '').trim();
    if (transcript) {
      lines.push(`> 语音转写：${transcript}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export async function exportMarkdownFile(
  filenameBase: string,
  content: string,
): Promise<'shared' | 'copied'> {
  const safeName =
    String(filenameBase || 'yaya-export')
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .slice(0, 48) || 'yaya-export';
  const dir = FileSystem.cacheDirectory || FileSystem.documentDirectory;
  if (dir && (await Sharing.isAvailableAsync().catch(() => false))) {
    const uri = `${dir}${safeName}-${Date.now()}.md`;
    await FileSystem.writeAsStringAsync(uri, content);
    await Sharing.shareAsync(uri, { mimeType: 'text/markdown' });
    return 'shared';
  }
  Clipboard.setString(content);
  return 'copied';
}

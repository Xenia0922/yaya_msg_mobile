import AsyncStorage from '@react-native-async-storage/async-storage';
import Clipboard from '@react-native-clipboard/clipboard';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { create } from 'zustand';

const STARRED_KEY = 'yaya_starred_messages_v1';
const MAX_STARRED_ITEMS = 500;

export interface StarredMessage {
  id: string;
  source: 'room' | 'pm';
  roomId?: string;
  roomName: string;
  senderName: string;
  senderAvatar?: string;
  text: string;
  voiceUrl?: string;
  voiceTranscript?: string;
  imageUrl?: string;
  createdAt: number;
  starredAt: number;
}

interface StarredMessagesState {
  loaded: boolean;
  items: StarredMessage[];
  hydrate: () => Promise<void>;
  toggleStar: (msg: Omit<StarredMessage, 'starredAt'>) => Promise<boolean>;
  removeStar: (id: string) => Promise<void>;
  replaceAll: (items: StarredMessage[]) => Promise<void>;
  clearAll: () => Promise<void>;
}

let hydratedOnce = false;
let hydratePromise: Promise<void> | null = null;
let persistChain: Promise<void> = Promise.resolve();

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
    const exists = cur.some((x) => x.id === msg.id);
    const next = exists
      ? cur.filter((x) => x.id !== msg.id)
      : [{ ...msg, starredAt: Date.now() }, ...cur].slice(0, MAX_STARRED_ITEMS);
    set({ items: next });
    await persistStarred(next);
    return !exists;
  },

  removeStar: async (id) => {
    await get().hydrate();
    const next = get().items.filter((x) => x.id !== id);
    set({ items: next });
    await persistStarred(next);
  },

  replaceAll: async (items) => {
    const valid = (Array.isArray(items) ? items : [])
      .filter((x) => x && typeof x.id === 'string' && typeof x.roomName === 'string')
      .slice(0, MAX_STARRED_ITEMS);
    hydratedOnce = true;
    set({ items: valid, loaded: true });
    await persistStarred(valid);
  },

  clearAll: async () => {
    hydratedOnce = true;
    set({ items: [], loaded: true });
    await persistStarred([]);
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

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';

export type DanmakuArea = 'top' | 'half' | 'full';
export type DanmakuFeedHeight = 'compact' | 'normal' | 'tall';

export interface DanmakuSettings {
  enabled: boolean;

  opacity: number;

  speed: number;

  area: DanmakuArea;

  fontSize: number;

  hideGift: boolean;

  feedHeight: DanmakuFeedHeight;
  set: (p: Partial<DanmakuSettings>) => void;
  reset: () => void;
}

const DEFAULT: Omit<DanmakuSettings, 'set' | 'reset'> = {
  enabled: true,
  opacity: 0.9,
  speed: 1,
  area: 'full',
  fontSize: 15,
  hideGift: false,
  feedHeight: 'normal',
};

export const useDanmakuSettings = create<DanmakuSettings>()(
  persist(
    (set) => ({
      ...DEFAULT,
      set: (p) => set(p),
      reset: () => set(DEFAULT),
    }),
    {
      name: 'yaya_danmaku_settings_v1',
      version: 4,
      storage: createJSONStorage(() => AsyncStorage),

      migrate: (persisted: any) => ({
        ...(persisted || {}),
        fontSize:
          Number(persisted?.fontSize) === 16 ? 15 : (persisted?.fontSize ?? DEFAULT.fontSize),
        hideGift: typeof persisted?.hideGift === 'boolean' ? persisted.hideGift : false,
        feedHeight:
          persisted?.feedHeight === 'compact' ||
          persisted?.feedHeight === 'normal' ||
          persisted?.feedHeight === 'tall'
            ? persisted.feedHeight
            : 'normal',
      }),
    },
  ),
);

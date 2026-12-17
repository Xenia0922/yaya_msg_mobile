import { Platform } from 'react-native';
import { useMiniPlayerStore } from '../store/miniPlayerStore';
import { computeDockInset } from '../utils/safeAreaLayout';
import { useSystemInsets } from './useSafeAreaInsets';
import { useMusicMiniBarVisible } from './useMusicMiniBarVisible';

export function useDockInset(base = 24, hasDock = true, routeName?: string): number {
  const { navMode, ...insets } = useSystemInsets();
  const videoMiniVisible = useMiniPlayerStore((s) => s.visible);
  const musicMiniVisible = useMusicMiniBarVisible({ routeName });
  return computeDockInset({
    insets,
    navMode,
    platform: Platform.OS,
    base,
    hasDock,
    videoMiniVisible,
    musicMiniVisible,
  });
}

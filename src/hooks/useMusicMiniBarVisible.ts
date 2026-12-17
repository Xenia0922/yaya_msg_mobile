import { useSettingsStore, useUiStore } from '../store';
import { useMusicPlayerStore } from '../store/musicPlayerStore';
import { useMiniPlayerStore } from '../store/miniPlayerStore';
import { usePlayerStore } from '../player/store/playerStore';
import { useActiveRouteName } from '../services/perfScheduler';
import { shouldHideMusicMiniBar } from '../navigation/musicMiniVisibility';

export function useMusicMiniBarVisible(opts?: {
  routeName?: string;
  kbVisible?: boolean;
}): boolean {
  const currentRouteName = useActiveRouteName(opts?.routeName === undefined);
  const activeRouteName = opts?.routeName ?? currentRouteName;
  const hasTrack = useMusicPlayerStore((s) => s.queue.length > 0 && s.currentIndex >= 0);
  const isActive = useMusicPlayerStore((s) => s.playbackState !== 'idle');
  const miniBarDismissed = useMusicPlayerStore((s) => s.miniBarDismissed);
  const sessionActivated = useMusicPlayerStore((s) => s.sessionActivated);
  const fullScreenOpen = useMusicPlayerStore((s) => s.fullScreenOpen);
  const homeShowsResume = useSettingsStore(
    (s) => !(s.settings.home_modules_hidden || []).includes('resume'),
  );
  const miniBarEnabled = useSettingsStore((s) => s.settings.yaya_music_minibar_enabled !== false);
  const hiddenByRoute = useUiStore((s) => s.tabBarHiddenByRoute);
  const videoMiniVisible = useMiniPlayerStore((s) => s.visible);
  const videoBusy = usePlayerStore((s) =>
    Boolean(
      s.source &&
      s.state !== 'idle' &&
      (s.fullscreen || s.state === 'playing' || s.state === 'loading'),
    ),
  );
  return !shouldHideMusicMiniBar({
    miniBarEnabled,
    hasTrack,
    isActive,
    miniBarDismissed,
    fullScreenOpen,
    videoMiniVisible,
    videoBusy,
    kbVisible: opts?.kbVisible ?? false,
    activeRouteName,
    homeShowsResume,
    sessionActivated,
    hiddenByRoute,
  });
}

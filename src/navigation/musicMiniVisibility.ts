export const HIDDEN_MINI_ROUTES = new Set<string>([
  'RoomRadioScreen',
  'OpenLiveScreen',
  'OnMicScreen',
  'NetfaceScreen',
  'BilibiliLiveScreen',
  'PrivateMessagesScreen',
  'LoginScreen',
  'RechargeScreen',
]);

export interface MusicMiniBarVisibilityInput {
  miniBarEnabled: boolean;
  hasTrack: boolean;
  isActive: boolean;
  miniBarDismissed: boolean;
  fullScreenOpen: boolean;
  videoMiniVisible: boolean;
  videoBusy: boolean;
  kbVisible?: boolean;
  activeRouteName: string;
  homeShowsResume: boolean;
  sessionActivated: boolean;
  hiddenByRoute: { Media?: boolean; Rooms?: boolean };
}

/**
 * Computes whether the floating music mini-player bar should currently be hidden.
 */
export function shouldHideMusicMiniBar(input: MusicMiniBarVisibilityInput): boolean {
  const onHome = input.activeRouteName === 'Home';
  const onMusicScreen = input.activeRouteName === 'MusicLibraryScreen';
  return (
    !input.miniBarEnabled ||
    !input.hasTrack ||
    !input.isActive ||
    input.miniBarDismissed ||
    input.fullScreenOpen ||
    input.videoMiniVisible ||
    input.videoBusy ||
    !!input.kbVisible ||
    HIDDEN_MINI_ROUTES.has(input.activeRouteName) ||
    (onHome && input.homeShowsResume) ||
    (!onMusicScreen && !input.sessionActivated) ||
    (input.activeRouteName === 'Rooms' && !!input.hiddenByRoute.Rooms) ||
    (input.activeRouteName === 'Media' && !!input.hiddenByRoute.Media)
  );
}

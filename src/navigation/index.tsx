import React, {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { BlurTargetProvider, BlurTargetSurface } from '../components/BlurTarget';
import {
  BottomDockHost,
  TopDockHost,
  setBottomDockState,
  useBottomDockVisible,
} from '../components/DockPortal';
import {
  NavigationContainer,
  DefaultTheme,
  DarkTheme,
  useIsFocused,
  useNavigationContainerRef,
} from '@react-navigation/native';
import { createBottomTabNavigator, type BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { createStackNavigator, type StackCardInterpolationProps } from '@react-navigation/stack';
import {
  AppState,
  Animated,
  BackHandler,
  DeviceEventEmitter,
  Easing,
  ImageBackground,
  Keyboard,
  Platform,
  StyleSheet,
  ToastAndroid,
  View,
} from 'react-native';
import { useSettingsStore, useUiStore, useUpdateStore } from '../store';
import { IS_PLUS_BUILD } from '../constants/channel';
import { setPipEnabled, listenPipToggle, listenPipDenied } from '../utils/pip';
import { Palettes } from '../theme/colors';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { fixDataUriMime } from '../utils/dataUri';
import { ensureMemberData } from '../services/memberData';
import { refreshActiveRoomMappings } from '../services/roomMapCache';

import '../services/musicPlayer';
import { RootStackParamList, TabParamList } from './types';
import { MCI } from '../components/AppTabBar';
import { AppDialogHost } from '../components/AppDialog';
import { MiniPlayer } from '../components/MiniPlayer';
import MiniPlayerBar from '../components/MiniPlayerBar';
import FullScreenPlayer from '../components/FullScreenPlayer';
import { useMiniPlayerStore } from '../store/miniPlayerStore';
import { useMusicPlayerStore } from '../store/musicPlayerStore';
import { usePlayerStore } from '../player/store/playerStore';
import { LinearGradient } from 'expo-linear-gradient';
import { setNativeWindowTheme, useSystemInsets } from '../hooks/useSafeAreaInsets';
import { useMusicMiniBarVisible } from '../hooks/useMusicMiniBarVisible';
import { getBottomNavShieldHeight, getMiniPlayerBottomOffset } from '../utils/safeAreaLayout';
import HomeScreen from '../screens/HomeScreen';
import MediaScreen from '../screens/MediaScreen';
import FollowedRoomsScreen from '../screens/FollowedRoomsScreen';
import LoginScreen from '../screens/LoginScreen';
import RechargeScreen from '../screens/RechargeScreen';
import FlipScreen from '../screens/FlipScreen';
import ProfileScreen from '../screens/ProfileScreen';
import SettingsScreen from '../screens/SettingsScreen';
import PhotosScreen from '../screens/PhotosScreen';
import RoomRadioScreen from '../screens/RoomRadioScreen';
import OpenLiveScreen from '../screens/OpenLiveScreen';
import OnMicScreen from '../screens/OnMicScreen';
import NetfaceScreen from '../screens/NetfaceScreen';
import PrivateMessagesScreen from '../screens/PrivateMessagesScreen';
import BilibiliLiveScreen from '../screens/BilibiliLiveScreen';
import MusicLibraryScreen from '../screens/MusicLibraryScreen';
import DownloadScreen from '../screens/DownloadScreen';
import UsagePreferencesScreen from '../screens/UsagePreferencesScreen';
import RealtimeNotifyScreen from '../screens/RealtimeNotifyScreen';
import AutoTasksScreen from '../screens/AutoTasksScreen';
import StorageCacheScreen from '../screens/StorageCacheScreen';
import VoiceAsrSettingsScreen from '../screens/VoiceAsrSettingsScreen';
import AboutScreen from '../screens/AboutScreen';
import DisclaimerScreen from '../screens/DisclaimerScreen';
import DatabaseScreen from '../screens/DatabaseScreen';
import MeleeRankScreen from '../screens/MeleeRankScreen';
import RoomAlbumScreen from '../screens/RoomAlbumScreen';
import InvoiceScreen from '../screens/InvoiceScreen';
import TripScheduleScreen from '../screens/TripScheduleScreen';
import PresenceProbeEntry from '../screens/PresenceProbeEntry';
import GlobalFeedScreen from '../screens/GlobalFeedScreen';
import AccountCenterScreen from '../screens/AccountCenterScreen';
import SocialRelationsScreen from '../screens/SocialRelationsScreen';
import { ALLOW_PRESENCE_PROBE } from '../constants/identityFeatures';
import AppToast from '../components/AppToast';
import ErrorBoundary from '../components/ErrorBoundary';
import { NetworkImage } from '../components/NetworkImage';
import { ui } from '../theme/ui';
import { useResolvedTheme } from '../hooks/useAppTheme';
import { useI18n } from '../i18n';
import { shouldHideTabBar } from './tabBarVisibility';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import {
  getActiveRouteName,
  notifyTransitionStart,
  setActiveRouteName,
} from '../services/perfScheduler';
import {
  consumePendingPushNavigation,
  onPushNavigate,
  type PushNavigationPayload,
} from '../native/PushNotify';
import {
  normalizeLivePushScope,
  syncRealtimePushForegroundContext,
  syncRealtimePushOnResume,
  syncRealtimePushService,
  scheduleRealtimePushSync,
} from '../services/realtimePush';
import { subscribeFollowedIds } from '../services/pocketSharedData';
import { onRoomGroupsMutated } from '../services/roomGroups';
import {
  startFollowedRoomAutoCache,
  triggerFollowedRoomAutoCacheSync,
} from '../services/followedRoomAutoCache';

// Apple fluid curve over a unified stationary wallpaper (no gray overlay, no moving backdrop slab)
const APPLE_FLUID_EASE = Easing.bezier(0.32, 0.72, 0, 1);

const STACK_OPEN_SPEC = {
  animation: 'timing' as const,
  config: {
    duration: 220,
    easing: APPLE_FLUID_EASE,
  },
};

const STACK_CLOSE_SPEC = {
  animation: 'timing' as const,
  config: {
    duration: 180,
    easing: APPLE_FLUID_EASE,
  },
};

const STACK_REDUCED_SPEC = {
  animation: 'timing' as const,
  config: {
    duration: 1,
    easing: Easing.linear,
  },
};

function stackCardInterpolator({ current, next }: StackCardInterpolationProps) {
  // Clean sequential fade-glide: outgoing exits by 0.35, incoming enters cleanly 0.18->1 (no ghosting, unified wallpaper stays still)
  const incomingOpacity = current.progress.interpolate({
    inputRange: [0, 0.18, 0.85, 1],
    outputRange: [0, 0, 0.96, 1],
    extrapolate: 'clamp',
  });
  const incomingTranslateX = current.progress.interpolate({
    inputRange: [0, 1],
    outputRange: [28, 0],
    extrapolate: 'clamp',
  });

  const opacity = next
    ? Animated.multiply(
        incomingOpacity,
        next.progress.interpolate({
          inputRange: [0, 0.35, 1],
          outputRange: [1, 0, 0],
          extrapolate: 'clamp',
        }),
      )
    : incomingOpacity;
  const translateX = next
    ? Animated.add(
        incomingTranslateX,
        next.progress.interpolate({
          inputRange: [0, 1],
          outputRange: [0, -18],
          extrapolate: 'clamp',
        }),
      )
    : incomingTranslateX;

  return {
    containerStyle: {
      opacity,
    },
    cardStyle: {
      backgroundColor: 'transparent',
      transform: [{ translateX }],
    },
  };
}

const STACK_SCREEN_OPTIONS = {
  headerShown: false,
  cardOverlayEnabled: false,
  detachPreviousScreen: false,
  freezeOnBlur: true,
  cardStyle: { backgroundColor: 'transparent' },
  cardStyleInterpolator: stackCardInterpolator,
  transitionSpec: {
    open: STACK_OPEN_SPEC,
    close: STACK_CLOSE_SPEC,
  },
} as const;

const MAIN_TAB_SCREEN_OPTIONS = {
  headerShown: false,
  lazy: false,
  freezeOnBlur: false,
  animation: 'none' as const,
  sceneStyle: { backgroundColor: 'transparent' },
} as const;

const TopEdgeScrim = React.memo(function TopEdgeScrim({
  topScrimColors,
}: {
  topScrimColors: readonly [string, string, string];
}) {
  const insets = useSystemInsets();
  return (
    <LinearGradient
      pointerEvents="none"
      colors={topScrimColors}
      locations={[0, 0.54, 1]}
      style={[styles.topEdgeScrim, { height: Math.max(insets.top + 78, 114) }]}
    />
  );
});

const BottomNavShield = React.memo(function BottomNavShield({
  theme,
}: {
  theme: 'light' | 'dark';
}) {
  const { navMode, ...insets } = useSystemInsets();
  const [kbVisible, setKbVisible] = useState(false);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const s1 = Keyboard.addListener('keyboardDidShow', () => setKbVisible(true));
    const s2 = Keyboard.addListener('keyboardDidHide', () => setKbVisible(false));
    return () => {
      s1.remove();
      s2.remove();
    };
  }, []);

  const shieldHeight = getBottomNavShieldHeight({
    insets,
    navMode,
    platform: Platform.OS,
    keyboardVisible: kbVisible,
  });

  if (shieldHeight <= 0) return null;

  return (
    <View
      pointerEvents="auto"
      style={[
        styles.bottomNavShield,
        {
          height: shieldHeight,
          backgroundColor: theme === 'dark' ? Palettes.dark.background : Palettes.light.background,
          borderTopColor: theme === 'dark' ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.08)',
        },
      ]}
    />
  );
});

const styles = StyleSheet.create({
  screenFill: { flex: 1 },
  topEdgeScrim: { position: 'absolute', top: 0, left: 0, right: 0 },
  bottomNavShield: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});

const Stack = createStackNavigator<RootStackParamList>();
const Tab = createBottomTabNavigator<TabParamList>();

const TAB_LABELS: Record<string, { icon: string; label: string }> = {
  Home: { icon: 'home', label: '主页' },
  Media: { icon: 'video', label: '直播' },
  Rooms: { icon: 'account-group', label: '房间' },
  Settings: { icon: 'cog', label: '设置' },
};

function withPageMotion<T extends object>(
  Screen: React.ComponentType<T>,
  _duration = ui.motion.tabDuration,
  _distance = 8,
  _hideTabBar = false,
) {
  const MemoizedScreen = React.memo(Screen) as React.ComponentType<T>;
  const autoKeyboard =
    Platform.OS === 'android' &&
    _hideTabBar &&
    Screen !== PrivateMessagesScreen &&
    Screen !== OpenLiveScreen &&
    Screen !== BilibiliLiveScreen &&
    Screen !== NetfaceScreen;
  if (!autoKeyboard) {
    return function StaticMotionScreen(props: T) {
      return (
        <ErrorBoundary>
          <View style={styles.screenFill}>
            <MemoizedScreen {...props} />
          </View>
        </ErrorBoundary>
      );
    };
  }
  return function PageMotionScreen(props: T) {
    const focused = useIsFocused();
    const keyboardHeight = useKeyboardHeight(focused);
    return (
      <ErrorBoundary>
        <View
          style={[styles.screenFill, keyboardHeight > 0 ? { paddingBottom: keyboardHeight } : null]}
        >
          <MemoizedScreen {...props} />
        </View>
      </ErrorBoundary>
    );
  };
}

const HomeTabScreen = withPageMotion(HomeScreen);
const MediaTabScreen = withPageMotion(MediaScreen);
const RoomsTabScreen = withPageMotion(FollowedRoomsScreen);
const SettingsTabScreen = withPageMotion(SettingsScreen);
const PrivateMessagesStackScreen = withPageMotion(
  PrivateMessagesScreen,
  ui.motion.stackDuration,
  10,
  true,
);
const LoginStackScreen = withPageMotion(LoginScreen, ui.motion.stackDuration, 10, true);
const RechargeStackScreen = withPageMotion(RechargeScreen, ui.motion.stackDuration, 10, true);
const FlipStackScreen = withPageMotion(FlipScreen, ui.motion.stackDuration, 10, true);
const ProfileStackScreen = withPageMotion(ProfileScreen, ui.motion.stackDuration, 10, true);
const PhotosStackScreen = withPageMotion(PhotosScreen, ui.motion.stackDuration, 10, true);
const RoomRadioStackScreen = withPageMotion(RoomRadioScreen, ui.motion.stackDuration, 10, true);
const OpenLiveStackScreen = withPageMotion(OpenLiveScreen, ui.motion.stackDuration, 10, true);
const OnMicStackScreen = withPageMotion(OnMicScreen, ui.motion.stackDuration, 10, true);
const NetfaceStackScreen = withPageMotion(NetfaceScreen, ui.motion.stackDuration, 10, true);
const BilibiliLiveStackScreen = withPageMotion(
  BilibiliLiveScreen,
  ui.motion.stackDuration,
  10,
  true,
);
const MusicLibraryStackScreen = withPageMotion(
  MusicLibraryScreen,
  ui.motion.stackDuration,
  10,
  true,
);
const DownloadStackScreen = withPageMotion(DownloadScreen, ui.motion.stackDuration, 10, true);
const UsagePreferencesStackScreen = withPageMotion(
  UsagePreferencesScreen,
  ui.motion.stackDuration,
  10,
  true,
);
const RealtimeNotifyStackScreen = withPageMotion(
  RealtimeNotifyScreen,
  ui.motion.stackDuration,
  10,
  true,
);
const AutoTasksStackScreen = withPageMotion(AutoTasksScreen, ui.motion.stackDuration, 10, true);
const StorageCacheStackScreen = withPageMotion(
  StorageCacheScreen,
  ui.motion.stackDuration,
  10,
  true,
);
const VoiceAsrSettingsStackScreen = withPageMotion(
  VoiceAsrSettingsScreen,
  ui.motion.stackDuration,
  10,
  true,
);
const AboutStackScreen = withPageMotion(AboutScreen, ui.motion.stackDuration, 10, true);
const DisclaimerStackScreen = withPageMotion(DisclaimerScreen, ui.motion.stackDuration, 10, true);
const DatabaseStackScreen = withPageMotion(DatabaseScreen, ui.motion.stackDuration, 10, true);
const MeleeRankStackScreen = withPageMotion(MeleeRankScreen, ui.motion.stackDuration, 10, true);
const RoomAlbumStackScreen = withPageMotion(RoomAlbumScreen, ui.motion.stackDuration, 10, true);
const InvoiceStackScreen = withPageMotion(InvoiceScreen, ui.motion.stackDuration, 10, true);
const TripScheduleStackScreen = withPageMotion(
  TripScheduleScreen,
  ui.motion.stackDuration,
  10,
  true,
);
const PresenceProbeStackScreen = withPageMotion(
  PresenceProbeEntry,
  ui.motion.stackDuration,
  10,
  true,
);
const GlobalFeedStackScreen = withPageMotion(GlobalFeedScreen, ui.motion.stackDuration, 10, true);
const AccountCenterStackScreen = withPageMotion(
  AccountCenterScreen,
  ui.motion.stackDuration,
  10,
  true,
);
const SocialRelationsStackScreen = withPageMotion(
  SocialRelationsScreen,
  ui.motion.stackDuration,
  10,
  true,
);

function MainTabBar({
  state,
  descriptors,
  navigation,
  hidden,
}: BottomTabBarProps & { hidden: boolean }) {
  const { t } = useI18n();
  const hasUpdate = useUpdateStore((s) => s.hasUpdate);
  const stateRef = useRef(state);
  stateRef.current = state;
  const descriptorsRef = useRef(descriptors);
  descriptorsRef.current = descriptors;

  const items = useMemo(
    () =>
      state.routes.map((route) => {
        const tabMeta = TAB_LABELS[route.name];
        const descLabel = descriptorsRef.current[route.key]?.options?.tabBarLabel;
        const fallback = tabMeta
          ? { icon: MCI(tabMeta.icon), label: t(tabMeta.label) }
          : {
              icon: MCI('circle'),
              label: typeof descLabel === 'string' ? t(descLabel) : route.name,
            };
        return {
          key: route.name,
          icon: fallback.icon,
          label: fallback.label,
          badgeDot: route.name === 'Settings' && hasUpdate && !IS_PLUS_BUILD,
        };
      }),
    [hasUpdate, state.routes, t],
  );

  const handleSelect = useCallback(
    (key: string) => {
      const curState = stateRef.current;
      const index = curState.routes.findIndex((r) => r.name === key);
      if (index < 0) return;
      const route = curState.routes[index];
      const event = navigation.emit({
        type: 'tabPress',
        target: route.key,
        canPreventDefault: true,
      });
      if (curState.index !== index && !event.defaultPrevented) {
        notifyTransitionStart('tab', 240);
        startTransition(() => {
          navigation.navigate(route.name);
        });
      }
    },
    [navigation],
  );

  const activeKey = state.routes[state.index]?.name || 'Home';

  useLayoutEffect(() => {
    setBottomDockState({ items, activeKey, onSelect: handleSelect, hidden });
  }, [items, activeKey, handleSelect, hidden]);

  useLayoutEffect(() => () => setBottomDockState(null), []);

  return null;
}

function MainTabs() {
  const hiddenByRoute = useUiStore((state) => state.tabBarHiddenByRoute);
  const mainFocused = useIsFocused();
  const renderTabBar = useCallback(
    (props: BottomTabBarProps) => (
      <MainTabBar
        {...props}
        hidden={shouldHideTabBar(
          props.state.routes[props.state.index]?.name,
          mainFocused,
          hiddenByRoute,
        )}
      />
    ),
    [mainFocused, hiddenByRoute],
  );
  return (
    <Tab.Navigator
      detachInactiveScreens={false}
      tabBar={renderTabBar}
      screenOptions={MAIN_TAB_SCREEN_OPTIONS}
    >
      <Tab.Screen name="Home" component={HomeTabScreen} options={{ tabBarLabel: '主页' }} />
      <Tab.Screen name="Media" component={MediaTabScreen} options={{ tabBarLabel: '直播' }} />
      <Tab.Screen name="Rooms" component={RoomsTabScreen} options={{ tabBarLabel: '房间' }} />
      <Tab.Screen name="Settings" component={SettingsTabScreen} options={{ tabBarLabel: '设置' }} />
    </Tab.Navigator>
  );
}

const AppTheme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    primary: Palettes.light.tint,
    background: Palettes.light.background,
    card: Palettes.light.surface,
    text: Palettes.light.label,
    border: Palettes.light.hairline,
  },
};

const AppDarkTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    primary: Palettes.dark.tint,
    background: Palettes.dark.background,
    card: Palettes.dark.surface,
    text: Palettes.dark.label,
    border: Palettes.dark.hairline,
  },
};

function KeyboardBackBridge() {
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (Keyboard.isVisible()) {
        Keyboard.dismiss();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, []);
  return null;
}

function PipToggleBridge() {
  const pipAuto = useSettingsStore((s) => s.settings.pip_auto);
  useEffect(() => {
    setPipEnabled(!!pipAuto);
  }, [pipAuto]);

  useEffect(() => {
    return listenPipToggle(() => {
      try {
        const mini = useMiniPlayerStore.getState();
        if (mini.visible && mini.info?.url) {
          useMiniPlayerStore.getState().requestSysToggle();
          return;
        }
        const ps = usePlayerStore.getState();
        if (ps.source?.url && (ps.state === 'playing' || ps.state === 'paused')) {
          ps.setState(ps.state === 'playing' ? 'paused' : 'playing');
        }
      } catch {}
    });
  }, []);

  useEffect(() => {
    return listenPipDenied((reason) => {
      const msg =
        reason === 'appops'
          ? '系统未允许画中画：请到 系统设置 → 应用 → 牙牙消息 → 画中画 中开启'
          : '系统未能进入小窗，请稍后重试';
      if (Platform.OS === 'android') {
        ToastAndroid.show(msg, ToastAndroid.LONG);
      } else {
        useUiStore.getState().showToast(msg);
      }
    });
  }, []);
  return null;
}

const GlobalMusicOverlay = React.memo(function GlobalMusicOverlay() {
  const bottomDockVisible = useBottomDockVisible();
  const { navMode, ...insets } = useSystemInsets();
  const fullScreenOpen = useMusicPlayerStore((s) => s.fullScreenOpen);
  const fullScreenInitialSheet = useMusicPlayerStore((s) => s.fullScreenInitialSheet);
  const openFullScreen = useMusicPlayerStore((s) => s.openFullScreen);
  const closeFullScreen = useMusicPlayerStore((s) => s.closeFullScreen);
  const [kbVisible, setKbVisible] = useState(false);

  useEffect(() => {
    const s1 = Keyboard.addListener('keyboardDidShow', () => setKbVisible(true));
    const s2 = Keyboard.addListener('keyboardDidHide', () => setKbVisible(false));
    return () => {
      s1.remove();
      s2.remove();
    };
  }, []);

  const miniVisible = useMusicMiniBarVisible({ kbVisible });
  const bottomOffset = getMiniPlayerBottomOffset(insets, navMode, bottomDockVisible, Platform.OS);

  return (
    <>
      {miniVisible ? (
        <MiniPlayerBar
          bottomOffset={bottomOffset}
          onOpenFullScreen={() => openFullScreen('none')}
        />
      ) : null}
      <FullScreenPlayer
        visible={fullScreenOpen}
        initialSheet={fullScreenInitialSheet}
        onClose={closeFullScreen}
      />
    </>
  );
});

export default function AppNavigator() {
  const navRef = useNavigationContainerRef();

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('OpenMusicLibrary', () => {
      try {
        if (navRef.isReady()) (navRef as any).navigate('MusicLibraryScreen');
      } catch {}
    });
    return () => sub.remove();
  }, [navRef]);

  const theme = useResolvedTheme();
  const { reduceMotion } = useAccessibilityPrefs();
  const stackScreenOptions = useMemo(
    () =>
      reduceMotion
        ? {
            ...STACK_SCREEN_OPTIONS,
            transitionSpec: {
              open: STACK_REDUCED_SPEC,
              close: STACK_REDUCED_SPEC,
            },
          }
        : STACK_SCREEN_OPTIONS,
    [reduceMotion],
  );
  const screenBackdrop = useUiStore((state) => state.screenBackdrop);
  const customBgRaw = useSettingsStore(
    (state) => state.settings.customBackgroundFile?.trim() || '',
  );
  const pocketToken = useSettingsStore((state) => state.settings.p48Token);
  const realtimePushEnabled = useSettingsStore((state) =>
    Boolean(state.settings.yaya_realtime_push_enabled),
  );
  const memberBootRef = useRef<Promise<void> | null>(null);
  const pushBootSyncedTokenRef = useRef('');
  const lastPocketTokenRef = useRef<string | undefined>(undefined);

  const handlePushNavigation = useCallback(
    (payload: PushNavigationPayload | null) => {
      if (!payload || !navRef.isReady()) return;
      try {
        if (payload.target === 'flip') {
          (navRef as any).navigate('FlipScreen', { mode: 'view' });
        } else if (payload.target === 'room') {
          (navRef as any).navigate('Main', {
            screen: 'Rooms',
            params: {
              openMemberId: payload.memberId,
              openServerId: payload.serverId,
              openChannelId: payload.channelId,
              openNonce: Date.now(),
            },
          });
        } else if (payload.target === 'pm') {
          if (payload.targetUserId) {
            (navRef as any).navigate('PrivateMessagesScreen', {
              targetUserId: payload.targetUserId,
              targetName: payload.targetName,
              nonce: Date.now(),
            });
          } else {
            (navRef as any).navigate('PrivateMessagesScreen', {});
          }
        } else if (payload.target === 'live') {
          (navRef as any).navigate('Main', {
            screen: 'Media',
            params: {
              mode: 'live',
              playLiveId: payload.liveId || undefined,
              playTitle: payload.liveTitle || undefined,
              playCover: payload.liveCover || undefined,
              playNonce: Date.now(),
            },
          });
        } else if (payload.target === 'settings') {
          (navRef as any).navigate('RealtimeNotifyScreen');
        }
      } catch {}
    },
    [navRef],
  );

  useEffect(() => {
    const offAutoCache = startFollowedRoomAutoCache();
    const offNav = onPushNavigate((payload) => {
      void consumePendingPushNavigation();
      handlePushNavigation(payload);
    });
    const appSub = AppState.addEventListener('change', (state) => {
      const routeName = getActiveRouteName() || '';
      syncRealtimePushForegroundContext(state === 'active', routeName);
      if (state === 'active') {
        void triggerFollowedRoomAutoCacheSync('foreground');
      }
      if (state === 'active' && useSettingsStore.getState().settings.yaya_realtime_push_enabled) {
        const curTok = String(useSettingsStore.getState().settings.p48Token || '').trim();
        const wasSynced = Boolean(
          curTok && pushBootSyncedTokenRef.current && pushBootSyncedTokenRef.current === curTok,
        );
        void syncRealtimePushOnResume(wasSynced)
          .then((result) => {
            if (result === 'reconciled_stopped') {
              pushBootSyncedTokenRef.current = '';
            }
          })
          .catch(() => {});
      }
    });
    return () => {
      offAutoCache();
      offNav();
      appSub.remove();
    };
  }, [handlePushNavigation]);

  const customBg = useMemo(() => fixDataUriMime(customBgRaw), [customBgRaw]);
  const hasBackground = !!customBg;
  const navTheme = theme === 'dark' ? AppDarkTheme : AppTheme;

  const defaultBg =
    theme === 'dark'
      ? require('../../assets/defaults/bg-dark.jpg')
      : require('../../assets/defaults/bg-light.jpg');
  const bgSource = useMemo(
    () => (hasBackground ? { uri: customBg } : defaultBg),
    [hasBackground, customBg, defaultBg],
  );
  const themed = useMemo(
    () => ({
      ...navTheme,
      colors: { ...navTheme.colors, background: 'transparent', card: 'transparent' },
    }),
    [navTheme],
  );

  const bgScrim = theme === 'dark' ? 'rgba(0,0,0,0.34)' : 'rgba(255,255,255,0.34)';
  const topScrimColors: readonly [string, string, string] = useMemo(
    () =>
      theme === 'dark'
        ? ['rgba(10,11,15,0.82)', 'rgba(10,11,15,0.36)', 'rgba(10,11,15,0)']
        : ['rgba(242,243,247,0.78)', 'rgba(242,243,247,0.32)', 'rgba(242,243,247,0)'],
    [theme],
  );

  useEffect(() => {
    setNativeWindowTheme(theme === 'dark');
  }, [theme]);

  useEffect(() => {
    memberBootRef.current = ensureMemberData().catch(() => {});
  }, []);

  useEffect(() => {
    const offGroups = onRoomGroupsMutated(() => {
      scheduleRealtimePushSync();
    });
    const offFollowed = subscribeFollowedIds((_ids, token) => {
      const s = useSettingsStore.getState().settings;
      if (
        token &&
        token === String(s.p48Token || '').trim() &&
        s.yaya_realtime_push_enabled &&
        s.yaya_realtime_push_live &&
        normalizeLivePushScope(s.yaya_realtime_push_live_scope) === 'followed'
      ) {
        scheduleRealtimePushSync();
      }
    });
    return () => {
      offGroups();
      offFollowed();
    };
  }, []);

  useEffect(() => {
    const prev = lastPocketTokenRef.current;
    lastPocketTokenRef.current = pocketToken;
    if (prev !== undefined && prev !== pocketToken) {
      scheduleRealtimePushSync();
    }
  }, [pocketToken]);

  useEffect(() => {
    let active = true;
    const cleanToken = String(pocketToken || '').trim();
    if (!cleanToken || !realtimePushEnabled) {
      pushBootSyncedTokenRef.current = '';
    }
    if (cleanToken)
      void (memberBootRef.current || Promise.resolve())
        .then(() => {
          if (active) return refreshActiveRoomMappings().catch(() => {});
          return undefined;
        })
        .then(() => {
          if (active && realtimePushEnabled && pushBootSyncedTokenRef.current !== cleanToken) {
            return syncRealtimePushService().then((st) => {
              if (active && st) {
                pushBootSyncedTokenRef.current = cleanToken;
              }
              return st;
            });
          }
          return null;
        })
        .then(() => {
          if (active) void triggerFollowedRoomAutoCacheSync('boot');
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [pocketToken, realtimePushEnabled]);

  return (
    <ErrorBoundary>
      <BlurTargetProvider>
        <NavigationContainer
          ref={navRef}
          theme={themed}
          onReady={() => {
            try {
              const name = navRef.getCurrentRoute()?.name;
              if (name) {
                setActiveRouteName(name);
                syncRealtimePushForegroundContext(AppState.currentState === 'active', name);
              }
            } catch {}
            void consumePendingPushNavigation().then((pending) => {
              if (pending) handlePushNavigation(pending);
            });
          }}
          onStateChange={() => {
            if (Keyboard.isVisible()) Keyboard.dismiss();
            try {
              const name = navRef.getCurrentRoute()?.name;
              if (name && name !== getActiveRouteName()) {
                notifyTransitionStart('route', 300);
                setActiveRouteName(name);
                syncRealtimePushForegroundContext(AppState.currentState === 'active', name);
              }
            } catch {}
          }}
        >
          <>
            <BlurTargetSurface>
              {screenBackdrop?.uri ? (
                <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                  <NetworkImage
                    source={{ uri: screenBackdrop.uri }}
                    resizeMode="cover"
                    style={StyleSheet.absoluteFill}
                    fallback={false}
                    fadeDuration={0}
                  />
                  <View
                    pointerEvents="none"
                    style={[StyleSheet.absoluteFill, { backgroundColor: screenBackdrop.scrim }]}
                  />
                </View>
              ) : (
                <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                  <ImageBackground
                    source={bgSource as any}
                    resizeMode="cover"
                    fadeDuration={0}
                    style={StyleSheet.absoluteFill}
                  />
                  <View
                    pointerEvents="none"
                    style={[
                      StyleSheet.absoluteFill,
                      {
                        backgroundColor: hasBackground
                          ? bgScrim
                          : theme === 'dark'
                            ? 'rgba(0,0,0,0.18)'
                            : 'rgba(255,255,255,0.10)',
                      },
                    ]}
                  />
                </View>
              )}
              <TopEdgeScrim topScrimColors={topScrimColors} />

              <Stack.Navigator screenOptions={stackScreenOptions}>
                <Stack.Screen name="Main" component={MainTabs} />
                <Stack.Screen name="LoginScreen" component={LoginStackScreen} />
                <Stack.Screen name="RechargeScreen" component={RechargeStackScreen} />
                <Stack.Screen name="FlipScreen" component={FlipStackScreen} />
                <Stack.Screen name="ProfileScreen" component={ProfileStackScreen} />
                <Stack.Screen name="PhotosScreen" component={PhotosStackScreen} />
                <Stack.Screen name="RoomRadioScreen" component={RoomRadioStackScreen} />
                <Stack.Screen name="OpenLiveScreen" component={OpenLiveStackScreen} />
                <Stack.Screen name="OnMicScreen" component={OnMicStackScreen} />
                <Stack.Screen name="NetfaceScreen" component={NetfaceStackScreen} />
                <Stack.Screen name="PrivateMessagesScreen" component={PrivateMessagesStackScreen} />
                <Stack.Screen name="BilibiliLiveScreen" component={BilibiliLiveStackScreen} />
                <Stack.Screen name="MusicLibraryScreen" component={MusicLibraryStackScreen} />
                <Stack.Screen name="DownloadScreen" component={DownloadStackScreen} />
                <Stack.Screen name="UsagePreferences" component={UsagePreferencesStackScreen} />
                <Stack.Screen name="RealtimeNotifyScreen" component={RealtimeNotifyStackScreen} />
                <Stack.Screen name="AutoTasksScreen" component={AutoTasksStackScreen} />
                <Stack.Screen name="StorageCacheScreen" component={StorageCacheStackScreen} />
                <Stack.Screen
                  name="VoiceAsrSettingsScreen"
                  component={VoiceAsrSettingsStackScreen}
                />
                <Stack.Screen name="AboutScreen" component={AboutStackScreen} />
                <Stack.Screen name="DisclaimerScreen" component={DisclaimerStackScreen} />
                <Stack.Screen name="DatabaseScreen" component={DatabaseStackScreen} />
                <Stack.Screen name="MeleeRankScreen" component={MeleeRankStackScreen} />
                <Stack.Screen name="RoomAlbumScreen" component={RoomAlbumStackScreen} />
                <Stack.Screen name="InvoiceScreen" component={InvoiceStackScreen} />
                <Stack.Screen name="TripScheduleScreen" component={TripScheduleStackScreen} />
                <Stack.Screen name="GlobalFeedScreen" component={GlobalFeedStackScreen} />
                <Stack.Screen name="AccountCenterScreen" component={AccountCenterStackScreen} />
                <Stack.Screen
                  name="SocialRelationsScreen"
                  component={SocialRelationsStackScreen}
                />
                {ALLOW_PRESENCE_PROBE ? (
                  <Stack.Screen name="PresenceProbeScreen" component={PresenceProbeStackScreen} />
                ) : null}
              </Stack.Navigator>
              <BottomNavShield theme={theme} />
            </BlurTargetSurface>
            <TopDockHost />
            <BottomDockHost />
            <GlobalMusicOverlay />
            <AppToast />
            <MiniPlayer />
            <PipToggleBridge />
            <KeyboardBackBridge />
          </>
        </NavigationContainer>
        <AppDialogHost />
      </BlurTargetProvider>
    </ErrorBoundary>
  );
}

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
import { createNativeIosTabNavigator } from './NativeIosTabNavigator';
import { isIosNativeLiquidGlassDockSupported } from '../native/IosLiquidGlassView';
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
import { normalizeStartupTab } from '../services/settings';
import { IS_PLUS_BUILD } from '../constants/channel';
import { setPipEnabled, setPipMediaPlaying, listenPipToggle, listenPipDenied } from '../utils/pip';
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
import SettingsScreen from '../screens/SettingsScreen';
import { ALLOW_PRESENCE_PROBE } from '../constants/identityFeatures';
import AppToast from '../components/AppToast';
import ErrorBoundary from '../components/ErrorBoundary';
import { IosKeyboardDoneAccessory } from '../components/IosKeyboardDoneAccessory';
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
import { startGlobalPmUnreadSync } from '../services/pmUnreadSync';
import { startGlobalFlipUnreadSync } from '../services/flipUnread';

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

function iosStackCardInterpolator({ current, next, layouts }: StackCardInterpolationProps) {
  // iOS: 1:1 full-width finger-tracking horizontal push without animating incoming opacity,
  // so iOS 26/27 UIGlassEffect pills in ScreenHeader never drop out during Stack transitions.
  const screenW = Math.max(layouts.screen.width || 0, 320);
  const incomingTranslateX = current.progress.interpolate({
    inputRange: [0, 1],
    outputRange: [screenW, 0],
    extrapolate: 'clamp',
  });
  const translateX = next
    ? Animated.add(
        incomingTranslateX,
        next.progress.interpolate({
          inputRange: [0, 1],
          outputRange: [0, -Math.round(screenW * 0.28)],
          extrapolate: 'clamp',
        }),
      )
    : incomingTranslateX;
  const containerStyle = next
    ? {
        opacity: next.progress.interpolate({
          inputRange: [0, 0.55, 1],
          outputRange: [1, 0.12, 0],
          extrapolate: 'clamp',
        }),
      }
    : undefined;

  return {
    containerStyle,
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
  gestureEnabled: Platform.OS === 'ios',
  gestureDirection: 'horizontal' as const,
  gestureResponseDistance: 64,
  cardStyle: { backgroundColor: 'transparent' },
  cardStyleInterpolator: Platform.OS === 'ios' ? iosStackCardInterpolator : stackCardInterpolator,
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
const NativeIosTab = createNativeIosTabNavigator();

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
  disableAutoKeyboard = false,
) {
  const MemoizedScreen = React.memo(Screen) as React.ComponentType<T>;
  const autoKeyboard = Platform.OS === 'android' && _hideTabBar && !disableAutoKeyboard;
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

/**
 * 二级 Stack 页面按需加载并缓存包装组件：
 * 避免冷启动同步解析 29 个二级页面模块，同时保留静态 require 供 Hermes/Metro 打包与二次进入零开销。
 */
function makeLazyStackScreen(loader: () => React.ComponentType<any>, disableAutoKeyboard = false) {
  let cached: React.ComponentType<any> | null = null;
  return () => {
    if (!cached) {
      cached = withPageMotion(loader(), ui.motion.stackDuration, 10, true, disableAutoKeyboard);
    }
    return cached;
  };
}

const getPrivateMessagesStackScreen = makeLazyStackScreen(
  () => require('../screens/PrivateMessagesScreen').default,
  true,
);
const getLoginStackScreen = makeLazyStackScreen(() => require('../screens/LoginScreen').default);
const getRechargeStackScreen = makeLazyStackScreen(
  () => require('../screens/RechargeScreen').default,
);
const getFlipStackScreen = makeLazyStackScreen(() => require('../screens/FlipScreen').default);
const getProfileStackScreen = makeLazyStackScreen(
  () => require('../screens/ProfileScreen').default,
);
const getPhotosStackScreen = makeLazyStackScreen(() => require('../screens/PhotosScreen').default);
const getRoomRadioStackScreen = makeLazyStackScreen(
  () => require('../screens/RoomRadioScreen').default,
);
const getOpenLiveStackScreen = makeLazyStackScreen(
  () => require('../screens/OpenLiveScreen').default,
  true,
);
const getOnMicStackScreen = makeLazyStackScreen(() => require('../screens/OnMicScreen').default);
const getNetfaceStackScreen = makeLazyStackScreen(
  () => require('../screens/NetfaceScreen').default,
  true,
);
const getBilibiliLiveStackScreen = makeLazyStackScreen(
  () => require('../screens/BilibiliLiveScreen').default,
  true,
);
const getMusicLibraryStackScreen = makeLazyStackScreen(
  () => require('../screens/MusicLibraryScreen').default,
);
const getDownloadStackScreen = makeLazyStackScreen(
  () => require('../screens/DownloadScreen').default,
);
const getUsagePreferencesStackScreen = makeLazyStackScreen(
  () => require('../screens/UsagePreferencesScreen').default,
);
const getRealtimeNotifyStackScreen = makeLazyStackScreen(
  () => require('../screens/RealtimeNotifyScreen').default,
);
const getAutoTasksStackScreen = makeLazyStackScreen(
  () => require('../screens/AutoTasksScreen').default,
);
const getStorageCacheStackScreen = makeLazyStackScreen(
  () => require('../screens/StorageCacheScreen').default,
);
const getVoiceAsrSettingsStackScreen = makeLazyStackScreen(
  () => require('../screens/VoiceAsrSettingsScreen').default,
);
const getAboutStackScreen = makeLazyStackScreen(() => require('../screens/AboutScreen').default);
const getDisclaimerStackScreen = makeLazyStackScreen(
  () => require('../screens/DisclaimerScreen').default,
);
const getDatabaseStackScreen = makeLazyStackScreen(
  () => require('../screens/DatabaseScreen').default,
);
const getMeleeRankStackScreen = makeLazyStackScreen(
  () => require('../screens/MeleeRankScreen').default,
);
const getRoomAlbumStackScreen = makeLazyStackScreen(
  () => require('../screens/RoomAlbumScreen').default,
);
const getInvoiceStackScreen = makeLazyStackScreen(
  () => require('../screens/InvoiceScreen').default,
);
const getTripScheduleStackScreen = makeLazyStackScreen(
  () => require('../screens/TripScheduleScreen').default,
);
const getPresenceProbeStackScreen = makeLazyStackScreen(
  () => require('../screens/PresenceProbeEntry').default,
);
const getGlobalFeedStackScreen = makeLazyStackScreen(
  () => require('../screens/GlobalFeedScreen').default,
);
const getAccountCenterStackScreen = makeLazyStackScreen(
  () => require('../screens/AccountCenterScreen').default,
);
const getSocialRelationsStackScreen = makeLazyStackScreen(
  () => require('../screens/SocialRelationsScreen').default,
);

function MainTabBar({
  state,
  descriptors,
  navigation,
  hidden,
}: BottomTabBarProps & { hidden: boolean }) {
  const { t } = useI18n();
  const hasUpdate = useUpdateStore((s) => s.hasUpdate);
  const pmUnread = useUiStore((s) => s.pmUnread);
  const flipUnread = useUiStore((s) => s.flipUnread);
  const pmUnreadBadgeEnabled = useSettingsStore((s) => s.settings.yaya_pm_unread_badge !== false);
  const stateRef = useRef(state);
  stateRef.current = state;
  const descriptorsRef = useRef(descriptors);
  descriptorsRef.current = descriptors;

  const activeKey = state.routes[state.index]?.name || 'Home';
  const showHomeBadgeDot =
    pmUnreadBadgeEnabled && (pmUnread > 0 || flipUnread > 0) && activeKey !== 'Home';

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
          badgeDot:
            (route.name === 'Settings' && hasUpdate && !IS_PLUS_BUILD) ||
            (route.name === 'Home' && showHomeBadgeDot),
        };
      }),
    [hasUpdate, showHomeBadgeDot, state.routes, t],
  );

  const handleSelect = useCallback(
    (key: string) => {
      const curState = stateRef.current;
      const index = curState.routes.findIndex((r) => r.name === key);
      if (index < 0) return false;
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
        return true;
      }
      return !event.defaultPrevented;
    },
    [navigation],
  );

  useLayoutEffect(() => {
    setBottomDockState({ items, activeKey, onSelect: handleSelect, hidden });
  }, [items, activeKey, handleSelect, hidden]);

  useLayoutEffect(() => () => setBottomDockState(null), []);

  return null;
}

function MainTabs() {
  const hiddenByRoute = useUiStore((state) => state.tabBarHiddenByRoute);
  const mainFocused = useIsFocused();
  const initialStartupTab = useRef(
    normalizeStartupTab(useSettingsStore.getState().settings.yaya_startup_tab),
  ).current;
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
  if (isIosNativeLiquidGlassDockSupported) {
    return (
      <NativeIosTab.Navigator initialRouteName={initialStartupTab}>
        <NativeIosTab.Screen
          name="Home"
          component={HomeTabScreen}
          options={{ tabBarLabel: '主页', sfSymbol: 'house', sfSymbolSelected: 'house.fill' }}
        />
        <NativeIosTab.Screen
          name="Media"
          component={MediaTabScreen}
          options={{ tabBarLabel: '直播', sfSymbol: 'video', sfSymbolSelected: 'video.fill' }}
        />
        <NativeIosTab.Screen
          name="Rooms"
          component={RoomsTabScreen}
          options={{ tabBarLabel: '房间', sfSymbol: 'person.2', sfSymbolSelected: 'person.2.fill' }}
        />
        <NativeIosTab.Screen
          name="Settings"
          component={SettingsTabScreen}
          options={{
            tabBarLabel: '设置',
            sfSymbol: 'gearshape',
            sfSymbolSelected: 'gearshape.fill',
          }}
        />
      </NativeIosTab.Navigator>
    );
  }
  return (
    <Tab.Navigator
      initialRouteName={initialStartupTab}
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
          const nextState = ps.state === 'playing' ? 'paused' : 'playing';
          ps.setState(nextState);
          setPipMediaPlaying(nextState === 'playing');
        }
      } catch {}
    });
  }, []);

  useEffect(() => {
    return listenPipDenied((reason) => {
      const msg =
        reason === 'appops'
          ? '系统未允许画中画：请到 系统设置 → 应用 → 牙牙消息 → 画中画 中开启'
          : reason === 'unsupported'
            ? '当前系统或容器不支持跨应用小窗，建议使用分屏或应用内小窗'
            : reason === 'timeout'
              ? '系统未响应画中画（如鸿蒙 NEXT 卓易通等容器可能限制跨应用小窗），建议使用分屏或应用内小窗'
              : reason === 'netface'
                ? '通话期间暂不支持进入系统画中画'
                : '系统未能进入小窗，可使用分屏或应用内小窗重试';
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
  const settingsHydrated = useSettingsStore((state) => state.hydrated);
  const realtimePushEnabled = useSettingsStore((state) =>
    Boolean(state.settings.yaya_realtime_push_enabled),
  );
  const [navReady, setNavReady] = useState(false);
  const startupTabAppliedRef = useRef(false);
  const userNavigatedRef = useRef(false);
  const memberBootRef = useRef<Promise<void> | null>(null);
  const pushBootSyncedTokenRef = useRef('');
  const lastPocketTokenRef = useRef<string | undefined>(undefined);

  const handlePushNavigation = useCallback(
    (payload: PushNavigationPayload | null) => {
      if (!payload || !navRef.isReady()) return;
      userNavigatedRef.current = true;
      startupTabAppliedRef.current = true;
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
    const offPmUnread = startGlobalPmUnreadSync();
    const offFlipUnread = startGlobalFlipUnreadSync();
    return () => {
      offPmUnread();
      offFlipUnread();
    };
  }, []);

  useEffect(() => {
    const offAutoCache = startFollowedRoomAutoCache();
    const offNav = onPushNavigate((payload) => {
      void consumePendingPushNavigation();
      handlePushNavigation(payload);
    });
    const appSub = AppState.addEventListener('change', (state) => {
      let currentRoute = '';
      try {
        currentRoute = navRef.isReady() ? navRef.getCurrentRoute()?.name || '' : '';
      } catch {}
      const routeName = currentRoute || getActiveRouteName() || '';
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
  }, [handlePushNavigation, navRef]);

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
    if (!navReady || !settingsHydrated || startupTabAppliedRef.current) return;
    startupTabAppliedRef.current = true;
    if (userNavigatedRef.current) return;
    const targetTab = normalizeStartupTab(useSettingsStore.getState().settings.yaya_startup_tab);
    if (targetTab === 'Home') return;
    try {
      if (!navRef.isReady()) return;
      const curName = navRef.getCurrentRoute()?.name;
      if (curName && curName !== 'Home') return;
      (navRef as any).navigate('Main', { screen: targetTab });
    } catch {}
  }, [navReady, navRef, settingsHydrated]);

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
            setNavReady(true);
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
              if (name && name !== 'Home' && !startupTabAppliedRef.current) {
                userNavigatedRef.current = true;
              }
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
                <Stack.Screen name="LoginScreen" getComponent={getLoginStackScreen} />
                <Stack.Screen name="RechargeScreen" getComponent={getRechargeStackScreen} />
                <Stack.Screen name="FlipScreen" getComponent={getFlipStackScreen} />
                <Stack.Screen name="ProfileScreen" getComponent={getProfileStackScreen} />
                <Stack.Screen name="PhotosScreen" getComponent={getPhotosStackScreen} />
                <Stack.Screen name="RoomRadioScreen" getComponent={getRoomRadioStackScreen} />
                <Stack.Screen name="OpenLiveScreen" getComponent={getOpenLiveStackScreen} />
                <Stack.Screen name="OnMicScreen" getComponent={getOnMicStackScreen} />
                <Stack.Screen name="NetfaceScreen" getComponent={getNetfaceStackScreen} />
                <Stack.Screen
                  name="PrivateMessagesScreen"
                  getComponent={getPrivateMessagesStackScreen}
                />
                <Stack.Screen name="BilibiliLiveScreen" getComponent={getBilibiliLiveStackScreen} />
                <Stack.Screen name="MusicLibraryScreen" getComponent={getMusicLibraryStackScreen} />
                <Stack.Screen name="DownloadScreen" getComponent={getDownloadStackScreen} />
                <Stack.Screen
                  name="UsagePreferences"
                  getComponent={getUsagePreferencesStackScreen}
                />
                <Stack.Screen
                  name="RealtimeNotifyScreen"
                  getComponent={getRealtimeNotifyStackScreen}
                />
                <Stack.Screen name="AutoTasksScreen" getComponent={getAutoTasksStackScreen} />
                <Stack.Screen name="StorageCacheScreen" getComponent={getStorageCacheStackScreen} />
                <Stack.Screen
                  name="VoiceAsrSettingsScreen"
                  getComponent={getVoiceAsrSettingsStackScreen}
                />
                <Stack.Screen name="AboutScreen" getComponent={getAboutStackScreen} />
                <Stack.Screen name="DisclaimerScreen" getComponent={getDisclaimerStackScreen} />
                <Stack.Screen name="DatabaseScreen" getComponent={getDatabaseStackScreen} />
                <Stack.Screen name="MeleeRankScreen" getComponent={getMeleeRankStackScreen} />
                <Stack.Screen name="RoomAlbumScreen" getComponent={getRoomAlbumStackScreen} />
                <Stack.Screen name="InvoiceScreen" getComponent={getInvoiceStackScreen} />
                <Stack.Screen name="TripScheduleScreen" getComponent={getTripScheduleStackScreen} />
                <Stack.Screen name="GlobalFeedScreen" getComponent={getGlobalFeedStackScreen} />
                <Stack.Screen
                  name="AccountCenterScreen"
                  getComponent={getAccountCenterStackScreen}
                />
                <Stack.Screen
                  name="SocialRelationsScreen"
                  getComponent={getSocialRelationsStackScreen}
                />
                {ALLOW_PRESENCE_PROBE ? (
                  <Stack.Screen
                    name="PresenceProbeScreen"
                    getComponent={getPresenceProbeStackScreen}
                  />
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
            <IosKeyboardDoneAccessory />
          </>
        </NavigationContainer>
        <AppDialogHost />
      </BlurTargetProvider>
    </ErrorBoundary>
  );
}

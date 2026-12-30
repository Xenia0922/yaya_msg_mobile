import React, { startTransition, useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { StyleSheet, type NativeSyntheticEvent } from 'react-native';
import {
  createNavigatorFactory,
  TabActions,
  TabRouter,
  useIsFocused,
  useNavigationBuilder,
  type DefaultNavigatorOptions,
  type ParamListBase,
  type TabActionHelpers,
  type TabNavigationState,
  type TabRouterOptions,
} from '@react-navigation/native';
import { Tabs, type NativeFocusChangeEvent } from 'react-native-screens';
import { setBottomDockState } from '../components/DockPortal';
import { IS_PLUS_BUILD } from '../constants/channel';
import { useI18n } from '../i18n';
import { notifyTransitionStart } from '../services/perfScheduler';
import { useSettingsStore, useUiStore, useUpdateStore } from '../store';
import { usePalette } from '../theme';
import { shouldHideTabBar } from './tabBarVisibility';

export interface NativeIosTabOptions {
  tabBarLabel?: string;
  sfSymbol?: string;
  sfSymbolSelected?: string;
}

type NativeIosTabEventMap = {
  tabPress: { data: undefined; canPreventDefault: true };
};

type NativeIosTabNavigatorProps = DefaultNavigatorOptions<
  ParamListBase,
  string | undefined,
  TabNavigationState<ParamListBase>,
  NativeIosTabOptions,
  NativeIosTabEventMap,
  unknown
> &
  TabRouterOptions;

const DEFAULT_SF_SYMBOLS: Record<string, { icon: string; selected: string; label: string }> = {
  Home: { icon: 'house', selected: 'house.fill', label: '主页' },
  Media: { icon: 'video', selected: 'video.fill', label: '直播' },
  Rooms: { icon: 'person.2', selected: 'person.2.fill', label: '房间' },
  Settings: { icon: 'gearshape', selected: 'gearshape.fill', label: '设置' },
};

const EMPTY_ITEMS: never[] = [];

function NativeIosTabNavigatorImpl({
  id,
  initialRouteName,
  children,
  screenOptions,
  backBehavior,
}: NativeIosTabNavigatorProps) {
  const { state, descriptors, navigation, NavigationContent } = useNavigationBuilder<
    TabNavigationState<ParamListBase>,
    TabRouterOptions,
    TabActionHelpers<ParamListBase>,
    NativeIosTabOptions,
    NativeIosTabEventMap
  >(TabRouter, {
    id,
    initialRouteName,
    children,
    screenOptions,
    backBehavior,
  });

  const { t } = useI18n();
  const palette = usePalette();
  const theme = palette.name;
  const hasUpdate = useUpdateStore((s) => s.hasUpdate);
  const pmUnread = useUiStore((s) => s.pmUnread);
  const flipUnread = useUiStore((s) => s.flipUnread);
  const pmUnreadBadgeEnabled = useSettingsStore((s) => s.settings.yaya_pm_unread_badge !== false);
  const hiddenByRoute = useUiStore((s) => s.tabBarHiddenByRoute);
  const mainFocused = useIsFocused();

  const stateRef = useRef(state);
  stateRef.current = state;

  const activeRouteName = state.routes[state.index]?.name || 'Home';
  const showHomeUnreadBadge =
    pmUnreadBadgeEnabled && (pmUnread > 0 || flipUnread > 0) && activeRouteName !== 'Home';
  const hidden = shouldHideTabBar(activeRouteName, mainFocused, hiddenByRoute);

  const handleSelectByName = useCallback(
    (name: string) => {
      const curState = stateRef.current;
      const index = curState.routes.findIndex((r) => r.name === name);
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
          navigation.dispatch({
            ...TabActions.jumpTo(route.name),
            target: curState.key,
          });
        });
      }
    },
    [navigation],
  );

  const handleNativeFocusChange = useCallback(
    (event: NativeSyntheticEvent<NativeFocusChangeEvent>) => {
      const targetTabKey = event.nativeEvent?.tabKey;
      if (!targetTabKey) return;
      handleSelectByName(targetTabKey);
    },
    [handleSelectByName],
  );

  // Keep DockPortal visibility state synced (with nativeIosDock=true so JS AppTabBar stays hidden
  // while GlobalMusicOverlay / MiniPlayerBar still knows the exact dock height & visibility).
  useLayoutEffect(() => {
    setBottomDockState({
      items: EMPTY_ITEMS,
      activeKey: activeRouteName,
      onSelect: handleSelectByName,
      hidden,
      nativeIosDock: true,
    });
  }, [activeRouteName, handleSelectByName, hidden]);

  useLayoutEffect(() => () => setBottomDockState(null), []);

  const nativeContainerStyle = useMemo(() => ({ backgroundColor: 'transparent' as const }), []);
  const screenStyle = useMemo(() => styles.transparentScreen, []);
  const scrollEdgeEffects = useMemo(
    () => ({ bottom: 'soft' as const, top: 'hidden' as const }),
    [],
  );
  const specialEffects = useMemo(
    () => ({ repeatedTabSelection: { popToRoot: false, scrollToTop: true } }),
    [],
  );

  return (
    <NavigationContent>
      <Tabs.Host
        experimentalControlNavigationStateInJS
        tabBarHidden={hidden}
        tabBarTintColor={palette.tint}
        tabBarMinimizeBehavior="never"
        tabBarControllerMode="tabBar"
        nativeContainerStyle={nativeContainerStyle}
        onNativeFocusChange={handleNativeFocusChange}
      >
        {state.routes.map((route, index) => {
          const descriptor = descriptors[route.key];
          const opts = descriptor.options || {};
          const defaults = DEFAULT_SF_SYMBOLS[route.name] || {
            icon: 'circle',
            selected: 'circle.fill',
            label: route.name,
          };
          const title = t(opts.tabBarLabel || defaults.label);
          const sfIcon = opts.sfSymbol || defaults.icon;
          const sfSelected = opts.sfSymbolSelected || defaults.selected;
          const showUpdateBadge = route.name === 'Settings' && hasUpdate && !IS_PLUS_BUILD;
          const showBadge = showUpdateBadge || (route.name === 'Home' && showHomeUnreadBadge);

          return (
            <Tabs.Screen
              key={route.key}
              tabKey={route.name}
              isFocused={state.index === index}
              title={title}
              icon={{ ios: { type: 'sfSymbol', name: sfIcon } }}
              selectedIcon={{ type: 'sfSymbol', name: sfSelected }}
              badgeValue={showBadge ? '•' : undefined}
              freezeContents={false}
              style={screenStyle}
              overrideScrollViewContentInsetAdjustmentBehavior={false}
              scrollEdgeEffects={scrollEdgeEffects}
              specialEffects={specialEffects}
              experimental_userInterfaceStyle={theme}
            >
              {descriptor.render()}
            </Tabs.Screen>
          );
        })}
      </Tabs.Host>
    </NavigationContent>
  );
}

const styles = StyleSheet.create({
  transparentScreen: {
    backgroundColor: 'transparent',
  },
});

export const createNativeIosTabNavigator = createNavigatorFactory(NativeIosTabNavigatorImpl);

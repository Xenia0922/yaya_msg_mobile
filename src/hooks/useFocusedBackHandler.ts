import { useEffect, useRef } from 'react';
import { BackHandler, Keyboard } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { useMusicPlayerStore } from '../store/musicPlayerStore';

export function useFocusedBackHandler(
  handler: () => boolean,
  options?: { dismissKeyboardFirst?: boolean },
) {
  const isFocused = useIsFocused();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const dismissKbRef = useRef(options?.dismissKeyboardFirst ?? true);
  dismissKbRef.current = options?.dismissKeyboardFirst ?? true;

  useEffect(() => {
    if (!isFocused) return undefined;
    let active = true;
    let sub: ReturnType<typeof BackHandler.addEventListener> | null = null;
    // 延后到下一个宏任务注册，确保即使首帧获焦也晚于 NavigationContainer 根级 BackHandler
    const timer = setTimeout(() => {
      if (!active) return;
      sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (useMusicPlayerStore.getState().fullScreenOpen) {
          return false;
        }
        if (dismissKbRef.current && Keyboard.isVisible()) {
          Keyboard.dismiss();
          return true;
        }
        return handlerRef.current();
      });
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
      sub?.remove();
    };
  }, [isFocused]);
}

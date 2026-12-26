import { useEffect } from 'react';
import { Platform } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { StackNavigationProp } from '@react-navigation/stack';
import type { RootStackParamList } from '../navigation/types';

export function useIosSwipeBackGuard(blocked: boolean): void {
  const navigation = useNavigation<StackNavigationProp<RootStackParamList>>();

  useEffect(() => {
    if (Platform.OS !== 'ios') return undefined;
    navigation.setOptions({ gestureEnabled: !blocked });
    return () => {
      navigation.setOptions({ gestureEnabled: true });
    };
  }, [blocked, navigation]);
}

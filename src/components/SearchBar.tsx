import React, { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Keyboard,
  StyleSheet,
  TextInput,
  type ReturnKeyTypeOptions,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { GlassSurface } from './GlassSurface';
import { ScalePressable } from './Motion';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { isOfficialIosLiquidGlassSupported } from '../native/IosLiquidGlassView';
import { fontFamily, usePalette } from '../theme';
import { useI18n } from '../i18n';

export function SearchBar({
  value,
  onChangeText,
  placeholder,
  right,
  style,
  autoFocus,
  autoCorrect = false,
  returnKeyType = 'search',
  onSubmitEditing,
  onClear,
}: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  right?: ReactNode;
  style?: StyleProp<ViewStyle>;
  autoFocus?: boolean;
  autoCorrect?: boolean;
  returnKeyType?: ReturnKeyTypeOptions;
  onSubmitEditing?: () => void;
  onClear?: () => void;
}) {
  const palette = usePalette();
  const { reduceTransparency } = useAccessibilityPrefs();
  const useNativeGlass = isOfficialIosLiquidGlassSupported && !reduceTransparency;
  const { t } = useI18n();
  const inputRef = useRef<TextInput>(null);
  const focusedRef = useRef(false);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    const ref = inputRef;
    return () => {
      if (focusedRef.current) {
        focusedRef.current = false;
        ref.current?.blur();
        Keyboard.dismiss();
      }
    };
  }, []);
  return (
    <GlassSurface
      radius={22}
      role={useNativeGlass ? 'bar' : 'chip'}
      glassStyle={useNativeGlass ? 'regular' : undefined}
      frostedOnly={!useNativeGlass}
      interactive={useNativeGlass}
      style={[
        styles.bar,
        useNativeGlass
          ? focused
            ? { borderColor: palette.tintBorder, borderWidth: 1 }
            : { borderWidth: 0 }
          : { borderColor: focused ? palette.tintBorder : palette.hairline },
        style,
      ]}
    >
      <MaterialCommunityIcons
        name="magnify"
        size={19}
        color={focused ? palette.tint : palette.labelTertiary}
      />
      <TextInput
        ref={inputRef}
        value={value}
        onChangeText={onChangeText}
        onFocus={() => {
          focusedRef.current = true;
          setFocused(true);
        }}
        onBlur={() => {
          focusedRef.current = false;
          setFocused(false);
        }}
        placeholder={placeholder}
        placeholderTextColor={palette.labelTertiary}
        style={[styles.input, { color: palette.label }]}
        autoFocus={autoFocus}
        autoCorrect={autoCorrect}
        returnKeyType={returnKeyType}
        onSubmitEditing={() => {
          inputRef.current?.blur();
          Keyboard.dismiss();
          onSubmitEditing?.();
        }}
        accessibilityRole="search"
        accessibilityLabel={placeholder}
      />
      {value ? (
        <ScalePressable
          onPress={() => {
            onChangeText('');
            inputRef.current?.blur();
            Keyboard.dismiss();
            onClear?.();
          }}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          pressedScale={0.9}
          activeOpacity={0.6}
          accessibilityRole="button"
          accessibilityLabel={t('清除')}
        >
          <MaterialCommunityIcons name="close-circle" size={18} color={palette.labelTertiary} />
        </ScalePressable>
      ) : null}
      {right ?? null}
    </GlassSurface>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 14,
    borderCurve: 'continuous',
  },
  input: {
    flex: 1,
    fontSize: 15,
    fontFamily: fontFamily.system,
    padding: 0,
    minHeight: 44,
    textAlignVertical: 'center',
    includeFontPadding: false,
  },
});

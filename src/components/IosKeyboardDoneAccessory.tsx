import React from 'react';
import {
  InputAccessoryView,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useI18n } from '../i18n';
import { fontFamily, usePalette } from '../theme';
import { hapticSelection } from '../utils/haptics';

export const IOS_KB_DONE_ID = 'yaya_ios_kb_done';
export const IOS_MODAL_KB_DONE_ID = 'yaya_ios_modal_kb_done';

export interface IosKeyboardDoneAccessoryProps {
  nativeID?: string;
}

export function IosKeyboardDoneAccessory({
  nativeID = IOS_KB_DONE_ID,
}: IosKeyboardDoneAccessoryProps) {
  const palette = usePalette();
  const { t } = useI18n();

  if (Platform.OS !== 'ios') return null;

  return (
    <InputAccessoryView nativeID={nativeID}>
      <View
        style={[
          styles.toolbar,
          {
            backgroundColor: palette.surfaceElevated,
            borderTopColor: palette.separator,
          },
        ]}
      >
        <Pressable
          onPress={() => {
            hapticSelection();
            Keyboard.dismiss();
          }}
          hitSlop={{ top: 6, bottom: 6, left: 10, right: 6 }}
          style={({ pressed }) => [styles.doneBtn, pressed ? styles.doneBtnPressed : null]}
          accessibilityRole="button"
          accessibilityLabel={t('完成')}
        >
          <Text style={[styles.doneText, { color: palette.tint }]}>{t('完成')}</Text>
        </Pressable>
      </View>
    </InputAccessoryView>
  );
}

const styles = StyleSheet.create({
  toolbar: {
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingHorizontal: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  doneBtn: {
    paddingHorizontal: 6,
    paddingVertical: 6,
  },
  doneBtnPressed: {
    opacity: 0.55,
  },
  doneText: {
    fontSize: 16,
    fontWeight: '600',
    fontFamily: fontFamily.system,
  },
});

export default IosKeyboardDoneAccessory;

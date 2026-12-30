import { Platform, TextStyle } from 'react-native';

const systemFamily = Platform.select({
  ios: 'System',
  android: 'GoogleSansFlex',
  default: 'System',
});
const roundedFamily = Platform.select({
  ios: 'System',
  android: 'GoogleSansFlex',
  default: 'System',
});

export const fontFamily = {
  system: systemFamily,
  rounded: roundedFamily,
};

const isAndroid = Platform.OS === 'android';
const boldWeight: TextStyle['fontWeight'] = '700';
const semiBoldWeight: TextStyle['fontWeight'] = '600';
const extraBoldWeight: TextStyle['fontWeight'] = isAndroid ? '700' : '800';
const baseFontProps: Pick<TextStyle, 'fontFamily' | 'includeFontPadding'> = isAndroid
  ? { fontFamily: systemFamily, includeFontPadding: false }
  : { fontFamily: systemFamily };
/**
 * Multi-script optical tracking:
 * iOS SF Pro defaults (e.g. -0.41) are tuned for Latin only and visibly compress CJK/Kana/Hangul.
 * Keep gentle negative tracking on iOS so Latin stays crisp while CJK/JA/KO stay airy and balanced.
 */
const ls = (iosSpacing: number) => (isAndroid ? 0 : iosSpacing);

export function getLanguageTrackingStyle(lang: string): Pick<TextStyle, 'letterSpacing'> {
  if (isAndroid) return { letterSpacing: 0 };
  if (lang === 'en') return { letterSpacing: -0.16 };
  if (lang === 'ko') return { letterSpacing: -0.1 };
  return { letterSpacing: 0 };
}

export const typography = {
  largeTitle: {
    fontSize: 34,
    lineHeight: 42,
    fontWeight: boldWeight,
    letterSpacing: ls(0.24),
    ...baseFontProps,
  },
  title1: {
    fontSize: 28,
    lineHeight: 35,
    fontWeight: boldWeight,
    letterSpacing: ls(0.2),
    ...baseFontProps,
  },
  title2: {
    fontSize: 22,
    lineHeight: 29,
    fontWeight: boldWeight,
    letterSpacing: ls(0.18),
    ...baseFontProps,
  },
  title3: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: semiBoldWeight,
    letterSpacing: ls(0.16),
    ...baseFontProps,
  },
  headline: {
    fontSize: 17,
    lineHeight: 23,
    fontWeight: semiBoldWeight,
    letterSpacing: ls(-0.16),
    ...baseFontProps,
  },
  body: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: '400' as TextStyle['fontWeight'],
    letterSpacing: ls(-0.14),
    ...baseFontProps,
  },
  callout: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '400' as TextStyle['fontWeight'],
    letterSpacing: ls(-0.12),
    ...baseFontProps,
  },
  subhead: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: '400' as TextStyle['fontWeight'],
    letterSpacing: ls(-0.08),
    ...baseFontProps,
  },
  footnote: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '400' as TextStyle['fontWeight'],
    letterSpacing: ls(-0.04),
    ...baseFontProps,
  },
  caption1: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '400' as TextStyle['fontWeight'],
    letterSpacing: 0,
    ...baseFontProps,
  },
  caption2: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '400' as TextStyle['fontWeight'],
    letterSpacing: ls(0.04),
    ...baseFontProps,
  },

  pageTitle: {
    fontSize: 24,
    lineHeight: 31,
    fontWeight: extraBoldWeight,
    letterSpacing: ls(-0.15),
    ...baseFontProps,
  },

  sectionTitle: {
    fontSize: 17,
    lineHeight: 23,
    fontWeight: extraBoldWeight,
    letterSpacing: ls(-0.1),
    ...baseFontProps,
  },
} as const;

export type TypographyToken = keyof typeof typography;

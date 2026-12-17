import { Linking, NativeModules, Platform } from 'react-native';

interface YayaSafariNative {
  openUrl?: (url: string, tintColorHex: string) => Promise<boolean>;
}

const HTTP_URL_RE = /^https?:\/\//i;

export async function openExternalUrl(url: string, tintColorHex = '#FF5E99'): Promise<void> {
  const target = String(url || '').trim();
  if (!target) return;

  if (Platform.OS === 'ios' && HTTP_URL_RE.test(target)) {
    const safari = (NativeModules as { YayaSafari?: YayaSafariNative })?.YayaSafari;
    if (typeof safari?.openUrl === 'function') {
      try {
        await safari.openUrl(target, tintColorHex);
        return;
      } catch {
        // Fallback to Linking when SFSafariViewController is unavailable
      }
    }
  }

  await Linking.openURL(target);
}

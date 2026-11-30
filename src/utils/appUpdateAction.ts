import { Linking } from 'react-native';
import { isApkUpdaterAvailable } from '../native/ApkUpdater';
import { useUpdateStore } from '../store';

export async function runManualUpdateCheck(handlers: {
  onOpenInstaller: () => void;
  onAlreadyLatest: () => void;
  onError: () => void;
}): Promise<void> {
  const { hasUpdate, latestUrl, checkUpdate } = useUpdateStore.getState();
  if (hasUpdate && latestUrl) {
    if (isApkUpdaterAvailable) handlers.onOpenInstaller();
    else Linking.openURL(latestUrl).catch(() => {});
    return;
  }
  try {
    const has = await checkUpdate(true);
    const next = useUpdateStore.getState();
    if (has && next.hasUpdate && next.latestUrl) {
      if (isApkUpdaterAvailable) handlers.onOpenInstaller();
      else Linking.openURL(next.latestUrl).catch(() => {});
    } else if (next.checkStatus === 'error') {
      handlers.onError();
    } else {
      handlers.onAlreadyLatest();
    }
  } catch {
    handlers.onError();
  }
}

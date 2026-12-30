import { useSettingsStore, useUiStore } from '../store';
import { stopPushServiceAndClear } from '../native/PushNotify';
import { normalizePocketToken } from '../utils/pocketToken';
import { useMusicPlayerStore } from '../store/musicPlayerStore';
import { useOnMicStore } from '../store/onMicStore';
import { clearUserProfileCache } from '../components/UserProfileSheet';
import { clearPocketAccountSummaryCache } from '../hooks/usePocketAccountSummary';
import { clearAccountCenterCache } from '../screens/AccountCenterScreen';
import { clearSocialRelationsCache } from '../screens/SocialRelationsScreen';
import { stopAllAudio } from './audioFocus';
import { resetFlipUnreadState } from './flipUnread';
import { clearGlobalFeedRoomCacheQueue } from './globalFeedRoomCacher';
import { clearLiveDecorationsCache } from './liveDecorations';
import { MusicEngine } from './musicPlayer';
import { resetPmUnreadSyncState } from './pmUnreadSync';
import { resetNimSession } from './pocketNim/session';
import { resetSharedPocketData } from './pocketSharedData';
import { clearQChatDeletedMessageIds } from './qchatRoomCache';
import { resetRealtimePushFlipSnapshot, syncRealtimePushService } from './realtimePush';
import { clearRoomBubblesCache } from './roomBubbles';
import { saveSettings } from './settings';

export function resetAccountSession(reason: string, opts?: { stopMusic?: boolean }): void {
  if (opts?.stopMusic) {
    try {
      MusicEngine.stop();
      const music = useMusicPlayerStore.getState();
      if (music.playbackState !== 'idle') music.setPlaybackState('idle');
    } catch {}
  }
  try {
    stopAllAudio(reason);
  } catch {}
  try {
    useUiStore.getState().setPmUnread(0);
  } catch {}
  try {
    useUiStore.getState().setFlipUnread(0);
  } catch {}
  try {
    resetPmUnreadSyncState();
  } catch {}
  try {
    resetFlipUnreadState();
  } catch {}
  try {
    useOnMicStore.getState().clear();
  } catch {}
  try {
    resetSharedPocketData();
  } catch {}
  try {
    clearPocketAccountSummaryCache();
  } catch {}
  try {
    clearRoomBubblesCache();
  } catch {}
  try {
    clearLiveDecorationsCache();
  } catch {}
  try {
    clearUserProfileCache();
  } catch {}
  try {
    clearAccountCenterCache();
  } catch {}
  try {
    clearSocialRelationsCache();
  } catch {}
  try {
    clearGlobalFeedRoomCacheQueue();
  } catch {}
  try {
    clearQChatDeletedMessageIds();
  } catch {}
  try {
    resetRealtimePushFlipSnapshot();
  } catch {}
  try {
    if (!normalizePocketToken(useSettingsStore.getState().settings.p48Token)) {
      void stopPushServiceAndClear();
    }
  } catch {}
  try {
    void syncRealtimePushService({ forceLoadCreds: true });
  } catch {}
  try {
    resetNimSession(reason);
  } catch {}
}

export async function logoutPocketAccount(reason = '退出登录'): Promise<void> {
  useSettingsStore.getState().setSettings({ p48Token: '', p48DeviceId: '' });
  resetAccountSession(reason, { stopMusic: false });
  await saveSettings({ p48Token: '', p48DeviceId: '' });
}

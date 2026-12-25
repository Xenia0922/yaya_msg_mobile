import { NavigatorScreenParams } from '@react-navigation/native';
import type { Member } from '../types';

export type RootStackParamList = {
  Main: NavigatorScreenParams<TabParamList>;
  LoginScreen: undefined;
  RechargeScreen: undefined;
  FlipScreen: { mode?: 'view' | 'send' } | undefined;

  ProfileScreen:
    | {
        memberId?: string;
        memberUserId?: string;
        memberName?: string;
        memberAvatar?: string;
        member?: Member;
        nonce?: number;
      }
    | undefined;
  PhotosScreen: undefined;
  RoomRadioScreen:
    { member?: Member; initialMode?: 'big' | 'small'; streamUrl?: string } | undefined;
  OpenLiveScreen: undefined;
  OnMicScreen: undefined;
  NetfaceScreen: { ticketId?: string } | undefined;
  PrivateMessagesScreen: { targetUserId?: string; targetName?: string; nonce?: number } | undefined;
  BilibiliLiveScreen: { roomId?: string; roomName?: string } | undefined;
  MusicLibraryScreen: undefined;
  DownloadScreen: { playDownloadId?: string; playNonce?: number } | undefined;
  UsagePreferences: undefined;
  RealtimeNotifyScreen: undefined;
  AutoTasksScreen: undefined;
  StorageCacheScreen: undefined;
  VoiceAsrSettingsScreen: undefined;
  AboutScreen: undefined;
  DisclaimerScreen: undefined;
  DatabaseScreen: undefined;
  MeleeRankScreen: undefined;
  RoomAlbumScreen:
    | {
        member?: Member;
        initialMode?: 'big' | 'small';
        lockedMember?: boolean;
      }
    | undefined;
  InvoiceScreen: undefined;
  TripScheduleScreen: undefined;
  PresenceProbeScreen: undefined;
  GlobalFeedScreen: undefined;
  AccountCenterScreen: undefined;
  SocialRelationsScreen: { initialTab?: 'following' | 'followers' } | undefined;
};

export type TabParamList = {
  Home: undefined;
  Media:
    | {
        mode?: 'live' | 'vod';
        playLiveId?: string;
        playTitle?: string;
        playCover?: string;
        playUrl?: string;
        playItem?: any;
        playNonce?: number;
        fromRoom?: boolean;
        playPosition?: number;
      }
    | undefined;
  Rooms:
    | {
        openMemberId?: string;
        openChannelId?: string;
        openServerId?: string;
        openMsgId?: string;
        openMsgTime?: number;
        openNonce?: number;
        returnToGlobalFeed?: boolean;
      }
    | undefined;
  Settings: undefined;
};

import { NavigatorScreenParams } from '@react-navigation/native';
import type { Member } from '../types';

export type RootStackParamList = {
  Main: NavigatorScreenParams<TabParamList>;
  MessagesScreen: undefined;
  LoginScreen: undefined;
  RechargeScreen: undefined;
  FetchScreen: undefined;
  FlipScreen: { mode?: 'view' | 'send' } | undefined;

  ProfileScreen: { memberId?: string; member?: Member; nonce?: number } | undefined;
  PhotosScreen: undefined;
  RoomRadioScreen:
    { member?: Member; initialMode?: 'big' | 'small'; streamUrl?: string } | undefined;
  OpenLiveScreen: undefined;
  OnMicScreen: undefined;
  NetfaceScreen: { ticketId?: string } | undefined;
  PrivateMessagesScreen: { targetUserId?: string; targetName?: string } | undefined;
  BilibiliLiveScreen: { roomId?: string; roomName?: string } | undefined;
  VideoLibraryScreen: undefined;
  MusicLibraryScreen: undefined;
  AudioProgramsScreen: undefined;
  DownloadScreen: undefined;
  UsagePreferences: undefined;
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
  MemberDynamicScreen: undefined;
  InvoiceScreen: undefined;
  TripScheduleScreen: undefined;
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
        playNonce?: number;
        fromRoom?: boolean;
        playPosition?: number;
      }
    | undefined;
  Rooms: undefined;
  Settings: undefined;
};

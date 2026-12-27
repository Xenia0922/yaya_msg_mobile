#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>
#import <React/RCTViewManager.h>

@interface RCT_EXTERN_MODULE(OnMicRecorder, RCTEventEmitter)
RCT_EXTERN_METHOD(startRecording:(NSDictionary *)params
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(stopRecording:(NSString *)reason
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(updateStreamUrl:(NSString *)sid
                  newUrl:(NSString *)newUrl)
RCT_EXTERN_METHOD(getState:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(recoverOrphanedRecordings:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end

@interface RCT_EXTERN_MODULE(PocketGiftEffect, NSObject)
RCT_EXTERN_METHOD(playEffect:(NSDictionary *)options
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(clearQueue:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end

@interface RCT_EXTERN_REMAP_MODULE(YayaLiquidGlassView, YayaLiquidGlassViewManager, RCTViewManager)
RCT_EXPORT_VIEW_PROPERTY(cornerRadius, CGFloat)
RCT_EXPORT_VIEW_PROPERTY(glassStyle, NSString)
RCT_EXPORT_VIEW_PROPERTY(interactive, BOOL)
RCT_EXPORT_VIEW_PROPERTY(isDark, BOOL)
RCT_EXPORT_VIEW_PROPERTY(tintColorHex, NSString)
@end

@interface RCT_EXTERN_REMAP_MODULE(YayaAirPlayPickerView, YayaAirPlayPickerViewManager, RCTViewManager)
RCT_EXPORT_VIEW_PROPERTY(tintColorHex, NSString)
RCT_EXPORT_VIEW_PROPERTY(activeTintColorHex, NSString)
RCT_EXPORT_VIEW_PROPERTY(prioritizesVideoDevices, BOOL)
@end

@interface RCT_EXTERN_MODULE(YayaPlayerControl, NSObject)
RCT_EXTERN_METHOD(getBrightness:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(setBrightness:(double)value)
RCT_EXTERN_METHOD(getSystemVolume:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(setSystemVolume:(double)value)
RCT_EXTERN_METHOD(setKeepScreenAwake:(BOOL)enabled)
@end

@interface RCT_EXTERN_MODULE(YayaHaptics, NSObject)
RCT_EXTERN_METHOD(impact:(NSString *)style)
RCT_EXTERN_METHOD(selection)
RCT_EXTERN_METHOD(notification:(NSString *)kind)
RCT_EXTERN_METHOD(getRuntimeEnv:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end

@interface RCT_EXTERN_MODULE(YayaSafari, NSObject)
RCT_EXTERN_METHOD(openUrl:(NSString *)urlString
                  tintColorHex:(NSString *)tintColorHex
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end

@interface RCT_EXTERN_MODULE(BiliLoginModule, NSObject)
RCT_EXTERN_METHOD(fetchTicket:(NSString *)crossDomainUrl
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end

@interface RCT_EXTERN_MODULE(LocalAsr, RCTEventEmitter)
RCT_EXTERN_METHOD(getDeviceAsrProfile:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(getPluginStatus:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(downloadPlugin:(NSString *)modelId
                  url:(NSString *)url
                  expectedSha256:(NSString *)expectedSha256
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(cancelPluginDownload:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(uninstallPlugin:(NSString *)modelId
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(clearPartialDownload:(NSString *)modelId
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(transcribeLocal:(NSString *)modelId
                  engineType:(NSString *)engineType
                  audioUrl:(NSString *)audioUrl
                  headers:(NSDictionary *)headers
                  options:(NSDictionary *)options
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(prepareAudioForCloud:(NSString *)audioUrl
                  headers:(NSDictionary *)headers
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(cleanupTempFile:(NSString *)filePath
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end

@interface RCT_EXTERN_MODULE(PublicDownloads, NSObject)
RCT_EXTERN_METHOD(saveToDownloads:(NSString *)localUri
                  displayName:(NSString *)displayName
                  mimeType:(NSString *)mimeType
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(openPublicDownload:(NSString *)uri
                  mimeType:(NSString *)mimeType
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(deletePublicDownload:(NSString *)uri
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end

@interface RCT_EXTERN_MODULE(HlsDownloader, RCTEventEmitter)
RCT_EXTERN_METHOD(downloadToMp4:(NSString *)taskId
                  m3u8Url:(NSString *)m3u8Url
                  outputUri:(NSString *)outputUri
                  headers:(NSDictionary *)headers
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(cancelDownload:(NSString *)taskId)
RCT_EXTERN_METHOD(pauseDownload:(NSString *)taskId)
RCT_EXTERN_METHOD(cleanupTask:(NSString *)taskId)
@end

@interface RCT_EXTERN_MODULE(SecureVault, NSObject)
RCT_EXTERN_METHOD(encrypt:(NSString *)plain
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(decrypt:(NSString *)payload
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end

@interface RCT_EXTERN_MODULE(CalendarExport, NSObject)
RCT_EXTERN_METHOD(insertEvent:(NSString *)title
                  startMs:(double)startMs
                  endMs:(double)endMs
                  location:(NSString *)location
                  description:(NSString *)description
                  allDay:(BOOL)allDay
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end

@interface RCT_EXTERN_MODULE(LocalReminder, NSObject)
RCT_EXTERN_METHOD(setForegroundContext:(BOOL)inForeground
                  routeName:(NSString *)routeName
                  memberId:(NSString *)memberId
                  serverId:(NSString *)serverId)
RCT_EXTERN_METHOD(scheduleReminder:(NSString *)id
                  triggerAtMs:(double)triggerAtMs
                  title:(NSString *)title
                  body:(NSString *)body
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(cancelReminder:(NSString *)id
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(cancelAllReminders:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end

@interface RCT_EXTERN_MODULE(MediaProbe, NSObject)
RCT_EXTERN_METHOD(getDurationSeconds:(NSString *)urlString
                  headers:(NSDictionary *)headers
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end

@interface RCT_EXTERN_MODULE(MediaTrim, NSObject)
RCT_EXTERN_METHOD(prepareClip:(NSString *)sourceUri
                  startMs:(double)startMs
                  endMs:(double)endMs
                  displayName:(NSString *)displayName
                  headers:(NSDictionary *)headers
                  audioOnly:(BOOL)audioOnly
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(trimMp4:(NSString *)sourceUri
                  startMs:(double)startMs
                  endMs:(double)endMs
                  displayName:(NSString *)displayName
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(cancelClip)
@end

@interface RCT_EXTERN_MODULE(VideoSnapshot, NSObject)
RCT_EXTERN_METHOD(captureVideoFrame:(nonnull NSNumber *)viewTag
                  filenameHint:(NSString *)filenameHint
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(captureViewBitmap:(nonnull NSNumber *)viewTag
                  filenameHint:(NSString *)filenameHint
                  saveToGallery:(BOOL)saveToGallery
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(extractVideoThumbnail:(NSString *)videoUrl
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end

@interface RCT_EXTERN_MODULE(RadioServiceModule, RCTEventEmitter)
RCT_EXTERN_METHOD(updateMedia:(NSString *)title
                  cover:(NSString *)cover
                  isPlaying:(BOOL)isPlaying
                  position:(double)position
                  duration:(double)duration)
RCT_EXTERN_METHOD(updateMediaEx:(NSString *)title
                  cover:(NSString *)cover
                  artist:(NSString *)artist
                  album:(NSString *)album
                  isPlaying:(BOOL)isPlaying
                  position:(double)position
                  duration:(double)duration)
RCT_EXTERN_METHOD(syncPosition:(double)positionSec)
RCT_EXTERN_METHOD(setPlaybackMeta:(double)rate
                  isLive:(BOOL)isLive)
RCT_EXTERN_METHOD(setFavoriteState:(BOOL)active)
RCT_EXTERN_METHOD(updateLyric:(NSString *)text)
RCT_EXTERN_METHOD(end)
@end

@interface RCT_EXTERN_MODULE(PocketNimQChat, RCTEventEmitter)
RCT_EXTERN_METHOD(connect:(NSString *)appKey
                  account:(NSString *)account
                  token:(NSString *)token
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(subscribe:(NSString *)serverId
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(subscribeBatch:(NSArray<NSString *> *)serverIds
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(send:(NSString *)serverId
                  channelId:(NSString *)channelId
                  text:(NSString *)text
                  extJson:(NSString *)extJson
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(sendCustom:(NSString *)serverId
                  channelId:(NSString *)channelId
                  attachment:(NSString *)attachment
                  extJson:(NSString *)extJson
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(getHistoryMessages:(NSString *)serverId
                  channelId:(NSString *)channelId
                  beginTime:(double)beginTime
                  endTime:(double)endTime
                  excludeMsgId:(NSString * _Nullable)excludeMsgId
                  limit:(NSInteger)limit
                  reverse:(BOOL)reverse
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(getRTCChannelOnlineMembers:(NSString *)serverId
                  channelId:(NSString *)channelId
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(status:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(disconnect)
@end

@interface RCT_EXTERN_MODULE(PocketNimChatroom, RCTEventEmitter)
RCT_EXTERN_METHOD(connect:(NSString *)appKey
                  account:(NSString *)account
                  token:(NSString *)token
                  roomId:(NSString *)roomId
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(connectChannel:(NSString *)channelKey
                  appKey:(NSString *)appKey
                  account:(NSString *)account
                  token:(NSString *)token
                  roomId:(NSString *)roomId
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(connectChannelAuto:(NSString *)channelKey
                  appKey:(NSString *)appKey
                  account:(NSString *)account
                  token:(NSString *)token
                  roomId:(NSString *)roomId
                  autoReconnect:(BOOL)autoReconnect
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(fetchChannelHistory:(NSString *)channelKey
                  limit:(NSInteger)limit
                  anchorTime:(double)anchorTime
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(switchChannelRoom:(NSString *)channelKey
                  appKey:(NSString *)appKey
                  account:(NSString *)account
                  token:(NSString *)token
                  nextRoomId:(NSString *)nextRoomId
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(send:(NSString *)text
                  customJson:(NSString *)customJson
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(disconnect)
RCT_EXTERN_METHOD(disconnectChannel:(NSString *)channelKey)
RCT_EXTERN_METHOD(status:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(channelStatus:(NSString *)channelKey
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end

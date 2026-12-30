package com.yk1z.yayamsg.push

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.yk1z.yayamsg.nim.NimGlobalFeedHub
import com.yk1z.yayamsg.nim.NimQChatHub

class PushNotifyModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  data class PendingNav(
    val target: String,
    val memberId: String,
    val serverId: String,
    val channelId: String,
    val targetUserId: String = "",
    val targetName: String = "",
    val liveId: String = "",
    val liveTitle: String = "",
    val liveCover: String = "",
    val timestamp: Long,
  )

  companion object {
    const val EVENT_NAVIGATE = "YayaPush:navigate"
    const val EVENT_STATUS = "YayaPush:status"
    const val EVENT_GLOBAL_FEED_ITEM = "YayaPushGlobalFeedItem"

    @Volatile var activeReactContext: ReactApplicationContext? = null
    @Volatile var foregroundRoute: String = ""
    @Volatile var foregroundMemberId: String = ""
    @Volatile var foregroundOwnerId: String = ""
    @Volatile var foregroundServerId: String = ""
    @Volatile var foregroundChannelId: String = ""
    @Volatile var foregroundLiveId: String = ""
    @Volatile var foregroundLiveMemberId: String = ""
    @Volatile var appInForeground: Boolean = false
    @Volatile private var pendingNavigation: PendingNav? = null

    private fun isRoomRouteName(routeName: String): Boolean {
      val route = routeName.trim().lowercase()
      return route.contains("room") || route.contains("chat")
    }

    fun isViewingRoom(
      memberId: String,
      serverId: String,
      ownerId: String = "",
      channelId: String = "",
    ): Boolean {
      if (!appInForeground) return false
      if (!isRoomRouteName(foregroundRoute)) return false
      val fgMember = foregroundMemberId
      val fgOwner = foregroundOwnerId
      val fgServer = foregroundServerId
      val fgChannel = foregroundChannelId
      if (memberId.isNotBlank() && ((fgMember.isNotBlank() && memberId == fgMember) || (fgOwner.isNotBlank() && memberId == fgOwner))) {
        return true
      }
      if (ownerId.isNotBlank() && ((fgOwner.isNotBlank() && ownerId == fgOwner) || (fgMember.isNotBlank() && ownerId == fgMember))) {
        return true
      }
      if (serverId.isNotBlank() && fgServer.isNotBlank() && serverId == fgServer) {
        return true
      }
      if (channelId.isNotBlank() && fgChannel.isNotBlank() && channelId == fgChannel) {
        return true
      }
      return false
    }

    fun isViewingPrivateMessages(): Boolean {
      return appInForeground && foregroundRoute.trim().lowercase().contains("privatemessage")
    }

    fun isViewingLive(liveId: String, memberId: String = ""): Boolean {
      if (!appInForeground) return false
      val cleanLive = liveId.trim()
      val cleanMember = memberId.trim()
      val fgLive = foregroundLiveId
      val fgMember = foregroundLiveMemberId
      if (cleanLive.isNotEmpty() && fgLive.isNotEmpty() && cleanLive == fgLive) {
        return true
      }
      if (cleanMember.isNotEmpty() && fgMember.isNotEmpty() && cleanMember == fgMember) {
        return true
      }
      return false
    }

    fun notifyPushNavigation(
      target: String,
      memberId: String,
      serverId: String,
      channelId: String,
      targetUserId: String = "",
      targetName: String = "",
      liveId: String = "",
      liveTitle: String = "",
      liveCover: String = "",
    ) {
      val cleanTarget = target.trim()
      if (cleanTarget.isEmpty()) return
      val nav = PendingNav(
        target = cleanTarget,
        memberId = memberId.trim(),
        serverId = serverId.trim(),
        channelId = channelId.trim(),
        targetUserId = targetUserId.trim(),
        targetName = targetName.trim(),
        liveId = liveId.trim(),
        liveTitle = liveTitle.trim(),
        liveCover = liveCover.trim(),
        timestamp = System.currentTimeMillis(),
      )
      pendingNavigation = nav

      val ctx = activeReactContext ?: return
      try {
        if (!ctx.hasActiveReactInstance()) return
        ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit(EVENT_NAVIGATE, navToMap(nav))
      } catch (_: Throwable) {
      }
    }

    fun emitStatusChanged() {
      val ctx = activeReactContext ?: return
      try {
        if (!ctx.hasActiveReactInstance()) return
        val cfg = PushConfigStore.load(ctx)
        val map = buildStatusMap(ctx, cfg)
        ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit(EVENT_STATUS, map)
      } catch (_: Throwable) {
      }
    }

    fun emitGlobalFeedItem(item: GlobalFeedSpoolItem) {
      val rc = activeReactContext ?: return
      try {
        if (!rc.hasActiveReactInstance()) return
        rc.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit(EVENT_GLOBAL_FEED_ITEM, spoolItemToMap(item))
      } catch (_: Throwable) {
      }
    }

    private fun spoolItemToMap(item: GlobalFeedSpoolItem): WritableMap = Arguments.createMap().apply {
      putString("uuid", item.uuid)
      putString("serverId", item.serverId)
      putString("channelId", item.channelId)
      putString("ownerId", item.ownerId)
      putString("starName", item.starName)
      putString("msg", item.msg)
      putInt("msgType", item.msgType)
      putDouble("time", item.time.toDouble())
    }

    private fun navToMap(nav: PendingNav): WritableMap = Arguments.createMap().apply {
      putString("target", nav.target)
      putString("memberId", nav.memberId)
      putString("serverId", nav.serverId)
      putString("channelId", nav.channelId)
      putString("targetUserId", nav.targetUserId)
      putString("targetName", nav.targetName)
      putString("liveId", nav.liveId)
      putString("liveTitle", nav.liveTitle)
      putString("liveCover", nav.liveCover)
      putDouble("timestamp", nav.timestamp.toDouble())
    }

    private fun buildStatusMap(ctx: ReactApplicationContext, cfg: PushConfig): WritableMap =
      Arguments.createMap().apply {
        putBoolean("running", PushKeepAliveService.isRunning)
        putBoolean("globalFeedConnected", PushKeepAliveService.isGlobalFeedConnected)
        putString("globalFeedState", NimGlobalFeedHub.lastStatus)
        putString("globalFeedDetail", NimGlobalFeedHub.lastDetail ?: "")
        putBoolean("qchatConnected", NimQChatHub.isQChatConnected())
        putBoolean("nimConnected", NimQChatHub.isNimConnected())
        putString("qchatState", NimQChatHub.lastQChatState)
        putString("qchatDetail", NimQChatHub.lastQChatDetail ?: "")
        putString("nimState", NimQChatHub.lastNimState)
        putString("nimDetail", NimQChatHub.lastNimDetail ?: "")
        putDouble("lastFlipCheckAt", PushConfigStore.getLastFlipCheckAt(ctx).toDouble())
        putString("lastFlipError", PushConfigStore.getLastFlipError(ctx))
        putInt("pmChannelImportance", PushOemHelper.getPmChannelImportance(ctx))
        putInt("unreadPmCount", PushConfigStore.getUnreadPmCount(ctx))
        putDouble("lastPmCheckAt", PushConfigStore.getLastPmCheckAt(ctx).toDouble())
        putString("lastPmError", PushConfigStore.getLastPmError(ctx))
        putInt("liveChannelImportance", PushOemHelper.getLiveChannelImportance(ctx))
        putDouble("lastLiveCheckAt", PushConfigStore.getLastLiveCheckAt(ctx).toDouble())
        putString("lastLiveError", PushConfigStore.getLastLiveError(ctx))
        putInt("ongoingLiveCount", PushConfigStore.getOngoingLiveCount(ctx))
        putDouble("lastReviveAt", PushConfigStore.getLastReviveAt(ctx).toDouble())
        putBoolean("keepAliveGuarded", PushKeepAliveScheduler.isGuarded(ctx))
        putInt("pendingFlipCount", cfg.pendingFlipCount)
        putInt("watchedRoomCount", cfg.watchedRooms.size)
        putBoolean("enabled", cfg.enabled)
        putBoolean("stoppedByNotification", PushConfigStore.isStoppedByNotification(ctx))
      }
  }

  init {
    activeReactContext = reactContext
    PushOemHelper.ensureChannels(reactContext)
  }

  override fun getName(): String = "PushNotify"

  override fun initialize() {
    super.initialize()
    activeReactContext = reactContext
  }

  override fun invalidate() {
    if (activeReactContext === reactContext) {
      activeReactContext = null
    }
    super.invalidate()
  }

  @ReactMethod
  fun configureAndSync(configJson: String, promise: Promise) {
    try {
      val cfg = PushConfigStore.updateFromJson(reactContext, configJson)
      if (cfg.pocketToken.isBlank()) {
        PushConfigStore.clearSensitiveCredentials(reactContext)
      }
      if (cfg.enabled && PushConfigStore.hasAnyFeatureEnabled(cfg)) {
        PushConfigStore.setStoppedByNotification(reactContext, false)
        PushKeepAliveService.startOrReload(reactContext)
      } else {
        PushKeepAliveScheduler.cancelAll(reactContext)
        PushKeepAliveService.stop(reactContext, disableInConfig = false)
      }
      promise.resolve(buildStatusMap(reactContext, cfg))
    } catch (t: Throwable) {
      promise.reject("E_PUSH_CONFIG", t)
    }
  }

  @ReactMethod
  fun stopService(promise: Promise) {
    try {
      PushConfigStore.setEnabled(reactContext, false)
      PushKeepAliveScheduler.cancelAll(reactContext)
      PushKeepAliveService.stop(reactContext, disableInConfig = false)
      emitStatusChanged()
      promise.resolve(true)
    } catch (t: Throwable) {
      promise.reject("E_PUSH_STOP", t)
    }
  }

  @ReactMethod
  fun stopServiceAndClear(promise: Promise) {
    try {
      PushConfigStore.setEnabled(reactContext, false)
      PushConfigStore.clearSensitiveCredentials(reactContext)
      PushKeepAliveScheduler.cancelAll(reactContext)
      PushKeepAliveService.stop(reactContext, disableInConfig = false)
      emitStatusChanged()
      promise.resolve(true)
    } catch (t: Throwable) {
      promise.reject("E_PUSH_STOP", t)
    }
  }

  /**
   * Updates app foreground state and active route name only.
   * Room identity fields are exclusively managed by [setForegroundRoom];
   * leaving any room/chat route clears those fields to prevent stale suppression.
   */
  @ReactMethod
  fun setForegroundContext(
    inForeground: Boolean,
    routeName: String,
    @Suppress("UNUSED_PARAMETER") memberId: String,
    @Suppress("UNUSED_PARAMETER") serverId: String,
  ) {
    val cleanRoute = routeName.trim()
    appInForeground = inForeground
    foregroundRoute = cleanRoute
    if (!isRoomRouteName(cleanRoute)) {
      foregroundMemberId = ""
      foregroundOwnerId = ""
      foregroundServerId = ""
      foregroundChannelId = ""
    }
  }

  @ReactMethod
  fun setForegroundRoom(
    memberId: String,
    ownerId: String,
    serverId: String,
    channelId: String,
  ) {
    foregroundMemberId = memberId.trim()
    foregroundOwnerId = ownerId.trim()
    foregroundServerId = serverId.trim()
    foregroundChannelId = channelId.trim()
  }

  @ReactMethod
  fun setForegroundLive(liveId: String, memberId: String) {
    foregroundLiveId = liveId.trim()
    foregroundLiveMemberId = memberId.trim()
  }

  @ReactMethod
  fun setPendingFlipsState(hasPending: Boolean, pendingCount: Int) {
    PushConfigStore.setPendingFlipsState(reactContext, hasPending, pendingCount)
    PushKeepAliveService.refreshSubtitleIfRunning(reactContext)
  }

  @ReactMethod
  fun triggerFlipCheckNow(promise: Promise) {
    Thread({
      try {
        val cfg = PushConfigStore.load(reactContext)
        val result = if (cfg.flipNotifyEnabled) {
          FlipReplyPoller.poll(
            context = reactContext,
            config = cfg,
            manualTrigger = true,
            onNewAnswer = { item ->
              PushKeepAliveService.postFlipNotification(
                reactContext,
                item.questionId,
                item.memberName,
                item.previewText,
                cfg,
              )
            },
          )
        } else {
          FlipReplyPoller.PollResult(
            ok = true,
            skipped = true,
            pendingCount = cfg.pendingFlipCount,
            error = "翻牌提醒未开启",
          )
        }
        var pmChecked = false
        var unreadPmCount = PushConfigStore.getUnreadPmCount(reactContext)
        var pmError = ""
        if (cfg.pmNotifyEnabled) {
          val pmResult = PrivateMessagePoller.poll(
            context = reactContext,
            config = cfg,
            manualTrigger = true,
            onNewPm = { item ->
              PushKeepAliveService.postPmNotification(reactContext, item, cfg)
            },
          )
          pmChecked = !pmResult.skipped
          unreadPmCount = if (pmResult.ok) pmResult.unreadTotal else PushConfigStore.getUnreadPmCount(reactContext)
          pmError = pmResult.error
        }
        var liveChecked = false
        var ongoingLiveCount = PushConfigStore.getOngoingLiveCount(reactContext)
        var liveError = ""
        if (cfg.liveNotifyEnabled) {
          val liveResult = LiveStartPoller.poll(
            context = reactContext,
            config = cfg,
            manualTrigger = true,
            onNewLive = { item ->
              PushKeepAliveService.postLiveNotification(reactContext, item, cfg)
            },
          )
          liveChecked = !liveResult.skipped
          ongoingLiveCount = if (liveResult.ok) liveResult.ongoingCount else PushConfigStore.getOngoingLiveCount(reactContext)
          liveError = liveResult.error
        }
        PushKeepAliveService.refreshSubtitleIfRunning(reactContext)
        emitStatusChanged()
        promise.resolve(Arguments.createMap().apply {
          putBoolean("ok", result.ok)
          putBoolean("skipped", result.skipped)
          putDouble("checkedAt", result.checkedAt.toDouble())
          putInt("pendingCount", result.pendingCount)
          putString("error", result.error)
          putBoolean("pmChecked", pmChecked)
          putInt("unreadPmCount", unreadPmCount)
          putString("pmError", pmError)
          putBoolean("liveChecked", liveChecked)
          putInt("ongoingLiveCount", ongoingLiveCount)
          putString("liveError", liveError)
        })
      } catch (t: Throwable) {
        promise.reject("E_FLIP_CHECK", t)
      }
    }, "yaya-flip-check-now").also { it.isDaemon = true; it.start() }
  }

  @ReactMethod
  fun getStatus(promise: Promise) {
    try {
      val cfg = PushConfigStore.load(reactContext)
      promise.resolve(buildStatusMap(reactContext, cfg))
    } catch (t: Throwable) {
      promise.reject("E_PUSH_STATUS", t)
    }
  }

  @ReactMethod
  fun getDiagnostics(promise: Promise) {
    try {
      val diag = PushOemHelper.getDiagnostics(reactContext)
      val cfg = PushConfigStore.load(reactContext)
      val map = Arguments.createMap().apply {
        putString("manufacturer", diag["manufacturer"] as? String ?: "")
        putString("brandKey", diag["brandKey"] as? String ?: "generic")
        putString("brandLabel", diag["brandLabel"] as? String ?: "")
        putInt("sdkInt", diag["sdkInt"] as? Int ?: 0)
        putBoolean("notificationsEnabled", diag["notificationsEnabled"] as? Boolean ?: false)
        putBoolean("postNotificationsGranted", diag["postNotificationsGranted"] as? Boolean ?: false)
        putInt("flipChannelImportance", diag["flipChannelImportance"] as? Int ?: 0)
        putInt("roomChannelImportance", diag["roomChannelImportance"] as? Int ?: 0)
        putInt("pmChannelImportance", diag["pmChannelImportance"] as? Int ?: 0)
        putInt("liveChannelImportance", diag["liveChannelImportance"] as? Int ?: 0)
        putBoolean("ignoringBatteryOptimizations", diag["ignoringBatteryOptimizations"] as? Boolean ?: false)
        putBoolean("canScheduleExactAlarms", diag["canScheduleExactAlarms"] as? Boolean ?: true)
        putString("miuiAutostartState", diag["miuiAutostartState"] as? String ?: "unknown")
        putBoolean("hasOemAutostartEntry", diag["hasOemAutostartEntry"] as? Boolean ?: false)
        putBoolean("hasOemBatteryEntry", diag["hasOemBatteryEntry"] as? Boolean ?: false)
        putBoolean("hasOemPowerDetailEntry", diag["hasOemPowerDetailEntry"] as? Boolean ?: false)
        // Merged live status
        putBoolean("running", PushKeepAliveService.isRunning)
        putBoolean("globalFeedConnected", PushKeepAliveService.isGlobalFeedConnected)
        putString("globalFeedState", NimGlobalFeedHub.lastStatus)
        putString("globalFeedDetail", NimGlobalFeedHub.lastDetail ?: "")
        putBoolean("qchatConnected", NimQChatHub.isQChatConnected())
        putBoolean("nimConnected", NimQChatHub.isNimConnected())
        putString("qchatState", NimQChatHub.lastQChatState)
        putString("qchatDetail", NimQChatHub.lastQChatDetail ?: "")
        putString("nimState", NimQChatHub.lastNimState)
        putString("nimDetail", NimQChatHub.lastNimDetail ?: "")
        putDouble("lastFlipCheckAt", PushConfigStore.getLastFlipCheckAt(reactContext).toDouble())
        putString("lastFlipError", PushConfigStore.getLastFlipError(reactContext))
        putInt("unreadPmCount", PushConfigStore.getUnreadPmCount(reactContext))
        putDouble("lastPmCheckAt", PushConfigStore.getLastPmCheckAt(reactContext).toDouble())
        putString("lastPmError", PushConfigStore.getLastPmError(reactContext))
        putDouble("lastLiveCheckAt", PushConfigStore.getLastLiveCheckAt(reactContext).toDouble())
        putString("lastLiveError", PushConfigStore.getLastLiveError(reactContext))
        putInt("ongoingLiveCount", PushConfigStore.getOngoingLiveCount(reactContext))
        putDouble("lastReviveAt", PushConfigStore.getLastReviveAt(reactContext).toDouble())
        putBoolean("keepAliveGuarded", PushKeepAliveScheduler.isGuarded(reactContext))
        putInt("pendingFlipCount", cfg.pendingFlipCount)
        putInt("watchedRoomCount", cfg.watchedRooms.size)
        putBoolean("enabled", cfg.enabled)
        putBoolean("stoppedByNotification", PushConfigStore.isStoppedByNotification(reactContext))
      }
      promise.resolve(map)
    } catch (t: Throwable) {
      promise.reject("E_PUSH_DIAG", t)
    }
  }

  @ReactMethod
  fun openNotificationSettings(channelId: String?, promise: Promise) {
    try {
      promise.resolve(PushOemHelper.openNotificationSettings(reactContext, channelId))
    } catch (t: Throwable) {
      promise.reject("E_PUSH_SETTINGS", t)
    }
  }

  @ReactMethod
  fun openOemAutostartSettings(promise: Promise) {
    try {
      promise.resolve(PushOemHelper.openOemAutostartSettings(reactContext))
    } catch (t: Throwable) {
      promise.reject("E_PUSH_AUTOSTART", t)
    }
  }

  @ReactMethod
  fun openOemBatterySettings(promise: Promise) {
    try {
      promise.resolve(PushOemHelper.openOemBatterySettings(reactContext))
    } catch (t: Throwable) {
      promise.reject("E_PUSH_BATTERY", t)
    }
  }

  @ReactMethod
  fun openExactAlarmSettings(promise: Promise) {
    try {
      promise.resolve(PushOemHelper.openExactAlarmSettings(reactContext))
    } catch (t: Throwable) {
      promise.reject("E_PUSH_EXACT_ALARM", t)
    }
  }

  @ReactMethod
  fun openOemPowerDetailSettings(promise: Promise) {
    try {
      promise.resolve(PushOemHelper.openOemPowerDetailSettings(reactContext))
    } catch (t: Throwable) {
      promise.reject("E_PUSH_POWER_DETAIL", t)
    }
  }

  @ReactMethod
  fun sendTestNotification(promise: Promise) {
    try {
      promise.resolve(PushOemHelper.sendTestNotification(reactContext))
    } catch (t: Throwable) {
      promise.reject("E_PUSH_TEST", t)
    }
  }

  @ReactMethod
  fun drainGlobalFeedSpool(promise: Promise) {
    Thread({
      try {
        val items = PushConfigStore.drainGlobalFeedSpool(reactContext)
        val arr = Arguments.createArray()
        for (item in items) {
          arr.pushMap(spoolItemToMap(item))
        }
        promise.resolve(arr)
      } catch (t: Throwable) {
        promise.reject("E_PUSH_SPOOL_DRAIN", t)
      }
    }, "yaya-drain-spool").also { it.isDaemon = true; it.start() }
  }

  @ReactMethod
  fun setExcludeFromRecents(excluded: Boolean, promise: Promise) {
    try {
      PushConfigStore.setExcludeFromRecents(reactContext, excluded)
      android.os.Handler(android.os.Looper.getMainLooper()).post {
        val targetCtx: android.content.Context = reactContext.currentActivity ?: reactContext
        val ok = PushConfigStore.applyExcludeFromRecents(targetCtx, excluded)
        promise.resolve(ok)
      }
    } catch (t: Throwable) {
      promise.reject("E_EXCLUDE_RECENTS", t)
    }
  }

  @ReactMethod
  fun reconnectChannels(promise: Promise) {
    try {
      PushKeepAliveService.reconnectChannelsNow(reactContext)
      val cfg = PushConfigStore.load(reactContext)
      promise.resolve(buildStatusMap(reactContext, cfg))
    } catch (t: Throwable) {
      promise.reject("E_PUSH_RECONNECT", t)
    }
  }

  @ReactMethod
  fun consumePendingNavigation(promise: Promise) {
    val nav = pendingNavigation
    pendingNavigation = null
    if (nav == null) {
      promise.resolve(null)
    } else {
      promise.resolve(navToMap(nav))
    }
  }
}

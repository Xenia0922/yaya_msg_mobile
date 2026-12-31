package com.yk1z.yayamsg.push

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.yk1z.yayamsg.MainActivity
import com.yk1z.yayamsg.R
import com.yk1z.yayamsg.nim.NimChatroomClient
import com.yk1z.yayamsg.nim.NimChatroomMessage
import com.yk1z.yayamsg.nim.NimGlobalFeedHub
import com.yk1z.yayamsg.nim.NimQChatClient
import com.yk1z.yayamsg.nim.NimQChatHub
import com.yk1z.yayamsg.nim.NimQChatMessage
import org.json.JSONObject
import java.util.Calendar
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class PushKeepAliveService : Service() {

  companion object {
    private const val TAG = "PushKeepAliveService"

    const val ACTION_START_OR_RELOAD = "com.yk1z.yayamsg.push.ACTION_START_OR_RELOAD"
    const val ACTION_STOP = "com.yk1z.yayamsg.push.ACTION_STOP"
    const val ACTION_CHECK_FLIPS_NOW = "com.yk1z.yayamsg.push.ACTION_CHECK_FLIPS_NOW"
    const val ACTION_REFRESH_SUBTITLE = "com.yk1z.yayamsg.push.ACTION_REFRESH_SUBTITLE"
    const val ACTION_HEARTBEAT_WAKE = "com.yk1z.yayamsg.push.ACTION_HEARTBEAT_WAKE"
    const val EXTRA_DISABLE_IN_CONFIG = "extra_disable_in_config"

    private const val HEARTBEAT_WAKELOCK_TAG = "yaya:push-heartbeat-wake"
    private const val DOZE_WAKE_WAKELOCK_TAG = "yaya:push-doze-wake"
    private const val DOZE_WAKE_WAKELOCK_TIMEOUT_MS = 8_000L
    private const val MSG_WAKELOCK_TAG = "yaya:push-msg-dispatch"
    private const val MSG_WAKELOCK_TIMEOUT_MS = 4_000L
    private const val POLL_WAKELOCK_TAG = "yaya:push-poll"
    private const val WAKE_LOCK_TIMEOUT_MS = 15_000L
    private const val SCREEN_WAKE_THROTTLE_MS = 20_000L
    private const val DOZE_WAKE_THROTTLE_MS = 5_000L
    private const val NETWORK_WAKE_THROTTLE_MS = 8_000L
    private const val STALE_PROBE_THRESHOLD_MS = 60_000L

    private const val KEEPALIVE_NOTIFY_ID = 4100
    private const val AUTH_WARN_NOTIFY_ID = 4101
    private const val MAX_SEEN_MSG_IDS = 200
    private const val LIVE_FAST_POLL_THROTTLE_MS = 10_000L
    private const val QCHAT_CATCHUP_COOLDOWN_MS = 5_000L
    private const val QCHAT_CATCHUP_LIMIT = 30
    private const val QCHAT_CATCHUP_MAX_PAGES = 4
    private const val QCHAT_CATCHUP_CHANNEL_BUDGET_MS = 12_000L
    private const val QCHAT_CATCHUP_CHANNEL_SPACING_MS = 120L
    private val POSITIVE_ID_RE = Regex("^\\d+$")
    private val GROUP_PREFIX_RE = Regex("^(?:SNH48|GNZ48|BEJ48|CKG48|CGT48|SHY48|IDFT)[-_ ]+", RegexOption.IGNORE_CASE)

    @Volatile var isRunning: Boolean = false
      private set
    @Volatile var lastForegroundError: String = ""
      private set

    internal fun nextNotificationId(context: Context): Int =
      PushConfigStore.nextAlertNotifyId(context)

    internal fun isInQuietHours(config: PushConfig): Boolean {
      if (!config.quietHoursEnabled) return false
      val start = config.quietStartHour.coerceIn(0, 23)
      val end = config.quietEndHour.coerceIn(0, 23)
      if (start == end) return false
      val hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY)
      return if (start < end) {
        hour in start until end
      } else {
        hour >= start || hour < end
      }
    }

    internal fun postFlipNotification(
      context: Context,
      @Suppress("UNUSED_PARAMETER") questionId: String,
      memberName: String,
      preview: String,
      config: PushConfig,
      memberId: String = "",
      serverId: String = "",
      ownerId: String = "",
      channelId: String = "",
    ): Boolean {
      if (isInQuietHours(config)) return false
      if (
        (memberId.isNotBlank() || serverId.isNotBlank() || ownerId.isNotBlank() || channelId.isNotBlank()) &&
        PushNotifyModule.isViewingRoom(memberId, serverId, ownerId, channelId)
      ) {
        return false
      }
      if (!PushOemHelper.isPostNotificationsGranted(context)) return false
      PushOemHelper.ensureChannels(context)
      val notifyId = nextNotificationId(context)
      val launchIntent = Intent(context, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        putExtra("pushTarget", "flip")
        putExtra("pushMemberId", "")
        putExtra("pushServerId", "")
        putExtra("pushChannelId", "")
      }
      val contentIntent = PendingIntent.getActivity(
        context,
        notifyId,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      val title = "${memberName.ifBlank { "成员" }} 回复了你的翻牌"
      val body = preview.ifBlank { "点击查看翻牌回复内容" }
      val notification = NotificationCompat.Builder(context, PushOemHelper.CHANNEL_FLIP_REPLY)
        .setSmallIcon(R.mipmap.ic_launcher)
        .setContentTitle(title)
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setDefaults(NotificationCompat.DEFAULT_ALL)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setAutoCancel(true)
        .setContentIntent(contentIntent)
        .build()
      return try {
        NotificationManagerCompat.from(context).notify(notifyId, notification)
        true
      } catch (_: SecurityException) {
        false
      } catch (t: Throwable) {
        Log.w(TAG, "postFlipNotification failed: ${t.message}")
        false
      }
    }

    internal fun postPmNotification(
      context: Context,
      item: PrivateMessagePoller.IncomingPmItem,
      config: PushConfig,
    ): Boolean {
      if (isInQuietHours(config)) return false
      if (PushNotifyModule.isViewingPrivateMessages()) return false
      if (!PushOemHelper.isPostNotificationsGranted(context)) return false
      PushOemHelper.ensureChannels(context)
      val notifyId = nextNotificationId(context)
      val launchIntent = Intent(context, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        putExtra("pushTarget", "pm")
        putExtra("pushMemberId", "")
        putExtra("pushServerId", "")
        putExtra("pushChannelId", "")
        putExtra("pushTargetUserId", item.targetUserId)
        putExtra("pushTargetName", item.senderName)
      }
      val contentIntent = PendingIntent.getActivity(
        context,
        notifyId,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      val name = item.senderName.ifBlank { "私信" }
      val title = if (item.unreadCount > 1) {
        "${name}（${item.unreadCount}条未读私信）"
      } else {
        "$name 发来新私信"
      }
      val body = item.previewText.ifBlank { "发来一条新私信" }
      val notification = NotificationCompat.Builder(context, PushOemHelper.CHANNEL_PM)
        .setSmallIcon(R.mipmap.ic_launcher)
        .setContentTitle(title)
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setDefaults(NotificationCompat.DEFAULT_ALL)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setAutoCancel(true)
        .setContentIntent(contentIntent)
        .build()
      return try {
        NotificationManagerCompat.from(context).notify(notifyId, notification)
        true
      } catch (_: SecurityException) {
        false
      } catch (t: Throwable) {
        Log.w(TAG, "postPmNotification failed: ${t.message}")
        false
      }
    }

    internal fun postLiveNotification(
      context: Context,
      item: LiveStartPoller.LiveStartItem,
      config: PushConfig,
    ): Boolean {
      if (isInQuietHours(config)) return false
      if (PushNotifyModule.isViewingLive(item.liveId, item.memberId)) return false
      if (!PushOemHelper.isPostNotificationsGranted(context)) return false
      PushOemHelper.ensureChannels(context)
      val notifyId = nextNotificationId(context)
      val launchIntent = Intent(context, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        putExtra("pushTarget", "live")
        putExtra("pushLiveId", item.liveId)
        putExtra("pushLiveTitle", item.title)
        putExtra("pushLiveCover", item.coverUrl)
        putExtra("pushMemberId", item.memberId)
        putExtra("pushServerId", "")
        putExtra("pushChannelId", "")
      }
      val contentIntent = PendingIntent.getActivity(
        context,
        notifyId,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      val name = item.memberName.ifBlank { "成员" }
      val title = when (item.liveType) {
        2 -> "$name 开启了电台直播"
        1 -> "$name 开播啦"
        else -> "$name 开始直播了"
      }
      val body = item.title.ifBlank { "点击立即进入直播间" }
      val notification = NotificationCompat.Builder(context, PushOemHelper.CHANNEL_LIVE)
        .setSmallIcon(R.mipmap.ic_launcher)
        .setContentTitle(title)
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setDefaults(NotificationCompat.DEFAULT_ALL)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setAutoCancel(true)
        .setContentIntent(contentIntent)
        .build()
      val cleanLiveId = item.liveId.trim()
      if (cleanLiveId.isNotEmpty()) {
        synchronized(liveNotifyLock) {
          if (recentPostedLiveIds.contains(cleanLiveId)) return false
          recentPostedLiveIds.add(cleanLiveId)
          while (recentPostedLiveIds.size > 120) {
            val first = recentPostedLiveIds.iterator().next()
            recentPostedLiveIds.remove(first)
          }
        }
      }
      return try {
        NotificationManagerCompat.from(context).notify(notifyId, notification)
        activeInstance?.recordLivePollerNotified(item.memberId)
        true
      } catch (_: SecurityException) {
        false
      } catch (t: Throwable) {
        Log.w(TAG, "postLiveNotification failed: ${t.message}")
        false
      }
    }

    private val liveNotifyLock = Any()
    private val recentPostedLiveIds = LinkedHashSet<String>()

    val isGlobalFeedConnected: Boolean
      get() = NimGlobalFeedHub.isConnected()

    @Volatile private var activeInstance: PushKeepAliveService? = null

    fun startOrReload(context: Context) {
      val intent = Intent(context, PushKeepAliveService::class.java).apply {
        action = ACTION_START_OR_RELOAD
      }
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (t: Throwable) {
        Log.w(TAG, "startForegroundService failed: ${t.message}")
      }
    }

    fun stop(context: Context, disableInConfig: Boolean = false) {
      if (disableInConfig) {
        PushConfigStore.setEnabled(context, false)
      }
      PushKeepAliveScheduler.cancelAll(context)
      val inst = activeInstance
      if (inst != null) {
        inst.explicitStopRequested = true
        inst.stopSelfCleanly()
        return
      }
      try {
        context.stopService(Intent(context, PushKeepAliveService::class.java))
      } catch (_: Throwable) {
      }
    }

    fun refreshSubtitleIfRunning(context: Context) {
      val inst = activeInstance ?: return
      val cfg = PushConfigStore.load(context)
      inst.currentConfig = cfg
      inst.updateKeepAliveNotification(cfg)
    }

    fun triggerFlipCheckIfRunning() {
      val inst = activeInstance ?: return
      inst.scheduleOneShotFlipAndPmCheck(manualTrigger = true)
    }

    fun reconnectChannelsNow(context: Context) {
      val cfg = PushConfigStore.load(context)
      if (!cfg.enabled || !PushConfigStore.hasAnyFeatureEnabled(cfg)) {
        return
      }
      val inst = activeInstance
      if (inst == null) {
        startOrReload(context)
        return
      }
      inst.currentConfig = cfg
      inst.applyConfig(cfg)
      val needsGlobalFeed =
        cfg.roomNotifyEnabled &&
          cfg.watchedRooms.isNotEmpty() &&
          cfg.nimAppKey.isNotBlank() &&
          cfg.nimAccount.isNotBlank() &&
          cfg.nimToken.isNotBlank()
      if (needsGlobalFeed && !NimGlobalFeedHub.isConnected()) {
        NimGlobalFeedHub.nudgeReconnect(resetBackoff = true)
      }
      val needsNim = needsGlobalFeed && cfg.includeGuestIdols
      if (inst.isAuthExpiredFor(cfg)) {
        inst.scheduleOneShotFlipAndPmCheck(manualTrigger = true)
      } else if (needsNim && !NimQChatHub.isQChatConnected()) {
        NimQChatHub.nudgeReconnect(resetBackoff = true)
      }
      PushNotifyModule.emitStatusChanged()
    }
  }

  @Volatile private var currentConfig: PushConfig = PushConfig()
  @Volatile private var authExpiredToken: String = ""
  @Volatile private var lastNimKickProbeAt: Long = 0L
  @Volatile private var currentPollIntervalSec: Int = 0
  @Volatile private var nimAttached: Boolean = false
  @Volatile private var globalFeedAttached: Boolean = false
  @Volatile private var explicitStopRequested: Boolean = false
  @Volatile private var foregroundPromotionFailed: Boolean = false
  @Volatile private var lastScreenWakeAt: Long = 0L
  @Volatile private var lastDozeWakeAt: Long = 0L
  @Volatile private var lastNetworkValidated: Boolean = false
  @Volatile private var lastNetWakeAt: Long = 0L
  private val globalFeedLock = Any()
  private var globalFeedCredSig: String = ""
  private var globalFeedHadConnectedOnce: Boolean = false
  private var globalFeedDisconnectedAt: Long = 0L
  private var lastGlobalFeedCatchUpAt: Long = 0L
  private val qchatCatchUpLock = Any()
  private var qchatCredSig: String = ""
  private var qchatSessionStartMs: Long = 0L
  private var qchatHadConnectedOnce: Boolean = false
  private var qchatDisconnectedAt: Long = 0L
  private var qchatCatchUpInFlight: Boolean = false
  private var qchatCatchUpPendingRetry: Boolean = false
  private var qchatCatchUpRetryFuture: ScheduledFuture<*>? = null
  private var qchatCatchUpGeneration: Long = 0L
  private var lastQChatCatchUpAt: Long = 0L
  private val qchatChannelCursors = HashMap<String, Long>()
  private var networkCallbackRegistered: Boolean = false
  private var screenReceiverRegistered: Boolean = false
  @Volatile private var lastLiveFastPollAt: Long = 0L

  private val seenMsgIds = LinkedHashSet<String>()
  private val deduplicator = PushNotificationDeduplicator()
  private var lastObservedPocketToken: String = ""
  private val msgDedupeLock = Any()
  private val pollScheduleLock = Any()
  private val notifyUpdateLock = Any()
  private var lastKeepAliveTitle: String = ""
  private var lastKeepAliveText: String = ""

  private var pollExecutor: ScheduledExecutorService? = null
  private var watchdogExecutor: ScheduledExecutorService? = null
  private var spoolExecutor: ExecutorService? = null
  private var qchatCatchUpExecutor: ExecutorService? = null
  @Volatile private var pollFuture: ScheduledFuture<*>? = null
  private var watchdogFuture: ScheduledFuture<*>? = null

  private val globalFeedListener = object : NimChatroomClient.Listener {
    override fun onStatus(state: String, detail: String?) {
      if (!globalFeedAttached) return
      handleGlobalFeedStatus(state)
    }

    override fun onMessage(message: NimChatroomMessage) {
      if (!globalFeedAttached) return
      val cfgSnapshot = currentConfig
      val wakeLock = PushReviveReceiver.acquireTimedWakeLock(
        this@PushKeepAliveService,
        MSG_WAKELOCK_TAG,
        MSG_WAKELOCK_TIMEOUT_MS,
      )
      dispatchGlobalFeedWork(wakeLock) {
        handleGlobalFeedMessage(message, cfgSnapshot, isCatchUp = false)
      }
    }

    override fun onOnlineCount(count: Int) {}

    override fun onSendResult(idClient: String, ok: Boolean, detail: String?) {}
  }

  private val qchatListener = object : NimQChatClient.Listener {
    override fun onStatus(state: String, detail: String?) {
      handleQChatStatus(state)
    }

    override fun onNimStatus(state: String, detail: String?) {
      PushNotifyModule.emitStatusChanged()
    }

    override fun onNimKicked(clientType: Int, detail: String?) {
      Log.w(TAG, "NIM kicked (clientType=$clientType): ${detail.orEmpty()}")
      scheduleNimKickAuthProbe()
    }

    override fun onMessage(message: NimQChatMessage) {
      val wakeLock = PushReviveReceiver.acquireTimedWakeLock(
        this@PushKeepAliveService,
        MSG_WAKELOCK_TAG,
        MSG_WAKELOCK_TIMEOUT_MS,
      )
      try {
        handleRoomMessage(message)
      } finally {
        PushReviveReceiver.releaseWakeLockQuietly(wakeLock)
      }
    }
  }

  private val networkCallback = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) {
      if (globalFeedAttached) {
        NimGlobalFeedHub.nudgeReconnect(resetBackoff = true)
      }
      if (nimAttached && !isAuthExpiredFor(currentConfig)) {
        NimQChatHub.nudgeReconnect(resetBackoff = true)
      }
      watchdogExecutor?.let { exec ->
        try {
          exec.execute { runConnectionWatchdog(fromWakeAlarm = true) }
        } catch (t: Throwable) {
          Log.w(TAG, "network available watchdog dispatch failed: ${t.message}")
        }
      }
    }

    override fun onLost(network: Network) {
      lastNetworkValidated = false
    }

    override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
      val validated = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
      val wasValidated = lastNetworkValidated
      lastNetworkValidated = validated
      if (!validated || wasValidated) return
      val now = System.currentTimeMillis()
      if (now - lastNetWakeAt < NETWORK_WAKE_THROTTLE_MS) return
      lastNetWakeAt = now
      if (globalFeedAttached) {
        NimGlobalFeedHub.nudgeReconnect(resetBackoff = true)
      }
      if (nimAttached && !isAuthExpiredFor(currentConfig)) {
        NimQChatHub.nudgeReconnect(resetBackoff = true)
      }
      watchdogExecutor?.let { exec ->
        try {
          exec.execute { runConnectionWatchdog(fromWakeAlarm = true) }
        } catch (t: Throwable) {
          Log.w(TAG, "network validated watchdog dispatch failed: ${t.message}")
        }
      }
    }
  }

  private val screenWakeReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      val action = intent?.action ?: return
      val now = System.currentTimeMillis()

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && action == PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED) {
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
        if (pm?.isDeviceIdleMode == true) return
        if (now - lastDozeWakeAt < DOZE_WAKE_THROTTLE_MS) return
        lastDozeWakeAt = now
        val wakeLock = PushReviveReceiver.acquireTimedWakeLock(
          this@PushKeepAliveService,
          DOZE_WAKE_WAKELOCK_TAG,
          DOZE_WAKE_WAKELOCK_TIMEOUT_MS,
        )
        if (globalFeedAttached) {
          NimGlobalFeedHub.nudgeReconnect(resetBackoff = true)
        }
        if (nimAttached && !isAuthExpiredFor(currentConfig)) {
          NimQChatHub.nudgeReconnect(resetBackoff = true)
        }
        val exec = watchdogExecutor
        if (exec != null) {
          try {
            exec.execute {
              try {
                runConnectionWatchdog(fromWakeAlarm = true)
              } finally {
                PushReviveReceiver.releaseWakeLockQuietly(wakeLock)
              }
            }
          } catch (t: Throwable) {
            PushReviveReceiver.releaseWakeLockQuietly(wakeLock)
            Log.w(TAG, "doze wake watchdog dispatch failed: ${t.message}")
          }
        } else {
          PushReviveReceiver.releaseWakeLockQuietly(wakeLock)
        }
        scheduleOneShotFlipAndPmCheck(manualTrigger = false)
        return
      }

      if (
        action == PowerManager.ACTION_POWER_SAVE_MODE_CHANGED ||
        (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && action == ConnectivityManager.ACTION_RESTRICT_BACKGROUND_CHANGED)
      ) {
        if (action == PowerManager.ACTION_POWER_SAVE_MODE_CHANGED) {
          val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
          if (pm?.isPowerSaveMode == true) return
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
          val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
          if (cm?.restrictBackgroundStatus == ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED) return
        }
        if (now - lastDozeWakeAt < DOZE_WAKE_THROTTLE_MS) return
        lastDozeWakeAt = now
        if (globalFeedAttached) {
          NimGlobalFeedHub.nudgeReconnect(resetBackoff = true)
        }
        if (nimAttached && !isAuthExpiredFor(currentConfig)) {
          NimQChatHub.nudgeReconnect(resetBackoff = true)
        }
        watchdogExecutor?.let { exec ->
          try {
            exec.execute { runConnectionWatchdog(fromWakeAlarm = true) }
          } catch (t: Throwable) {
            Log.w(TAG, "power/data state watchdog dispatch failed: ${t.message}")
          }
        }
        scheduleOneShotFlipAndPmCheck(manualTrigger = false)
        return
      }

      if (action != Intent.ACTION_USER_PRESENT && action != Intent.ACTION_SCREEN_ON) return
      if (now - lastScreenWakeAt < SCREEN_WAKE_THROTTLE_MS) return
      lastScreenWakeAt = now
      if (globalFeedAttached) {
        NimGlobalFeedHub.nudgeReconnect(resetBackoff = true)
      }
      if (nimAttached && !isAuthExpiredFor(currentConfig)) {
        NimQChatHub.nudgeReconnect(resetBackoff = true)
      }
      watchdogExecutor?.let { exec ->
        try {
          exec.execute { runConnectionWatchdog(fromWakeAlarm = true) }
        } catch (t: Throwable) {
          Log.w(TAG, "screen wake watchdog dispatch failed: ${t.message}")
        }
      }
      scheduleOneShotFlipAndPmCheck(manualTrigger = false)
    }
  }

  @Volatile
  private var isInForeground: Boolean = false

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    activeInstance = this
    // Do NOT set isRunning = true until promoteToForeground() succeeds.
    isRunning = false
    authExpiredToken = PushConfigStore.getAuthExpiredToken(this)
    val initialCfg = PushConfigStore.load(this)
    synchronized(msgDedupeLock) {
      seenMsgIds.clear()
      seenMsgIds.addAll(PushConfigStore.getSeenRoomMsgIds(this))
      lastObservedPocketToken = initialCfg.pocketToken.trim()
    }
    PushOemHelper.ensureChannels(this)
    pollExecutor = Executors.newSingleThreadScheduledExecutor { r ->
      Thread(r, "yaya-flip-poller").also { it.isDaemon = true }
    }
    watchdogExecutor = Executors.newSingleThreadScheduledExecutor { r ->
      Thread(r, "yaya-push-watchdog").also { it.isDaemon = true }
    }
    spoolExecutor = Executors.newSingleThreadExecutor { r ->
      Thread(r, "yaya-spool-io").also { it.isDaemon = true }
    }
    qchatCatchUpExecutor = Executors.newSingleThreadExecutor { r ->
      Thread(r, "yaya-qchat-catchup").also { it.isDaemon = true }
    }
    watchdogFuture = watchdogExecutor?.scheduleWithFixedDelay(
      { runConnectionWatchdog() },
      45L,
      60L,
      TimeUnit.SECONDS,
    )
    registerNetworkCallback()
    registerScreenWakeReceiver()
    PushKeepAliveScheduler.ensureScheduled(this)
    PushConfigStore.recordServiceStarted(this)
  }

  private fun dispatchGlobalFeedWork(wakeLock: PowerManager.WakeLock? = null, block: () -> Unit) {
    val exec = spoolExecutor
    if (exec == null) {
      PushReviveReceiver.releaseWakeLockQuietly(wakeLock)
      return
    }
    try {
      exec.execute {
        try {
          block()
        } catch (t: Throwable) {
          Log.w(TAG, "spool/global-feed worker failed: ${t.message}", t)
        } finally {
          PushReviveReceiver.releaseWakeLockQuietly(wakeLock)
        }
      }
    } catch (t: Throwable) {
      PushReviveReceiver.releaseWakeLockQuietly(wakeLock)
      Log.w(TAG, "spool/global-feed dispatch failed: ${t.message}", t)
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action ?: ACTION_START_OR_RELOAD
    if (action == ACTION_STOP) {
      explicitStopRequested = true
      if (intent?.getBooleanExtra(EXTRA_DISABLE_IN_CONFIG, false) == true) {
        PushConfigStore.setEnabled(this, false)
        PushConfigStore.setStoppedByNotification(this, true)
      }
      PushKeepAliveScheduler.cancelAll(this)
      stopSelfCleanly()
      PushNotifyModule.emitStatusChanged()
      return START_NOT_STICKY
    }

    if (action == ACTION_START_OR_RELOAD) {
      explicitStopRequested = false
    }

    val config = PushConfigStore.load(this)
    if (authExpiredToken.isEmpty()) {
      val persisted = PushConfigStore.getAuthExpiredToken(this)
      if (persisted.isNotEmpty()) authExpiredToken = persisted
    }
    currentConfig = config

    val startedFg = promoteToForeground(config)
    if (!startedFg && !isInForeground) {
      isRunning = false
      foregroundPromotionFailed = true
      stopSelfCleanly()
      return START_NOT_STICKY
    }
    isRunning = true
    foregroundPromotionFailed = false

    if (!config.enabled || !PushConfigStore.hasAnyFeatureEnabled(config)) {
      explicitStopRequested = true
      PushKeepAliveScheduler.cancelAll(this)
      stopSelfCleanly()
      return START_NOT_STICKY
    }

    if (action == ACTION_START_OR_RELOAD) {
      PushConfigStore.setStoppedByNotification(this, false)
    }

    if (action == ACTION_REFRESH_SUBTITLE) {
      updateKeepAliveNotification(config)
      return START_STICKY
    }

    applyConfig(config)

    if (action == ACTION_HEARTBEAT_WAKE) {
      val wakeLock = PushReviveReceiver.acquireTimedWakeLock(this, HEARTBEAT_WAKELOCK_TAG, WAKE_LOCK_TIMEOUT_MS)
      val wdExec = watchdogExecutor
      val pExec = pollExecutor
      val remaining = AtomicInteger((if (wdExec != null) 1 else 0) + (if (pExec != null) 1 else 0))
      if (remaining.get() == 0) {
        PushReviveReceiver.releaseWakeLockQuietly(wakeLock)
      } else {
        if (wdExec != null) {
          try {
            wdExec.execute {
              try {
                runConnectionWatchdog(fromWakeAlarm = true)
              } catch (t: Throwable) {
                Log.w(TAG, "heartbeat watchdog failed: ${t.message}", t)
              } finally {
                if (remaining.decrementAndGet() <= 0) {
                  PushReviveReceiver.releaseWakeLockQuietly(wakeLock)
                }
              }
            }
          } catch (t: Throwable) {
            if (remaining.decrementAndGet() <= 0) {
              PushReviveReceiver.releaseWakeLockQuietly(wakeLock)
            }
            Log.w(TAG, "heartbeat watchdog dispatch failed: ${t.message}", t)
          }
        }
        if (pExec != null) {
          try {
            pExec.execute {
              try {
                runPoll(manualTrigger = false)
              } catch (t: Throwable) {
                Log.w(TAG, "heartbeat poll failed: ${t.message}", t)
              } finally {
                if (remaining.decrementAndGet() <= 0) {
                  PushReviveReceiver.releaseWakeLockQuietly(wakeLock)
                }
              }
            }
          } catch (t: Throwable) {
            if (remaining.decrementAndGet() <= 0) {
              PushReviveReceiver.releaseWakeLockQuietly(wakeLock)
            }
            Log.w(TAG, "heartbeat poll dispatch failed: ${t.message}", t)
          }
        }
      }
    } else if (action == ACTION_CHECK_FLIPS_NOW) {
      scheduleOneShotFlipAndPmCheck(manualTrigger = true)
    }

    PushNotifyModule.emitStatusChanged()
    return START_STICKY
  }

  private fun promoteToForeground(config: PushConfig): Boolean {
    return try {
      PushOemHelper.ensureChannels(this)
      val subtitle = buildStatusSubtitle(config)
      val notification = buildKeepAliveNotification(config, subtitle)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        startForeground(
          KEEPALIVE_NOTIFY_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING,
        )
      } else {
        startForeground(KEEPALIVE_NOTIFY_ID, notification)
      }
      synchronized(notifyUpdateLock) {
        lastKeepAliveTitle = "牙牙消息实时提醒"
        lastKeepAliveText = subtitle
      }
      lastForegroundError = ""
      isInForeground = true
      isRunning = true
      true
    } catch (t: Throwable) {
      lastForegroundError = (t.message ?: t.javaClass.simpleName).take(160)
      isInForeground = false
      isRunning = false
      Log.e(TAG, "startForeground failed: $lastForegroundError", t)
      false
    }
  }

  private fun setAuthExpiredTokenPersisted(token: String) {
    val clean = token.trim()
    authExpiredToken = clean
    PushConfigStore.setAuthExpiredToken(this, clean)
  }

  private fun isAuthExpiredFor(config: PushConfig): Boolean {
    return authExpiredToken.isNotEmpty() &&
      config.pocketToken.isNotBlank() &&
      authExpiredToken == config.pocketToken
  }

  private fun detachNimQChatForAuthExpiry() {
    if (nimAttached) {
      nimAttached = false
      resetQChatCatchUpState()
      NimQChatHub.detachBackground(qchatListener)
    }
  }

  private fun handleAuthExpired(expiredToken: String) {
    val latestCfg = PushConfigStore.load(this)
    currentConfig = latestCfg
    val cleanExpired = expiredToken.trim()
    if (cleanExpired.isBlank() || latestCfg.pocketToken != cleanExpired) {
      return
    }
    detachNimQChatForAuthExpiry()
    if (authExpiredToken != cleanExpired) {
      setAuthExpiredTokenPersisted(cleanExpired)
      fireAuthExpiredWarning()
    } else if (PushConfigStore.getAuthExpiredToken(this) != cleanExpired) {
      PushConfigStore.setAuthExpiredToken(this, cleanExpired)
    }
    updateKeepAliveNotification(latestCfg)
    PushNotifyModule.emitStatusChanged()
  }

  private fun scheduleNimKickAuthProbe() {
    val now = System.currentTimeMillis()
    if (now - lastNimKickProbeAt < 5_000L) return
    lastNimKickProbeAt = now
    val exec = pollExecutor ?: return
    try {
      exec.execute {
        try {
          val cfg = PushConfigStore.load(this)
          currentConfig = cfg
          if (!cfg.enabled || cfg.pocketToken.isBlank()) return@execute
          if (isAuthExpiredFor(cfg)) {
            detachNimQChatForAuthExpiry()
            return@execute
          }
          if (FlipReplyPoller.probePocketTokenExpired(cfg)) {
            handleAuthExpired(cfg.pocketToken)
          }
        } catch (t: Throwable) {
          Log.w(TAG, "nim kick auth probe failed: ${t.message}", t)
        }
      }
    } catch (t: Throwable) {
      Log.w(TAG, "nim kick auth probe dispatch failed: ${t.message}", t)
    }
  }

  private fun applyConfig(config: PushConfig) {
    val cleanToken = config.pocketToken.trim()
    synchronized(msgDedupeLock) {
      if (cleanToken != lastObservedPocketToken) {
        lastObservedPocketToken = cleanToken
        seenMsgIds.clear()
        seenMsgIds.addAll(PushConfigStore.getSeenRoomMsgIds(this))
        deduplicator.clear()
      }
    }
    if (authExpiredToken.isEmpty()) {
      val persisted = PushConfigStore.getAuthExpiredToken(this)
      if (persisted.isNotEmpty()) authExpiredToken = persisted
    }
    if (authExpiredToken.isNotEmpty() && authExpiredToken != config.pocketToken) {
      setAuthExpiredTokenPersisted("")
    }

    val needsGlobalFeed =
      config.enabled &&
        config.roomNotifyEnabled &&
        config.watchedRooms.isNotEmpty() &&
        config.nimAppKey.isNotBlank() &&
        config.nimAccount.isNotBlank() &&
        config.nimToken.isNotBlank()

    if (needsGlobalFeed) {
      attachGlobalFeed(config)
    } else {
      stopGlobalFeedClient()
    }

    val needsNim =
      config.enabled &&
        !isAuthExpiredFor(config) &&
        config.roomNotifyEnabled &&
        config.includeGuestIdols &&
        config.watchedRooms.isNotEmpty() &&
        config.nimAppKey.isNotBlank() &&
        config.nimAccount.isNotBlank() &&
        config.nimToken.isNotBlank()

    val serverIds = config.watchedRooms.map { it.serverId }.filter { it.isNotBlank() }.distinct()
    if (needsNim) {
      val credSig = "${config.nimAppKey}|${config.nimAccount}|${config.nimToken}"
      val needAttach: Boolean
      synchronized(qchatCatchUpLock) {
        needAttach = !nimAttached || qchatCredSig != credSig
        if (needAttach) {
          qchatCredSig = credSig
          qchatSessionStartMs = System.currentTimeMillis()
          qchatHadConnectedOnce = false
          qchatDisconnectedAt = 0L
          qchatCatchUpGeneration += 1L
          qchatChannelCursors.clear()
        }
      }
      if (needAttach) {
        nimAttached = true
        NimQChatHub.attachBackground(
          config.nimAppKey,
          config.nimAccount,
          config.nimToken,
          serverIds,
          qchatListener,
        )
      } else {
        val qchatState = NimQChatHub.getStates().first
        if (qchatState == "connected" || qchatState == "connecting" || qchatState == "reconnecting") {
          NimQChatHub.updateBackgroundServerIds(serverIds)
        } else {
          NimQChatHub.attachBackground(
            config.nimAppKey,
            config.nimAccount,
            config.nimToken,
            serverIds,
            qchatListener,
          )
        }
      }
    } else if (nimAttached) {
      nimAttached = false
      resetQChatCatchUpState()
      NimQChatHub.detachBackground(qchatListener)
    }

    configurePolling(config)
    val needsInitialFlipCheck =
      config.flipNotifyEnabled &&
        config.pocketToken.isNotBlank() &&
        (!PushConfigStore.isFlipBaselineReady(this, config) || PushConfigStore.getLastFlipCheckAt(this) <= 0L)
    val needsInitialLiveCheck =
      config.liveNotifyEnabled &&
        (!PushConfigStore.isLiveBaselineReady(this, config) || PushConfigStore.getLastLiveCheckAt(this) <= 0L)
    if (config.enabled && (needsInitialFlipCheck || needsInitialLiveCheck)) {
      scheduleOneShotFlipAndPmCheck(manualTrigger = false)
    }
    PushKeepAliveScheduler.ensureScheduled(this)
    updateKeepAliveNotification(config)
  }

  private fun configurePolling(config: PushConfig) = synchronized(pollScheduleLock) {
    val shouldPoll =
      ((config.flipNotifyEnabled || config.pmNotifyEnabled) && config.pocketToken.isNotBlank()) ||
        config.liveNotifyEnabled
    if (!shouldPoll) {
      pollFuture?.cancel(false)
      pollFuture = null
      currentPollIntervalSec = 0
      return@synchronized
    }

    val intervalSec = config.flipPollIntervalSec.coerceIn(60, 600)
    val existing = pollFuture
    if (existing != null && !existing.isCancelled && !existing.isDone && currentPollIntervalSec == intervalSec) {
      return@synchronized
    }
    existing?.cancel(false)
    currentPollIntervalSec = intervalSec
    val exec = pollExecutor ?: return@synchronized
    pollFuture = exec.scheduleWithFixedDelay(
      {
        try {
          runPoll(manualTrigger = false)
        } catch (t: Throwable) {
          Log.w(TAG, "scheduled poll failed: ${t.message}", t)
        }
      },
      10L,
      intervalSec.toLong(),
      TimeUnit.SECONDS,
    )
  }

  private fun scheduleOneShotFlipAndPmCheck(manualTrigger: Boolean) {
    val exec = pollExecutor ?: return
    try {
      exec.execute {
        try {
          runPoll(manualTrigger = manualTrigger)
        } catch (t: Throwable) {
          Log.w(TAG, "one-shot poll failed: ${t.message}", t)
        }
      }
    } catch (t: Throwable) {
      Log.w(TAG, "one-shot poll dispatch failed: ${t.message}", t)
    }
  }

  private fun runPoll(manualTrigger: Boolean) {
    val wakeLock = PushReviveReceiver.acquireTimedWakeLock(this, POLL_WAKELOCK_TAG, WAKE_LOCK_TIMEOUT_MS)
    try {
      val cfg = PushConfigStore.load(this)
      if (authExpiredToken.isEmpty()) {
        val persisted = PushConfigStore.getAuthExpiredToken(this)
        if (persisted.isNotEmpty()) authExpiredToken = persisted
      }
      currentConfig = cfg
      val canPollFlipOrPm = (cfg.flipNotifyEnabled || cfg.pmNotifyEnabled) && cfg.pocketToken.isNotBlank()
      val canPollLive = cfg.liveNotifyEnabled
      if (!cfg.enabled || (!canPollFlipOrPm && !canPollLive)) return
      val flipPmBlockedByAuth =
        !manualTrigger && authExpiredToken.isNotEmpty() && authExpiredToken == cfg.pocketToken

      var anyAuthExpired = false
      var anyFlipPmFreshOk = false

      if (cfg.flipNotifyEnabled && cfg.pocketToken.isNotBlank() && !flipPmBlockedByAuth) {
        try {
          val flipRes = FlipReplyPoller.poll(
            context = this,
            config = cfg,
            manualTrigger = manualTrigger,
            onNewAnswer = { item ->
              fireFlipNotification(item.questionId, item.memberName, item.previewText, cfg)
            },
          )
          if (flipRes.authExpired) anyAuthExpired = true
          else if (flipRes.ok && !flipRes.skipped) anyFlipPmFreshOk = true
        } catch (t: Throwable) {
          Log.w(TAG, "flip poll failed: ${t.message}", t)
        }
      }

      if (cfg.pmNotifyEnabled && cfg.pocketToken.isNotBlank() && !flipPmBlockedByAuth) {
        try {
          val pmRes = PrivateMessagePoller.poll(
            context = this,
            config = cfg,
            manualTrigger = manualTrigger,
            onNewPm = { item ->
              postPmNotification(this, item, cfg)
            },
          )
          if (pmRes.authExpired) anyAuthExpired = true
          else if (pmRes.ok && !pmRes.skipped) anyFlipPmFreshOk = true
        } catch (t: Throwable) {
          Log.w(TAG, "pm poll failed: ${t.message}", t)
        }
      }

      if (cfg.liveNotifyEnabled) {
        try {
          val liveRes = LiveStartPoller.poll(
            context = this,
            config = cfg,
            manualTrigger = manualTrigger,
            onNewLive = { item ->
              postLiveNotification(this, item, cfg)
            },
          )
          if (liveRes.authExpired && cfg.pocketToken.isNotBlank()) anyAuthExpired = true
        } catch (t: Throwable) {
          Log.w(TAG, "live poll failed: ${t.message}", t)
        }
      }

      if (anyAuthExpired) {
        handleAuthExpired(cfg.pocketToken)
      } else if (anyFlipPmFreshOk && authExpiredToken.isNotEmpty()) {
        val latestCfg = PushConfigStore.load(this)
        if (latestCfg.pocketToken == cfg.pocketToken) {
          setAuthExpiredTokenPersisted("")
          if (latestCfg.roomNotifyEnabled && latestCfg.includeGuestIdols && !nimAttached) {
            applyConfig(latestCfg)
          }
        }
      }

      val refreshed = PushConfigStore.load(this)
      currentConfig = refreshed
      updateKeepAliveNotification(refreshed)
      PushNotifyModule.emitStatusChanged()
    } catch (t: Throwable) {
      Log.w(TAG, "runPoll error: ${t.message}", t)
    } finally {
      PushReviveReceiver.releaseWakeLockQuietly(wakeLock)
    }
  }

  private fun buildStatusSubtitle(config: PushConfig): String {
    if (isAuthExpiredFor(config)) {
      return "账号已在其他设备登录，实时推送已暂停"
    }
    val parts = mutableListOf<String>()
    if (config.flipNotifyEnabled) {
      when {
        config.pocketToken.isBlank() -> parts.add("翻牌等待登录同步")
        config.flipPollOnlyWhenPending && !config.hasPendingFlips -> parts.add("翻牌省电")
        config.pendingFlipCount > 0 -> parts.add("翻牌待回 ${config.pendingFlipCount}")
        else -> parts.add("翻牌")
      }
    }
    if (config.pmNotifyEnabled) {
      val unreadPm = PushConfigStore.getUnreadPmCount(this)
      when {
        config.pocketToken.isBlank() -> parts.add("私信等待登录同步")
        unreadPm > 0 -> parts.add("私信($unreadPm)")
        else -> parts.add("私信")
      }
    }
    if (config.liveNotifyEnabled) {
      val ongoingLive = PushConfigStore.getOngoingLiveCount(this)
      parts.add(if (ongoingLive > 0) "直播(${ongoingLive}在播)" else "直播")
    }
    if (config.roomNotifyEnabled) {
      val count = config.watchedRooms.size
      if (count > 0) {
        val suffix = if (config.includeGuestIdols) "·含串门" else ""
        parts.add("${count}个房间$suffix")
      } else {
        parts.add("未添加房间")
      }
    }
    return if (parts.isEmpty()) "实时提醒保活运行中" else parts.joinToString(" · ")
  }

  private fun buildKeepAliveNotification(
    config: PushConfig,
    subtitleOverride: String? = null,
  ): Notification {
    val openIntent = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
      putExtra("pushTarget", "settings")
    }
    val contentIntent = PendingIntent.getActivity(
      this,
      KEEPALIVE_NOTIFY_ID,
      openIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val subtitle = subtitleOverride ?: buildStatusSubtitle(config)
    val builder = NotificationCompat.Builder(this, PushOemHelper.CHANNEL_KEEPALIVE)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle("牙牙消息实时提醒")
      .setContentText(subtitle)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setShowWhen(false)
      .setSilent(true)
      .setPriority(NotificationCompat.PRIORITY_MIN)
      .setCategory(Notification.CATEGORY_SERVICE)
      .setVisibility(NotificationCompat.VISIBILITY_SECRET)
      .setContentIntent(contentIntent)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      val stopIntent = Intent(this, PushKeepAliveService::class.java).apply {
        action = ACTION_STOP
        putExtra(EXTRA_DISABLE_IN_CONFIG, true)
      }
      val stopPendingIntent = PendingIntent.getService(
        this,
        KEEPALIVE_NOTIFY_ID + 1,
        stopIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      builder.addAction(
        NotificationCompat.Action.Builder(0, "停止", stopPendingIntent).build(),
      )
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    }
    return builder.build()
  }

  private fun updateKeepAliveNotification(config: PushConfig) {
    if (!isRunning) return
    if (!PushOemHelper.isPostNotificationsGranted(this)) return
    val title = "牙牙消息实时提醒"
    val subtitle = buildStatusSubtitle(config)
    synchronized(notifyUpdateLock) {
      if (title == lastKeepAliveTitle && subtitle == lastKeepAliveText) return
    }
    try {
      NotificationManagerCompat.from(this).notify(KEEPALIVE_NOTIFY_ID, buildKeepAliveNotification(config, subtitle))
      synchronized(notifyUpdateLock) {
        lastKeepAliveTitle = title
        lastKeepAliveText = subtitle
      }
    } catch (_: SecurityException) {
    } catch (_: Throwable) {
    }
  }

  private fun attachGlobalFeed(config: PushConfig) {
    val sig = "${config.nimAppKey}|${config.nimAccount}|${config.nimToken}"
    var shouldAttach = false
    var shouldCatchUpNow = false
    synchronized(globalFeedLock) {
      if (!globalFeedAttached || globalFeedCredSig != sig) {
        val prevWatermark = PushConfigStore.getLastGlobalFeedTime(this)
        val hasWatermark = prevWatermark > 0L
        if (!hasWatermark) {
          PushConfigStore.setLastGlobalFeedTime(this, System.currentTimeMillis())
        }
        val hubAlreadyConnected = NimGlobalFeedHub.isConnected()
        globalFeedCredSig = sig
        globalFeedHadConnectedOnce = hasWatermark
        globalFeedDisconnectedAt = 0L
        globalFeedAttached = true
        shouldAttach = true
        shouldCatchUpNow = hasWatermark && hubAlreadyConnected
      }
    }
    if (shouldAttach) {
      NimGlobalFeedHub.attachBackground(
        appKey = config.nimAppKey,
        account = config.nimAccount,
        token = config.nimToken,
        listener = globalFeedListener,
      )
      if (shouldCatchUpNow) {
        triggerGlobalFeedCatchUp()
      }
    } else if (!NimGlobalFeedHub.isConnected()) {
      NimGlobalFeedHub.nudgeReconnect(resetBackoff = false)
    }
  }

  private fun stopGlobalFeedClient() {
    val wasAttached: Boolean
    synchronized(globalFeedLock) {
      wasAttached = globalFeedAttached
      globalFeedAttached = false
      globalFeedCredSig = ""
      globalFeedHadConnectedOnce = false
      globalFeedDisconnectedAt = 0L
    }
    if (wasAttached) {
      NimGlobalFeedHub.detachBackground(globalFeedListener)
    }
  }

  @Volatile private var lastWatchdogStatusSig: String = ""

  private fun runConnectionWatchdog(fromWakeAlarm: Boolean = false) {
    if (!isRunning) return
    try {
      val cfg = PushConfigStore.load(this)
      currentConfig = cfg
      if (!cfg.enabled) return

      val needsGlobalFeed =
        cfg.roomNotifyEnabled &&
          cfg.watchedRooms.isNotEmpty() &&
          cfg.nimAppKey.isNotBlank() &&
          cfg.nimAccount.isNotBlank() &&
          cfg.nimToken.isNotBlank()

      if (needsGlobalFeed && !NimGlobalFeedHub.isConnected()) {
        if (!globalFeedAttached) {
          attachGlobalFeed(cfg)
        } else {
          NimGlobalFeedHub.nudgeReconnect(resetBackoff = false)
        }
      } else if (fromWakeAlarm && needsGlobalFeed && NimGlobalFeedHub.isConnected()) {
        val rxAge = NimGlobalFeedHub.lastRxAgeMs()
        val alive = NimGlobalFeedHub.probeAlive(STALE_PROBE_THRESHOLD_MS)
        if (alive && rxAge > STALE_PROBE_THRESHOLD_MS) {
          triggerGlobalFeedCatchUp()
        } else if (!alive) {
          NimGlobalFeedHub.nudgeReconnect(resetBackoff = true)
        }
      }

      val needsNim =
        cfg.roomNotifyEnabled &&
          cfg.includeGuestIdols &&
          cfg.watchedRooms.isNotEmpty() &&
          cfg.nimAppKey.isNotBlank() &&
          cfg.nimAccount.isNotBlank() &&
          cfg.nimToken.isNotBlank()

      if (isAuthExpiredFor(cfg)) {
        detachNimQChatForAuthExpiry()
      } else if (needsNim && !NimQChatHub.isQChatConnected()) {
        val qState = NimQChatHub.lastQChatState
        val needReattach =
          !nimAttached ||
            !NimQChatHub.hasClient() ||
            qState == "error" ||
            qState == "disconnected"
        if (needReattach) {
          val serverIds = cfg.watchedRooms.map { it.serverId }.filter { it.isNotBlank() }.distinct()
          val credSig = "${cfg.nimAppKey}|${cfg.nimAccount}|${cfg.nimToken}"
          synchronized(qchatCatchUpLock) {
            if (!nimAttached || qchatCredSig != credSig) {
              qchatCredSig = credSig
              qchatSessionStartMs = System.currentTimeMillis()
              qchatHadConnectedOnce = false
              qchatDisconnectedAt = 0L
              qchatCatchUpGeneration += 1L
              qchatChannelCursors.clear()
            } else if (qchatDisconnectedAt == 0L && qchatHadConnectedOnce) {
              qchatDisconnectedAt = System.currentTimeMillis()
            }
          }
          nimAttached = true
          NimQChatHub.attachBackground(
            cfg.nimAppKey,
            cfg.nimAccount,
            cfg.nimToken,
            serverIds,
            qchatListener,
          )
        } else {
          NimQChatHub.nudgeReconnect(resetBackoff = false)
        }
      } else if (fromWakeAlarm && needsNim && !isAuthExpiredFor(cfg) && NimQChatHub.isQChatConnected()) {
        val qAlive = NimQChatHub.probeAlive(STALE_PROBE_THRESHOLD_MS)
        if (!qAlive) {
          NimQChatHub.nudgeReconnect(resetBackoff = false)
        }
      }

      val shouldPoll =
        ((cfg.flipNotifyEnabled || cfg.pmNotifyEnabled) && cfg.pocketToken.isNotBlank()) ||
          cfg.liveNotifyEnabled
      val pf = pollFuture
      if (shouldPoll && (pf == null || pf.isCancelled || pf.isDone)) {
        configurePolling(cfg)
      }

      updateKeepAliveNotification(cfg)
      val statusSig =
        "${cfg.enabled}|${NimGlobalFeedHub.isConnected()}|${NimQChatHub.isQChatConnected()}|${NimQChatHub.lastQChatState}|$authExpiredToken"
      if (statusSig != lastWatchdogStatusSig) {
        lastWatchdogStatusSig = statusSig
        PushNotifyModule.emitStatusChanged()
      }
    } catch (t: Throwable) {
      Log.w(TAG, "watchdog failed: ${t.message}")
    }
  }

  private fun triggerGlobalFeedCatchUp() {
    val now = System.currentTimeMillis()
    synchronized(globalFeedLock) {
      if (!globalFeedAttached) return
      if (now - lastGlobalFeedCatchUpAt < 3_000L) return
      lastGlobalFeedCatchUpAt = now
    }
    val lastFeedTime = PushConfigStore.getLastGlobalFeedTime(this)
    val sinceMs = if (lastFeedTime > 0L) {
      (lastFeedTime + 1L).coerceAtLeast(now - 30 * 60_000L)
    } else {
      now - 30 * 60_000L
    }
    NimGlobalFeedHub.fetchHistory(limit = 30, anchorTime = now + 60_000L) { ok, list, _ ->
      if (!ok || list.isEmpty() || !globalFeedAttached) return@fetchHistory
      val cfg = currentConfig
      dispatchGlobalFeedWork {
        if (!globalFeedAttached) return@dispatchGlobalFeedWork
        val sorted = list.sortedBy { resolveGlobalFeedMessageTime(it) }
        for (m in sorted) {
          val ts = resolveGlobalFeedMessageTime(m)
          val uuid = m.uuid.trim()
          if (ts <= lastFeedTime && uuid.isNotEmpty() && isSeenMsgId(uuid)) {
            continue
          }
          if (ts >= sinceMs) {
            handleGlobalFeedMessage(m, cfg, isCatchUp = true)
          }
        }
      }
    }
  }

  private fun handleGlobalFeedStatus(state: String) {
    val connected = state == "connected"
    if (connected) {
      val shouldCatchUp: Boolean
      synchronized(globalFeedLock) {
        shouldCatchUp = globalFeedHadConnectedOnce
        globalFeedHadConnectedOnce = true
        globalFeedDisconnectedAt = 0L
      }
      if (shouldCatchUp) {
        triggerGlobalFeedCatchUp()
      }
    } else if (state == "reconnecting" || state == "error" || state == "disconnected") {
      synchronized(globalFeedLock) {
        if (globalFeedDisconnectedAt == 0L) {
          globalFeedDisconnectedAt = System.currentTimeMillis()
        }
      }
    }
    PushNotifyModule.emitStatusChanged()
  }

  private fun resolveGlobalFeedPayload(msg: NimChatroomMessage): JSONObject? {
    return if (msg.remoteExtension.length() > 0) {
      msg.remoteExtension
    } else {
      parseJsonSafe(msg.customRaw)
    }
  }

  private fun resolveTimestampMs(vararg candidates: Long): Long {
    for (raw in candidates) {
      if (raw <= 0L) continue
      return if (raw in 1_000_000_000L..9_999_999_999L) raw * 1000L else raw
    }
    return 0L
  }

  private fun resolveGlobalFeedMessageTime(msg: NimChatroomMessage): Long {
    val payload = resolveGlobalFeedPayload(msg)
    return resolveTimestampMs(
      payload?.optLong("msgTime", 0L) ?: 0L,
      payload?.optLong("time", 0L) ?: 0L,
      msg.time,
    )
  }

  private fun optNonNullString(obj: JSONObject, key: String): String {
    if (obj.isNull(key)) return ""
    return obj.optString(key, "").trim()
  }

  private fun stripGroupPrefix(rawName: String): String {
    val cleaned = rawName.trim()
    if (cleaned.isEmpty()) return ""
    return cleaned.replace(GROUP_PREFIX_RE, "").trim().ifBlank { cleaned }
  }

  private fun resolveGlobalFeedMsgType(payload: JSONObject, msg: NimChatroomMessage): Int {
    val raw = if (payload.has("msgType") && !payload.isNull("msgType")) {
      payload.opt("msgType")
    } else if (payload.has("msg_type") && !payload.isNull("msg_type")) {
      payload.opt("msg_type")
    } else {
      msg.msgType
    }
    if (raw is Number) return raw.toInt()
    val str = raw?.toString()?.trim().orEmpty()
    str.toIntOrNull()?.let { return it }
    val upper = str.uppercase(Locale.US)
    return when {
      upper.contains("IMAGE") || upper.contains("PIC") || upper.contains("PHOTO") -> 1
      upper.contains("VOICE") || upper.contains("AUDIO") -> 2
      upper.contains("VIDEO") -> 3
      upper.contains("FLIP") -> 4
      upper.contains("EXPRESS") || upper.contains("EMOJI") || upper.contains("STICKER") -> 5
      upper.contains("LIVE") -> 6
      upper.contains("REPLY") || upper.contains("COMMENT") -> 7
      else -> -1
    }
  }

  private fun isSmallRoomChannel(watched: WatchedRoom, channelId: String): Boolean {
    val cid = channelId.trim()
    return cid.isNotBlank() &&
      watched.smallChannelId.isNotBlank() &&
      cid == watched.smallChannelId &&
      cid != watched.channelId
  }

  private fun isRoomScopeAllowed(watched: WatchedRoom, channelId: String): Boolean {
    val cid = channelId.trim()
    val isSmallRoom = isSmallRoomChannel(watched, cid)
    val isBigRoom = cid.isNotBlank() &&
      watched.channelId.isNotBlank() &&
      cid == watched.channelId
    return when {
      isSmallRoom -> watched.notifySmallRoom
      isBigRoom -> watched.notifyBigRoom
      else -> watched.notifyBigRoom || watched.notifySmallRoom
    }
  }

  private fun handleGlobalFeedMessage(
    msg: NimChatroomMessage,
    config: PushConfig,
    isCatchUp: Boolean = false,
  ) {
    if (Looper.myLooper() == Looper.getMainLooper()) {
      dispatchGlobalFeedWork { handleGlobalFeedMessage(msg, config, isCatchUp) }
      return
    }
    if (!config.enabled) return

    val payload = resolveGlobalFeedPayload(msg) ?: return
    val ownerId = optNonNullString(payload, "ownerId")
      .ifBlank { optNonNullString(payload, "owner_id") }
      .ifBlank { optNonNullString(payload, "memberId") }
    val serverId = optNonNullString(payload, "serverId")
      .ifBlank { optNonNullString(payload, "server_id") }
    val channelId = optNonNullString(payload, "targetId")
      .ifBlank { optNonNullString(payload, "channelId") }
      .ifBlank { optNonNullString(payload, "channel_id") }
    val starName = optNonNullString(payload, "starName")
      .ifBlank { optNonNullString(payload, "star_name") }
      .ifBlank { msg.fromNick.trim() }
    val rawMsg = optNonNullString(payload, "msg")
      .ifBlank { optNonNullString(payload, "body") }
      .ifBlank { optNonNullString(payload, "content") }
      .ifBlank { msg.text.trim() }

    val resolvedTime = resolveTimestampMs(
      payload.optLong("msgTime", 0L),
      payload.optLong("time", 0L),
      msg.time,
    )
    val msgTime = if (resolvedTime > 0L) resolvedTime else System.currentTimeMillis()
    val cleaned = cleanPreviewText(rawMsg)
    val msgType = resolveGlobalFeedMsgType(payload, msg)

    if (channelId.isNotBlank() || serverId.isNotBlank() || ownerId.isNotBlank()) {
      val spoolItem = GlobalFeedSpoolItem(
        uuid = msg.uuid.trim(),
        serverId = serverId,
        channelId = channelId,
        ownerId = ownerId,
        starName = starName,
        msg = cleaned.ifBlank { rawMsg.trim() }.take(240),
        msgType = msgType,
        time = msgTime,
      )
      val isNew = PushConfigStore.appendGlobalFeedSpool(this, spoolItem)
      if (isNew) {
        PushNotifyModule.emitGlobalFeedItem(spoolItem)
      }
    }

    if (!config.roomNotifyEnabled || config.watchedRooms.isEmpty()) return

    val watched = config.watchedRooms.firstOrNull { r ->
      (serverId.isNotBlank() && r.serverId == serverId) ||
        (channelId.isNotBlank() && (r.channelId == channelId || r.smallChannelId == channelId)) ||
        (ownerId.isNotBlank() && (r.ownerId == ownerId || r.memberId == ownerId))
    } ?: return

    val isSmallRoom = isSmallRoomChannel(watched, channelId)
    if (!isRoomScopeAllowed(watched, channelId)) return

    if (msgTime > 0L) {
      PushConfigStore.setLastGlobalFeedTime(this, msgTime)
    }

    val snippet = if (cleaned.isNotBlank()) {
      if (msgType == 4 && !cleaned.startsWith("[翻牌回复]")) {
        "[翻牌回复] $cleaned".take(120)
      } else {
        cleaned.take(120)
      }
    } else {
      when (msgType) {
        1 -> "[图片]"
        2 -> "[语音]"
        3 -> "[视频]"
        4 -> "[翻牌回复]"
        5 -> "[表情]"
        6 -> "[直播通知]"
        7 -> "[回复消息]"
        else -> "[房间动态]"
      }
    }
    val semanticKind = when (msgType) {
      1 -> "image"
      2 -> "audio"
      3 -> "video"
      4 -> "flip"
      5 -> "emoji"
      6 -> "live"
      else -> PushNotificationDeduplicator.normalizeSemanticKind("", snippet)
    }
    val effectiveChannelId = channelId.ifBlank { watched.channelId }
    val semanticSenderId = watched.ownerId.ifBlank { watched.memberId }.ifBlank { ownerId }
    if (msgTime > 0L) {
      recordQChatChannelCursor(watched.serverId, effectiveChannelId, msgTime)
    }

    val dedupeKey = msg.uuid.trim().ifBlank { "$serverId-$channelId-$msgTime-${snippet.take(24)}" }
    if (!recordSeenMsgId(dedupeKey)) return

    if (
      semanticKind == "live" &&
      (
        PushNotificationDeduplicator.isLiveCoveredByLivePoller(config, watched) ||
          wasLivePollerRecentlyNotified(watched.ownerId, watched.memberId)
        )
    ) {
      if (config.liveNotifyEnabled) {
        triggerLiveFastPoll()
      }
      return
    }

    if (
      !recordSemanticKey(
        serverId = watched.serverId,
        isSmallRoom = isSmallRoom,
        isOwner = true,
        senderId = semanticSenderId,
        msgKind = semanticKind,
        snippet = snippet,
        msgTimeMs = msgTime,
        source = "globalfeed",
        isCatchUp = isCatchUp,
      )
    ) {
      return
    }

    if (PushNotifyModule.isViewingRoom(watched.memberId, watched.serverId, watched.ownerId, channelId)) return
    if (isInQuietHours(config)) return

    val baseName = watched.memberName.trim()
      .ifBlank { stripGroupPrefix(starName) }
      .ifBlank { "成员" }
    val title = if (isSmallRoom) "$baseName · 小房间" else baseName

    fireRoomNotification(watched, title, snippet, dedupeKey, effectiveChannelId)
  }

  private fun resetQChatCatchUpState() {
    synchronized(qchatCatchUpLock) {
      qchatCredSig = ""
      qchatSessionStartMs = 0L
      qchatHadConnectedOnce = false
      qchatDisconnectedAt = 0L
      qchatCatchUpPendingRetry = false
      qchatCatchUpRetryFuture?.cancel(false)
      qchatCatchUpRetryFuture = null
      qchatCatchUpGeneration += 1L
      lastQChatCatchUpAt = 0L
      qchatChannelCursors.clear()
    }
  }

  private fun scheduleQChatCatchUpRetryLocked(delayMs: Long, expectedGen: Long) {
    val existing = qchatCatchUpRetryFuture
    if (existing != null && !existing.isDone && !existing.isCancelled) return
    val exec = watchdogExecutor ?: return
    try {
      qchatCatchUpRetryFuture = exec.schedule({
        val shouldRun = synchronized(qchatCatchUpLock) {
          qchatCatchUpRetryFuture = null
          expectedGen == qchatCatchUpGeneration && nimAttached && isRunning
        }
        if (shouldRun && NimQChatHub.isQChatConnected()) {
          triggerQChatCatchUp()
        }
      }, delayMs, TimeUnit.MILLISECONDS)
    } catch (_: Throwable) {
      qchatCatchUpRetryFuture = null
    }
  }

  private fun recordQChatChannelCursor(serverId: String, channelId: String, timeMs: Long) {
    val sid = serverId.trim()
    val cid = channelId.trim()
    if (sid.isEmpty() || cid.isEmpty() || timeMs <= 0L) return
    val maxValid = System.currentTimeMillis() + 60_000L
    val clamped = if (timeMs > maxValid) System.currentTimeMillis() else timeMs
    val key = "$sid:$cid"
    synchronized(qchatCatchUpLock) {
      val prev = qchatChannelCursors[key] ?: 0L
      if (clamped > prev) {
        qchatChannelCursors[key] = clamped
      }
    }
  }

  private fun handleQChatStatus(state: String) {
    if (state == "connected") {
      val shouldCatchUp: Boolean
      synchronized(qchatCatchUpLock) {
        if (!qchatHadConnectedOnce) {
          qchatHadConnectedOnce = true
          if (qchatSessionStartMs <= 0L) {
            qchatSessionStartMs = System.currentTimeMillis()
          }
          qchatDisconnectedAt = 0L
          shouldCatchUp = false
        } else {
          shouldCatchUp = qchatDisconnectedAt > 0L || qchatChannelCursors.isNotEmpty()
        }
      }
      if (shouldCatchUp) {
        triggerQChatCatchUp()
      }
    } else if (state == "reconnecting" || state == "error" || state == "disconnected") {
      synchronized(qchatCatchUpLock) {
        if (qchatHadConnectedOnce && qchatDisconnectedAt == 0L) {
          qchatDisconnectedAt = System.currentTimeMillis()
        }
      }
    }
    PushNotifyModule.emitStatusChanged()
  }

  private fun triggerQChatCatchUp() {
    val cfg = currentConfig
    if (!nimAttached || !isRunning || !cfg.enabled || !cfg.roomNotifyEnabled || cfg.watchedRooms.isEmpty()) {
      return
    }
    val now = System.currentTimeMillis()
    val gen: Long
    val baseStartMs: Long
    val cursorSnapshot: Map<String, Long>
    synchronized(qchatCatchUpLock) {
      if (!nimAttached) return
      if (qchatCatchUpInFlight) {
        qchatCatchUpPendingRetry = true
        return
      }
      val elapsed = now - lastQChatCatchUpAt
      if (lastQChatCatchUpAt > 0L && elapsed < QCHAT_CATCHUP_COOLDOWN_MS) {
        qchatCatchUpPendingRetry = true
        val waitMs = (QCHAT_CATCHUP_COOLDOWN_MS - elapsed).coerceAtLeast(500L)
        scheduleQChatCatchUpRetryLocked(waitMs, qchatCatchUpGeneration)
        return
      }
      qchatCatchUpRetryFuture?.cancel(false)
      qchatCatchUpRetryFuture = null
      qchatCatchUpPendingRetry = false
      qchatCatchUpInFlight = true
      lastQChatCatchUpAt = now
      gen = qchatCatchUpGeneration
      val fallbackStartMs = if (qchatSessionStartMs > 0L) qchatSessionStartMs else now
      baseStartMs = if (qchatDisconnectedAt > 0L) qchatDisconnectedAt else fallbackStartMs
      qchatDisconnectedAt = 0L
      cursorSnapshot = HashMap(qchatChannelCursors)
    }

    val targets = LinkedHashSet<Pair<String, String>>()
    for (room in cfg.watchedRooms) {
      val sid = room.serverId.trim()
      if (sid.isEmpty()) continue
      if (room.notifyBigRoom && room.channelId.isNotBlank()) {
        targets.add(sid to room.channelId.trim())
      }
      if (room.notifySmallRoom && room.smallChannelId.isNotBlank() && room.smallChannelId != room.channelId) {
        targets.add(sid to room.smallChannelId.trim())
      }
    }
    if (targets.isEmpty()) {
      synchronized(qchatCatchUpLock) { qchatCatchUpInFlight = false }
      return
    }

    val exec = qchatCatchUpExecutor
    if (exec == null) {
      synchronized(qchatCatchUpLock) { qchatCatchUpInFlight = false }
      return
    }

    try {
      exec.execute {
        try {
          for ((index, target) in targets.withIndex()) {
            val isCurrentGen = synchronized(qchatCatchUpLock) { gen == qchatCatchUpGeneration }
            if (!isCurrentGen || !nimAttached || !isRunning || !NimQChatHub.isQChatConnected()) break
            val (sid, cid) = target
            val lastCursorMs = cursorSnapshot["$sid:$cid"] ?: 0L
            val beginTime = maxOf(baseStartMs, lastCursorMs)
            var curEndTime = System.currentTimeMillis()
            if (beginTime > curEndTime) continue
            val channelStartMs = System.currentTimeMillis()
            var curExcludeMsgId: String? = null
            val visitedCursors = HashSet<String>()
            val collected = ArrayList<NimQChatMessage>()
            val collectedIds = HashSet<String>()
            try {
              for (page in 0 until QCHAT_CATCHUP_MAX_PAGES) {
                val pageCurrent = synchronized(qchatCatchUpLock) { gen == qchatCatchUpGeneration }
                if (!pageCurrent || !nimAttached || !isRunning || !NimQChatHub.isQChatConnected()) break
                if (System.currentTimeMillis() - channelStartMs >= QCHAT_CATCHUP_CHANNEL_BUDGET_MS) {
                  Log.w(TAG, "qchat catch-up budget exhausted for $sid/$cid at page ${page + 1}")
                  break
                }
                if (beginTime > curEndTime) break
                val messages = try {
                  NimQChatHub.getHistoryMessages(
                    serverId = sid,
                    channelId = cid,
                    beginTime = beginTime,
                    endTime = curEndTime,
                    excludeMsgId = curExcludeMsgId,
                    limit = QCHAT_CATCHUP_LIMIT,
                    reverse = false,
                  )
                } catch (t: Throwable) {
                  if (page > 0) {
                    Log.w(TAG, "qchat catch-up page ${page + 1} failed for $sid/$cid: ${t.message}")
                    break
                  }
                  throw t
                }
                if (messages.isEmpty()) break
                for (msg in messages) {
                  val mid = msg.msgIdServer.trim().ifBlank { msg.msgIdClient.trim() }
                  if (mid.isNotEmpty() && !collectedIds.add(mid)) continue
                  collected.add(msg)
                }
                if (messages.size < QCHAT_CATCHUP_LIMIT) break
                val oldest = messages.minWithOrNull(
                  compareBy<NimQChatMessage>({ it.time }, { it.msgIdServer.toLongOrNull() ?: Long.MAX_VALUE }),
                ) ?: break
                val oldestTime = oldest.time
                val rawOldestId = oldest.msgIdServer.trim()
                val validExclude = if (
                  POSITIVE_ID_RE.matches(rawOldestId) &&
                  (rawOldestId.toLongOrNull()?.let { it > 0L } == true)
                ) {
                  rawOldestId
                } else {
                  null
                }
                if (oldestTime <= 0L || oldestTime < beginTime) break
                val cursorKey = "$oldestTime:$rawOldestId"
                if (!visitedCursors.add(cursorKey)) break
                curEndTime = if (validExclude != null) oldestTime else (oldestTime - 1L)
                curExcludeMsgId = validExclude
                if (oldestTime == beginTime && validExclude == null) break
              }
              val stillCurrent = synchronized(qchatCatchUpLock) { gen == qchatCatchUpGeneration }
              if (collected.isNotEmpty() && stillCurrent && nimAttached && isRunning) {
                val sorted = collected.sortedBy { it.time }
                for (msg in sorted) {
                  val rowCurrent = synchronized(qchatCatchUpLock) { gen == qchatCatchUpGeneration }
                  if (!rowCurrent || !nimAttached || !isRunning) break
                  if (lastCursorMs > 0L && msg.time <= lastCursorMs) continue
                  handleRoomMessage(msg, isCatchUp = true)
                }
              }
            } catch (t: Throwable) {
              Log.w(TAG, "qchat catch-up failed for $sid/$cid: ${t.message}")
            }
            if (index + 1 < targets.size) {
              try {
                Thread.sleep(QCHAT_CATCHUP_CHANNEL_SPACING_MS)
              } catch (_: InterruptedException) {
                break
              }
            }
          }
        } finally {
          synchronized(qchatCatchUpLock) {
            qchatCatchUpInFlight = false
            if (qchatCatchUpPendingRetry && nimAttached && isRunning && gen == qchatCatchUpGeneration) {
              qchatCatchUpPendingRetry = false
              val elapsed = System.currentTimeMillis() - lastQChatCatchUpAt
              val retryDelayMs = (QCHAT_CATCHUP_COOLDOWN_MS - elapsed).coerceAtLeast(500L)
              scheduleQChatCatchUpRetryLocked(retryDelayMs, gen)
            }
          }
        }
      }
    } catch (t: Throwable) {
      synchronized(qchatCatchUpLock) {
        qchatCatchUpInFlight = false
      }
      Log.w(TAG, "qchat catch-up dispatch failed: ${t.message}", t)
    }
  }

  private fun handleRoomMessage(msg: NimQChatMessage, isCatchUp: Boolean = false) {
    val config = currentConfig
    if (!config.enabled || (!config.roomNotifyEnabled && !config.flipNotifyEnabled)) return

    val ext = parseJsonSafe(msg.ext)
    val att = parseJsonSafe(msg.attachment)
    val userObj = ext?.optJSONObject("user") ?: att?.optJSONObject("user")
    val userId = userObj?.optString("userId", "")?.trim().orEmpty()
    val roleId = userObj?.optInt("roleId", -1) ?: -1
    val msgTypeStr = resolveEffectiveMsgType(msg, att, ext)

    val watched = findWatchedRoom(config.watchedRooms, msg.serverId, msg.channelId) ?: return
    if (msg.time > 0L) {
      recordQChatChannelCursor(msg.serverId, msg.channelId, msg.time)
    }

    if (isHiddenControlMsgType(msgTypeStr)) {
      return
    }

    // Reject self messages completely.
    if (
      (config.selfAccountId.isNotBlank() && msg.fromAccount == config.selfAccountId) ||
      (config.selfUserId.isNotBlank() && userId == config.selfUserId)
    ) {
      return
    }

    // Strict owner-only vs guest-idol toggle — NEVER notify fan messages.
    val isOwner =
      (watched.ownerId.isNotBlank() && userId == watched.ownerId) ||
      (watched.memberId.isNotBlank() && userId == watched.memberId) ||
      (watched.ownerAccId.isNotBlank() && msg.fromAccount == watched.ownerAccId)
    val isGuestIdol = (roleId == 3) && !isOwner
    if (!isOwner && !(config.includeGuestIdols && isGuestIdol)) return

    // Deduplicate by server/client message ID.
    val dedupeKey = msg.msgIdServer.trim().ifBlank { msg.msgIdClient.trim() }
    if (dedupeKey.isNotEmpty() && !recordSeenMsgId(dedupeKey)) {
      return
    }

    val viewingRoom = PushNotifyModule.isViewingRoom(watched.memberId, watched.serverId, watched.ownerId, msg.channelId)

    // QChat public flip fast-path (check viewingRoom first to avoid popping flip alert inside the same room).
    if (config.flipNotifyEnabled && msgTypeStr.startsWith("FLIPCARD")) {
      val handledFlip = tryHandlePublicFlipFastPath(msg, ext, watched, config, suppressNotify = viewingRoom)
      if (handledFlip) {
        // Still allow room notification only if user enabled room notifications too.
        if (!config.roomNotifyEnabled) return
      }
    }

    if (!config.roomNotifyEnabled) return
    if (!isRoomScopeAllowed(watched, msg.channelId)) return

    // Owner messages are already delivered cleanly by 59260116 when connected on live stream.
    // During catch-up, let unified seenMsgIds + semantic dedup handle duplicates so messages
    // overflowed past GlobalFeed's 30-item window are not dropped.
    if (!isCatchUp && isOwner && NimGlobalFeedHub.isConnected()) {
      return
    }

    if (viewingRoom) return
    if (isInQuietHours(config)) return

    val preview = formatRoomMessagePreview(msg, att, ext, msgTypeStr)
    if (preview.isBlank()) return
    val isSmallRoom = isSmallRoomChannel(watched, msg.channelId)
    val semanticSenderId = if (isOwner) {
      watched.ownerId.ifBlank { watched.memberId }.ifBlank { userId.ifBlank { msg.fromAccount } }
    } else {
      userId.ifBlank { msg.fromAccount }
    }
    val semanticKind = when {
      msgTypeStr == "IMAGE" || msg.type == 1 -> "image"
      msgTypeStr == "AUDIO" || msg.type == 2 -> "audio"
      msgTypeStr == "VIDEO" || msg.type == 3 -> "video"
      msgTypeStr.startsWith("FLIPCARD") -> "flip"
      msgTypeStr == "EXPRESSIMAGE" || msgTypeStr == "EMOJI" -> "emoji"
      msgTypeStr == "LIVEPUSH" -> "live"
      else -> PushNotificationDeduplicator.normalizeSemanticKind("", preview)
    }
    if (
      semanticKind == "live" &&
      (
        PushNotificationDeduplicator.isLiveCoveredByLivePoller(config, watched) ||
          wasLivePollerRecentlyNotified(watched.ownerId, watched.memberId)
        )
    ) {
      if (config.liveNotifyEnabled) {
        triggerLiveFastPoll()
      }
      return
    }
    if (
      !recordSemanticKey(
        serverId = watched.serverId,
        isSmallRoom = isSmallRoom,
        isOwner = isOwner,
        senderId = semanticSenderId,
        msgKind = semanticKind,
        snippet = preview,
        msgTimeMs = msg.time,
        source = "qchat",
        isCatchUp = isCatchUp,
      )
    ) {
      return
    }

    val guestNick = stripGroupPrefix(
      userObj?.optString("nickName", "")?.trim().orEmpty()
        .ifBlank { msg.fromNick.trim() },
    )
    val title = if (isGuestIdol) {
      "${guestNick.ifBlank { "成员" }}（串门 ${watched.memberName.ifBlank { "房间" }}）"
    } else {
      val baseName = watched.memberName.trim()
        .ifBlank { guestNick }
        .ifBlank { "成员" }
      if (isSmallRoom) "$baseName · 小房间" else baseName
    }

    fireRoomNotification(watched, title, preview, dedupeKey, msg.channelId)
  }

  private fun resolveEffectiveMsgType(
    msg: NimQChatMessage,
    att: JSONObject?,
    ext: JSONObject?,
  ): String {
    val generic = setOf("", "CUSTOM", "QCHATCUSTOM", "100", "0")
    val candidates = arrayOf(
      att?.optString("messageType", ""),
      att?.optString("msgType", ""),
      ext?.optString("messageType", ""),
      ext?.optString("msgType", ""),
    )
    for (raw in candidates) {
      val upper = raw?.trim()?.uppercase(Locale.US).orEmpty()
      if (upper !in generic) return upper
    }
    return when (msg.type) {
      1 -> "IMAGE"
      2 -> "AUDIO"
      3 -> "VIDEO"
      6 -> "FILE"
      else -> "TEXT"
    }
  }

  private fun isHiddenControlMsgType(msgTypeStr: String): Boolean {
    val upper = msgTypeStr.trim().uppercase(Locale.US)
    if (upper.isEmpty()) return false
    if (upper.endsWith("_OPERATE")) return true
    return upper == "TEAM_VOICE" ||
      upper == "DELETE" ||
      upper == "DELETE_MSG" ||
      upper == "MSG_DELETE" ||
      upper == "DELETE_MESSAGE" ||
      upper == "TEAM_DELETE" ||
      upper == "REVOKE" ||
      upper == "RECALL" ||
      upper == "RECALL_MSG"
  }

  private fun tryHandlePublicFlipFastPath(
    msg: NimQChatMessage,
    ext: JSONObject?,
    watched: WatchedRoom,
    config: PushConfig,
    suppressNotify: Boolean = false,
  ): Boolean {
    val selfUid = config.selfUserId.trim()
    if (selfUid.isEmpty()) return false

    val attObj = parseJsonSafe(msg.attachment)
    val infoObj = findNestedFlipInfo(ext) ?: findNestedFlipInfo(attObj) ?: ext ?: attObj ?: return false

    val faipaiUser = infoObj.optJSONObject("faipaiUser")
      ?: ext?.optJSONObject("faipaiUser")
      ?: attObj?.optJSONObject("faipaiUser")
    val questionObj = infoObj.optJSONObject("question")
      ?: ext?.optJSONObject("question")
      ?: attObj?.optJSONObject("question")

    val questionUserId = sequenceOf(
      faipaiUser?.optString("userId", ""),
      faipaiUser?.optString("id", ""),
      questionObj?.optString("userId", ""),
      infoObj.optString("questionUserId", ""),
      infoObj.optString("askUserId", ""),
      ext?.optString("questionUserId", ""),
      attObj?.optString("questionUserId", ""),
    ).map { it?.trim().orEmpty() }.firstOrNull { it.isNotEmpty() && it != "null" && it != "0" }.orEmpty()

    if (questionUserId != selfUid) return false

    val questionId = sequenceOf(
      infoObj.optString("questionId", ""),
      questionObj?.optString("questionId", ""),
      questionObj?.optString("id", ""),
      ext?.optString("questionId", ""),
      attObj?.optString("questionId", ""),
    ).map { it?.trim().orEmpty() }.firstOrNull { it.isNotEmpty() && it != "null" && it != "0" }.orEmpty()

    if (questionId.isNotEmpty()) {
      val known = PushConfigStore.getKnownAnsweredFlipIds(this)
      if (known.contains(questionId)) return true
    }

    if (msg.time > 0L && System.currentTimeMillis() - msg.time > 2L * 60L * 60L * 1000L) {
      if (questionId.isNotEmpty()) {
        FlipReplyPoller.markFlipNotified(this, questionId)
      }
      return true
    }

    if (suppressNotify || PushNotifyModule.isViewingRoom(watched.memberId, watched.serverId, watched.ownerId, msg.channelId)) {
      if (questionId.isNotEmpty()) {
        FlipReplyPoller.markFlipNotified(this, questionId)
      }
      return true
    }

    val snippet = formatFlipSnippet(msg, ext, infoObj)
    val memberName = watched.memberName.ifBlank { "成员" }
    val posted = fireFlipNotification(
      questionId.ifBlank { msg.msgIdServer.ifBlank { msg.msgIdClient } },
      memberName,
      snippet,
      config,
      memberId = watched.memberId,
      serverId = watched.serverId,
      ownerId = watched.ownerId,
      channelId = msg.channelId,
    )
    if ((posted || isInQuietHours(config)) && questionId.isNotEmpty()) {
      FlipReplyPoller.markFlipNotified(this, questionId)
    }
    return true
  }

  private fun findNestedFlipInfo(root: JSONObject?): JSONObject? {
    if (root == null) return null
    val keys = arrayOf(
      "flipCardInfo",
      "filpCardInfo",
      "flipCardAudioInfo",
      "filpCardAudioInfo",
      "flipCardVideoInfo",
      "filpCardVideoInfo",
    )
    for (k in keys) {
      val obj = root.optJSONObject(k)
      if (obj != null) return obj
      val str = root.optString(k, "").trim()
      if (str.startsWith("{")) {
        parseJsonSafe(str)?.let { return it }
      }
    }
    val bodys = root.optString("bodys", "").trim()
    if (bodys.startsWith("{")) {
      val nested = parseJsonSafe(bodys)
      if (nested != null) {
        for (k in keys) {
          val obj = nested.optJSONObject(k)
          if (obj != null) return obj
        }
      }
    }
    return null
  }

  private fun formatFlipSnippet(msg: NimQChatMessage, ext: JSONObject?, info: JSONObject): String {
    val raw = sequenceOf(
      info.optString("answer", ""),
      info.optString("answerContent", ""),
      info.optString("answerText", ""),
      info.optString("replyText", ""),
      ext?.optString("answer", ""),
      ext?.optString("text", ""),
      msg.body,
    ).map { cleanPreviewText(it.orEmpty()) }.firstOrNull { it.isNotEmpty() }.orEmpty()
    return if (raw.isNotEmpty()) raw.take(120) else "成员在房间回复了你的翻牌提问"
  }

  private fun formatRoomMessagePreview(
    msg: NimQChatMessage,
    att: JSONObject?,
    ext: JSONObject?,
    msgTypeStr: String,
  ): String {
    val bodyObj = if (msg.body.trim().startsWith("{")) parseJsonSafe(msg.body) else null
    val bodySnippet = if (bodyObj != null) {
      cleanPreviewText(
        bodyObj.optJSONObject("replyInfo")?.optString("text", "").orEmpty()
          .ifBlank { bodyObj.optString("text", "") },
      )
    } else {
      cleanPreviewText(msg.body)
    }
    val attReplyText = cleanPreviewText(
      att?.optJSONObject("replyInfo")?.optString("text", "").orEmpty()
        .ifBlank { att?.optString("text", "").orEmpty() },
    )
    val extText = cleanPreviewText(ext?.optString("text", "").orEmpty())
    val replyText = cleanPreviewText(ext?.optString("replyText", "").orEmpty()).ifBlank { attReplyText }
    val fallbackSnippet = bodySnippet.ifBlank { attReplyText }.ifBlank { extText }

    return when {
      msgTypeStr == "IMAGE" || msg.type == 1 -> "[图片]"
      msgTypeStr == "AUDIO" || msg.type == 2 -> "[语音]"
      msgTypeStr == "VIDEO" || msg.type == 3 -> "[视频]"
      msgTypeStr == "EXPRESSIMAGE" || msgTypeStr == "EMOJI" -> "[表情]"
      msgTypeStr.startsWith("FLIPCARD") -> {
        val info = findNestedFlipInfo(ext) ?: findNestedFlipInfo(att) ?: att
        val snippet = if (info != null) {
          cleanPreviewText(
            info.optString("answer", "")
              .ifBlank { info.optString("answerText", "") }
              .ifBlank { info.optString("answerContent", "") },
          )
        } else {
          ""
        }.ifBlank { fallbackSnippet }
        if (snippet.isNotBlank()) "[翻牌回复] $snippet".take(120) else "[翻牌回复]"
      }
      msgTypeStr == "LIVEPUSH" -> {
        val liveTitle = cleanPreviewText(
          att?.optJSONObject("livePushInfo")?.optString("liveTitle", "").orEmpty()
            .ifBlank { ext?.optJSONObject("livePushInfo")?.optString("liveTitle", "").orEmpty() },
        ).ifBlank { fallbackSnippet }
        if (liveTitle.isNotBlank()) "[开播提醒] $liveTitle".take(120) else "[开播提醒]"
      }
      msgTypeStr == "REPLY" || msgTypeStr == "GIFTREPLY" -> {
        replyText.ifBlank { fallbackSnippet }.ifBlank { "[回复]" }.take(120)
      }
      else -> fallbackSnippet.take(120)
    }
  }

  private fun cleanPreviewText(raw: String): String {
    if (raw.isBlank()) return ""
    return raw
      .replace(Regex("<[^>]+>"), "")
      .replace(Regex("\\s+"), " ")
      .trim()
  }

  private fun findWatchedRoom(rooms: List<WatchedRoom>, serverId: String, channelId: String): WatchedRoom? {
    val sid = serverId.trim()
    val cid = channelId.trim()
    if (sid.isEmpty()) return null
    if (cid.isNotEmpty()) {
      rooms.firstOrNull { it.serverId == sid && (it.channelId == cid || it.smallChannelId == cid) }?.let { return it }
    }
    return rooms.firstOrNull { it.serverId == sid }
  }

  private fun isSeenMsgId(key: String): Boolean = synchronized(msgDedupeLock) {
    seenMsgIds.contains(key)
  }

  private fun recordSeenMsgId(key: String): Boolean {
    val snapshot: List<String>
    synchronized(msgDedupeLock) {
      if (seenMsgIds.contains(key)) return false
      seenMsgIds.add(key)
      while (seenMsgIds.size > MAX_SEEN_MSG_IDS) {
        val first = seenMsgIds.iterator().next()
        seenMsgIds.remove(first)
      }
      snapshot = seenMsgIds.toList()
    }
    PushConfigStore.saveSeenRoomMsgIds(this, snapshot)
    return true
  }

  private fun recordLivePollerNotified(memberId: String) {
    synchronized(msgDedupeLock) {
      deduplicator.recordLivePollerNotified(memberId)
    }
  }

  private fun wasLivePollerRecentlyNotified(ownerId: String, memberId: String): Boolean {
    return synchronized(msgDedupeLock) {
      deduplicator.wasLivePollerRecentlyNotified(ownerId, memberId)
    }
  }

  private fun triggerLiveFastPoll() {
    val now = System.currentTimeMillis()
    if (now - lastLiveFastPollAt < LIVE_FAST_POLL_THROTTLE_MS) return
    lastLiveFastPollAt = now
    scheduleOneShotFlipAndPmCheck(manualTrigger = false)
  }

  private fun recordSemanticKey(
    serverId: String,
    isSmallRoom: Boolean,
    isOwner: Boolean,
    senderId: String,
    msgKind: String,
    snippet: String,
    msgTimeMs: Long,
    source: String,
    isCatchUp: Boolean,
  ): Boolean = synchronized(msgDedupeLock) {
    deduplicator.shouldNotifyRoomMessage(
      serverId = serverId,
      isSmallRoom = isSmallRoom,
      isOwner = isOwner,
      senderId = senderId,
      msgKind = msgKind,
      snippet = snippet,
      msgTimeMs = msgTimeMs,
      source = source,
      isCatchUp = isCatchUp,
    )
  }

  private fun isInQuietHours(config: PushConfig): Boolean = Companion.isInQuietHours(config)

  private fun fireRoomNotification(
    watched: WatchedRoom,
    title: String,
    body: String,
    @Suppress("UNUSED_PARAMETER") dedupeKey: String,
    channelIdOverride: String = "",
  ) {
    if (!PushOemHelper.isPostNotificationsGranted(this)) return
    PushOemHelper.ensureChannels(this)
    val notifyId = nextNotificationId(this)
    val launchIntent = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
      putExtra("pushTarget", "room")
      putExtra("pushMemberId", watched.memberId)
      putExtra("pushServerId", watched.serverId)
      putExtra("pushChannelId", channelIdOverride.ifBlank { watched.channelId })
    }
    val contentIntent = PendingIntent.getActivity(
      this,
      notifyId,
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val notification = NotificationCompat.Builder(this, PushOemHelper.CHANNEL_ROOM_MSG)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setDefaults(NotificationCompat.DEFAULT_ALL)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setAutoCancel(true)
      .setContentIntent(contentIntent)
      .build()
    try {
      NotificationManagerCompat.from(this).notify(notifyId, notification)
    } catch (_: SecurityException) {
    }
  }

  private fun fireFlipNotification(
    questionId: String,
    memberName: String,
    preview: String,
    config: PushConfig,
    memberId: String = "",
    serverId: String = "",
    ownerId: String = "",
    channelId: String = "",
  ): Boolean {
    return postFlipNotification(
      this,
      questionId,
      memberName,
      preview,
      config,
      memberId = memberId,
      serverId = serverId,
      ownerId = ownerId,
      channelId = channelId,
    )
  }

  private fun fireAuthExpiredWarning() {
    if (!PushOemHelper.isPostNotificationsGranted(this)) return
    PushOemHelper.ensureChannels(this)
    val launchIntent = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
      putExtra("pushTarget", "settings")
    }
    val contentIntent = PendingIntent.getActivity(
      this,
      AUTH_WARN_NOTIFY_ID,
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val body = "口袋登录凭据已失效，实时推送与后台连接已暂停。请打开牙牙消息重新登录以恢复。"
    val notification = NotificationCompat.Builder(this, PushOemHelper.CHANNEL_FLIP_REPLY)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle("账号已在其他设备登录")
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setAutoCancel(true)
      .setContentIntent(contentIntent)
      .build()
    try {
      NotificationManagerCompat.from(this).notify(AUTH_WARN_NOTIFY_ID, notification)
    } catch (_: SecurityException) {
    }
  }

  private fun parseJsonSafe(raw: String?): JSONObject? {
    if (raw.isNullOrBlank()) return null
    val trimmed = raw.trim()
    if (!trimmed.startsWith("{")) return null
    return try {
      JSONObject(trimmed)
    } catch (_: Throwable) {
      null
    }
  }

  private fun registerNetworkCallback() {
    if (networkCallbackRegistered) return
    val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    try {
      cm.registerDefaultNetworkCallback(networkCallback)
      networkCallbackRegistered = true
    } catch (t: Throwable) {
      Log.w(TAG, "registerDefaultNetworkCallback failed: ${t.message}")
    }
  }

  private fun unregisterNetworkCallback() {
    if (!networkCallbackRegistered) return
    networkCallbackRegistered = false
    val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    try {
      cm.unregisterNetworkCallback(networkCallback)
    } catch (_: Throwable) {
    }
  }

  private fun registerScreenWakeReceiver() {
    if (screenReceiverRegistered) return
    val filter = IntentFilter().apply {
      addAction(Intent.ACTION_USER_PRESENT)
      addAction(Intent.ACTION_SCREEN_ON)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        addAction(PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED)
      }
      addAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        addAction(ConnectivityManager.ACTION_RESTRICT_BACKGROUND_CHANGED)
      }
    }
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        registerReceiver(screenWakeReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
      } else {
        registerReceiver(screenWakeReceiver, filter)
      }
      screenReceiverRegistered = true
    } catch (t: Throwable) {
      Log.w(TAG, "registerScreenWakeReceiver failed: ${t.message}")
    }
  }

  private fun unregisterScreenWakeReceiver() {
    if (!screenReceiverRegistered) return
    screenReceiverRegistered = false
    try {
      unregisterReceiver(screenWakeReceiver)
    } catch (_: Throwable) {
    }
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    super.onTaskRemoved(rootIntent)
    try {
      val cfg = PushConfigStore.load(this)
      if (
        !explicitStopRequested &&
          cfg.enabled &&
          PushConfigStore.hasAnyFeatureEnabled(cfg)
      ) {
        PushKeepAliveScheduler.scheduleImmediateResurrection(this, 3_000L)
        PushKeepAliveScheduler.ensureScheduled(this)
      }
    } catch (t: Throwable) {
      Log.w(TAG, "onTaskRemoved reschedule failed: ${t.message}")
    }
  }

  private fun stopSelfCleanly() {
    isRunning = false
    isInForeground = false
    synchronized(notifyUpdateLock) {
      lastKeepAliveTitle = ""
      lastKeepAliveText = ""
    }
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        stopForeground(STOP_FOREGROUND_REMOVE)
      } else {
        @Suppress("DEPRECATION")
        stopForeground(true)
      }
    } catch (_: Throwable) {
    }
    stopSelf()
  }

  override fun onDestroy() {
    isRunning = false
    isInForeground = false
    synchronized(notifyUpdateLock) {
      lastKeepAliveTitle = ""
      lastKeepAliveText = ""
    }
    if (activeInstance === this) activeInstance = null
    unregisterNetworkCallback()
    unregisterScreenWakeReceiver()
    pollFuture?.cancel(true)
    pollFuture = null
    watchdogFuture?.cancel(true)
    watchdogFuture = null
    try {
      pollExecutor?.shutdownNow()
    } catch (_: Throwable) {
    }
    pollExecutor = null
    try {
      watchdogExecutor?.shutdownNow()
    } catch (_: Throwable) {
    }
    watchdogExecutor = null
    try {
      spoolExecutor?.shutdownNow()
    } catch (_: Throwable) {
    }
    spoolExecutor = null
    synchronized(qchatCatchUpLock) {
      qchatCatchUpRetryFuture?.cancel(false)
      qchatCatchUpRetryFuture = null
      qchatCatchUpPendingRetry = false
    }
    try {
      qchatCatchUpExecutor?.shutdownNow()
    } catch (_: Throwable) {
    }
    qchatCatchUpExecutor = null
    stopGlobalFeedClient()
    if (nimAttached) {
      nimAttached = false
      resetQChatCatchUpState()
      NimQChatHub.detachBackground(qchatListener)
    }
    try {
      val cfg = PushConfigStore.load(this)
      if (
        !explicitStopRequested &&
          !foregroundPromotionFailed &&
          cfg.enabled &&
          PushConfigStore.hasAnyFeatureEnabled(cfg)
      ) {
        PushKeepAliveScheduler.scheduleImmediateResurrection(this, 5_000L)
      }
    } catch (_: Throwable) {
    }
    PushNotifyModule.emitStatusChanged()
    super.onDestroy()
  }
}

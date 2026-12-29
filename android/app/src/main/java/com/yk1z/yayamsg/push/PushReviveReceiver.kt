package com.yk1z.yayamsg.push

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import android.util.Log
import androidx.core.content.ContextCompat
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class PushReviveReceiver : BroadcastReceiver() {
  companion object {
    private const val TAG = "PushReviveReceiver"
    const val ACTION_HEARTBEAT = "com.yk1z.yayamsg.push.ACTION_HEARTBEAT"
    const val ACTION_RESURRECT = "com.yk1z.yayamsg.push.ACTION_RESURRECT"
    private const val WAKELOCK_TAG = "yaya:push-revive-rx"
    private const val WAKELOCK_TIMEOUT_MS = 9_000L
    private const val FALLBACK_TOTAL_BUDGET_MS = 7_000L
    private const val FALLBACK_HTTP_TIMEOUT_MS = 5_000

    internal fun acquireTimedWakeLock(
      context: Context,
      tag: String,
      timeoutMs: Long,
    ): PowerManager.WakeLock? {
      return try {
        val pm = context.applicationContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
          ?: return null
        pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, tag).apply {
          setReferenceCounted(false)
          acquire(timeoutMs)
        }
      } catch (t: Throwable) {
        Log.w(TAG, "acquireTimedWakeLock($tag) failed: ${t.message}")
        null
      }
    }

    internal fun releaseWakeLockQuietly(wakeLock: PowerManager.WakeLock?) {
      if (wakeLock == null) return
      try {
        if (wakeLock.isHeld) wakeLock.release()
      } catch (_: Throwable) {
      }
    }

    internal fun runDirectPollFallback(context: Context, config: PushConfig) {
      val appCtx = context.applicationContext
      if (!config.enabled) return
      val expiredTok = PushConfigStore.getAuthExpiredToken(appCtx)
      val authBlocked = expiredTok.isNotEmpty() && expiredTok == config.pocketToken
      val tasks = mutableListOf<Pair<String, () -> Unit>>()
      if (!authBlocked && config.flipNotifyEnabled && config.pocketToken.isNotBlank()) {
        tasks.add("yaya-revive-flip" to {
          try {
            val res = FlipReplyPoller.poll(
              context = appCtx,
              config = config,
              manualTrigger = false,
              onNewAnswer = { item ->
                PushKeepAliveService.postFlipNotification(
                  appCtx,
                  item.questionId,
                  item.memberName,
                  item.previewText,
                  config,
                )
              },
              connectTimeoutMs = FALLBACK_HTTP_TIMEOUT_MS,
              readTimeoutMs = FALLBACK_HTTP_TIMEOUT_MS,
            )
            if (res.authExpired && config.pocketToken.isNotBlank() &&
              PushConfigStore.load(appCtx).pocketToken == config.pocketToken
            ) {
              PushConfigStore.setAuthExpiredToken(appCtx, config.pocketToken)
            }
          } catch (t: Throwable) {
            Log.w(TAG, "Fallback flip poll failed: ${t.message}")
          }
        })
      }
      if (!authBlocked && config.pmNotifyEnabled && config.pocketToken.isNotBlank()) {
        tasks.add("yaya-revive-pm" to {
          try {
            val res = PrivateMessagePoller.poll(
              context = appCtx,
              config = config,
              manualTrigger = false,
              onNewPm = { item ->
                PushKeepAliveService.postPmNotification(appCtx, item, config)
              },
              connectTimeoutMs = FALLBACK_HTTP_TIMEOUT_MS,
              readTimeoutMs = FALLBACK_HTTP_TIMEOUT_MS,
            )
            if (res.authExpired && config.pocketToken.isNotBlank() &&
              PushConfigStore.load(appCtx).pocketToken == config.pocketToken
            ) {
              PushConfigStore.setAuthExpiredToken(appCtx, config.pocketToken)
            }
          } catch (t: Throwable) {
            Log.w(TAG, "Fallback PM poll failed: ${t.message}")
          }
        })
      }
      if (config.liveNotifyEnabled) {
        tasks.add("yaya-revive-live" to {
          try {
            LiveStartPoller.poll(
              context = appCtx,
              config = config,
              manualTrigger = false,
              onNewLive = { item ->
                PushKeepAliveService.postLiveNotification(appCtx, item, config)
              },
              connectTimeoutMs = FALLBACK_HTTP_TIMEOUT_MS,
              readTimeoutMs = FALLBACK_HTTP_TIMEOUT_MS,
            )
          } catch (t: Throwable) {
            Log.w(TAG, "Fallback live poll failed: ${t.message}")
          }
        })
      }
      if (tasks.isEmpty()) return
      // Run Flip, PM & Live polls concurrently within a strict total budget so goAsync never ANRs.
      val latch = CountDownLatch(tasks.size)
      for ((name, work) in tasks) {
        Thread({
          try {
            work()
          } finally {
            latch.countDown()
          }
        }, name).also { it.isDaemon = true; it.start() }
      }
      try {
        val completed = latch.await(FALLBACK_TOTAL_BUDGET_MS, TimeUnit.MILLISECONDS)
        if (!completed) {
          Log.w(TAG, "Fallback poll exceeded ${FALLBACK_TOTAL_BUDGET_MS}ms budget; finishing broadcast early")
        }
      } catch (_: InterruptedException) {
        Thread.currentThread().interrupt()
      }
      PushNotifyModule.emitStatusChanged()
    }
  }

  override fun onReceive(context: Context, intent: Intent?) {
    val action = intent?.action ?: return
    if (action != ACTION_HEARTBEAT && action != ACTION_RESURRECT) return

    val appCtx = context.applicationContext
    val cfg = try {
      PushConfigStore.load(appCtx)
    } catch (t: Throwable) {
      Log.w(TAG, "Failed to load push config on $action: ${t.message}")
      return
    }
    if (!cfg.enabled || !PushConfigStore.hasAnyFeatureEnabled(cfg)) {
      PushKeepAliveScheduler.cancelAll(appCtx)
      return
    }

    PushKeepAliveScheduler.ensureScheduled(appCtx)

    val wakeLock = acquireTimedWakeLock(appCtx, WAKELOCK_TAG, WAKELOCK_TIMEOUT_MS)
    var handOffWakeLock = false
    try {
      if (PushKeepAliveService.isRunning) {
        val wakeIntent = Intent(appCtx, PushKeepAliveService::class.java).apply {
          this.action = PushKeepAliveService.ACTION_HEARTBEAT_WAKE
        }
        try {
          appCtx.startService(wakeIntent)
        } catch (_: IllegalStateException) {
          try {
            ContextCompat.startForegroundService(appCtx, wakeIntent)
          } catch (t: Throwable) {
            Log.w(TAG, "heartbeat FGS wake failed: ${t.message}")
          }
        } catch (t: Throwable) {
          Log.w(TAG, "heartbeat wake failed: ${t.message}")
        }
        return
      }

      PushConfigStore.recordReviveAt(appCtx, System.currentTimeMillis())
      val startIntent = Intent(appCtx, PushKeepAliveService::class.java).apply {
        this.action = PushKeepAliveService.ACTION_START_OR_RELOAD
      }
      val fgsStarted = try {
        ContextCompat.startForegroundService(appCtx, startIntent)
        true
      } catch (t: Throwable) {
        Log.w(TAG, "Failed to resurrect FGS on $action: ${t.message}")
        false
      }

      val canDirectPoll =
        ((cfg.flipNotifyEnabled || cfg.pmNotifyEnabled) && cfg.pocketToken.isNotBlank()) ||
          cfg.liveNotifyEnabled
      if (!fgsStarted && canDirectPoll) {
        val pending = goAsync()
        val finished = AtomicBoolean(false)
        fun finishOnce() {
          if (finished.compareAndSet(false, true)) {
            releaseWakeLockQuietly(wakeLock)
            try {
              pending.finish()
            } catch (_: Throwable) {
            }
          }
        }
        handOffWakeLock = true
        try {
          Thread({
            try {
              runDirectPollFallback(appCtx, cfg)
            } catch (t: Throwable) {
              Log.w(TAG, "Receiver fallback poll crashed: ${t.message}")
            } finally {
              finishOnce()
            }
          }, "yaya-push-revive-fallback").also { it.isDaemon = true; it.start() }
        } catch (t: Throwable) {
          Log.w(TAG, "Failed to start fallback thread: ${t.message}")
          finishOnce()
        }
      }
    } finally {
      if (!handOffWakeLock) {
        releaseWakeLockQuietly(wakeLock)
      }
    }
  }
}

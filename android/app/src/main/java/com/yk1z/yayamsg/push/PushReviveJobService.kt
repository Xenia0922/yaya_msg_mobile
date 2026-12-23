package com.yk1z.yayamsg.push

import android.app.job.JobParameters
import android.app.job.JobService
import android.content.Intent
import android.util.Log
import androidx.core.content.ContextCompat

class PushReviveJobService : JobService() {
  companion object {
    private const val TAG = "PushReviveJobService"
    private const val WAKELOCK_TAG = "yaya:push-revive-job"
    private const val WAKELOCK_TIMEOUT_MS = 20_000L
  }

  override fun onStartJob(params: JobParameters?): Boolean {
    val cfg = try {
      PushConfigStore.load(this)
    } catch (t: Throwable) {
      Log.w(TAG, "Failed to load push config: ${t.message}")
      return false
    }
    if (!cfg.enabled || !PushConfigStore.hasAnyFeatureEnabled(cfg)) {
      PushKeepAliveScheduler.cancelAll(this)
      return false
    }

    PushKeepAliveScheduler.ensureScheduled(this)

    val wakeLock = PushReviveReceiver.acquireTimedWakeLock(this, WAKELOCK_TAG, WAKELOCK_TIMEOUT_MS)
    Thread({
      try {
        if (!PushKeepAliveService.isRunning) {
          PushConfigStore.recordReviveAt(this, System.currentTimeMillis())
          val startIntent = Intent(this, PushKeepAliveService::class.java).apply {
            action = PushKeepAliveService.ACTION_START_OR_RELOAD
          }
          val fgsStarted = try {
            ContextCompat.startForegroundService(this, startIntent)
            true
          } catch (t: Throwable) {
            Log.w(TAG, "JobService FGS start failed: ${t.message}")
            false
          }
          val canDirectPoll =
            ((cfg.flipNotifyEnabled || cfg.pmNotifyEnabled) && cfg.pocketToken.isNotBlank()) ||
              cfg.liveNotifyEnabled
          if (!fgsStarted && canDirectPoll) {
            PushReviveReceiver.runDirectPollFallback(this, cfg)
          }
        } else {
          val wakeIntent = Intent(this, PushKeepAliveService::class.java).apply {
            action = PushKeepAliveService.ACTION_HEARTBEAT_WAKE
          }
          try {
            startService(wakeIntent)
          } catch (_: IllegalStateException) {
            try {
              ContextCompat.startForegroundService(this, wakeIntent)
            } catch (t: Throwable) {
              Log.w(TAG, "JobService heartbeat FGS wake failed: ${t.message}")
            }
          } catch (t: Throwable) {
            Log.w(TAG, "JobService heartbeat wake failed: ${t.message}")
          }
        }
      } catch (t: Throwable) {
        Log.w(TAG, "JobService execution error: ${t.message}")
      } finally {
        PushReviveReceiver.releaseWakeLockQuietly(wakeLock)
        try {
          if (params != null) jobFinished(params, false)
        } catch (_: Throwable) {
        }
      }
    }, "yaya-push-revive-job").also { it.isDaemon = true; it.start() }

    return true
  }

  override fun onStopJob(params: JobParameters?): Boolean = true
}

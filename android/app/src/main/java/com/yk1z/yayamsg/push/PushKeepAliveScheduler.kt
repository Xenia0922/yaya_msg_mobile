package com.yk1z.yayamsg.push

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import android.util.Log

object PushKeepAliveScheduler {
  private const val TAG = "PushKeepAliveScheduler"

  const val HEARTBEAT_INTERVAL_MS = 12L * 60L * 1000L
  const val REALTIME_HEARTBEAT_INTERVAL_MS = 3L * 60L * 1000L
  const val JOB_ID_REVIVE = 914801
  const val JOB_INTERVAL_MS = 15L * 60L * 1000L
  const val REQ_CODE_HEARTBEAT = 914810
  const val REQ_CODE_RESURRECT = 914811

  private fun hasActiveNotifyFeature(config: PushConfig): Boolean {
    return config.enabled && PushConfigStore.hasAnyFeatureEnabled(config)
  }

  private fun buildReceiverPendingIntent(
    context: Context,
    action: String,
    requestCode: Int,
    flags: Int = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
  ): PendingIntent? {
    val intent = Intent(context, PushReviveReceiver::class.java).apply {
      this.action = action
    }
    return PendingIntent.getBroadcast(context, requestCode, intent, flags)
  }

  private fun hasPendingJob(js: JobScheduler): Boolean {
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        js.getPendingJob(JOB_ID_REVIVE) != null
      } else {
        js.allPendingJobs.any { it.id == JOB_ID_REVIVE }
      }
    } catch (_: Throwable) {
      false
    }
  }

  fun canScheduleExactAlarms(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
    return try {
      val am = context.applicationContext.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
      am?.canScheduleExactAlarms() == true
    } catch (_: Throwable) {
      false
    }
  }

  private fun scheduleWakeupAlarm(
    am: AlarmManager,
    context: Context,
    triggerAt: Long,
    pi: PendingIntent,
  ) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      if (canScheduleExactAlarms(context)) {
        try {
          am.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
          return
        } catch (_: SecurityException) {
          // Fall back to idle-safe inexact alarm when exact permission is revoked mid-flight.
        }
      }
      am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
    } else {
      try {
        am.setExact(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
      } catch (_: SecurityException) {
        am.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
      }
    }
  }

  fun ensureScheduled(context: Context) {
    val appCtx = context.applicationContext
    val cfg = try {
      PushConfigStore.load(appCtx)
    } catch (t: Throwable) {
      Log.w(TAG, "load config failed in ensureScheduled: ${t.message}")
      return
    }
    if (!hasActiveNotifyFeature(cfg)) {
      cancelAll(appCtx)
      return
    }

    val am = appCtx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
    if (am != null) {
      try {
        val heartbeatPi = buildReceiverPendingIntent(
          appCtx,
          PushReviveReceiver.ACTION_HEARTBEAT,
          REQ_CODE_HEARTBEAT,
        )
        if (heartbeatPi != null) {
          val wantsRealtimeRoom =
            cfg.roomNotifyEnabled && cfg.watchedRooms.isNotEmpty() && cfg.nimToken.isNotBlank()
          val intervalMs = if (wantsRealtimeRoom) REALTIME_HEARTBEAT_INTERVAL_MS else HEARTBEAT_INTERVAL_MS
          val triggerAt = SystemClock.elapsedRealtime() + intervalMs
          scheduleWakeupAlarm(am, appCtx, triggerAt, heartbeatPi)
        }
      } catch (t: Throwable) {
        Log.w(TAG, "Failed to schedule heartbeat alarm: ${t.message}")
      }
    }

    try {
      val js = appCtx.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler
      if (js != null && !hasPendingJob(js)) {
        val jobInfo = JobInfo.Builder(
          JOB_ID_REVIVE,
          ComponentName(appCtx, PushReviveJobService::class.java),
        )
          .setPeriodic(JOB_INTERVAL_MS)
          .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
          .setPersisted(true)
          .build()
        js.schedule(jobInfo)
      }
    } catch (t: Throwable) {
      Log.w(TAG, "Failed to schedule revive job: ${t.message}")
    }
  }

  fun scheduleImmediateResurrection(context: Context, delayMs: Long = 4_000L) {
    val appCtx = context.applicationContext
    val am = appCtx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
    try {
      val resurrectPi = buildReceiverPendingIntent(
        appCtx,
        PushReviveReceiver.ACTION_RESURRECT,
        REQ_CODE_RESURRECT,
      ) ?: return
      val triggerAt = SystemClock.elapsedRealtime() + delayMs.coerceAtLeast(1_000L)
      scheduleWakeupAlarm(am, appCtx, triggerAt, resurrectPi)
    } catch (t: Throwable) {
      Log.w(TAG, "Failed to schedule immediate resurrection: ${t.message}")
    }
  }

  fun cancelAll(context: Context) {
    val appCtx = context.applicationContext
    val am = appCtx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
    if (am != null) {
      val cancelFlags = PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
      try {
        buildReceiverPendingIntent(appCtx, PushReviveReceiver.ACTION_HEARTBEAT, REQ_CODE_HEARTBEAT, cancelFlags)?.let {
          am.cancel(it)
          it.cancel()
        }
      } catch (t: Throwable) {
        Log.w(TAG, "Failed to cancel heartbeat alarm: ${t.message}")
      }
      try {
        buildReceiverPendingIntent(appCtx, PushReviveReceiver.ACTION_RESURRECT, REQ_CODE_RESURRECT, cancelFlags)?.let {
          am.cancel(it)
          it.cancel()
        }
      } catch (t: Throwable) {
        Log.w(TAG, "Failed to cancel resurrect alarm: ${t.message}")
      }
    }

    try {
      val js = appCtx.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler
      js?.cancel(JOB_ID_REVIVE)
    } catch (t: Throwable) {
      Log.w(TAG, "Failed to cancel revive job: ${t.message}")
    }
  }

  fun isGuarded(context: Context): Boolean {
    val appCtx = context.applicationContext
    val js = appCtx.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler
    if (js != null && hasPendingJob(js)) return true
    return try {
      val flags = PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
      buildReceiverPendingIntent(appCtx, PushReviveReceiver.ACTION_HEARTBEAT, REQ_CODE_HEARTBEAT, flags) != null
    } catch (_: Throwable) {
      false
    }
  }
}

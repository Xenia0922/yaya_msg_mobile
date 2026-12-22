package com.yk1z.yayamsg.push

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.content.ContextCompat

class PushBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    val action = intent?.action ?: return
    if (
      action != Intent.ACTION_BOOT_COMPLETED &&
        action != Intent.ACTION_LOCKED_BOOT_COMPLETED &&
        action != Intent.ACTION_MY_PACKAGE_REPLACED &&
        action != "android.intent.action.QUICKBOOT_POWERON" &&
        action != "com.htc.intent.action.QUICKBOOT_POWERON"
    ) {
      return
    }
    val config = try {
      PushConfigStore.load(context)
    } catch (t: Throwable) {
      Log.w("PushBootReceiver", "Failed to load PushConfig on $action: ${t.message}")
      return
    }
    if (!config.enabled || !config.bootAutostart) return
    if (!config.roomNotifyEnabled && !config.flipNotifyEnabled && !config.pmNotifyEnabled) return

    try {
      PushKeepAliveScheduler.ensureScheduled(context)
    } catch (t: Throwable) {
      Log.w("PushBootReceiver", "Failed to schedule keep-alive on $action: ${t.message}")
    }

    try {
      val serviceIntent = Intent(context, PushKeepAliveService::class.java).apply {
        this.action = PushKeepAliveService.ACTION_START_OR_RELOAD
      }
      ContextCompat.startForegroundService(context, serviceIntent)
    } catch (t: Throwable) {
      Log.w("PushBootReceiver", "Failed to start PushKeepAliveService on $action: ${t.message}")
    }
  }
}

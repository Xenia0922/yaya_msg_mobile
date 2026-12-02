package com.yk1z.yayamsg

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

class LocalReminderReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val id = intent.getStringExtra(EXTRA_ID) ?: ""
    val title = intent.getStringExtra(EXTRA_TITLE) ?: "牙牙消息"
    val body = intent.getStringExtra(EXTRA_BODY) ?: ""
    val notifyId = intent.getIntExtra(EXTRA_NOTIFY_ID, id.hashCode() and 0x7fffffff)

    if (id.isNotEmpty()) {
      try {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val existing = prefs.getStringSet(KEY_ACTIVE_IDS, emptySet()) ?: emptySet()
        if (existing.contains(id)) {
          val updated = HashSet(existing)
          updated.remove(id)
          prefs.edit().putStringSet(KEY_ACTIVE_IDS, updated).apply()
        }
      } catch (_: Throwable) {}
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val granted = ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.POST_NOTIFICATIONS,
      ) == PackageManager.PERMISSION_GRANTED
      if (!granted) return
    }

    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
      ?: return

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(
        CHANNEL_ID,
        "翻牌到期提醒",
        NotificationManager.IMPORTANCE_DEFAULT,
      ).apply {
        description = "成员翻牌 7 天过期退回前的本地提醒"
      }
      manager.createNotificationChannel(channel)
    }

    val launchIntent = (context.packageManager.getLaunchIntentForPackage(context.packageName)
      ?: Intent(context, MainActivity::class.java)).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
    }
    val contentIntent = PendingIntent.getActivity(
      context,
      notifyId,
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val notification = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setAutoCancel(true)
      .setPriority(NotificationCompat.PRIORITY_DEFAULT)
      .setContentIntent(contentIntent)
      .build()

    try {
      NotificationManagerCompat.from(context).notify(notifyId, notification)
    } catch (_: SecurityException) {
    }
  }

  companion object {
    const val CHANNEL_ID = "yaya_flip_reminders"
    const val PREFS_NAME = "yaya_local_reminders"
    const val KEY_ACTIVE_IDS = "active_ids"
    const val EXTRA_ID = "reminder_id"
    const val EXTRA_TITLE = "reminder_title"
    const val EXTRA_BODY = "reminder_body"
    const val EXTRA_NOTIFY_ID = "reminder_notify_id"
  }
}

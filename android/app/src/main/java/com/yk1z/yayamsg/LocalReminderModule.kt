package com.yk1z.yayamsg

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class LocalReminderModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "LocalReminder"

  private fun requestCodeFor(id: String): Int {
    val masked = id.hashCode() and 0x7fffffff
    return if (masked == 0) 1 else masked
  }

  private fun buildPendingIntent(
    id: String,
    title: String,
    body: String,
    flags: Int,
  ): PendingIntent? {
    val reqCode = requestCodeFor(id)
    val intent = Intent(reactApplicationContext, LocalReminderReceiver::class.java).apply {
      action = "com.yk1z.yayamsg.LOCAL_REMINDER_$reqCode"
      putExtra(LocalReminderReceiver.EXTRA_ID, id)
      putExtra(LocalReminderReceiver.EXTRA_TITLE, title)
      putExtra(LocalReminderReceiver.EXTRA_BODY, body)
      putExtra(LocalReminderReceiver.EXTRA_NOTIFY_ID, reqCode)
    }
    return PendingIntent.getBroadcast(reactApplicationContext, reqCode, intent, flags)
  }

  @ReactMethod
  fun scheduleReminder(
    id: String,
    triggerAtMs: Double,
    title: String,
    body: String,
    promise: Promise,
  ) {
    val cleanId = id.trim()
    if (cleanId.isEmpty()) {
      promise.resolve(false)
      return
    }
    val triggerMs = triggerAtMs.toLong()
    if (triggerMs <= System.currentTimeMillis()) {
      promise.resolve(false)
      return
    }
    try {
      val alarmManager =
        reactApplicationContext.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
      if (alarmManager == null) {
        promise.resolve(false)
        return
      }
      val pending = buildPendingIntent(
        cleanId,
        title,
        body,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      if (pending == null) {
        promise.resolve(false)
        return
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerMs, pending)
      } else {
        alarmManager.set(AlarmManager.RTC_WAKEUP, triggerMs, pending)
      }

      val prefs = reactApplicationContext.getSharedPreferences(
        LocalReminderReceiver.PREFS_NAME,
        Context.MODE_PRIVATE,
      )
      val next = HashSet(prefs.getStringSet(LocalReminderReceiver.KEY_ACTIVE_IDS, emptySet()) ?: emptySet())
      next.add(cleanId)
      prefs.edit().putStringSet(LocalReminderReceiver.KEY_ACTIVE_IDS, next).apply()

      promise.resolve(true)
    } catch (e: Throwable) {
      promise.reject("REMINDER_SCHEDULE_ERR", e.message ?: "schedule reminder failed", e)
    }
  }

  @ReactMethod
  fun cancelReminder(id: String, promise: Promise) {
    val cleanId = id.trim()
    if (cleanId.isEmpty()) {
      promise.resolve(false)
      return
    }
    try {
      cancelSingle(cleanId)
      val prefs = reactApplicationContext.getSharedPreferences(
        LocalReminderReceiver.PREFS_NAME,
        Context.MODE_PRIVATE,
      )
      val existing = prefs.getStringSet(LocalReminderReceiver.KEY_ACTIVE_IDS, emptySet()) ?: emptySet()
      if (existing.contains(cleanId)) {
        val next = HashSet(existing)
        next.remove(cleanId)
        prefs.edit().putStringSet(LocalReminderReceiver.KEY_ACTIVE_IDS, next).apply()
      }
      promise.resolve(true)
    } catch (e: Throwable) {
      promise.reject("REMINDER_CANCEL_ERR", e.message ?: "cancel reminder failed", e)
    }
  }

  @ReactMethod
  fun cancelAllReminders(promise: Promise) {
    try {
      val prefs = reactApplicationContext.getSharedPreferences(
        LocalReminderReceiver.PREFS_NAME,
        Context.MODE_PRIVATE,
      )
      val existing = prefs.getStringSet(LocalReminderReceiver.KEY_ACTIVE_IDS, emptySet()) ?: emptySet()
      for (id in HashSet(existing)) {
        cancelSingle(id)
      }
      prefs.edit().remove(LocalReminderReceiver.KEY_ACTIVE_IDS).apply()
      promise.resolve(true)
    } catch (e: Throwable) {
      promise.reject("REMINDER_CANCEL_ALL_ERR", e.message ?: "cancel all reminders failed", e)
    }
  }

  private fun cancelSingle(id: String) {
    val alarmManager =
      reactApplicationContext.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
    val pending = buildPendingIntent(
      id,
      "",
      "",
      PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
    )
    if (pending != null) {
      alarmManager.cancel(pending)
      pending.cancel()
    }
  }
}

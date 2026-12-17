package com.yk1z.yayamsg

import android.content.ActivityNotFoundException
import android.content.Intent
import android.provider.CalendarContract
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * 免权限拉起系统日历插入行程/公演日程。
 */
class CalendarExportModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "CalendarExport"

  @ReactMethod
  fun insertEvent(
    title: String,
    startMs: Double,
    endMs: Double,
    location: String?,
    description: String?,
    allDay: Boolean,
    promise: Promise,
  ) {
    try {
      val cleanTitle = title.trim()
      if (cleanTitle.isEmpty()) {
        promise.reject("CALENDAR_INVALID_TITLE", "日程标题为空")
        return
      }
      val begin = startMs.toLong()
      if (begin <= 0L) {
        promise.reject("CALENDAR_INVALID_TIME", "日程开始时间无效")
        return
      }
      val end = if (endMs.toLong() > begin) endMs.toLong() else begin + 2 * 3600 * 1000L

      val intent = Intent(Intent.ACTION_INSERT).apply {
        data = CalendarContract.Events.CONTENT_URI
        putExtra(CalendarContract.Events.TITLE, cleanTitle)
        putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, begin)
        putExtra(CalendarContract.EXTRA_EVENT_END_TIME, end)
        putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, allDay)
        val loc = location?.trim().orEmpty()
        if (loc.isNotEmpty()) putExtra(CalendarContract.Events.EVENT_LOCATION, loc)
        val desc = description?.trim().orEmpty()
        if (desc.isNotEmpty()) putExtra(CalendarContract.Events.DESCRIPTION, desc)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      reactApplicationContext.startActivity(intent)
      promise.resolve(true)
    } catch (_: ActivityNotFoundException) {
      promise.reject("NO_CALENDAR_APP", "当前设备未找到可用的系统日历应用")
    } catch (t: Throwable) {
      promise.reject("CALENDAR_EXPORT_FAILED", t.message ?: "无法打开系统日历", t)
    }
  }
}

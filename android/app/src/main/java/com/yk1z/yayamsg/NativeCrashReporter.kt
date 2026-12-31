package com.yk1z.yayamsg

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs

data class NativeCrashRecord(
  val id: String,
  val t: Long,
  val level: String,
  val ctx: String,
  val msg: String,
  val stack: String?,
)

object NativeCrashReporter {
  private const val TAG = "YayaNativeCrash"
  private const val CRASH_QUEUE_FILE = "yaya_native_crash_queue.json"
  private const val PREFS_NAME = "yaya_native_crash_prefs"
  private const val KEY_LAST_EXIT_TS = "last_seen_exit_ts"
  private const val MAX_QUEUED_CRASHES = 10
  private const val MAX_STACK_CHARS = 4000
  private const val MAX_TRACE_CHARS = 3500
  private const val MAX_EXIT_REASONS = 12
  private const val JAVA_CRASH_DEDUPE_WINDOW_MS = 5_000L

  private val installed = AtomicBoolean(false)
  private val fileLock = Any()

  @Volatile
  private var appContext: Context? = null

  @Volatile
  private var cachedDeviceSummary: String? = null

  fun install(context: Context) {
    val appCtx = context.applicationContext ?: context
    appContext = appCtx
    if (!installed.compareAndSet(false, true)) return

    val previousHandler = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
      try {
        persistUncaughtException(appCtx, thread, throwable)
      } catch (_: Throwable) {
      }
      if (previousHandler != null) {
        previousHandler.uncaughtException(thread, throwable)
      } else {
        android.os.Process.killProcess(android.os.Process.myPid())
        System.exit(10)
      }
    }
  }

  fun getDeviceBuildSummary(): String {
    cachedDeviceSummary?.let { return it }
    val brand = Build.BRAND?.trim().orEmpty()
    val model = Build.MODEL?.trim().orEmpty()
    val devicePart = when {
      brand.isEmpty() -> model
      model.isEmpty() -> brand
      model.startsWith(brand, ignoreCase = true) -> model
      else -> "$brand $model"
    }
    val romTag = detectRomLabel()
    val parts = ArrayList<String>(4)
    if (devicePart.isNotEmpty()) parts.add(devicePart)
    if (romTag.isNotEmpty()) parts.add(romTag)
    parts.add("Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
    val summary = parts.joinToString(" · ")
    cachedDeviceSummary = summary
    return summary
  }

  internal fun detectRomLabel(): String {
    val harmonyVer = getSystemProperty("hw_sc.build.platform.version")
    if (harmonyVer.isNotEmpty()) return "HarmonyOS $harmonyVer"
    val emuiVer = getSystemProperty("ro.build.version.emui")
    if (emuiVer.isNotEmpty()) return emuiVer
    val hyperOsVer = getSystemProperty("ro.mi.os.version.name")
    if (hyperOsVer.isNotEmpty()) return "HyperOS $hyperOsVer"
    val miuiVer = getSystemProperty("ro.miui.ui.version.name")
    if (miuiVer.isNotEmpty()) return "MIUI $miuiVer"
    val colorOsVer = getSystemProperty("ro.build.version.oplusrom")
      .ifEmpty { getSystemProperty("ro.build.version.opporom") }
    if (colorOsVer.isNotEmpty()) return "ColorOS $colorOsVer"
    val originOsVer = getSystemProperty("ro.vivo.os.build.display.id")
    if (originOsVer.isNotEmpty()) return originOsVer
    val magicOsVer = getSystemProperty("ro.build.version.magic")
    if (magicOsVer.isNotEmpty()) return "MagicOS $magicOsVer"
    return ""
  }

  private fun getSystemProperty(key: String): String {
    return try {
      val cls = Class.forName("android.os.SystemProperties")
      val get = cls.getMethod("get", String::class.java, String::class.java)
      (get.invoke(null, key, "") as? String)?.trim().orEmpty()
    } catch (_: Throwable) {
      ""
    }
  }

  private fun persistUncaughtException(context: Context, thread: Thread, throwable: Throwable) {
    val now = System.currentTimeMillis()
    val pid = android.os.Process.myPid()
    val exClass = throwable.javaClass.name
    val exMsg = throwable.message?.trim().orEmpty()
    val summary = getDeviceBuildSummary()
    val msg = buildString {
      append("[Native Java Crash] thread=").append(thread.name)
      append(" pid=").append(pid)
      append(" · ").append(exClass)
      if (exMsg.isNotEmpty()) {
        append(": ").append(exMsg.take(300))
      }
      if (summary.isNotEmpty()) {
        append(" (").append(summary).append(")")
      }
    }
    val rawStack = Log.getStackTraceString(throwable).trim()
    val stack = if (rawStack.length > MAX_STACK_CHARS) {
      rawStack.substring(0, MAX_STACK_CHARS) + "\n... (truncated)"
    } else {
      rawStack.ifEmpty { null }
    }
    val record = NativeCrashRecord(
      id = "java-$now-$pid",
      t = now,
      level = "crash",
      ctx = "native.uncaught",
      msg = msg,
      stack = stack,
    )
    appendCrashRecord(context, record)
  }

  private fun appendCrashRecord(context: Context, record: NativeCrashRecord) {
    synchronized(fileLock) {
      val file = File(context.filesDir, CRASH_QUEUE_FILE)
      val arr = readQueueArrayLocked(file)
      arr.put(recordToJson(record))
      val trimmed = trimJsonArray(arr, MAX_QUEUED_CRASHES)
      val tmp = File(context.filesDir, "$CRASH_QUEUE_FILE.tmp")
      tmp.writeText(trimmed.toString(), Charsets.UTF_8)
      if (!tmp.renameTo(file)) {
        file.writeText(trimmed.toString(), Charsets.UTF_8)
        tmp.delete()
      }
    }
  }

  fun consumePendingReports(context: Context): List<NativeCrashRecord> {
    val appCtx = context.applicationContext ?: context
    val javaRecords = drainQueuedJavaCrashes(appCtx)
    val javaTimestamps = javaRecords.map { it.t }
    val exitRecords = collectNewHistoricalExitReasons(appCtx, javaTimestamps)
    return (javaRecords + exitRecords).sortedBy { it.t }
  }

  private fun drainQueuedJavaCrashes(context: Context): List<NativeCrashRecord> {
    val out = ArrayList<NativeCrashRecord>()
    synchronized(fileLock) {
      val file = File(context.filesDir, CRASH_QUEUE_FILE)
      if (!file.exists()) return out
      val arr = readQueueArrayLocked(file)
      for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i) ?: continue
        val msg = obj.optString("msg", "").trim()
        if (msg.isEmpty()) continue
        out.add(
          NativeCrashRecord(
            id = obj.optString("id", "java-$i"),
            t = obj.optLong("t", System.currentTimeMillis()),
            level = obj.optString("level", "crash"),
            ctx = obj.optString("ctx", "native.uncaught"),
            msg = msg,
            stack = obj.optString("stack", "").ifEmpty { null },
          ),
        )
      }
      file.delete()
    }
    return out
  }

  private fun collectNewHistoricalExitReasons(
    context: Context,
    javaCrashTimestamps: List<Long>,
  ): List<NativeCrashRecord> {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return emptyList()
    val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return emptyList()
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val lastSeenTs = prefs.getLong(KEY_LAST_EXIT_TS, 0L)

    val infos = try {
      am.getHistoricalProcessExitReasons(context.packageName, 0, MAX_EXIT_REASONS)
    } catch (e: Throwable) {
      Log.w(TAG, "getHistoricalProcessExitReasons failed: ${e.message}")
      return emptyList()
    }
    if (infos.isNullOrEmpty()) return emptyList()

    var newestTs = lastSeenTs
    val results = ArrayList<NativeCrashRecord>()
    val deviceSummary = getDeviceBuildSummary()

    for (info in infos) {
      val ts = info.timestamp
      if (ts <= lastSeenTs) continue
      if (ts > newestTs) newestTs = ts

      val classification = classifyExitReason(info.reason) ?: continue
      if (
        info.reason == ApplicationExitInfo.REASON_CRASH &&
        javaCrashTimestamps.any { abs(it - ts) <= JAVA_CRASH_DEDUPE_WINDOW_MS }
      ) {
        continue
      }

      val pssMb = if (info.pss > 0L) String.format(java.util.Locale.US, "%.1fMB", info.pss / 1024.0) else ""
      val rssMb = if (info.rss > 0L) String.format(java.util.Locale.US, "%.1fMB", info.rss / 1024.0) else ""
      val signalName = formatSignalIfApplicable(info.reason, info.status)
      val desc = info.description?.trim().orEmpty()
      val msg = buildString {
        append("[系统退因] ").append(classification.label)
        if (signalName.isNotEmpty()) append(" (").append(signalName).append(")")
        append(" · pid=").append(info.pid)
        if (!info.processName.isNullOrBlank()) append(" proc=").append(info.processName)
        if (pssMb.isNotEmpty()) {
          append(" · PSS=").append(pssMb)
          if (rssMb.isNotEmpty()) append("/RSS=").append(rssMb)
        }
        if (desc.isNotEmpty()) append(" · ").append(desc.take(280))
        if (deviceSummary.isNotEmpty()) append(" [").append(deviceSummary).append("]")
      }
      val trace = readExitTraceExcerpt(info)
      results.add(
        NativeCrashRecord(
          id = "exit-$ts-${info.pid}-${info.reason}",
          t = ts,
          level = classification.level,
          ctx = "native.exit",
          msg = msg,
          stack = trace,
        ),
      )
    }

    if (newestTs > lastSeenTs) {
      prefs.edit().putLong(KEY_LAST_EXIT_TS, newestTs).apply()
    }
    return results
  }

  internal data class ExitClassification(val level: String, val label: String)

  internal fun classifyExitReason(reason: Int): ExitClassification? {
    return when (reason) {
      4 -> ExitClassification("crash", "Java/Kotlin 未捕获崩溃 (REASON_CRASH)")
      5 -> ExitClassification("crash", "C++/JNI 原生崩溃 (REASON_CRASH_NATIVE)")
      6 -> ExitClassification("crash", "应用无响应 (REASON_ANR)")
      3 -> ExitClassification("crash", "内存不足被系统强杀 (REASON_LOW_MEMORY)")
      9 -> ExitClassification("crash", "资源占用超限被系统终止 (REASON_EXCESSIVE_RESOURCE_USAGE)")
      2 -> ExitClassification("crash", "收到系统致命信号终止 (REASON_SIGNALED)")
      7 -> ExitClassification("crash", "进程初始化失败 (REASON_INITIALIZATION_FAILURE)")
      14 -> ExitClassification("warn", "后台冻结被系统终止 (REASON_FREEZER)")
      else -> null
    }
  }

  internal fun formatSignalIfApplicable(reason: Int, status: Int): String {
    if (reason != 5 && reason != 2) return ""
    if (status <= 0) return ""
    return when (status) {
      4 -> "SIGILL(4)"
      6 -> "SIGABRT(6)"
      7 -> "SIGBUS(7)"
      8 -> "SIGFPE(8)"
      9 -> "SIGKILL(9)"
      11 -> "SIGSEGV(11)"
      15 -> "SIGTERM(15)"
      else -> "sig=$status"
    }
  }

  private fun readExitTraceExcerpt(info: ApplicationExitInfo): String? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
    return try {
      val stream = info.traceInputStream ?: return null
      stream.use { input ->
        BufferedReader(InputStreamReader(input, Charsets.UTF_8)).use { reader ->
          val sb = StringBuilder()
          val buf = CharArray(512)
          while (sb.length < MAX_TRACE_CHARS) {
            val toRead = minOf(buf.size, MAX_TRACE_CHARS - sb.length)
            val n = reader.read(buf, 0, toRead)
            if (n <= 0) break
            sb.append(buf, 0, n)
          }
          val text = sb.toString().trim()
          if (text.isEmpty()) null else if (sb.length >= MAX_TRACE_CHARS) "$text\n... (truncated)" else text
        }
      }
    } catch (_: Throwable) {
      null
    }
  }

  private fun readQueueArrayLocked(file: File): JSONArray {
    if (!file.exists()) return JSONArray()
    return try {
      val raw = file.readText(Charsets.UTF_8)
      if (raw.isBlank()) JSONArray() else JSONArray(raw)
    } catch (_: Throwable) {
      JSONArray()
    }
  }

  private fun trimJsonArray(arr: JSONArray, maxItems: Int): JSONArray {
    if (arr.length() <= maxItems) return arr
    val out = JSONArray()
    for (i in (arr.length() - maxItems) until arr.length()) {
      out.put(arr.get(i))
    }
    return out
  }

  private fun recordToJson(r: NativeCrashRecord): JSONObject {
    return JSONObject().apply {
      put("id", r.id)
      put("t", r.t)
      put("level", r.level)
      put("ctx", r.ctx)
      put("msg", r.msg)
      if (!r.stack.isNullOrEmpty()) put("stack", r.stack)
    }
  }
}

package com.yk1z.yayamsg.push

import android.content.Context
import android.util.Base64
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.atomic.AtomicBoolean

object FlipReplyPoller {
  private const val LIST_URL = "https://pocketapi.48.cn/idolanswer/api/idolanswer/v1/user/question/list"
  private const val PA_SALT = "ejrw9u345h32u@#&%^#G"
  private const val PA_SUFFIX = "2021060901"
  internal const val UA_ANDROID_POCKET48 =
    "PocketFans201807/7.1.45_26102701 (SM-G9730:Android 12;Samsung V417IR release-keys)"
  internal const val UA_ANDROID_SEINE48 =
    "PocketFans201807/1.3.5_26102601 (SM-G9730:Android 12;Samsung V417IR release-keys)"
  internal const val UA_ANDROID = UA_ANDROID_POCKET48
  private const val DEFAULT_HEX_DEVICE_ID = "7b93dfd0472f4736a628e85fae086486"
  private const val MAX_EMPTY_DEVICE_TOKENS = 16
  private val TOKEN_PARSE_ERROR_RE = Regex("token.*(解析|parse)", RegexOption.IGNORE_CASE)
  private const val MAX_FLIP_NOTIFY_AGE_MS = 24L * 60L * 60L * 1000L
  private const val MAX_PENDING_TRANSITION_AGE_MS = 48L * 60L * 60L * 1000L
  private const val MAX_QUESTION_AGE_FOR_UNKNOWN_ATIME_MS = 8L * 24L * 60L * 60L * 1000L
  private const val BASELINE_CLOCK_SKEW_MS = 10L * 60L * 1000L
  private const val IDLE_DISCOVERY_INTERVAL_MS = 15L * 60L * 1000L

  private val secureRandom = SecureRandom()
  private val pollInFlight = AtomicBoolean(false)
  private val emptyDeviceTokens = LinkedHashSet<String>()

  internal data class PocketHttpResponse(
    val httpCode: Int,
    val responseText: String,
    val root: JSONObject?,
    val jsonStatus: Int,
    val message: String,
    val success: Boolean,
  )

  data class AnsweredFlipItem(
    val questionId: String,
    val memberName: String,
    val previewText: String,
    val answerTime: Long,
  )

  data class PollResult(
    val ok: Boolean,
    val skipped: Boolean = false,
    val authExpired: Boolean = false,
    val newlyAnswered: List<AnsweredFlipItem> = emptyList(),
    val pendingCount: Int = 0,
    val error: String = "",
    val checkedAt: Long = System.currentTimeMillis(),
  )

  private fun toLowerHex(bytes: ByteArray): String {
    val hex = "0123456789abcdef"
    val out = CharArray(bytes.size * 2)
    for (i in bytes.indices) {
      val v = bytes[i].toInt() and 0xff
      out[i * 2] = hex[v ushr 4]
      out[i * 2 + 1] = hex[v and 0x0f]
    }
    return String(out)
  }

  private fun md5Hex(input: String): String {
    val digest = MessageDigest.getInstance("MD5").digest(input.toByteArray(Charsets.UTF_8))
    return toLowerHex(digest)
  }

  fun generatePa(): String {
    val ts = System.currentTimeMillis().toString()
    val randBytes = ByteArray(16)
    secureRandom.nextBytes(randBytes)
    val rand32 = toLowerHex(randBytes)
    val md5 = md5Hex(ts + rand32 + PA_SALT)
    val payload = ts + rand32 + md5 + PA_SUFFIX
    return Base64.encodeToString(payload.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
  }

  internal fun normalizeClientProfile(raw: String?): String {
    return if (raw?.trim()?.equals("seine48", ignoreCase = true) == true) "seine48" else "pocket48"
  }

  internal fun buildUserAgent(clientProfile: String = "pocket48"): String {
    return if (normalizeClientProfile(clientProfile) == "seine48") {
      UA_ANDROID_SEINE48
    } else {
      UA_ANDROID_POCKET48
    }
  }

  private fun isRememberedEmptyDeviceToken(token: String): Boolean = synchronized(emptyDeviceTokens) {
    emptyDeviceTokens.contains(token)
  }

  private fun rememberEmptyDeviceToken(token: String) {
    val clean = token.trim()
    if (clean.isEmpty()) return
    synchronized(emptyDeviceTokens) {
      emptyDeviceTokens.remove(clean)
      while (emptyDeviceTokens.size >= MAX_EMPTY_DEVICE_TOKENS) {
        val oldest = emptyDeviceTokens.iterator().next()
        emptyDeviceTokens.remove(oldest)
      }
      emptyDeviceTokens.add(clean)
    }
  }

  private fun resolveHexDeviceId(raw: String): String {
    val cleaned = raw.trim().replace(Regex("[^a-zA-Z0-9]"), "")
    if (cleaned.isEmpty()) return DEFAULT_HEX_DEVICE_ID
    if (cleaned.length >= 16 && cleaned.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) {
      return cleaned.lowercase(Locale.US)
    }
    val sb = StringBuilder(16)
    val slice = cleaned.take(16)
    for (c in slice) {
      sb.append((c.code % 16).toString(16))
    }
    while (sb.length < 16) sb.append('0')
    return sb.toString()
  }

  internal fun buildAppInfoHeader(
    pocketDeviceId: String,
    clientProfile: String = "pocket48",
    allowEmptyDeviceId: Boolean = false,
  ): String {
    val isSeine = normalizeClientProfile(clientProfile) == "seine48"
    val hexId = if (allowEmptyDeviceId) "" else resolveHexDeviceId(pocketDeviceId)
    return JSONObject().apply {
      put("IMEI", hexId)
      put("deviceId", hexId)
      put("appName", if (isSeine) "seine48" else "pocket48")
      put("appVersion", if (isSeine) "1.3.5" else "7.1.45")
      if (isSeine) {
        put("appBuild", 26102601)
      } else {
        put("appBuild", "26102701")
      }
      put("deviceName", "SM-G9730")
      put("osType", "android")
      put("osVersion", "12")
      put("phoneName", "SM-G9730")
      put("phoneSystemVersion", "12")
      put("vendor", "Samsung")
    }.toString()
  }

  internal fun isDeviceMismatchTokenError(message: String): Boolean {
    val trimmed = message.trim()
    if (trimmed.isEmpty()) return false
    return TOKEN_PARSE_ERROR_RE.containsMatchIn(trimmed)
  }

  internal fun applyPocketProfileHeaders(
    conn: HttpURLConnection,
    token: String,
    pocketDeviceId: String,
    clientProfile: String,
    emptyDeviceId: Boolean = false,
  ) {
    val normalizedProfile = normalizeClientProfile(clientProfile)
    conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8")
    conn.setRequestProperty("User-Agent", buildUserAgent(normalizedProfile))
    conn.setRequestProperty("Accept-Language", "zh-Hans-CN;q=1")
    conn.setRequestProperty("Accept", "*/*")
    conn.setRequestProperty(
      "appInfo",
      buildAppInfoHeader(pocketDeviceId, normalizedProfile, allowEmptyDeviceId = emptyDeviceId),
    )
    if (normalizedProfile == "seine48") {
      conn.setRequestProperty("X-Custom-Device-Type", "ANDROID")
    }
    if (token.isNotEmpty()) {
      conn.setRequestProperty("token", token)
    }
    conn.setRequestProperty("pa", generatePa())
  }

  private fun executePocketPostOnce(
    url: String,
    bodyBytes: ByteArray,
    token: String,
    pocketDeviceId: String,
    clientProfile: String,
    emptyDeviceId: Boolean,
    connectTimeoutMs: Int,
    readTimeoutMs: Int,
  ): PocketHttpResponse {
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL(url).openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = connectTimeoutMs.coerceIn(1_000, 15_000)
        readTimeout = readTimeoutMs.coerceIn(1_000, 15_000)
        doOutput = true
        applyPocketProfileHeaders(
          conn = this,
          token = token,
          pocketDeviceId = pocketDeviceId,
          clientProfile = clientProfile,
          emptyDeviceId = emptyDeviceId,
        )
      }
      conn.outputStream.use { it.write(bodyBytes) }
      val httpCode = conn.responseCode
      val stream = if (httpCode in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)
      val responseText = stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
      if (httpCode == 401) {
        return PocketHttpResponse(httpCode, responseText, null, 401, "", false)
      }
      val root = JSONObject(responseText)
      val jsonStatus = root.optInt("status", httpCode)
      val message = root.optString("message", "").trim()
      val success = root.optBoolean("success", jsonStatus == 200)
      PocketHttpResponse(httpCode, responseText, root, jsonStatus, message, success)
    } finally {
      try { conn?.disconnect() } catch (_: Throwable) {}
    }
  }

  internal fun postPocketJsonWithRetry(
    url: String,
    bodyBytes: ByteArray,
    config: PushConfig,
    includeToken: Boolean = true,
    connectTimeoutMs: Int = 12_000,
    readTimeoutMs: Int = 12_000,
  ): PocketHttpResponse {
    val token = if (includeToken) config.pocketToken.trim() else ""
    val baseProfile = normalizeClientProfile(config.pocketClientProfile)
    val initialEmptyDevice = token.isNotEmpty() && isRememberedEmptyDeviceToken(token)
    val first = executePocketPostOnce(
      url = url,
      bodyBytes = bodyBytes,
      token = token,
      pocketDeviceId = config.pocketDeviceId,
      clientProfile = baseProfile,
      emptyDeviceId = initialEmptyDevice,
      connectTimeoutMs = connectTimeoutMs,
      readTimeoutMs = readTimeoutMs,
    )
    if (
      token.isEmpty() ||
      first.httpCode == 401 ||
      (first.success && first.jsonStatus == 200) ||
      !isDeviceMismatchTokenError(first.message)
    ) {
      return first
    }

    var latest = first
    if (!initialEmptyDevice) {
      val retryEmpty = runCatching {
        executePocketPostOnce(
          url = url,
          bodyBytes = bodyBytes,
          token = token,
          pocketDeviceId = config.pocketDeviceId,
          clientProfile = baseProfile,
          emptyDeviceId = true,
          connectTimeoutMs = connectTimeoutMs,
          readTimeoutMs = readTimeoutMs,
        )
      }.getOrNull() ?: return first
      if (retryEmpty.success && retryEmpty.jsonStatus == 200) {
        rememberEmptyDeviceToken(token)
        return retryEmpty
      }
      latest = retryEmpty
    }

    if (baseProfile == "pocket48" && isDeviceMismatchTokenError(latest.message)) {
      val retrySeine = runCatching {
        executePocketPostOnce(
          url = url,
          bodyBytes = bodyBytes,
          token = token,
          pocketDeviceId = config.pocketDeviceId,
          clientProfile = "seine48",
          emptyDeviceId = true,
          connectTimeoutMs = connectTimeoutMs,
          readTimeoutMs = readTimeoutMs,
        )
      }.getOrNull() ?: return latest
      if (retrySeine.success && retrySeine.jsonStatus == 200) {
        rememberEmptyDeviceToken(token)
      }
      return retrySeine
    }
    return latest
  }

  private fun extractListArray(root: JSONObject): JSONArray? {
    val content = root.opt("content")
    if (content is JSONObject) {
      content.optJSONArray("data")?.let { return it }
      content.optJSONArray("list")?.let { return it }
    } else if (content is JSONArray) {
      return content
    }
    val data = root.opt("data")
    if (data is JSONObject) {
      data.optJSONArray("list")?.let { return it }
      data.optJSONArray("data")?.let { return it }
    } else if (data is JSONArray) {
      return data
    }
    return null
  }

  internal fun isAuthExpiredError(httpCode: Int, jsonStatus: Int, message: String): Boolean {
    if (httpCode == 401 || jsonStatus == 401 || jsonStatus in 401000..401999) return true
    if (isDeviceMismatchTokenError(message)) return false
    val lower = message.lowercase(Locale.US)
    val hasAuthSubject =
      lower.contains("token") ||
        message.contains("登录") ||
        message.contains("鉴权")
    if (!hasAuthSubject) return false
    return message.contains("失效") ||
      message.contains("过期") ||
      message.contains("无效") ||
      message.contains("重新登录") ||
      lower.contains("invalid") ||
      lower.contains("expired") ||
      lower.contains("unauthorized")
  }

  internal fun probePocketTokenExpired(config: PushConfig, timeoutMs: Int = 6_000): Boolean {
    val token = config.pocketToken.trim()
    if (token.isEmpty()) return false
    return try {
      val safeTimeout = timeoutMs.coerceIn(1_000, 15_000)
      val bodyBytes = """{"status":0,"beginLimit":0,"limit":1,"memberId":""}""".toByteArray(Charsets.UTF_8)
      val res = postPocketJsonWithRetry(
        url = LIST_URL,
        bodyBytes = bodyBytes,
        config = config,
        includeToken = true,
        connectTimeoutMs = safeTimeout,
        readTimeoutMs = safeTimeout,
      )
      if (res.httpCode == 401) return true
      if (!res.success || res.jsonStatus != 200) {
        isAuthExpiredError(res.httpCode, res.jsonStatus, res.message)
      } else {
        false
      }
    } catch (_: Throwable) {
      false
    }
  }

  private fun parseStatusInt(item: JSONObject): Int {
    val raw = item.opt("status") ?: return 0
    return when (raw) {
      is Number -> raw.toInt()
      is String -> raw.trim().toIntOrNull() ?: 0
      else -> 0
    }
  }

  private fun parseQuestionId(item: JSONObject): String {
    for (key in arrayOf("questionId", "id", "qid")) {
      val v = item.optString(key, "").trim()
      if (v.isNotEmpty() && v != "null" && v != "0") return v
    }
    return ""
  }

  private fun parseMemberName(item: JSONObject): String {
    val base = item.optJSONObject("baseUserInfo")
    val star = item.optJSONObject("starInfo")
    val candidates = listOf(
      base?.optString("nickname", ""),
      base?.optString("nickName", ""),
      star?.optString("starName", ""),
      star?.optString("nickname", ""),
      item.optString("idolName", ""),
      item.optString("starName", ""),
      item.optString("memberName", ""),
      item.optString("nickname", ""),
    )
    for (c in candidates) {
      val trimmed = c?.trim().orEmpty()
      if (trimmed.isNotEmpty() && trimmed != "null") return trimmed
    }
    return "成员"
  }

  private fun extractStringValue(raw: Any?): String {
    if (raw == null) return ""
    return when (raw) {
      is String -> {
        val t = raw.trim()
        if (t.startsWith("{")) {
          runCatching {
            extractStringValue(JSONObject(t))
          }.getOrDefault(t)
        } else {
          t
        }
      }
      is JSONObject -> {
        for (k in arrayOf("text", "content", "answer", "answerContent", "answerText", "replyText")) {
          val v = raw.optString(k, "").trim()
          if (v.isNotEmpty() && v != "null") return v
        }
        ""
      }
      else -> raw.toString().trim()
    }
  }

  private fun buildPreviewText(item: JSONObject): String {
    val answerTypeRaw = (item.optString("answerType", "").ifBlank { item.optString("type", "") })
      .trim()
      .uppercase(Locale.US)
    val answerText = extractStringValue(
      item.opt("answerContent")
        ?: item.opt("answer")
        ?: item.opt("answerText")
        ?: item.opt("replyContent"),
    ).replace(Regex("<[^>]+>"), "").trim()

    val mediaLabel = when {
      answerTypeRaw.contains("AUDIO") || answerTypeRaw.contains("VOICE") || answerTypeRaw == "2" -> "[语音回复]"
      answerTypeRaw.contains("VIDEO") || answerTypeRaw == "3" -> "[视频回复]"
      else -> ""
    }

    val rawPreview = when {
      mediaLabel.isNotEmpty() && answerText.isNotEmpty() && !answerText.startsWith("http") -> "$mediaLabel $answerText"
      mediaLabel.isNotEmpty() -> mediaLabel
      answerText.isNotEmpty() && !answerText.startsWith("http") -> answerText
      else -> {
        val q = extractStringValue(item.opt("content") ?: item.opt("questionContent") ?: item.opt("question"))
        if (q.isNotEmpty()) "已回复你的翻牌：${q.take(60)}" else "成员回复了你的翻牌提问"
      }
    }
    return rawPreview.replace(Regex("\\s+"), " ").take(120)
  }

  internal fun parseTimestampMs(raw: Any?, nowMs: Long): Long {
    if (raw == null || raw === JSONObject.NULL) return 0L
    val upperBound = nowMs + 300_000L
    when (raw) {
      is Number -> {
        val v = raw.toLong()
        if (v in 1_000_000_000_000L..upperBound) return v
        if (v in 1_000_000_000L..99_999_999_999L) return v * 1000L
        return 0L
      }
      is String -> {
        val s = raw.trim()
        if (s.isEmpty() || s.equals("null", ignoreCase = true)) return 0L
        s.toLongOrNull()?.let { v ->
          if (v in 1_000_000_000_000L..upperBound) return v
          if (v in 1_000_000_000L..99_999_999_999L) return v * 1000L
          return 0L
        }
        val patterns = arrayOf(
          "yyyy-MM-dd HH:mm:ss",
          "yyyy-MM-dd HH:mm",
          "yyyy/MM/dd HH:mm:ss",
          "yyyy-MM-dd'T'HH:mm:ss",
        )
        for (pattern in patterns) {
          try {
            val sdf = SimpleDateFormat(pattern, Locale.US).apply {
              timeZone = TimeZone.getTimeZone("Asia/Shanghai")
            }
            val parsed = sdf.parse(s)?.time ?: 0L
            if (parsed in 1_500_000_000_000L..upperBound) return parsed
          } catch (_: Throwable) {
          }
        }
        return 0L
      }
      else -> return 0L
    }
  }

  private fun resolveItemTimeMs(item: JSONObject, keys: Array<String>, nowMs: Long): Long {
    for (k in keys) {
      val ts = parseTimestampMs(item.opt(k), nowMs)
      if (ts > 0L) return ts
    }
    return 0L
  }

  private fun isStaleHistoricalFlip(
    wasKnownPending: Boolean,
    answerTimeMs: Long,
    questionTimeMs: Long,
    baselineSeededAtMs: Long,
    nowMs: Long,
  ): Boolean {
    if (answerTimeMs > 0L) {
      val ageMs = nowMs - answerTimeMs
      if (wasKnownPending) {
        return ageMs > MAX_PENDING_TRANSITION_AGE_MS
      }
      if (ageMs > MAX_FLIP_NOTIFY_AGE_MS) return true
      if (baselineSeededAtMs > 0L && answerTimeMs < baselineSeededAtMs - BASELINE_CLOCK_SKEW_MS) {
        return true
      }
      return false
    }
    // Pocket48 flips expire after 7 days; a question older than 8 days cannot be newly answered now.
    if (questionTimeMs > 0L && nowMs - questionTimeMs > MAX_QUESTION_AGE_FOR_UNKNOWN_ATIME_MS) {
      return true
    }
    if (!wasKnownPending && questionTimeMs > 0L && baselineSeededAtMs > 0L) {
      if (nowMs - questionTimeMs > MAX_FLIP_NOTIFY_AGE_MS) return true
    }
    return false
  }

  fun markFlipNotified(context: Context, questionId: String) {
    if (questionId.isBlank()) return
    PushConfigStore.addKnownAnsweredFlipId(context, questionId)
  }

  fun poll(
    context: Context,
    config: PushConfig,
    manualTrigger: Boolean = false,
    onNewAnswer: ((AnsweredFlipItem) -> Boolean)? = null,
    connectTimeoutMs: Int = 12_000,
    readTimeoutMs: Int = 12_000,
  ): PollResult {
    val now = System.currentTimeMillis()
    val token = config.pocketToken.trim()
    if (token.isEmpty()) {
      return PollResult(ok = false, skipped = true, error = "缺少口袋登录凭据", checkedAt = now)
    }
    val startFingerprint = PushConfigStore.accountFingerprint(config)

    val preBaselineReady = PushConfigStore.isFlipBaselineReady(context, config)
    val lastCheckAt = PushConfigStore.getLastFlipCheckAt(context)
    val needsDiscoveryProbe =
      !preBaselineReady || lastCheckAt <= 0L || (now - lastCheckAt) >= IDLE_DISCOVERY_INTERVAL_MS
    if (!manualTrigger && config.flipPollOnlyWhenPending && !config.hasPendingFlips && !needsDiscoveryProbe) {
      return PollResult(ok = true, skipped = true, pendingCount = 0, checkedAt = now)
    }

    if (!pollInFlight.compareAndSet(false, true)) {
      return PollResult(
        ok = true,
        skipped = true,
        pendingCount = config.pendingFlipCount,
        error = "正在检查中",
        checkedAt = now,
      )
    }

    return try {
      val bodyBytes = """{"status":0,"beginLimit":0,"limit":40,"memberId":""}""".toByteArray(Charsets.UTF_8)
      val res = postPocketJsonWithRetry(
        url = LIST_URL,
        bodyBytes = bodyBytes,
        config = config,
        includeToken = true,
        connectTimeoutMs = connectTimeoutMs,
        readTimeoutMs = readTimeoutMs,
      )
      val httpCode = res.httpCode
      if (httpCode == 401) {
        val err = "口袋登录已过期，请打开应用重新同步凭据"
        if (PushConfigStore.isCurrentAccountFingerprint(context, startFingerprint)) {
          PushConfigStore.recordFlipCheck(context, now, err)
        }
        return PollResult(ok = false, authExpired = true, error = err, checkedAt = now)
      }

      val root = res.root ?: throw IllegalStateException("翻牌响应格式无效")
      val jsonStatus = res.jsonStatus
      val message = res.message
      val success = res.success

      if (!success || jsonStatus != 200) {
        val expired = isAuthExpiredError(httpCode, jsonStatus, message)
        val err = if (expired) {
          "口袋登录已过期，请打开应用重新同步凭据"
        } else {
          message.ifEmpty { "翻牌查询失败 ($jsonStatus)" }
        }
        if (PushConfigStore.isCurrentAccountFingerprint(context, startFingerprint)) {
          PushConfigStore.recordFlipCheck(context, now, err)
        }
        return PollResult(ok = false, authExpired = expired, error = err, checkedAt = now)
      }

      val items = extractListArray(root) ?: JSONArray()
      val baselineReady = PushConfigStore.isFlipBaselineReady(context, config)
      val baselineSeededAt = PushConfigStore.getFlipBaselineSeededAt(context, config)
      val knownAnswered = PushConfigStore.getKnownAnsweredFlipIds(context)
      val knownPending = PushConfigStore.getKnownPendingFlipIds(context)
      val nextPendingIds = LinkedHashSet<String>()
      val newlyAnswered = mutableListOf<AnsweredFlipItem>()

      for (i in 0 until items.length()) {
        val item = items.optJSONObject(i) ?: continue
        val qid = parseQuestionId(item)
        if (qid.isEmpty()) continue
        val status = parseStatusInt(item)
        if (status == 1 || status == 5) {
          nextPendingIds.add(qid)
        } else if (status == 2) {
          if (!baselineReady) {
            knownAnswered.add(qid)
          } else if (qid !in knownAnswered) {
            val answerTimeMs = resolveItemTimeMs(
              item,
              arrayOf("answerTime", "replyTime", "atime", "updateTime"),
              now,
            )
            val questionTimeMs = resolveItemTimeMs(
              item,
              arrayOf("qtime", "createTime", "questionTime"),
              now,
            )
            val wasKnownPending = qid in knownPending
            if (
              isStaleHistoricalFlip(
                wasKnownPending = wasKnownPending,
                answerTimeMs = answerTimeMs,
                questionTimeMs = questionTimeMs,
                baselineSeededAtMs = baselineSeededAt,
                nowMs = now,
              )
            ) {
              // Historical answered flip sliding into the top window: absorb silently, never re-notify.
              knownAnswered.add(qid)
            } else {
              val answered = AnsweredFlipItem(
                questionId = qid,
                memberName = parseMemberName(item),
                previewText = buildPreviewText(item),
                answerTime = if (answerTimeMs > 0L) answerTimeMs else now,
              )
              newlyAnswered.add(answered)
            }
          }
        }
      }

      val saved = PushConfigStore.saveFlipBaselineAndSets(
        context = context,
        config = config,
        baselineReady = true,
        answeredIds = knownAnswered,
        pendingIds = nextPendingIds,
        seededAtMs = now,
        expectedFingerprint = startFingerprint,
      )
      if (!saved) {
        Log.w("FlipReplyPoller", "Account changed during in-flight flip poll; discarding stale result")
        return PollResult(ok = false, skipped = true, error = "账号已切换，已丢弃过期结果", checkedAt = now)
      }
      val pendingCount = nextPendingIds.size
      PushConfigStore.recordFlipCheck(
        context = context,
        checkedAtMs = now,
        error = "",
        hasPending = pendingCount > 0,
        pendingCount = pendingCount,
      )

      if (onNewAnswer != null) {
        val inQuietHours = PushKeepAliveService.isInQuietHours(config)
        val hasPerm = PushOemHelper.isPostNotificationsGranted(context)
        for (ans in newlyAnswered) {
          val posted = runCatching { onNewAnswer(ans) }.getOrDefault(false)
          val suppressed = !posted && (inQuietHours || !hasPerm)
          if (suppressed) {
            Log.i(
              "FlipReplyPoller",
              "Flip notification suppressed for ${ans.questionId} (quietHours=$inQuietHours hasPerm=$hasPerm); marking seen",
            )
          }
          if (posted || suppressed) {
            knownAnswered.add(ans.questionId)
            PushConfigStore.addKnownAnsweredFlipId(context, ans.questionId, startFingerprint)
          }
        }
      }

      PollResult(
        ok = true,
        newlyAnswered = newlyAnswered,
        pendingCount = pendingCount,
        checkedAt = now,
      )
    } catch (t: Throwable) {
      val err = (t.message ?: t.javaClass.simpleName).take(120)
      if (PushConfigStore.isCurrentAccountFingerprint(context, startFingerprint)) {
        PushConfigStore.recordFlipCheck(context, now, err)
      }
      PollResult(ok = false, error = err, checkedAt = now)
    } finally {
      pollInFlight.set(false)
    }
  }
}

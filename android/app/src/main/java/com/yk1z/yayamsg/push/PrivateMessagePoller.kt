package com.yk1z.yayamsg.push

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

object PrivateMessagePoller {
  private const val LIST_URL = "https://pocketapi.48.cn/message/api/v1/user/message/list"
  private const val MAX_PM_NOTIFY_AGE_MS = 24L * 60L * 60L * 1000L
  private const val BASELINE_CLOCK_SKEW_MS = 10L * 60L * 1000L

  private val TIME_KEYS = arrayOf(
    "lastTime",
    "newestMessagetime",
    "msgTime",
    "updateTime",
    "ctime",
    "time",
  )
  private val UNREAD_KEYS = arrayOf("noreadNum", "unreadNum", "unreadCount", "unread")
  private val PREVIEW_TEXT_KEYS = arrayOf("text", "content", "answer", "answerContent", "question")
  private val HTML_TAG_RE = Regex("<[^>]+>")
  private val MULTI_WS_RE = Regex("\\s+")

  private val pollInFlight = AtomicBoolean(false)

  data class IncomingPmItem(
    val targetUserId: String,
    val senderName: String,
    val previewText: String,
    val msgTimeMs: Long,
    val unreadCount: Int,
  )

  data class PmPollResult(
    val ok: Boolean,
    val skipped: Boolean = false,
    val authExpired: Boolean = false,
    val newlyArrived: List<IncomingPmItem> = emptyList(),
    val unreadTotal: Int = 0,
    val error: String = "",
    val checkedAt: Long = System.currentTimeMillis(),
  )

  private fun extractListArray(root: JSONObject): JSONArray? {
    val content = root.opt("content")
    if (content is JSONObject) {
      content.optJSONArray("userMessageList")?.let { return it }
      content.optJSONArray("list")?.let { return it }
      content.optJSONArray("data")?.let { return it }
    }
    val data = root.opt("data")
    if (data is JSONObject) {
      data.optJSONArray("userMessageList")?.let { return it }
    }
    root.optJSONArray("userMessageList")?.let { return it }
    root.optJSONArray("list")?.let { return it }
    return null
  }

  private fun cleanId(raw: String?): String {
    val t = raw?.trim().orEmpty()
    return if (t.isEmpty() || t.equals("null", ignoreCase = true) || t == "0") "" else t
  }

  private fun parseTargetUserId(item: JSONObject): String {
    val user = item.optJSONObject("user")
    val candidates = arrayOf(
      item.optString("targetUserId", ""),
      user?.optString("userId", ""),
      item.optString("userId", ""),
    )
    for (c in candidates) {
      val cleaned = cleanId(c)
      if (cleaned.isNotEmpty()) return cleaned
    }
    return ""
  }

  private fun parseSenderName(item: JSONObject): String {
    val user = item.optJSONObject("user")
    val candidates = arrayOf(
      user?.optString("nickname", ""),
      user?.optString("nickName", ""),
      user?.optString("starName", ""),
      user?.optString("realNickName", ""),
      item.optString("nickname", ""),
      item.optString("starName", ""),
    )
    for (c in candidates) {
      val trimmed = c?.trim().orEmpty()
      if (trimmed.isNotEmpty() && !trimmed.equals("null", ignoreCase = true)) return trimmed
    }
    return "私信"
  }

  private fun parseUnreadCount(item: JSONObject): Int {
    for (key in UNREAD_KEYS) {
      if (!item.has(key) || item.isNull(key)) continue
      val raw = item.opt(key) ?: continue
      val parsed = when (raw) {
        is Number -> raw.toDouble()
        is String -> raw.trim().toDoubleOrNull()
        else -> null
      }
      if (parsed != null && parsed.isFinite()) {
        return parsed.toInt().coerceAtLeast(0)
      }
    }
    return 0
  }

  private fun resolveMsgTimeMs(item: JSONObject, nowMs: Long): Long {
    for (key in TIME_KEYS) {
      val ts = FlipReplyPoller.parseTimestampMs(item.opt(key), nowMs)
      if (ts > 0L) return ts
    }
    return 0L
  }

  private fun cleanText(raw: String): String {
    return raw.replace(HTML_TAG_RE, "").replace(MULTI_WS_RE, " ").trim()
  }

  private fun isPureJsonObjectString(s: String): Boolean {
    return s.startsWith("{") && s.endsWith("}")
  }

  private fun extractPreviewFromJson(obj: JSONObject, depth: Int = 0): String {
    if (depth > 3) return ""
    val typeRaw = sequenceOf(
      obj.optString("messageType", ""),
      obj.optString("msgType", ""),
      obj.optString("contentType", ""),
      obj.optString("type", ""),
    ).map { it.trim().uppercase(Locale.US) }.firstOrNull { it.isNotEmpty() }.orEmpty()

    var extractedText = ""
    for (key in PREVIEW_TEXT_KEYS) {
      if (!obj.has(key) || obj.isNull(key)) continue
      val raw = obj.opt(key) ?: continue
      val candidate = when (raw) {
        is JSONObject -> extractPreviewFromJson(raw, depth + 1)
        is String -> {
          val trimmed = raw.trim()
          if (isPureJsonObjectString(trimmed)) {
            runCatching { extractPreviewFromJson(JSONObject(trimmed), depth + 1) }.getOrDefault("")
          } else {
            val cleaned = cleanText(trimmed)
            if (cleaned.equals("null", ignoreCase = true) || cleaned.startsWith("http", ignoreCase = true)) {
              ""
            } else {
              cleaned
            }
          }
        }
        else -> ""
      }
      if (candidate.isNotEmpty()) {
        extractedText = candidate
        break
      }
    }

    val mediaPlaceholder = when {
      typeRaw.contains("AUDIO") || typeRaw.contains("VOICE") -> "[语音消息]"
      typeRaw.contains("VIDEO") -> "[视频消息]"
      typeRaw.contains("IMAGE") || typeRaw.contains("PIC") -> "[图片消息]"
      typeRaw.contains("FLIPCARD") -> "[私密翻牌]"
      else -> ""
    }

    return when {
      typeRaw.contains("FLIPCARD") && extractedText.isNotEmpty() -> "[私密翻牌] $extractedText"
      mediaPlaceholder.isNotEmpty() && (typeRaw.contains("AUDIO") || typeRaw.contains("VOICE") || typeRaw.contains("VIDEO") || typeRaw.contains("IMAGE") || typeRaw.contains("PIC")) ->
        mediaPlaceholder
      extractedText.isNotEmpty() -> extractedText
      mediaPlaceholder.isNotEmpty() -> mediaPlaceholder
      else -> ""
    }
  }

  private fun parsePreviewText(item: JSONObject): String {
    val rawNewest = if (item.has("newestMessage") && !item.isNull("newestMessage")) {
      item.opt("newestMessage")
    } else {
      null
    }

    val parsed = when (rawNewest) {
      is JSONObject -> extractPreviewFromJson(rawNewest)
      is String -> {
        val trimmed = rawNewest.trim()
        when {
          trimmed.isEmpty() || trimmed.equals("null", ignoreCase = true) -> ""
          isPureJsonObjectString(trimmed) -> runCatching {
            extractPreviewFromJson(JSONObject(trimmed))
          }.getOrDefault("")
          trimmed.startsWith("[") && trimmed.endsWith("]") -> ""
          else -> cleanText(trimmed)
        }
      }
      else -> ""
    }

    return parsed.ifBlank { "发来一条新私信" }.take(120)
  }

  private fun extractNewestJsonObject(item: JSONObject): JSONObject? {
    if (!item.has("newestMessage") || item.isNull("newestMessage")) return null
    return when (val raw = item.opt("newestMessage")) {
      is JSONObject -> raw
      is String -> {
        val trimmed = raw.trim()
        if (isPureJsonObjectString(trimmed)) {
          runCatching { JSONObject(trimmed) }.getOrNull()
        } else {
          null
        }
      }
      else -> null
    }
  }

  private fun matchesSelfId(candidate: String, selfUserId: String, selfAccountId: String): Boolean {
    val cleaned = cleanId(candidate)
    if (cleaned.isEmpty()) return false
    if (selfUserId.isNotEmpty() && cleaned == selfUserId) return true
    if (selfAccountId.isNotEmpty() && cleaned == selfAccountId) return true
    return false
  }

  internal fun isSelfOrOutgoingFields(
    senderCandidates: Array<String>,
    newestTypeRaw: String,
    newestQuestion: String,
    newestAnswer: String,
    newestAnswerContent: String,
    selfUserId: String,
    selfAccountId: String,
    hasReplyPayload: Boolean = false,
  ): Boolean {
    val selfUid = cleanId(selfUserId)
    val selfAcc = cleanId(selfAccountId)
    if (selfUid.isNotEmpty() || selfAcc.isNotEmpty()) {
      for (candidate in senderCandidates) {
        if (matchesSelfId(candidate, selfUid, selfAcc)) return true
      }
    }
    val typeUpper = newestTypeRaw.trim().uppercase(Locale.US)
    if (typeUpper.contains("FLIPCARD")) {
      // 成员翻牌回复（含新格式 FLIPCARD_ANSWER / FLIPCARD_AUDIO / FLIPCARD_VIDEO）绝不能误判为粉丝自发
      if (typeUpper.contains("ANSWER") || typeUpper.contains("AUDIO") || typeUpper.contains("VIDEO")) {
        return false
      }
      if (typeUpper.contains("QUESTION")) {
        return true
      }
      if (
        newestQuestion.trim().isNotEmpty() &&
        newestAnswer.trim().isEmpty() &&
        newestAnswerContent.trim().isEmpty() &&
        !hasReplyPayload
      ) {
        return true
      }
    }
    return false
  }

  internal fun isSelfOrOutgoingMessage(
    item: JSONObject,
    selfUserId: String,
    selfAccountId: String,
  ): Boolean {
    val newestObj = extractNewestJsonObject(item)
    val senderCandidates = arrayOf(
      item.optString("fromUserId", ""),
      item.optString("senderUserId", ""),
      item.optString("senderId", ""),
      item.optString("msgFromUserId", ""),
      item.optString("fromAccount", ""),
      newestObj?.optString("fromUserId", "") ?: "",
      newestObj?.optString("senderUserId", "") ?: "",
      newestObj?.optString("senderId", "") ?: "",
      newestObj?.optString("userId", "") ?: "",
      newestObj?.optString("fromAccount", "") ?: "",
    )
    val typeRaw = if (newestObj != null) {
      sequenceOf(
        newestObj.optString("messageType", ""),
        newestObj.optString("msgType", ""),
        newestObj.optString("contentType", ""),
        newestObj.optString("type", ""),
      ).map { it.trim().uppercase(Locale.US) }.firstOrNull { it.isNotEmpty() }.orEmpty()
    } else {
      ""
    }
    val question = newestObj?.optString("question", "") ?: ""
    val text = newestObj?.optString("text", "")?.trim().orEmpty()
    val hasReplyPayload = newestObj != null && (
      (text.isNotEmpty() && text != question.trim()) ||
      newestObj.optString("answerText", "").trim().isNotEmpty() ||
      newestObj.optString("replyText", "").trim().isNotEmpty() ||
      newestObj.opt("flipCardVideoInfo") != null ||
      newestObj.opt("flipCardAudioInfo") != null ||
      newestObj.opt("flipCardInfo") != null
    )
    return isSelfOrOutgoingFields(
      senderCandidates = senderCandidates,
      newestTypeRaw = typeRaw,
      newestQuestion = question,
      newestAnswer = newestObj?.optString("answer", "") ?: "",
      newestAnswerContent = newestObj?.optString("answerContent", "") ?: "",
      selfUserId = selfUserId,
      selfAccountId = selfAccountId,
      hasReplyPayload = hasReplyPayload,
    )
  }

  internal fun shouldNotifyPmUpdate(
    baselineReady: Boolean,
    prevSeenMs: Long,
    prevUnreadCount: Int,
    msgTimeMs: Long,
    unreadCount: Int,
    nowMs: Long,
    baselineSeededAtMs: Long,
    isSelfOrOutgoing: Boolean,
  ): Boolean {
    if (!baselineReady) return false
    if (unreadCount <= 0) return false
    if (msgTimeMs <= 0L || msgTimeMs <= prevSeenMs) return false
    val isStale = (nowMs - msgTimeMs > MAX_PM_NOTIFY_AGE_MS) ||
      (baselineSeededAtMs > 0L && msgTimeMs < baselineSeededAtMs - BASELINE_CLOCK_SKEW_MS)
    if (isStale) return false
    if (isSelfOrOutgoing) return false
    // 已有旧未读会话被自己发翻牌/发私信顶起时，lastTime 变新但未读数未增加，不误推
    if (prevUnreadCount > 0 && unreadCount <= prevUnreadCount) return false
    return true
  }

  fun poll(
    context: Context,
    config: PushConfig,
    @Suppress("UNUSED_PARAMETER") manualTrigger: Boolean = false,
    onNewPm: ((IncomingPmItem) -> Boolean)? = null,
    connectTimeoutMs: Int = 12_000,
    readTimeoutMs: Int = 12_000,
  ): PmPollResult {
    val now = System.currentTimeMillis()
    val token = config.pocketToken.trim()
    if (token.isEmpty()) {
      return PmPollResult(ok = false, skipped = true, error = "缺少口袋登录凭据", checkedAt = now)
    }
    val startFingerprint = PushConfigStore.accountFingerprint(config)

    if (!pollInFlight.compareAndSet(false, true)) {
      return PmPollResult(
        ok = true,
        skipped = true,
        unreadTotal = PushConfigStore.getUnreadPmCount(context),
        error = "正在检查中",
        checkedAt = now,
      )
    }

    return try {
      val bodyBytes = JSONObject()
        .apply {
          put("lastTime", 0L)
          put("limit", 20)
        }
        .toString()
        .toByteArray(Charsets.UTF_8)
      val res = FlipReplyPoller.postPocketJsonWithRetry(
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
          PushConfigStore.recordPmCheck(context, now, err)
        }
        return PmPollResult(ok = false, authExpired = true, error = err, checkedAt = now)
      }

      val root = res.root ?: throw IllegalStateException("私信响应格式无效")
      val jsonStatus = res.jsonStatus
      val message = res.message
      val success = res.success

      if (!success || jsonStatus != 200) {
        val expired = FlipReplyPoller.isAuthExpiredError(httpCode, jsonStatus, message)
        val err = if (expired) {
          "口袋登录已过期，请打开应用重新同步凭据"
        } else {
          message.ifEmpty { "私信查询失败 ($jsonStatus)" }
        }
        if (PushConfigStore.isCurrentAccountFingerprint(context, startFingerprint)) {
          PushConfigStore.recordPmCheck(context, now, err)
        }
        return PmPollResult(ok = false, authExpired = expired, error = err, checkedAt = now)
      }

      val items = extractListArray(root) ?: JSONArray()
      val baselineReady = PushConfigStore.isPmBaselineReady(context, config)
      val baselineSeededAt = PushConfigStore.getPmBaselineSeededAt(context, config)
      val seenMap = PushConfigStore.getPmLastSeenMap(context)
      val unreadMap = PushConfigStore.getPmLastUnreadMap(context)

      var unreadTotal = 0
      val newlyArrivedMap = LinkedHashMap<String, IncomingPmItem>()

      val recordUnreadState = { userId: String, count: Int ->
        if (count > 0) unreadMap[userId] = count else unreadMap.remove(userId)
      }

      for (i in 0 until items.length()) {
        val item = items.optJSONObject(i) ?: continue
        val unreadCount = parseUnreadCount(item)
        unreadTotal += unreadCount

        val targetUserId = parseTargetUserId(item)
        if (targetUserId.isEmpty()) continue
        val msgTimeMs = resolveMsgTimeMs(item, now)

        if (!baselineReady) {
          if (msgTimeMs > 0L) {
            val prev = seenMap[targetUserId] ?: 0L
            if (msgTimeMs > prev) {
              seenMap[targetUserId] = msgTimeMs
            }
          }
          recordUnreadState(targetUserId, unreadCount)
          continue
        }

        val prevSeen = seenMap[targetUserId] ?: 0L
        val prevUnread = unreadMap[targetUserId] ?: 0
        if (unreadCount <= 0) {
          if (msgTimeMs > prevSeen) {
            seenMap[targetUserId] = msgTimeMs
          }
          recordUnreadState(targetUserId, 0)
          continue
        }

        if (msgTimeMs <= 0L || msgTimeMs <= prevSeen) {
          recordUnreadState(targetUserId, unreadCount)
          continue
        }

        val selfOrOutgoing = isSelfOrOutgoingMessage(item, config.selfUserId, config.selfAccountId)
        val shouldNotify = shouldNotifyPmUpdate(
          baselineReady = true,
          prevSeenMs = prevSeen,
          prevUnreadCount = prevUnread,
          msgTimeMs = msgTimeMs,
          unreadCount = unreadCount,
          nowMs = now,
          baselineSeededAtMs = baselineSeededAt,
          isSelfOrOutgoing = selfOrOutgoing,
        )

        if (!shouldNotify) {
          seenMap[targetUserId] = msgTimeMs
          recordUnreadState(targetUserId, unreadCount)
          continue
        }

        val candidate = IncomingPmItem(
          targetUserId = targetUserId,
          senderName = parseSenderName(item),
          previewText = parsePreviewText(item),
          msgTimeMs = msgTimeMs,
          unreadCount = unreadCount,
        )
        val existing = newlyArrivedMap[targetUserId]
        if (existing == null || candidate.msgTimeMs >= existing.msgTimeMs) {
          newlyArrivedMap[targetUserId] = candidate
        }
      }

      val newlyArrived = newlyArrivedMap.values.toList()

      val saved = PushConfigStore.savePmBaselineAndMap(
        context = context,
        config = config,
        baselineReady = true,
        seenMap = seenMap,
        seededAtMs = now,
        expectedFingerprint = startFingerprint,
        unreadMap = unreadMap,
      )
      if (!saved) {
        Log.w("PrivateMessagePoller", "Account changed during in-flight PM poll; discarding stale result")
        return PmPollResult(ok = false, skipped = true, error = "账号已切换，已丢弃过期结果", checkedAt = now)
      }
      PushConfigStore.recordPmCheck(context, now, "", unreadTotal)

      if (onNewPm != null) {
        val inQuietHours = PushKeepAliveService.isInQuietHours(config)
        val viewingPm = PushNotifyModule.isViewingPrivateMessages()
        val hasPerm = PushOemHelper.isPostNotificationsGranted(context)
        for (pm in newlyArrived) {
          val posted = runCatching { onNewPm(pm) }.getOrDefault(false)
          val suppressed = !posted && (inQuietHours || viewingPm || !hasPerm)
          if (suppressed) {
            Log.i(
              "PrivateMessagePoller",
              "PM notification suppressed for ${pm.targetUserId} (quietHours=$inQuietHours viewingPm=$viewingPm hasPerm=$hasPerm); marking seen",
            )
          }
          if (posted || suppressed) {
            val prev = seenMap[pm.targetUserId] ?: 0L
            if (pm.msgTimeMs > prev) {
              seenMap[pm.targetUserId] = pm.msgTimeMs
            }
            recordUnreadState(pm.targetUserId, pm.unreadCount)
            PushConfigStore.updatePmLastSeen(
              context = context,
              targetUserId = pm.targetUserId,
              timeMs = pm.msgTimeMs,
              expectedFingerprint = startFingerprint,
              unreadCount = pm.unreadCount,
            )
          }
        }
      }

      PmPollResult(
        ok = true,
        newlyArrived = newlyArrived,
        unreadTotal = unreadTotal,
        checkedAt = now,
      )
    } catch (t: Throwable) {
      val err = (t.message ?: t.javaClass.simpleName).take(120)
      if (PushConfigStore.isCurrentAccountFingerprint(context, startFingerprint)) {
        PushConfigStore.recordPmCheck(context, now, err)
      }
      PmPollResult(ok = false, error = err, checkedAt = now)
    } finally {
      pollInFlight.set(false)
    }
  }
}

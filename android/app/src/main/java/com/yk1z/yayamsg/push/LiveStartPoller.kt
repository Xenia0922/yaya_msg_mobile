package com.yk1z.yayamsg.push

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean

object LiveStartPoller {
  private const val TAG = "LiveStartPoller"
  private const val LIST_URL = "https://pocketapi.48.cn/live/api/v1/live/getLiveList"
  private const val SOURCE_BASE_URL = "https://source.48.cn"
  private const val MAX_LIVE_NOTIFY_AGE_MS = 2L * 60L * 60L * 1000L
  private const val BASELINE_CLOCK_SKEW_MS = 10L * 60L * 1000L
  private const val MAX_PAGES = 3
  private const val PAGE_SIZE = 100

  private val GROUP_PREFIX_RE =
    Regex("^(?:SNH48|GNZ48|BEJ48|CKG48|CGT48|SHY48|IDFT)[-_ ]+", RegexOption.IGNORE_CASE)
  private val MULTI_WS_RE = Regex("\\s+")
  private val pollInFlight = AtomicBoolean(false)

  data class LiveStartItem(
    val liveId: String,
    val title: String,
    val liveType: Int,
    val memberId: String,
    val memberName: String,
    val coverUrl: String,
    val startTimeMs: Long,
  )

  data class LivePollResult(
    val ok: Boolean,
    val skipped: Boolean = false,
    val authExpired: Boolean = false,
    val newlyStarted: List<LiveStartItem> = emptyList(),
    val ongoingCount: Int = 0,
    val error: String = "",
    val checkedAt: Long = System.currentTimeMillis(),
  )

  private fun extractLiveArray(root: JSONObject): JSONArray? {
    val content = root.opt("content")
    if (content is JSONObject) {
      content.optJSONArray("liveList")?.let { return it }
    } else if (content is JSONArray) {
      return content
    }
    val data = root.opt("data")
    if (data is JSONObject) {
      data.optJSONArray("liveList")?.let { return it }
    }
    root.optJSONArray("liveList")?.let { return it }
    return null
  }

  private fun extractNextCursor(root: JSONObject): String {
    val content = root.optJSONObject("content")
    val rawContentNext = content?.opt("next")
    if (rawContentNext != null && rawContentNext !== JSONObject.NULL) {
      val s = cleanNullable(rawContentNext.toString())
      if (s.isNotEmpty() && s != "0") return s
    }
    val data = root.optJSONObject("data")
    val rawDataNext = data?.opt("next")
    if (rawDataNext != null && rawDataNext !== JSONObject.NULL) {
      val s = cleanNullable(rawDataNext.toString())
      if (s.isNotEmpty() && s != "0") return s
    }
    return ""
  }

  private fun buildRequestBody(nextCursor: String): String {
    val payload = JSONObject()
    payload.put("groupId", 0)
    payload.put("debug", false)
    payload.put("liveType", 0)
    val nextNum = nextCursor.toLongOrNull()
    payload.put("next", nextNum ?: nextCursor)
    payload.put("record", false)
    payload.put("size", PAGE_SIZE)
    return payload.toString()
  }

  private fun cleanNullable(raw: String?): String {
    val t = raw?.trim().orEmpty()
    return if (t.isEmpty() || t.equals("null", ignoreCase = true)) "" else t
  }

  private fun cleanId(raw: String?): String {
    val t = cleanNullable(raw)
    return if (t == "0") "" else t
  }

  private fun parseIntField(item: JSONObject, key: String, defaultValue: Int): Int {
    if (!item.has(key) || item.isNull(key)) return defaultValue
    val raw = item.opt(key) ?: return defaultValue
    return when (raw) {
      is Number -> raw.toInt()
      is String -> raw.trim().toIntOrNull() ?: defaultValue
      else -> defaultValue
    }
  }

  private fun normalizeCoverUrl(raw: String): String {
    val cleaned = cleanNullable(raw)
    if (cleaned.isEmpty()) return ""
    return if (cleaned.startsWith("/")) "$SOURCE_BASE_URL$cleaned" else cleaned
  }

  private fun stripGroupPrefix(rawName: String): String {
    val cleaned = cleanNullable(rawName)
    if (cleaned.isEmpty()) return ""
    return cleaned.replace(GROUP_PREFIX_RE, "").trim().ifBlank { cleaned }
  }

  private fun findMatchingWatchedRoom(
    rooms: List<WatchedRoom>,
    userId: String,
    starName: String,
    nickname: String,
  ): WatchedRoom? {
    if (rooms.isEmpty()) return null
    if (userId.isNotEmpty()) {
      rooms.firstOrNull { r ->
        (r.ownerId.isNotEmpty() && r.ownerId == userId) ||
          (r.memberId.isNotEmpty() && r.memberId == userId)
      }?.let { return it }
    }
    val cleanStar = stripGroupPrefix(starName)
    val cleanNick = stripGroupPrefix(nickname)
    if (cleanStar.isEmpty() && cleanNick.isEmpty()) return null
    return rooms.firstOrNull { r ->
      val rName = r.memberName.trim()
      rName.isNotEmpty() && rName != "成员" && (cleanStar == rName || cleanNick == rName)
    }
  }

  fun poll(
    context: Context,
    config: PushConfig,
    @Suppress("UNUSED_PARAMETER") manualTrigger: Boolean = false,
    onNewLive: ((LiveStartItem) -> Boolean)? = null,
    connectTimeoutMs: Int = 12_000,
    readTimeoutMs: Int = 12_000,
  ): LivePollResult {
    val now = System.currentTimeMillis()
    val startFingerprint = PushConfigStore.accountFingerprint(config)
    val scope = PushConfigStore.normalizeLiveNotifyScope(config.liveNotifyScope)
    val token = config.pocketToken.trim()
    val followedSet = config.followedUserIds
      .map { it.trim() }
      .filter { it.isNotEmpty() }
      .toHashSet()

    if (token.isEmpty() && scope == "followed" && followedSet.isEmpty()) {
      val knownLiveIds = PushConfigStore.getKnownLiveIds(context)
      val saved = PushConfigStore.saveLiveBaselineAndIds(
        context = context,
        config = config,
        baselineReady = true,
        knownLiveIds = knownLiveIds,
        seededAtMs = now,
        expectedFingerprint = startFingerprint,
      )
      if (!saved) {
        return LivePollResult(
          ok = false,
          skipped = true,
          error = "账号或范围已切换，已丢弃过期结果",
          checkedAt = now,
        )
      }
      PushConfigStore.recordLiveCheck(context, now, "", ongoingCount = 0)
      return LivePollResult(ok = true, ongoingCount = 0, checkedAt = now)
    }

    if (!pollInFlight.compareAndSet(false, true)) {
      return LivePollResult(
        ok = true,
        skipped = true,
        ongoingCount = PushConfigStore.getOngoingLiveCount(context),
        error = "正在检查中",
        checkedAt = now,
      )
    }

    return try {
      val url = URL(LIST_URL)
      val items = JSONArray()
      val seenLiveIds = HashSet<String>()
      val usedCursors = HashSet<String>()
      var nextCursor = "0"

      for (page in 0 until MAX_PAGES) {
        if (!usedCursors.add(nextCursor)) break
        var conn: HttpURLConnection? = null
        try {
          conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = connectTimeoutMs.coerceIn(1_000, 15_000)
            readTimeout = readTimeoutMs.coerceIn(1_000, 15_000)
            doOutput = true
            setRequestProperty("Content-Type", "application/json;charset=utf-8")
            setRequestProperty("User-Agent", FlipReplyPoller.UA_ANDROID)
            setRequestProperty("Accept-Language", "zh-Hans-CN;q=1")
            setRequestProperty("Accept", "*/*")
            setRequestProperty("appInfo", FlipReplyPoller.buildAppInfoHeader(config.pocketDeviceId))
            if (token.isNotEmpty()) {
              setRequestProperty("token", token)
            }
            setRequestProperty("pa", FlipReplyPoller.generatePa())
          }

          conn.outputStream.use { it.write(buildRequestBody(nextCursor).toByteArray(Charsets.UTF_8)) }

          val httpCode = conn.responseCode
          val stream = if (httpCode in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)
          val responseText = stream.bufferedReader(Charsets.UTF_8).use { it.readText() }

          if (httpCode == 401) {
            if (page > 0) {
              Log.w(TAG, "Live list page ${page + 1} returned 401; using fetched pages")
              break
            }
            val expired = token.isNotEmpty()
            val err = if (expired) {
              "口袋登录已过期，请打开应用重新同步凭据"
            } else {
              "直播列表查询失败 (401)"
            }
            if (PushConfigStore.isCurrentAccountFingerprint(context, startFingerprint)) {
              PushConfigStore.recordLiveCheck(context, now, err)
            }
            return LivePollResult(ok = false, authExpired = expired, error = err, checkedAt = now)
          }

          val root = JSONObject(responseText)
          val jsonStatus = root.optInt("status", httpCode)
          val message = root.optString("message", "").trim()
          val success = root.optBoolean("success", jsonStatus == 200)

          if (!success || jsonStatus != 200) {
            if (page > 0) {
              Log.w(TAG, "Live list page ${page + 1} failed ($jsonStatus); using fetched pages")
              break
            }
            val expired = token.isNotEmpty() && FlipReplyPoller.isAuthExpiredError(httpCode, jsonStatus, message)
            val err = if (expired) {
              "口袋登录已过期，请打开应用重新同步凭据"
            } else {
              message.ifEmpty { "直播列表查询失败 ($jsonStatus)" }
            }
            if (PushConfigStore.isCurrentAccountFingerprint(context, startFingerprint)) {
              PushConfigStore.recordLiveCheck(context, now, err)
            }
            return LivePollResult(ok = false, authExpired = expired, error = err, checkedAt = now)
          }

          val pageItems = extractLiveArray(root) ?: JSONArray()
          for (i in 0 until pageItems.length()) {
            val obj = pageItems.optJSONObject(i) ?: continue
            val lid = cleanId(obj.optString("liveId", ""))
            if (lid.isNotEmpty() && !seenLiveIds.add(lid)) continue
            items.put(obj)
          }

          if (pageItems.length() < PAGE_SIZE) break
          val cursor = extractNextCursor(root)
          if (cursor.isEmpty() || cursor == "0" || cursor in usedCursors) break
          nextCursor = cursor
        } catch (t: Throwable) {
          if (page > 0) {
            Log.w(TAG, "Live list page ${page + 1} failed: ${t.message}; using fetched pages")
            break
          }
          throw t
        } finally {
          try { conn?.disconnect() } catch (_: Throwable) {}
        }
      }

      val baselineReady = PushConfigStore.isLiveBaselineReady(context, config)
      val baselineSeededAt = PushConfigStore.getLiveBaselineSeededAt(context, config)
      val knownLiveIds = PushConfigStore.getKnownLiveIds(context)
      val newlyStarted = mutableListOf<LiveStartItem>()
      var ongoingCount = 0

      for (i in 0 until items.length()) {
        val item = items.optJSONObject(i) ?: continue
        val liveId = cleanId(item.optString("liveId", ""))
        if (liveId.isEmpty()) continue
        val status = parseIntField(item, "status", 0)
        if (status == 3) continue

        val userInfo = item.optJSONObject("userInfo")
        val userId = cleanId(userInfo?.optString("userId", ""))
          .ifEmpty { cleanId(item.optString("userId", "")) }
        val nickname = cleanNullable(userInfo?.optString("nickname", ""))
        val starName = cleanNullable(userInfo?.optString("starName", ""))

        val matchedWatched = if (scope == "watched") {
          findMatchingWatchedRoom(config.watchedRooms, userId, starName, nickname)
        } else {
          null
        }
        val matched = when (scope) {
          "all" -> true
          "watched" -> matchedWatched != null
          else -> userId.isNotEmpty() && userId in followedSet
        }
        if (!matched) continue

        ongoingCount++

        if (!baselineReady) {
          knownLiveIds.add(liveId)
          continue
        }

        if (liveId in knownLiveIds) continue

        val rawStartTimeMs = FlipReplyPoller.parseTimestampMs(item.opt("ctime"), now)
        if (rawStartTimeMs > 0L) {
          val tooOld = (now - rawStartTimeMs) > MAX_LIVE_NOTIFY_AGE_MS
          val beforeBaseline =
            baselineSeededAt > 0L && rawStartTimeMs < (baselineSeededAt - BASELINE_CLOCK_SKEW_MS)
          if (tooOld || beforeBaseline) {
            knownLiveIds.add(liveId)
            continue
          }
        }

        val liveType = parseIntField(item, "liveType", 1)
        val title = cleanNullable(item.optString("title", "")).replace(MULTI_WS_RE, " ")
        val coverUrl = normalizeCoverUrl(item.optString("coverPath", ""))
        val rawName = stripGroupPrefix(starName).ifBlank { stripGroupPrefix(nickname) }
        val memberName = matchedWatched?.memberName?.trim()?.takeIf { it.isNotEmpty() && it != "成员" }
          ?: rawName.ifBlank { "成员" }

        knownLiveIds.add(liveId)
        newlyStarted.add(
          LiveStartItem(
            liveId = liveId,
            title = title,
            liveType = liveType,
            memberId = userId,
            memberName = memberName,
            coverUrl = coverUrl,
            startTimeMs = if (rawStartTimeMs > 0L) rawStartTimeMs else now,
          ),
        )
      }

      val saved = PushConfigStore.saveLiveBaselineAndIds(
        context = context,
        config = config,
        baselineReady = true,
        knownLiveIds = knownLiveIds,
        seededAtMs = now,
        expectedFingerprint = startFingerprint,
      )
      if (!saved) {
        Log.w(TAG, "Account or scope changed during in-flight live poll; discarding stale result")
        return LivePollResult(
          ok = false,
          skipped = true,
          error = "账号或范围已切换，已丢弃过期结果",
          checkedAt = now,
        )
      }
      PushConfigStore.recordLiveCheck(
        context = context,
        checkedAtMs = now,
        error = "",
        ongoingCount = ongoingCount,
      )

      if (onNewLive != null) {
        val inQuietHours = PushKeepAliveService.isInQuietHours(config)
        val hasPerm = PushOemHelper.isPostNotificationsGranted(context)
        for (live in newlyStarted) {
          val viewingLive = PushNotifyModule.isViewingLive(live.liveId, live.memberId)
          val posted = if (viewingLive) {
            false
          } else {
            runCatching { onNewLive(live) }
              .onFailure { t -> Log.w(TAG, "onNewLive threw for ${live.liveId}: ${t.message}") }
              .getOrDefault(false)
          }
          if (!posted && (inQuietHours || !hasPerm || viewingLive)) {
            Log.i(
              TAG,
              "Live notification suppressed for ${live.liveId} (quietHours=$inQuietHours hasPerm=$hasPerm viewingLive=$viewingLive); already marked seen",
            )
          }
        }
      }

      LivePollResult(
        ok = true,
        newlyStarted = newlyStarted,
        ongoingCount = ongoingCount,
        checkedAt = now,
      )
    } catch (t: Throwable) {
      val err = (t.message ?: t.javaClass.simpleName).take(120)
      if (PushConfigStore.isCurrentAccountFingerprint(context, startFingerprint)) {
        PushConfigStore.recordLiveCheck(context, now, err)
      }
      LivePollResult(ok = false, error = err, checkedAt = now)
    } finally {
      pollInFlight.set(false)
    }
  }
}

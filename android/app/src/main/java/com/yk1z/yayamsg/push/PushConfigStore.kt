package com.yk1z.yayamsg.push

import android.app.ActivityManager
import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

data class GlobalFeedSpoolItem(
  val uuid: String,
  val serverId: String,
  val channelId: String,
  val ownerId: String,
  val starName: String,
  val msg: String,
  val msgType: Int,
  val time: Long,
)

data class WatchedRoom(
  val serverId: String,
  val channelId: String,
  val smallChannelId: String = "",
  val memberId: String,
  val memberName: String,
  val ownerId: String,
  val ownerAccId: String,
  val notifyBigRoom: Boolean = true,
  val notifySmallRoom: Boolean = true,
)

data class PushConfig(
  val enabled: Boolean = false,
  val bootAutostart: Boolean = false,
  val roomNotifyEnabled: Boolean = false,
  val includeGuestIdols: Boolean = false,
  val flipNotifyEnabled: Boolean = false,
  val pmNotifyEnabled: Boolean = true,
  val liveNotifyEnabled: Boolean = false,
  val liveNotifyScope: String = "followed",
  val followedUserIds: List<String> = emptyList(),
  val flipPollIntervalSec: Int = 120,
  val flipPollOnlyWhenPending: Boolean = true,
  val hasPendingFlips: Boolean = false,
  val pendingFlipCount: Int = 0,
  val quietHoursEnabled: Boolean = false,
  val quietStartHour: Int = 0,
  val quietEndHour: Int = 8,
  val nimAppKey: String = "",
  val nimAccount: String = "",
  val nimToken: String = "",
  val pocketToken: String = "",
  val pocketDeviceId: String = "",
  val pocketClientProfile: String = "pocket48",
  val selfAccountId: String = "",
  val selfUserId: String = "",
  val watchedRooms: List<WatchedRoom> = emptyList(),
)

object PushConfigStore {
  private const val PREFS_NAME = "yaya_realtime_push_v1"

  private const val KEY_ENABLED = "enabled"
  private const val KEY_BOOT_AUTOSTART = "boot_autostart"
  private const val KEY_ROOM_NOTIFY_ENABLED = "room_notify_enabled"
  private const val KEY_INCLUDE_GUEST_IDOLS = "include_guest_idols"
  private const val KEY_FLIP_NOTIFY_ENABLED = "flip_notify_enabled"
  private const val KEY_PM_NOTIFY_ENABLED = "pm_notify_enabled"
  private const val KEY_LIVE_NOTIFY_ENABLED = "live_notify_enabled"
  private const val KEY_LIVE_NOTIFY_SCOPE = "live_notify_scope"
  private const val KEY_FOLLOWED_USER_IDS = "followed_user_ids"
  private const val KEY_FLIP_POLL_INTERVAL_SEC = "flip_poll_interval_sec"
  private const val KEY_FLIP_POLL_ONLY_PENDING = "flip_poll_only_pending"
  private const val KEY_HAS_PENDING_FLIPS = "has_pending_flips"
  private const val KEY_PENDING_FLIP_COUNT = "pending_flip_count"
  private const val KEY_QUIET_HOURS_ENABLED = "quiet_hours_enabled"
  private const val KEY_QUIET_START_HOUR = "quiet_start_hour"
  private const val KEY_QUIET_END_HOUR = "quiet_end_hour"
  private const val KEY_NIM_APP_KEY = "nim_app_key"
  private const val KEY_NIM_ACCOUNT = "nim_account"
  private const val KEY_NIM_TOKEN = "nim_token"
  private const val KEY_POCKET_TOKEN = "pocket_token"
  private const val KEY_AUTH_EXPIRED_TOKEN = "auth_expired_token"
  private const val KEY_POCKET_DEVICE_ID = "pocket_device_id"
  private const val KEY_POCKET_CLIENT_PROFILE = "pocket_client_profile"
  private const val KEY_SELF_ACCOUNT_ID = "self_account_id"
  private const val KEY_SELF_USER_ID = "self_user_id"
  private const val KEY_WATCHED_ROOMS_JSON = "watched_rooms_json"

  private const val KEY_KNOWN_ANSWERED_FLIP_IDS = "known_answered_flip_ids"
  private const val KEY_KNOWN_PENDING_FLIP_IDS = "known_pending_flip_ids"
  private const val KEY_FLIP_BASELINE_READY = "flip_baseline_ready"
  private const val KEY_FLIP_BASELINE_ACCOUNT = "flip_baseline_account"
  private const val KEY_FLIP_BASELINE_SEEDED_AT = "flip_baseline_seeded_at"
  private const val KEY_LAST_FLIP_CHECK_AT = "last_flip_check_at"
  private const val KEY_LAST_FLIP_ERROR = "last_flip_error"
  private const val KEY_LAST_SERVICE_STARTED_AT = "last_service_started_at"
  private const val KEY_LAST_REVIVE_AT = "last_revive_at"
  private const val KEY_EXCLUDE_FROM_RECENTS = "exclude_from_recents"
  private const val KEY_LAST_GLOBAL_FEED_TIME = "last_global_feed_time"
  private const val KEY_SEEN_ROOM_MSG_IDS = "seen_room_msg_ids"

  private const val KEY_PM_BASELINE_READY = "pm_baseline_ready"
  private const val KEY_PM_BASELINE_ACCOUNT = "pm_baseline_account"
  private const val KEY_PM_BASELINE_SEEDED_AT = "pm_baseline_seeded_at"
  private const val KEY_PM_LAST_SEEN_MAP = "pm_last_seen_map"
  private const val KEY_PM_LAST_UNREAD_MAP = "pm_last_unread_map"
  private const val KEY_LAST_PM_CHECK_AT = "last_pm_check_at"
  private const val KEY_LAST_PM_ERROR = "last_pm_error"
  private const val KEY_UNREAD_PM_COUNT = "unread_pm_count"
  private const val KEY_KNOWN_LIVE_IDS = "known_live_ids"
  private const val KEY_LIVE_BASELINE_READY = "live_baseline_ready"
  private const val KEY_LIVE_BASELINE_ACCOUNT = "live_baseline_account"
  private const val KEY_LIVE_BASELINE_SCOPE = "live_baseline_scope"
  private const val KEY_LIVE_BASELINE_SEEDED_AT = "live_baseline_seeded_at"
  private const val KEY_LAST_LIVE_CHECK_AT = "last_live_check_at"
  private const val KEY_LAST_LIVE_ERROR = "last_live_error"
  private const val KEY_ONGOING_LIVE_COUNT = "ongoing_live_count"
  private const val KEY_STOPPED_BY_NOTIFICATION = "stopped_by_notification"
  private const val KEY_NEXT_ALERT_NOTIFY_ID = "next_alert_notify_id"

  private const val ALERT_NOTIFY_ID_MIN = 20_000
  private const val ALERT_NOTIFY_ID_RANGE = 10_000

  const val MAX_ANSWERED_IDS = 300
  const val MAX_PENDING_IDS = 200
  const val MAX_PM_LAST_SEEN = 200
  const val MAX_KNOWN_LIVE_IDS = 300
  const val MAX_PERSISTED_SEEN_MSG_IDS = 100
  const val MAX_SPOOL_ITEMS = 200
  private const val SPOOL_FILE_NAME = "yaya_global_feed_spool.json"

  private val storeLock = Any()
  private val spoolLock = Any()
  private var spoolCache: ArrayDeque<GlobalFeedSpoolItem>? = null

  private fun prefs(context: Context) =
    context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  internal fun accountFingerprint(config: PushConfig): String {
    val uid = config.selfUserId.trim()
    if (uid.isNotEmpty()) return "u:$uid"
    val tok = config.pocketToken.trim()
    if (tok.isNotEmpty()) return "t:${tok.hashCode()}:${tok.length}"
    return ""
  }

  private fun currentAccountFingerprintLocked(p: android.content.SharedPreferences): String {
    val uid = (p.getString(KEY_SELF_USER_ID, "") ?: "").trim()
    if (uid.isNotEmpty()) return "u:$uid"
    val tok = (p.getString(KEY_POCKET_TOKEN, "") ?: "").trim()
    if (tok.isNotEmpty()) return "t:${tok.hashCode()}:${tok.length}"
    return ""
  }

  fun isCurrentAccountFingerprint(context: Context, expectedFingerprint: String): Boolean = synchronized(storeLock) {
    currentAccountFingerprintLocked(prefs(context)) == expectedFingerprint
  }

  fun normalizeLiveNotifyScope(raw: String?): String {
    return when (raw?.trim()?.lowercase()) {
      "watched" -> "watched"
      "all" -> "all"
      else -> "followed"
    }
  }

  fun hasAnyFeatureEnabled(config: PushConfig): Boolean {
    return config.roomNotifyEnabled ||
      config.flipNotifyEnabled ||
      config.pmNotifyEnabled ||
      config.liveNotifyEnabled
  }

  private fun clampInterval(sec: Int): Int = sec.coerceIn(60, 600)
  private fun clampHour(hour: Int): Int = hour.coerceIn(0, 23)

  fun load(context: Context): PushConfig = synchronized(storeLock) {
    val p = prefs(context)
    val rooms = parseRoomsJson(p.getString(KEY_WATCHED_ROOMS_JSON, "[]") ?: "[]")
    PushConfig(
      enabled = p.getBoolean(KEY_ENABLED, false),
      bootAutostart = p.getBoolean(KEY_BOOT_AUTOSTART, false),
      roomNotifyEnabled = p.getBoolean(KEY_ROOM_NOTIFY_ENABLED, false),
      includeGuestIdols = p.getBoolean(KEY_INCLUDE_GUEST_IDOLS, false),
      flipNotifyEnabled = p.getBoolean(KEY_FLIP_NOTIFY_ENABLED, false),
      pmNotifyEnabled = p.getBoolean(KEY_PM_NOTIFY_ENABLED, true),
      liveNotifyEnabled = p.getBoolean(KEY_LIVE_NOTIFY_ENABLED, false),
      liveNotifyScope = normalizeLiveNotifyScope(p.getString(KEY_LIVE_NOTIFY_SCOPE, "followed")),
      followedUserIds = parseStringIdJson(p.getString(KEY_FOLLOWED_USER_IDS, "[]") ?: "[]"),
      flipPollIntervalSec = clampInterval(p.getInt(KEY_FLIP_POLL_INTERVAL_SEC, 120)),
      flipPollOnlyWhenPending = p.getBoolean(KEY_FLIP_POLL_ONLY_PENDING, true),
      hasPendingFlips = p.getBoolean(KEY_HAS_PENDING_FLIPS, false),
      pendingFlipCount = p.getInt(KEY_PENDING_FLIP_COUNT, 0).coerceAtLeast(0),
      quietHoursEnabled = p.getBoolean(KEY_QUIET_HOURS_ENABLED, false),
      quietStartHour = clampHour(p.getInt(KEY_QUIET_START_HOUR, 0)),
      quietEndHour = clampHour(p.getInt(KEY_QUIET_END_HOUR, 8)),
      nimAppKey = p.getString(KEY_NIM_APP_KEY, "") ?: "",
      nimAccount = p.getString(KEY_NIM_ACCOUNT, "") ?: "",
      nimToken = p.getString(KEY_NIM_TOKEN, "") ?: "",
      pocketToken = p.getString(KEY_POCKET_TOKEN, "") ?: "",
      pocketDeviceId = p.getString(KEY_POCKET_DEVICE_ID, "") ?: "",
      pocketClientProfile = p.getString(KEY_POCKET_CLIENT_PROFILE, "pocket48") ?: "pocket48",
      selfAccountId = p.getString(KEY_SELF_ACCOUNT_ID, "") ?: "",
      selfUserId = p.getString(KEY_SELF_USER_ID, "") ?: "",
      watchedRooms = rooms,
    )
  }

  fun save(context: Context, config: PushConfig) = synchronized(storeLock) {
    val p = prefs(context)
    val prevBaselineAccount = p.getString(KEY_FLIP_BASELINE_ACCOUNT, "") ?: ""
    val prevPmBaselineAccount = p.getString(KEY_PM_BASELINE_ACCOUNT, "") ?: ""
    val prevLiveBaselineAccount = p.getString(KEY_LIVE_BASELINE_ACCOUNT, "") ?: ""
    val prevLiveEnabled = p.getBoolean(KEY_LIVE_NOTIFY_ENABLED, false)
    val prevLiveScope = normalizeLiveNotifyScope(p.getString(KEY_LIVE_NOTIFY_SCOPE, "followed"))
    val nextAccount = accountFingerprint(config)
    val nextLiveScope = normalizeLiveNotifyScope(config.liveNotifyScope)
    val accountChanged = nextAccount != prevBaselineAccount && (nextAccount.isNotEmpty() || prevBaselineAccount.isNotEmpty())
    val pmAccountChanged = nextAccount != prevPmBaselineAccount && (nextAccount.isNotEmpty() || prevPmBaselineAccount.isNotEmpty())
    val liveAccountChanged = nextAccount != prevLiveBaselineAccount && (nextAccount.isNotEmpty() || prevLiveBaselineAccount.isNotEmpty())
    val liveScopeChanged = nextLiveScope != prevLiveScope
    val liveReenabled = !prevLiveEnabled && config.liveNotifyEnabled

    val roomsArr = JSONArray()
    for (r in config.watchedRooms) {
      val sid = r.serverId.trim()
      if (sid.isEmpty()) continue
      roomsArr.put(
        JSONObject().apply {
          put("serverId", sid)
          put("channelId", r.channelId.trim())
          put("smallChannelId", r.smallChannelId.trim())
          put("memberId", r.memberId.trim())
          put("memberName", r.memberName.trim().ifEmpty { "成员" })
          put("ownerId", r.ownerId.trim())
          put("ownerAccId", r.ownerAccId.trim())
          put("notifyBigRoom", r.notifyBigRoom)
          put("notifySmallRoom", r.notifySmallRoom)
        },
      )
    }

    val followedArr = JSONArray()
    for (id in normalizeStringIdList(config.followedUserIds)) {
      followedArr.put(id)
    }

    val editor = p.edit()
      .putBoolean(KEY_ENABLED, config.enabled)
      .putBoolean(KEY_BOOT_AUTOSTART, config.bootAutostart)
      .putBoolean(KEY_ROOM_NOTIFY_ENABLED, config.roomNotifyEnabled)
      .putBoolean(KEY_INCLUDE_GUEST_IDOLS, config.includeGuestIdols)
      .putBoolean(KEY_FLIP_NOTIFY_ENABLED, config.flipNotifyEnabled)
      .putBoolean(KEY_PM_NOTIFY_ENABLED, config.pmNotifyEnabled)
      .putBoolean(KEY_LIVE_NOTIFY_ENABLED, config.liveNotifyEnabled)
      .putString(KEY_LIVE_NOTIFY_SCOPE, nextLiveScope)
      .putString(KEY_FOLLOWED_USER_IDS, followedArr.toString())
      .putInt(KEY_FLIP_POLL_INTERVAL_SEC, clampInterval(config.flipPollIntervalSec))
      .putBoolean(KEY_FLIP_POLL_ONLY_PENDING, config.flipPollOnlyWhenPending)
      .putBoolean(KEY_HAS_PENDING_FLIPS, config.hasPendingFlips)
      .putInt(KEY_PENDING_FLIP_COUNT, config.pendingFlipCount.coerceAtLeast(0))
      .putBoolean(KEY_QUIET_HOURS_ENABLED, config.quietHoursEnabled)
      .putInt(KEY_QUIET_START_HOUR, clampHour(config.quietStartHour))
      .putInt(KEY_QUIET_END_HOUR, clampHour(config.quietEndHour))
      .putString(KEY_NIM_APP_KEY, config.nimAppKey.trim())
      .putString(KEY_NIM_ACCOUNT, config.nimAccount.trim())
      .putString(KEY_POCKET_DEVICE_ID, config.pocketDeviceId.trim())
      .putString(KEY_POCKET_CLIENT_PROFILE, config.pocketClientProfile.trim().ifEmpty { "pocket48" })
      .putString(KEY_SELF_ACCOUNT_ID, config.selfAccountId.trim())
      .putString(KEY_SELF_USER_ID, config.selfUserId.trim())
      .putString(KEY_WATCHED_ROOMS_JSON, roomsArr.toString())

    val cleanNimToken = config.nimToken.trim()
    if (cleanNimToken.isEmpty()) editor.remove(KEY_NIM_TOKEN) else editor.putString(KEY_NIM_TOKEN, cleanNimToken)
    val cleanPocketToken = config.pocketToken.trim()
    val prevPocketToken = (p.getString(KEY_POCKET_TOKEN, "") ?: "").trim()
    val pocketTokenChanged = cleanPocketToken != prevPocketToken
    if (cleanPocketToken.isEmpty()) editor.remove(KEY_POCKET_TOKEN) else editor.putString(KEY_POCKET_TOKEN, cleanPocketToken)
    if (pocketTokenChanged) {
      editor
        .remove(KEY_LAST_GLOBAL_FEED_TIME)
        .putString(KEY_SEEN_ROOM_MSG_IDS, "[]")
    }
    val prevExpiredToken = p.getString(KEY_AUTH_EXPIRED_TOKEN, "") ?: ""
    if (prevExpiredToken.isNotEmpty() && prevExpiredToken != cleanPocketToken) {
      editor.remove(KEY_AUTH_EXPIRED_TOKEN)
    }

    if (accountChanged) {
      editor
        .putBoolean(KEY_FLIP_BASELINE_READY, false)
        .putString(KEY_FLIP_BASELINE_ACCOUNT, nextAccount)
        .putLong(KEY_FLIP_BASELINE_SEEDED_AT, 0L)
        .putLong(KEY_LAST_FLIP_CHECK_AT, 0L)
        .putString(KEY_KNOWN_ANSWERED_FLIP_IDS, "[]")
        .putString(KEY_KNOWN_PENDING_FLIP_IDS, "[]")
        .putString(KEY_LAST_FLIP_ERROR, "")
    }
    if (pmAccountChanged) {
      editor
        .putBoolean(KEY_PM_BASELINE_READY, false)
        .putString(KEY_PM_BASELINE_ACCOUNT, nextAccount)
        .putLong(KEY_PM_BASELINE_SEEDED_AT, 0L)
        .putString(KEY_PM_LAST_SEEN_MAP, "{}")
        .putString(KEY_PM_LAST_UNREAD_MAP, "{}")
        .putString(KEY_LAST_PM_ERROR, "")
        .putInt(KEY_UNREAD_PM_COUNT, 0)
    }
    if (liveAccountChanged) {
      editor
        .putBoolean(KEY_LIVE_BASELINE_READY, false)
        .putString(KEY_LIVE_BASELINE_ACCOUNT, nextAccount)
        .putString(KEY_LIVE_BASELINE_SCOPE, nextLiveScope)
        .putLong(KEY_LIVE_BASELINE_SEEDED_AT, 0L)
        .putLong(KEY_LAST_LIVE_CHECK_AT, 0L)
        .putString(KEY_KNOWN_LIVE_IDS, "[]")
        .putString(KEY_LAST_LIVE_ERROR, "")
        .putInt(KEY_ONGOING_LIVE_COUNT, 0)
    } else if (liveScopeChanged || liveReenabled) {
      editor
        .putBoolean(KEY_LIVE_BASELINE_READY, false)
        .putString(KEY_LIVE_BASELINE_ACCOUNT, nextAccount)
        .putString(KEY_LIVE_BASELINE_SCOPE, nextLiveScope)
        .putLong(KEY_LIVE_BASELINE_SEEDED_AT, 0L)
      if (liveScopeChanged) {
        editor.putInt(KEY_ONGOING_LIVE_COUNT, 0)
      }
    }
    editor.apply()
  }

  fun updateFromJson(context: Context, configJson: String): PushConfig {
    val obj = JSONObject(configJson)
    val prev = load(context)
    val rooms = if (obj.has("watchedRooms") && !obj.isNull("watchedRooms")) {
      parseRoomsArray(obj.optJSONArray("watchedRooms"))
    } else {
      prev.watchedRooms
    }
    val followedUserIds = if (obj.has("followedUserIds") && !obj.isNull("followedUserIds")) {
      parseStringIdArray(obj.optJSONArray("followedUserIds"))
    } else {
      prev.followedUserIds
    }
    val next = PushConfig(
      enabled = if (obj.has("enabled")) obj.optBoolean("enabled", prev.enabled) else prev.enabled,
      bootAutostart = if (obj.has("bootAutostart")) obj.optBoolean("bootAutostart", prev.bootAutostart) else prev.bootAutostart,
      roomNotifyEnabled = if (obj.has("roomNotifyEnabled")) obj.optBoolean("roomNotifyEnabled", prev.roomNotifyEnabled) else prev.roomNotifyEnabled,
      includeGuestIdols = if (obj.has("includeGuestIdols")) obj.optBoolean("includeGuestIdols", prev.includeGuestIdols) else prev.includeGuestIdols,
      flipNotifyEnabled = if (obj.has("flipNotifyEnabled")) obj.optBoolean("flipNotifyEnabled", prev.flipNotifyEnabled) else prev.flipNotifyEnabled,
      pmNotifyEnabled = if (obj.has("pmNotifyEnabled")) obj.optBoolean("pmNotifyEnabled", prev.pmNotifyEnabled) else prev.pmNotifyEnabled,
      liveNotifyEnabled = if (obj.has("liveNotifyEnabled")) obj.optBoolean("liveNotifyEnabled", prev.liveNotifyEnabled) else prev.liveNotifyEnabled,
      liveNotifyScope = normalizeLiveNotifyScope(
        if (obj.has("liveNotifyScope") && !obj.isNull("liveNotifyScope")) {
          obj.optString("liveNotifyScope", prev.liveNotifyScope)
        } else {
          prev.liveNotifyScope
        },
      ),
      followedUserIds = followedUserIds,
      flipPollIntervalSec = clampInterval(
        if (obj.has("flipPollIntervalSec")) obj.optInt("flipPollIntervalSec", prev.flipPollIntervalSec) else prev.flipPollIntervalSec,
      ),
      flipPollOnlyWhenPending = if (obj.has("flipPollOnlyWhenPending")) {
        obj.optBoolean("flipPollOnlyWhenPending", prev.flipPollOnlyWhenPending)
      } else {
        prev.flipPollOnlyWhenPending
      },
      hasPendingFlips = if (obj.has("hasPendingFlips")) obj.optBoolean("hasPendingFlips", prev.hasPendingFlips) else prev.hasPendingFlips,
      pendingFlipCount = (
        if (obj.has("pendingFlipCount")) obj.optInt("pendingFlipCount", prev.pendingFlipCount) else prev.pendingFlipCount
      ).coerceAtLeast(0),
      quietHoursEnabled = if (obj.has("quietHoursEnabled")) obj.optBoolean("quietHoursEnabled", prev.quietHoursEnabled) else prev.quietHoursEnabled,
      quietStartHour = clampHour(
        if (obj.has("quietStartHour")) obj.optInt("quietStartHour", prev.quietStartHour) else prev.quietStartHour,
      ),
      quietEndHour = clampHour(
        if (obj.has("quietEndHour")) obj.optInt("quietEndHour", prev.quietEndHour) else prev.quietEndHour,
      ),
      nimAppKey = if (obj.has("nimAppKey")) obj.optString("nimAppKey", "").trim() else prev.nimAppKey,
      nimAccount = if (obj.has("nimAccount")) obj.optString("nimAccount", "").trim() else prev.nimAccount,
      nimToken = if (obj.has("nimToken")) obj.optString("nimToken", "").trim() else prev.nimToken,
      pocketToken = if (obj.has("pocketToken")) obj.optString("pocketToken", "").trim() else prev.pocketToken,
      pocketDeviceId = if (obj.has("pocketDeviceId")) obj.optString("pocketDeviceId", "").trim() else prev.pocketDeviceId,
      pocketClientProfile = if (obj.has("pocketClientProfile")) {
        obj.optString("pocketClientProfile", "pocket48").trim().ifEmpty { "pocket48" }
      } else {
        prev.pocketClientProfile
      },
      selfAccountId = if (obj.has("selfAccountId")) obj.optString("selfAccountId", "").trim() else prev.selfAccountId,
      selfUserId = if (obj.has("selfUserId")) obj.optString("selfUserId", "").trim() else prev.selfUserId,
      watchedRooms = rooms,
    )
    save(context, next)
    return next
  }

  fun setEnabled(context: Context, enabled: Boolean) = synchronized(storeLock) {
    prefs(context).edit().putBoolean(KEY_ENABLED, enabled).apply()
  }

  fun isStoppedByNotification(context: Context): Boolean = synchronized(storeLock) {
    prefs(context).getBoolean(KEY_STOPPED_BY_NOTIFICATION, false)
  }

  fun setStoppedByNotification(context: Context, stopped: Boolean) = synchronized(storeLock) {
    prefs(context).edit().putBoolean(KEY_STOPPED_BY_NOTIFICATION, stopped).apply()
  }

  fun getAuthExpiredToken(context: Context): String = synchronized(storeLock) {
    prefs(context).getString(KEY_AUTH_EXPIRED_TOKEN, "") ?: ""
  }

  fun setAuthExpiredToken(context: Context, token: String) = synchronized(storeLock) {
    val clean = token.trim()
    val editor = prefs(context).edit()
    if (clean.isEmpty()) {
      editor.remove(KEY_AUTH_EXPIRED_TOKEN)
    } else {
      editor.putString(KEY_AUTH_EXPIRED_TOKEN, clean)
    }
    editor.apply()
  }

  fun clearSensitiveCredentials(context: Context) = synchronized(storeLock) {
    prefs(context).edit()
      .remove(KEY_NIM_TOKEN)
      .remove(KEY_POCKET_TOKEN)
      .remove(KEY_AUTH_EXPIRED_TOKEN)
      .remove(KEY_LAST_GLOBAL_FEED_TIME)
      .putString(KEY_SEEN_ROOM_MSG_IDS, "[]")
      .apply()
  }

  fun nextAlertNotifyId(context: Context): Int = synchronized(storeLock) {
    val p = prefs(context)
    val raw = p.getInt(KEY_NEXT_ALERT_NOTIFY_ID, ALERT_NOTIFY_ID_MIN)
    val current = if (raw in ALERT_NOTIFY_ID_MIN until (ALERT_NOTIFY_ID_MIN + ALERT_NOTIFY_ID_RANGE)) {
      raw
    } else {
      ALERT_NOTIFY_ID_MIN
    }
    val next = ALERT_NOTIFY_ID_MIN + ((current - ALERT_NOTIFY_ID_MIN + 1) % ALERT_NOTIFY_ID_RANGE)
    p.edit().putInt(KEY_NEXT_ALERT_NOTIFY_ID, next).apply()
    current
  }

  fun setPendingFlipsState(context: Context, hasPending: Boolean, pendingCount: Int) = synchronized(storeLock) {
    prefs(context).edit()
      .putBoolean(KEY_HAS_PENDING_FLIPS, hasPending || pendingCount > 0)
      .putInt(KEY_PENDING_FLIP_COUNT, pendingCount.coerceAtLeast(0))
      .apply()
  }

  fun recordServiceStarted(context: Context, timestampMs: Long = System.currentTimeMillis()) = synchronized(storeLock) {
    prefs(context).edit().putLong(KEY_LAST_SERVICE_STARTED_AT, timestampMs).apply()
  }

  fun getLastServiceStartedAt(context: Context): Long = synchronized(storeLock) {
    prefs(context).getLong(KEY_LAST_SERVICE_STARTED_AT, 0L)
  }

  fun recordReviveAt(context: Context, ts: Long = System.currentTimeMillis()) = synchronized(storeLock) {
    prefs(context).edit().putLong(KEY_LAST_REVIVE_AT, ts).apply()
  }

  fun getLastReviveAt(context: Context): Long = synchronized(storeLock) {
    prefs(context).getLong(KEY_LAST_REVIVE_AT, 0L)
  }

  fun getLastGlobalFeedTime(context: Context): Long = synchronized(storeLock) {
    prefs(context).getLong(KEY_LAST_GLOBAL_FEED_TIME, 0L)
  }

  fun setLastGlobalFeedTime(context: Context, ts: Long, reset: Boolean = false) = synchronized(storeLock) {
    val p = prefs(context)
    if (reset) {
      p.edit().putLong(KEY_LAST_GLOBAL_FEED_TIME, ts.coerceAtLeast(0L)).apply()
      return@synchronized
    }
    if (ts <= 0L) return@synchronized
    val prev = p.getLong(KEY_LAST_GLOBAL_FEED_TIME, 0L)
    if (ts > prev) {
      p.edit().putLong(KEY_LAST_GLOBAL_FEED_TIME, ts).apply()
    }
  }

  fun getSeenRoomMsgIds(context: Context): LinkedHashSet<String> = synchronized(storeLock) {
    readIdSet(prefs(context).getString(KEY_SEEN_ROOM_MSG_IDS, "[]"))
  }

  fun saveSeenRoomMsgIds(context: Context, ids: Collection<String>) = synchronized(storeLock) {
    prefs(context).edit()
      .putString(KEY_SEEN_ROOM_MSG_IDS, writeBoundedIdSet(ids, MAX_PERSISTED_SEEN_MSG_IDS))
      .apply()
  }

  fun getLastFlipCheckAt(context: Context): Long = synchronized(storeLock) {
    prefs(context).getLong(KEY_LAST_FLIP_CHECK_AT, 0L)
  }

  fun getLastFlipError(context: Context): String = synchronized(storeLock) {
    prefs(context).getString(KEY_LAST_FLIP_ERROR, "") ?: ""
  }

  fun recordFlipCheck(
    context: Context,
    checkedAtMs: Long,
    error: String,
    hasPending: Boolean? = null,
    pendingCount: Int? = null,
  ) = synchronized(storeLock) {
    val editor = prefs(context).edit()
      .putLong(KEY_LAST_FLIP_CHECK_AT, checkedAtMs)
      .putString(KEY_LAST_FLIP_ERROR, error)
    if (hasPending != null) editor.putBoolean(KEY_HAS_PENDING_FLIPS, hasPending)
    if (pendingCount != null) editor.putInt(KEY_PENDING_FLIP_COUNT, pendingCount.coerceAtLeast(0))
    editor.apply()
  }

  fun isFlipBaselineReady(context: Context, config: PushConfig): Boolean = synchronized(storeLock) {
    val p = prefs(context)
    val ready = p.getBoolean(KEY_FLIP_BASELINE_READY, false)
    val acc = p.getString(KEY_FLIP_BASELINE_ACCOUNT, "") ?: ""
    ready && acc == accountFingerprint(config)
  }

  fun getFlipBaselineSeededAt(context: Context, config: PushConfig): Long = synchronized(storeLock) {
    val p = prefs(context)
    val acc = p.getString(KEY_FLIP_BASELINE_ACCOUNT, "") ?: ""
    if (acc != accountFingerprint(config)) return@synchronized 0L
    p.getLong(KEY_FLIP_BASELINE_SEEDED_AT, 0L)
  }

  fun getKnownAnsweredFlipIds(context: Context): LinkedHashSet<String> = synchronized(storeLock) {
    readIdSet(prefs(context).getString(KEY_KNOWN_ANSWERED_FLIP_IDS, "[]"))
  }

  fun getKnownPendingFlipIds(context: Context): LinkedHashSet<String> = synchronized(storeLock) {
    readIdSet(prefs(context).getString(KEY_KNOWN_PENDING_FLIP_IDS, "[]"))
  }

  fun saveFlipBaselineAndSets(
    context: Context,
    config: PushConfig,
    baselineReady: Boolean,
    answeredIds: Collection<String>,
    pendingIds: Collection<String>,
    seededAtMs: Long = System.currentTimeMillis(),
    expectedFingerprint: String? = null,
  ): Boolean = synchronized(storeLock) {
    val p = prefs(context)
    val fp = accountFingerprint(config)
    if (expectedFingerprint != null) {
      if (fp != expectedFingerprint || currentAccountFingerprintLocked(p) != expectedFingerprint) {
        return@synchronized false
      }
    }
    val prevAcc = p.getString(KEY_FLIP_BASELINE_ACCOUNT, "") ?: ""
    val prevSeededAt = if (prevAcc == fp) p.getLong(KEY_FLIP_BASELINE_SEEDED_AT, 0L) else 0L
    val effectiveSeededAt = if (prevSeededAt > 0L) prevSeededAt else seededAtMs
    p.edit()
      .putBoolean(KEY_FLIP_BASELINE_READY, baselineReady)
      .putString(KEY_FLIP_BASELINE_ACCOUNT, fp)
      .putLong(KEY_FLIP_BASELINE_SEEDED_AT, effectiveSeededAt)
      .putString(KEY_KNOWN_ANSWERED_FLIP_IDS, writeBoundedIdSet(answeredIds, MAX_ANSWERED_IDS))
      .putString(KEY_KNOWN_PENDING_FLIP_IDS, writeBoundedIdSet(pendingIds, MAX_PENDING_IDS))
      .apply()
    true
  }

  fun addKnownAnsweredFlipId(
    context: Context,
    questionId: String,
    expectedFingerprint: String? = null,
  ) = synchronized(storeLock) {
    val clean = questionId.trim()
    if (clean.isEmpty()) return@synchronized
    val p = prefs(context)
    if (expectedFingerprint != null && currentAccountFingerprintLocked(p) != expectedFingerprint) {
      return@synchronized
    }
    val set = readIdSet(p.getString(KEY_KNOWN_ANSWERED_FLIP_IDS, "[]"))
    set.remove(clean)
    set.add(clean)
    p.edit().putString(KEY_KNOWN_ANSWERED_FLIP_IDS, writeBoundedIdSet(set, MAX_ANSWERED_IDS)).apply()
  }

  fun isPmBaselineReady(context: Context, config: PushConfig): Boolean = synchronized(storeLock) {
    val p = prefs(context)
    val ready = p.getBoolean(KEY_PM_BASELINE_READY, false)
    val acc = p.getString(KEY_PM_BASELINE_ACCOUNT, "") ?: ""
    ready && acc == accountFingerprint(config)
  }

  fun getPmBaselineSeededAt(context: Context, config: PushConfig): Long = synchronized(storeLock) {
    val p = prefs(context)
    val acc = p.getString(KEY_PM_BASELINE_ACCOUNT, "") ?: ""
    if (acc != accountFingerprint(config)) return@synchronized 0L
    p.getLong(KEY_PM_BASELINE_SEEDED_AT, 0L)
  }

  fun getPmLastSeenMap(context: Context): LinkedHashMap<String, Long> = synchronized(storeLock) {
    readLongMap(prefs(context).getString(KEY_PM_LAST_SEEN_MAP, "{}"))
  }

  fun getPmLastUnreadMap(context: Context): LinkedHashMap<String, Int> = synchronized(storeLock) {
    readIntMap(prefs(context).getString(KEY_PM_LAST_UNREAD_MAP, "{}"))
  }

  fun savePmBaselineAndMap(
    context: Context,
    config: PushConfig,
    baselineReady: Boolean,
    seenMap: Map<String, Long>,
    seededAtMs: Long = System.currentTimeMillis(),
    expectedFingerprint: String? = null,
    unreadMap: Map<String, Int>? = null,
  ): Boolean = synchronized(storeLock) {
    val p = prefs(context)
    val fp = accountFingerprint(config)
    if (expectedFingerprint != null) {
      if (fp != expectedFingerprint || currentAccountFingerprintLocked(p) != expectedFingerprint) {
        return@synchronized false
      }
    }
    val prevAcc = p.getString(KEY_PM_BASELINE_ACCOUNT, "") ?: ""
    val prevSeededAt = if (prevAcc == fp) p.getLong(KEY_PM_BASELINE_SEEDED_AT, 0L) else 0L
    val effectiveSeededAt = when {
      prevSeededAt > 0L && seededAtMs > 0L -> minOf(prevSeededAt, seededAtMs)
      prevSeededAt > 0L -> prevSeededAt
      else -> seededAtMs
    }
    val editor = p.edit()
      .putBoolean(KEY_PM_BASELINE_READY, baselineReady)
      .putString(KEY_PM_BASELINE_ACCOUNT, fp)
      .putLong(KEY_PM_BASELINE_SEEDED_AT, effectiveSeededAt)
      .putString(KEY_PM_LAST_SEEN_MAP, writeBoundedLongMap(seenMap, MAX_PM_LAST_SEEN))
    if (unreadMap != null) {
      editor.putString(KEY_PM_LAST_UNREAD_MAP, writeBoundedIntMap(unreadMap, seenMap, MAX_PM_LAST_SEEN))
    }
    editor.apply()
    true
  }

  fun updatePmLastSeen(
    context: Context,
    targetUserId: String,
    timeMs: Long,
    expectedFingerprint: String? = null,
    unreadCount: Int? = null,
  ) = synchronized(storeLock) {
    val clean = targetUserId.trim()
    if (clean.isEmpty() || timeMs <= 0L) return@synchronized
    val p = prefs(context)
    if (expectedFingerprint != null && currentAccountFingerprintLocked(p) != expectedFingerprint) {
      return@synchronized
    }
    val map = readLongMap(p.getString(KEY_PM_LAST_SEEN_MAP, "{}"))
    val prev = map[clean] ?: 0L
    val editor = p.edit()
    var changed = false
    if (timeMs > prev) {
      map[clean] = timeMs
      editor.putString(KEY_PM_LAST_SEEN_MAP, writeBoundedLongMap(map, MAX_PM_LAST_SEEN))
      changed = true
    }
    if (unreadCount != null) {
      val unreadMap = readIntMap(p.getString(KEY_PM_LAST_UNREAD_MAP, "{}"))
      val safeUnread = unreadCount.coerceAtLeast(0)
      if (safeUnread > 0) {
        if (unreadMap[clean] != safeUnread) {
          unreadMap[clean] = safeUnread
          editor.putString(KEY_PM_LAST_UNREAD_MAP, writeBoundedIntMap(unreadMap, map, MAX_PM_LAST_SEEN))
          changed = true
        }
      } else if (unreadMap.remove(clean) != null) {
        editor.putString(KEY_PM_LAST_UNREAD_MAP, writeBoundedIntMap(unreadMap, map, MAX_PM_LAST_SEEN))
        changed = true
      }
    }
    if (changed) editor.apply()
  }

  fun recordPmCheck(
    context: Context,
    checkedAtMs: Long,
    error: String,
    unreadCount: Int? = null,
  ) = synchronized(storeLock) {
    val editor = prefs(context).edit()
      .putLong(KEY_LAST_PM_CHECK_AT, checkedAtMs)
      .putString(KEY_LAST_PM_ERROR, error)
    if (unreadCount != null) editor.putInt(KEY_UNREAD_PM_COUNT, unreadCount.coerceAtLeast(0))
    editor.apply()
  }

  fun getLastPmCheckAt(context: Context): Long = synchronized(storeLock) {
    prefs(context).getLong(KEY_LAST_PM_CHECK_AT, 0L)
  }

  fun getLastPmError(context: Context): String = synchronized(storeLock) {
    prefs(context).getString(KEY_LAST_PM_ERROR, "") ?: ""
  }

  fun getUnreadPmCount(context: Context): Int = synchronized(storeLock) {
    prefs(context).getInt(KEY_UNREAD_PM_COUNT, 0).coerceAtLeast(0)
  }

  fun isLiveBaselineReady(context: Context, config: PushConfig): Boolean = synchronized(storeLock) {
    val p = prefs(context)
    val ready = p.getBoolean(KEY_LIVE_BASELINE_READY, false)
    val acc = p.getString(KEY_LIVE_BASELINE_ACCOUNT, "") ?: ""
    val scope = normalizeLiveNotifyScope(p.getString(KEY_LIVE_BASELINE_SCOPE, "followed"))
    ready && acc == accountFingerprint(config) && scope == normalizeLiveNotifyScope(config.liveNotifyScope)
  }

  fun getLiveBaselineSeededAt(context: Context, config: PushConfig): Long = synchronized(storeLock) {
    val p = prefs(context)
    val acc = p.getString(KEY_LIVE_BASELINE_ACCOUNT, "") ?: ""
    val scope = normalizeLiveNotifyScope(p.getString(KEY_LIVE_BASELINE_SCOPE, "followed"))
    if (acc != accountFingerprint(config) || scope != normalizeLiveNotifyScope(config.liveNotifyScope)) {
      return@synchronized 0L
    }
    p.getLong(KEY_LIVE_BASELINE_SEEDED_AT, 0L)
  }

  fun getKnownLiveIds(context: Context): LinkedHashSet<String> = synchronized(storeLock) {
    readIdSet(prefs(context).getString(KEY_KNOWN_LIVE_IDS, "[]"))
  }

  fun saveLiveBaselineAndIds(
    context: Context,
    config: PushConfig,
    baselineReady: Boolean,
    knownLiveIds: Collection<String>,
    seededAtMs: Long = System.currentTimeMillis(),
    expectedFingerprint: String? = null,
  ): Boolean = synchronized(storeLock) {
    val p = prefs(context)
    val fp = accountFingerprint(config)
    val scope = normalizeLiveNotifyScope(config.liveNotifyScope)
    if (expectedFingerprint != null) {
      if (fp != expectedFingerprint || currentAccountFingerprintLocked(p) != expectedFingerprint) {
        return@synchronized false
      }
      val currentScope = normalizeLiveNotifyScope(p.getString(KEY_LIVE_NOTIFY_SCOPE, "followed"))
      if (currentScope != scope) {
        return@synchronized false
      }
    }
    val prevReady = p.getBoolean(KEY_LIVE_BASELINE_READY, false)
    val prevAcc = p.getString(KEY_LIVE_BASELINE_ACCOUNT, "") ?: ""
    val prevScope = normalizeLiveNotifyScope(p.getString(KEY_LIVE_BASELINE_SCOPE, "followed"))
    val prevSeededAt = if (prevReady && prevAcc == fp && prevScope == scope) {
      p.getLong(KEY_LIVE_BASELINE_SEEDED_AT, 0L)
    } else {
      0L
    }
    val effectiveSeededAt = if (prevSeededAt > 0L) prevSeededAt else seededAtMs
    p.edit()
      .putBoolean(KEY_LIVE_BASELINE_READY, baselineReady)
      .putString(KEY_LIVE_BASELINE_ACCOUNT, fp)
      .putString(KEY_LIVE_BASELINE_SCOPE, scope)
      .putLong(KEY_LIVE_BASELINE_SEEDED_AT, effectiveSeededAt)
      .putString(KEY_KNOWN_LIVE_IDS, writeBoundedIdSet(knownLiveIds, MAX_KNOWN_LIVE_IDS))
      .apply()
    true
  }

  fun addKnownLiveId(
    context: Context,
    liveId: String,
    expectedFingerprint: String? = null,
  ) = synchronized(storeLock) {
    val clean = liveId.trim()
    if (clean.isEmpty()) return@synchronized
    val p = prefs(context)
    if (expectedFingerprint != null && currentAccountFingerprintLocked(p) != expectedFingerprint) {
      return@synchronized
    }
    val set = readIdSet(p.getString(KEY_KNOWN_LIVE_IDS, "[]"))
    set.remove(clean)
    set.add(clean)
    p.edit().putString(KEY_KNOWN_LIVE_IDS, writeBoundedIdSet(set, MAX_KNOWN_LIVE_IDS)).apply()
  }

  fun recordLiveCheck(
    context: Context,
    checkedAtMs: Long,
    error: String,
    ongoingCount: Int? = null,
  ) = synchronized(storeLock) {
    val editor = prefs(context).edit()
      .putLong(KEY_LAST_LIVE_CHECK_AT, checkedAtMs)
      .putString(KEY_LAST_LIVE_ERROR, error)
    if (ongoingCount != null) editor.putInt(KEY_ONGOING_LIVE_COUNT, ongoingCount.coerceAtLeast(0))
    editor.apply()
  }

  fun getLastLiveCheckAt(context: Context): Long = synchronized(storeLock) {
    prefs(context).getLong(KEY_LAST_LIVE_CHECK_AT, 0L)
  }

  fun getLastLiveError(context: Context): String = synchronized(storeLock) {
    prefs(context).getString(KEY_LAST_LIVE_ERROR, "") ?: ""
  }

  fun getOngoingLiveCount(context: Context): Int = synchronized(storeLock) {
    prefs(context).getInt(KEY_ONGOING_LIVE_COUNT, 0).coerceAtLeast(0)
  }

  private fun spoolFile(context: Context): File =
    File(context.applicationContext.filesDir, SPOOL_FILE_NAME)

  private fun spoolDedupeKey(item: GlobalFeedSpoolItem): String =
    item.uuid.trim().ifBlank { "${item.serverId}|${item.channelId}|${item.time}|${item.msg.take(24)}" }

  private fun ensureSpoolLoadedLocked(context: Context): ArrayDeque<GlobalFeedSpoolItem> {
    spoolCache?.let { return it }
    val loaded = ArrayDeque<GlobalFeedSpoolItem>()
    val seen = HashSet<String>()
    val file = spoolFile(context)
    if (file.exists()) {
      try {
        val raw = file.readText(Charsets.UTF_8)
        if (raw.isNotBlank()) {
          val arr = JSONArray(raw)
          for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val item = GlobalFeedSpoolItem(
              uuid = obj.optString("uuid", "").trim(),
              serverId = obj.optString("serverId", "").trim(),
              channelId = obj.optString("channelId", "").trim(),
              ownerId = obj.optString("ownerId", "").trim(),
              starName = obj.optString("starName", "").trim(),
              msg = obj.optString("msg", ""),
              msgType = obj.optInt("msgType", 0),
              time = obj.optLong("time", 0L),
            )
            if (seen.add(spoolDedupeKey(item))) {
              loaded.addLast(item)
            }
          }
        }
      } catch (_: Throwable) {
      }
    }
    trimSpoolToCapLocked(loaded)
    spoolCache = loaded
    return loaded
  }

  private fun trimSpoolToCapLocked(cache: ArrayDeque<GlobalFeedSpoolItem>) {
    if (cache.size <= MAX_SPOOL_ITEMS) return
    val newest = cache.sortedByDescending { it.time }.take(MAX_SPOOL_ITEMS)
    cache.clear()
    for (item in newest) {
      cache.addLast(item)
    }
  }

  private fun persistSpoolLocked(context: Context, cache: ArrayDeque<GlobalFeedSpoolItem>) {
    val file = spoolFile(context)
    try {
      val arr = JSONArray()
      for (item in cache) {
        arr.put(
          JSONObject().apply {
            put("uuid", item.uuid)
            put("serverId", item.serverId)
            put("channelId", item.channelId)
            put("ownerId", item.ownerId)
            put("starName", item.starName)
            put("msg", item.msg)
            put("msgType", item.msgType)
            put("time", item.time)
          },
        )
      }
      val payload = arr.toString()
      val tmp = File(file.parentFile, "${file.name}.tmp")
      tmp.writeText(payload, Charsets.UTF_8)
      if (!tmp.renameTo(file)) {
        file.writeText(payload, Charsets.UTF_8)
        tmp.delete()
      }
    } catch (_: Throwable) {
    }
  }

  fun appendGlobalFeedSpool(context: Context, item: GlobalFeedSpoolItem): Boolean = synchronized(spoolLock) {
    val cache = ensureSpoolLoadedLocked(context)
    val key = spoolDedupeKey(item)
    if (cache.any { spoolDedupeKey(it) == key }) {
      return@synchronized false
    }
    cache.addFirst(item)
    trimSpoolToCapLocked(cache)
    persistSpoolLocked(context, cache)
    true
  }

  fun drainGlobalFeedSpool(context: Context): List<GlobalFeedSpoolItem> = synchronized(spoolLock) {
    val cache = ensureSpoolLoadedLocked(context)
    val drained = cache.sortedByDescending { it.time }
    cache.clear()
    val file = spoolFile(context)
    try {
      val tmp = File(file.parentFile, "${file.name}.tmp")
      if (tmp.exists()) tmp.delete()
      if (file.exists() && !file.delete()) {
        file.writeText("[]", Charsets.UTF_8)
      }
    } catch (_: Throwable) {
      try {
        file.writeText("[]", Charsets.UTF_8)
      } catch (_: Throwable) {
      }
    }
    drained
  }

  private fun normalizeStringIdList(ids: Collection<String>): List<String> {
    val out = LinkedHashSet<String>()
    for (id in ids) {
      val trimmed = id.trim()
      if (trimmed.isNotEmpty()) out.add(trimmed)
    }
    return out.toList()
  }

  private fun parseStringIdJson(raw: String): List<String> {
    return try {
      parseStringIdArray(JSONArray(raw))
    } catch (_: Throwable) {
      emptyList()
    }
  }

  private fun parseStringIdArray(arr: JSONArray?): List<String> {
    if (arr == null) return emptyList()
    val out = LinkedHashSet<String>()
    for (i in 0 until arr.length()) {
      if (arr.isNull(i)) continue
      val v = arr.optString(i, "").trim()
      if (v.isNotEmpty()) out.add(v)
    }
    return out.toList()
  }

  private fun parseRoomsJson(raw: String): List<WatchedRoom> {
    return try {
      parseRoomsArray(JSONArray(raw))
    } catch (_: Throwable) {
      emptyList()
    }
  }

  private fun parseRoomsArray(arr: JSONArray?): List<WatchedRoom> {
    if (arr == null) return emptyList()
    val out = ArrayList<WatchedRoom>(arr.length())
    for (i in 0 until arr.length()) {
      val obj = arr.optJSONObject(i) ?: continue
      val serverId = obj.optString("serverId", "").trim()
      if (serverId.isEmpty()) continue
      out.add(
        WatchedRoom(
          serverId = serverId,
          channelId = obj.optString("channelId", "").trim(),
          smallChannelId = obj.optString("smallChannelId", "").trim(),
          memberId = obj.optString("memberId", "").trim(),
          memberName = obj.optString("memberName", "").trim().ifEmpty { "成员" },
          ownerId = obj.optString("ownerId", "").trim(),
          ownerAccId = obj.optString("ownerAccId", "").trim(),
          notifyBigRoom = if (obj.has("notifyBigRoom")) obj.optBoolean("notifyBigRoom", true) else true,
          notifySmallRoom = if (obj.has("notifySmallRoom")) obj.optBoolean("notifySmallRoom", true) else true,
        ),
      )
    }
    return out
  }

  fun isExcludeFromRecents(context: Context): Boolean = synchronized(storeLock) {
    prefs(context).getBoolean(KEY_EXCLUDE_FROM_RECENTS, false)
  }

  fun setExcludeFromRecents(context: Context, excluded: Boolean) = synchronized(storeLock) {
    prefs(context).edit().putBoolean(KEY_EXCLUDE_FROM_RECENTS, excluded).apply()
  }

  fun applyExcludeFromRecents(
    context: Context,
    excluded: Boolean = isExcludeFromRecents(context),
  ): Boolean {
    return try {
      val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
      val tasks = am.appTasks ?: return false
      for (task in tasks) {
        try {
          task.setExcludeFromRecents(excluded)
        } catch (_: Throwable) {
        }
      }
      true
    } catch (_: Throwable) {
      false
    }
  }

  private fun readIdSet(raw: String?): LinkedHashSet<String> {
    val out = LinkedHashSet<String>()
    if (raw.isNullOrBlank()) return out
    try {
      val arr = JSONArray(raw)
      for (i in 0 until arr.length()) {
        val v = arr.optString(i, "").trim()
        if (v.isNotEmpty()) out.add(v)
      }
    } catch (_: Throwable) {
    }
    return out
  }

  private fun writeBoundedIdSet(ids: Collection<String>, maxSize: Int): String {
    val clean = LinkedHashSet<String>()
    for (id in ids) {
      val trimmed = id.trim()
      if (trimmed.isNotEmpty()) {
        clean.remove(trimmed)
        clean.add(trimmed)
      }
    }
    val list = clean.toList()
    val start = (list.size - maxSize).coerceAtLeast(0)
    val arr = JSONArray()
    for (i in start until list.size) {
      arr.put(list[i])
    }
    return arr.toString()
  }

  private fun readLongMap(raw: String?): LinkedHashMap<String, Long> {
    val out = LinkedHashMap<String, Long>()
    if (raw.isNullOrBlank()) return out
    try {
      val obj = JSONObject(raw)
      val iter = obj.keys()
      while (iter.hasNext()) {
        val k = iter.next().trim()
        if (k.isEmpty()) continue
        val v = obj.optLong(k, 0L)
        if (v > 0L) out[k] = v
      }
    } catch (_: Throwable) {
    }
    return out
  }

  private fun writeBoundedLongMap(map: Map<String, Long>, maxSize: Int): String {
    val entries = map.entries
      .filter { it.key.trim().isNotEmpty() && it.value > 0L }
      .map { it.key.trim() to it.value }
      .sortedByDescending { it.second }
      .take(maxSize)
    val obj = JSONObject()
    for ((k, v) in entries) {
      obj.put(k, v)
    }
    return obj.toString()
  }

  private fun readIntMap(raw: String?): LinkedHashMap<String, Int> {
    val out = LinkedHashMap<String, Int>()
    if (raw.isNullOrBlank()) return out
    try {
      val obj = JSONObject(raw)
      val iter = obj.keys()
      while (iter.hasNext()) {
        val k = iter.next().trim()
        if (k.isEmpty()) continue
        val v = obj.optInt(k, 0)
        if (v > 0) out[k] = v
      }
    } catch (_: Throwable) {
    }
    return out
  }

  private fun writeBoundedIntMap(
    map: Map<String, Int>,
    seenOrder: Map<String, Long>,
    maxSize: Int,
  ): String {
    val entries = map.entries
      .filter { it.key.trim().isNotEmpty() && it.value > 0 }
      .map { it.key.trim() to it.value }
      .sortedByDescending { seenOrder[it.first] ?: 0L }
      .take(maxSize)
    val obj = JSONObject()
    for ((k, v) in entries) {
      obj.put(k, v)
    }
    return obj.toString()
  }
}

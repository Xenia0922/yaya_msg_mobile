package com.yk1z.yayamsg.push

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.yk1z.yayamsg.MainActivity
import com.yk1z.yayamsg.R
import java.util.Locale

object PushOemHelper {
  const val CHANNEL_KEEPALIVE = "yaya_push_keepalive"
  const val CHANNEL_FLIP_REPLY = "yaya_push_flip_reply"
  const val CHANNEL_ROOM_MSG = "yaya_push_room_msg"
  const val CHANNEL_PM = "yaya_push_pm"
  const val CHANNEL_LIVE = "yaya_push_live"

  const val TEST_NOTIFY_ID = 4199

  fun ensureChannels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return

    val keepalive = NotificationChannel(
      CHANNEL_KEEPALIVE,
      "实时提醒保活服务",
      NotificationManager.IMPORTANCE_MIN,
    ).apply {
      description = "维持后台实时推送监听的静默常驻通知，可隐藏"
      setShowBadge(false)
      enableLights(false)
      enableVibration(false)
      setSound(null, null)
      lockscreenVisibility = Notification.VISIBILITY_SECRET
    }

    val flipReply = NotificationChannel(
      CHANNEL_FLIP_REPLY,
      "翻牌回复提醒",
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      description = "成员回复你的翻牌提问时立即弹出提醒"
      enableVibration(true)
      enableLights(true)
      setShowBadge(true)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }

    val roomMsg = NotificationChannel(
      CHANNEL_ROOM_MSG,
      "成员房间发言提醒",
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      description = "已开启提醒的房间内成员本人发言时立即弹出提醒"
      enableVibration(true)
      enableLights(true)
      setShowBadge(true)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }

    val pm = NotificationChannel(
      CHANNEL_PM,
      "私信消息提醒",
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      description = "收到新的私信消息时立即弹出提醒"
      enableVibration(true)
      enableLights(true)
      setShowBadge(true)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }

    val live = NotificationChannel(
      CHANNEL_LIVE,
      "成员开播提醒",
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      description = "成员开启视频或电台直播时立即弹出提醒"
      enableVibration(true)
      enableLights(true)
      setShowBadge(true)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }

    manager.createNotificationChannel(keepalive)
    manager.createNotificationChannel(flipReply)
    manager.createNotificationChannel(roomMsg)
    manager.createNotificationChannel(pm)
    manager.createNotificationChannel(live)
  }

  fun getBrandInfo(): Pair<String, String> {
    val manufacturer = (Build.MANUFACTURER ?: "").trim()
    val brand = (Build.BRAND ?: "").trim()
    val key = "$manufacturer $brand".lowercase(Locale.US)
    val label = when {
      key.contains("xiaomi") || key.contains("redmi") || key.contains("poco") ->
        "小米 / 红米 (HyperOS / MIUI)"
      key.contains("oppo") || key.contains("oneplus") || key.contains("realme") ->
        "OPPO / 一加 / 真我 (ColorOS)"
      key.contains("vivo") || key.contains("iqoo") ->
        "vivo / iQOO (OriginOS)"
      key.contains("huawei") || key.contains("honor") ->
        "华为 / 荣耀 (HarmonyOS / MagicOS)"
      key.contains("samsung") ->
        "三星 (OneUI)"
      key.contains("meizu") ->
        "魅族 (Flyme)"
      else -> manufacturer.ifEmpty { brand.ifEmpty { "Android" } }
    }
    return manufacturer to label
  }

  private fun manufacturerKey(): String {
    return "${Build.MANUFACTURER} ${Build.BRAND}".lowercase(Locale.US)
  }

  private fun buildAutostartCandidates(context: Context): List<Intent> {
    val pkg = context.packageName
    val key = manufacturerKey()
    val components = mutableListOf<Pair<String, String>>()

    fun addXiaomi() {
      components.add("com.miui.securitycenter" to "com.miui.permcenter.autostart.AutoStartManagementActivity")
      components.add("com.miui.securitycenter" to "com.miui.permcenter.permissions.PermissionsEditorActivity")
    }
    fun addColorOs() {
      components.add("com.coloros.safecenter" to "com.coloros.safecenter.permission.startup.StartupAppListActivity")
      components.add("com.oplus.battery" to "com.oplus.powermanager.fuelgaue.PowerUsageModelActivity")
      components.add("com.coloros.safecenter" to "com.coloros.safecenter.startupapp.StartupAppListActivity")
      components.add("com.oppo.safe" to "com.oppo.safe.permission.startup.StartupAppListActivity")
    }
    fun addVivo() {
      components.add("com.iqoo.secure" to "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager")
      components.add("com.vivo.permissionmanager" to "com.vivo.permissionmanager.activity.BgStartUpManagerActivity")
      components.add("com.iqoo.secure" to "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity")
    }
    fun addHuawei() {
      components.add("com.huawei.systemmanager" to "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity")
      components.add("com.huawei.systemmanager" to "com.huawei.systemmanager.optimize.process.ProtectActivity")
      components.add("com.hihonor.systemmanager" to "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity")
    }
    fun addSamsung() {
      components.add("com.samsung.android.lool" to "com.samsung.android.sm.battery.ui.BatteryActivity")
      components.add("com.samsung.android.lool" to "com.samsung.android.sm.ui.battery.BatteryActivity")
    }
    fun addMeizu() {
      components.add("com.meizu.safe" to "com.meizu.safe.permission.SmartBGActivity")
    }

    when {
      key.contains("xiaomi") || key.contains("redmi") || key.contains("poco") -> addXiaomi()
      key.contains("oppo") || key.contains("oneplus") || key.contains("realme") -> addColorOs()
      key.contains("vivo") || key.contains("iqoo") -> addVivo()
      key.contains("huawei") || key.contains("honor") -> addHuawei()
      key.contains("samsung") -> addSamsung()
      key.contains("meizu") -> addMeizu()
      else -> {
        addXiaomi(); addColorOs(); addVivo(); addHuawei(); addSamsung(); addMeizu()
      }
    }

    return components.map { (p, c) ->
      Intent().apply {
        component = ComponentName(p, c)
        if (p == "com.miui.securitycenter") {
          putExtra("extra_pkgname", pkg)
        }
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
    }
  }

  private fun buildBatteryCandidates(context: Context): List<Intent> {
    val pkg = context.packageName
    val label = try {
      context.applicationInfo.loadLabel(context.packageManager).toString()
    } catch (_: Throwable) {
      "牙牙消息"
    }
    val key = manufacturerKey()
    val intents = mutableListOf<Intent>()

    fun addXiaomi() {
      intents.add(
        Intent().apply {
          component = ComponentName(
            "com.miui.powerkeeper",
            "com.miui.powerkeeper.ui.HiddenAppsConfigActivity",
          )
          putExtra("package_name", pkg)
          putExtra("package_label", label)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        },
      )
    }
    fun addColorOs() {
      intents.add(
        Intent().apply {
          component = ComponentName(
            "com.oplus.battery",
            "com.oplus.powermanager.fuelgaue.PowerUsageModelActivity",
          )
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        },
      )
      intents.add(
        Intent().apply {
          component = ComponentName(
            "com.coloros.oppoguardelf",
            "com.coloros.powermanager.fuelgaue.PowerUsageModelActivity",
          )
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        },
      )
    }
    fun addVivo() {
      intents.add(
        Intent().apply {
          component = ComponentName(
            "com.iqoo.secure",
            "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager",
          )
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        },
      )
      intents.add(
        Intent().apply {
          component = ComponentName(
            "com.vivo.permissionmanager",
            "com.vivo.permissionmanager.activity.BgStartUpManagerActivity",
          )
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        },
      )
    }
    fun addHuawei() {
      intents.add(
        Intent().apply {
          component = ComponentName(
            "com.huawei.systemmanager",
            "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
          )
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        },
      )
      intents.add(
        Intent().apply {
          component = ComponentName(
            "com.hihonor.systemmanager",
            "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
          )
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        },
      )
    }
    fun addSamsung() {
      intents.add(
        Intent().apply {
          component = ComponentName(
            "com.samsung.android.lool",
            "com.samsung.android.sm.battery.ui.BatteryActivity",
          )
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        },
      )
      intents.add(
        Intent().apply {
          component = ComponentName(
            "com.samsung.android.lool",
            "com.samsung.android.sm.ui.battery.BatteryActivity",
          )
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        },
      )
    }

    when {
      key.contains("xiaomi") || key.contains("redmi") || key.contains("poco") -> addXiaomi()
      key.contains("oppo") || key.contains("oneplus") || key.contains("realme") -> addColorOs()
      key.contains("vivo") || key.contains("iqoo") -> addVivo()
      key.contains("huawei") || key.contains("honor") -> addHuawei()
      key.contains("samsung") -> addSamsung()
    }
    return intents
  }

  private fun hasResolvableIntent(context: Context, intents: List<Intent>): Boolean {
    val pm = context.packageManager
    for (intent in intents) {
      val resolved = try {
        pm.resolveActivity(intent, 0)
      } catch (_: Throwable) {
        null
      }
      if (resolved != null) return true
    }
    return false
  }

  internal fun getChannelImportance(context: Context, channelId: String): Int {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return NotificationManager.IMPORTANCE_HIGH
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
      ?: return NotificationManager.IMPORTANCE_NONE
    val ch = manager.getNotificationChannel(channelId) ?: return NotificationManager.IMPORTANCE_HIGH
    return ch.importance
  }

  fun getPmChannelImportance(context: Context): Int = getChannelImportance(context, CHANNEL_PM)

  fun getLiveChannelImportance(context: Context): Int = getChannelImportance(context, CHANNEL_LIVE)

  fun isPostNotificationsGranted(context: Context): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.POST_NOTIFICATIONS,
      ) == PackageManager.PERMISSION_GRANTED
    } else {
      NotificationManagerCompat.from(context).areNotificationsEnabled()
    }
  }

  fun isIgnoringBatteryOptimizations(context: Context): Boolean {
    val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
    return try {
      pm.isIgnoringBatteryOptimizations(context.packageName)
    } catch (_: Throwable) {
      false
    }
  }

  fun getDiagnostics(context: Context): Map<String, Any> {
    ensureChannels(context)
    val (manufacturer, brandLabel) = getBrandInfo()
    val notificationsEnabled = try {
      NotificationManagerCompat.from(context).areNotificationsEnabled()
    } catch (_: Throwable) {
      false
    }
    return mapOf(
      "manufacturer" to manufacturer,
      "brandLabel" to brandLabel,
      "sdkInt" to Build.VERSION.SDK_INT,
      "notificationsEnabled" to notificationsEnabled,
      "postNotificationsGranted" to isPostNotificationsGranted(context),
      "flipChannelImportance" to getChannelImportance(context, CHANNEL_FLIP_REPLY),
      "roomChannelImportance" to getChannelImportance(context, CHANNEL_ROOM_MSG),
      "pmChannelImportance" to getPmChannelImportance(context),
      "liveChannelImportance" to getLiveChannelImportance(context),
      "ignoringBatteryOptimizations" to isIgnoringBatteryOptimizations(context),
      "hasOemAutostartEntry" to hasResolvableIntent(context, buildAutostartCandidates(context)),
      "hasOemBatteryEntry" to hasResolvableIntent(context, buildBatteryCandidates(context)),
    )
  }

  private fun openAppDetailsFallback(context: Context): Boolean {
    return try {
      val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.fromParts("package", context.packageName, null)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(intent)
      true
    } catch (_: Throwable) {
      false
    }
  }

  fun openNotificationSettings(context: Context, channelId: String?): Boolean {
    ensureChannels(context)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val targetChannel = channelId?.trim().orEmpty()
      if (targetChannel.isNotEmpty()) {
        try {
          val intent = Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).apply {
            putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            putExtra(Settings.EXTRA_CHANNEL_ID, targetChannel)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          context.startActivity(intent)
          return true
        } catch (_: Throwable) {
        }
      }
      try {
        val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
          putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        return true
      } catch (_: Throwable) {
      }
    }
    return openAppDetailsFallback(context)
  }

  fun openOemAutostartSettings(context: Context): Boolean {
    val pm = context.packageManager
    for (intent in buildAutostartCandidates(context)) {
      val resolved = try {
        pm.resolveActivity(intent, 0)
      } catch (_: Throwable) {
        null
      }
      if (resolved == null) continue
      try {
        context.startActivity(intent)
        return true
      } catch (_: SecurityException) {
      } catch (_: Throwable) {
      }
    }
    return openAppDetailsFallback(context)
  }

  fun openOemBatterySettings(context: Context): Boolean {
    val pm = context.packageManager
    for (intent in buildBatteryCandidates(context)) {
      val resolved = try {
        pm.resolveActivity(intent, 0)
      } catch (_: Throwable) {
        null
      }
      if (resolved == null) continue
      try {
        context.startActivity(intent)
        return true
      } catch (_: SecurityException) {
      } catch (_: Throwable) {
      }
    }
    try {
      val intent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      if (pm.resolveActivity(intent, 0) != null) {
        context.startActivity(intent)
        return true
      }
    } catch (_: Throwable) {
    }
    return openAppDetailsFallback(context)
  }

  fun sendTestNotification(context: Context): Boolean {
    ensureChannels(context)
    if (!isPostNotificationsGranted(context)) return false

    val launchIntent = Intent(context, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
      putExtra("pushTarget", "settings")
    }
    val contentIntent = PendingIntent.getActivity(
      context,
      TEST_NOTIFY_ID,
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val body = "如果你看到了顶部横幅或听到了提示音，说明通知权限与弹窗通道均已正常生效。"
    val notification = NotificationCompat.Builder(context, CHANNEL_FLIP_REPLY)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle("牙牙消息 · 测试弹窗")
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setDefaults(NotificationCompat.DEFAULT_ALL)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setAutoCancel(true)
      .setContentIntent(contentIntent)
      .build()

    return try {
      NotificationManagerCompat.from(context).notify(TEST_NOTIFY_ID, notification)
      true
    } catch (_: SecurityException) {
      false
    }
  }
}

package com.yk1z.yayamsg

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.os.SystemClock
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager

/**
 * Android 原生线性马达触感模块（与 iOS YayaHaptics 同名同签名）：
 * - Android 10+ 优先使用 VibrationEffect.createPredefined（EFFECT_TICK / EFFECT_CLICK / EFFECT_HEAVY_CLICK / EFFECT_DOUBLE_CLICK）
 * - 低版本回退 createOneShot 极短脉冲
 * - 全程尊重系统触感反馈开关，所有异常安全吞掉不抛出
 */
class YayaHapticsModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName(): String = "YayaHaptics"

  @Volatile private var vibratorInitialized = false
  @Volatile private var cachedVibrator: Vibrator? = null
  @Volatile private var cachedHasVibrator = false
  @Volatile private var cachedHapticEnabled = true
  @Volatile private var hapticEnabledCachedAtMs = 0L

  companion object {
    private const val HAPTIC_ENABLED_TTL_MS = 2000L
  }

  private fun isHapticEnabled(): Boolean {
    val now = SystemClock.elapsedRealtime()
    if (hapticEnabledCachedAtMs != 0L && now - hapticEnabledCachedAtMs < HAPTIC_ENABLED_TTL_MS) {
      return cachedHapticEnabled
    }
    val enabled =
      try {
        Settings.System.getInt(
          reactApplicationContext.contentResolver,
          Settings.System.HAPTIC_FEEDBACK_ENABLED,
          1,
        ) != 0
      } catch (_: Throwable) {
        true
      }
    cachedHapticEnabled = enabled
    hapticEnabledCachedAtMs = now
    return enabled
  }

  private fun getVibrator(): Vibrator? {
    if (!vibratorInitialized) {
      synchronized(this) {
        if (!vibratorInitialized) {
          val vib =
            try {
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                reactApplicationContext
                  .getSystemService(VibratorManager::class.java)
                  ?.defaultVibrator
              } else {
                @Suppress("DEPRECATION")
                reactApplicationContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
              }
            } catch (_: Throwable) {
              null
            }
          val has =
            try {
              vib != null && vib.hasVibrator()
            } catch (_: Throwable) {
              false
            }
          cachedVibrator = vib
          cachedHasVibrator = has
          vibratorInitialized = true
        }
      }
    }
    return if (cachedHasVibrator) cachedVibrator else null
  }

  private fun triggerPredefined(predefinedId: Int, fallbackMs: Long, fallbackAmp: Int) {
    try {
      if (!isHapticEnabled()) return
      val vib = getVibrator() ?: return
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val effect = VibrationEffect.createPredefined(predefinedId)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          vib.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_TOUCH))
        } else {
          vib.vibrate(effect)
        }
      } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val amp = if (vib.hasAmplitudeControl()) fallbackAmp else VibrationEffect.DEFAULT_AMPLITUDE
        vib.vibrate(VibrationEffect.createOneShot(fallbackMs, amp))
      } else {
        @Suppress("DEPRECATION")
        vib.vibrate(fallbackMs)
      }
    } catch (_: Throwable) {}
  }

  @ReactMethod
  fun selection() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      triggerPredefined(VibrationEffect.EFFECT_TICK, 8L, 80)
    } else {
      triggerPredefined(0, 8L, 80)
    }
  }

  @ReactMethod
  fun impact(style: String?) {
    val s = style?.lowercase() ?: "medium"
    val (predefinedId, ms, amp) =
      when (s) {
        "light", "soft" ->
          Triple(
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) VibrationEffect.EFFECT_TICK else 0,
            10L,
            96,
          )
        "heavy" ->
          Triple(
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) VibrationEffect.EFFECT_HEAVY_CLICK else 0,
            20L,
            210,
          )
        "rigid" ->
          Triple(
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) VibrationEffect.EFFECT_HEAVY_CLICK else 0,
            14L,
            190,
          )
        else ->
          Triple(
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) VibrationEffect.EFFECT_CLICK else 0,
            14L,
            145,
          )
      }
    triggerPredefined(predefinedId, ms, amp)
  }

  @ReactMethod
  fun notification(kind: String?) {
    val k = kind?.lowercase() ?: "success"
    val (predefinedId, ms, amp) =
      when (k) {
        "success" ->
          Triple(
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) VibrationEffect.EFFECT_DOUBLE_CLICK else 0,
            14L,
            135,
          )
        "warning" ->
          Triple(
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) VibrationEffect.EFFECT_CLICK else 0,
            18L,
            175,
          )
        "error" ->
          Triple(
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) VibrationEffect.EFFECT_HEAVY_CLICK else 0,
            24L,
            210,
          )
        else ->
          Triple(
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) VibrationEffect.EFFECT_CLICK else 0,
            16L,
            165,
          )
      }
    triggerPredefined(predefinedId, ms, amp)
  }

  @ReactMethod
  fun getRuntimeEnv(promise: Promise) {
    try {
      val map = Arguments.createMap()
      val brand = (Build.BRAND ?: "").trim()
      val model = (Build.MODEL ?: "").trim()
      val displayModel =
        if (brand.isNotEmpty() && model.isNotEmpty() && !model.startsWith(brand, ignoreCase = true)) {
          "$brand $model"
        } else {
          model.ifEmpty { brand }
        }
      map.putString("os", (Build.VERSION.RELEASE ?: Build.VERSION.SDK_INT.toString()).trim())
      map.putString("model", displayModel)

      var net = "other"
      try {
        val cm =
          reactApplicationContext.getSystemService(Context.CONNECTIVITY_SERVICE)
            as? ConnectivityManager
        val active = cm?.activeNetwork
        val caps = if (active != null) cm.getNetworkCapabilities(active) else null
        if (caps != null) {
          net =
            when {
              caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
              caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
              caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
              caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
              else -> "other"
            }
        }
      } catch (_: Throwable) {}
      map.putString("net", net)
      promise.resolve(map)
    } catch (t: Throwable) {
      promise.resolve(Arguments.createMap())
    }
  }
}

class YayaHapticsPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(YayaHapticsModule(reactContext))

  override fun createViewManagers(
    reactContext: ReactApplicationContext,
  ): List<ViewManager<*, *>> = emptyList()
}

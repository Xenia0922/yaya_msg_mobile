package com.yk1z.yayamsg

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.util.concurrent.Executors

class NativeCrashModule(
  private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

  private val ioExecutor = Executors.newSingleThreadExecutor { r ->
    Thread(r, "yaya-native-crash").apply { isDaemon = true }
  }

  override fun getName(): String = "NativeCrashModule"

  @ReactMethod
  fun consumePendingReports(promise: Promise) {
    ioExecutor.execute {
      try {
        val reports = NativeCrashReporter.consumePendingReports(reactContext)
        val arr = Arguments.createArray()
        for (item in reports) {
          val map = Arguments.createMap().apply {
            putString("id", item.id)
            putDouble("t", item.t.toDouble())
            putString("level", item.level)
            putString("ctx", item.ctx)
            putString("msg", item.msg)
            if (!item.stack.isNullOrEmpty()) {
              putString("stack", item.stack)
            }
          }
          arr.pushMap(map)
        }
        promise.resolve(arr)
      } catch (e: Throwable) {
        promise.resolve(Arguments.createArray())
      }
    }
  }

  @ReactMethod
  fun getDeviceBuildSummary(promise: Promise) {
    try {
      promise.resolve(NativeCrashReporter.getDeviceBuildSummary())
    } catch (_: Throwable) {
      promise.resolve("")
    }
  }

  override fun invalidate() {
    super.invalidate()
    try {
      ioExecutor.shutdownNow()
    } catch (_: Throwable) {
    }
  }
}

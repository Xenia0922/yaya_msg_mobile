package com.yk1z.yayamsg

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.lang.ref.WeakReference

class OnMicRecorderModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
  companion object {
    private var contextRef: WeakReference<ReactApplicationContext>? = null

    private fun emit(event: String, payload: WritableMap) {
      val ctx = contextRef?.get() ?: return
      if (!ctx.hasActiveCatalystInstance()) return
      try {
        ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit(event, payload)
      } catch (_: Throwable) {
      }
    }

    fun emitState(payload: WritableMap) {
      emit("OnMicRecord:state", payload)
    }

    fun emitNeedRefreshUrl(sessionId: String, memberId: String, mode: String) {
      emit("OnMicRecord:needRefreshUrl", Arguments.createMap().apply {
        putString("sessionId", sessionId)
        putString("memberId", memberId)
        putString("mode", mode)
      })
    }

    fun emitFinished(payload: WritableMap) {
      emit("OnMicRecord:finished", payload)
    }

    fun emitError(sessionId: String, message: String) {
      emit("OnMicRecord:error", Arguments.createMap().apply {
        putString("sessionId", sessionId)
        putString("message", message)
      })
    }
  }

  init {
    contextRef = WeakReference(reactContext)
  }

  override fun getName(): String = "OnMicRecorder"

  @ReactMethod
  fun startRecording(params: ReadableMap, promise: Promise) {
    try {
      val res = OnMicRecorderService.startRecording(reactApplicationContext, params)
      promise.resolve(Arguments.makeNativeMap(res))
    } catch (e: Throwable) {
      promise.reject("ONMIC_REC_START_FAILED", e.message ?: "启动录制失败", e)
    }
  }

  @ReactMethod
  fun stopRecording(reason: String?, promise: Promise) {
    try {
      val stopped = OnMicRecorderService.stopRecording(reactApplicationContext, reason ?: "user")
      promise.resolve(stopped)
    } catch (e: Throwable) {
      promise.reject("ONMIC_REC_STOP_FAILED", e.message ?: "停止录制失败", e)
    }
  }

  @ReactMethod
  fun updateStreamUrl(sessionId: String, newUrl: String) {
    OnMicRecorderService.updateStreamUrl(sessionId, newUrl)
  }

  @ReactMethod
  fun getState(promise: Promise) {
    try {
      promise.resolve(OnMicRecorderService.getCurrentState())
    } catch (e: Throwable) {
      promise.reject("ONMIC_REC_STATE_FAILED", e.message, e)
    }
  }

  @ReactMethod
  fun recoverOrphanedRecordings(promise: Promise) {
    Thread {
      try {
        val list = OnMicRecorderService.recoverOrphanedRecordings(reactApplicationContext)
        promise.resolve(list)
      } catch (e: Throwable) {
        promise.reject("ONMIC_REC_RECOVER_FAILED", e.message, e)
      }
    }.start()
  }

  @ReactMethod
  fun addListener(_eventName: String) {
  }

  @ReactMethod
  fun removeListeners(_count: Double) {
  }
}

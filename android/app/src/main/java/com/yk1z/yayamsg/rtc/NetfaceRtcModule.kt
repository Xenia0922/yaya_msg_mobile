package com.yk1z.yayamsg.rtc

import android.app.Application
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.yk1z.yayamsg.PipModule
import im.zego.zegoexpress.ZegoExpressEngine
import im.zego.zegoexpress.callback.IZegoEventHandler
import im.zego.zegoexpress.constants.ZegoAudioRoute
import im.zego.zegoexpress.constants.ZegoDeviceExceptionType
import im.zego.zegoexpress.constants.ZegoDeviceType
import im.zego.zegoexpress.constants.ZegoPlayerState
import im.zego.zegoexpress.constants.ZegoPublishChannel
import im.zego.zegoexpress.constants.ZegoPublisherState
import im.zego.zegoexpress.constants.ZegoRoomState
import im.zego.zegoexpress.constants.ZegoScenario
import im.zego.zegoexpress.constants.ZegoUpdateType
import im.zego.zegoexpress.constants.ZegoVideoConfigPreset
import im.zego.zegoexpress.constants.ZegoVideoMirrorMode
import im.zego.zegoexpress.entity.ZegoEngineProfile
import im.zego.zegoexpress.entity.ZegoRoomConfig
import im.zego.zegoexpress.entity.ZegoStream
import im.zego.zegoexpress.entity.ZegoUser
import im.zego.zegoexpress.entity.ZegoVideoConfig
import org.json.JSONObject

class NetfaceRtcModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private val mainHandler = Handler(Looper.getMainLooper())
  private var engine: ZegoExpressEngine? = null
  private var destroyInFlight = false
  private val pendingAfterDestroy = mutableListOf<Runnable>()
  private var activeRoomId: String = ""
  private val activePlayingStreams = mutableSetOf<String>()
  private var savedAudioMode: Int? = null
  private var audioFocusRequest: AudioFocusRequest? = null
  private var audioFocusHeld = false

  private val audioFocusChangeListener = AudioManager.OnAudioFocusChangeListener { _ -> }

  override fun getName(): String = "NetfaceRtc"

  private fun emit(eventName: String, params: com.facebook.react.bridge.WritableMap) {
    mainHandler.post {
      try {
        if (!reactContext.hasActiveReactInstance()) return@post
        reactContext
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit(eventName, params)
      } catch (_: Throwable) {
      }
    }
  }

  private val zegoEventHandler = object : IZegoEventHandler() {
    override fun onDebugError(errorCode: Int, funcName: String?, info: String?) {
      emit("NetfaceRtc:debugError", Arguments.createMap().apply {
        putInt("errorCode", errorCode)
        putString("funcName", funcName ?: "")
        putString("info", info ?: "")
      })
    }

    override fun onRoomStateUpdate(
      roomID: String?,
      state: ZegoRoomState?,
      errorCode: Int,
      extendedData: JSONObject?,
    ) {
      emit("NetfaceRtc:roomStateUpdate", Arguments.createMap().apply {
        putString("roomId", roomID ?: "")
        putInt("state", state?.value() ?: 0)
        putInt("errorCode", errorCode)
      })
    }

    override fun onRoomStreamUpdate(
      roomID: String?,
      updateType: ZegoUpdateType?,
      streamList: ArrayList<ZegoStream>?,
      extendedData: JSONObject?,
    ) {
      val list = Arguments.createArray()
      if (streamList != null) {
        for (item in streamList) {
          list.pushMap(Arguments.createMap().apply {
            putString("streamId", item.streamID ?: "")
            putString("userId", item.user?.userID ?: "")
            putString("userName", item.user?.userName ?: "")
            putString("extraInfo", item.extraInfo ?: "")
          })
        }
      }
      emit("NetfaceRtc:roomStreamUpdate", Arguments.createMap().apply {
        putString("roomId", roomID ?: "")
        putInt("updateType", updateType?.value() ?: 0)
        putArray("streamList", list)
      })
    }

    override fun onPublisherStateUpdate(
      streamID: String?,
      state: ZegoPublisherState?,
      errorCode: Int,
      extendedData: JSONObject?,
    ) {
      emit("NetfaceRtc:publisherStateUpdate", Arguments.createMap().apply {
        putString("streamId", streamID ?: "")
        putInt("state", state?.value() ?: 0)
        putInt("errorCode", errorCode)
      })
    }

    override fun onPlayerStateUpdate(
      streamID: String?,
      state: ZegoPlayerState?,
      errorCode: Int,
      extendedData: JSONObject?,
    ) {
      emit("NetfaceRtc:playerStateUpdate", Arguments.createMap().apply {
        putString("streamId", streamID ?: "")
        putInt("state", state?.value() ?: 0)
        putInt("errorCode", errorCode)
      })
    }

    override fun onCapturedSoundLevelUpdate(soundLevel: Float) {
      emit("NetfaceRtc:capturedSoundLevel", Arguments.createMap().apply {
        putDouble("soundLevel", soundLevel.toDouble())
      })
    }

    override fun onAudioRouteChange(audioRoute: ZegoAudioRoute?) {
      emit("NetfaceRtc:audioRouteChange", Arguments.createMap().apply {
        putString("route", mapAudioRoute(audioRoute))
      })
    }

    override fun onPublisherCapturedVideoFirstFrame(channel: ZegoPublishChannel?) {
      emit("NetfaceRtc:publisherFirstFrame", Arguments.createMap().apply {
        putInt("channel", channel?.value() ?: 0)
      })
    }

    override fun onPlayerRecvVideoFirstFrame(streamID: String?) {
      emit("NetfaceRtc:playerFirstFrame", Arguments.createMap().apply {
        putString("streamId", streamID ?: "")
      })
    }

    override fun onPublisherVideoSizeChanged(width: Int, height: Int, channel: ZegoPublishChannel?) {
      emit("NetfaceRtc:videoSizeChanged", Arguments.createMap().apply {
        putString("role", "local")
        putString("streamId", "")
        putInt("width", width)
        putInt("height", height)
      })
    }

    override fun onPlayerVideoSizeChanged(streamID: String?, width: Int, height: Int) {
      emit("NetfaceRtc:videoSizeChanged", Arguments.createMap().apply {
        putString("role", "remote")
        putString("streamId", streamID ?: "")
        putInt("width", width)
        putInt("height", height)
      })
    }

    override fun onLocalDeviceExceptionOccurred(
      exceptionType: ZegoDeviceExceptionType?,
      deviceType: ZegoDeviceType?,
      deviceID: String?,
    ) {
      emit("NetfaceRtc:localDeviceException", Arguments.createMap().apply {
        putInt("exceptionType", exceptionType?.value() ?: -1)
        putInt("deviceType", deviceType?.value() ?: -1)
        putString("deviceId", deviceID ?: "")
      })
    }
  }

  private fun runWhenEngineIdle(task: Runnable) {
    mainHandler.post {
      if (destroyInFlight) {
        pendingAfterDestroy.add(task)
      } else {
        task.run()
      }
    }
  }

  @ReactMethod
  fun createEngine(appId: Double, appSign: String, scenario: Int, promise: Promise) {
    runWhenEngineIdle(Runnable {
      if (appId <= 0 || appSign.isBlank()) {
        promise.reject("E_PARAM", "无效的 ZEGO appId 或 appSign")
        return@Runnable
      }
      if (engine != null) {
        destroyEngineInternal { createEngineNow(appId.toLong(), appSign, scenario, promise) }
        return@Runnable
      }
      createEngineNow(appId.toLong(), appSign, scenario, promise)
    })
  }

  private fun createEngineNow(appId: Long, appSign: String, scenario: Int, promise: Promise) {
    try {
      applyCommunicationAudioMode(true)
      val profile = ZegoEngineProfile().apply {
        this.appID = appId
        this.appSign = appSign
        this.scenario = mapScenario(scenario)
        this.application = reactContext.applicationContext as Application
      }
      val instance = ZegoExpressEngine.createEngine(profile, zegoEventHandler)
        ?: run {
          applyCommunicationAudioMode(false)
          promise.reject("E_ZEGO_INIT", "初始化音视频引擎失败")
          return
        }
      engine = instance
      activeRoomId = ""
      activePlayingStreams.clear()
      NetfaceVideoRegistry.setEngine(instance)

      val videoConfig = ZegoVideoConfig(ZegoVideoConfigPreset.PRESET_720P).apply {
        captureWidth = 720
        captureHeight = 1280
        encodeWidth = 720
        encodeHeight = 1280
        fps = 20
        bitrate = 1200
      }
      instance.setVideoConfig(videoConfig)
      instance.useFrontCamera(true)
      instance.setVideoMirrorMode(ZegoVideoMirrorMode.ONLY_PREVIEW_MIRROR)
      instance.muteMicrophone(true)
      instance.enableCamera(false)
      instance.setAudioRouteToSpeaker(true)
      requestAudioFocus()
      promise.resolve(true)
    } catch (t: Throwable) {
      abandonAudioFocus()
      applyCommunicationAudioMode(false)
      promise.reject("E_ZEGO_INIT", t)
    }
  }

  @ReactMethod
  fun destroyEngine(promise: Promise) {
    mainHandler.post {
      destroyEngineInternal { promise.resolve(true) }
    }
  }

  private fun destroyEngineInternal(onComplete: () -> Unit) {
    val active = engine
    if (active == null) {
      NetfaceVideoRegistry.setEngine(null)
      applyKeepScreenOn(false)
      applyCommunicationAudioMode(false)
      abandonAudioFocus()
      onComplete()
      return
    }
    if (destroyInFlight) {
      pendingAfterDestroy.add(Runnable { onComplete() })
      return
    }
    destroyInFlight = true
    val streams = activePlayingStreams.toList()
    val roomId = activeRoomId
    activePlayingStreams.clear()
    activeRoomId = ""
    engine = null
    NetfaceVideoRegistry.setEngine(null)
    applyKeepScreenOn(false)

    try { active.stopSoundLevelMonitor() } catch (_: Throwable) {}
    try { active.muteMicrophone(true) } catch (_: Throwable) {}
    try { active.enableCamera(false) } catch (_: Throwable) {}
    try { active.stopPublishingStream() } catch (_: Throwable) {}
    try { active.stopPreview() } catch (_: Throwable) {}
    for (sid in streams) {
      try { active.stopPlayingStream(sid) } catch (_: Throwable) {}
    }
    if (roomId.isNotEmpty()) {
      try { active.logoutRoom(roomId) } catch (_: Throwable) {}
    }
    try { active.setEventHandler(null) } catch (_: Throwable) {}

    var settled = false
    val finish = Runnable {
      if (settled) return@Runnable
      settled = true
      destroyInFlight = false
      applyCommunicationAudioMode(false)
      abandonAudioFocus()
      onComplete()
      val queued = pendingAfterDestroy.toList()
      pendingAfterDestroy.clear()
      for (i in queued.indices) {
        if (destroyInFlight) {
          pendingAfterDestroy.addAll(queued.subList(i, queued.size))
          break
        }
        queued[i].run()
      }
    }
    mainHandler.postDelayed(finish, DESTROY_TIMEOUT_MS)
    try {
      ZegoExpressEngine.destroyEngine {
        mainHandler.post {
          mainHandler.removeCallbacks(finish)
          finish.run()
        }
      }
    } catch (_: Throwable) {
      mainHandler.removeCallbacks(finish)
      finish.run()
    }
  }

  @ReactMethod
  fun startPreview(mirror: Boolean, promise: Promise) {
    mainHandler.post {
      val active = engine
      if (active == null) {
        promise.reject("E_STATE", "音视频引擎未初始化")
        return@post
      }
      try {
        active.setVideoMirrorMode(
          if (mirror) ZegoVideoMirrorMode.ONLY_PREVIEW_MIRROR else ZegoVideoMirrorMode.NO_MIRROR,
        )
        NetfaceVideoRegistry.setPreviewWanted(true)
        promise.resolve(true)
      } catch (t: Throwable) {
        promise.reject("E_ZEGO", t)
      }
    }
  }

  @ReactMethod
  fun stopPreview(promise: Promise) {
    mainHandler.post {
      NetfaceVideoRegistry.setPreviewWanted(false)
      promise.resolve(true)
    }
  }

  @ReactMethod
  fun loginRoom(roomId: String, userId: String, userName: String, promise: Promise) {
    mainHandler.post {
      val active = engine
      if (active == null) {
        promise.reject("E_STATE", "音视频引擎未初始化")
        return@post
      }
      if (roomId.isBlank() || userId.isBlank()) {
        promise.reject("E_PARAM", "缺少有效的房间或用户标识")
        return@post
      }
      try {
        activeRoomId = roomId
        val user = ZegoUser(userId, userName.ifBlank { userId })
        val config = ZegoRoomConfig().apply {
          isUserStatusNotify = true
        }
        active.loginRoom(roomId, user, config)
        requestAudioFocus()
        promise.resolve(true)
      } catch (t: Throwable) {
        promise.reject("E_ZEGO_LOGIN", t)
      }
    }
  }

  @ReactMethod
  fun logoutRoom(roomId: String, promise: Promise) {
    mainHandler.post {
      val active = engine
      val streams = activePlayingStreams.toList()
      activePlayingStreams.clear()
      activeRoomId = ""
      if (active != null) {
        // 逐个 stopPlayingStream：Zego 不会因为 logoutRoom 自动释放已拉流的播放实例。
        for (streamId in streams) {
          try { active.stopPlayingStream(streamId) } catch (_: Throwable) {}
          NetfaceVideoRegistry.setPlayingStream(streamId, false)
        }
        try { active.stopPublishingStream() } catch (_: Throwable) {}
        try { active.stopPreview() } catch (_: Throwable) {}
        NetfaceVideoRegistry.setPreviewWanted(false)
        try {
          if (roomId.isNotBlank()) active.logoutRoom(roomId) else active.logoutRoom()
        } catch (_: Throwable) {
        }
      } else {
        for (streamId in streams) {
          NetfaceVideoRegistry.setPlayingStream(streamId, false)
        }
      }
      promise.resolve(true)
    }
  }

  @ReactMethod
  fun startPublishingStream(streamId: String, promise: Promise) {
    mainHandler.post {
      val active = engine
      if (active == null) {
        promise.reject("E_STATE", "音视频引擎未初始化")
        return@post
      }
      if (streamId.isBlank()) {
        promise.reject("E_PARAM", "无效的推流 ID")
        return@post
      }
      try {
        active.startPublishingStream(streamId)
        promise.resolve(true)
      } catch (t: Throwable) {
        promise.reject("E_ZEGO_PUB", t)
      }
    }
  }

  @ReactMethod
  fun stopPublishingStream(promise: Promise) {
    mainHandler.post {
      try {
        engine?.stopPublishingStream()
      } catch (_: Throwable) {
      }
      promise.resolve(true)
    }
  }

  @ReactMethod
  fun startPlayingStream(streamId: String, promise: Promise) {
    mainHandler.post {
      if (engine == null) {
        promise.reject("E_STATE", "音视频引擎未初始化")
        return@post
      }
      val cleanId = streamId.trim()
      if (cleanId.isEmpty()) {
        promise.reject("E_PARAM", "无效的拉流 ID")
        return@post
      }
      try {
        activePlayingStreams.add(cleanId)
        NetfaceVideoRegistry.setPlayingStream(cleanId, true)
        promise.resolve(true)
      } catch (t: Throwable) {
        promise.reject("E_ZEGO_PLAY", t)
      }
    }
  }

  @ReactMethod
  fun stopPlayingStream(streamId: String, promise: Promise) {
    mainHandler.post {
      val cleanId = streamId.trim()
      if (cleanId.isNotEmpty()) {
        activePlayingStreams.remove(cleanId)
        NetfaceVideoRegistry.setPlayingStream(cleanId, false)
      }
      promise.resolve(true)
    }
  }

  @ReactMethod
  fun muteMicrophone(mute: Boolean) {
    mainHandler.post {
      try { engine?.muteMicrophone(mute) } catch (_: Throwable) {}
    }
  }

  @ReactMethod
  fun mutePlayStreamAudio(streamId: String, mute: Boolean) {
    val cleanId = streamId.trim()
    if (cleanId.isEmpty()) return
    mainHandler.post {
      try { engine?.mutePlayStreamAudio(cleanId, mute) } catch (_: Throwable) {}
    }
  }

  @ReactMethod
  fun enableCamera(enable: Boolean) {
    mainHandler.post {
      try { engine?.enableCamera(enable) } catch (_: Throwable) {}
    }
  }

  @ReactMethod
  fun useFrontCamera(front: Boolean) {
    mainHandler.post {
      val active = engine ?: return@post
      try {
        active.useFrontCamera(front)
        active.setVideoMirrorMode(
          if (front) ZegoVideoMirrorMode.ONLY_PREVIEW_MIRROR else ZegoVideoMirrorMode.NO_MIRROR,
        )
      } catch (_: Throwable) {
      }
    }
  }

  @ReactMethod
  fun setAudioRouteToSpeaker(speaker: Boolean) {
    mainHandler.post {
      try { engine?.setAudioRouteToSpeaker(speaker) } catch (_: Throwable) {}
    }
  }

  @ReactMethod
  fun getAudioRoute(promise: Promise) {
    mainHandler.post {
      val active = engine
      if (active == null) {
        promise.resolve("unknown")
        return@post
      }
      try {
        promise.resolve(mapAudioRoute(active.audioRouteType))
      } catch (_: Throwable) {
        promise.resolve("unknown")
      }
    }
  }

  @ReactMethod
  fun startSoundLevelMonitor(intervalMs: Int) {
    val ms = intervalMs.coerceIn(100, 3000)
    mainHandler.post {
      try { engine?.startSoundLevelMonitor(ms) } catch (_: Throwable) {}
    }
  }

  @ReactMethod
  fun stopSoundLevelMonitor() {
    mainHandler.post {
      try { engine?.stopSoundLevelMonitor() } catch (_: Throwable) {}
    }
  }

  @ReactMethod
  fun setKeepScreenOn(enable: Boolean) {
    mainHandler.post { applyKeepScreenOn(enable) }
  }

  private fun applyKeepScreenOn(enable: Boolean) {
    val activity = reactContext.currentActivity ?: return
    try {
      if (enable) {
        activity.window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      } else {
        activity.window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      }
    } catch (_: Throwable) {
    }
  }

  private fun applyCommunicationAudioMode(enable: Boolean) {
    try {
      val am = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
      if (enable) {
        if (savedAudioMode == null) savedAudioMode = am.mode
        am.mode = AudioManager.MODE_IN_COMMUNICATION
      } else {
        val prev = savedAudioMode
        savedAudioMode = null
        if (prev != null) am.mode = prev
      }
    } catch (_: Throwable) {
    }
  }

  /**
   * 通话期间申请系统音频焦点：让音乐/视频等其它应用让路，和 JS 侧 audioFocus 服务的‘netface’ owner 对应。
   * API 26+ 使用 AudioFocusRequest，低版本回退到旧接口；全部包 try/catch，抢不到焦点也不影响通话。
   */
  @Suppress("DEPRECATION")
  private fun requestAudioFocus() {
    if (audioFocusHeld) return
    try {
      val am = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
      val result: Int
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val request = audioFocusRequest ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
          .setAudioAttributes(
            AudioAttributes.Builder()
              .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
              .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
              .build(),
          )
          .setAcceptsDelayedFocusGain(false)
          .setOnAudioFocusChangeListener(audioFocusChangeListener)
          .build()
          .also { audioFocusRequest = it }
        result = am.requestAudioFocus(request)
      } else {
        result = am.requestAudioFocus(
          audioFocusChangeListener,
          AudioManager.STREAM_VOICE_CALL,
          AudioManager.AUDIOFOCUS_GAIN_TRANSIENT,
        )
      }
      audioFocusHeld = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    } catch (_: Throwable) {
    }
  }

  @Suppress("DEPRECATION")
  private fun abandonAudioFocus() {
    val wasHeld = audioFocusHeld
    audioFocusHeld = false
    try {
      val am = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
      if (am != null && wasHeld) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          val request = audioFocusRequest
          if (request != null) {
            am.abandonAudioFocusRequest(request)
          } else {
            am.abandonAudioFocus(audioFocusChangeListener)
          }
        } else {
          am.abandonAudioFocus(audioFocusChangeListener)
        }
      }
    } catch (_: Throwable) {
    } finally {
      audioFocusRequest = null
    }
  }

  override fun invalidate() {
    PipModule.netfaceActive = false
    mainHandler.post {
      destroyEngineInternal {}
    }
    super.invalidate()
  }

  companion object {
    private const val DESTROY_TIMEOUT_MS = 4_000L

    private fun mapScenario(code: Int): ZegoScenario = when (code) {
      3 -> ZegoScenario.DEFAULT
      5 -> ZegoScenario.HIGH_QUALITY_VIDEO_CALL
      else -> ZegoScenario.STANDARD_VIDEO_CALL
    }

    private fun mapAudioRoute(route: ZegoAudioRoute?): String = when (route) {
      ZegoAudioRoute.SPEAKER -> "speaker"
      ZegoAudioRoute.RECEIVER -> "receiver"
      ZegoAudioRoute.BLUETOOTH -> "bluetooth"
      ZegoAudioRoute.HEADPHONE -> "headphone"
      ZegoAudioRoute.EXTERNAL_USB -> "usb"
      ZegoAudioRoute.AIR_PLAY -> "airplay"
      null -> "unknown"
    }
  }
}

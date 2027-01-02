package com.yk1z.yayamsg.rtc

import android.app.Application
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.yk1z.yayamsg.LivePlayerModule
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.yk1z.yayamsg.PipModule
import im.zego.zegoexpress.ZegoExpressEngine
import im.zego.zegoexpress.callback.IZegoEventHandler
import im.zego.zegoexpress.constants.ZegoAudioCodecID
import im.zego.zegoexpress.constants.ZegoAudioConfigPreset
import im.zego.zegoexpress.constants.ZegoAudioRoute
import im.zego.zegoexpress.constants.ZegoDeviceExceptionType
import im.zego.zegoexpress.constants.ZegoDeviceType
import im.zego.zegoexpress.constants.ZegoPlayerState
import im.zego.zegoexpress.constants.ZegoPublishChannel
import im.zego.zegoexpress.constants.ZegoPublisherState
import im.zego.zegoexpress.constants.ZegoRemoteDeviceState
import im.zego.zegoexpress.constants.ZegoRoomMode
import im.zego.zegoexpress.constants.ZegoRoomState
import im.zego.zegoexpress.constants.ZegoScenario
import im.zego.zegoexpress.constants.ZegoStreamQualityLevel
import im.zego.zegoexpress.constants.ZegoTrafficControlMinVideoBitrateMode
import im.zego.zegoexpress.constants.ZegoTrafficControlProperty
import im.zego.zegoexpress.constants.ZegoUpdateType
import im.zego.zegoexpress.constants.ZegoVideoConfigPreset
import im.zego.zegoexpress.constants.ZegoVideoMirrorMode
import im.zego.zegoexpress.entity.ZegoAudioConfig
import im.zego.zegoexpress.entity.ZegoEngineProfile
import im.zego.zegoexpress.entity.ZegoPlayStreamQuality
import im.zego.zegoexpress.entity.ZegoPublisherConfig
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
  private var audioFocusRequest: AudioFocusRequest? = null
  private var audioFocusHeld = false

  private val audioFocusChangeListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
    when (focusChange) {
      AudioManager.AUDIOFOCUS_LOSS -> {
        audioFocusHeld = false
        Log.w(TAG, "Audio focus lost")
      }
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
        audioFocusHeld = false
        Log.i(TAG, "Audio focus lost transiently")
      }
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
        Log.d(TAG, "Audio focus duck requested")
      }
      AudioManager.AUDIOFOCUS_GAIN -> {
        audioFocusHeld = true
        Log.i(TAG, "Audio focus regained")
        mainHandler.post {
          val active = engine ?: return@post
          try {
            emit("NetfaceRtc:audioRouteChange", Arguments.createMap().apply {
              putString("route", mapAudioRoute(active.audioRouteType))
            })
          } catch (_: Throwable) {
          }
        }
      }
    }
  }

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
      if (state == ZegoPlayerState.PLAYING && !streamID.isNullOrBlank()) {
        NetfaceVideoRegistry.reapplyRemoteAudio(streamID)
      }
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

    override fun onPlayerRecvAudioFirstFrame(streamID: String?) {
      emit("NetfaceRtc:playerAudioFirstFrame", Arguments.createMap().apply {
        putString("streamId", streamID ?: "")
      })
    }

    override fun onRemoteMicStateUpdate(streamID: String?, state: ZegoRemoteDeviceState?) {
      emit("NetfaceRtc:remoteMicStateUpdate", Arguments.createMap().apply {
        putString("streamId", streamID ?: "")
        putInt("state", state?.value() ?: -1)
      })
    }

    override fun onPlayerQualityUpdate(streamID: String?, quality: ZegoPlayStreamQuality?) {
      if (quality == null) return
      emit("NetfaceRtc:playerQualityUpdate", Arguments.createMap().apply {
        putString("streamId", streamID ?: "")
        putDouble("audioRecvFPS", quality.audioRecvFPS)
        putDouble("audioRenderFPS", quality.audioRenderFPS)
        putDouble("audioKBPS", quality.audioKBPS)
        putDouble("audioBreakRate", quality.audioBreakRate)
        putInt("rtt", quality.rtt)
        putDouble("packetLostRate", quality.packetLostRate)
        putInt("level", quality.level?.value() ?: ZegoStreamQualityLevel.UNKNOWN.value())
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
      // 不手动覆写 AudioManager.mode（对齐官方口袋48 与电脑端），避免与 ZEGO 内部蓝牙 SCO/BLE Audio 路由冲突。
      ZegoExpressEngine.setRoomMode(ZegoRoomMode.MULTI_ROOM)

      val profile = ZegoEngineProfile().apply {
        this.appID = appId
        this.appSign = appSign
        this.scenario = mapScenario(scenario)
        this.application = reactContext.applicationContext as Application
      }
      val instance = ZegoExpressEngine.createEngine(profile, zegoEventHandler)
        ?: run {
          promise.reject("E_ZEGO_INIT", "初始化音视频引擎失败")
          return
        }
      engine = instance
      activeRoomId = ""
      activePlayingStreams.clear()
      NetfaceVideoRegistry.setEngine(instance)
      NetfaceVideoRegistry.setActiveRoomId("")

      try { instance.enableHardwareDecoder(true) } catch (_: Throwable) {}
      try { instance.enableDebugAssistant(false) } catch (_: Throwable) {}
      try { instance.enableHeadphoneMonitor(false) } catch (_: Throwable) {}

      // 移动网络下采用 540p@20fps@900kbps（9:16）+ 自适应流控，避免高码率打满上行导致音频卡顿与 1004020/1002051 断流。
      val videoConfig = ZegoVideoConfig(ZegoVideoConfigPreset.PRESET_540P).apply {
        captureWidth = 540
        captureHeight = 960
        encodeWidth = 540
        encodeHeight = 960
        fps = 20
        bitrate = 900
      }
      instance.setVideoConfig(videoConfig)
      try {
        instance.enableTrafficControl(
          true,
          ZegoTrafficControlProperty.ADAPTIVE_FPS.value() or
            ZegoTrafficControlProperty.ADAPTIVE_RESOLUTION.value(),
        )
        instance.setMinVideoBitrateForTrafficControl(
          200,
          ZegoTrafficControlMinVideoBitrateMode.ULTRA_LOW_FPS,
        )
      } catch (_: Throwable) {}
      val audioConfig = ZegoAudioConfig(ZegoAudioConfigPreset.HIGH_QUALITY).apply {
        codecID = ZegoAudioCodecID.NORMAL2
      }
      instance.setAudioConfig(audioConfig)
      instance.useFrontCamera(true)
      instance.setVideoMirrorMode(ZegoVideoMirrorMode.ONLY_PREVIEW_MIRROR)
      instance.muteMicrophone(true)
      instance.enableCamera(false)
      val currentRoute = try { instance.audioRouteType } catch (_: Throwable) { null }
      if (currentRoute == null || currentRoute == ZegoAudioRoute.SPEAKER || currentRoute == ZegoAudioRoute.RECEIVER) {
        instance.setAudioRouteToSpeaker(true)
      }
      requestAudioFocus()
      promise.resolve(true)
    } catch (t: Throwable) {
      abandonAudioFocus()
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
    runWhenEngineIdle(Runnable {
      val active = engine
      if (active == null) {
        promise.reject("E_STATE", "音视频引擎未初始化")
        return@Runnable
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
    })
  }

  @ReactMethod
  fun stopPreview(promise: Promise) {
    runWhenEngineIdle(Runnable {
      NetfaceVideoRegistry.setPreviewWanted(false)
      promise.resolve(true)
    })
  }

  @ReactMethod
  fun loginRoom(roomId: String, userId: String, userName: String, promise: Promise) {
    runWhenEngineIdle(Runnable {
      val active = engine
      if (active == null) {
        promise.reject("E_STATE", "音视频引擎未初始化")
        return@Runnable
      }
      val cleanRoomId = roomId.trim()
      val cleanUserId = userId.trim()
      if (cleanRoomId.isEmpty() || cleanUserId.isEmpty()) {
        promise.reject("E_PARAM", "缺少有效的房间或用户标识")
        return@Runnable
      }
      val prevRoomId = activeRoomId
      try {
        activeRoomId = cleanRoomId
        NetfaceVideoRegistry.setActiveRoomId(cleanRoomId)
        val user = ZegoUser(cleanUserId, userName.ifBlank { cleanUserId })
        val config = ZegoRoomConfig().apply {
          isUserStatusNotify = true
        }
        active.loginRoom(cleanRoomId, user, config)
        requestAudioFocus()
        promise.resolve(true)
      } catch (t: Throwable) {
        activeRoomId = prevRoomId
        NetfaceVideoRegistry.setActiveRoomId(prevRoomId)
        promise.reject("E_ZEGO_LOGIN", t)
      }
    })
  }

  @ReactMethod
  fun logoutRoom(roomId: String, promise: Promise) {
    runWhenEngineIdle(Runnable {
      val active = engine
      val streams = activePlayingStreams.toList()
      val prevRoomId = activeRoomId
      activePlayingStreams.clear()
      activeRoomId = ""
      for (streamId in streams) {
        NetfaceVideoRegistry.setPlayingStream(streamId, false)
      }
      NetfaceVideoRegistry.setPreviewWanted(false)
      NetfaceVideoRegistry.setActiveRoomId("")
      if (active != null) {
        try { active.stopPublishingStream() } catch (_: Throwable) {}
        val targetRoomId = roomId.trim().ifEmpty { prevRoomId }
        try {
          if (targetRoomId.isNotEmpty()) active.logoutRoom(targetRoomId) else active.logoutRoom()
        } catch (_: Throwable) {
        }
      }
      promise.resolve(true)
    })
  }

  @ReactMethod
  fun startPublishingStream(streamId: String, promise: Promise) {
    runWhenEngineIdle(Runnable {
      val active = engine
      if (active == null) {
        promise.reject("E_STATE", "音视频引擎未初始化")
        return@Runnable
      }
      val cleanId = streamId.trim()
      if (cleanId.isEmpty()) {
        promise.reject("E_PARAM", "无效的推流 ID")
        return@Runnable
      }
      try {
        // Pocket48 staff and member clients identify fan streams via curRole=3 (ZegoRole.FANS).
        try { active.setStreamExtraInfo(FAN_STREAM_EXTRA_INFO, null) } catch (_: Throwable) {}
        if (activeRoomId.isNotEmpty()) {
          active.startPublishingStream(
            cleanId,
            ZegoPublisherConfig().apply { roomID = activeRoomId },
            ZegoPublishChannel.MAIN,
          )
        } else {
          active.startPublishingStream(cleanId)
        }
        promise.resolve(true)
      } catch (t: Throwable) {
        promise.reject("E_ZEGO_PUB", t)
      }
    })
  }

  @ReactMethod
  fun stopPublishingStream(promise: Promise) {
    runWhenEngineIdle(Runnable {
      try {
        engine?.stopPublishingStream()
      } catch (_: Throwable) {
      }
      promise.resolve(true)
    })
  }

  @ReactMethod
  fun startPlayingStream(streamId: String, promise: Promise) {
    runWhenEngineIdle(Runnable {
      if (engine == null) {
        promise.reject("E_STATE", "音视频引擎未初始化")
        return@Runnable
      }
      val cleanId = streamId.trim()
      if (cleanId.isEmpty()) {
        promise.reject("E_PARAM", "无效的拉流 ID")
        return@Runnable
      }
      try {
        activePlayingStreams.add(cleanId)
        NetfaceVideoRegistry.setPlayingStream(cleanId, true)
        promise.resolve(true)
      } catch (t: Throwable) {
        promise.reject("E_ZEGO_PLAY", t)
      }
    })
  }

  @ReactMethod
  fun stopPlayingStream(streamId: String, promise: Promise) {
    runWhenEngineIdle(Runnable {
      val cleanId = streamId.trim()
      if (cleanId.isNotEmpty()) {
        activePlayingStreams.remove(cleanId)
        NetfaceVideoRegistry.setPlayingStream(cleanId, false)
      }
      promise.resolve(true)
    })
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
    NetfaceVideoRegistry.setRemoteAudioMuted(cleanId, mute)
  }

  @ReactMethod
  fun getAudioOutputDiagnostics(promise: Promise) {
    mainHandler.post {
      try {
        val am = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        val voiceVol = am?.getStreamVolume(AudioManager.STREAM_VOICE_CALL) ?: -1
        val voiceMax = am?.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL) ?: -1
        val musicVol = am?.getStreamVolume(AudioManager.STREAM_MUSIC) ?: -1
        val musicMax = am?.getStreamMaxVolume(AudioManager.STREAM_MUSIC) ?: -1
        val audioMode = am?.mode ?: -1
        val route = engine?.let {
          try { mapAudioRoute(it.audioRouteType) } catch (_: Throwable) { "unknown" }
        } ?: "unknown"
        promise.resolve(
          Arguments.createMap().apply {
            putInt("voiceVolume", voiceVol)
            putInt("voiceMaxVolume", voiceMax)
            putInt("mediaVolume", musicVol)
            putInt("mediaMaxVolume", musicMax)
            putInt("audioMode", audioMode)
            putString("route", route)
          },
        )
      } catch (_: Throwable) {
        promise.resolve(Arguments.createMap())
      }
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
    LivePlayerModule.setKeepScreenOnHolder(reactContext.currentActivity, "rtc", enable)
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
    private const val TAG = "NetfaceRtc"
    private const val DESTROY_TIMEOUT_MS = 4_000L
    private const val FAN_STREAM_EXTRA_INFO = "{\"curRole\":3}"

    private fun mapScenario(code: Int): ZegoScenario = when (code) {
      0, 3 -> ZegoScenario.DEFAULT
      4 -> ZegoScenario.STANDARD_VIDEO_CALL
      5 -> ZegoScenario.HIGH_QUALITY_VIDEO_CALL
      6 -> ZegoScenario.HIGH_QUALITY_CHATROOM
      7 -> ZegoScenario.BROADCAST
      8 -> ZegoScenario.KARAOKE
      else -> ZegoScenario.DEFAULT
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

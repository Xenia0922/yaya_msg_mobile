package com.yk1z.yayamsg.rtc

import android.os.Handler
import android.os.Looper
import android.view.TextureView
import im.zego.zegoexpress.ZegoExpressEngine
import im.zego.zegoexpress.constants.ZegoViewMode
import im.zego.zegoexpress.entity.ZegoCanvas
import im.zego.zegoexpress.entity.ZegoPlayerConfig
import java.lang.ref.WeakReference
import java.util.concurrent.ConcurrentHashMap

object NetfaceVideoRegistry {
  private val mainHandler = Handler(Looper.getMainLooper())

  @Volatile private var engine: ZegoExpressEngine? = null
  @Volatile private var previewWanted: Boolean = false
  @Volatile private var activeRoomId: String = ""

  private var localViewRef: WeakReference<TextureView>? = null
  private var localViewMode: ZegoViewMode = ZegoViewMode.ASPECT_FILL

  // 当前真正 startPreview/startPlayingStream 过的目标；属性重复设置时据此跳过重复绑定。
  private var localBoundViewRef: WeakReference<TextureView>? = null
  private var localBoundMode: ZegoViewMode? = null
  private var localPreviewing = false

  private val playingStreams = ConcurrentHashMap.newKeySet<String>()
  private val remoteViewRefs = ConcurrentHashMap<String, WeakReference<TextureView>>()
  private val remoteViewModes = ConcurrentHashMap<String, ZegoViewMode>()
  private val remoteBoundViewRefs = ConcurrentHashMap<String, WeakReference<TextureView>>()
  private val remoteBoundModes = ConcurrentHashMap<String, ZegoViewMode>()
  private val remotePlaying = ConcurrentHashMap.newKeySet<String>()
  private val remoteAudioMuted = ConcurrentHashMap<String, Boolean>()

  private fun runOnMain(task: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) {
      task()
    } else {
      mainHandler.post(task)
    }
  }

  fun setEngine(next: ZegoExpressEngine?) {
    runOnMain {
      val changed = engine !== next
      engine = next
      if (changed) {
        localPreviewing = false
        localBoundViewRef = null
        localBoundMode = null
        remotePlaying.clear()
        remoteBoundViewRefs.clear()
        remoteBoundModes.clear()
      }
      if (next == null) {
        previewWanted = false
        activeRoomId = ""
        playingStreams.clear()
        remoteAudioMuted.clear()
        localViewRef = null
        remoteViewRefs.clear()
        remoteViewModes.clear()
      } else {
        bindLocalLocked()
        for (streamId in playingStreams) {
          bindRemoteLocked(streamId)
        }
      }
    }
  }

  fun setActiveRoomId(roomId: String) {
    val cleanId = roomId.trim()
    runOnMain {
      activeRoomId = cleanId
    }
  }

  fun setPreviewWanted(wanted: Boolean) {
    runOnMain {
      previewWanted = wanted
      val activeEngine = engine
      if (wanted) {
        if (activeEngine != null) bindLocalLocked()
      } else {
        localPreviewing = false
        localBoundViewRef = null
        localBoundMode = null
        try {
          activeEngine?.stopPreview()
        } catch (_: Throwable) {
        }
      }
    }
  }

  fun setPlayingStream(streamId: String, wanted: Boolean) {
    val cleanId = streamId.trim()
    if (cleanId.isEmpty()) return
    runOnMain {
      if (wanted) {
        playingStreams.add(cleanId)
        bindRemoteLocked(cleanId)
      } else {
        playingStreams.remove(cleanId)
        remotePlaying.remove(cleanId)
        remoteBoundViewRefs.remove(cleanId)
        remoteBoundModes.remove(cleanId)
        remoteAudioMuted.remove(cleanId)
        try {
          engine?.stopPlayingStream(cleanId)
        } catch (_: Throwable) {
        }
      }
    }
  }

  fun setRemoteAudioMuted(streamId: String, muted: Boolean) {
    val cleanId = streamId.trim()
    if (cleanId.isEmpty()) return
    runOnMain {
      remoteAudioMuted[cleanId] = muted
      applyRemoteAudioLocked(cleanId)
    }
  }

  fun reapplyRemoteAudio(streamId: String) {
    val cleanId = streamId.trim()
    if (cleanId.isEmpty()) return
    runOnMain {
      applyRemoteAudioLocked(cleanId)
    }
  }

  /**
   * 弱网/断流导致 ZEGO 播放器跌落到 NO_PLAY 时清除已绑状态（保留 playingStreams 与静音期望），
   * 确保断线重连后再次调用 startPlayingStream 时不会被去重早退吞掉。
   */
  fun markRemoteStopped(streamId: String) {
    val cleanId = streamId.trim()
    if (cleanId.isEmpty()) return
    runOnMain {
      remotePlaying.remove(cleanId)
      remoteBoundViewRefs.remove(cleanId)
      remoteBoundModes.remove(cleanId)
    }
  }

  /**
   * 远端静音采用「保持音频订阅 + 本地播放音量归零（setPlayVolume=0）」而非服务端停拉音频：
   * - 开麦前/暂停时本地绝对静音，零声音泄露；
   * - 收到 NETFACE_START / NETFACE_CONTINUE 时本地 0ms 瞬时恢复声音，避免弱网下服务端重新订阅音频超时无声。
   */
  private fun applyRemoteAudioLocked(streamId: String) {
    val activeEngine = engine ?: return
    val muted = remoteAudioMuted[streamId] ?: return
    try {
      activeEngine.mutePlayStreamAudio(streamId, false)
    } catch (_: Throwable) {
    }
    try {
      activeEngine.setPlayVolume(streamId, if (muted) 0 else 100)
    } catch (_: Throwable) {
    }
  }

  fun registerLocalView(view: TextureView, viewMode: ZegoViewMode) {
    runOnMain {
      localViewRef = WeakReference(view)
      localViewMode = viewMode
      if (previewWanted) {
        bindLocalLocked()
      }
    }
  }

  fun unregisterLocalView(view: TextureView) {
    runOnMain {
      if (localViewRef?.get() === view) {
        localViewRef = null
        if (localPreviewing && localBoundViewRef?.get() === view) {
          localPreviewing = false
          localBoundViewRef = null
          localBoundMode = null
          try {
            engine?.stopPreview()
          } catch (_: Throwable) {
          }
        }
      }
    }
  }

  fun registerRemoteView(streamId: String, view: TextureView, viewMode: ZegoViewMode) {
    val cleanId = streamId.trim()
    if (cleanId.isEmpty()) return
    runOnMain {
      remoteViewRefs[cleanId] = WeakReference(view)
      remoteViewModes[cleanId] = viewMode
      if (playingStreams.contains(cleanId)) {
        bindRemoteLocked(cleanId)
      }
    }
  }

  fun unregisterRemoteView(streamId: String, view: TextureView) {
    val cleanId = streamId.trim()
    if (cleanId.isEmpty()) return
    runOnMain {
      val current = remoteViewRefs[cleanId]?.get()
      if (current === view || current == null) {
        remoteViewRefs.remove(cleanId)
        remoteViewModes.remove(cleanId)
        if (playingStreams.contains(cleanId)) {
          // Keep audio playing without canvas when the view detaches or recycles.
          bindRemoteLocked(cleanId)
        } else {
          val bound = remoteBoundViewRefs[cleanId]?.get()
          if (bound === view || bound == null) {
            remoteBoundViewRefs.remove(cleanId)
            remoteBoundModes.remove(cleanId)
            if (remotePlaying.remove(cleanId)) {
              try {
                engine?.stopPlayingStream(cleanId)
              } catch (_: Throwable) {
              }
            }
          }
        }
      }
    }
  }

  private fun bindLocalLocked() {
    val activeEngine = engine ?: return
    if (!previewWanted) return
    val view = localViewRef?.get() ?: return
    if (!view.isAvailable) return
    val mode = localViewMode
    val boundView = localBoundViewRef?.get()
    if (localPreviewing && boundView === view && localBoundMode == mode) return

    // view / viewMode 真的变了才停掉旧预览再绑定，避免属性重复上报导致画面闪烁与重复 startPreview。
    if (localPreviewing) {
      try {
        activeEngine.stopPreview()
      } catch (_: Throwable) {
      }
      localPreviewing = false
    }
    localBoundViewRef = null
    localBoundMode = null
    try {
      val canvas = ZegoCanvas(view).apply {
        viewMode = mode
        backgroundColor = 0x000000
      }
      activeEngine.startPreview(canvas)
      localBoundViewRef = WeakReference(view)
      localBoundMode = mode
      localPreviewing = true
    } catch (_: Throwable) {
    }
  }

  private fun bindRemoteLocked(streamId: String) {
    val activeEngine = engine ?: return
    if (!playingStreams.contains(streamId)) return
    val rawView = remoteViewRefs[streamId]?.get()
    val view = if (rawView != null && rawView.isAvailable) rawView else null
    val mode = remoteViewModes[streamId] ?: ZegoViewMode.ASPECT_FIT
    val boundView = remoteBoundViewRefs[streamId]?.get()
    if (remotePlaying.contains(streamId) && boundView === view && remoteBoundModes[streamId] == mode) return

    try {
      // Passing null canvas keeps audio playback alive until a TextureView surface is available.
      val canvas = view?.let {
        ZegoCanvas(it).apply {
          viewMode = mode
          backgroundColor = 0x000000
        }
      }
      if (remotePlaying.contains(streamId)) {
        // 已在拉流时仅切换/挂载渲染画布，避免二次 startPlayingStream 扰动音频管线。
        activeEngine.updatePlayingCanvas(streamId, canvas)
      } else {
        val playerCfg = if (activeRoomId.isNotEmpty()) {
          ZegoPlayerConfig().apply { roomID = activeRoomId }
        } else {
          null
        }
        if (playerCfg != null) {
          activeEngine.startPlayingStream(streamId, canvas, playerCfg)
        } else {
          activeEngine.startPlayingStream(streamId, canvas)
        }
      }
      applyRemoteAudioLocked(streamId)
      if (view != null) {
        remoteBoundViewRefs[streamId] = WeakReference(view)
      } else {
        remoteBoundViewRefs.remove(streamId)
      }
      remoteBoundModes[streamId] = mode
      remotePlaying.add(streamId)
    } catch (_: Throwable) {
    }
  }
}

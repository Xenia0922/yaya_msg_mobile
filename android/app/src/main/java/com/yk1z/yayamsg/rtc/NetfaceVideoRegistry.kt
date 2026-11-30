package com.yk1z.yayamsg.rtc

import android.os.Handler
import android.os.Looper
import android.view.TextureView
import im.zego.zegoexpress.ZegoExpressEngine
import im.zego.zegoexpress.constants.ZegoViewMode
import im.zego.zegoexpress.entity.ZegoCanvas
import java.lang.ref.WeakReference
import java.util.concurrent.ConcurrentHashMap

object NetfaceVideoRegistry {
  private val mainHandler = Handler(Looper.getMainLooper())

  @Volatile private var engine: ZegoExpressEngine? = null
  @Volatile private var previewWanted: Boolean = false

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

  fun setEngine(next: ZegoExpressEngine?) {
    mainHandler.post {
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
        playingStreams.clear()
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

  fun setPreviewWanted(wanted: Boolean) {
    mainHandler.post {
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
    mainHandler.post {
      if (wanted) {
        playingStreams.add(cleanId)
        bindRemoteLocked(cleanId)
      } else {
        playingStreams.remove(cleanId)
        remotePlaying.remove(cleanId)
        remoteBoundViewRefs.remove(cleanId)
        remoteBoundModes.remove(cleanId)
        try {
          engine?.stopPlayingStream(cleanId)
        } catch (_: Throwable) {
        }
      }
    }
  }

  fun registerLocalView(view: TextureView, viewMode: ZegoViewMode) {
    mainHandler.post {
      localViewRef = WeakReference(view)
      localViewMode = viewMode
      if (previewWanted) {
        bindLocalLocked()
      }
    }
  }

  fun unregisterLocalView(view: TextureView) {
    mainHandler.post {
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
    mainHandler.post {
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
    mainHandler.post {
      val current = remoteViewRefs[cleanId]?.get()
      if (current === view || current == null) {
        remoteViewRefs.remove(cleanId)
        remoteViewModes.remove(cleanId)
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
    val view = remoteViewRefs[streamId]?.get() ?: return
    if (!view.isAvailable) return
    val mode = remoteViewModes[streamId] ?: ZegoViewMode.ASPECT_FIT
    val boundView = remoteBoundViewRefs[streamId]?.get()
    if (remotePlaying.contains(streamId) && boundView === view && remoteBoundModes[streamId] == mode) return

    // view / viewMode 真的变了才停掉旧拉流再重绑，避免重复 startPlayingStream。
    if (remotePlaying.remove(streamId)) {
      try {
        activeEngine.stopPlayingStream(streamId)
      } catch (_: Throwable) {
      }
    }
    remoteBoundViewRefs.remove(streamId)
    remoteBoundModes.remove(streamId)
    try {
      val canvas = ZegoCanvas(view).apply {
        viewMode = mode
        backgroundColor = 0x000000
      }
      activeEngine.startPlayingStream(streamId, canvas)
      remoteBoundViewRefs[streamId] = WeakReference(view)
      remoteBoundModes[streamId] = mode
      remotePlaying.add(streamId)
    } catch (_: Throwable) {
    }
  }
}

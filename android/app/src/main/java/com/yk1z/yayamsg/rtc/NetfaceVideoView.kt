package com.yk1z.yayamsg.rtc

import android.content.Context
import android.graphics.Color
import android.graphics.SurfaceTexture
import android.view.TextureView
import android.widget.FrameLayout
import im.zego.zegoexpress.constants.ZegoViewMode

class NetfaceVideoView(context: Context) : FrameLayout(context) {
  private val textureView = TextureView(context)

  private var streamRole: String = "remote"
  private var streamId: String = ""
  private var viewMode: ZegoViewMode = ZegoViewMode.ASPECT_FIT
  private var active: Boolean = true

  private var registeredRole: String? = null
  private var registeredStreamId: String = ""

  init {
    setBackgroundColor(Color.BLACK)
    addView(textureView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    textureView.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
      override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
        syncRegistration()
      }

      override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {
      }

      override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
        unregisterCurrent()
        return true
      }

      override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {
      }
    }
  }

  fun setStreamRole(role: String?) {
    val next = if (role == "local") "local" else "remote"
    if (next == streamRole) return
    streamRole = next
    syncRegistration()
  }

  fun setStreamId(nextStreamId: String?) {
    val clean = nextStreamId?.trim().orEmpty()
    if (clean == streamId) return
    streamId = clean
    syncRegistration()
  }

  fun setViewMode(mode: String?) {
    val next = if (mode == "fill") ZegoViewMode.ASPECT_FILL else ZegoViewMode.ASPECT_FIT
    if (next == viewMode) return
    viewMode = next
    syncRegistration()
  }

  fun setActive(nextActive: Boolean) {
    if (nextActive == active) return
    active = nextActive
    syncRegistration()
  }

  fun release() {
    active = false
    unregisterCurrent()
  }

  private val measureAndLayout = Runnable {
    if (width <= 0 || height <= 0) return@Runnable
    measure(
      MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY),
    )
    layout(left, top, right, bottom)
  }

  override fun requestLayout() {
    super.requestLayout()
    post(measureAndLayout)
  }

  override fun onDetachedFromWindow() {
    removeCallbacks(measureAndLayout)
    unregisterCurrent()
    super.onDetachedFromWindow()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    syncRegistration()
  }

  private fun unregisterCurrent() {
    val prevRole = registeredRole ?: return
    val prevStreamId = registeredStreamId
    registeredRole = null
    registeredStreamId = ""
    if (prevRole == "local") {
      NetfaceVideoRegistry.unregisterLocalView(textureView)
    } else if (prevStreamId.isNotEmpty()) {
      NetfaceVideoRegistry.unregisterRemoteView(prevStreamId, textureView)
    }
  }

  private fun syncRegistration() {
    if (!active || !textureView.isAvailable) {
      unregisterCurrent()
      return
    }
    if (registeredRole != null && (registeredRole != streamRole || (streamRole == "remote" && registeredStreamId != streamId))) {
      unregisterCurrent()
    }
    if (streamRole == "local") {
      registeredRole = "local"
      registeredStreamId = ""
      NetfaceVideoRegistry.registerLocalView(textureView, viewMode)
    } else if (streamId.isNotEmpty()) {
      registeredRole = "remote"
      registeredStreamId = streamId
      NetfaceVideoRegistry.registerRemoteView(streamId, textureView, viewMode)
    }
  }
}

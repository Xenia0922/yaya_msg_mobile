package com.yk1z.yayamsg.rtc

import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

class NetfaceVideoViewManager : SimpleViewManager<NetfaceVideoView>() {
  override fun getName(): String = REACT_CLASS

  override fun createViewInstance(reactContext: ThemedReactContext): NetfaceVideoView =
    NetfaceVideoView(reactContext)

  @ReactProp(name = "streamRole")
  fun setStreamRole(view: NetfaceVideoView, role: String?) {
    view.setStreamRole(role)
  }

  @ReactProp(name = "streamId")
  fun setStreamId(view: NetfaceVideoView, streamId: String?) {
    view.setStreamId(streamId)
  }

  @ReactProp(name = "viewMode")
  fun setViewMode(view: NetfaceVideoView, mode: String?) {
    view.setViewMode(mode)
  }

  @ReactProp(name = "active", defaultBoolean = true)
  fun setActive(view: NetfaceVideoView, active: Boolean) {
    view.setActive(active)
  }

  override fun onDropViewInstance(view: NetfaceVideoView) {
    view.release()
    super.onDropViewInstance(view)
  }

  companion object {
    const val REACT_CLASS = "NetfaceVideoView"
  }
}

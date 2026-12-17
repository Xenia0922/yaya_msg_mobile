package com.yk1z.yayamsg.nim

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager
import com.yk1z.yayamsg.BuildConfig

class PocketNimChatroomPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    val modules = mutableListOf<NativeModule>(
      PocketNimChatroomModule(reactContext),
      PocketNimQChatModule(reactContext),
    )
    if (BuildConfig.IS_PLUS_BUILD) {
      runCatching {
        val cls = Class.forName("com.yk1z.yayamsg.nim.PocketNimPresenceProbeModule")
        val ctor = cls.getConstructor(ReactApplicationContext::class.java)
        val instance = ctor.newInstance(reactContext) as? NativeModule
        if (instance != null) modules.add(instance)
      }
    }
    return modules
  }

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}

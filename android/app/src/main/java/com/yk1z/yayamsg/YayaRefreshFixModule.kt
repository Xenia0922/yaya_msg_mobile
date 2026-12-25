package com.yk1z.yayamsg

import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.ViewManager
import java.lang.reflect.Method
import java.util.WeakHashMap

/**
 * 修复 React Native Android ReactSwipeRefreshLayout.setProgressViewOffset(offset) 的经典缺陷：
 * RN 源码在 progressViewOffset > 40dp 时调用 setProgressViewOffset(false, start=+66dp, end)，
 * 因为 scale=false 且 start>0，导致静止态下空白圆形 CircleImageView 直接停留在顶栏上方可见区域。
 * 本模块仅使用 AndroidX SwipeRefreshLayout 公开 API，将静止态起始位安全修正为 (scale=true, -diameter, end)。
 */
class YayaRefreshFixModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "YayaRefreshFix"

  private val patchedLayouts = WeakHashMap<SwipeRefreshLayout, Boolean>()
  private var lastFallbackScanAtMs = 0L

  companion object {
    private const val FALLBACK_SCAN_COOLDOWN_MS = 300L
  }

  private fun applySafeStartOffset(layout: SwipeRefreshLayout) {
    if (layout.isRefreshing) return
    val diameter = layout.progressCircleDiameter
    if (diameter <= 0) return
    val start = layout.progressViewStartOffset
    val end = layout.progressViewEndOffset
    if (start > -diameter) {
      layout.setProgressViewOffset(true, -diameter, end)
    }
  }

  private fun attachAndPatch(layout: SwipeRefreshLayout) {
    if (patchedLayouts[layout] != true) {
      patchedLayouts[layout] = true
      layout.addOnLayoutChangeListener { v, _, _, _, _, _, _, _, _ ->
        val srl = v as? SwipeRefreshLayout ?: return@addOnLayoutChangeListener
        applySafeStartOffset(srl)
      }
    }
    applySafeStartOffset(layout)
  }

  private fun scanAndPatchTree(view: View) {
    if (view is SwipeRefreshLayout) {
      attachAndPatch(view)
    }
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) {
        val child = view.getChildAt(i) ?: continue
        scanAndPatchTree(child)
      }
    }
  }

  private var cachedBlurAutoUpdateMethod: Method? = null
  private var blurMethodResolved = false
  private var blurAutoUpdateEnabled = true
  private val reapplyFreezeRunnable = Runnable {
    if (blurAutoUpdateEnabled) return@Runnable
    try {
      val decor = reactContext.currentActivity?.window?.decorView ?: return@Runnable
      applyBlurAutoUpdateTree(decor, false)
    } catch (_: Throwable) {
    }
  }

  private fun setBlurAutoUpdateReflect(view: View, enabled: Boolean) {
    if (!blurMethodResolved) {
      blurMethodResolved = true
      try {
        cachedBlurAutoUpdateMethod =
          view.javaClass.getMethod("setBlurAutoUpdate", Boolean::class.javaPrimitiveType)
      } catch (_: Throwable) {
        cachedBlurAutoUpdateMethod = null
      }
    }
    try {
      cachedBlurAutoUpdateMethod?.invoke(view, enabled)
    } catch (_: Throwable) {
    }
  }

  private fun applyBlurAutoUpdateTree(view: View, enabled: Boolean) {
    if (view.javaClass.name == "eightbitlab.com.blurview.BlurView") {
      if (enabled) {
        if (view.layerType != View.LAYER_TYPE_NONE) {
          view.setLayerType(View.LAYER_TYPE_NONE, null)
        }
        setBlurAutoUpdateReflect(view, true)
        view.invalidate()
      } else {
        setBlurAutoUpdateReflect(view, false)
        if (view.layerType != View.LAYER_TYPE_HARDWARE) {
          view.setLayerType(View.LAYER_TYPE_HARDWARE, null)
        }
      }
      return
    }
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) {
        val child = view.getChildAt(i) ?: continue
        applyBlurAutoUpdateTree(child, enabled)
      }
    }
  }

  /**
   * 在底部 Dock 按下/拖拽/点切滑块动画期间暂停全局 BlurView 的 OnPreDrawListener 并切入硬件纹理层：
   * 同时补追切 Tab 过程中新挂载的 BlurView（如顶栏分段条），保证滑块全程 120Hz 零重模糊掉帧。
   */
  @ReactMethod
  fun setBlurAutoUpdate(enabled: Boolean) {
    reactContext.runOnUiQueueThread {
      try {
        blurAutoUpdateEnabled = enabled
        val decor = reactContext.currentActivity?.window?.decorView ?: return@runOnUiQueueThread
        decor.removeCallbacks(reapplyFreezeRunnable)
        applyBlurAutoUpdateTree(decor, enabled)
        if (!enabled) {
          decor.post(reapplyFreezeRunnable)
          decor.postDelayed(reapplyFreezeRunnable, 24L)
          decor.postDelayed(reapplyFreezeRunnable, 64L)
        }
      } catch (_: Throwable) {
      }
    }
  }

  @ReactMethod
  fun patchSwipeRefresh(viewTag: Int) {
    reactContext.runOnUiQueueThread {
      try {
        var matched = false
        if (viewTag > 0) {
          val uiManager = UIManagerHelper.getUIManagerForReactTag(reactContext, viewTag)
          val resolved = uiManager?.resolveView(viewTag)
          if (resolved is SwipeRefreshLayout) {
            attachAndPatch(resolved)
            matched = true
          }
        }
        if (!matched) {
          val now = SystemClock.uptimeMillis()
          if (lastFallbackScanAtMs == 0L || now - lastFallbackScanAtMs >= FALLBACK_SCAN_COOLDOWN_MS) {
            val decor = reactContext.currentActivity?.window?.decorView
            if (decor != null) {
              lastFallbackScanAtMs = now
              scanAndPatchTree(decor)
            }
          }
        }
      } catch (_: Throwable) {
        // 容错：视图已卸载或 UIManager 尚未就绪时静默忽略
      }
    }
  }
}

class YayaRefreshFixPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(YayaRefreshFixModule(reactContext))

  override fun createViewManagers(
    reactContext: ReactApplicationContext,
  ): List<ViewManager<*, *>> = emptyList()
}

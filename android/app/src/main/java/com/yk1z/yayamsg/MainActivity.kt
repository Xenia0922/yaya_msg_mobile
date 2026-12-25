package com.yk1z.yayamsg

import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import androidx.core.view.ViewCompat
import androidx.lifecycle.Lifecycle

import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

import expo.modules.ReactActivityDelegateWrapper

class MainActivity : ReactActivity() {
  private var compactPlayerWindow = false
  private var pipTransitionActive = false
  private var hostPauseDeferredForPip = false
  private val deferredPauseSafetyCheck = Runnable {
    if (hostPauseDeferredForPip && !isInPictureInPictureModeNow() && !isCompactPlayerWindow() && !hasWindowFocus()) {
      pipTransitionActive = false
      PipModule.clearPipAttempt()
      flushDeferredHostPause()
    }
  }
  private val compactWindowListener = android.view.View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
    val compact = isCompactPlayerWindow()
    if (compact != compactPlayerWindow) {
      compactPlayerWindow = compact
      PipModule.setCompactWindowMode(compact)
      PipOverlayController.setHidden(this, compact)
      PipModule.emitPipChanged(compact)
    } else if (compact) {

      PipModule.setCompactWindowMode(true)
      PipOverlayController.setHidden(this, true)
    }
  }

  private fun isCompactPlayerWindow(): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && isInPictureInPictureMode) return true
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false
    return try {
      val current = windowManager.currentWindowMetrics.bounds
      val maximum = windowManager.maximumWindowMetrics.bounds
      current.width() > 0 && current.height() > 0 && maximum.width() > 0 && maximum.height() > 0 &&
        current.width() * 100L < maximum.width() * 85L && current.height() * 100L < maximum.height() * 85L
    } catch (_: Throwable) { false }
  }
  private val reassertHandler = android.os.Handler(android.os.Looper.getMainLooper())
  private val delayedReassert = object : Runnable {
    override fun run() { reassertExoSession() }
  }

  private val reassertBackoff = longArrayOf(400, 1200, 3200)

  private var keepSplashOnScreen = false
  private var splashFallbackOverlay: android.view.View? = null
  private var splashPreDrawListener: android.view.ViewTreeObserver.OnPreDrawListener? = null
  private val splashTimeoutRunnable = Runnable {
    dismissNativeSplash()
  }

  private fun setupNativeSplash() {
    keepSplashOnScreen = true
    reassertHandler.removeCallbacks(splashTimeoutRunnable)
    reassertHandler.postDelayed(splashTimeoutRunnable, 3000L)

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val content = findViewById<android.view.View>(android.R.id.content)
      if (content != null) {
        val listener = object : android.view.ViewTreeObserver.OnPreDrawListener {
          override fun onPreDraw(): Boolean {
            if (!keepSplashOnScreen) {
              val vto = content.viewTreeObserver
              if (vto.isAlive) vto.removeOnPreDrawListener(this)
              if (splashPreDrawListener === this) splashPreDrawListener = null
              return true
            }
            return false
          }
        }
        splashPreDrawListener = listener
        content.viewTreeObserver.addOnPreDrawListener(listener)
      }
      try {
        splashScreen.setOnExitAnimationListener { splashView ->
          var removed = false
          val cleanup = Runnable {
            if (!removed) {
              removed = true
              try { splashView.remove() } catch (_: Throwable) {}
            }
          }
          val fade = android.animation.ObjectAnimator.ofFloat(splashView, android.view.View.ALPHA, 1f, 0f)
          fade.duration = 200L
          fade.interpolator = android.view.animation.DecelerateInterpolator()
          fade.addListener(object : android.animation.AnimatorListenerAdapter() {
            override fun onAnimationEnd(animation: android.animation.Animator) = cleanup.run()
            override fun onAnimationCancel(animation: android.animation.Animator) = cleanup.run()
          })
          fade.start()
          splashView.postDelayed(cleanup, 320L)
        }
      } catch (_: Throwable) {}
      return
    }

    val decor = window.decorView as? android.view.ViewGroup ?: return
    val iconPx = Math.round(96f * resources.displayMetrics.density)
    val overlay = android.widget.FrameLayout(this).apply {
      setBackgroundColor(androidx.core.content.ContextCompat.getColor(this@MainActivity, R.color.splashscreen_background))
      isClickable = true
      isFocusable = true
    }
    val logo = android.widget.ImageView(this).apply {
      setImageResource(R.drawable.splashscreen_logo)
      scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
    }
    overlay.addView(
      logo,
      android.widget.FrameLayout.LayoutParams(iconPx, iconPx, android.view.Gravity.CENTER)
    )
    decor.addView(
      overlay,
      android.view.ViewGroup.LayoutParams(
        android.view.ViewGroup.LayoutParams.MATCH_PARENT,
        android.view.ViewGroup.LayoutParams.MATCH_PARENT
      )
    )
    splashFallbackOverlay = overlay
  }

  fun dismissNativeSplash() {
    if (android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) {
      reassertHandler.post { dismissNativeSplash() }
      return
    }
    reassertHandler.removeCallbacks(splashTimeoutRunnable)
    keepSplashOnScreen = false

    val content = findViewById<android.view.View>(android.R.id.content)
    val listener = splashPreDrawListener
    splashPreDrawListener = null
    if (content != null && listener != null) {
      val vto = content.viewTreeObserver
      if (vto.isAlive) vto.removeOnPreDrawListener(listener)
    }
    content?.invalidate()

    val overlay = splashFallbackOverlay
    if (overlay != null) {
      splashFallbackOverlay = null
      var removed = false
      val cleanup = Runnable {
        if (!removed) {
          removed = true
          (overlay.parent as? android.view.ViewGroup)?.removeView(overlay)
        }
      }
      val fade = android.animation.ObjectAnimator.ofFloat(overlay, android.view.View.ALPHA, 1f, 0f)
      fade.duration = 200L
      fade.interpolator = android.view.animation.DecelerateInterpolator()
      fade.addListener(object : android.animation.AnimatorListenerAdapter() {
        override fun onAnimationEnd(animation: android.animation.Animator) = cleanup.run()
        override fun onAnimationCancel(animation: android.animation.Animator) = cleanup.run()
      })
      fade.start()
      overlay.postDelayed(cleanup, 320L)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
    com.yk1z.yayamsg.push.PushConfigStore.applyExcludeFromRecents(this)
    setupNativeSplash()
    handleMusicIntent(intent)
    handlePushIntent(intent)
    window.decorView.addOnLayoutChangeListener(compactWindowListener)
    ViewCompat.setOnApplyWindowInsetsListener(window.decorView) { view, insets ->
      val applied = ViewCompat.onApplyWindowInsets(view, insets)
      PipModule.notifySystemInsetsChanged(this, applied)
      applied
    }
    ViewCompat.requestApplyInsets(window.decorView)
    window.decorView.postDelayed({
      if (!isFinishing && !isDestroyed) {
        PipModule.applyResolvedWindowTheme(this)
      }
    }, 650L)
    requestMaxRefreshRate()
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    PipModule.applyResolvedWindowTheme(this)
    ViewCompat.requestApplyInsets(window.decorView)
    window.decorView.post { PipModule.notifySystemInsetsChanged(this, null) }
  }

  override fun onNewIntent(intent: android.content.Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    com.yk1z.yayamsg.push.PushConfigStore.applyExcludeFromRecents(this)
    handleMusicIntent(intent)
    handlePushIntent(intent)
  }

  private fun handlePushIntent(intent: android.content.Intent?) {
    if (intent == null || !intent.hasExtra("pushTarget")) return
    val target = intent.getStringExtra("pushTarget").orEmpty()
    val memberId = intent.getStringExtra("pushMemberId").orEmpty()
    val serverId = intent.getStringExtra("pushServerId").orEmpty()
    val channelId = intent.getStringExtra("pushChannelId").orEmpty()
    val targetUserId = intent.getStringExtra("pushTargetUserId").orEmpty()
    val targetName = intent.getStringExtra("pushTargetName").orEmpty()
    val liveId = intent.getStringExtra("pushLiveId").orEmpty()
    val liveTitle = intent.getStringExtra("pushLiveTitle").orEmpty()
    val liveCover = intent.getStringExtra("pushLiveCover").orEmpty()
    intent.removeExtra("pushTarget")
    intent.removeExtra("pushMemberId")
    intent.removeExtra("pushServerId")
    intent.removeExtra("pushChannelId")
    intent.removeExtra("pushTargetUserId")
    intent.removeExtra("pushTargetName")
    intent.removeExtra("pushLiveId")
    intent.removeExtra("pushLiveTitle")
    intent.removeExtra("pushLiveCover")
    if (target.isNotBlank()) {
      com.yk1z.yayamsg.push.PushNotifyModule.notifyPushNavigation(
        target,
        memberId,
        serverId,
        channelId,
        targetUserId,
        targetName,
        liveId,
        liveTitle,
        liveCover,
      )
    }
  }

  private fun handleMusicIntent(intent: android.content.Intent?) {
    if (intent?.getBooleanExtra("openFullScreenMusic", false) == true) {
      intent.removeExtra("openFullScreenMusic")
      RadioExoModule.notifyOpenFullScreenMusic()
    }
  }

  private fun requestMaxRefreshRate() {
    try {
      val wm = getSystemService(WINDOW_SERVICE) as android.view.WindowManager
      val display = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        display
      } else {
        @Suppress("DEPRECATION")
        wm.defaultDisplay
      } ?: return
      val best = display.supportedModes.maxByOrNull { it.refreshRate } ?: return

      val attrs = window.attributes
      attrs.preferredDisplayModeId = best.modeId
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        attrs.preferredRefreshRate = best.refreshRate
      }
      window.attributes = attrs

      if (Build.VERSION.SDK_INT >= 35) {
        try {
          val m = android.view.View::class.java.getMethod(
            "setRequestedFrameRate",
            Float::class.javaPrimitiveType,
          )
          m.invoke(window.decorView, best.refreshRate)
        } catch (_: Throwable) {

        }
      }
    } catch (t: Throwable) {

    }
  }

  private fun isInPipOrTransitionWindow(): Boolean {
    if (isInPictureInPictureModeNow()) return true
    if (pipTransitionActive) return true
    return PipModule.isWithinPipAttemptWindow()
  }

  override fun onPause() {
    super.onPause()

    if (PipModule.videoPlaying && isInPipOrTransitionWindow()) {
      reassertHandler.removeCallbacks(delayedReassert)

      if (!PipModule.pipEnabled && !isInPictureInPictureModeNow() && !PipModule.isWithinPipAttemptWindow()) {
        stopMusicIfIdle()
      }
      return
    }

    reassertExoSession()
    reassertHandler.removeCallbacks(delayedReassert)
    for (d in reassertBackoff) {
      reassertHandler.postDelayed(delayedReassert, d)
    }
  }

  private fun isInPictureInPictureModeNow(): Boolean =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && isInPictureInPictureMode

  private fun shouldKeepReactActiveForPip(): Boolean {
    if (isFinishing || isDestroyed) return false
    if (PipModule.netfaceActive) return false
    if (isInPictureInPictureModeNow()) return true
    if (pipTransitionActive) return true
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && PipModule.videoPlaying && PipModule.pipEnabled && !hasWindowFocus()) {
      return true
    }
    return false
  }

  private fun flushDeferredHostPause() {
    if (!hostPauseDeferredForPip) return
    hostPauseDeferredForPip = false
    try {
      reactDelegate?.onHostPause()
    } catch (_: Throwable) {}
  }

  private fun forceRelayoutTree(view: android.view.View?) {
    if (view == null) return
    view.requestLayout()
    if (view is android.view.TextureView || view is LiveExoView) {
      view.invalidate()
    }
    if (view is android.view.ViewGroup) {
      for (i in 0 until view.childCount) {
        forceRelayoutTree(view.getChildAt(i))
      }
    }
  }

  override fun onResume() {
    super.onResume()

    ViewCompat.requestApplyInsets(window.decorView)
    PipModule.notifySystemInsetsChanged(this, null)

    pipTransitionActive = false
    hostPauseDeferredForPip = false
    PipModule.clearPipAttempt()
    reassertHandler.removeCallbacks(deferredPauseSafetyCheck)
    reassertHandler.removeCallbacks(delayedReassert)
    if (!PipModule.videoPlaying) {
      reassertExoSession()
    }

    compactPlayerWindow = isCompactPlayerWindow()
    PipModule.setCompactWindowMode(compactPlayerWindow)
    PipModule.emitPipChanged(compactPlayerWindow)
    PipOverlayController.setHidden(this, compactPlayerWindow)
    PipModule.refreshPipActions()

    try {
      com.yk1z.yayamsg.push.PushConfigStore.applyExcludeFromRecents(this)
      val pushCfg = com.yk1z.yayamsg.push.PushConfigStore.load(this)
      if (
        pushCfg.enabled &&
          com.yk1z.yayamsg.push.PushConfigStore.hasAnyFeatureEnabled(pushCfg)
      ) {
        com.yk1z.yayamsg.push.PushKeepAliveScheduler.ensureScheduled(this)
        if (!com.yk1z.yayamsg.push.PushKeepAliveService.isRunning) {
          com.yk1z.yayamsg.push.PushKeepAliveService.startOrReload(this)
        }
      }
    } catch (_: Throwable) {}
  }

  override fun onStop() {
    super.onStop()
    pipTransitionActive = false
    if (!isInPictureInPictureModeNow()) {
      PipModule.clearPipAttempt()
    }
    reassertHandler.removeCallbacks(deferredPauseSafetyCheck)
    flushDeferredHostPause()
  }

  override fun onStart() {
    super.onStart()
  }

  override fun onDestroy() {
    reassertHandler.removeCallbacks(splashTimeoutRunnable)
    keepSplashOnScreen = false
    val content = findViewById<android.view.View>(android.R.id.content)
    val listener = splashPreDrawListener
    splashPreDrawListener = null
    if (content != null && listener != null) {
      val vto = content.viewTreeObserver
      if (vto.isAlive) vto.removeOnPreDrawListener(listener)
    }
    val overlay = splashFallbackOverlay
    splashFallbackOverlay = null
    if (overlay != null) {
      (overlay.parent as? android.view.ViewGroup)?.removeView(overlay)
    }
    reassertHandler.removeCallbacks(delayedReassert)
    reassertHandler.removeCallbacksAndMessages(null)
    window.decorView.removeOnLayoutChangeListener(compactWindowListener)
    ViewCompat.setOnApplyWindowInsetsListener(window.decorView, null)
    super.onDestroy()
  }

  private fun reassertExoSession() {
    if (!YayaExoService.serviceAlive) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
      (isFinishing || isDestroyed || !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))
    ) {
      YayaExoService.refreshSessionState()
      return
    }
    try {
      val i = android.content.Intent(this, YayaExoService::class.java)
          .setAction(YayaExoService.ACTION_REASSERT)
      startService(i)
    } catch (_: Throwable) {
      YayaExoService.refreshSessionState()
    }
  }

  private fun probeWindowPipGate(params: android.app.PictureInPictureParams) {
    try {
      val w = window
      val cls = w.javaClass
      var m: java.lang.reflect.Field? = null
      var c: Class<*>? = cls
      while (c != null) {
        try { m = c.getDeclaredField("mIsFloating"); break } catch (_: Throwable) { c = c.superclass }
      }
      if (m != null) {
        m.isAccessible = true
        PipModule.diag("INFO", "probe Window.mIsFloating=" + m.get(w))
      } else {
        PipModule.diag("INFO", "probe mIsFloating 字段未找到（可能被隐藏 API 限制）")
      }
      try {
        val method = cls.getMethod("setPictureInPictureParams", android.app.PictureInPictureParams::class.java)
        val r = method.invoke(w, params)
        PipModule.diag("INFO", "probe Window.setPictureInPictureParams=" + r)
      } catch (e: Throwable) {
        PipModule.diag("WARN", "probe Window.setPictureInPictureParams 调用失败: " + e)
      }
    } catch (e: Throwable) {
      PipModule.diag("WARN", "probe 失败: " + e)
    }
  }

  override fun onUserLeaveHint() {
    pruneThirdPartyPipListeners()
    super.onUserLeaveHint()
    android.util.Log.i(
      "YayaPip",
      "onUserLeaveHint vp=${PipModule.videoPlaying} pe=${PipModule.pipEnabled} " +
        "inPip=$isInPictureInPictureMode canUse=${PipModule.canUsePip(this)} sdk=${Build.VERSION.SDK_INT}"
    )
    PipModule.diag("INFO", "onUserLeaveHint vp=${PipModule.videoPlaying} pe=${PipModule.pipEnabled} na=${PipModule.netfaceActive} inPip=$isInPictureInPictureMode canUse=${PipModule.canUsePip(this)} sdk=${Build.VERSION.SDK_INT}")
    if (!PipModule.videoPlaying || !PipModule.pipEnabled || PipModule.netfaceActive) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
        && !isInPictureInPictureMode) {

      if (!PipModule.supportsPipFeature(this)) {
        PipModule.diag("WARN", "系统不支持 PiP（无 FEATURE_PICTURE_IN_PICTURE）")
        PipModule.emitPipDenied("unsupported")
        return
      }
      if (!PipModule.canUsePip(this)) {
        PipModule.diag("WARN", "appops 拒绝：系统未授予画中画权限")
        PipModule.emitPipDenied("appops")
        return
      }
      PipOverlayController.setHidden(this, true)
      pipTransitionActive = true
      PipModule.markPipAttempt()

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        PipModule.emitPipChanged(true)
        stopMusicIfIdle()
        try {
          if (!isInPictureInPictureMode && !isFinishing && !isDestroyed) {
            val params = PipModule.buildPipParams(false)
            PipModule.diag("INFO", "手动进入 PiP：autoEnter=false aspect=${params.aspectRatio}")
            if (!enterPipSafely(params)) {
              android.util.Log.w("YayaPip", "enterPictureInPictureMode(autoEnter=false) 返回 false")
              PipModule.diag("WARN", "enterPictureInPictureMode(autoEnter=false) 返回 false")

              reassertHandler.postDelayed({
                try {
                  if (isInPictureInPictureMode || isFinishing || isDestroyed) return@postDelayed
                  val retry = PipModule.buildPipParams(false)
                  val ok2 = enterPipSafely(retry)
                  android.util.Log.i("YayaPip", "第 2 次 enterPictureInPictureMode(+150ms)=$ok2")
                  PipModule.diag(if (ok2) "INFO" else "WARN", "第 2 次 enterPictureInPictureMode(+150ms)=$ok2")
                  if (ok2) return@postDelayed
                  reassertHandler.postDelayed({
                    try {
                      if (isInPictureInPictureMode || isFinishing || isDestroyed) return@postDelayed
                      val minimal = android.app.PictureInPictureParams.Builder().build()
                      val ok3 = enterPipSafely(minimal)
                      android.util.Log.i("YayaPip", "第 3 次（最小参数）enterPictureInPictureMode=$ok3")
                      PipModule.diag(if (ok3) "INFO" else "ERROR", "第 3 次（最小参数）enterPictureInPictureMode=$ok3")
                      if (!ok3) {
                        pipTransitionActive = false
                        PipModule.clearPipAttempt()
                        PipModule.setCompactWindowMode(false)
                        PipOverlayController.setHidden(this, false)
                        PipModule.emitPipChanged(false)
                        PipModule.emitPipDenied("enter-failed")
                        reassertExoSession()
                      }
                    } catch (e: Exception) {
                      android.util.Log.w("YayaPip", "第 3 次 enterPictureInPictureMode 抛异常: " + e, e)
                      pipTransitionActive = false
                      PipModule.clearPipAttempt()
                      PipModule.setCompactWindowMode(false)
                      PipOverlayController.setHidden(this, false)
                      PipModule.emitPipChanged(false)
                      PipModule.emitPipDenied(PipModule.classifyPipError(e))
                      reassertExoSession()
                    }
                  }, 300)
                } catch (e: Exception) {
                  android.util.Log.w("YayaPip", "第 2 次 enterPictureInPictureMode 抛异常: " + e, e)
                  pipTransitionActive = false
                  PipModule.clearPipAttempt()
                  PipModule.setCompactWindowMode(false)
                  PipOverlayController.setHidden(this, false)
                  PipModule.emitPipChanged(false)
                  PipModule.emitPipDenied(PipModule.classifyPipError(e))
                  reassertExoSession()
                }
              }, 150)
            }
          }
        } catch (e: Exception) {
          android.util.Log.w("YayaPip", "enterPictureInPictureMode 抛异常: " + e, e)
          pipTransitionActive = false
          PipModule.clearPipAttempt()
          PipModule.setCompactWindowMode(false)
          PipOverlayController.setHidden(this, false)
          PipModule.emitPipChanged(false)
          PipModule.emitPipDenied(PipModule.classifyPipError(e))
          reassertExoSession()
        }

        reassertHandler.postDelayed({
          if (pipTransitionActive && !isCompactPlayerWindow() && !isInPictureInPictureModeNow() && !isFinishing && !isDestroyed) {
            android.util.Log.w("YayaPip", "PiP 未生效（1.2s 后仍不在 PiP）→ 回滚盖层")
            PipModule.diag("ERROR", "PiP 未生效（1.2s 后仍不在 PiP）→ 回滚盖层")
            pipTransitionActive = false
            PipModule.clearPipAttempt()
            PipModule.setCompactWindowMode(false)
            PipOverlayController.setHidden(this, false)
            PipModule.emitPipChanged(false)
            PipModule.emitPipDenied("timeout")
            reassertExoSession()
            if (!hasWindowFocus()) flushDeferredHostPause()
          }
        }, 1200)
        return
      }
      try {

        PipModule.emitPipChanged(true)

        reassertHandler.postDelayed({
          if (isFinishing || isDestroyed) return@postDelayed
          try {
            if (!isInPictureInPictureMode) {
              val ok = enterPipSafely(PipModule.buildPipParams())
              if (!ok) {
                pipTransitionActive = false
                PipModule.clearPipAttempt()
                PipModule.setCompactWindowMode(false)
                PipOverlayController.setHidden(this, false)
                PipModule.emitPipChanged(false)
                PipModule.emitPipDenied("enter-failed")
                reassertExoSession()
                return@postDelayed
              }
            }
          } catch (e: Exception) {
            android.util.Log.w("YayaPip", "enterPictureInPictureMode(O-R) 抛异常: " + e, e)
            pipTransitionActive = false
            PipModule.clearPipAttempt()
            PipModule.setCompactWindowMode(false)
            PipOverlayController.setHidden(this, false)
            PipModule.emitPipChanged(false)
            PipModule.emitPipDenied(PipModule.classifyPipError(e))
            reassertExoSession()
            return@postDelayed
          }

          reassertHandler.postDelayed({
            if (isFinishing || isDestroyed) return@postDelayed
            if (pipTransitionActive && !isCompactPlayerWindow() && !isInPictureInPictureModeNow()) {
              pipTransitionActive = false
              PipModule.clearPipAttempt()
              PipModule.setCompactWindowMode(false)
              PipOverlayController.setHidden(this, false)
              PipModule.emitPipChanged(false)
              PipModule.emitPipDenied("timeout")
              reassertExoSession()
              if (!hasWindowFocus()) flushDeferredHostPause()
            }
          }, 900)
        }, PIP_ENTER_DELAY_MS)
      } catch (e: Exception) {
        android.util.Log.w("YayaPip", "onUserLeaveHint(O-R) 调度失败: " + e, e)
        pipTransitionActive = false
        PipModule.clearPipAttempt()
        PipModule.setCompactWindowMode(false)
        PipOverlayController.setHidden(this, false)
        PipModule.emitPipChanged(false)
        PipModule.emitPipDenied(PipModule.classifyPipError(e))
        reassertExoSession()
      }

      stopMusicIfIdle()
    }
  }

  private fun stopMusicIfIdle() {
    if (!YayaExoService.serviceAlive || YayaExoService.musicActuallyPlaying) return
    try {
      val stopIntent = android.content.Intent(this, YayaExoService::class.java)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
        (isFinishing || isDestroyed || !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))
      ) {
        stopService(stopIntent)
      } else {
        startService(stopIntent.putExtra("cmd", "stop"))
      }
    } catch (_: Throwable) {
      try {
        stopService(android.content.Intent(this, YayaExoService::class.java))
      } catch (_: Throwable) { }
    }
  }

  override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: android.content.res.Configuration) {
    pruneThirdPartyPipListeners()
    super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
    android.util.Log.i("YayaPip", "onPipModeChanged inPip=$isInPictureInPictureMode vp=${PipModule.videoPlaying} pe=${PipModule.pipEnabled}")
    PipModule.diag(if (isInPictureInPictureMode) "INFO" else "WARN", "onPipModeChanged inPip=$isInPictureInPictureMode")
    pipTransitionActive = isInPictureInPictureMode
    if (isInPictureInPictureMode) {
      hostPauseDeferredForPip = true
      reassertHandler.removeCallbacks(deferredPauseSafetyCheck)
      try {
        reactDelegate?.onHostResume()
      } catch (_: Throwable) {}
    }
    compactPlayerWindow = isInPictureInPictureMode || isCompactPlayerWindow()
    PipModule.setCompactWindowMode(compactPlayerWindow)
    PipOverlayController.setHidden(this, compactPlayerWindow)
    PipModule.emitPipChanged(compactPlayerWindow)
    forceRelayoutTree(window.decorView)
    window.decorView.invalidate()
    if (isInPictureInPictureMode) {
      window.decorView.postDelayed({
        if (isInPictureInPictureModeNow()) {
          forceRelayoutTree(window.decorView)
          window.decorView.invalidate()
        }
      }, 60L)
      window.decorView.postDelayed({
        if (isInPictureInPictureModeNow()) {
          forceRelayoutTree(window.decorView)
          window.decorView.invalidate()
        }
      }, 180L)
    } else {
      window.decorView.postDelayed({
        val stillCompact = isCompactPlayerWindow()
        compactPlayerWindow = stillCompact
        PipModule.setCompactWindowMode(stillCompact)
        PipOverlayController.setHidden(this, stillCompact)
        PipModule.emitPipChanged(stillCompact)
        forceRelayoutTree(window.decorView)
      }, 220L)
    }
  }

  override fun onPictureInPictureUiStateChanged(pipState: android.app.PictureInPictureUiState) {
    pruneThirdPartyPipListeners()
    super.onPictureInPictureUiStateChanged(pipState)
    if (Build.VERSION.SDK_INT >= 35 && pipState.isTransitioningToPip) {
      pipTransitionActive = true
      PipModule.setCompactWindowMode(true)
      PipOverlayController.setHidden(this, true)
      PipModule.emitPipChanged(true)
    }
  }

  private fun pruneThirdPartyPipListeners() {
    try {
      var cls: Class<*>? = javaClass.superclass
      while (cls != null && cls != Any::class.java) {
        for (field in cls.declaredFields) {
          if (!java.util.Collection::class.java.isAssignableFrom(field.type)) continue
          field.isAccessible = true
          val list = field.get(this) as? java.util.concurrent.CopyOnWriteArrayList<*> ?: continue
          val toRemove = list.filter { item -> item != null && item.javaClass.name.startsWith("com.brentvatne.") }
          if (toRemove.isNotEmpty()) {
            @Suppress("UNCHECKED_CAST")
            (list as java.util.concurrent.CopyOnWriteArrayList<Any?>).removeAll(toRemove)
          }
        }
        cls = cls.superclass
      }
    } catch (_: Throwable) {
    }
  }

  override fun setPictureInPictureParams(params: android.app.PictureInPictureParams) {

    if (PipModule.isInternalParamsUpdate()) {
      super.setPictureInPictureParams(params)
    }
  }

  private fun enterPipSafely(params: android.app.PictureInPictureParams): Boolean {
    PipModule.setInternalParamsUpdate(true)
    return try {
      enterPictureInPictureMode(params)
    } catch (e: Throwable) {
      android.util.Log.w(
        "YayaPip",
        "enterPipSafely failed: ${e.javaClass.name}: ${e.message}",
        e,
      )
      PipModule.diag("ERROR", "enterPipSafely failed: ${e.javaClass.name}: ${e.message}")
      throw e
    } finally {
      PipModule.setInternalParamsUpdate(false)
    }
  }

  override fun getMainComponentName(): String = "main"

  override fun createReactActivityDelegate(): ReactActivityDelegate {
    return ReactActivityDelegateWrapper(
          this,
          BuildConfig.IS_NEW_ARCHITECTURE_ENABLED,
          object : DefaultReactActivityDelegate(
              this,
              mainComponentName,
              fabricEnabled
          ){
            override fun onPause() {
              if (this@MainActivity.shouldKeepReactActiveForPip()) {
                this@MainActivity.hostPauseDeferredForPip = true
                this@MainActivity.reassertHandler.removeCallbacks(this@MainActivity.deferredPauseSafetyCheck)
                this@MainActivity.reassertHandler.postDelayed(this@MainActivity.deferredPauseSafetyCheck, 1200L)
                return
              }
              this@MainActivity.hostPauseDeferredForPip = false
              super.onPause()
            }

            override fun onResume() {
              this@MainActivity.hostPauseDeferredForPip = false
              super.onResume()
            }
          })
  }

  override fun invokeDefaultOnBackPressed() {
      if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.R) {
          if (!moveTaskToBack(false)) {

              super.invokeDefaultOnBackPressed()
          }
          return
      }

      super.invokeDefaultOnBackPressed()
  }
}

private const val PIP_ENTER_DELAY_MS = 160L

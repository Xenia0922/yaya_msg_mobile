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
  private var pipLeaveSeq = 0L
  private var wasInSystemPip = false
  private var pendingPipExpandRestore = false
  private var systemPipTransitionInFlight = false
  private var pipExitGraceUntilMs = 0L
  private var pendingPipEnterRunnable: Runnable? = null
  private var pendingPipRetryRunnable: Runnable? = null
  private var pendingPipTimeoutRunnable: Runnable? = null
  private val pendingPipRelayoutRunnables = mutableListOf<Runnable>()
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
      if (!compact) {
        forceRelayoutTree(window.decorView)
        window.decorView.invalidate()
      }
    } else if (compact) {

      PipModule.setCompactWindowMode(true)
      PipOverlayController.setHidden(this, true)
    }
  }

  private fun isCompactPlayerWindow(): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && isInPictureInPictureMode) return true
    if (android.os.SystemClock.elapsedRealtime() < pipExitGraceUntilMs) return false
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
    val compactNow = isInPictureInPictureModeNow() || isCompactPlayerWindow()
    if (compactNow != compactPlayerWindow) {
      compactPlayerWindow = compactNow
      PipModule.setCompactWindowMode(compactNow)
      PipOverlayController.setHidden(this, compactNow)
      PipModule.emitPipChanged(compactNow)
    }
    if (!compactNow) {
      forceRelayoutTree(window.decorView)
      window.decorView.invalidate()
    }
  }

  override fun onNewIntent(intent: android.content.Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    cancelPendingPipTransitions(clearTransitionFlag = !isInPictureInPictureModeNow())
    com.yk1z.yayamsg.push.PushConfigStore.applyExcludeFromRecents(this)
    handleMusicIntent(intent)
    handlePushIntent(intent)
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus && !isInPictureInPictureModeNow() && !isCompactPlayerWindow()) {
      val hadStalePip =
        pipTransitionActive ||
          systemPipTransitionInFlight ||
          pendingPipEnterRunnable != null ||
          pendingPipRetryRunnable != null ||
          pendingPipTimeoutRunnable != null ||
          compactPlayerWindow
      if (hadStalePip) {
        cancelPendingPipTransitions(clearTransitionFlag = true)
        cancelPendingPipRelayouts()
        compactPlayerWindow = false
        PipModule.setCompactWindowMode(false)
        PipOverlayController.setHidden(this, false)
        PipModule.emitPipChanged(false)
        forceRelayoutTree(window.decorView)
        window.decorView.invalidate()
      }
    }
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
    if (PipModule.isWithinPipAttemptWindow()) return true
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

  private fun cancelPendingPipTransitions(clearTransitionFlag: Boolean = true) {
    pipLeaveSeq += 1L
    pendingPipEnterRunnable?.let { reassertHandler.removeCallbacks(it) }
    pendingPipEnterRunnable = null
    pendingPipRetryRunnable?.let { reassertHandler.removeCallbacks(it) }
    pendingPipRetryRunnable = null
    pendingPipTimeoutRunnable?.let { reassertHandler.removeCallbacks(it) }
    pendingPipTimeoutRunnable = null
    systemPipTransitionInFlight = false
    if (clearTransitionFlag) {
      pipTransitionActive = false
      PipModule.clearPipAttempt()
    } else {
      PipModule.cancelPendingManualPipTimeout()
    }
  }

  private fun cancelPendingPipRelayouts() {
    val decor = window?.decorView
    for (r in pendingPipRelayoutRunnables) {
      decor?.removeCallbacks(r)
    }
    pendingPipRelayoutRunnables.clear()
  }

  private fun postTrackedDecorRelayout(delayMs: Long, action: () -> Unit) {
    val decor = window?.decorView ?: return
    val runnable = object : Runnable {
      override fun run() {
        pendingPipRelayoutRunnables.remove(this)
        if (isFinishing || isDestroyed) return
        action()
      }
    }
    pendingPipRelayoutRunnables.add(runnable)
    decor.postDelayed(runnable, delayMs)
  }

  private fun canStillEnterPipFromLeave(seq: Long): Boolean {
    if (seq != pipLeaveSeq) return false
    if (!pipTransitionActive) return false
    if (isFinishing || isDestroyed) return false
    if (isInPictureInPictureModeNow()) return false
    if (hasWindowFocus()) return false
    if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return false
    if (!PipModule.videoPlaying || !PipModule.pipEnabled || PipModule.netfaceActive) return false
    return true
  }

  private fun rollbackFailedPipTransition(denyReason: String?) {
    cancelPendingPipTransitions(clearTransitionFlag = true)
    compactPlayerWindow = false
    PipModule.setCompactWindowMode(false)
    PipOverlayController.setHidden(this, false)
    PipModule.emitPipChanged(false)
    if (!denyReason.isNullOrEmpty()) {
      PipModule.emitPipDenied(denyReason)
    }
    forceRelayoutTree(window.decorView)
    window.decorView.invalidate()
    reassertExoSession()
    if (!hasWindowFocus()) flushDeferredHostPause()
  }

  override fun onResume() {
    super.onResume()

    ViewCompat.requestApplyInsets(window.decorView)
    PipModule.notifySystemInsetsChanged(this, null)

    val inPipNow = isInPictureInPictureModeNow()
    val inExitGrace = android.os.SystemClock.elapsedRealtime() < pipExitGraceUntilMs
    val hadCompactOrPip =
      compactPlayerWindow || pipTransitionActive || pendingPipExpandRestore || inExitGrace
    cancelPendingPipTransitions(clearTransitionFlag = !inPipNow)
    cancelPendingPipRelayouts()
    hostPauseDeferredForPip = false
    reassertHandler.removeCallbacks(deferredPauseSafetyCheck)
    reassertHandler.removeCallbacks(delayedReassert)
    if (!PipModule.videoPlaying) {
      reassertExoSession()
    }

    val compactNow = inPipNow || isCompactPlayerWindow()
    compactPlayerWindow = compactNow
    PipModule.setCompactWindowMode(compactNow)
    PipModule.emitPipChanged(compactNow)
    PipOverlayController.setHidden(this, compactNow)
    if (!inPipNow && pendingPipExpandRestore) {
      pendingPipExpandRestore = false
      PipModule.emitPipRestored()
    }
    if (!compactNow) {
      forceRelayoutTree(window.decorView)
      window.decorView.invalidate()
      if (hadCompactOrPip) {
        postTrackedDecorRelayout(80L) {
          if (!isInPictureInPictureModeNow()) {
            forceRelayoutTree(window.decorView)
            window.decorView.invalidate()
          }
        }
        postTrackedDecorRelayout(260L) {
          if (!isInPictureInPictureModeNow() && !isCompactPlayerWindow()) {
            forceRelayoutTree(window.decorView)
            window.decorView.invalidate()
          }
        }
      }
    }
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
    pendingPipExpandRestore = false
    val inPipNow = isInPictureInPictureModeNow()
    cancelPendingPipTransitions(clearTransitionFlag = !inPipNow)
    if (!inPipNow) {
      wasInSystemPip = false
    }
    reassertHandler.removeCallbacks(deferredPauseSafetyCheck)
    flushDeferredHostPause()
  }

  override fun onStart() {
    super.onStart()
  }

  override fun onDestroy() {
    cancelPendingPipTransitions(clearTransitionFlag = true)
    cancelPendingPipRelayouts()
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
      val osAutoEntering = systemPipTransitionInFlight
      cancelPendingPipTransitions(clearTransitionFlag = false)
      val seq = pipLeaveSeq
      PipOverlayController.setHidden(this, true)
      pipTransitionActive = true
      PipModule.markPipAttempt()

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        PipModule.emitPipChanged(true)
        stopMusicIfIdle()
        try {
          if (!isInPictureInPictureMode && !isFinishing && !isDestroyed) {
            if (osAutoEntering) {
              PipModule.diag("INFO", "系统 autoEnter PiP 过渡中，延后兜底检查")
              val fallbackTask = object : Runnable {
                override fun run() {
                  if (pendingPipEnterRunnable === this) pendingPipEnterRunnable = null
                  if (!canStillEnterPipFromLeave(seq)) return
                  try {
                    val ok = enterPipSafely(PipModule.buildPipParams(false))
                    PipModule.diag(if (ok) "INFO" else "WARN", "autoEnter 兜底 enterPictureInPictureMode(+220ms)=$ok")
                  } catch (e: Exception) {
                    android.util.Log.w("YayaPip", "autoEnter 兜底 enterPictureInPictureMode 抛异常: " + e, e)
                    rollbackFailedPipTransition(PipModule.classifyPipError(e))
                  }
                }
              }
              pendingPipEnterRunnable = fallbackTask
              reassertHandler.postDelayed(fallbackTask, 220L)
            } else {
              val params = PipModule.buildPipParams(false)
              PipModule.diag("INFO", "手动进入 PiP：autoEnter=false aspect=${params.aspectRatio}")
              if (!enterPipSafely(params)) {
                android.util.Log.w("YayaPip", "enterPictureInPictureMode(autoEnter=false) 返回 false")
                PipModule.diag("WARN", "enterPictureInPictureMode(autoEnter=false) 返回 false")

                val retry1 = object : Runnable {
                  override fun run() {
                    if (pendingPipEnterRunnable === this) pendingPipEnterRunnable = null
                    if (!canStillEnterPipFromLeave(seq)) return
                    try {
                      val retry = PipModule.buildPipParams(false)
                      val ok2 = enterPipSafely(retry)
                      android.util.Log.i("YayaPip", "第 2 次 enterPictureInPictureMode(+150ms)=$ok2")
                      PipModule.diag(if (ok2) "INFO" else "WARN", "第 2 次 enterPictureInPictureMode(+150ms)=$ok2")
                      if (ok2) return
                      val retry2 = object : Runnable {
                        override fun run() {
                          if (pendingPipRetryRunnable === this) pendingPipRetryRunnable = null
                          if (!canStillEnterPipFromLeave(seq)) return
                          try {
                            val minimal = android.app.PictureInPictureParams.Builder().build()
                            val ok3 = enterPipSafely(minimal)
                            android.util.Log.i("YayaPip", "第 3 次（最小参数）enterPictureInPictureMode=$ok3")
                            PipModule.diag(if (ok3) "INFO" else "ERROR", "第 3 次（最小参数）enterPictureInPictureMode=$ok3")
                            if (!ok3) {
                              rollbackFailedPipTransition("enter-failed")
                            }
                          } catch (e: Exception) {
                            android.util.Log.w("YayaPip", "第 3 次 enterPictureInPictureMode 抛异常: " + e, e)
                            rollbackFailedPipTransition(PipModule.classifyPipError(e))
                          }
                        }
                      }
                      pendingPipRetryRunnable = retry2
                      reassertHandler.postDelayed(retry2, 300L)
                    } catch (e: Exception) {
                      android.util.Log.w("YayaPip", "第 2 次 enterPictureInPictureMode 抛异常: " + e, e)
                      rollbackFailedPipTransition(PipModule.classifyPipError(e))
                    }
                  }
                }
                pendingPipEnterRunnable = retry1
                reassertHandler.postDelayed(retry1, 150L)
              }
            }
          }
        } catch (e: Exception) {
          android.util.Log.w("YayaPip", "enterPictureInPictureMode 抛异常: " + e, e)
          rollbackFailedPipTransition(PipModule.classifyPipError(e))
          return
        }

        val timeoutTask = object : Runnable {
          override fun run() {
            if (pendingPipTimeoutRunnable === this) pendingPipTimeoutRunnable = null
            if (seq != pipLeaveSeq || !pipTransitionActive || isFinishing || isDestroyed) return
            if (!isCompactPlayerWindow() && !isInPictureInPictureModeNow()) {
              android.util.Log.w("YayaPip", "PiP 未生效（1.2s 后仍不在 PiP）→ 回滚盖层")
              PipModule.diag("ERROR", "PiP 未生效（1.2s 后仍不在 PiP）→ 回滚盖层")
              rollbackFailedPipTransition("timeout")
            }
          }
        }
        pendingPipTimeoutRunnable = timeoutTask
        reassertHandler.postDelayed(timeoutTask, 1200L)
        return
      }
      try {

        PipModule.emitPipChanged(true)

        val enterLegacy = object : Runnable {
          override fun run() {
            if (pendingPipEnterRunnable === this) pendingPipEnterRunnable = null
            if (!canStillEnterPipFromLeave(seq)) {
              if (seq == pipLeaveSeq && pipTransitionActive && !isInPictureInPictureModeNow()) {
                rollbackFailedPipTransition(null)
              }
              return
            }
            try {
              if (!isInPictureInPictureMode) {
                val ok = enterPipSafely(PipModule.buildPipParams())
                if (!ok) {
                  rollbackFailedPipTransition("enter-failed")
                  return
                }
              }
            } catch (e: Exception) {
              android.util.Log.w("YayaPip", "enterPictureInPictureMode(O-R) 抛异常: " + e, e)
              rollbackFailedPipTransition(PipModule.classifyPipError(e))
              return
            }

            val legacyTimeout = object : Runnable {
              override fun run() {
                if (pendingPipTimeoutRunnable === this) pendingPipTimeoutRunnable = null
                if (seq != pipLeaveSeq || !pipTransitionActive || isFinishing || isDestroyed) return
                if (!isCompactPlayerWindow() && !isInPictureInPictureModeNow()) {
                  rollbackFailedPipTransition("timeout")
                }
              }
            }
            pendingPipTimeoutRunnable = legacyTimeout
            reassertHandler.postDelayed(legacyTimeout, 900L)
          }
        }
        pendingPipEnterRunnable = enterLegacy
        reassertHandler.postDelayed(enterLegacy, PIP_ENTER_DELAY_MS)
      } catch (e: Exception) {
        android.util.Log.w("YayaPip", "onUserLeaveHint(O-R) 调度失败: " + e, e)
        rollbackFailedPipTransition(PipModule.classifyPipError(e))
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
    cancelPendingPipTransitions(clearTransitionFlag = false)
    cancelPendingPipRelayouts()
    PipModule.clearPipAttempt()
    pipTransitionActive = isInPictureInPictureMode
    if (isInPictureInPictureMode) {
      pipExitGraceUntilMs = 0L
      wasInSystemPip = true
      pendingPipExpandRestore = false
      hostPauseDeferredForPip = true
      reassertHandler.removeCallbacks(deferredPauseSafetyCheck)
      try {
        reactDelegate?.onHostResume()
      } catch (_: Throwable) {}
      compactPlayerWindow = true
      PipModule.setCompactWindowMode(true)
      PipOverlayController.setHidden(this, true)
      PipModule.emitPipChanged(true)
      forceRelayoutTree(window.decorView)
      window.decorView.invalidate()
      postTrackedDecorRelayout(60L) {
        if (isInPictureInPictureModeNow()) {
          forceRelayoutTree(window.decorView)
          window.decorView.invalidate()
        }
      }
      postTrackedDecorRelayout(180L) {
        if (isInPictureInPictureModeNow()) {
          forceRelayoutTree(window.decorView)
          window.decorView.invalidate()
        }
      }
    } else {
      pipExitGraceUntilMs = android.os.SystemClock.elapsedRealtime() + 700L
      val shouldRestore = wasInSystemPip && lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
      wasInSystemPip = false
      if (shouldRestore) {
        if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
          pendingPipExpandRestore = false
          PipModule.emitPipRestored()
        } else {
          pendingPipExpandRestore = true
        }
      } else {
        pendingPipExpandRestore = false
      }
      compactPlayerWindow = false
      PipModule.setCompactWindowMode(false)
      PipOverlayController.setHidden(this, false)
      PipModule.emitPipChanged(false)
      forceRelayoutTree(window.decorView)
      window.decorView.invalidate()
      postTrackedDecorRelayout(80L) {
        if (!isInPictureInPictureModeNow()) {
          compactPlayerWindow = false
          PipModule.setCompactWindowMode(false)
          PipOverlayController.setHidden(this, false)
          forceRelayoutTree(window.decorView)
          window.decorView.invalidate()
        }
      }
      postTrackedDecorRelayout(220L) {
        if (!isInPictureInPictureModeNow()) {
          val stillCompact = isCompactPlayerWindow()
          compactPlayerWindow = stillCompact
          PipModule.setCompactWindowMode(stillCompact)
          PipOverlayController.setHidden(this, stillCompact)
          PipModule.emitPipChanged(stillCompact)
          forceRelayoutTree(window.decorView)
          window.decorView.invalidate()
        }
      }
      PipModule.refreshPipActions()
    }
  }

  override fun onPictureInPictureUiStateChanged(pipState: android.app.PictureInPictureUiState) {
    pruneThirdPartyPipListeners()
    super.onPictureInPictureUiStateChanged(pipState)
    if (Build.VERSION.SDK_INT >= 35) {
      if (pipState.isTransitioningToPip) {
        systemPipTransitionInFlight = true
        pipTransitionActive = true
        PipModule.markPipAttempt()
        PipModule.setCompactWindowMode(true)
        PipOverlayController.setHidden(this, true)
        PipModule.emitPipChanged(true)
      } else if (!isInPictureInPictureModeNow()) {
        val wasInFlight = systemPipTransitionInFlight
        systemPipTransitionInFlight = false
        if (wasInFlight && !isCompactPlayerWindow()) {
          rollbackFailedPipTransition(null)
        }
      }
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

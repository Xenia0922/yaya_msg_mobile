package com.yk1z.yayamsg

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Paint
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import com.facebook.react.views.view.ReactViewGroup
import java.util.WeakHashMap
import kotlin.math.min

/**
 * Hardware-accelerated rounded container (zero Skia SW Path Mask).
 * Uses GPU analytic RRect clipping (`outline.setRoundRect` + `clipToOutline`) and
 * hardware `canvas.drawRoundRect` for strokes so scrolling lists and BlurTarget passes
 * never trigger `ClipStack_RenderSwMask` CPU alpha-mask rasterization or bitmap uploads.
 */
class ContinuousCornerView(context: Context) : ReactViewGroup(context) {
  private var cornerRadiusDp: Float = 0f
  private var strokeWidthDp: Float = 0f
  private var strokeColor: Int = Color.TRANSPARENT
  private var clipOutline: Boolean = false
  private val clippedSurfaces = WeakHashMap<SurfaceView, ViewOutlineProvider>()

  private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
  }

  init {
    setWillNotDraw(true)
    clipToOutline = false
    outlineProvider = object : ViewOutlineProvider() {
      override fun getOutline(view: View, outline: Outline) {
        val w = view.width
        val h = view.height
        if (w <= 0 || h <= 0) {
          outline.setEmpty()
          return
        }
        val rPx = currentRadiusPx(w, h)
        if (rPx > 0f) {
          outline.setRoundRect(0, 0, w, h, rPx)
        } else {
          outline.setRect(0, 0, w, h)
        }
      }
    }
  }

  private fun updateHardwareClipState() {
    val shouldClip = cornerRadiusDp > 0f
    if (clipToOutline != shouldClip) {
      clipToOutline = shouldClip
    }
    val needsStrokeDraw = strokeWidthDp > 0f && Color.alpha(strokeColor) > 0
    setWillNotDraw(!needsStrokeDraw)
  }

  fun setClipOutline(enabled: Boolean) {
    if (enabled != clipOutline) {
      clipOutline = enabled
      updateHardwareClipState()
      invalidateOutline()
      syncDescendantSurfaceOutlines()
      invalidate()
    }
  }

  fun setCornerRadiusDp(dp: Float) {
    val safe = if (dp.isFinite() && dp > 0f) dp else 0f
    if (safe != cornerRadiusDp) {
      cornerRadiusDp = safe
      updateHardwareClipState()
      invalidateOutline()
      syncDescendantSurfaceOutlines()
      invalidate()
    }
  }

  fun setStrokeWidthDp(dp: Float) {
    val safe = if (dp.isFinite() && dp > 0f) dp else 0f
    if (safe != strokeWidthDp) {
      strokeWidthDp = safe
      updateHardwareClipState()
      invalidate()
    }
  }

  fun setStrokeColor(color: Int) {
    if (color != strokeColor) {
      strokeColor = color
      strokePaint.color = color
      updateHardwareClipState()
      invalidate()
    }
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    invalidateOutline()
    if (clipOutline) {
      syncDescendantSurfaceOutlines()
    }
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    super.onLayout(changed, left, top, right, bottom)
    if (clipOutline) {
      syncDescendantSurfaceOutlines()
      post {
        if (clipOutline) syncDescendantSurfaceOutlines()
      }
    }
  }

  private fun syncDescendantSurfaceOutlines() {
    scanSurfaceViews(this)
  }

  private fun scanSurfaceViews(group: ViewGroup) {
    val count = group.childCount
    for (i in 0 until count) {
      val child = group.getChildAt(i) ?: continue
      if (child is SurfaceView) {
        applySurfaceOutline(child)
      } else if (child is ViewGroup) {
        scanSurfaceViews(child)
      }
    }
  }

  private fun applySurfaceOutline(sv: SurfaceView) {
    val shouldClip = clipOutline && cornerRadiusDp > 0f
    var provider = clippedSurfaces[sv]
    if (provider == null && shouldClip) {
      provider = object : ViewOutlineProvider() {
        override fun getOutline(view: View, outline: Outline) {
          val pW = this@ContinuousCornerView.width
          val pH = this@ContinuousCornerView.height
          val vW = view.width
          val vH = view.height
          if (pW <= 0 || pH <= 0 || vW <= 0 || vH <= 0) {
            outline.setEmpty()
            return
          }
          val rPx = currentRadiusPx(pW, pH)
          if (!clipOutline || rPx <= 0f) {
            outline.setRect(0, 0, vW, vH)
            return
          }
          outline.setRoundRect(0, 0, vW, vH, rPx)
        }
      }
      clippedSurfaces[sv] = provider
      sv.outlineProvider = provider
    }
    if (sv.clipToOutline != shouldClip) {
      sv.clipToOutline = shouldClip
    }
    if (provider != null) {
      sv.invalidateOutline()
    }
  }

  private fun currentRadiusPx(w: Int, h: Int): Float {
    val density = resources.displayMetrics.density
    val rPx = cornerRadiusDp * density
    return min(rPx, min(w, h) * 0.5f)
  }

  override fun dispatchDraw(canvas: Canvas) {
    super.dispatchDraw(canvas)
    val w = width
    val h = height
    if (w <= 0 || h <= 0 || strokeWidthDp <= 0f || Color.alpha(strokeColor) == 0) {
      return
    }
    val density = resources.displayMetrics.density
    val sPx = strokeWidthDp * density
    if (sPx <= 0f || w.toFloat() - sPx <= 1f || h.toFloat() - sPx <= 1f) {
      return
    }
    val half = sPx * 0.5f
    val strokeRadius = maxOf(0f, currentRadiusPx(w, h) - half)
    strokePaint.strokeWidth = sPx
    strokePaint.color = strokeColor
    canvas.drawRoundRect(
      half,
      half,
      w.toFloat() - half,
      h.toFloat() - half,
      strokeRadius,
      strokeRadius,
      strokePaint,
    )
  }
}

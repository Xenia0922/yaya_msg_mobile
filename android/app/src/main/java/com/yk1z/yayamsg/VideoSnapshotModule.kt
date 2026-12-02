package com.yk1z.yayamsg

import android.content.ContentValues
import android.graphics.Bitmap
import android.graphics.Canvas
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.uimanager.UIManagerHelper
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * 纯净视频截图 + 视图快照导出模块。
 * - 视频截图直接抓取 TextureView 解码层，不含弹幕、控制栏与黑边。
 * - 视图快照用于翻牌隐私打码分享图等 View -> PNG 导出。
 */
class VideoSnapshotModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "VideoSnapshot"

  @ReactMethod
  fun captureVideoFrame(viewTag: Int, filenameHint: String?, promise: Promise) {
    var capturedBitmap: Bitmap? = null
    var captureError: String? = null
    val latch = CountDownLatch(1)

    UiThreadUtil.runOnUiThread {
      try {
        val target = resolveTextureTarget(viewTag)
        if (target == null) {
          captureError = "未找到可用的视频画面（请确认正在播放视频画面）"
          return@runOnUiThread
        }
        val (tv, srcW, srcH) = target
        val (outW, outH) = clampDimensions(srcW, srcH, MAX_EDGE_PX)
        if (outW <= 0 || outH <= 0) {
          captureError = "视频尺寸无效"
          return@runOnUiThread
        }
        val bmp = tv.getBitmap(outW, outH)
        if (bmp == null) {
          captureError = "当前视频帧暂不可捕获，请稍后重试"
          return@runOnUiThread
        }
        capturedBitmap = bmp
      } catch (t: Throwable) {
        captureError = t.message ?: "视频截图失败"
      } finally {
        latch.countDown()
      }
    }

    Thread {
      var bmpToRecycle: Bitmap? = null
      try {
        if (!latch.await(3, TimeUnit.SECONDS)) {
          promise.reject("SNAPSHOT_TIMEOUT", "获取视频画面超时")
          return@Thread
        }
        val bmp = capturedBitmap
        if (bmp == null) {
          promise.reject("SNAPSHOT_UNAVAILABLE", captureError ?: "视频截图不可用")
          return@Thread
        }
        bmpToRecycle = bmp
        val result = persistBitmap(bmp, filenameHint, saveToGallery = true)
        promise.resolve(result)
      } catch (t: Throwable) {
        promise.reject("SNAPSHOT_FAILED", t.message ?: "保存截图失败", t)
      } finally {
        try {
          bmpToRecycle?.recycle()
        } catch (_: Throwable) {}
      }
    }.start()
  }

  @ReactMethod
  fun captureViewBitmap(
    viewTag: Int,
    filenameHint: String?,
    saveToGallery: Boolean,
    promise: Promise,
  ) {
    var capturedBitmap: Bitmap? = null
    var captureError: String? = null
    val latch = CountDownLatch(1)

    UiThreadUtil.runOnUiThread {
      try {
        val view = resolveReactView(viewTag)
        if (view == null || view.width <= 0 || view.height <= 0) {
          captureError = "目标卡片尚未渲染完成，请稍后重试"
          return@runOnUiThread
        }
        val rawW = view.width
        val rawH = view.height
        val (outW, outH) = clampDimensions(rawW, rawH, MAX_EDGE_PX)
        val scale = outW.toFloat() / rawW.toFloat()
        val bmp = Bitmap.createBitmap(outW, outH, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        if (scale != 1f) {
          canvas.scale(scale, scale)
        }
        view.draw(canvas)
        capturedBitmap = bmp
      } catch (t: Throwable) {
        captureError = t.message ?: "生成图片失败"
      } finally {
        latch.countDown()
      }
    }

    Thread {
      var bmpToRecycle: Bitmap? = null
      try {
        if (!latch.await(3, TimeUnit.SECONDS)) {
          promise.reject("VIEW_SNAPSHOT_TIMEOUT", "生成卡片图片超时")
          return@Thread
        }
        val bmp = capturedBitmap
        if (bmp == null) {
          promise.reject("VIEW_SNAPSHOT_UNAVAILABLE", captureError ?: "无法生成卡片图片")
          return@Thread
        }
        bmpToRecycle = bmp
        val result = persistBitmap(bmp, filenameHint, saveToGallery = saveToGallery)
        promise.resolve(result)
      } catch (t: Throwable) {
        promise.reject("VIEW_SNAPSHOT_FAILED", t.message ?: "保存卡片图片失败", t)
      } finally {
        try {
          bmpToRecycle?.recycle()
        } catch (_: Throwable) {}
      }
    }.start()
  }

  private fun resolveReactView(viewTag: Int): View? {
    if (viewTag <= 0) return null
    return try {
      UIManagerHelper.getUIManagerForReactTag(reactApplicationContext, viewTag)?.resolveView(viewTag)
    } catch (_: Throwable) {
      null
    }
  }

  private fun resolveTextureTarget(viewTag: Int): Triple<TextureView, Int, Int>? {
    val root = resolveReactView(viewTag)
    if (root != null) {
      val liveExo = findLiveExoView(root)
      if (liveExo != null && !liveExo.isAudioOnlyMode) {
        val tv = liveExo.textureView
        if (tv != null && tv.isAvailable && tv.visibility == View.VISIBLE && tv.width > 0 && tv.height > 0) {
          val dims = computeLiveDimensions(liveExo, tv)
          return Triple(tv, dims.first, dims.second)
        }
      }
      val foundTv = findAvailableTextureView(root)
      if (foundTv != null) {
        return Triple(foundTv, foundTv.width, foundTv.height)
      }
    }

    val activeLive = LiveExoView.getActiveInstance()
    if (activeLive != null && !activeLive.isAudioOnlyMode) {
      val tv = activeLive.textureView
      if (tv != null && tv.isAvailable && tv.visibility == View.VISIBLE && tv.width > 0 && tv.height > 0) {
        val dims = computeLiveDimensions(activeLive, tv)
        return Triple(tv, dims.first, dims.second)
      }
    }
    return null
  }

  private fun computeLiveDimensions(liveExo: LiveExoView, tv: TextureView): Pair<Int, Int> {
    val vw = liveExo.videoWidth
    val vh = liveExo.videoHeight
    val rot = liveExo.videoUnappliedRotation
    if (vw > 0 && vh > 0) {
      val rotated = rot == 90 || rot == 270
      return if (rotated) vh to vw else vw to vh
    }
    return tv.width to tv.height
  }

  private fun findLiveExoView(view: View): LiveExoView? {
    if (view is LiveExoView) return view
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) {
        val child = view.getChildAt(i)
        val hit = findLiveExoView(child)
        if (hit != null) return hit
      }
    }
    return null
  }

  private fun findAvailableTextureView(view: View): TextureView? {
    if (view is TextureView) {
      if (view.isAvailable && view.visibility == View.VISIBLE && view.width > 0 && view.height > 0) {
        return view
      }
      return null
    }
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) {
        val hit = findAvailableTextureView(view.getChildAt(i))
        if (hit != null) return hit
      }
    }
    return null
  }

  private fun persistBitmap(bmp: Bitmap, filenameHint: String?, saveToGallery: Boolean) =
    Arguments.createMap().apply {
      val baseName = sanitizeHint(filenameHint)
      val stamp = SimpleDateFormat("yyyyMMdd_HHmmss_SSS", Locale.US).format(Date())
      val filename = "${baseName}_${stamp}.png"

      val cacheDir = File(reactApplicationContext.cacheDir, "snapshots")
      if (!cacheDir.exists()) cacheDir.mkdirs()
      pruneOldCacheSnapshots(cacheDir)

      val cacheFile = File(cacheDir, filename)
      FileOutputStream(cacheFile).use { out ->
        if (!bmp.compress(Bitmap.CompressFormat.PNG, 100, out)) {
          throw IllegalStateException("PNG 编码失败")
        }
        out.flush()
      }

      var contentUriStr = ""
      if (saveToGallery) {
        contentUriStr = writeToGallery(cacheFile, filename)
      }

      putString("fileUri", Uri.fromFile(cacheFile).toString())
      putString("contentUri", contentUriStr)
      putString("filename", filename)
      putInt("width", bmp.width)
      putInt("height", bmp.height)
    }

  private fun writeToGallery(sourceFile: File, filename: String): String {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, filename)
        put(MediaStore.MediaColumns.MIME_TYPE, "image/png")
        put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/牙牙消息")
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      }
      val resolver = reactApplicationContext.contentResolver
      val dest = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
        ?: throw IllegalStateException("无法创建系统相册图片")
      try {
        resolver.openOutputStream(dest, "w")?.use { output ->
          sourceFile.inputStream().use { it.copyTo(output) }
        } ?: throw IllegalStateException("无法写入系统相册图片")
        val ready = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
        resolver.update(dest, ready, null, null)
        return dest.toString()
      } catch (t: Throwable) {
        try {
          resolver.delete(dest, null, null)
        } catch (_: Throwable) {}
        throw t
      }
    } else {
      @Suppress("DEPRECATION")
      val picturesDir =
        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES)
      val outDir = File(picturesDir, "牙牙消息")
      if (!outDir.exists()) outDir.mkdirs()
      val destFile = File(outDir, filename)
      sourceFile.inputStream().use { input ->
        FileOutputStream(destFile).use { output -> input.copyTo(output) }
      }
      MediaScannerConnection.scanFile(
        reactApplicationContext,
        arrayOf(destFile.absolutePath),
        arrayOf("image/png"),
        null,
      )
      return Uri.fromFile(destFile).toString()
    }
  }

  private fun pruneOldCacheSnapshots(dir: File) {
    val files = dir.listFiles()?.filter { it.isFile }?.sortedByDescending { it.lastModified() }
      ?: return
    if (files.size <= 12) return
    for (i in 12 until files.size) {
      try {
        files[i].delete()
      } catch (_: Throwable) {}
    }
  }

  companion object {
    private const val MAX_EDGE_PX = 2160

    fun clampDimensions(width: Int, height: Int, maxEdge: Int): Pair<Int, Int> {
      if (width <= 0 || height <= 0) return 0 to 0
      val longest = max(width, height)
      if (longest <= maxEdge) return width to height
      val ratio = maxEdge.toDouble() / longest.toDouble()
      val outW = max(1, (width * ratio).roundToInt())
      val outH = max(1, (height * ratio).roundToInt())
      return outW to outH
    }

    fun sanitizeHint(raw: String?): String {
      val cleaned = raw.orEmpty()
        .replace(Regex("[\\\\/:*?\"<>|\\s]+"), "_")
        .trim('_')
        .take(36)
      return if (cleaned.isNotEmpty()) cleaned else "yaya_shot"
    }
  }
}

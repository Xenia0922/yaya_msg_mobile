package com.yk1z.yayamsg

import android.Manifest
import android.content.ContentValues
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Matrix
import android.media.MediaMetadataRetriever
import android.media.MediaScannerConnection
import android.media.ThumbnailUtils
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.HandlerThread
import android.provider.MediaStore
import android.util.Size
import android.view.PixelCopy
import android.view.SurfaceView
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.uimanager.UIManagerHelper
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * 纯净视频截图 + 视图快照导出模块。
 * - 视频截图直接抓取 TextureView 解码层或 SurfaceView（PixelCopy）视频层，不含弹幕、控制栏与黑边。
 * - 视图快照用于翻牌隐私打码分享图等 View -> PNG 导出。
 */
class VideoSnapshotModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "VideoSnapshot"

  private class InflightLock {
    var refs: Int = 0
  }

  private class SnapshotCaptureState {
    @Volatile var bitmap: Bitmap? = null
    @Volatile var error: String? = null
    val timedOut = AtomicBoolean(false)
    val latch = CountDownLatch(1)
  }

  private fun publishCapturedBitmap(state: SnapshotCaptureState, bmp: Bitmap) {
    var shouldRecycle = false
    synchronized(state) {
      if (state.timedOut.get()) {
        shouldRecycle = true
      } else {
        state.bitmap = bmp
      }
    }
    if (shouldRecycle) {
      try {
        bmp.recycle()
      } catch (_: Throwable) {}
    }
  }

  private fun markTimedOutAndDrainBitmap(state: SnapshotCaptureState) {
    var lateBitmap: Bitmap? = null
    synchronized(state) {
      state.timedOut.set(true)
      lateBitmap = state.bitmap
      state.bitmap = null
    }
    if (lateBitmap != null) {
      try {
        lateBitmap?.recycle()
      } catch (_: Throwable) {}
    }
  }

  @ReactMethod
  fun captureVideoFrame(viewTag: Int, filenameHint: String?, promise: Promise) {
    val state = SnapshotCaptureState()

    UiThreadUtil.runOnUiThread {
      var asyncInFlight = false
      try {
        val targetView = resolveReactView(viewTag)
        val target = resolveCaptureTarget(targetView)
        if (target == null) {
          state.error = "未找到可用的视频画面（请确认正在播放视频画面）"
          return@runOnUiThread
        }
        when (target) {
          is CaptureTarget.Texture -> {
            val (rawOutW, rawOutH) = clampDimensions(target.rawWidth, target.rawHeight, MAX_EDGE_PX)
            if (rawOutW <= 0 || rawOutH <= 0) {
              state.error = "视频尺寸无效"
              return@runOnUiThread
            }
            val rawBmp = target.textureView.getBitmap(rawOutW, rawOutH)
            if (rawBmp == null) {
              state.error = "当前视频帧暂不可捕获，请稍后重试"
              return@runOnUiThread
            }
            val matrix = buildVideoSnapshotMatrix(target.textureView, targetView, target.unappliedRotation)
            val finalBmp = applySnapshotMatrix(rawBmp, matrix)
            publishCapturedBitmap(state, finalBmp)
          }
          is CaptureTarget.Surface -> {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
              state.error = "当前系统版本不支持 SurfaceView 纯净截图"
              return@runOnUiThread
            }
            val (rawOutW, rawOutH) = clampDimensions(target.rawWidth, target.rawHeight, MAX_EDGE_PX)
            if (rawOutW <= 0 || rawOutH <= 0) {
              state.error = "视频尺寸无效"
              return@runOnUiThread
            }
            val matrix = buildVideoSnapshotMatrix(target.surfaceView, targetView, 0)
            val rawBmp = Bitmap.createBitmap(rawOutW, rawOutH, Bitmap.Config.ARGB_8888)
            val copyHandler = getPixelCopyHandler()
            try {
              asyncInFlight = true
              PixelCopy.request(
                target.surfaceView,
                rawBmp,
                { copyResult ->
                  try {
                    if (copyResult == PixelCopy.SUCCESS) {
                      val finalBmp = applySnapshotMatrix(rawBmp, matrix)
                      publishCapturedBitmap(state, finalBmp)
                    } else {
                      try { rawBmp.recycle() } catch (_: Throwable) {}
                      state.error = "当前视频帧暂不可捕获（PixelCopy=$copyResult），请稍后重试"
                    }
                  } catch (t: Throwable) {
                    try { rawBmp.recycle() } catch (_: Throwable) {}
                    state.error = t.message ?: "视频截图失败"
                  } finally {
                    state.latch.countDown()
                  }
                },
                copyHandler,
              )
            } catch (t: Throwable) {
              asyncInFlight = false
              try { rawBmp.recycle() } catch (_: Throwable) {}
              throw t
            }
          }
        }
      } catch (t: Throwable) {
        state.error = t.message ?: "视频截图失败"
      } finally {
        if (!asyncInFlight) {
          state.latch.countDown()
        }
      }
    }

    Thread {
      var bmpToRecycle: Bitmap? = null
      try {
        if (!state.latch.await(3, TimeUnit.SECONDS)) {
          markTimedOutAndDrainBitmap(state)
          promise.reject("SNAPSHOT_TIMEOUT", "获取视频画面超时")
          return@Thread
        }
        val bmp = synchronized(state) {
          val b = state.bitmap
          state.bitmap = null
          b
        }
        if (bmp == null) {
          promise.reject("SNAPSHOT_UNAVAILABLE", state.error ?: "视频截图不可用")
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
    val state = SnapshotCaptureState()

    UiThreadUtil.runOnUiThread {
      try {
        val view = resolveReactView(viewTag)
        if (view == null || view.width <= 0 || view.height <= 0) {
          state.error = "目标卡片尚未渲染完成，请稍后重试"
          return@runOnUiThread
        }
        val rawW = view.width
        val rawH = view.height
        val (outW, outH) = clampDimensions(rawW, rawH, MAX_EDGE_PX)
        val scale = outW.toFloat() / rawW.toFloat()
        val bmp = Bitmap.createBitmap(outW, outH, Bitmap.Config.ARGB_8888)
        try {
          val canvas = Canvas(bmp)
          if (scale != 1f) {
            canvas.scale(scale, scale)
          }
          view.draw(canvas)
        } catch (t: Throwable) {
          try { bmp.recycle() } catch (_: Throwable) {}
          throw t
        }
        publishCapturedBitmap(state, bmp)
      } catch (t: Throwable) {
        state.error = t.message ?: "生成图片失败"
      } finally {
        state.latch.countDown()
      }
    }

    Thread {
      var bmpToRecycle: Bitmap? = null
      try {
        if (!state.latch.await(3, TimeUnit.SECONDS)) {
          markTimedOutAndDrainBitmap(state)
          promise.reject("VIEW_SNAPSHOT_TIMEOUT", "生成卡片图片超时")
          return@Thread
        }
        val bmp = synchronized(state) {
          val b = state.bitmap
          state.bitmap = null
          b
        }
        if (bmp == null) {
          promise.reject("VIEW_SNAPSHOT_UNAVAILABLE", state.error ?: "无法生成卡片图片")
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

  private fun applySnapshotMatrix(rawBmp: Bitmap, matrix: Matrix): Bitmap {
    if (matrix.isIdentity) return rawBmp
    return try {
      val transformed = Bitmap.createBitmap(
        rawBmp,
        0,
        0,
        rawBmp.width,
        rawBmp.height,
        matrix,
        true,
      )
      if (transformed !== rawBmp) {
        rawBmp.recycle()
      }
      transformed
    } catch (t: Throwable) {
      try { rawBmp.recycle() } catch (_: Throwable) {}
      throw t
    }
  }

  private sealed class CaptureTarget {
    data class Texture(
      val textureView: TextureView,
      val rawWidth: Int,
      val rawHeight: Int,
      val unappliedRotation: Int,
    ) : CaptureTarget()

    data class Surface(
      val surfaceView: SurfaceView,
      val rawWidth: Int,
      val rawHeight: Int,
    ) : CaptureTarget()
  }

  private fun resolveCaptureTarget(root: View?): CaptureTarget? {
    if (root != null) {
      resolveCaptureTargetInTree(root)?.let { return it }
    }

    val activeLive = LiveExoView.getActiveInstance()
    if (activeLive != null && !activeLive.isAudioOnlyMode) {
      val tv = activeLive.textureView
      if (tv != null && tv.isAvailable && tv.visibility == View.VISIBLE && tv.width > 0 && tv.height > 0) {
        val (rawW, rawH) = computeRawLiveDimensions(activeLive, tv)
        return CaptureTarget.Texture(tv, rawW, rawH, normalizeDegrees(activeLive.videoUnappliedRotation))
      }
    }

    val decor = reactApplicationContext.currentActivity?.window?.decorView
    if (decor != null && decor !== root) {
      resolveCaptureTargetInTree(decor)?.let { return it }
    }
    return null
  }

  private fun resolveCaptureTargetInTree(root: View): CaptureTarget? {
    val liveExo = findLiveExoView(root)
    if (liveExo != null && !liveExo.isAudioOnlyMode) {
      val tv = liveExo.textureView
      if (tv != null && tv.isAvailable && tv.visibility == View.VISIBLE && tv.width > 0 && tv.height > 0) {
        val (rawW, rawH) = computeRawLiveDimensions(liveExo, tv)
        return CaptureTarget.Texture(tv, rawW, rawH, normalizeDegrees(liveExo.videoUnappliedRotation))
      }
    }

    val playerView = findActivePlayerView(root)
    if (playerView != null) {
      resolvePlayerViewTarget(playerView)?.let { return it }
    }

    val foundTv = findAvailableTextureView(root)
    if (foundTv != null) {
      return CaptureTarget.Texture(foundTv, foundTv.width, foundTv.height, 0)
    }

    val foundSv = findAvailableSurfaceView(root)
    if (foundSv != null) {
      return CaptureTarget.Surface(foundSv, foundSv.width, foundSv.height)
    }
    return null
  }

  private data class PlayerVideoMeta(
    val width: Int,
    val height: Int,
    val unappliedRotation: Int,
    val pixelWidthHeightRatio: Float,
  )

  private fun isMedia3PlayerView(view: View): Boolean {
    var cls: Class<*>? = view.javaClass
    while (cls != null && cls != View::class.java && cls != Object::class.java) {
      if (cls.name == "androidx.media3.ui.PlayerView") return true
      cls = cls.superclass
    }
    return false
  }

  private fun getPlayerViewVideoSurface(playerView: View): View? {
    return try {
      playerView.javaClass.getMethod("getVideoSurfaceView").invoke(playerView) as? View
    } catch (_: Throwable) {
      null
    }
  }

  private fun getPlayerViewVideoMeta(playerView: View): PlayerVideoMeta {
    return try {
      val player = playerView.javaClass.getMethod("getPlayer").invoke(playerView)
        ?: return PlayerVideoMeta(0, 0, 0, 1f)
      // ExoPlayerImpl 是包私有类，直接对 player.javaClass 反射 getVideoSize 会抛 IllegalAccessException；
      // 通过公开接口 androidx.media3.common.Player 直读 videoSize。
      val mediaPlayer = player as? androidx.media3.common.Player
      if (mediaPlayer != null) {
        val size = mediaPlayer.videoSize
        return PlayerVideoMeta(
          size.width,
          size.height,
          normalizeDegrees(size.unappliedRotationDegrees),
          size.pixelWidthHeightRatio,
        )
      }
      val method = androidx.media3.common.Player::class.java.getMethod("getVideoSize")
      val size = method.invoke(player) ?: return PlayerVideoMeta(0, 0, 0, 1f)
      val cls = size.javaClass
      val w = (cls.getField("width").get(size) as? Number)?.toInt() ?: 0
      val h = (cls.getField("height").get(size) as? Number)?.toInt() ?: 0
      val rot = (cls.getField("unappliedRotationDegrees").get(size) as? Number)?.toInt() ?: 0
      val par = (cls.getField("pixelWidthHeightRatio").get(size) as? Number)?.toFloat() ?: 1f
      PlayerVideoMeta(w, h, normalizeDegrees(rot), par)
    } catch (_: Throwable) {
      PlayerVideoMeta(0, 0, 0, 1f)
    }
  }

  private fun resolvePlayerViewTarget(playerView: View): CaptureTarget? {
    val surface = getPlayerViewVideoSurface(playerView)
    val meta = getPlayerViewVideoMeta(playerView)

    if (surface is TextureView) {
      if (surface.isAvailable && surface.visibility == View.VISIBLE && surface.width > 0 && surface.height > 0) {
        val (w, h) = if (meta.width > 0 && meta.height > 0) meta.width to meta.height else surface.width to surface.height
        return CaptureTarget.Texture(surface, w, h, meta.unappliedRotation)
      }
    } else if (surface is SurfaceView) {
      if (isSurfaceViewReady(surface)) {
        val (w, h) = resolveSurfaceCaptureDimensions(
          videoWidth = meta.width,
          videoHeight = meta.height,
          unappliedRotation = meta.unappliedRotation,
          pixelWidthHeightRatio = meta.pixelWidthHeightRatio,
          viewWidth = surface.width,
          viewHeight = surface.height,
        )
        return CaptureTarget.Surface(surface, w, h)
      }
    }
    return null
  }

  private fun isSurfaceViewReady(sv: SurfaceView): Boolean {
    if (
      !sv.isAttachedToWindow ||
      sv.windowVisibility != View.VISIBLE ||
      sv.visibility != View.VISIBLE ||
      sv.width <= 0 ||
      sv.height <= 0
    ) {
      return false
    }
    val valid = try {
      sv.holder?.surface?.isValid == true
    } catch (_: Throwable) {
      false
    }
    return valid
  }

  private fun computeRawLiveDimensions(liveExo: LiveExoView, tv: TextureView): Pair<Int, Int> {
    val vw = liveExo.videoWidth
    val vh = liveExo.videoHeight
    if (vw > 0 && vh > 0) {
      return vw to vh
    }
    return tv.width to tv.height
  }

  private fun normalizeDegrees(deg: Int): Int = ((deg % 360) + 360) % 360

  private fun collectViewChain(targetChild: View, targetView: View?): List<View> {
    if (targetView != null) {
      val chain = ArrayList<View>()
      var cur: View? = targetChild
      while (cur != null) {
        chain.add(cur)
        if (cur === targetView) return chain
        cur = cur.parent as? View
      }
    }
    val fallbackChain = ArrayList<View>()
    var cur: View? = targetChild
    var hops = 0
    while (cur != null && cur.id != android.R.id.content && hops < 32) {
      fallbackChain.add(cur)
      cur = cur.parent as? View
      hops++
    }
    return fallbackChain
  }

  private fun buildVideoSnapshotMatrix(
    targetChild: View,
    targetView: View?,
    unappliedRotation: Int,
  ): Matrix {
    val matrix = Matrix()
    if (unappliedRotation != 0) {
      matrix.postRotate(unappliedRotation.toFloat())
    }
    val chain = collectViewChain(targetChild, targetView)
    for (v in chain) {
      val sx = if (v.scaleX < 0f) -1f else 1f
      val sy = if (v.scaleY < 0f) -1f else 1f
      if (sx != 1f || sy != 1f) {
        matrix.postScale(sx, sy)
      }
      val rot = normalizeDegrees(v.rotation.roundToInt())
      if (rot != 0) {
        matrix.postRotate(rot.toFloat())
      }
    }
    return matrix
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

  private fun findActivePlayerView(view: View): View? {
    if (isMedia3PlayerView(view) && view.visibility == View.VISIBLE && view.width > 0 && view.height > 0) {
      val sv = getPlayerViewVideoSurface(view)
      if (
        (sv is SurfaceView && isSurfaceViewReady(sv)) ||
        (sv is TextureView && sv.isAvailable && sv.visibility == View.VISIBLE && sv.width > 0 && sv.height > 0)
      ) {
        return view
      }
    }
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) {
        val hit = findActivePlayerView(view.getChildAt(i))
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

  private fun findAvailableSurfaceView(view: View): SurfaceView? {
    if (view is SurfaceView) {
      return if (isSurfaceViewReady(view)) view else null
    }
    if (view is ViewGroup) {
      var best: SurfaceView? = null
      var bestArea = 0L
      for (i in 0 until view.childCount) {
        val hit = findAvailableSurfaceView(view.getChildAt(i)) ?: continue
        val area = hit.width.toLong() * hit.height.toLong()
        if (area > bestArea) {
          best = hit
          bestArea = area
        }
      }
      return best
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
      val hasLegacyWritePermission =
        ContextCompat.checkSelfPermission(
          reactApplicationContext,
          Manifest.permission.WRITE_EXTERNAL_STORAGE,
        ) == PackageManager.PERMISSION_GRANTED
      val picturesDir = if (hasLegacyWritePermission) {
        @Suppress("DEPRECATION")
        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES)
      } else {
        reactApplicationContext.getExternalFilesDir(Environment.DIRECTORY_PICTURES)
          ?: File(reactApplicationContext.filesDir, Environment.DIRECTORY_PICTURES)
      }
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

  @ReactMethod
  fun extractVideoThumbnail(videoUrl: String?, promise: Promise) {
    val url = videoUrl?.trim().orEmpty()
    if (
      url.isEmpty() ||
      (!url.startsWith("http://") &&
        !url.startsWith("https://") &&
        !url.startsWith("file://") &&
        !url.startsWith("content://"))
    ) {
      promise.resolve(null)
      return
    }
    THUMB_EXECUTOR.execute {
      try {
        val baseDir = reactApplicationContext.noBackupFilesDir ?: reactApplicationContext.filesDir
        val cacheDir = File(baseDir, VIDEO_THUMB_DIR)
        if (!cacheDir.exists()) cacheDir.mkdirs()
        val cacheFile = File(cacheDir, "${sha256Hex(url)}.jpg")
        if (cacheFile.isFile && cacheFile.length() > 0L) {
          cacheFile.setLastModified(System.currentTimeMillis())
          val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
          BitmapFactory.decodeFile(cacheFile.absolutePath, bounds)
          val map = Arguments.createMap().apply {
            putString("uri", Uri.fromFile(cacheFile).toString())
            putInt("width", max(0, bounds.outWidth))
            putInt("height", max(0, bounds.outHeight))
          }
          promise.resolve(map)
          return@execute
        }

        val lock = INFLIGHT_LOCKS.compute(url) { _, existing ->
          (existing ?: InflightLock()).apply { refs += 1 }
        }!!
        try {
          synchronized(lock) {
            if (cacheFile.isFile && cacheFile.length() > 0L) {
              val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
              BitmapFactory.decodeFile(cacheFile.absolutePath, bounds)
              val map = Arguments.createMap().apply {
                putString("uri", Uri.fromFile(cacheFile).toString())
                putInt("width", max(0, bounds.outWidth))
                putInt("height", max(0, bounds.outHeight))
              }
              promise.resolve(map)
              return@synchronized
            }

            var bmp: Bitmap? = tryExtractNosVframe(url)
            if (bmp == null) {
              bmp = extractFrameDirect(url)
            }
            if (bmp == null && (url.startsWith("http://") || url.startsWith("https://"))) {
              bmp = extractFrameViaTempDownload(url, cacheDir, sha256Hex(url))
            }

            val raw = bmp
            if (raw == null || raw.width <= 0 || raw.height <= 0) {
              promise.resolve(null)
              return@synchronized
            }
            val (tw, th) = clampDimensions(raw.width, raw.height, VIDEO_THUMB_MAX_EDGE)
            val finalBmp = if (tw != raw.width || th != raw.height) {
              Bitmap.createScaledBitmap(raw, tw, th, true).also {
                if (it !== raw) raw.recycle()
              }
            } else {
              raw
            }
            val outW = finalBmp.width
            val outH = finalBmp.height
            val tmpFile = File(cacheDir, "${cacheFile.name}.tmp")
            try {
              FileOutputStream(tmpFile).use { out ->
                finalBmp.compress(Bitmap.CompressFormat.JPEG, 82, out)
                out.flush()
              }
              if (cacheFile.exists()) cacheFile.delete()
              if (!tmpFile.renameTo(cacheFile)) {
                tmpFile.copyTo(cacheFile, overwrite = true)
                tmpFile.delete()
              }
            } finally {
              try {
                finalBmp.recycle()
              } catch (_: Throwable) {}
            }
            pruneVideoThumbs(cacheDir)
            val map = Arguments.createMap().apply {
              putString("uri", Uri.fromFile(cacheFile).toString())
              putInt("width", outW)
              putInt("height", outH)
            }
            promise.resolve(map)
          }
        } finally {
          INFLIGHT_LOCKS.compute(url) { _, existing ->
            if (existing == null) null
            else if (existing.refs <= 1) null
            else {
              existing.refs -= 1
              existing
            }
          }
        }
      } catch (_: Throwable) {
        promise.resolve(null)
      }
    }
  }

  private fun needsPocketReferer(url: String): Boolean {
    return try {
      val host = Uri.parse(url).host?.lowercase(Locale.ROOT) ?: return false
      host == "48.cn" || host.endsWith(".48.cn") || host == "snh48.com" || host.endsWith(".snh48.com")
    } catch (_: Throwable) {
      false
    }
  }

  private fun isNosVideoHost(url: String): Boolean {
    return try {
      val host = Uri.parse(url).host?.lowercase(Locale.ROOT) ?: return false
      host.endsWith(".yunxinsvr.com") ||
        host.endsWith(".netease.im") ||
        host.endsWith(".netease.com") ||
        host.endsWith(".127.net") ||
        host.endsWith(".163yun.com")
    } catch (_: Throwable) {
      false
    }
  }

  private fun tryExtractNosVframe(urlStr: String): Bitmap? {
    if (!urlStr.startsWith("http://") && !urlStr.startsWith("https://")) return null
    if (!isNosVideoHost(urlStr) || urlStr.contains("?")) return null
    var conn: HttpURLConnection? = null
    return try {
      val vframeUrl = "$urlStr?vframe&offset=0&resize=${VIDEO_THUMB_MAX_EDGE}x0"
      conn = (URL(vframeUrl).openConnection() as HttpURLConnection).apply {
        connectTimeout = 3_500
        readTimeout = 4_000
        instanceFollowRedirects = true
        setRequestProperty("User-Agent", POCKET_UA)
      }
      val code = conn.responseCode
      if (code !in 200..299) return null
      val ct = conn.contentType?.lowercase(Locale.ROOT).orEmpty()
      if (!ct.startsWith("image/")) return null
      val contentLen = conn.contentLengthLong
      if (contentLen > MAX_NOS_VFRAME_BYTES) return null
      val bytes = conn.inputStream.use { input ->
        val out = ByteArrayOutputStream()
        val buf = ByteArray(16 * 1024)
        var total = 0
        while (true) {
          val n = input.read(buf)
          if (n <= 0) break
          total += n
          if (total > MAX_NOS_VFRAME_BYTES) return@use null
          out.write(buf, 0, n)
        }
        if (total == 0) null else out.toByteArray()
      } ?: return null
      val boundsOpts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, boundsOpts)
      if (boundsOpts.outWidth <= 0 || boundsOpts.outHeight <= 0) return null
      var sampleSize = 1
      val maxDim = max(boundsOpts.outWidth, boundsOpts.outHeight)
      while (maxDim / sampleSize > NOS_VFRAME_MAX_DIM * 2) {
        sampleSize *= 2
      }
      val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts)
        ?.takeIf { it.width > 0 && it.height > 0 }
    } catch (_: Throwable) {
      null
    } finally {
      try {
        conn?.disconnect()
      } catch (_: Throwable) {}
    }
  }

  private fun decodeFirstAvailableFrame(retriever: MediaMetadataRetriever): Bitmap? {
    val scaled = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      try {
        retriever.getScaledFrameAtTime(
          0L,
          MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
          VIDEO_THUMB_MAX_EDGE,
          VIDEO_THUMB_MAX_EDGE,
        )
      } catch (_: Throwable) {
        null
      }
    } else {
      null
    }
    if (scaled != null && scaled.width > 0 && scaled.height > 0) return scaled
    return try {
      retriever.getFrameAtTime(0L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
        ?: retriever.getFrameAtTime(-1L)
        ?: retriever.getFrameAtTime(100_000L, MediaMetadataRetriever.OPTION_CLOSEST)
        ?: retriever.getFrameAtTime(0L, MediaMetadataRetriever.OPTION_CLOSEST)
    } catch (_: Throwable) {
      try {
        retriever.getFrameAtTime(-1L)
      } catch (_: Throwable) {
        null
      }
    }
  }

  private fun extractFrameDirect(url: String): Bitmap? {
    val retriever = MediaMetadataRetriever()
    return try {
      when {
        url.startsWith("file://") -> {
          val path = Uri.parse(url).path
          if (path.isNullOrEmpty()) return null
          retriever.setDataSource(path)
        }
        url.startsWith("content://") -> {
          retriever.setDataSource(reactApplicationContext, Uri.parse(url))
        }
        else -> {
          val headers = HashMap<String, String>().apply {
            put("User-Agent", POCKET_UA)
            if (needsPocketReferer(url)) {
              put("Referer", "https://h5.48.cn/")
            }
          }
          retriever.setDataSource(url, headers)
        }
      }
      decodeFirstAvailableFrame(retriever)
    } catch (_: Throwable) {
      null
    } finally {
      try {
        retriever.release()
      } catch (_: Throwable) {}
    }
  }

  private fun downloadTempVideo(urlStr: String, destFile: File, sendReferer: Boolean): Int {
    var currentUrl = urlStr
    var conn: HttpURLConnection? = null
    try {
      for (hop in 0 until 5) {
        val c = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
          connectTimeout = 10_000
          readTimeout = 15_000
          instanceFollowRedirects = false
          setRequestProperty("User-Agent", POCKET_UA)
          if (sendReferer) {
            setRequestProperty("Referer", "https://h5.48.cn/")
          }
        }
        val code = c.responseCode
        if (code in 300..399) {
          val loc = c.getHeaderField("Location")
          c.disconnect()
          if (loc.isNullOrBlank()) return code
          currentUrl = URL(URL(currentUrl), loc).toString()
          continue
        }
        if (code !in 200..299) {
          c.disconnect()
          return code
        }
        conn = c
        break
      }
      val activeConn = conn ?: return -1
      var total = 0L
      activeConn.inputStream.use { input ->
        FileOutputStream(destFile).use { out ->
          val buf = ByteArray(16 * 1024)
          while (total < MAX_FALLBACK_DOWNLOAD_BYTES) {
            val n = input.read(buf)
            if (n <= 0) break
            out.write(buf, 0, n)
            total += n
          }
          out.flush()
        }
      }
      return if (total >= 1024L) 200 else -1
    } catch (_: Throwable) {
      return -1
    } finally {
      try {
        conn?.disconnect()
      } catch (_: Throwable) {}
    }
  }

  private fun extractFrameViaTempDownload(urlStr: String, cacheDir: File, hash: String): Bitmap? {
    val tmpVideo = File(cacheDir, "tmp_${hash}.mp4")
    try {
      val initialRef = needsPocketReferer(urlStr)
      var status = downloadTempVideo(urlStr, tmpVideo, initialRef)
      if (status == 401 || status == 403) {
        if (tmpVideo.exists()) tmpVideo.delete()
        status = downloadTempVideo(urlStr, tmpVideo, !initialRef)
      }
      if (status !in 200..299 || !tmpVideo.isFile || tmpVideo.length() < 1024L) {
        return null
      }

      val retriever = MediaMetadataRetriever()
      val fromRetriever = try {
        retriever.setDataSource(tmpVideo.absolutePath)
        decodeFirstAvailableFrame(retriever)
      } catch (_: Throwable) {
        null
      } finally {
        try {
          retriever.release()
        } catch (_: Throwable) {}
      }
      if (fromRetriever != null && fromRetriever.width > 0 && fromRetriever.height > 0) {
        return fromRetriever
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        return try {
          ThumbnailUtils.createVideoThumbnail(
            tmpVideo,
            Size(VIDEO_THUMB_MAX_EDGE, VIDEO_THUMB_MAX_EDGE),
            null,
          )?.takeIf { it.width > 0 && it.height > 0 }
        } catch (_: Throwable) {
          null
        }
      }
      return null
    } catch (_: Throwable) {
      return null
    } finally {
      try {
        if (tmpVideo.exists()) tmpVideo.delete()
      } catch (_: Throwable) {}
    }
  }

  private fun pruneVideoThumbs(dir: File) {
    val files = dir.listFiles()?.filter { it.isFile && it.name.endsWith(".jpg") } ?: return
    if (files.size <= VIDEO_THUMB_MAX_FILES) return
    val sorted = files.sortedBy { it.lastModified() }
    val excess = sorted.size - VIDEO_THUMB_MAX_FILES
    for (i in 0 until excess) {
      try {
        sorted[i].delete()
      } catch (_: Throwable) {}
    }
  }

  private fun sha256Hex(input: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
    val sb = StringBuilder(digest.size * 2)
    for (b in digest) {
      sb.append(String.format(Locale.ROOT, "%02x", b))
    }
    return sb.toString()
  }

  companion object {
    private const val POCKET_UA = "PocketFans201807/7.1.45 (iPhone; iOS 17.5; Scale/3.00)"
    private const val MAX_EDGE_PX = 2160
    private const val VIDEO_THUMB_DIR = "yaya_video_thumbs"
    private const val VIDEO_THUMB_MAX_EDGE = 480
    private const val NOS_VFRAME_MAX_DIM = 640
    private const val MAX_NOS_VFRAME_BYTES = 8 * 1024 * 1024
    private const val VIDEO_THUMB_MAX_FILES = 200
    private const val MAX_FALLBACK_DOWNLOAD_BYTES = 24L * 1024L * 1024L
    private val THUMB_EXECUTOR = Executors.newFixedThreadPool(3)
    private val INFLIGHT_LOCKS = ConcurrentHashMap<String, InflightLock>()

    fun clampDimensions(width: Int, height: Int, maxEdge: Int): Pair<Int, Int> {
      if (width <= 0 || height <= 0) return 0 to 0
      val longest = max(width, height)
      if (longest <= maxEdge) return width to height
      val ratio = maxEdge.toDouble() / longest.toDouble()
      val outW = max(1, (width * ratio).roundToInt())
      val outH = max(1, (height * ratio).roundToInt())
      return outW to outH
    }

    /**
     * 计算 SurfaceView PixelCopy 的目标宽高：
     * - 优先使用视频真实视觉分辨率（考虑 pixelWidthHeightRatio 与 90/270° unappliedRotationDegrees），
     *   以保留源片清晰度而非受限于屏幕布局尺寸；
     * - 若视频分辨率与 SurfaceView 当前布局宽高比偏差超过 18%（例如异常元数据或流切换瞬态），
     *   则回退使用 SurfaceView 布局宽高，避免 PixelCopy 拉伸变形。
     */
    internal fun resolveSurfaceCaptureDimensions(
      videoWidth: Int,
      videoHeight: Int,
      unappliedRotation: Int,
      pixelWidthHeightRatio: Float,
      viewWidth: Int,
      viewHeight: Int,
    ): Pair<Int, Int> {
      if (videoWidth <= 0 || videoHeight <= 0) {
        return viewWidth.coerceAtLeast(0) to viewHeight.coerceAtLeast(0)
      }
      val par = if (pixelWidthHeightRatio.isFinite() && pixelWidthHeightRatio > 0f) {
        pixelWidthHeightRatio.toDouble()
      } else {
        1.0
      }
      val scaledW = max(1, (videoWidth * par).roundToInt())
      val scaledH = max(1, videoHeight)
      val deg = ((unappliedRotation % 360) + 360) % 360
      val visW = if (deg == 90 || deg == 270) scaledH else scaledW
      val visH = if (deg == 90 || deg == 270) scaledW else scaledH

      if (viewWidth > 0 && viewHeight > 0) {
        val videoAspect = visW.toDouble() / visH.toDouble()
        val viewAspect = viewWidth.toDouble() / viewHeight.toDouble()
        val relDiff = kotlin.math.abs(videoAspect - viewAspect) / max(videoAspect, viewAspect)
        if (relDiff > 0.18) {
          return viewWidth to viewHeight
        }
      }
      return visW to visH
    }

    @Volatile
    private var sharedPixelCopyHandler: Handler? = null

    private fun getPixelCopyHandler(): Handler {
      sharedPixelCopyHandler?.let { return it }
      synchronized(this) {
        sharedPixelCopyHandler?.let { return it }
        val thread = HandlerThread("yaya-video-snapshot-copy").apply { start() }
        val handler = Handler(thread.looper)
        sharedPixelCopyHandler = handler
        return handler
      }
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

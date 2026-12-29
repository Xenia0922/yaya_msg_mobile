package com.yk1z.yayamsg

import android.app.Activity
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.ViewGroup
import android.widget.FrameLayout
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.ArrayDeque
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.ZipInputStream
import org.libpag.PAGView

class PocketGiftEffectModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

  private val io = Executors.newSingleThreadExecutor()

  private data class Effect(val key: String, val zipUrl: String, val zipMd5: String)

  private val queue = ArrayDeque<Effect>()
  private val recentKeys = LinkedHashMap<String, Long>()
  private var playing = false
  private var invalidated = false
  private var generation = 0L
  private var activeStop: (() -> Unit)? = null

  override fun getName(): String = NAME

  @ReactMethod
  fun playEffect(options: ReadableMap, promise: Promise) {
    try {
      val zipPath = options.getString("zipPath") ?: ""
      val rawMd5 = (options.getString("zipMd5") ?: "").trim().lowercase()
      val zipMd5 = if (SAFE_MD5_RE.matches(rawMd5)) rawMd5 else ""
      if (zipPath.isEmpty()) {
        promise.resolve(false)
        return
      }
      val url = if (zipPath.startsWith("http")) zipPath else HOST + zipPath
      val key = zipMd5.ifEmpty { sha256Hex(url) }
      synchronized(this) {
        if (invalidated) {
          promise.resolve(false)
          return
        }
        val now = System.currentTimeMillis()
        if (recentKeys.entries.any { it.key == key && now - it.value < 30_000L }) {
          promise.resolve(false)
          return
        }
        recentKeys[key] = now
        while (recentKeys.size > 64) {
          val it = recentKeys.entries.iterator()
          if (it.hasNext()) { it.next(); it.remove() } else break
        }
        if (queue.size >= MAX_QUEUE) {
          promise.resolve(false)
          return
        }
        queue.addLast(Effect(key, url, zipMd5))
      }
      drain()
      promise.resolve(true)
    } catch (t: Throwable) {
      promise.reject("E_PLAY", t.message ?: t.javaClass.simpleName)
    }
  }

  @ReactMethod
  fun clearQueue(promise: Promise) {
    val stop = synchronized(this) {
      queue.clear()
      generation += 1
      activeStop
    }
    if (stop != null) Handler(Looper.getMainLooper()).post { stop() }
    promise.resolve(true)
  }

  override fun invalidate() {
    val stop = synchronized(this) {
      invalidated = true
      queue.clear()
      generation += 1
      activeStop
    }
    try {
      io.shutdownNow()
    } catch (_: Throwable) {
    }
    if (stop != null) {
      Handler(Looper.getMainLooper()).post { stop() }
    }
    super.invalidate()
  }

  private fun drain() {
    val next: Effect
    val playGeneration: Long
    synchronized(this) {
      if (invalidated) {
        playing = false
        return
      }
      if (playing) return
      val item = queue.pollFirst() ?: return
      playing = true
      next = item
      playGeneration = generation
    }
    try {
      io.execute {
        val file = try { prepare(next) } catch (_: Throwable) { null }
        val activity = reactApplicationContext.currentActivity
        if (file == null || !file.exists() || file.length() <= 1024 ||
            activity == null || activity.isFinishing || activity.isDestroyed
        ) {
          finish()
          return@execute
        }
        activity.runOnUiThread {
          if (activity.isFinishing || activity.isDestroyed) {
            finish()
            return@runOnUiThread
          }
          if (synchronized(this) { invalidated || generation != playGeneration }) finish()
          else play(activity, file, playGeneration)
        }
      }
    } catch (_: Throwable) {
      finish()
    }
  }

  private fun play(activity: Activity, file: File, playGeneration: Long) {
    if (activity.isFinishing || activity.isDestroyed) { finish(); return }
    val root = activity.window?.decorView as? FrameLayout ?: run { finish(); return }
    val view = PAGView(activity)
    view.setBackgroundColor(Color.TRANSPARENT)

    view.isClickable = false
    view.isFocusable = false
    view.isFocusableInTouchMode = false
    val bottomInset = (activity.resources.displayMetrics.density * BOTTOM_INSET_DP).toInt()
    root.addView(
        view,
        FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
            Gravity.CENTER,
        ).apply { bottomMargin = bottomInset },
    )
    val stopped = AtomicBoolean(false)
    val mainHandler = Handler(Looper.getMainLooper())
    val stop: () -> Unit = {
      if (stopped.compareAndSet(false, true)) {
        synchronized(this) { activeStop = null }
        try {
          if (view.isAttachedToWindow) root.removeView(view)
          view.stop()
        } catch (_: Throwable) {
        }
        finish()
      }
    }
    synchronized(this) { activeStop = stop }
    if (synchronized(this) { generation != playGeneration }) { stop(); return }
    view.addListener(object : PAGView.PAGViewListener {
      override fun onAnimationStart(pagView: PAGView?) {}
      override fun onAnimationEnd(pagView: PAGView?) { mainHandler.post { stop() } }
      override fun onAnimationCancel(pagView: PAGView?) {}
      override fun onAnimationRepeat(pagView: PAGView?) {}
      override fun onAnimationUpdate(pagView: PAGView?) {}
    })
    view.setPath(file.absolutePath)
    view.play()

    root.postDelayed({ if (view.isAttachedToWindow) stop() }, 15_000L)
  }

  private fun finish() {
    synchronized(this) { playing = false }
    drain()
  }

  private fun prepare(effect: Effect): File? {
    val dir = File(reactApplicationContext.cacheDir, "pag_effects")
    if (!dir.exists()) dir.mkdirs()
    val safeKey = if (SAFE_MD5_RE.matches(effect.key)) effect.key else sha256Hex(effect.zipUrl)
    val cached = File(dir, "$safeKey.pag")
    if (cached.exists() && cached.length() > 1024) return cached

    val zipBytes = download(effect.zipUrl) ?: return null
    if (effect.zipMd5.isNotEmpty() && !md5Hex(zipBytes).equals(effect.zipMd5, ignoreCase = true)) return null
    val pagBytes = unzipFirstPag(zipBytes) ?: return null
    val tmp = File(dir, "$safeKey.pag.tmp")
    FileOutputStream(tmp).use { it.write(pagBytes) }
    if (!tmp.renameTo(cached)) {
      tmp.copyTo(cached, overwrite = true)
      tmp.delete()
    }
    return cached
  }

  private fun download(url: String): ByteArray? {
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL(url).openConnection() as HttpURLConnection).apply {
        connectTimeout = 15_000
        readTimeout = 30_000
        instanceFollowRedirects = true
        setRequestProperty("User-Agent", UA)
      }
      if (conn.responseCode !in 200..299) {
        null
      } else {
        conn.inputStream.use { input ->
          val out = ByteArrayOutputStream()
          val buf = ByteArray(8192)
          var total = 0
          while (true) {
            val read = input.read(buf)
            if (read == -1) break
            if (read > 0) {
              total += read
              if (total > MAX_ZIP_BYTES) {
                throw java.io.IOException("Gift zip exceeds MAX_ZIP_BYTES ($MAX_ZIP_BYTES)")
              }
              out.write(buf, 0, read)
            }
          }
          out.toByteArray()
        }
      }
    } catch (_: Throwable) {
      null
    } finally {
      try { conn?.disconnect() } catch (_: Throwable) {}
    }
  }

  private fun unzipFirstPag(zip: ByteArray): ByteArray? {
    ZipInputStream(zip.inputStream()).use { zis ->
      var entry = zis.nextEntry
      while (entry != null) {
        val name = entry.name ?: ""
        if (!entry.isDirectory && name.endsWith(".pag", ignoreCase = true) && !name.startsWith("__MACOSX")) {
          val out = ByteArrayOutputStream()
          val buf = ByteArray(8192)
          var total = 0
          while (true) {
            val read = zis.read(buf)
            if (read == -1) break
            if (read > 0) {
              total += read
              if (total > MAX_PAG_BYTES) return null
              out.write(buf, 0, read)
            }
          }
          return out.toByteArray()
        }
        entry = zis.nextEntry
      }
    }
    return null
  }

  private fun md5Hex(bytes: ByteArray): String =
      MessageDigest.getInstance("MD5").digest(bytes).joinToString("") { "%02x".format(it) }

  private fun sha256Hex(text: String): String =
      MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
          .joinToString("") { "%02x".format(it) }

  companion object {
    const val NAME = "PocketGiftEffect"
    private const val HOST = "https://source.48.cn"
    private const val UA = "PocketFans201807/7.1.43 (Android)"
    private const val MAX_QUEUE = 3
    private const val MAX_ZIP_BYTES = 25 * 1024 * 1024
    private const val MAX_PAG_BYTES = 20 * 1024 * 1024
    private val SAFE_MD5_RE = Regex("^[a-f0-9]{8,64}$")

    private const val BOTTOM_INSET_DP = 96f
  }
}

package com.yk1z.yayamsg

import android.app.ActivityManager
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OfflineFireRedAsrCtcModelConfig
import com.k2fsa.sherpa.onnx.OfflineFunAsrNanoModelConfig
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflinePunctuation
import com.k2fsa.sherpa.onnx.OfflinePunctuationConfig
import com.k2fsa.sherpa.onnx.OfflinePunctuationModelConfig
import com.k2fsa.sherpa.onnx.OfflineQwen3AsrModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import com.k2fsa.sherpa.onnx.OfflineSenseVoiceModelConfig
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineRecognizer
import com.k2fsa.sherpa.onnx.OnlineRecognizerConfig
import com.k2fsa.sherpa.onnx.OnlineZipformer2CtcModelConfig
import com.k2fsa.sherpa.onnx.SileroVadModelConfig
import com.k2fsa.sherpa.onnx.TenVadModelConfig
import com.k2fsa.sherpa.onnx.Vad
import com.k2fsa.sherpa.onnx.VadModelConfig
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max
import kotlin.math.min

/**
 * 本地离线语音转文字插件模块（基于 sherpa-onnx + Android MediaCodec 原生 PCM 解码）。
 * - 支持 Zipformer / SenseVoice / FireRedASR2-CTC / Qwen3-ASR 0.6B 与 CT-Transformer 标点恢复；
 * - 模型作为可按需下载/卸载的扩展包存在 `filesDir/plugins/asr/<modelId>`，不进基础包体；
 * - 长语音自动按静音能量谷切分转写 + 60 秒空闲自动释放识别器内存，兼顾准确率与低 OOM 风险。
 */
class LocalAsrModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "LocalAsr"

  private val client = OkHttpClient.Builder()
    .connectTimeout(20, TimeUnit.SECONDS)
    .readTimeout(300, TimeUnit.SECONDS)
    .build()

  private val asrExecutor = Executors.newSingleThreadExecutor()
  private val idleScheduler = Executors.newSingleThreadScheduledExecutor()

  private val downloadCancelFlag = AtomicBoolean(false)
  @Volatile private var activeDownloadCall: Call? = null
  @Volatile private var activeDownloadModelId: String = ""

  private val recognizerLock = Any()
  private var loadedModelId: String = ""
  private var loadedEngineType: String = ""
  private var loadedHotwordsKey: String = ""
  private var loadedLanguageKey: String = ""
  private var onlineRecognizer: OnlineRecognizer? = null
  private var offlineRecognizer: OfflineRecognizer? = null
  private var offlinePunctuation: OfflinePunctuation? = null
  private var loadedPunctMtime: Long = 0L
  private var vad: Vad? = null
  private var loadedVadType: String = ""
  private var loadedVadPath: String = ""
  private var loadedVadMtime: Long = 0L
  private var loadedVadMaxSpeechSec: Int = 0
  private var idleReleaseFuture: ScheduledFuture<*>? = null

  private fun executeOnIdleScheduler(task: () -> Unit) {
    if (idleScheduler.isShutdown) return
    try {
      idleScheduler.execute(task)
    } catch (_: RejectedExecutionException) {
    }
  }

  private val memoryCallbacks = object : ComponentCallbacks2 {
    override fun onConfigurationChanged(newConfig: Configuration) {}

    override fun onLowMemory() {
      executeOnIdleScheduler {
        synchronized(recognizerLock) {
          releaseRecognizersLocked()
        }
      }
    }

    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) {
      if (level == ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
        executeOnIdleScheduler {
          synchronized(recognizerLock) {
            if (
              onlineRecognizer != null ||
              offlineRecognizer != null ||
              offlinePunctuation != null ||
              vad != null
            ) {
              scheduleIdleReleaseLocked(BACKGROUND_IDLE_RELEASE_SECONDS)
            }
          }
        }
      } else if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) {
        executeOnIdleScheduler {
          synchronized(recognizerLock) {
            releaseRecognizersLocked()
          }
        }
      }
    }
  }

  init {
    try {
      reactApplicationContext.applicationContext?.registerComponentCallbacks(memoryCallbacks)
    } catch (_: Throwable) {}
    asrExecutor.execute {
      try {
        LocalAsrModelFiles.cleanupStaleTmpFiles(tmpRoot())
      } catch (_: Throwable) {}
    }
  }

  private fun pluginsRoot(): File = File(reactApplicationContext.filesDir, "plugins/asr")

  private fun tmpRoot(): File = File(reactApplicationContext.cacheDir, "asr_tmp")

  private fun sanitizeModelId(modelId: String): String {
    val clean = modelId.trim()
    if (!LocalAsrModelFiles.isValidModelId(clean)) {
      throw IllegalArgumentException("无效的模型标识")
    }
    return clean
  }

  private fun folderSize(dir: File): Long {
    if (!dir.exists()) return 0L
    if (dir.isFile) return dir.length()
    var sum = 0L
    dir.listFiles()?.forEach { sum += folderSize(it) }
    return sum
  }

  private fun releaseRecognizersLocked() {
    idleReleaseFuture?.cancel(false)
    idleReleaseFuture = null
    try {
      onlineRecognizer?.release()
    } catch (_: Throwable) {}
    try {
      offlineRecognizer?.release()
    } catch (_: Throwable) {}
    try {
      offlinePunctuation?.release()
    } catch (_: Throwable) {}
    try {
      vad?.release()
    } catch (_: Throwable) {}
    onlineRecognizer = null
    offlineRecognizer = null
    offlinePunctuation = null
    vad = null
    loadedModelId = ""
    loadedEngineType = ""
    loadedHotwordsKey = ""
    loadedLanguageKey = ""
    loadedPunctMtime = 0L
    loadedVadType = ""
    loadedVadPath = ""
    loadedVadMtime = 0L
    loadedVadMaxSpeechSec = 0
  }

  private fun scheduleIdleReleaseLocked(delaySeconds: Long = IDLE_RELEASE_SECONDS) {
    idleReleaseFuture?.cancel(false)
    if (idleScheduler.isShutdown) {
      idleReleaseFuture = null
      return
    }
    idleReleaseFuture = try {
      idleScheduler.schedule({
        synchronized(recognizerLock) {
          releaseRecognizersLocked()
        }
      }, delaySeconds, TimeUnit.SECONDS)
    } catch (_: RejectedExecutionException) {
      null
    }
  }

  private fun computeFileSha256(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    val buf = ByteArray(64 * 1024)
    FileInputStream(file).use { input ->
      while (true) {
        if (downloadCancelFlag.get()) {
          throw IllegalStateException("已取消下载")
        }
        val n = input.read(buf)
        if (n <= 0) break
        digest.update(buf, 0, n)
      }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
  }

  private fun readDeviceTotalRamMb(): Int {
    return try {
      val am = reactApplicationContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
      val mi = ActivityManager.MemoryInfo()
      am?.getMemoryInfo(mi)
      if (mi.totalMem > 0L) (mi.totalMem / (1024L * 1024L)).toInt() else 0
    } catch (_: Throwable) {
      0
    }
  }

  private fun resolveInferenceThreads(engineType: String): Int {
    val cores = Runtime.getRuntime().availableProcessors()
    val totalMb = readDeviceTotalRamMb()
    return when (engineType) {
      "zipformer-ctc" -> min(2, max(1, cores / 2))
      "firered-ctc", "sensevoice" -> if (cores >= 6) 4 else max(1, cores / 2)
      else -> if (totalMb >= 10000 && cores >= 8) {
        min(6, max(4, cores - 2))
      } else {
        max(2, min(4, cores / 2))
      }
    }
  }

  private fun emitProgress(
    modelId: String,
    phase: String,
    bytesRead: Long,
    totalBytes: Long,
    error: String = "",
  ) {
    try {
      val map = Arguments.createMap().apply {
        putString("modelId", modelId)
        putString("phase", phase)
        putDouble("bytesRead", bytesRead.toDouble())
        putDouble("totalBytes", totalBytes.toDouble())
        val progress = if (totalBytes > 0L) min(1.0, bytesRead.toDouble() / totalBytes.toDouble()) else 0.0
        putDouble("progress", progress)
        if (error.isNotEmpty()) putString("error", error)
      }
      reactApplicationContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("AsrPluginProgress", map)
    } catch (_: Throwable) {}
  }

  private fun emitTranscribeProgress(
    audioUrl: String,
    phase: String,
    chunkIndex: Int,
    totalChunks: Int,
    partialText: String,
  ) {
    try {
      val map = Arguments.createMap().apply {
        putString("audioUrl", audioUrl)
        putString("phase", phase)
        putInt("chunkIndex", chunkIndex)
        putInt("totalChunks", totalChunks)
        putString("partialText", partialText)
      }
      reactApplicationContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("AsrTranscribeProgress", map)
    } catch (_: Throwable) {}
  }

  @ReactMethod
  fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) {}

  @ReactMethod
  fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Int) {}

  @ReactMethod
  fun getDeviceAsrProfile(promise: Promise) {
    try {
      val am = reactApplicationContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
      val mi = ActivityManager.MemoryInfo()
      am?.getMemoryInfo(mi)
      val totalMb = if (mi.totalMem > 0L) (mi.totalMem / (1024L * 1024L)).toInt() else 0
      val availMb = if (mi.availMem > 0L) (mi.availMem / (1024L * 1024L)).toInt() else 0
      val cores = Runtime.getRuntime().availableProcessors()
      val recommendedTier = when {
        totalMb >= 11000 && cores >= 6 -> "qwen3-asr-0.6b-int8"
        totalMb >= 7500 && cores >= 6 -> "firered-asr2-ctc-int8"
        totalMb >= 5500 && cores >= 6 -> "sensevoice-int8"
        totalMb >= 4000 -> "zipformer-small"
        else -> "not-recommended"
      }
      val res = Arguments.createMap().apply {
        putInt("totalRamMb", totalMb)
        putInt("availRamMb", availMb)
        putInt("cpuCores", cores)
        putBoolean("lowMemory", mi.lowMemory || (totalMb in 1..3800))
        putString("recommendedTier", recommendedTier)
        putString("abi", Build.SUPPORTED_ABIS.firstOrNull() ?: "")
      }
      promise.resolve(res)
    } catch (t: Throwable) {
      promise.reject("ASR_PROFILE_FAILED", t.message, t)
    }
  }

  @ReactMethod
  fun getPluginStatus(promise: Promise) {
    Thread {
      try {
        val root = pluginsRoot()
        val arr = Arguments.createArray()
        var total = 0L
        if (root.isDirectory) {
          root
            .listFiles()
            ?.filter { it.isDirectory && !it.name.startsWith(".") }
            ?.forEach { dir ->
              val ready = LocalAsrModelFiles.isModelDirReady(dir, dir.name)
              val bytes = folderSize(dir)
              total += bytes
              arr.pushMap(
                Arguments.createMap().apply {
                  putString("id", dir.name)
                  putBoolean("ready", ready)
                  putDouble("sizeBytes", bytes.toDouble())
                },
              )
            }
        }
        val activeId = synchronized(recognizerLock) { loadedModelId }
        val partialDownloads = Arguments.createMap()
        val tmpDir = tmpRoot()
        if (tmpDir.isDirectory) {
          tmpDir
            .listFiles()
            ?.filter { it.isFile && it.name.endsWith(".zip.part") && it.length() > 0L }
            ?.forEach { partFile ->
              val partialId = partFile.name.removeSuffix(".zip.part")
              if (LocalAsrModelFiles.isValidModelId(partialId)) {
                partialDownloads.putDouble(partialId, partFile.length().toDouble())
              }
            }
        }
        val res = Arguments.createMap().apply {
          putArray("installedModels", arr)
          putDouble("totalBytes", total.toDouble())
          putString("activeLoadedModel", activeId)
          putMap("partialDownloads", partialDownloads)
        }
        promise.resolve(res)
      } catch (t: Throwable) {
        promise.reject("ASR_STATUS_FAILED", t.message, t)
      }
    }.start()
  }

  @ReactMethod
  fun cancelPluginDownload(promise: Promise) {
    downloadCancelFlag.set(true)
    try {
      activeDownloadCall?.cancel()
    } catch (_: Throwable) {}
    promise.resolve(true)
  }

  @ReactMethod
  fun downloadPlugin(modelId: String, url: String, expectedSha256: String?, promise: Promise) {
    val cleanId = try {
      sanitizeModelId(modelId)
    } catch (t: Throwable) {
      promise.reject("ASR_INVALID_MODEL", t.message, t)
      return
    }
    if (!url.startsWith("https://") && !url.startsWith("http://")) {
      promise.reject("ASR_INVALID_URL", "模型下载地址无效")
      return
    }

    downloadCancelFlag.set(false)
    activeDownloadModelId = cleanId

    Thread {
      val tmpDir = tmpRoot()
      if (!tmpDir.exists()) tmpDir.mkdirs()
      val pluginsDir = pluginsRoot()
      if (!pluginsDir.exists()) pluginsDir.mkdirs()
      val partFile = File(tmpDir, "${cleanId}.zip.part")
      val metaFile = File(tmpDir, "${cleanId}.zip.part.meta")
      val stageDir = File(pluginsDir, ".staging_${cleanId}_${UUID.randomUUID()}")
      var deletePartOnError = false
      try {
        val wantSha = expectedSha256?.trim()?.lowercase().orEmpty()
        val expectedMeta = "$url\n$wantSha"
        val curMeta = if (metaFile.isFile) {
          try {
            metaFile.readText().trim()
          } catch (_: Throwable) {
            ""
          }
        } else {
          ""
        }
        if (curMeta != expectedMeta.trim()) {
          if (partFile.exists()) partFile.delete()
          metaFile.writeText(expectedMeta)
        }

        var existingBytes = if (partFile.isFile) partFile.length() else 0L
        var resumed = false
        var digest: MessageDigest? = null
        var alreadyVerified = false
        var bytesRead = 0L
        var totalBytes = -1L

        for (attempt in 0 until 2) {
          if (downloadCancelFlag.get()) {
            throw IllegalStateException("已取消下载")
          }
          val reqBuilder = Request.Builder().url(url)
          if (existingBytes > 0L) {
            reqBuilder.header("Range", "bytes=$existingBytes-")
          }
          val call = client.newCall(reqBuilder.build())
          activeDownloadCall = call

          var retryFullDownload = false
          call.execute().use { resp ->
            if (resp.code == 416 && existingBytes > 0L && attempt == 0) {
              if (wantSha.isNotEmpty() && computeFileSha256(partFile) == wantSha) {
                bytesRead = existingBytes
                totalBytes = existingBytes
                alreadyVerified = true
                return@use
              }
              if (partFile.exists()) partFile.delete()
              existingBytes = 0L
              retryFullDownload = true
              return@use
            }

            if (!resp.isSuccessful) {
              throw IllegalStateException("模型下载失败 HTTP ${resp.code}")
            }
            val body = resp.body ?: throw IllegalStateException("响应体为空")

            val appendMode: Boolean
            if (resp.code == 206 && existingBytes > 0L) {
              val parsedTotal =
                LocalAsrModelFiles.parseContentRangeTotal(resp.header("Content-Range"), existingBytes)
              if (parsedTotal > 0L) {
                appendMode = true
                resumed = true
                bytesRead = existingBytes
                totalBytes = parsedTotal
              } else {
                if (attempt == 0) {
                  if (partFile.exists()) partFile.delete()
                  existingBytes = 0L
                  retryFullDownload = true
                  return@use
                }
                throw IllegalStateException("断点续传响应范围异常")
              }
            } else {
              appendMode = false
              resumed = false
              bytesRead = 0L
              totalBytes = body.contentLength()
              digest = MessageDigest.getInstance("SHA-256")
            }

            if (bytesRead > 0L && totalBytes > 0L) {
              emitProgress(cleanId, "downloading", bytesRead, totalBytes)
            }

            val buf = ByteArray(64 * 1024)
            var lastEmit = 0L
            body.byteStream().use { input ->
              FileOutputStream(partFile, appendMode).use { output ->
                while (true) {
                  if (downloadCancelFlag.get()) {
                    throw IllegalStateException("已取消下载")
                  }
                  val n = input.read(buf)
                  if (n <= 0) break
                  output.write(buf, 0, n)
                  digest?.update(buf, 0, n)
                  bytesRead += n
                  val now = System.currentTimeMillis()
                  if (now - lastEmit >= 120L) {
                    lastEmit = now
                    emitProgress(cleanId, "downloading", bytesRead, totalBytes)
                  }
                }
                output.flush()
              }
            }
          }

          if (!retryFullDownload) break
        }

        if (!alreadyVerified) {
          emitProgress(cleanId, "verifying", bytesRead, totalBytes.coerceAtLeast(bytesRead))
          val actualSha =
            if (!resumed && digest != null) {
              digest!!.digest().joinToString("") { "%02x".format(it) }
            } else {
              computeFileSha256(partFile)
            }
          if (wantSha.isNotEmpty() && actualSha != wantSha) {
            deletePartOnError = true
            throw SecurityException("模型包 SHA-256 校验未通过，请重试下载")
          }
        }

        emitProgress(cleanId, "extracting", 0L, 1L)
        try {
          LocalAsrModelFiles.extractZipSafely(partFile, stageDir)
        } catch (t: Throwable) {
          deletePartOnError = true
          throw t
        }

        // 兼容压缩包最外层包含单一目录的场景
        val effectiveDir = LocalAsrModelFiles.resolveSingleNestedDirIfNeeded(stageDir, cleanId)
        if (!LocalAsrModelFiles.isModelDirReady(effectiveDir, cleanId)) {
          deletePartOnError = true
          val detail = LocalAsrModelFiles.diagnoseMissingFiles(effectiveDir, cleanId)
          throw IllegalStateException("解压后的模型文件不完整（$detail）")
        }

        val destDir = File(pluginsDir, cleanId)
        synchronized(recognizerLock) {
          if (loadedModelId == cleanId || cleanId == PUNCT_MODEL_ID || LocalAsrModelFiles.isVadModelId(cleanId)) {
            releaseRecognizersLocked()
          }
        }
        LocalAsrModelFiles.installStagedDir(effectiveDir, destDir, cleanId)

        if (partFile.exists()) partFile.delete()
        if (metaFile.exists()) metaFile.delete()

        val sizeBytes = folderSize(destDir)
        emitProgress(cleanId, "ready", sizeBytes, sizeBytes)
        val out = Arguments.createMap().apply {
          putString("id", cleanId)
          putBoolean("ready", true)
          putDouble("sizeBytes", sizeBytes.toDouble())
        }
        promise.resolve(out)
      } catch (t: Throwable) {
        emitProgress(cleanId, "error", 0L, 0L, t.message ?: "下载失败")
        promise.reject("ASR_DOWNLOAD_FAILED", t.message ?: "模型下载失败", t)
      } finally {
        activeDownloadCall = null
        activeDownloadModelId = ""
        if (deletePartOnError) {
          try {
            if (partFile.exists()) partFile.delete()
          } catch (_: Throwable) {}
          try {
            if (metaFile.exists()) metaFile.delete()
          } catch (_: Throwable) {}
        }
        try {
          if (stageDir.exists()) stageDir.deleteRecursively()
        } catch (_: Throwable) {}
      }
    }.start()
  }

  @ReactMethod
  fun uninstallPlugin(modelId: String?, promise: Promise) {
    val cleanId = modelId?.trim().orEmpty()
    if (cleanId.isNotEmpty() && !LocalAsrModelFiles.isValidModelId(cleanId)) {
      promise.reject("ASR_INVALID_MODEL", "无效的模型标识")
      return
    }
    if (cleanId.isEmpty() || activeDownloadModelId == cleanId) {
      downloadCancelFlag.set(true)
      try {
        activeDownloadCall?.cancel()
      } catch (_: Throwable) {}
    }

    Thread {
      try {
        synchronized(recognizerLock) {
          if (
            cleanId.isEmpty() ||
            loadedModelId == cleanId ||
            cleanId == PUNCT_MODEL_ID ||
            LocalAsrModelFiles.isVadModelId(cleanId)
          ) {
            releaseRecognizersLocked()
          }
        }
        val root = pluginsRoot()
        val tmp = tmpRoot()
        val freed = if (cleanId.isEmpty()) {
          val bytes = folderSize(root)
          if (root.exists()) {
            root.deleteRecursively()
          }
          bytes
        } else {
          var bytes = folderSize(File(root, cleanId))
          if (root.isDirectory) {
            root
              .listFiles()
              ?.filter { it.name.startsWith(".staging_${cleanId}_") }
              ?.forEach { bytes += folderSize(it) }
          }
          LocalAsrModelFiles.cleanupModelLeftovers(root, tmp, cleanId)
          bytes
        }
        promise.resolve(
          Arguments.createMap().apply {
            putDouble("freedBytes", freed.toDouble())
          },
        )
      } catch (t: Throwable) {
        promise.reject("ASR_UNINSTALL_FAILED", t.message, t)
      }
    }.start()
  }

  @ReactMethod
  fun clearPartialDownload(modelId: String, promise: Promise) {
    val cleanId = try {
      sanitizeModelId(modelId)
    } catch (t: Throwable) {
      promise.reject("ASR_INVALID_MODEL", t.message, t)
      return
    }
    if (activeDownloadModelId == cleanId) {
      downloadCancelFlag.set(true)
      try {
        activeDownloadCall?.cancel()
      } catch (_: Throwable) {}
    }
    Thread {
      try {
        val tmpDir = tmpRoot()
        var freed = 0L
        val targets = listOf(
          File(tmpDir, "${cleanId}.zip.part"),
          File(tmpDir, "${cleanId}.zip.part.meta"),
        )
        for (f in targets) {
          if (f.isFile) {
            val len = f.length()
            if (f.delete()) {
              freed += len
            }
          }
        }
        promise.resolve(
          Arguments.createMap().apply {
            putDouble("freedBytes", freed.toDouble())
          },
        )
      } catch (t: Throwable) {
        promise.reject("ASR_CLEAR_PARTIAL_FAILED", t.message, t)
      }
    }.start()
  }

  @ReactMethod
  fun transcribeLocal(
    modelId: String,
    engineType: String,
    audioUrl: String,
    headers: ReadableMap?,
    options: ReadableMap?,
    promise: Promise,
  ) {
    val cleanId = try {
      sanitizeModelId(modelId)
    } catch (t: Throwable) {
      promise.reject("ASR_INVALID_MODEL", t.message, t)
      return
    }
    val modelDir = File(pluginsRoot(), cleanId)
    if (!LocalAsrModelFiles.isModelDirReady(modelDir, cleanId)) {
      promise.reject("ASR_PLUGIN_NOT_INSTALLED", "请先下载本地语音转文字插件包")
      return
    }

    val hotwords = options?.getString("hotwords")?.trim().orEmpty()
    val language = LocalAsrModelFiles.normalizeSenseVoiceLanguage(options?.getString("language"))
    val enablePunctuation =
      if (options != null && options.hasKey("enablePunctuation")) options.getBoolean("enablePunctuation") else true

    try {
      asrExecutor.execute {
      var tempAudio: File? = null
      val startAt = System.currentTimeMillis()
      val cleanUrl = audioUrl.trim()
      try {
        if (cleanUrl.startsWith("http://") || cleanUrl.startsWith("https://")) {
          emitTranscribeProgress(cleanUrl, "downloading", 0, 0, "")
        }
        val (resolvedFile, downloaded) = resolveAudioSource(cleanUrl, headers)
        if (downloaded) tempAudio = resolvedFile

        emitTranscribeProgress(cleanUrl, "decoding", 0, 0, "")
        val rawSamples = AudioPcmDecoder.decodeTo16kMonoFloat(resolvedFile)
        if (rawSamples.isEmpty()) {
          throw IllegalStateException("未检测到有效音频波形")
        }
        val samples = AudioPcmDecoder.preprocessSpeechPcm(rawSamples, AudioPcmDecoder.TARGET_SAMPLE_RATE)

        val output = runInference(
          modelId = cleanId,
          engineType = engineType.trim(),
          modelDir = modelDir,
          samples = samples,
          hotwords = hotwords,
          language = language,
          enablePunctuation = enablePunctuation,
          audioUrl = cleanUrl,
        )
        val elapsedMs = System.currentTimeMillis() - startAt
        val segArray = Arguments.createArray()
        for (seg in output.segments) {
          segArray.pushMap(
            Arguments.createMap().apply {
              putDouble("startSec", seg.startSec)
              putDouble("endSec", seg.endSec)
              putString("text", seg.text)
            },
          )
        }
        promise.resolve(
          Arguments.createMap().apply {
            putString("text", output.text)
            putString("modelId", cleanId)
            putDouble("elapsedMs", elapsedMs.toDouble())
            putArray("segments", segArray)
          },
        )
      } catch (t: Throwable) {
        promise.reject("ASR_LOCAL_FAILED", t.message ?: "本地语音转文字失败", t)
      } finally {
        try {
          tempAudio?.delete()
        } catch (_: Throwable) {}
      }
    }
    } catch (e: RejectedExecutionException) {
      promise.reject("ASR_LOCAL_FAILED", "语音识别模块已关闭，请重试", e)
    }
  }

  @ReactMethod
  fun prepareAudioForCloud(audioUrl: String, headers: ReadableMap?, promise: Promise) {
    Thread {
      var rawTemp: File? = null
      try {
        val (resolvedFile, downloaded) = resolveAudioSource(audioUrl, headers)
        if (downloaded) rawTemp = resolvedFile

        val rawSamples = AudioPcmDecoder.decodeTo16kMonoFloat(resolvedFile)
        if (rawSamples.isEmpty()) {
          throw IllegalStateException("未检测到有效音频内容")
        }
        val samples = AudioPcmDecoder.preprocessSpeechPcm(rawSamples, AudioPcmDecoder.TARGET_SAMPLE_RATE)
        val wavBytes = AudioPcmDecoder.encodeFloatPcmToWavBytes(samples, AudioPcmDecoder.TARGET_SAMPLE_RATE)
        val tmpDir = tmpRoot()
        if (!tmpDir.exists()) tmpDir.mkdirs()
        val wavFile = File(tmpDir, "cloud_${UUID.randomUUID()}.wav")
        FileOutputStream(wavFile).use { it.write(wavBytes) }

        promise.resolve(
          Arguments.createMap().apply {
            putString("fileUri", Uri.fromFile(wavFile).toString())
            putString("filePath", wavFile.absolutePath)
            putString("mimeType", "audio/wav")
            putString("fileName", "voice.wav")
            putDouble("sizeBytes", wavFile.length().toDouble())
          },
        )
      } catch (t: Throwable) {
        promise.reject("ASR_PREPARE_CLOUD_FAILED", t.message ?: "音频预处理失败", t)
      } finally {
        try {
          rawTemp?.delete()
        } catch (_: Throwable) {}
      }
    }.start()
  }

  @ReactMethod
  fun cleanupTempFile(filePath: String?, promise: Promise) {
    try {
      val path = filePath?.trim().orEmpty()
      if (path.isNotEmpty()) {
        val root = tmpRoot().canonicalFile
        val f = File(path).canonicalFile
        if (f.path.startsWith(root.path + File.separator) && f.isFile) {
          f.delete()
        }
      }
      promise.resolve(true)
    } catch (_: Throwable) {
      promise.resolve(false)
    }
  }

  private fun normalizeEngineType(engineType: String): String {
    return when (engineType.lowercase()) {
      "qwen3-asr" -> "qwen3-asr"
      "funasr-nano", "fun-asr-nano" -> "funasr-nano"
      "firered-ctc", "firered-asr2-ctc" -> "firered-ctc"
      "sensevoice" -> "sensevoice"
      else -> "zipformer-ctc"
    }
  }

  private fun joinTranscriptChunks(chunks: List<String>): String {
    val sb = StringBuilder()
    for (raw in chunks) {
      val part = raw.trim()
      if (part.isEmpty()) continue
      if (sb.isNotEmpty()) {
        val prevChar = sb[sb.length - 1]
        val nextChar = part[0]
        val needsSpace = prevChar.isLetterOrDigit() && prevChar.code < 128 &&
          nextChar.isLetterOrDigit() && nextChar.code < 128
        if (needsSpace) sb.append(' ')
      }
      sb.append(part)
    }
    return sb.toString()
  }

  private fun applyPunctuationIfAvailable(rawText: String, threads: Int): String {
    val clean = rawText.trim()
    if (!LocalAsrModelFiles.needsPunctuationRestoration(clean)) {
      return clean
    }
    val punctDir = File(pluginsRoot(), PUNCT_MODEL_ID)
    if (!punctDir.isDirectory) return clean
    val modelFile = LocalAsrModelFiles.findOnnxModel(punctDir) ?: return clean
    return try {
      val mtime = modelFile.lastModified()
      var punct = offlinePunctuation
      if (punct == null || loadedPunctMtime != mtime) {
        try {
          punct?.release()
        } catch (_: Throwable) {}
        val pModelCfg = OfflinePunctuationModelConfig(
          ctTransformer = modelFile.absolutePath,
          numThreads = min(2, threads).coerceAtLeast(1),
          debug = false,
          provider = "cpu",
        )
        punct = OfflinePunctuation(
          assetManager = null,
          config = OfflinePunctuationConfig(model = pModelCfg),
        )
        offlinePunctuation = punct
        loadedPunctMtime = mtime
      }
      val segments = LocalAsrModelFiles.splitTextForPunctuation(clean, 180)
      if (segments.isEmpty()) return clean
      val outParts = ArrayList<String>(segments.size)
      for (seg in segments) {
        outParts.add(punct.addPunctuation(seg).ifBlank { seg })
      }
      val joined = joinTranscriptChunks(outParts).ifBlank { clean }
      LocalAsrModelFiles.sanitizeAsrChunkText(joined).ifBlank { clean }
    } catch (_: Throwable) {
      clean
    }
  }

  private fun segmentAudioWithVadIfAvailable(
    samples: FloatArray,
    maxChunkSec: Int,
    searchWindowSec: Int,
  ): List<Pair<Long, FloatArray>> {
    val sr = AudioPcmDecoder.TARGET_SAMPLE_RATE
    val maxSamples = maxChunkSec.coerceAtLeast(5) * sr
    if (samples.size <= maxSamples) {
      return listOf(0L to samples)
    }

    val vadEntry = LocalAsrModelFiles.findInstalledVadModel(pluginsRoot())
    if (vadEntry != null) {
      val (vadType, vadFile) = vadEntry
      try {
        val mtime = vadFile.lastModified()
        var activeVad = vad
        if (
          activeVad == null ||
          loadedVadType != vadType ||
          loadedVadPath != vadFile.absolutePath ||
          loadedVadMtime != mtime ||
          loadedVadMaxSpeechSec != maxChunkSec
        ) {
          try {
            activeVad?.release()
          } catch (_: Throwable) {}
          val vadCfg = if (vadType == "ten-vad") {
            VadModelConfig(
              tenVadModelConfig = TenVadModelConfig(
                model = vadFile.absolutePath,
                threshold = 0.5f,
                minSilenceDuration = 0.35f,
                minSpeechDuration = 0.25f,
                windowSize = 256,
                maxSpeechDuration = maxChunkSec.toFloat(),
              ),
              sampleRate = sr,
              numThreads = 1,
              provider = "cpu",
              debug = false,
            )
          } else {
            VadModelConfig(
              sileroVadModelConfig = SileroVadModelConfig(
                model = vadFile.absolutePath,
                threshold = 0.45f,
                minSilenceDuration = 0.35f,
                minSpeechDuration = 0.25f,
                windowSize = 512,
                maxSpeechDuration = maxChunkSec.toFloat(),
              ),
              sampleRate = sr,
              numThreads = 1,
              provider = "cpu",
              debug = false,
            )
          }
          activeVad = Vad(assetManager = null, config = vadCfg)
          vad = activeVad
          loadedVadType = vadType
          loadedVadPath = vadFile.absolutePath
          loadedVadMtime = mtime
          loadedVadMaxSpeechSec = maxChunkSec
        }

        val windowSize = if (vadType == "ten-vad") 256 else 512
        activeVad.reset()
        var pos = 0
        while (pos < samples.size) {
          val end = min(pos + windowSize, samples.size)
          activeVad.acceptWaveform(samples.copyOfRange(pos, end))
          pos = end
        }
        activeVad.flush()
        val rawSegments = ArrayList<Pair<Long, FloatArray>>()
        while (!activeVad.empty()) {
          val seg = activeVad.front()
          rawSegments.add(seg.start to seg.samples)
          activeVad.pop()
        }
        activeVad.reset()

        val merged = AudioPcmDecoder.mergeVadSpeechSegments(
          segments = rawSegments,
          sampleRate = sr,
          maxChunkSec = maxChunkSec,
        )
        if (merged.isNotEmpty()) {
          return merged
        }
      } catch (_: Throwable) {
        try {
          vad?.reset()
        } catch (_: Throwable) {}
      }
    }

    val fallbackChunks = AudioPcmDecoder.splitLongAudioBySilence(
      samples = samples,
      sampleRate = sr,
      maxChunkSec = maxChunkSec,
      searchWindowSec = searchWindowSec,
    )
    var offset = 0L
    return fallbackChunks.map { chunk ->
      val item = offset to chunk
      offset += chunk.size.toLong()
      item
    }
  }

  private fun runInference(
    modelId: String,
    engineType: String,
    modelDir: File,
    samples: FloatArray,
    hotwords: String,
    language: String,
    enablePunctuation: Boolean,
    audioUrl: String,
  ): InferenceOutput {
    synchronized(recognizerLock) {
      idleReleaseFuture?.cancel(false)
      idleReleaseFuture = null

      val wantEngine = normalizeEngineType(engineType)
      val hotwordsKey = if (wantEngine == "qwen3-asr" || wantEngine == "funasr-nano") hotwords else ""
      val languageKey = when (wantEngine) {
        "sensevoice" -> LocalAsrModelFiles.normalizeSenseVoiceLanguage(language)
        "funasr-nano" -> LocalAsrModelFiles.resolveFunAsrLanguage(language)
        else -> ""
      }
      val threads = resolveInferenceThreads(wantEngine)

      if (
        loadedModelId != modelId ||
        loadedEngineType != wantEngine ||
        loadedHotwordsKey != hotwordsKey ||
        loadedLanguageKey != languageKey
      ) {
        releaseRecognizersLocked()
        val featCfg = FeatureConfig(sampleRate = AudioPcmDecoder.TARGET_SAMPLE_RATE, featureDim = 80)

        when (wantEngine) {
          "qwen3-asr" -> {
            val conv = LocalAsrModelFiles.findFileByPrefixAndSuffix(modelDir, "conv_frontend", ".onnx")
              ?: throw IllegalStateException("缺少 Qwen3-ASR conv_frontend 模型文件")
            val enc = LocalAsrModelFiles.findFileByPrefixAndSuffix(modelDir, "encoder", ".onnx")
              ?: throw IllegalStateException("缺少 Qwen3-ASR encoder 模型文件")
            val dec = LocalAsrModelFiles.findFileByPrefixAndSuffix(modelDir, "decoder", ".onnx")
              ?: throw IllegalStateException("缺少 Qwen3-ASR decoder 模型文件")
            val tokDir = File(modelDir, "tokenizer")
            if (!LocalAsrModelFiles.hasTokenizerContent(tokDir)) {
              throw IllegalStateException("缺少 Qwen3-ASR tokenizer 目录")
            }
            val qCfg = OfflineQwen3AsrModelConfig(
              convFrontend = conv.absolutePath,
              encoder = enc.absolutePath,
              decoder = dec.absolutePath,
              tokenizer = tokDir.absolutePath,
              maxTotalLen = 1024,
              maxNewTokens = 256,
              temperature = 0.0f,
              topP = 0.8f,
              seed = 42,
              hotwords = hotwordsKey,
            )
            val omCfg = OfflineModelConfig(
              qwen3Asr = qCfg,
              tokens = "",
              numThreads = threads,
              debug = false,
              provider = "cpu",
            )
            offlineRecognizer = OfflineRecognizer(
              assetManager = null,
              config = OfflineRecognizerConfig(featConfig = featCfg, modelConfig = omCfg),
            )
          }
          "funasr-nano" -> {
            val encAdaptor = LocalAsrModelFiles.findFileByPrefixAndSuffix(modelDir, "encoder_adaptor", ".onnx")
              ?: throw IllegalStateException("缺少 FunASR-Nano encoder_adaptor 模型文件")
            val llm = LocalAsrModelFiles.findFileByPrefixAndSuffix(modelDir, "llm", ".onnx")
              ?: throw IllegalStateException("缺少 FunASR-Nano llm 模型文件")
            val embedding = LocalAsrModelFiles.findFileByPrefixAndSuffix(modelDir, "embedding", ".onnx")
              ?: throw IllegalStateException("缺少 FunASR-Nano embedding 模型文件")
            val tokDir = File(modelDir, "tokenizer")
            if (!LocalAsrModelFiles.hasTokenizerContent(tokDir)) {
              throw IllegalStateException("缺少 FunASR-Nano tokenizer 目录")
            }
            val fnCfg = OfflineFunAsrNanoModelConfig(
              encoderAdaptor = encAdaptor.absolutePath,
              llm = llm.absolutePath,
              embedding = embedding.absolutePath,
              tokenizer = tokDir.absolutePath,
              maxNewTokens = 256,
              temperature = 1e-6f,
              topP = 0.8f,
              seed = 42,
              language = languageKey,
              itn = true,
              hotwords = hotwordsKey,
            )
            val omCfg = OfflineModelConfig(
              funasrNano = fnCfg,
              tokens = "",
              numThreads = threads,
              debug = false,
              provider = "cpu",
            )
            offlineRecognizer = OfflineRecognizer(
              assetManager = null,
              config = OfflineRecognizerConfig(featConfig = featCfg, modelConfig = omCfg),
            )
          }
          "firered-ctc" -> {
            val modelFile = LocalAsrModelFiles.findOnnxModel(modelDir)
              ?: throw IllegalStateException("缺少 FireRedASR2 模型文件")
            val tokensFile = File(modelDir, "tokens.txt")
            if (!tokensFile.isFile) {
              throw IllegalStateException("缺少 FireRedASR2 tokens.txt")
            }
            val frCfg = OfflineFireRedAsrCtcModelConfig(model = modelFile.absolutePath)
            val omCfg = OfflineModelConfig(
              fireRedAsrCtc = frCfg,
              tokens = tokensFile.absolutePath,
              numThreads = threads,
              debug = false,
              provider = "cpu",
            )
            offlineRecognizer = OfflineRecognizer(
              assetManager = null,
              config = OfflineRecognizerConfig(featConfig = featCfg, modelConfig = omCfg),
            )
          }
          "sensevoice" -> {
            val modelFile = LocalAsrModelFiles.findOnnxModel(modelDir)
              ?: throw IllegalStateException("缺少 SenseVoice 模型文件")
            val tokensFile = File(modelDir, "tokens.txt")
            if (!tokensFile.isFile) {
              throw IllegalStateException("缺少 SenseVoice tokens.txt")
            }
            val svCfg = OfflineSenseVoiceModelConfig(
              model = modelFile.absolutePath,
              language = languageKey,
              useInverseTextNormalization = true,
            )
            val omCfg = OfflineModelConfig(
              senseVoice = svCfg,
              tokens = tokensFile.absolutePath,
              numThreads = threads,
              debug = false,
              provider = "cpu",
            )
            offlineRecognizer = OfflineRecognizer(
              assetManager = null,
              config = OfflineRecognizerConfig(featConfig = featCfg, modelConfig = omCfg),
            )
          }
          else -> {
            val modelFile = LocalAsrModelFiles.findOnnxModel(modelDir)
              ?: throw IllegalStateException("缺少 Zipformer 模型文件")
            val tokensFile = File(modelDir, "tokens.txt")
            if (!tokensFile.isFile) {
              throw IllegalStateException("缺少 Zipformer tokens.txt")
            }
            val zCfg = OnlineZipformer2CtcModelConfig(model = modelFile.absolutePath)
            val omCfg = OnlineModelConfig(
              zipformer2Ctc = zCfg,
              tokens = tokensFile.absolutePath,
              numThreads = threads,
              debug = false,
              provider = "cpu",
            )
            onlineRecognizer = OnlineRecognizer(
              assetManager = null,
              config = OnlineRecognizerConfig(
                featConfig = featCfg,
                modelConfig = omCfg,
                enableEndpoint = false,
              ),
            )
          }
        }
        loadedModelId = modelId
        loadedEngineType = wantEngine
        loadedHotwordsKey = hotwordsKey
        loadedLanguageKey = languageKey
      }

      try {
        val (maxChunkSec, searchWindowSec) = LocalAsrModelFiles.resolveChunkWindowSec(wantEngine)
        val chunks = segmentAudioWithVadIfAvailable(
          samples = samples,
          maxChunkSec = maxChunkSec,
          searchWindowSec = searchWindowSec,
        )
        val decodedParts = ArrayList<String>(chunks.size)
        val segments = ArrayList<TranscriptSegment>(chunks.size)
        val totalChunks = chunks.size.coerceAtLeast(1)
        val skipExternalPunct = wantEngine == "qwen3-asr" || wantEngine == "funasr-nano"

        if (wantEngine != "zipformer-ctc") {
          val rec = offlineRecognizer ?: throw IllegalStateException("离线识别器初始化失败")
          for ((idx, chunkPair) in chunks.withIndex()) {
            val (startSample, rawChunk) = chunkPair
            val startSec = startSample.toDouble() / AudioPcmDecoder.TARGET_SAMPLE_RATE.toDouble()
            val endSec = (startSample + rawChunk.size.toLong()).toDouble() / AudioPcmDecoder.TARGET_SAMPLE_RATE.toDouble()
            emitTranscribeProgress(
              audioUrl,
              "transcribing",
              idx + 1,
              totalChunks,
              joinTranscriptChunks(decodedParts),
            )
            if (chunks.size > 1 && LocalAsrModelFiles.isDigitalSilence(rawChunk)) {
              continue
            }
            val chunk = if (wantEngine == "firered-ctc" || wantEngine == "sensevoice") {
              AudioPcmDecoder.padSilence(rawChunk, 1600, 3200)
            } else {
              rawChunk
            }
            val stream = rec.createStream()
            try {
              stream.acceptWaveform(chunk, AudioPcmDecoder.TARGET_SAMPLE_RATE)
              rec.decode(stream)
              var part = LocalAsrModelFiles.sanitizeAsrChunkText(rec.getResult(stream).text)
              if (part.isNotEmpty()) {
                if (enablePunctuation && !skipExternalPunct) {
                  part = applyPunctuationIfAvailable(part, threads)
                }
                decodedParts.add(part)
                segments.add(TranscriptSegment(startSec, endSec, part))
                emitTranscribeProgress(
                  audioUrl,
                  "transcribing",
                  idx + 1,
                  totalChunks,
                  joinTranscriptChunks(decodedParts),
                )
              }
            } finally {
              stream.release()
            }
          }
        } else {
          val rec = onlineRecognizer ?: throw IllegalStateException("Zipformer 初始化失败")
          for ((idx, chunkPair) in chunks.withIndex()) {
            val (startSample, rawChunk) = chunkPair
            val startSec = startSample.toDouble() / AudioPcmDecoder.TARGET_SAMPLE_RATE.toDouble()
            val endSec = (startSample + rawChunk.size.toLong()).toDouble() / AudioPcmDecoder.TARGET_SAMPLE_RATE.toDouble()
            emitTranscribeProgress(
              audioUrl,
              "transcribing",
              idx + 1,
              totalChunks,
              joinTranscriptChunks(decodedParts),
            )
            if (chunks.size > 1 && LocalAsrModelFiles.isDigitalSilence(rawChunk)) {
              continue
            }
            val chunk = AudioPcmDecoder.padSilence(rawChunk, 1600, 6400)
            val stream = rec.createStream()
            try {
              stream.acceptWaveform(chunk, AudioPcmDecoder.TARGET_SAMPLE_RATE)
              stream.inputFinished()
              while (rec.isReady(stream)) {
                rec.decode(stream)
              }
              var part = LocalAsrModelFiles.sanitizeAsrChunkText(rec.getResult(stream).text)
              if (part.isNotEmpty()) {
                if (enablePunctuation) {
                  part = applyPunctuationIfAvailable(part, threads)
                }
                decodedParts.add(part)
                segments.add(TranscriptSegment(startSec, endSec, part))
                emitTranscribeProgress(
                  audioUrl,
                  "transcribing",
                  idx + 1,
                  totalChunks,
                  joinTranscriptChunks(decodedParts),
                )
              }
            } finally {
              stream.release()
            }
          }
        }

        val combined = joinTranscriptChunks(decodedParts)
        val finalText = if (
          enablePunctuation &&
          !skipExternalPunct &&
          LocalAsrModelFiles.needsPunctuationRestoration(combined)
        ) {
          applyPunctuationIfAvailable(combined, threads)
        } else {
          combined
        }
        return InferenceOutput(finalText, segments)
      } finally {
        scheduleIdleReleaseLocked()
      }
    }
  }

  private fun resolveAudioSource(audioUrl: String, headers: ReadableMap?): Pair<File, Boolean> {
    val clean = audioUrl.trim()
    if (clean.startsWith("http://") || clean.startsWith("https://")) {
      val tmpDir = tmpRoot()
      if (!tmpDir.exists()) tmpDir.mkdirs()
      val extGuess = clean.substringBefore('?').substringAfterLast('.', "audio").take(8)
      val safeExt = if (Regex("^[a-zA-Z0-9]+$").matches(extGuess)) extGuess else "audio"
      val outFile = File(tmpDir, "dl_${UUID.randomUUID()}.$safeExt")
      val reqBuilder = Request.Builder().url(clean)
      if (headers != null) {
        val it = headers.keySetIterator()
        while (it.hasNextKey()) {
          val key = it.nextKey()
          val valStr = headers.getString(key)
          if (!valStr.isNullOrEmpty()) {
            reqBuilder.header(key, valStr)
          }
        }
      }
      client.newCall(reqBuilder.build()).execute().use { resp ->
        if (!resp.isSuccessful) {
          throw IllegalStateException("下载语音失败 HTTP ${resp.code}")
        }
        val body = resp.body ?: throw IllegalStateException("语音响应为空")
        body.byteStream().use { input ->
          FileOutputStream(outFile).use { output ->
            input.copyTo(output)
          }
        }
      }
      return outFile to true
    }

    val uri = Uri.parse(clean)
    if (uri.scheme == "content") {
      val tmpDir = tmpRoot()
      if (!tmpDir.exists()) tmpDir.mkdirs()
      val outFile = File(tmpDir, "content_${UUID.randomUUID()}.audio")
      val input = reactApplicationContext.contentResolver.openInputStream(uri)
        ?: throw IllegalStateException("无法读取系统音频文件")
      try {
        input.use { src ->
          FileOutputStream(outFile).use { dst ->
            src.copyTo(dst)
          }
        }
      } catch (t: Throwable) {
        outFile.delete()
        throw t
      }
      return outFile to true
    }

    val localFile = when (uri.scheme) {
      "file" -> File(uri.path ?: throw IllegalArgumentException("音频路径无效"))
      null -> File(clean)
      else -> throw IllegalArgumentException("不支持的音频地址协议")
    }.canonicalFile
    val allowedRoots = listOf(
      reactApplicationContext.filesDir.canonicalFile,
      reactApplicationContext.cacheDir.canonicalFile,
    )
    val inside = allowedRoots.any { root ->
      localFile.path == root.path || localFile.path.startsWith(root.path + File.separator)
    }
    if (!inside || !localFile.isFile) {
      throw SecurityException("本地音频文件不可访问或已清理")
    }
    return localFile to false
  }

  override fun invalidate() {
    super.invalidate()
    try {
      reactApplicationContext.applicationContext?.unregisterComponentCallbacks(memoryCallbacks)
    } catch (_: Throwable) {}
    downloadCancelFlag.set(true)
    try {
      activeDownloadCall?.cancel()
    } catch (_: Throwable) {}
    synchronized(recognizerLock) {
      releaseRecognizersLocked()
    }
    asrExecutor.shutdown()
    idleScheduler.shutdown()
  }

  private data class TranscriptSegment(
    val startSec: Double,
    val endSec: Double,
    val text: String,
  )

  private data class InferenceOutput(
    val text: String,
    val segments: List<TranscriptSegment>,
  )

  companion object {
    private const val IDLE_RELEASE_SECONDS = 60L
    private const val BACKGROUND_IDLE_RELEASE_SECONDS = 15L
    private const val PUNCT_MODEL_ID = "punct-ct-transformer"
  }
}

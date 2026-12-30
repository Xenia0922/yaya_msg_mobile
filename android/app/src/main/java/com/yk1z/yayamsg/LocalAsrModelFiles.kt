package com.yk1z.yayamsg

import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.util.zip.ZipFile
import java.util.zip.ZipInputStream

/**
 * 本地离线 ASR 模型文件解压、目录结构校验、原子安装与残留清理工具（无 Android 框架依赖，便于 JVM 单测）。
 */
object LocalAsrModelFiles {
  private val MODEL_ID_REGEX = Regex("^[a-z0-9._-]{2,48}$")

  fun isValidModelId(id: String): Boolean {
    return MODEL_ID_REGEX.matches(id) &&
      !id.contains("..") &&
      !id.startsWith(".") &&
      !id.endsWith(".")
  }

  fun findFileByPrefixAndSuffix(dir: File, prefix: String, suffix: String): File? {
    return dir
      .listFiles()
      ?.filter {
        it.isFile &&
          it.name.startsWith(prefix, ignoreCase = true) &&
          it.name.endsWith(suffix, ignoreCase = true)
      }
      ?.sortedBy { if (it.name.contains("int8", ignoreCase = true)) 0 else 1 }
      ?.firstOrNull()
  }

  fun findOnnxModel(dir: File): File? {
    val preferred = File(dir, "model.int8.onnx")
    if (preferred.isFile && preferred.length() > 1024L) return preferred
    return dir
      .listFiles()
      ?.filter { it.isFile && it.name.endsWith(".onnx", ignoreCase = true) && it.length() > 1024L }
      ?.sortedBy { if (it.name.contains("int8", ignoreCase = true)) 0 else 1 }
      ?.firstOrNull()
  }

  fun hasTokenizerContent(tokenizerDir: File): Boolean {
    if (!tokenizerDir.isDirectory) return false
    return tokenizerDir.listFiles()?.any { it.isFile && it.length() > 0L } == true
  }

  private fun isFunAsrModelId(modelId: String): Boolean {
    return modelId.contains("funasr", ignoreCase = true) ||
      modelId.contains("fun-asr", ignoreCase = true)
  }

  fun isVadModelId(modelId: String): Boolean {
    return modelId.startsWith("vad", ignoreCase = true) ||
      modelId.contains("ten-vad", ignoreCase = true) ||
      modelId.contains("silero-vad", ignoreCase = true) ||
      modelId.contains("silero_vad", ignoreCase = true)
  }

  fun isModelDirReady(dir: File, modelId: String = dir.name): Boolean {
    if (!dir.isDirectory) return false
    val conv = findFileByPrefixAndSuffix(dir, "conv_frontend", ".onnx")
    val enc = findFileByPrefixAndSuffix(dir, "encoder", ".onnx")
    val dec = findFileByPrefixAndSuffix(dir, "decoder", ".onnx")
    val tokenizerDir = File(dir, "tokenizer")
    if (
      conv != null && conv.length() > 1024L &&
      enc != null && enc.length() > 1024L &&
      dec != null && dec.length() > 1024L &&
      hasTokenizerContent(tokenizerDir)
    ) {
      return true
    }
    if (modelId.contains("qwen3", ignoreCase = true)) {
      return false
    }

    val encAdaptor = findFileByPrefixAndSuffix(dir, "encoder_adaptor", ".onnx")
    val llm = findFileByPrefixAndSuffix(dir, "llm", ".onnx")
    val embedding = findFileByPrefixAndSuffix(dir, "embedding", ".onnx")
    if (
      encAdaptor != null && encAdaptor.length() > 1024L &&
      llm != null && llm.length() > 1024L &&
      embedding != null && embedding.length() > 1024L &&
      hasTokenizerContent(tokenizerDir)
    ) {
      return true
    }
    if (isFunAsrModelId(modelId)) {
      return false
    }

    val model = findOnnxModel(dir) ?: return false
    if (isVadModelId(modelId) || isVadModelId(dir.name)) {
      return true
    }
    val tokensJson = File(dir, "tokens.json")
    if (
      modelId.startsWith("punct", ignoreCase = true) ||
      dir.name.startsWith("punct", ignoreCase = true) ||
      model.name.contains("punct", ignoreCase = true) ||
      (tokensJson.isFile && tokensJson.length() > 0L)
    ) {
      return true
    }
    val tokens = File(dir, "tokens.txt")
    return tokens.isFile && tokens.length() > 0L
  }

  fun diagnoseMissingFiles(dir: File, modelId: String = dir.name): String {
    if (!dir.isDirectory) return "模型目录不存在"
    val missing = mutableListOf<String>()
    if (modelId.contains("qwen3", ignoreCase = true)) {
      if (findFileByPrefixAndSuffix(dir, "conv_frontend", ".onnx")?.let { it.length() > 1024L } != true) {
        missing.add("conv_frontend.onnx")
      }
      if (findFileByPrefixAndSuffix(dir, "encoder", ".onnx")?.let { it.length() > 1024L } != true) {
        missing.add("encoder*.onnx")
      }
      if (findFileByPrefixAndSuffix(dir, "decoder", ".onnx")?.let { it.length() > 1024L } != true) {
        missing.add("decoder*.onnx")
      }
      if (!hasTokenizerContent(File(dir, "tokenizer"))) {
        missing.add("tokenizer/*")
      }
    } else if (isFunAsrModelId(modelId)) {
      if (findFileByPrefixAndSuffix(dir, "encoder_adaptor", ".onnx")?.let { it.length() > 1024L } != true) {
        missing.add("encoder_adaptor*.onnx")
      }
      if (findFileByPrefixAndSuffix(dir, "llm", ".onnx")?.let { it.length() > 1024L } != true) {
        missing.add("llm*.onnx")
      }
      if (findFileByPrefixAndSuffix(dir, "embedding", ".onnx")?.let { it.length() > 1024L } != true) {
        missing.add("embedding*.onnx")
      }
      if (!hasTokenizerContent(File(dir, "tokenizer"))) {
        missing.add("tokenizer/*")
      }
    } else if (isVadModelId(modelId)) {
      if (findOnnxModel(dir) == null) {
        val emptyOnnx = dir.listFiles()?.firstOrNull { it.isFile && it.name.endsWith(".onnx", ignoreCase = true) }
        missing.add(if (emptyOnnx != null) "${emptyOnnx.name}(文件损坏或过小)" else "ten-vad.onnx / silero_vad.onnx")
      }
    } else if (modelId.startsWith("punct", ignoreCase = true)) {
      if (findOnnxModel(dir) == null) {
        val emptyOnnx = dir.listFiles()?.firstOrNull { it.isFile && it.name.endsWith(".onnx", ignoreCase = true) }
        missing.add(if (emptyOnnx != null) "${emptyOnnx.name}(文件损坏或过小)" else "model.int8.onnx")
      }
    } else {
      if (findOnnxModel(dir) == null) {
        missing.add("*.onnx")
      }
      val tokens = File(dir, "tokens.txt")
      val tokensJson = File(dir, "tokens.json")
      if (!(tokens.isFile && tokens.length() > 0L) && !(tokensJson.isFile && tokensJson.length() > 0L)) {
        missing.add("tokens.txt")
      }
    }
    if (missing.isNotEmpty()) {
      return "缺少 ${missing.joinToString(" / ")}"
    }
    val childNames = dir.listFiles()?.take(6)?.joinToString(", ") { it.name }.orEmpty()
    return if (childNames.isNotEmpty()) "目录结构不匹配: $childNames" else "解压目录为空"
  }

  fun resolveSingleNestedDirIfNeeded(stageDir: File, modelId: String): File {
    if (isModelDirReady(stageDir, modelId)) return stageDir
    val children = stageDir.listFiles() ?: return stageDir
    val dirs = children.filter { it.isDirectory && !it.name.startsWith("__MACOSX") }
    val files = children.filter { it.isFile && it.name != ".DS_Store" }
    if (dirs.size == 1 && files.isEmpty() && isModelDirReady(dirs[0], modelId)) {
      return dirs[0]
    }
    return stageDir
  }

  private fun writeSafeEntry(
    rawName: String,
    stageDir: File,
    stageCanonical: String,
    input: InputStream,
  ): Boolean {
    val rawRel = rawName.replace('\\', '/').trimStart('/')
    val segments = rawRel.split('/').filter { it.isNotEmpty() }
    if (segments.isEmpty()) return false
    if (segments[0] == "__MACOSX" || segments.last() == ".DS_Store") return false
    if (segments.any { it == ".." || it == "." || it.contains(':') }) {
      throw SecurityException("压缩包路径异常: $rawName")
    }
    val outFile = File(stageDir, segments.joinToString(File.separator))
    val outCanonical = outFile.canonicalFile.path
    if (!outCanonical.startsWith(stageCanonical + File.separator)) {
      throw SecurityException("压缩包路径越界: $rawName")
    }
    outFile.parentFile?.mkdirs()
    val buf = ByteArray(32 * 1024)
    FileOutputStream(outFile).use { out ->
      while (true) {
        val n = input.read(buf)
        if (n <= 0) break
        out.write(buf, 0, n)
      }
    }
    return true
  }

  fun extractZipSafely(zipFile: File, stageDir: File): Int {
    if (!stageDir.exists()) stageDir.mkdirs()
    val stageCanonical = stageDir.canonicalFile.path

    val primaryError: Throwable? = try {
      var count = 0
      ZipFile(zipFile).use { zf ->
        val entries = zf.entries()
        while (entries.hasMoreElements()) {
          val entry = entries.nextElement()
          if (entry.isDirectory) continue
          zf.getInputStream(entry).use { entryStream ->
            if (writeSafeEntry(entry.name, stageDir, stageCanonical, entryStream)) {
              count += 1
            }
          }
        }
      }
      if (count <= 0) {
        throw IllegalStateException("压缩包内容为空")
      }
      return count
    } catch (se: SecurityException) {
      throw se
    } catch (ise: IllegalStateException) {
      throw ise
    } catch (t: Throwable) {
      stageDir.deleteRecursively()
      stageDir.mkdirs()
      t
    }

    var fallbackCount = 0
    ZipInputStream(BufferedInputStream(FileInputStream(zipFile))).use { zis ->
      var entry = zis.nextEntry
      while (entry != null) {
        if (!entry.isDirectory) {
          if (writeSafeEntry(entry.name, stageDir, stageCanonical, zis)) {
            fallbackCount += 1
          }
        }
        zis.closeEntry()
        entry = zis.nextEntry
      }
    }
    if (fallbackCount <= 0) {
      throw IllegalStateException(
        primaryError?.message?.let { "压缩包解压失败: $it" } ?: "压缩包内容为空",
        primaryError,
      )
    }
    return fallbackCount
  }

  fun installStagedDir(effectiveDir: File, destDir: File, modelId: String) {
    destDir.parentFile?.mkdirs()
    if (destDir.exists()) {
      destDir.deleteRecursively()
    }
    val renamed = effectiveDir.renameTo(destDir)
    if (!renamed) {
      val copied = effectiveDir.copyRecursively(destDir, overwrite = true)
      if (!copied) {
        destDir.deleteRecursively()
        throw IllegalStateException("复制模型文件到插件目录失败")
      }
    }
    if (!isModelDirReady(destDir, modelId)) {
      val detail = diagnoseMissingFiles(destDir, modelId)
      destDir.deleteRecursively()
      throw IllegalStateException("安装后模型校验未通过（$detail）")
    }
  }

  fun cleanupModelLeftovers(pluginsRoot: File, tmpRoot: File, modelId: String) {
    val target = File(pluginsRoot, modelId)
    if (target.exists()) {
      target.deleteRecursively()
    }
    if (pluginsRoot.isDirectory) {
      val stagingPrefix = ".staging_${modelId}_"
      pluginsRoot
        .listFiles()
        ?.filter { it.name.startsWith(stagingPrefix) }
        ?.forEach { it.deleteRecursively() }
    }
    if (tmpRoot.isDirectory) {
      val extractPrefix = "extract_${modelId}_"
      val zipPrefix = "${modelId}_"
      val partName = "${modelId}.zip.part"
      val metaName = "${modelId}.zip.part.meta"
      tmpRoot
        .listFiles()
        ?.filter {
          it.name.startsWith(extractPrefix) ||
            it.name.startsWith(zipPrefix) ||
            it.name == partName ||
            it.name == metaName
        }
        ?.forEach { it.deleteRecursively() }
    }
  }

  private val CONTENT_RANGE_REGEX =
    Regex("^bytes\\s+(\\d+)-(\\d+)/(\\d+)$", RegexOption.IGNORE_CASE)

  fun parseContentRangeTotal(header: String?, expectedStart: Long): Long {
    if (expectedStart < 0L) return -1L
    val raw = header?.trim() ?: return -1L
    val m = CONTENT_RANGE_REGEX.matchEntire(raw) ?: return -1L
    val start = m.groupValues[1].toLongOrNull() ?: return -1L
    val end = m.groupValues[2].toLongOrNull() ?: return -1L
    val total = m.groupValues[3].toLongOrNull() ?: return -1L
    if (start != expectedStart || end < start || total <= end) return -1L
    return total
  }

  fun cleanupStaleTmpFiles(
    tmpRoot: File,
    maxPartAgeMs: Long = 24L * 3600L * 1000L,
    nowMs: Long = System.currentTimeMillis(),
  ): Int {
    if (!tmpRoot.isDirectory) return 0
    val children = tmpRoot.listFiles() ?: return 0
    var deleted = 0
    for (child in children) {
      val name = child.name
      if (name.endsWith(".zip.part") || name.endsWith(".zip.part.meta")) {
        val fresh =
          child.isFile &&
            child.length() > 0L &&
            (nowMs - child.lastModified()) <= maxPartAgeMs
        if (fresh) continue
        if (child.deleteRecursively()) deleted += 1
      } else {
        if (child.deleteRecursively()) deleted += 1
      }
    }
    return deleted
  }

  private val ASR_TEXT_MARKER_REGEX = Regex("<asr_text>", RegexOption.IGNORE_CASE)
  private val ASR_TAG_REGEX = Regex("<\\|[^|>]*\\|>")
  private val ASR_MULTI_WS_REGEX = Regex("\\s+")
  private val ASR_HEADER_ONLY_REGEX = Regex(
    "^(?:language(?:\\s+(?:chinese|english|cantonese|japanese|korean|none))?\\s*)+$",
    RegexOption.IGNORE_CASE,
  )
  private val ASR_LEADING_LANG_CJK_REGEX = Regex(
    "^(?:language(?:\\s+(?:chinese|english|cantonese|japanese|korean|none))?\\s*)+(?=[\\u4e00-\\u9fff])",
    RegexOption.IGNORE_CASE,
  )
  private val ASR_DEGENERATE_REPEAT_REGEX = Regex("(.{4,40}?)(?:\\s*\\1){2,}")
  private val CTC_SPACED_CJK_RUN_REGEX = Regex(
    "(?<=^|[\\s，。！？；：、])[\\u4e00-\\u9fff](?:\\s+[\\u4e00-\\u9fff]){2,}(?=$|[\\s，。！？；：、])",
  )
  private val CJK_PUNCT_BEFORE_SPACE_REGEX = Regex("\\s+([，。！？；：、])")
  private val CJK_PUNCT_AFTER_CJK_SPACE_REGEX = Regex("([，。！？；：、])\\s+(?=[\\u4e00-\\u9fff])")
  private val CJK_PUNCT_DUP_REGEX = Regex("([，。；：、])\\1+")
  private val PUNCT_MARK_EXCLUDE_NUMERIC_REGEX =
    Regex("[，。！？；：,!;?]|(?<!\\d)[.:]|[.:](?!\\d)")

  fun resolveChunkWindowSec(engineType: String): Pair<Int, Int> {
    return when (engineType.lowercase()) {
      "qwen3-asr" -> 20 to 4
      "funasr-nano" -> 20 to 4
      "sensevoice" -> 22 to 5
      "firered-ctc" -> 24 to 5
      "zipformer-ctc" -> 20 to 4
      else -> 24 to 5
    }
  }

  fun normalizeSenseVoiceLanguage(raw: String?): String {
    val clean = raw?.trim()?.lowercase().orEmpty()
    return when (clean) {
      "zh", "yue", "en", "ja", "ko" -> clean
      else -> "auto"
    }
  }

  fun resolveFunAsrLanguage(raw: String?): String {
    return when (raw?.trim()?.lowercase().orEmpty()) {
      "zh" -> "中文"
      "yue" -> "粤语"
      "en" -> "英文"
      "ja" -> "日文"
      "ko" -> "韩文"
      else -> ""
    }
  }

  fun findInstalledVadModel(pluginsRoot: File): Pair<String, File>? {
    if (!pluginsRoot.isDirectory) return null
    val candidates = pluginsRoot
      .listFiles()
      ?.filter { it.isDirectory && !it.name.startsWith(".") && isVadModelId(it.name) }
      ?.sortedBy { dir ->
        val name = dir.name.lowercase()
        when {
          name.contains("ten-vad") || name.contains("vad-ten") -> 0
          name.contains("silero") -> 1
          else -> 2
        }
      }
      .orEmpty()
    for (dir in candidates) {
      val modelFile = findOnnxModel(dir) ?: continue
      val type = if (dir.name.contains("ten", ignoreCase = true) || modelFile.name.contains("ten", ignoreCase = true)) {
        "ten-vad"
      } else {
        "silero-vad"
      }
      return type to modelFile
    }
    return null
  }

  fun needsPunctuationRestoration(text: String): Boolean {
    val clean = text.trim()
    if (clean.length < 6) return false
    val punctCount = PUNCT_MARK_EXCLUDE_NUMERIC_REGEX.findAll(clean).count()
    if (punctCount == 0) return true
    return clean.length >= 25 && (clean.length / (punctCount + 1)) >= 28
  }

  fun splitTextForPunctuation(text: String, maxChars: Int = 180): List<String> {
    val clean = text.trim()
    if (clean.isEmpty()) return emptyList()
    val safeMax = maxChars.coerceAtLeast(32)
    if (clean.length <= safeMax) return listOf(clean)

    val segments = ArrayList<String>()
    var start = 0
    val len = clean.length
    while (start < len) {
      while (start < len && clean[start].isWhitespace()) {
        start += 1
      }
      if (start >= len) break
      if (len - start <= safeMax) {
        val tail = clean.substring(start).trim()
        if (tail.isNotEmpty()) segments.add(tail)
        break
      }
      val endLimit = start + safeMax
      val searchFrom = kotlin.math.max(start + 1, endLimit - 40)
      var splitAt = -1
      for (idx in (endLimit - 1) downTo searchFrom) {
        val ch = clean[idx]
        if (ch.isWhitespace() || ch in charArrayOf('，', '。', '！', '？', '；', ',', '.', '!', '?')) {
          splitAt = idx + 1
          break
        }
      }
      if (splitAt <= start) splitAt = endLimit
      val part = clean.substring(start, splitAt).trim()
      if (part.isNotEmpty()) segments.add(part)
      start = splitAt
    }
    return segments
  }

  fun isDigitalSilence(samples: FloatArray): Boolean {
    if (samples.isEmpty()) return true
    var peak = 0f
    var sumSq = 0.0
    for (s in samples) {
      val a = kotlin.math.abs(s)
      if (a > peak) peak = a
      sumSq += s.toDouble() * s.toDouble()
    }
    val rms = kotlin.math.sqrt(sumSq / samples.size)
    return peak < 0.0025f && rms < 0.0008
  }

  fun sanitizeAsrChunkText(raw: String): String {
    var s = raw.trim()
    if (s.isEmpty()) return ""
    val lastMarker = ASR_TEXT_MARKER_REGEX.findAll(s).lastOrNull()
    if (lastMarker != null) {
      s = s.substring(lastMarker.range.last + 1)
    }
    s = ASR_TAG_REGEX.replace(s, " ")
    s = ASR_MULTI_WS_REGEX.replace(s, " ").trim()
    if (s.isEmpty() || ASR_HEADER_ONLY_REGEX.matches(s)) return ""
    s = ASR_LEADING_LANG_CJK_REGEX.replace(s, "")
    s = CTC_SPACED_CJK_RUN_REGEX.replace(s) { match ->
      ASR_MULTI_WS_REGEX.replace(match.value, "")
    }
    s = CJK_PUNCT_BEFORE_SPACE_REGEX.replace(s, "$1")
    s = CJK_PUNCT_AFTER_CJK_SPACE_REGEX.replace(s, "$1")
    s = CJK_PUNCT_DUP_REGEX.replace(s, "$1")
    s = ASR_DEGENERATE_REPEAT_REGEX.replace(s, "$1")
    return ASR_MULTI_WS_REGEX.replace(s, " ").trim()
  }
}

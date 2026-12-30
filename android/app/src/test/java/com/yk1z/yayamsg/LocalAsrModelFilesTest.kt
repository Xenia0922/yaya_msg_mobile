package com.yk1z.yayamsg

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class LocalAsrModelFilesTest {
  private fun writeZip(zipFile: File, entries: Map<String, ByteArray>) {
    ZipOutputStream(FileOutputStream(zipFile)).use { zos ->
      for ((name, bytes) in entries) {
        zos.putNextEntry(ZipEntry(name))
        zos.write(bytes)
        zos.closeEntry()
      }
    }
  }

  private fun dummyBytes(size: Int, seed: Byte = 0x5A): ByteArray = ByteArray(size) { seed }

  @Test
  fun validAndInvalidModelIdsAreCheckedStrictly() {
    val validIds = listOf(
      "qwen3-asr-0.6b-int8",
      "firered-asr2-ctc-int8",
      "zipformer-small",
      "sensevoice-int8",
      "punct-ct-transformer",
    )
    for (id in validIds) {
      assertTrue("Expected valid model id: $id", LocalAsrModelFiles.isValidModelId(id))
    }

    val invalidIds = listOf("", "a", ".hidden", "trail.", "foo..bar", "../evil", "a/b", "Qwen3")
    for (id in invalidIds) {
      assertFalse("Expected invalid model id: $id", LocalAsrModelFiles.isValidModelId(id))
    }
  }

  @Test
  fun punctuationFlatAndNestedZipsExtractAndInstallWithoutTokensTxt() {
    val root = Files.createTempDirectory("asr_punct_test").toFile()
    try {
      // 1) 与线上 R2 一致的平铺布局（含 model.int8.onnx + tokens.json + config.yaml，不含 tokens.txt）
      val flatZip = File(root, "punct_flat.zip")
      writeZip(
        flatZip,
        mapOf(
          "model.int8.onnx" to dummyBytes(4096),
          "tokens.json" to "{\"0\":\"<unk>\"}".toByteArray(),
          "config.yaml" to "model: ct-transformer\n".toByteArray(),
          "test.py" to "print('ok')\n".toByteArray(),
        ),
      )
      val stageFlat = File(root, "plugins/.staging_punct-ct-transformer_1")
      val extracted = LocalAsrModelFiles.extractZipSafely(flatZip, stageFlat)
      assertEquals(4, extracted)

      val effFlat = LocalAsrModelFiles.resolveSingleNestedDirIfNeeded(stageFlat, "punct-ct-transformer")
      assertTrue(LocalAsrModelFiles.isModelDirReady(effFlat, "punct-ct-transformer"))
      val destFlat = File(root, "plugins/punct-ct-transformer")
      LocalAsrModelFiles.installStagedDir(effFlat, destFlat, "punct-ct-transformer")
      assertTrue(LocalAsrModelFiles.isModelDirReady(destFlat, "punct-ct-transformer"))
      assertTrue(File(destFlat, "model.int8.onnx").isFile)
      assertTrue(File(destFlat, "tokens.json").isFile)

      // 2) 外层含单一目录（以及 __MACOSX 噪音条目）的标点包布局
      val nestedZip = File(root, "punct_nested.zip")
      val nestedPrefix = "sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8"
      writeZip(
        nestedZip,
        mapOf(
          "$nestedPrefix/model.int8.onnx" to dummyBytes(4096),
          "$nestedPrefix/tokens.json" to "[\"a\"]".toByteArray(),
          "$nestedPrefix/config.yaml" to "vocab: 272727\n".toByteArray(),
          "__MACOSX/._config.yaml" to dummyBytes(32),
        ),
      )
      val stageNested = File(root, "plugins/.staging_punct-ct-transformer_2")
      assertEquals(3, LocalAsrModelFiles.extractZipSafely(nestedZip, stageNested))
      val effNested = LocalAsrModelFiles.resolveSingleNestedDirIfNeeded(stageNested, "punct-ct-transformer")
      assertEquals(nestedPrefix, effNested.name)
      assertTrue(LocalAsrModelFiles.isModelDirReady(effNested, "punct-ct-transformer"))
    } finally {
      root.deleteRecursively()
    }
  }

  @Test
  fun qwen3AndStandardAsrLayoutsValidateAndDiagnoseMissingFiles() {
    val root = Files.createTempDirectory("asr_layout_test").toFile()
    try {
      // Qwen3-ASR-0.6B
      val qwenZip = File(root, "qwen3.zip")
      writeZip(
        qwenZip,
        mapOf(
          "conv_frontend.onnx" to dummyBytes(2048),
          "encoder.int8.onnx" to dummyBytes(2048),
          "decoder.int8.onnx" to dummyBytes(2048),
          "tokenizer/vocab.json" to "{}".toByteArray(),
          "tokenizer/merges.txt" to "#version\n".toByteArray(),
          "tokenizer/tokenizer_config.json" to "{}".toByteArray(),
        ),
      )
      val qwenStage = File(root, "plugins/.staging_qwen3-asr-0.6b-int8_1")
      LocalAsrModelFiles.extractZipSafely(qwenZip, qwenStage)
      assertTrue(LocalAsrModelFiles.isModelDirReady(qwenStage, "qwen3-asr-0.6b-int8"))

      // 缺少 decoder 的 Qwen3 应被识别为不完整且给出诊断文案
      File(qwenStage, "decoder.int8.onnx").delete()
      assertFalse(LocalAsrModelFiles.isModelDirReady(qwenStage, "qwen3-asr-0.6b-int8"))
      assertTrue(LocalAsrModelFiles.diagnoseMissingFiles(qwenStage, "qwen3-asr-0.6b-int8").contains("decoder"))

      // FireRedASR2 CTC（model.int8.onnx + tokens.txt）
      val fireDir = File(root, "plugins/firered-asr2-ctc-int8")
      fireDir.mkdirs()
      File(fireDir, "model.int8.onnx").writeBytes(dummyBytes(2048))
      assertFalse(LocalAsrModelFiles.isModelDirReady(fireDir, "firered-asr2-ctc-int8"))
      assertTrue(LocalAsrModelFiles.diagnoseMissingFiles(fireDir, "firered-asr2-ctc-int8").contains("tokens.txt"))

      File(fireDir, "tokens.txt").writeText("你 1\n好 2\n")
      assertTrue(LocalAsrModelFiles.isModelDirReady(fireDir, "firered-asr2-ctc-int8"))
    } finally {
      root.deleteRecursively()
    }
  }

  @Test
  fun rejectsZipSlipAndCleansUpOnlyTargetModel() {
    val root = Files.createTempDirectory("asr_security_test").toFile()
    try {
      val badZip = File(root, "evil.zip")
      writeZip(badZip, mapOf("../evil.onnx" to dummyBytes(128)))
      val stageDir = File(root, "stage")
      try {
        LocalAsrModelFiles.extractZipSafely(badZip, stageDir)
        fail("Expected SecurityException for zip-slip entry")
      } catch (_: SecurityException) {
        // expected
      }

      val pluginsRoot = File(root, "plugins").apply { mkdirs() }
      val tmpRoot = File(root, "tmp").apply { mkdirs() }

      val fireDir = File(pluginsRoot, "firered-asr2-ctc-int8").apply { mkdirs() }
      File(fireDir, "model.int8.onnx").writeBytes(dummyBytes(2048))
      File(pluginsRoot, ".staging_firered-asr2-ctc-int8_abc").apply {
        mkdirs()
        File(this, "partial").writeText("x")
      }
      File(tmpRoot, "firered-asr2-ctc-int8_123.zip").writeBytes(dummyBytes(64))

      val keepDir = File(pluginsRoot, "qwen3-asr-0.6b-int8").apply { mkdirs() }
      File(keepDir, "conv_frontend.onnx").writeBytes(dummyBytes(2048))

      LocalAsrModelFiles.cleanupModelLeftovers(pluginsRoot, tmpRoot, "firered-asr2-ctc-int8")
      assertFalse(fireDir.exists())
      assertFalse(File(pluginsRoot, ".staging_firered-asr2-ctc-int8_abc").exists())
      assertFalse(File(tmpRoot, "firered-asr2-ctc-int8_123.zip").exists())
      assertTrue("Uninstalling one model must preserve other installed models", keepDir.exists())
    } finally {
      root.deleteRecursively()
    }
  }

  @Test
  fun qwen3ChunkWindowAndSanitizerHandleTruncatedLanguageHeaders() {
    assertEquals(20 to 4, LocalAsrModelFiles.resolveChunkWindowSec("qwen3-asr"))
    assertEquals(22 to 5, LocalAsrModelFiles.resolveChunkWindowSec("sensevoice"))
    assertEquals(24 to 5, LocalAsrModelFiles.resolveChunkWindowSec("firered-ctc"))
    assertEquals(20 to 4, LocalAsrModelFiles.resolveChunkWindowSec("zipformer-ctc"))

    assertEquals("", LocalAsrModelFiles.sanitizeAsrChunkText("language"))
    assertEquals("", LocalAsrModelFiles.sanitizeAsrChunkText("language Chinese"))
    assertEquals("", LocalAsrModelFiles.sanitizeAsrChunkText("language language"))
    assertEquals("你好", LocalAsrModelFiles.sanitizeAsrChunkText("language Chinese<asr_text>你好"))
    assertEquals("来尝试一下", LocalAsrModelFiles.sanitizeAsrChunkText("language language来尝试一下"))
    assertEquals("I love this language", LocalAsrModelFiles.sanitizeAsrChunkText("I love this language"))
    assertEquals(
      "就是这样好吧",
      LocalAsrModelFiles.sanitizeAsrChunkText("就是这样就是这样就是这样好吧"),
    )
    assertEquals("好想你，好想你", LocalAsrModelFiles.sanitizeAsrChunkText("好想你，好想你"))
    assertEquals("晚上好呀", LocalAsrModelFiles.sanitizeAsrChunkText("晚 上 好 呀"))
    assertEquals(
      "晚上好呀 就是这样好吧",
      LocalAsrModelFiles.sanitizeAsrChunkText("晚上好呀 就是这样好吧"),
    )
    assertEquals("你好，今天", LocalAsrModelFiles.sanitizeAsrChunkText("你好 ， 今天"))
    assertEquals("哈哈，好了。", LocalAsrModelFiles.sanitizeAsrChunkText("哈哈，，好了。。"))

    assertEquals("auto", LocalAsrModelFiles.normalizeSenseVoiceLanguage(null))
    assertEquals("yue", LocalAsrModelFiles.normalizeSenseVoiceLanguage(" YUE "))
    assertEquals("ja", LocalAsrModelFiles.normalizeSenseVoiceLanguage("ja"))
    assertEquals("auto", LocalAsrModelFiles.normalizeSenseVoiceLanguage("fr"))

    assertFalse(LocalAsrModelFiles.needsPunctuationRestoration("太短了"))
    assertTrue(LocalAsrModelFiles.needsPunctuationRestoration("今天晚上八点去吃火锅好不好"))
    assertTrue(LocalAsrModelFiles.needsPunctuationRestoration("今天买了3.5斤草莓和12:30去排练"))
    assertTrue(
      LocalAsrModelFiles.needsPunctuationRestoration(
        "今天去了公园散步然后又喝了一杯奶茶接着回中心准备晚上的公演和排练还顺便买了很多好吃的小零食带给队友，大家记得来看我啊晚上舞台见",
      ),
    )
    assertFalse(LocalAsrModelFiles.needsPunctuationRestoration("今天天气真好，我们晚上去吃火锅吧！"))

    val longRaw = "今天排练很开心大家都在认真准备新公演明天下午记得来看我们啊"
    val repeatedLong = longRaw.repeat(12)
    val parts = LocalAsrModelFiles.splitTextForPunctuation(repeatedLong, 180)
    assertTrue(parts.size >= 2)
    assertTrue(parts.all { it.length <= 180 })
    assertEquals(repeatedLong, parts.joinToString(""))

    assertTrue(LocalAsrModelFiles.isDigitalSilence(FloatArray(0)))
    assertTrue(LocalAsrModelFiles.isDigitalSilence(FloatArray(1600)))
    assertTrue(LocalAsrModelFiles.isDigitalSilence(FloatArray(1600) { 0.0002f }))
    assertFalse(LocalAsrModelFiles.isDigitalSilence(FloatArray(1600) { 0.05f }))
  }

  @Test
  fun rangeHeaderAndStaleTmpCleanupWorkReliably() {
    assertEquals(1024L, LocalAsrModelFiles.parseContentRangeTotal("bytes 100-1023/1024", 100L))
    assertEquals(2048L, LocalAsrModelFiles.parseContentRangeTotal("BYTES 0-511/2048", 0L))
    assertEquals(-1L, LocalAsrModelFiles.parseContentRangeTotal("bytes 101-1023/1024", 100L))
    assertEquals(-1L, LocalAsrModelFiles.parseContentRangeTotal("bytes */1024", 100L))
    assertEquals(-1L, LocalAsrModelFiles.parseContentRangeTotal("bytes 500-500/500", 500L))
    assertEquals(-1L, LocalAsrModelFiles.parseContentRangeTotal(null, 0L))

    val root = Files.createTempDirectory("asr_tmp_cleanup_test").toFile()
    try {
      val now = 1_700_000_000_000L
      val freshPart = File(root, "qwen3-asr-0.6b-int8.zip.part").apply {
        writeBytes(dummyBytes(256))
        setLastModified(now - 3_600_000L)
      }
      val freshMeta = File(root, "qwen3-asr-0.6b-int8.zip.part.meta").apply {
        writeText("https://example.com/a.zip\nabc")
        setLastModified(now - 3_600_000L)
      }
      val stalePart = File(root, "sensevoice-int8.zip.part").apply {
        writeBytes(dummyBytes(128))
        setLastModified(now - 48L * 3_600_000L)
      }
      val emptyPart = File(root, "zipformer-small.zip.part").apply {
        writeBytes(ByteArray(0))
        setLastModified(now)
      }
      val dlTmp = File(root, "dl_random.m4a").apply { writeBytes(dummyBytes(32)) }
      val cloudTmp = File(root, "cloud_random.wav").apply { writeBytes(dummyBytes(32)) }

      val removed = LocalAsrModelFiles.cleanupStaleTmpFiles(root, 24L * 3_600_000L, now)
      assertEquals(4, removed)
      assertTrue(freshPart.isFile)
      assertTrue(freshMeta.isFile)
      assertFalse(stalePart.exists())
      assertFalse(emptyPart.exists())
      assertFalse(dlTmp.exists())
      assertFalse(cloudTmp.exists())

      val pluginsRoot = File(root, "plugins").apply { mkdirs() }
      LocalAsrModelFiles.cleanupModelLeftovers(pluginsRoot, root, "qwen3-asr-0.6b-int8")
      assertFalse(freshPart.exists())
      assertFalse(freshMeta.exists())
    } finally {
      root.deleteRecursively()
    }
  }

  @Test
  fun funAsrNanoLayoutDiagnosticsLanguageAndChunkWindowWork() {
    assertEquals(20 to 4, LocalAsrModelFiles.resolveChunkWindowSec("funasr-nano"))
    assertEquals("中文", LocalAsrModelFiles.resolveFunAsrLanguage("zh"))
    assertEquals("粤语", LocalAsrModelFiles.resolveFunAsrLanguage(" YUE "))
    assertEquals("英文", LocalAsrModelFiles.resolveFunAsrLanguage("en"))
    assertEquals("日文", LocalAsrModelFiles.resolveFunAsrLanguage("ja"))
    assertEquals("韩文", LocalAsrModelFiles.resolveFunAsrLanguage("ko"))
    assertEquals("", LocalAsrModelFiles.resolveFunAsrLanguage("auto"))
    assertEquals("", LocalAsrModelFiles.resolveFunAsrLanguage(null))

    val root = Files.createTempDirectory("asr_funasr_test").toFile()
    try {
      val funZip = File(root, "funasr.zip")
      writeZip(
        funZip,
        mapOf(
          "encoder_adaptor.int8.onnx" to dummyBytes(2048),
          "llm.int8.onnx" to dummyBytes(2048),
          "embedding.int8.onnx" to dummyBytes(2048),
          "tokenizer/vocab.json" to "{}".toByteArray(),
          "tokenizer/tokenizer_config.json" to "{}".toByteArray(),
        ),
      )
      val stage = File(root, "plugins/.staging_funasr-nano-int8_1")
      LocalAsrModelFiles.extractZipSafely(funZip, stage)
      assertTrue(LocalAsrModelFiles.isModelDirReady(stage, "funasr-nano-int8"))

      File(stage, "encoder_adaptor.int8.onnx").delete()
      assertFalse(LocalAsrModelFiles.isModelDirReady(stage, "funasr-nano-int8"))
      assertTrue(LocalAsrModelFiles.diagnoseMissingFiles(stage, "funasr-nano-int8").contains("encoder_adaptor"))

      File(stage, "llm.int8.onnx").delete()
      File(stage, "embedding.int8.onnx").delete()
      File(stage, "tokenizer").deleteRecursively()
      val diag = LocalAsrModelFiles.diagnoseMissingFiles(stage, "funasr-nano-int8")
      assertTrue(diag.contains("llm"))
      assertTrue(diag.contains("embedding"))
      assertTrue(diag.contains("tokenizer"))
    } finally {
      root.deleteRecursively()
    }
  }

  @Test
  fun vadModelsValidateWithoutTokensAndPreferTenVadOverSilero() {
    val root = Files.createTempDirectory("asr_vad_test").toFile()
    try {
      val plugins = File(root, "plugins").apply { mkdirs() }
      assertNull(LocalAsrModelFiles.findInstalledVadModel(plugins))

      // 空 silero 目录应被识别为不完整且给出诊断
      val sileroDir = File(plugins, "vad-silero").apply { mkdirs() }
      assertFalse(LocalAsrModelFiles.isModelDirReady(sileroDir, "vad-silero"))
      assertTrue(LocalAsrModelFiles.diagnoseMissingFiles(sileroDir, "vad-silero").contains("silero_vad.onnx"))
      assertNull(LocalAsrModelFiles.findInstalledVadModel(plugins))

      // 仅安装 silero-vad
      File(sileroDir, "silero_vad.onnx").writeBytes(dummyBytes(2048))
      assertTrue(LocalAsrModelFiles.isModelDirReady(sileroDir, "vad-silero"))
      val onlySilero = LocalAsrModelFiles.findInstalledVadModel(plugins)
      assertNotNull(onlySilero)
      assertEquals("silero-vad", onlySilero!!.first)
      assertEquals("silero_vad.onnx", onlySilero.second.name)

      // 同时安装 ten-vad，应优先选择 ten-vad
      val tenDir = File(plugins, "vad-ten-int8").apply { mkdirs() }
      File(tenDir, "model.int8.onnx").writeBytes(dummyBytes(2048))
      assertTrue(LocalAsrModelFiles.isModelDirReady(tenDir, "vad-ten-int8"))
      val preferred = LocalAsrModelFiles.findInstalledVadModel(plugins)
      assertNotNull(preferred)
      assertEquals("ten-vad", preferred!!.first)
      assertEquals("model.int8.onnx", preferred.second.name)
    } finally {
      root.deleteRecursively()
    }
  }
}

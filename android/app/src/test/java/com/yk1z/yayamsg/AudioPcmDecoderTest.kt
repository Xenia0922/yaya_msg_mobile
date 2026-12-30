package com.yk1z.yayamsg

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

class AudioPcmDecoderTest {
  @Test
  fun downmixStereoToMonoAveragesChannels() {
    val stereo = shortArrayOf(1000, -1000, 4000, 2000, -3000, -1000)
    val mono = AudioPcmDecoder.downmixToMono(stereo, stereo.size, 2)
    assertEquals(3, mono.size)
    assertEquals(0.toShort(), mono[0])
    assertEquals(3000.toShort(), mono[1])
    assertEquals((-2000).toShort(), mono[2])
  }

  @Test
  fun resample48kAnd8kTo16kProducesExpectedLength() {
    val samples48k = ShortArray(4800) { 16384 }
    val outFrom48 = AudioPcmDecoder.downmixAndResampleTo16k(samples48k, samples48k.size, 48000, 1)
    assertEquals(1600, outFrom48.size)
    assertEquals(0.5f, outFrom48[0], 0.01f)

    val samples8k = ShortArray(800) { -16384 }
    val outFrom8 = AudioPcmDecoder.downmixAndResampleTo16k(samples8k, samples8k.size, 8000, 1)
    assertEquals(1600, outFrom8.size)
    assertEquals(-0.5f, outFrom8[10], 0.01f)
  }

  @Test
  fun encodeWavHasValidRiffHeaderAndPayload() {
    val floats = floatArrayOf(0f, 0.5f, -0.5f, 1.0f)
    val wav = AudioPcmDecoder.encodeFloatPcmToWavBytes(floats, 16000)
    assertEquals(44 + floats.size * 2, wav.size)
    assertEquals("RIFF", String(wav, 0, 4, Charsets.US_ASCII))
    assertEquals("WAVE", String(wav, 8, 4, Charsets.US_ASCII))
    assertEquals("fmt ", String(wav, 12, 4, Charsets.US_ASCII))
    assertEquals("data", String(wav, 36, 4, Charsets.US_ASCII))

    val bb = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN)
    assertEquals(36 + 8, bb.getInt(4))
    assertEquals(1.toShort(), bb.getShort(20))
    assertEquals(1.toShort(), bb.getShort(22))
    assertEquals(16000, bb.getInt(24))
    assertEquals(8, bb.getInt(40))
    assertTrue(bb.getShort(46) > 15000)
  }

  @Test
  fun splitLongAudioLeavesShortIntactAndSplitsAtSilenceValley() {
    val sr = 16000
    val shortClip = FloatArray(20 * sr) { 0.25f }
    val shortChunks = AudioPcmDecoder.splitLongAudioBySilence(shortClip, sr, maxChunkSec = 28)
    assertEquals(1, shortChunks.size)
    assertEquals(shortClip.size, shortChunks[0].size)

    // 60 秒语音，分别在 24.0s~24.4s 与 49.0s~49.4s 放入静音谷，验证在静音谷处切分且总长度无损失
    val longClip = FloatArray(60 * sr) { 0.35f }
    for (i in (24 * sr) until (24 * sr + sr * 4 / 10)) longClip[i] = 0f
    for (i in (49 * sr) until (49 * sr + sr * 4 / 10)) longClip[i] = 0f

    val chunks = AudioPcmDecoder.splitLongAudioBySilence(longClip, sr, maxChunkSec = 28, searchWindowSec = 6)
    assertEquals(3, chunks.size)
    assertEquals(longClip.size, chunks.sumOf { it.size })
    assertTrue("首段应在 24s 静音谷附近切分", chunks[0].size in (23 * sr)..(25 * sr))
    assertTrue("每段均不超过 28s 上限", chunks.all { it.size <= 28 * sr })
  }

  @Test
  fun preprocessSpeechPcmRemovesDcOffsetBoostsQuietVoiceAndCapsPeak() {
    val quietWithDc = FloatArray(16000) { i ->
      val ac = if (i % 20 < 10) 0.02f else -0.02f
      0.15f + ac
    }
    val processed = AudioPcmDecoder.preprocessSpeechPcm(quietWithDc, 16000)
    var sum = 0.0
    var maxAbs = 0f
    for (v in processed) {
      sum += v
      val a = kotlin.math.abs(v)
      if (a > maxAbs) maxAbs = a
    }
    val meanAfter = kotlin.math.abs(sum / processed.size)
    assertTrue("直流偏置应被去除，残余均值=$meanAfter", meanAfter < 0.001)
    assertTrue("低音量语音应被抬升且不削波，峰值=$maxAbs", maxAbs in 0.08f..0.95f)

    // 纯数字静音不应被放大底噪
    val silent = FloatArray(8000) { 0.0001f }
    val processedSilent = AudioPcmDecoder.preprocessSpeechPcm(silent, 16000)
    assertTrue(processedSilent.all { kotlin.math.abs(it) < 0.001f })
  }

  @Test
  fun preprocessSpeechPcmTrimsLongOuterSilenceWithSafetyMargins() {
    val sr = 16000
    val raw = FloatArray(7 * sr) // 3s 静音 + 1s 语音 + 3s 静音
    for (i in (3 * sr) until (4 * sr)) {
      raw[i] = if (i % 32 < 16) 0.15f else -0.15f
    }
    val trimmed = AudioPcmDecoder.preprocessSpeechPcm(raw, sr)
    // 原长 7s -> 保留 1s 语音 + >=0.25s 前置 + >=0.30s 尾余量，应显著缩短且绝不裁掉语音
    assertTrue("应裁去多余首尾静音，实际长度=${trimmed.size}", trimmed.size in (sr + 8000)..(2 * sr + 2000))
    val padded = AudioPcmDecoder.padSilence(FloatArray(100) { 0.5f }, 1600, 3200)
    assertEquals(4900, padded.size)
    assertEquals(0f, padded[0], 0.0001f)
    assertEquals(0.5f, padded[1650], 0.0001f)
    assertEquals(0f, padded[4899], 0.0001f)
  }

  @Test
  fun downsample48kTo16kSuppressesHighFreqAliasing() {
    // 16kHz 周期性振荡（+20000, -20000, 0）在 48kHz->16kHz 下每 3 采样均值应完全抵消
    val sr48Triple = ShortArray(4800) { i ->
      when (i % 3) {
        0 -> 20000
        1 -> -20000
        else -> 0
      }
    }
    val out = AudioPcmDecoder.downmixAndResampleTo16k(sr48Triple, sr48Triple.size, 48000, 1)
    assertEquals(1600, out.size)
    val maxAliased = out.maxOf { kotlin.math.abs(it) }
    assertTrue("高频分量应被盒式均摊抑制，max=$maxAliased", maxAliased < 0.05f)
  }

  @Test
  fun splitLongAudioPrefersSustainedPauseOverShortConsonantDip() {
    val sr = 16000
    val clip = FloatArray(30 * sr) { 0.30f }
    // 23.0s 处的 60ms 短暂清音谷（应被忽略）
    for (i in (23 * sr) until (23 * sr + sr * 6 / 100)) clip[i] = 0f
    // 26.2s~26.5s 处的 300ms 持续停顿（应在此切分）
    for (i in (26 * sr + sr * 2 / 10) until (26 * sr + sr * 5 / 10)) clip[i] = 0f

    val chunks = AudioPcmDecoder.splitLongAudioBySilence(clip, sr, maxChunkSec = 28, searchWindowSec = 6)
    assertEquals(2, chunks.size)
    assertEquals(clip.size, chunks.sumOf { it.size })
    val cutSec = chunks[0].size.toDouble() / sr
    assertTrue("应在 26.2s~26.5s 持续停顿处切分而非 23s 短谷，实际 cutSec=$cutSec", cutSec in 26.15..26.55)
  }

  @Test
  fun preprocessSpeechPcmTrimsOuterLowLevelBackgroundHum() {
    val sr = 16000
    val raw = FloatArray(7 * sr) { i ->
      // 稳态 0.004 低电平背景底噪
      if (i % 40 < 20) 0.004f else -0.004f
    }
    // 中间 3s~4s 叠加有效语音
    for (i in (3 * sr) until (4 * sr)) {
      raw[i] = if (i % 32 < 16) 0.15f else -0.15f
    }
    val trimmed = AudioPcmDecoder.preprocessSpeechPcm(raw, sr)
    assertTrue("应裁去首尾稳态低电平底噪并保留语音，实际长度=${trimmed.size}", trimmed.size in (sr + 8000)..(2 * sr + 2000))
  }

  @Test
  fun mergeVadSpeechSegmentsMergesShortPreservesOffsetsAndSplitsOversized() {
    val sr = 16000
    val seg1 = (1 * sr).toLong() to FloatArray(2 * sr) { 0.2f } // 1s..3s
    val seg2 = (3 * sr + sr * 3 / 10).toLong() to FloatArray(2 * sr) { 0.3f } // 3.3s..5.3s (gap 0.3s)
    val seg3 = (6 * sr).toLong() to FloatArray(2 * sr) { 0.4f } // 6s..8s (gap 0.7s -> capped to 0.5s)
    // 超长单段 10s（maxChunkSec=6，将在静音谷切分）
    val bigPcm = FloatArray(10 * sr) { 0.25f }
    for (i in (5 * sr) until (5 * sr + sr * 4 / 10)) bigPcm[i] = 0f
    val seg4 = (10 * sr).toLong() to bigPcm

    val merged = AudioPcmDecoder.mergeVadSpeechSegments(
      segments = listOf(seg1, seg2, seg3, seg4),
      sampleRate = sr,
      maxChunkSec = 8,
    )
    assertTrue("超长段应被切分且短段应合并，实际段数=${merged.size}", merged.size == 3)
    assertEquals((1 * sr).toLong(), merged[0].first)
    // 2s + 0.3s(gap) + 2s + 0.5s(capped gap) + 2s = 6.8s
    assertEquals((6.8 * sr).toInt(), merged[0].second.size)
    // 验证 padding 为 0
    assertEquals(0f, merged[0].second[2 * sr + 100], 0.0001f)
    // 超长段切分后起始偏移准确
    assertEquals((10 * sr).toLong(), merged[1].first)
    assertEquals((10 * sr).toLong() + merged[1].second.size.toLong(), merged[2].first)
    assertEquals(bigPcm.size, merged[1].second.size + merged[2].second.size)
    assertTrue(merged.all { it.second.size <= 8 * sr })
  }
}

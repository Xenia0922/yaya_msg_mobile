package com.yk1z.yayamsg

import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * 纯原生音频解码与重采样工具：
 * 将 Android 支持的任意音频容器（AMR/AAC/M4A/MP3/MP4/OGG/WAV）解码为 16kHz 单声道 Float PCM（-1f..1f），
 * 并提供标准 16kHz Mono PCM16 WAV 编码（供云端 BYOK 兼容 .amr 语音）。
 */
object AudioPcmDecoder {
  const val TARGET_SAMPLE_RATE = 16000
  private const val MAX_OUTPUT_SAMPLES = TARGET_SAMPLE_RATE * 300 // 最多 5 分钟，防 OOM
  private const val DECODE_TIMEOUT_US = 10_000L
  private const val DECODE_HARD_TIMEOUT_MS = 20_000L
  private const val MAX_POST_EOS_EMPTY_POLLS = 200

  fun decodeTo16kMonoFloat(inputFile: File): FloatArray {
    if (!inputFile.isFile || inputFile.length() <= 0L) {
      throw IllegalArgumentException("音频文件不存在或为空")
    }
    val extractor = MediaExtractor()
    var codec: MediaCodec? = null
    try {
      extractor.setDataSource(inputFile.absolutePath)
      var audioTrack = -1
      var trackFormat: MediaFormat? = null
      for (i in 0 until extractor.trackCount) {
        val fmt = extractor.getTrackFormat(i)
        val mime = fmt.getString(MediaFormat.KEY_MIME) ?: continue
        if (mime.startsWith("audio/")) {
          audioTrack = i
          trackFormat = fmt
          break
        }
      }
      if (audioTrack < 0 || trackFormat == null) {
        throw IllegalStateException("未在文件中找到音频轨")
      }
      extractor.selectTrack(audioTrack)
      val mime = trackFormat.getString(MediaFormat.KEY_MIME)!!
      var sampleRate =
        if (trackFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
          trackFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        } else {
          TARGET_SAMPLE_RATE
        }
      var channelCount =
        if (trackFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
          trackFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        } else {
          1
        }

      codec = MediaCodec.createDecoderByType(mime)
      codec.configure(trackFormat, null, null, 0)
      codec.start()

      val bufferInfo = MediaCodec.BufferInfo()
      val monoChunks = ArrayList<ShortArray>()
      var totalMonoFrames = 0
      var sawInputEos = false
      var sawOutputEos = false
      var maxInputFrames =
        (MAX_OUTPUT_SAMPLES.toLong() * sampleRate.coerceAtLeast(8000) / TARGET_SAMPLE_RATE).toInt()
      var capturedSourceSampleRate = sampleRate
      val deadlineMs = System.currentTimeMillis() + DECODE_HARD_TIMEOUT_MS
      var postEosEmptyPolls = 0

      while (!sawOutputEos) {
        if (System.currentTimeMillis() > deadlineMs) break
        if (!sawInputEos) {
          val inIdx = codec.dequeueInputBuffer(DECODE_TIMEOUT_US)
          if (inIdx >= 0) {
            val inBuf = codec.getInputBuffer(inIdx)
            if (inBuf != null) {
              val readBytes = extractor.readSampleData(inBuf, 0)
              if (readBytes < 0) {
                codec.queueInputBuffer(inIdx, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                sawInputEos = true
              } else {
                val pts = extractor.sampleTime
                codec.queueInputBuffer(inIdx, 0, readBytes, pts.coerceAtLeast(0L), 0)
                extractor.advance()
              }
            }
          }
        }

        val outIdx = codec.dequeueOutputBuffer(bufferInfo, DECODE_TIMEOUT_US)
        when {
          outIdx == MediaCodec.INFO_TRY_AGAIN_LATER -> {
            if (sawInputEos && ++postEosEmptyPolls > MAX_POST_EOS_EMPTY_POLLS) {
              break
            }
          }
          outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
            val outFmt = codec.outputFormat
            if (outFmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
              sampleRate = outFmt.getInteger(MediaFormat.KEY_SAMPLE_RATE)
              capturedSourceSampleRate = sampleRate
              maxInputFrames =
                (MAX_OUTPUT_SAMPLES.toLong() * sampleRate.coerceAtLeast(8000) / TARGET_SAMPLE_RATE).toInt()
            }
            if (outFmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
              channelCount = outFmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            }
          }
          outIdx >= 0 -> {
            postEosEmptyPolls = 0
            val outBuf = codec.getOutputBuffer(outIdx)
            if (outBuf != null && bufferInfo.size > 0) {
              outBuf.position(bufferInfo.offset)
              outBuf.limit(bufferInfo.offset + bufferInfo.size)
              val shortSlice = outBuf.slice().order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
              val shorts = ShortArray(shortSlice.remaining())
              shortSlice.get(shorts)
              val mono = downmixToMono(shorts, shorts.size, channelCount.coerceAtLeast(1))
              if (mono.isNotEmpty()) {
                monoChunks.add(mono)
                totalMonoFrames += mono.size
              }
            }
            val eos = (bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0
            codec.releaseOutputBuffer(outIdx, false)
            if (eos || totalMonoFrames >= maxInputFrames) {
              sawOutputEos = true
            }
          }
        }
      }

      if (totalMonoFrames == 0) {
        return FloatArray(0)
      }
      val allMono = ShortArray(totalMonoFrames)
      var offset = 0
      for (chunk in monoChunks) {
        System.arraycopy(chunk, 0, allMono, offset, chunk.size)
        offset += chunk.size
      }
      return resampleLinearTo16kFloat(allMono, allMono.size, capturedSourceSampleRate)
    } finally {
      try {
        codec?.stop()
      } catch (_: Throwable) {}
      try {
        codec?.release()
      } catch (_: Throwable) {}
      try {
        extractor.release()
      } catch (_: Throwable) {}
    }
  }

  fun downmixToMono(interleaved: ShortArray, sampleCount: Int, channelCount: Int): ShortArray {
    if (sampleCount <= 0 || channelCount <= 0) return ShortArray(0)
    val count = min(sampleCount, interleaved.size)
    if (channelCount == 1) {
      return if (count == interleaved.size) interleaved.copyOf() else interleaved.copyOf(count)
    }
    val frames = count / channelCount
    if (frames <= 0) return ShortArray(0)
    val mono = ShortArray(frames)
    for (f in 0 until frames) {
      var sum = 0L
      val base = f * channelCount
      for (ch in 0 until channelCount) {
        sum += interleaved[base + ch].toLong()
      }
      mono[f] = (sum / channelCount).toInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
    }
    return mono
  }

  fun downmixAndResampleTo16k(
    pcm16: ShortArray,
    sampleCount: Int,
    sampleRate: Int,
    channelCount: Int,
  ): FloatArray {
    val mono = downmixToMono(pcm16, sampleCount, channelCount.coerceAtLeast(1))
    return resampleLinearTo16kFloat(mono, mono.size, sampleRate)
  }

  fun resampleLinearTo16kFloat(mono: ShortArray, frameCount: Int, sourceSampleRate: Int): FloatArray {
    val len = min(frameCount, mono.size)
    if (len <= 0 || sourceSampleRate <= 0) return FloatArray(0)
    if (sourceSampleRate == TARGET_SAMPLE_RATE) {
      val capped = min(len, MAX_OUTPUT_SAMPLES)
      val out = FloatArray(capped)
      for (i in 0 until capped) {
        out[i] = mono[i] / 32768.0f
      }
      return out
    }
    val outLen =
      min(
        MAX_OUTPUT_SAMPLES,
        ((len.toLong() * TARGET_SAMPLE_RATE) / sourceSampleRate).toInt().coerceAtLeast(1),
      )
    val out = FloatArray(outLen)
    if (len == 1) {
      val v = mono[0] / 32768.0f
      for (i in 0 until outLen) out[i] = v
      return out
    }
    val step = sourceSampleRate.toDouble() / TARGET_SAMPLE_RATE.toDouble()
    if (sourceSampleRate > TARGET_SAMPLE_RATE) {
      // 降采样采用面积加权盒式均值，抑制 >8kHz 高频能量折叠混叠
      for (i in 0 until outLen) {
        val srcStart = i * step
        val srcEnd = (i + 1) * step
        val first = floor(srcStart).toInt().coerceIn(0, len - 1)
        val last = ceil(srcEnd).toInt().coerceIn(first + 1, len)
        var acc = 0.0
        var weightSum = 0.0
        for (j in first until last) {
          val w = min((j + 1).toDouble(), srcEnd) - max(j.toDouble(), srcStart)
          if (w > 0.0) {
            acc += (mono[j] / 32768.0) * w
            weightSum += w
          }
        }
        out[i] = if (weightSum > 0.0) (acc / weightSum).toFloat() else mono[first] / 32768.0f
      }
      return out
    }
    for (i in 0 until outLen) {
      val srcPos = i * step
      val idx0 = srcPos.toInt().coerceIn(0, len - 1)
      val idx1 = min(idx0 + 1, len - 1)
      val frac = (srcPos - idx0).toFloat()
      val s0 = mono[idx0] / 32768.0f
      val s1 = mono[idx1] / 32768.0f
      out[i] = s0 + (s1 - s0) * frac
    }
    return out
  }

  /**
   * 统一语音前端预处理（去直流偏置 -> 轻度自适应增益/削峰保护 -> 首尾长静音安全裁剪），
   * 同时造福 FireRed / SenseVoice / Zipformer / Qwen3 与云端 ASR。
   */
  fun preprocessSpeechPcm(samples: FloatArray, sampleRate: Int = TARGET_SAMPLE_RATE): FloatArray {
    if (samples.isEmpty()) return samples
    val sr = sampleRate.coerceAtLeast(8000)
    var sum = 0.0
    for (s in samples) {
      sum += s.toDouble()
    }
    val mean = (sum / samples.size).toFloat()

    val out = FloatArray(samples.size)
    var peak = 0f
    var sumSq = 0.0
    for (i in samples.indices) {
      val v = samples[i] - mean
      out[i] = v
      val a = abs(v)
      if (a > peak) peak = a
      sumSq += v.toDouble() * v.toDouble()
    }

    val rms = sqrt(sumSq / out.size)
    if (peak >= 0.0025f && rms >= 0.0008) {
      val desiredGain = (0.10 / rms).toFloat()
      val safeGain = min(desiredGain, min(12.0f, 0.92f / peak))
      if (safeGain > 1.05f) {
        for (i in out.indices) {
          out[i] = (out[i] * safeGain).coerceIn(-0.95f, 0.95f)
        }
      } else if (peak > 0.98f) {
        val attenuate = 0.95f / peak
        for (i in out.indices) {
          out[i] = out[i] * attenuate
        }
      }
    }

    if (out.size > (sr * 1.2).toInt()) {
      val frame = (sr / 20).coerceAtLeast(80)
      val numFrames = out.size / frame
      if (numFrames > 0) {
        val frameRms = DoubleArray(numFrames)
        for (f in 0 until numFrames) {
          val base = f * frame
          var frameSumSq = 0.0
          for (i in base until base + frame) {
            val v = out[i].toDouble()
            frameSumSq += v * v
          }
          frameRms[f] = sqrt(frameSumSq / frame)
        }
        val sortedRms = frameRms.copyOf()
        sortedRms.sort()
        val noiseFloor = sortedRms[(numFrames * 15) / 100]
        val threshold = if (noiseFloor > 0.015) {
          0.003
        } else {
          max(0.003, min(0.020, noiseFloor * 2.2))
        }
        var firstActive = -1
        var lastActive = -1
        for (f in 0 until numFrames) {
          if (frameRms[f] >= threshold) {
            if (firstActive < 0) firstActive = f
            lastActive = f
          }
        }
        if (firstActive >= 0 && lastActive >= firstActive) {
          val trimStart = max(0, firstActive * frame - (sr * 0.25).toInt())
          val trimEnd = min(out.size, (lastActive + 1) * frame + (sr * 0.30).toInt())
          if (trimEnd > trimStart && out.size - (trimEnd - trimStart) >= (sr * 0.3).toInt()) {
            return out.copyOfRange(trimStart, trimEnd)
          }
        }
      }
    }
    return out
  }

  fun padSilence(samples: FloatArray, leadSamples: Int, tailSamples: Int): FloatArray {
    val safeLead = leadSamples.coerceAtLeast(0)
    val safeTail = tailSamples.coerceAtLeast(0)
    if (safeLead == 0 && safeTail == 0) return samples
    val out = FloatArray(safeLead + samples.size + safeTail)
    if (samples.isNotEmpty()) {
      System.arraycopy(samples, 0, out, safeLead, samples.size)
    }
    return out
  }

  fun encodeFloatPcmToWavBytes(samples: FloatArray, sampleRate: Int = TARGET_SAMPLE_RATE): ByteArray {
    val sr = sampleRate.coerceAtLeast(8000)
    val dataBytes = samples.size * 2
    val out = ByteArrayOutputStream(44 + dataBytes)
    fun writeAscii(text: String) {
      out.write(text.toByteArray(Charsets.US_ASCII))
    }
    fun writeIntLE(v: Int) {
      out.write(v and 0xFF)
      out.write((v ushr 8) and 0xFF)
      out.write((v ushr 16) and 0xFF)
      out.write((v ushr 24) and 0xFF)
    }
    fun writeShortLE(v: Int) {
      out.write(v and 0xFF)
      out.write((v ushr 8) and 0xFF)
    }

    writeAscii("RIFF")
    writeIntLE(36 + dataBytes)
    writeAscii("WAVE")
    writeAscii("fmt ")
    writeIntLE(16) // PCM chunk size
    writeShortLE(1) // AudioFormat = 1 (PCM)
    writeShortLE(1) // NumChannels = 1
    writeIntLE(sr)
    writeIntLE(sr * 2) // ByteRate
    writeShortLE(2) // BlockAlign
    writeShortLE(16) // BitsPerSample
    writeAscii("data")
    writeIntLE(dataBytes)

    val bb = ByteBuffer.allocate(dataBytes).order(ByteOrder.LITTLE_ENDIAN)
    for (s in samples) {
      val clamped = s.coerceIn(-1.0f, 1.0f)
      val pcm = (clamped * 32767.0f).toInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
      bb.putShort(pcm)
    }
    out.write(bb.array())
    return out.toByteArray()
  }

  /**
   * 超过 maxChunkSec（默认 28 秒）的长语音按静音能量谷切分为多个连续片段，
   * 防止离线 LLM / CTC 模型长序列衰减或内存峰飙升，同时尽量避免从字词正中间硬切。
   */
  fun splitLongAudioBySilence(
    samples: FloatArray,
    sampleRate: Int = TARGET_SAMPLE_RATE,
    maxChunkSec: Int = 28,
    searchWindowSec: Int = 6,
  ): List<FloatArray> {
    if (samples.isEmpty()) return emptyList()
    val sr = sampleRate.coerceAtLeast(8000)
    val maxSamples = maxChunkSec.coerceAtLeast(5) * sr
    if (samples.size <= maxSamples) return listOf(samples)

    val minChunkSec = (maxChunkSec - searchWindowSec).coerceAtLeast(3)
    val minSamples = minChunkSec * sr
    val frameSamples = (sr * 24 / 100).coerceAtLeast(320) // 240ms sustained pause window
    val hopSamples = (sr / 25).coerceAtLeast(160) // 40ms

    val chunks = ArrayList<FloatArray>()
    var start = 0
    while (start < samples.size) {
      if (samples.size - start <= maxSamples) {
        chunks.add(samples.copyOfRange(start, samples.size))
        break
      }
      val windowStart = (start + minSamples).coerceAtMost(samples.size - 1)
      val windowEnd = (start + maxSamples).coerceAtMost(samples.size)
      var bestCut = windowEnd
      var minAvgEnergy = Double.MAX_VALUE

      var pos = windowStart
      while (pos + frameSamples <= windowEnd) {
        var sumSq = 0.0
        for (i in pos until pos + frameSamples) {
          val v = samples[i].toDouble()
          sumSq += v * v
        }
        val avgEnergy = sumSq / frameSamples
        if (avgEnergy < minAvgEnergy) {
          minAvgEnergy = avgEnergy
          bestCut = (pos + frameSamples / 2).coerceIn(start + 1, windowEnd)
        }
        pos += hopSamples
      }

      if (bestCut <= start) bestCut = windowEnd
      chunks.add(samples.copyOfRange(start, bestCut))
      start = bestCut
    }
    return chunks
  }

  /**
   * 合并 VAD 检测出的短语音段，减少长语音的碎片化调用同时确保切分点落在真实停顿边界；
   * 若单段超过 maxChunkSec，则继续通过静音谷切分并保持精确的 startSample 偏移。
   */
  fun mergeVadSpeechSegments(
    segments: List<Pair<Long, FloatArray>>,
    sampleRate: Int = TARGET_SAMPLE_RATE,
    maxChunkSec: Int = 20,
    @Suppress("UNUSED_PARAMETER") minGapSec: Double = 0.25,
  ): List<Pair<Long, FloatArray>> {
    if (segments.isEmpty()) return emptyList()
    val sr = sampleRate.coerceAtLeast(8000)
    val maxSamples = maxChunkSec.coerceAtLeast(5) * sr
    val maxPadSamples = (sr / 2).toLong()

    val valid = segments.filter { it.second.isNotEmpty() }.sortedBy { it.first }
    if (valid.isEmpty()) return emptyList()

    val merged = ArrayList<Pair<Long, FloatArray>>()
    var curStart = 0L
    var curEnd = 0L
    val curParts = ArrayList<FloatArray>()
    var curLen = 0

    fun flushCurrent() {
      if (curParts.isEmpty() || curLen <= 0) return
      val combined = if (curParts.size == 1) {
        curParts[0]
      } else {
        val out = FloatArray(curLen)
        var offset = 0
        for (p in curParts) {
          System.arraycopy(p, 0, out, offset, p.size)
          offset += p.size
        }
        out
      }
      merged.add(curStart to combined)
      curParts.clear()
      curLen = 0
    }

    for ((segStartRaw, segPcm) in valid) {
      val segStart = segStartRaw.coerceAtLeast(0L)
      if (segPcm.size > maxSamples) {
        flushCurrent()
        val subChunks = splitLongAudioBySilence(
          samples = segPcm,
          sampleRate = sr,
          maxChunkSec = maxChunkSec,
        )
        var localOffset = 0L
        for (sub in subChunks) {
          if (sub.isNotEmpty()) {
            merged.add((segStart + localOffset) to sub)
            localOffset += sub.size.toLong()
          }
        }
        continue
      }

      if (curParts.isEmpty()) {
        curStart = segStart
        curEnd = segStart + segPcm.size.toLong()
        curParts.add(segPcm)
        curLen = segPcm.size
        continue
      }

      val gapSamples = (segStart - curEnd).coerceAtLeast(0L)
      val padSamples = min(gapSamples, maxPadSamples).toInt()
      if (curLen + padSamples + segPcm.size <= maxSamples) {
        if (padSamples > 0) {
          curParts.add(FloatArray(padSamples))
          curLen += padSamples
        }
        curParts.add(segPcm)
        curLen += segPcm.size
        curEnd = max(curEnd, segStart + segPcm.size.toLong())
      } else {
        flushCurrent()
        curStart = segStart
        curEnd = segStart + segPcm.size.toLong()
        curParts.add(segPcm)
        curLen = segPcm.size
      }
    }
    flushCurrent()
    return merged
  }
}

package com.yk1z.yayamsg

import android.net.Uri
import com.google.android.exoplayer2.C
import com.google.android.exoplayer2.upstream.BaseDataSource
import com.google.android.exoplayer2.upstream.DataSource
import com.google.android.exoplayer2.upstream.DataSpec
import java.io.IOException
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.LinkedBlockingDeque
import java.util.concurrent.TimeUnit

/**
 * Single-connection live FLV fan-out hub shared between [OnMicRecorderService] and
 * [LiveExoView].
 *
 * When a member's on-mic stream is being recorded, the service holds the sole upstream
 * RTMP/HTTP connection and pushes FLV audio/script tags here. Any foreground or mini-capsule
 * [LiveExoView] playing the same stream URL attaches a [Subscriber] (via [HubDataSource])
 * instead of opening a second upstream CDN socket, avoiding concurrent-session kicks and
 * eliminating reconnect stutter across screen <-> capsule transitions.
 */
internal class OnMicStreamHub {

  interface HubListener {
    fun onHubReady(sessionId: String, url: String)
    fun onHubStopping(sessionId: String, url: String)
  }

  private val lock = Any()
  private var activeSessionId: String = ""
  private var activeUrls: HashSet<String> = HashSet()
  private var activeMemberId: String = ""
  private var activeMode: String = ""
  private var feedReady: Boolean = false
  private var preamble: ByteArray? = null
  private var latestScriptTag: ByteArray? = null
  private var latestSeqHeaderTag: ByteArray? = null

  private val subscribers = CopyOnWriteArraySet<Subscriber>()
  private val listeners = CopyOnWriteArraySet<HubListener>()

  fun addListener(listener: HubListener) {
    listeners.add(listener)
  }

  fun removeListener(listener: HubListener) {
    listeners.remove(listener)
  }

  fun beginFeed(sessionId: String, url: String, memberId: String, mode: String) {
    val cleanUrl = url.trim()
    synchronized(lock) {
      closeSubscribersLocked()
      activeSessionId = sessionId
      activeUrls = hashSetOf(cleanUrl)
      activeMemberId = memberId
      activeMode = mode
      feedReady = false
      preamble = null
      latestScriptTag = null
      latestSeqHeaderTag = null
    }
  }

  fun addUrlAlias(sessionId: String, newUrl: String) {
    val clean = newUrl.trim()
    if (clean.isEmpty()) return
    synchronized(lock) {
      if (activeSessionId == sessionId) {
        activeUrls.add(clean)
      }
    }
  }

  fun setPreamble(bytes: ByteArray) {
    synchronized(lock) {
      preamble = bytes.copyOf()
    }
  }

  fun publishScriptTag(rawTagBytes: ByteArray) {
    if (rawTagBytes.isEmpty()) return
    synchronized(lock) {
      latestScriptTag = rawTagBytes.copyOf()
      for (sub in subscribers) {
        sub.offer(rawTagBytes)
      }
    }
  }

  fun publishSequenceHeader(rawTagBytes: ByteArray) {
    if (rawTagBytes.isEmpty()) return
    val readyNotifyUrl: String?
    val sid: String
    synchronized(lock) {
      val copy = rawTagBytes.copyOf()
      latestSeqHeaderTag = copy
      for (sub in subscribers) {
        sub.offer(copy)
      }
      if (!feedReady && preamble != null && activeUrls.isNotEmpty()) {
        feedReady = true
        sid = activeSessionId
        readyNotifyUrl = activeUrls.firstOrNull()
      } else {
        sid = ""
        readyNotifyUrl = null
      }
    }
    if (readyNotifyUrl != null) {
      for (listener in listeners) {
        try {
          listener.onHubReady(sid, readyNotifyUrl)
        } catch (_: Throwable) {
        }
      }
    }
  }

  /**
   * Marks the feed ready for audio codecs that carry their format in every FLV audio tag header
   * instead of an out-of-band sequence header (MP3). The existing AAC path through
   * [publishSequenceHeader] is untouched.
   *
   * @param configTagBytes optional extra tag that late-joining subscribers must receive before
   * live audio tags. MP3 passes `null`: its format (sound format / sample rate / channel layout)
   * is repeated in each audio tag, so replaying a stale audio frame would inject an old timestamp.
   * @return true when the feed is ready and [HubDataSource] subscribers can attach.
   */
  fun publishAudioConfig(configTagBytes: ByteArray? = null): Boolean {
    val readyNotifyUrl: String?
    val sid: String
    var ready: Boolean
    synchronized(lock) {
      if (configTagBytes != null && configTagBytes.isNotEmpty()) {
        val copy = configTagBytes.copyOf()
        latestSeqHeaderTag = copy
        for (sub in subscribers) {
          sub.offer(copy)
        }
      }
      if (!feedReady && preamble != null && activeUrls.isNotEmpty()) {
        feedReady = true
        sid = activeSessionId
        readyNotifyUrl = activeUrls.firstOrNull()
      } else {
        sid = ""
        readyNotifyUrl = null
      }
      ready = feedReady
    }
    if (readyNotifyUrl != null) {
      for (listener in listeners) {
        try {
          listener.onHubReady(sid, readyNotifyUrl)
        } catch (_: Throwable) {
        }
      }
    }
    return ready
  }

  fun publishLiveTag(rawTagBytes: ByteArray) {
    if (rawTagBytes.isEmpty()) return
    synchronized(lock) {
      for (sub in subscribers) {
        sub.offer(rawTagBytes)
      }
    }
  }

  fun notifyStopping(sessionId: String) {
    val urlsToNotify: List<String>
    synchronized(lock) {
      if (activeSessionId != sessionId) return
      feedReady = false
      urlsToNotify = activeUrls.toList()
    }
    for (u in urlsToNotify) {
      for (listener in listeners) {
        try {
          listener.onHubStopping(sessionId, u)
        } catch (_: Throwable) {
        }
      }
    }
  }

  fun endFeed(sessionId: String) {
    synchronized(lock) {
      if (activeSessionId != sessionId) return
      activeSessionId = ""
      activeUrls.clear()
      activeMemberId = ""
      activeMode = ""
      feedReady = false
      preamble = null
      latestScriptTag = null
      latestSeqHeaderTag = null
      closeSubscribersLocked()
    }
  }

  fun isFeedReadyForUrl(url: String?): Boolean {
    val clean = url?.trim().orEmpty()
    if (clean.isEmpty()) return false
    synchronized(lock) {
      return feedReady && activeUrls.contains(clean) && preamble != null
    }
  }

  fun openSubscriberForUrl(url: String?): Subscriber? {
    val clean = url?.trim().orEmpty()
    if (clean.isEmpty()) return null
    synchronized(lock) {
      if (!activeUrls.contains(clean)) return null
      val header = preamble ?: return null
      val seq = latestSeqHeaderTag
      val script = latestScriptTag
      // Require FLV header; if sequence header already arrived, replay it first so late joiners decode immediately.
      val sub = Subscriber(this)
      sub.offer(header)
      if (script != null) sub.offer(script)
      if (seq != null) sub.offer(seq)
      subscribers.add(sub)
      return sub
    }
  }

  fun createDataSourceFactory(): DataSource.Factory = DataSource.Factory {
    HubDataSource(this)
  }

  private fun closeSubscribersLocked() {
    for (sub in subscribers) {
      sub.markEof()
    }
    subscribers.clear()
  }

  internal fun removeSubscriber(sub: Subscriber) {
    subscribers.remove(sub)
  }

  internal class Subscriber(private val hub: OnMicStreamHub) {
    private val queue = LinkedBlockingDeque<ByteArray>(MAX_QUEUED_PACKETS)
    private var currentChunk: ByteArray? = null
    private var currentOffset = 0
    @Volatile
    private var closed = false
    @Volatile
    private var eof = false

    fun offer(bytes: ByteArray) {
      if (closed || eof) return
      while (queue.size >= MAX_QUEUED_PACKETS) {
        queue.pollFirst()
      }
      queue.offerLast(bytes)
    }

    fun markEof() {
      eof = true
    }

    fun close() {
      closed = true
      eof = true
      queue.clear()
      hub.removeSubscriber(this)
    }

    fun read(target: ByteArray, offset: Int, length: Int): Int {
      if (length == 0) return 0
      if (closed) return -1

      while (true) {
        val chunk = currentChunk
        if (chunk != null && currentOffset < chunk.size) {
          val n = minOf(length, chunk.size - currentOffset)
          System.arraycopy(chunk, currentOffset, target, offset, n)
          currentOffset += n
          if (currentOffset >= chunk.size) {
            currentChunk = null
            currentOffset = 0
          }
          return n
        }

        if (closed) return -1
        val next = queue.pollFirst(200, TimeUnit.MILLISECONDS)
        if (next != null) {
          currentChunk = next
          currentOffset = 0
          continue
        }
        if (eof || closed) return -1
      }
    }
  }

  private class HubDataSource(private val hub: OnMicStreamHub) : BaseDataSource(/* isNetwork= */ true) {
    private var subscriber: Subscriber? = null
    private var openedUri: Uri? = null

    override fun open(dataSpec: DataSpec): Long {
      transferInitializing(dataSpec)
      val uri = dataSpec.uri
      val sub = hub.openSubscriberForUrl(uri.toString())
        ?: throw IOException("OnMicStreamHub feed unavailable for $uri")
      subscriber = sub
      openedUri = uri
      transferStarted(dataSpec)
      return C.LENGTH_UNSET.toLong()
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
      val sub = subscriber ?: return C.RESULT_END_OF_INPUT
      val read = sub.read(buffer, offset, length)
      if (read < 0) return C.RESULT_END_OF_INPUT
      if (read > 0) bytesTransferred(read)
      return read
    }

    override fun getUri(): Uri? = openedUri

    override fun close() {
      if (openedUri != null) {
        openedUri = null
        transferEnded()
      }
      subscriber?.close()
      subscriber = null
    }
  }

  companion object {
    private const val MAX_QUEUED_PACKETS = 420
    val shared = OnMicStreamHub()
  }
}

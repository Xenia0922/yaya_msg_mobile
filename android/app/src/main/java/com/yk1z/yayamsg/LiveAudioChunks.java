package com.yk1z.yayamsg;

import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/** One opt-in live player session. Disk I/O and event callbacks stay off Exo's thread. */
final class LiveAudioChunks {
  interface Listener {
    void onChunk(File file, long durationMs);
    void onEnded(String reason);
  }

  private final File directory;
  private final Listener listener;
  private final ExecutorService writer = Executors.newSingleThreadExecutor();
  private final CompletableFuture<Void> done = new CompletableFuture<>();
  private final AtomicInteger queued = new AtomicInteger();
  private volatile boolean stopping;
  private volatile boolean aborted;
  private volatile boolean failed;
  private int rate;
  private int channels;
  private byte[] carry = new byte[0];
  private double durationCarryMs;
  private File file;
  private RandomAccessFile output;
  private int size;

  LiveAudioChunks(File directory, Listener listener) {
    this.directory = directory;
    this.listener = listener;
    pruneOrphansAsync(directory);
  }

  private static void pruneOrphansAsync(File dir) {
    if (dir == null) return;
    Thread t = new Thread(() -> {
      try {
        if (!dir.isDirectory()) return;
        File[] entries = dir.listFiles();
        if (entries == null) return;
        long cutoff = System.currentTimeMillis() - 10L * 60L * 1000L;
        for (File entry : entries) {
          if (entry == null || !entry.isFile()) continue;
          String name = entry.getName();
          if (name.startsWith("live_") && name.endsWith(".wav")) {
            long mod = entry.lastModified();
            if (mod > 0L && mod < cutoff) {
              entry.delete();
            }
          }
        }
      } catch (Throwable ignored) {
      }
    }, "live-audio-prune");
    t.setDaemon(true);
    t.start();
  }

  boolean isStopping() {
    return stopping;
  }

  synchronized void accept(ByteBuffer pcm, int sampleRate, int channelCount) {
    if (stopping || aborted || !pcm.hasRemaining()) return;
    // Bound the queue if storage stalls rather than blocking audio or growing indefinitely.
    if (sampleRate <= 0 || sampleRate > 192000 || channelCount < 1 || channelCount > 8
        || queued.get() >= 128) {
      aborted = true;
      failed = true;
      finish("error");
      return;
    }
    byte[] data = new byte[pcm.remaining()];
    pcm.duplicate().get(data);
    queued.incrementAndGet();
    writer.execute(() -> {
      try {
        if (failed || aborted) return;
        if (rate != sampleRate || channels != channelCount) {
          closeChunk();
          carry = new byte[0];
          rate = sampleRate;
          channels = channelCount;
        }
        write(data);
      } catch (IOException | RuntimeException e) {
        failed = true;
        aborted = true;
        finish("error");
      } finally {
        queued.decrementAndGet();
      }
    });
  }

  synchronized CompletableFuture<Void> finish(String reason) {
    if ("error".equals(reason)) {
      aborted = true;
      failed = true;
    }
    if (stopping) return done;
    stopping = true;
    writer.execute(() -> {
      try {
        if (!failed && !aborted) closeChunk();
      } catch (IOException | RuntimeException e) {
        failed = true;
        aborted = true;
      } finally {
        carry = new byte[0];
        if (output != null) {
          try { output.close(); } catch (IOException ignored) {}
          output = null;
        }
        if (file != null) {
          file.delete();
          file = null;
        }
        try {
          listener.onEnded((failed || aborted) ? "error" : reason);
        } catch (Throwable ignored) {
        } finally {
          done.complete(null);
        }
      }
    });
    writer.shutdown();
    return done;
  }

  private void write(byte[] data) throws IOException {
    int frameSize = channels * 2;
    byte[] combined;
    if (carry.length > 0) {
      combined = new byte[carry.length + data.length];
      System.arraycopy(carry, 0, combined, 0, carry.length);
      System.arraycopy(data, 0, combined, carry.length, data.length);
      carry = new byte[0];
    } else {
      combined = data;
    }
    int alignedLen = combined.length - (combined.length % frameSize);
    if (alignedLen < combined.length) {
      int rem = combined.length - alignedLen;
      carry = new byte[rem];
      System.arraycopy(combined, alignedLen, carry, 0, rem);
    }
    if (alignedLen == 0) return;

    int limit = 20 * rate * frameSize;
    int offset = 0;
    while (offset < alignedLen) {
      if (output == null) {
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException();
        file = File.createTempFile("live_", ".wav", directory);
        output = new RandomAccessFile(file, "rw");
        output.seek(44);
        size = 0;
      }
      int count = Math.min(alignedLen - offset, limit - size);
      output.write(combined, offset, count);
      offset += count;
      size += count;
      if (size == limit) closeChunk();
    }
  }

  private void closeChunk() throws IOException {
    if (output == null) return;
    int frameSize = channels * 2;
    int bytesPerSecond = rate * frameSize;
    size -= size % frameSize;
    ByteBuffer wav = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN);
    wav.putInt(0x46464952).putInt(36 + size).putInt(0x45564157); // RIFF, WAVE
    wav.putInt(0x20746d66).putInt(16).putShort((short) 1).putShort((short) channels);
    wav.putInt(rate).putInt(bytesPerSecond).putShort((short) frameSize).putShort((short) 16);
    wav.putInt(0x61746164).putInt(size);
    output.seek(0);
    output.write(wav.array());
    output.setLength(44L + size);
    output.close();
    output = null;
    File finished = file;
    file = null;
    double chunkMs = (double) size * 1000.0 / (double) bytesPerSecond;
    double totalMs = chunkMs + durationCarryMs;
    long duration = (long) Math.floor(totalMs + 1e-9);
    if (duration > 0) {
      durationCarryMs = Math.max(0.0, totalMs - duration);
      try {
        listener.onChunk(finished, duration);
      } catch (Throwable ignored) {
        finished.delete();
      }
    } else {
      finished.delete();
    }
  }
}

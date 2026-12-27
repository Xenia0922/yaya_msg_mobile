package com.yk1z.yayamsg;

import static org.junit.Assert.*;

import java.io.File;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.TimeUnit;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class LiveAudioChunksTest implements LiveAudioChunks.Listener {
  @Rule public TemporaryFolder temp = new TemporaryFolder();
  private final List<File> files = new ArrayList<>();
  private final List<String> events = new ArrayList<>();

  @Override public void onChunk(File file, long duration) {
    files.add(file);
    events.add(Long.toString(duration));
  }

  @Override public void onEnded(String reason) {
    events.add(reason);
  }

  @Test public void splitsAtTwentySecondsAndDrainsTailBeforeEnding() throws Exception {
    LiveAudioChunks session = new LiveAudioChunks(temp.getRoot(), this);
    int bytesPerSecond = 48000 * 2 * 2;
    byte[] input = new byte[bytesPerSecond * 21 + 10];
    input[10] = 7;
    input[10 + bytesPerSecond * 20] = 42;
    ByteBuffer pcm = ByteBuffer.wrap(input);
    pcm.position(10);
    session.accept(pcm, 48000, 2);
    assertEquals(10, pcm.position());
    Arrays.fill(input, (byte) 0);
    session.finish("stop").get(5, TimeUnit.SECONDS);
    session.accept(pcm, 48000, 2);
    session.finish("release").get(5, TimeUnit.SECONDS);
    assertEquals(Arrays.asList("20000", "1000", "stop"), events);
    ByteBuffer wav = ByteBuffer.wrap(Files.readAllBytes(files.get(0).toPath())).order(ByteOrder.LITTLE_ENDIAN);
    assertEquals(44 + 20 * bytesPerSecond, wav.capacity());
    assertEquals(0x46464952, wav.getInt(0));
    assertEquals(wav.capacity() - 8, wav.getInt(4));
    assertEquals(2, wav.getShort(22));
    assertEquals(48000, wav.getInt(24));
    assertEquals(bytesPerSecond, wav.getInt(28));
    assertEquals(16, wav.getShort(34));
    assertEquals(20 * bytesPerSecond, wav.getInt(40));
    assertEquals(7, wav.get(44));
    assertEquals(42, Files.readAllBytes(files.get(1).toPath())[44]);
  }

  @Test public void formatChangeClosesOldFileAndSwitchSealsSession() throws Exception {
    LiveAudioChunks session = new LiveAudioChunks(temp.getRoot(), this);
    session.accept(ByteBuffer.allocate(32000), 16000, 1);
    session.accept(ByteBuffer.allocate(32000), 16000, 2);
    session.finish("source").get(5, TimeUnit.SECONDS);
    assertEquals(Arrays.asList("1000", "500", "source"), events);
    assertTrue(session.isStopping());
  }

  @Test public void invalidAudioEndsWithoutWriting() throws Exception {
    LiveAudioChunks session = new LiveAudioChunks(temp.getRoot(), this);
    session.accept(ByteBuffer.allocate(128), 0, 1);
    session.finish("release").get(5, TimeUnit.SECONDS);
    assertEquals(Arrays.asList("error"), events);
    assertTrue(files.isEmpty());
  }

  @Test public void invalidChannelsAndHighRateEndWithoutWriting() throws Exception {
    List<String> localEvents = new ArrayList<>();
    LiveAudioChunks.Listener l = new LiveAudioChunks.Listener() {
      @Override public void onChunk(File file, long duration) { localEvents.add(Long.toString(duration)); }
      @Override public void onEnded(String reason) { localEvents.add(reason); }
    };
    LiveAudioChunks s1 = new LiveAudioChunks(temp.getRoot(), l);
    s1.accept(ByteBuffer.allocate(128), 16000, 0);
    s1.finish("stop").get(5, TimeUnit.SECONDS);
    LiveAudioChunks s2 = new LiveAudioChunks(temp.getRoot(), l);
    s2.accept(ByteBuffer.allocate(128), 16000, 9);
    s2.finish("stop").get(5, TimeUnit.SECONDS);
    LiveAudioChunks s3 = new LiveAudioChunks(temp.getRoot(), l);
    s3.accept(ByteBuffer.allocate(128), 200000, 2);
    s3.finish("stop").get(5, TimeUnit.SECONDS);
    assertEquals(Arrays.asList("error", "error", "error"), localEvents);
  }

  @Test public void oddByteBuffersStayFrameAlignedAcrossWrites() throws Exception {
    LiveAudioChunks session = new LiveAudioChunks(temp.getRoot(), this);
    // 16kHz stereo 16-bit -> frameSize = 4, bytesPerSecond = 64000
    byte[] part1 = new byte[] {1, 2, 3};
    byte[] part2 = new byte[] {4, 5, 6, 7, 8};
    byte[] part3 = new byte[64000 - 8];
    part3[part3.length - 1] = 99;
    session.accept(ByteBuffer.wrap(part1), 16000, 2);
    session.accept(ByteBuffer.wrap(part2), 16000, 2);
    session.accept(ByteBuffer.wrap(part3), 16000, 2);
    session.accept(ByteBuffer.wrap(new byte[] {11}), 16000, 2);
    session.finish("stop").get(5, TimeUnit.SECONDS);
    assertEquals(Arrays.asList("1000", "stop"), events);
    assertEquals(1, files.size());
    byte[] wav = Files.readAllBytes(files.get(0).toPath());
    assertEquals(44 + 64000, wav.length);
    for (int i = 0; i < 8; i++) {
      assertEquals(i + 1, wav[44 + i]);
    }
    assertEquals(99, wav[wav.length - 1]);
  }

  @Test public void tinyZeroMsTailIsDeleted() throws Exception {
    LiveAudioChunks session = new LiveAudioChunks(temp.getRoot(), this);
    // 16 bytes at 48kHz stereo (192000 B/s) is ~0.083ms -> rounded floor 0ms
    session.accept(ByteBuffer.allocate(16), 48000, 2);
    session.finish("stop").get(5, TimeUnit.SECONDS);
    assertEquals(Arrays.asList("stop"), events);
    assertTrue(files.isEmpty());
    assertEquals(0, temp.getRoot().listFiles().length);
  }

  @Test public void fractionalDurationAccumulatesWithoutDrift() throws Exception {
    List<String> localEvents = new ArrayList<>();
    LiveAudioChunks session = new LiveAudioChunks(temp.getRoot(), new LiveAudioChunks.Listener() {
      @Override public void onChunk(File file, long duration) { localEvents.add(Long.toString(duration)); }
      @Override public void onEnded(String reason) { localEvents.add(reason); }
    });
    // 16016 B at 16kHz mono (32000 B/s) = 500.5ms; 32032 B at 16kHz stereo (64000 B/s) = 500.5ms
    session.accept(ByteBuffer.allocate(16016), 16000, 1);
    session.accept(ByteBuffer.allocate(32032), 16000, 2);
    session.accept(ByteBuffer.allocate(16016), 16000, 1);
    session.finish("stop").get(5, TimeUnit.SECONDS);
    assertEquals(Arrays.asList("500", "501", "500", "stop"), localEvents);
  }

  @Test public void prunesOrphanWavFilesOlderThanTenMinutes() throws Exception {
    File dir = temp.newFolder("orphans");
    File stale = File.createTempFile("live_", ".wav", dir);
    stale.setLastModified(System.currentTimeMillis() - 15L * 60L * 1000L);
    File fresh = File.createTempFile("live_", ".wav", dir);
    LiveAudioChunks session = new LiveAudioChunks(dir, this);
    long deadline = System.currentTimeMillis() + 2000L;
    while (stale.exists() && System.currentTimeMillis() < deadline) {
      Thread.sleep(20L);
    }
    session.finish("stop").get(5, TimeUnit.SECONDS);
    assertFalse(stale.exists());
    assertTrue(fresh.exists());
  }

  @Test public void queueOverflowAbortsAndSkipsStaleChunks() throws Exception {
    java.util.concurrent.CountDownLatch entered = new java.util.concurrent.CountDownLatch(1);
    java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
    List<String> localEvents = new ArrayList<>();
    LiveAudioChunks session = new LiveAudioChunks(temp.getRoot(), new LiveAudioChunks.Listener() {
      @Override public void onChunk(File file, long duration) {
        entered.countDown();
        try { release.await(5, TimeUnit.SECONDS); } catch (InterruptedException ignored) {}
        localEvents.add(Long.toString(duration));
      }
      @Override public void onEnded(String reason) {
        localEvents.add(reason);
      }
    });
    // Fill one 20s chunk (16kHz mono = 640000 B) so writer blocks inside onChunk
    session.accept(ByteBuffer.allocate(640000), 16000, 1);
    assertTrue(entered.await(5, TimeUnit.SECONDS));
    for (int i = 0; i < 140; i++) {
      session.accept(ByteBuffer.allocate(32000), 16000, 1);
    }
    assertTrue(session.isStopping());
    release.countDown();
    session.finish("stop").get(5, TimeUnit.SECONDS);
    assertEquals(Arrays.asList("20000", "error"), localEvents);
  }

  @Test public void concurrentAcceptAndFinishCompleteCleanly() throws Exception {
    LiveAudioChunks session = new LiveAudioChunks(temp.getRoot(), this);
    List<Thread> workers = new ArrayList<>();
    for (int i = 0; i < 4; i++) {
      Thread t = new Thread(() -> {
        for (int j = 0; j < 20; j++) {
          session.accept(ByteBuffer.allocate(1600), 16000, 1);
        }
      });
      workers.add(t);
      t.start();
    }
    Thread.sleep(5);
    session.finish("stop").get(5, TimeUnit.SECONDS);
    for (Thread t : workers) t.join(5000);
    assertTrue(session.isStopping());
    assertFalse(events.isEmpty());
    String last = events.get(events.size() - 1);
    assertTrue("stop".equals(last) || "error".equals(last));
  }

  @Test public void listenerExceptionDoesNotBreakCompletionOrLeakFile() throws Exception {
    File dir = temp.newFolder("boom");
    LiveAudioChunks session = new LiveAudioChunks(dir, new LiveAudioChunks.Listener() {
      @Override public void onChunk(File file, long duration) {
        throw new RuntimeException("boom chunk");
      }
      @Override public void onEnded(String reason) {
        throw new RuntimeException("boom end");
      }
    });
    session.accept(ByteBuffer.allocate(32000), 16000, 1);
    session.finish("stop").get(5, TimeUnit.SECONDS);
    assertEquals(0, dir.listFiles().length);
  }

  @Test public void storageFailureEndsSessionWithoutBreakingPlayback() throws Exception {
    LiveAudioChunks session = new LiveAudioChunks(temp.newFile(), this);
    session.accept(ByteBuffer.allocate(4096), 16000, 1);
    session.finish("stop").get(5, TimeUnit.SECONDS);
    assertEquals(Arrays.asList("error"), events);
    assertTrue(files.isEmpty());
  }
}

package com.yk1z.yayamsg;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.database.StandaloneDatabaseProvider;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.TransferListener;
import androidx.media3.datasource.cache.Cache;
import androidx.media3.datasource.cache.CacheDataSink;
import androidx.media3.datasource.cache.CacheDataSource;
import androidx.media3.datasource.cache.CacheEvictor;
import androidx.media3.datasource.cache.CacheSpan;
import androidx.media3.datasource.cache.CacheWriter;
import androidx.media3.datasource.cache.ContentMetadata;
import androidx.media3.datasource.cache.SimpleCache;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@OptIn(markerClass = UnstableApi.class)
public final class MusicCacheManager {
  private static final String PREFS_NAME = "yaya_music_prefs";
  private static final String KEY_LIMIT_MB = "cache_limit_mb";
  private static final String CACHE_DIR_NAME = "yaya_music_cache";
  private static final String ART_CACHE_DIR_NAME = "yaya_music_art";
  private static final int ART_MAX_FILES = 200;
  private static final int DEFAULT_LIMIT_MB = 300;
  private static final int MIN_LIMIT_MB = 100;
  private static final int MAX_LIMIT_MB = 2048;
  private static final long CACHE_FRAGMENT_BYTES = 2L * 1024L * 1024L;
  private static final Object ART_LOCK = new Object();
  private static final Object PRECACHE_LOCK = new Object();

  private static final class PrecacheJob {
    final String url;
    final Map<String, String> headers;
    boolean explicit;

    PrecacheJob(String url, Map<String, String> headers, boolean explicit) {
      this.url = url;
      this.headers = headers;
      this.explicit = explicit;
    }
  }

  public static final class CacheSnapshot {
    public final long usedBytes;
    public final int limitMb;
    public final List<String> fullyCachedUrls;
    public final List<String> partialUrls;
    public final String activeUrl;
    public final int queuedCount;

    CacheSnapshot(
        long usedBytes,
        int limitMb,
        List<String> fullyCachedUrls,
        List<String> partialUrls,
        String activeUrl,
        int queuedCount) {
      this.usedBytes = usedBytes;
      this.limitMb = limitMb;
      this.fullyCachedUrls = fullyCachedUrls;
      this.partialUrls = partialUrls;
      this.activeUrl = activeUrl;
      this.queuedCount = queuedCount;
    }
  }

  private static SimpleCache sCache;
  private static DynamicLruCacheEvictor sEvictor;
  private static final ExecutorService IO_EXECUTOR = Executors.newSingleThreadExecutor();
  private static final ExecutorService PRECACHE_EXECUTOR = Executors.newSingleThreadExecutor();
  private static final ArrayDeque<PrecacheJob> PRECACHE_QUEUE = new ArrayDeque<>();
  private static final Set<String> PRECACHE_PENDING_URLS = new HashSet<>();
  private static volatile CacheWriter activePrecacheWriter;
  private static volatile String activePrecacheUrl = "";
  private static volatile boolean activePrecacheExplicit = false;
  private static volatile boolean precacheWorkerRunning = false;

  private MusicCacheManager() {}

  private static int clampMb(int mb) {
    if (mb < MIN_LIMIT_MB) return MIN_LIMIT_MB;
    if (mb > MAX_LIMIT_MB) return MAX_LIMIT_MB;
    return mb;
  }

  public static int getLimitMb(Context ctx) {
    try {
      SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
      return clampMb(sp.getInt(KEY_LIMIT_MB, DEFAULT_LIMIT_MB));
    } catch (Throwable ignored) {
      return DEFAULT_LIMIT_MB;
    }
  }

  public static void setLimitMb(final Context ctx, int mb) {
    final int clamped = clampMb(mb);
    try {
      SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
      sp.edit().putInt(KEY_LIMIT_MB, clamped).apply();
    } catch (Throwable ignored) {}
    final SimpleCache cache;
    final DynamicLruCacheEvictor evictor;
    synchronized (MusicCacheManager.class) {
      evictor = sEvictor;
      cache = sCache;
    }
    if (evictor != null) {
      evictor.setMaxBytes(clamped * 1024L * 1024L);
      if (cache != null) {
        IO_EXECUTOR.execute(() -> evictor.evictExternal(cache));
      }
    }
  }

  public static void prewarmAsync(@Nullable final Context ctx) {
    if (ctx == null) return;
    final Context appCtx = ctx.getApplicationContext();
    synchronized (MusicCacheManager.class) {
      if (sCache != null) return;
    }
    IO_EXECUTOR.execute(() -> {
      try {
        getCache(appCtx);
      } catch (Throwable ignored) {}
    });
  }

  /**
   * 持久化缓存根目录：使用 noBackupFilesDir（fallback filesDir）而非 getCacheDir()，
   * 防止 Android StorageManager 与 ColorOS/HyperOS/HarmonyOS 系统「闲时清理/垃圾清理」
   * 在未超用户设定上限（如 1GB）时自动清空离线歌曲缓存。
   */
  private static File getPersistentBaseDir(Context ctx) {
    Context appCtx = ctx.getApplicationContext();
    File base = appCtx.getNoBackupFilesDir();
    if (base == null) {
      base = appCtx.getFilesDir();
    }
    if (base == null) {
      base = appCtx.getCacheDir();
    }
    return base;
  }

  private static boolean hasAnyFiles(@Nullable File dir) {
    if (dir == null || !dir.isDirectory()) return false;
    File[] list = dir.listFiles();
    return list != null && list.length > 0;
  }

  private static void copyRecursive(File src, File dst) {
    if (src == null || !src.exists()) return;
    if (src.isDirectory()) {
      if (!dst.exists()) {
        //noinspection ResultOfMethodCallIgnored
        dst.mkdirs();
      }
      File[] children = src.listFiles();
      if (children != null) {
        for (File child : children) {
          copyRecursive(child, new File(dst, child.getName()));
        }
      }
      return;
    }
    try (FileInputStream in = new FileInputStream(src);
         FileOutputStream out = new FileOutputStream(dst)) {
      byte[] buf = new byte[16384];
      int n;
      while ((n = in.read(buf)) > 0) {
        out.write(buf, 0, n);
      }
      out.flush();
    } catch (Throwable ignored) {}
  }

  private static void deleteRecursive(@Nullable File f) {
    if (f == null || !f.exists()) return;
    if (f.isDirectory()) {
      File[] children = f.listFiles();
      if (children != null) {
        for (File child : children) {
          deleteRecursive(child);
        }
      }
    }
    //noinspection ResultOfMethodCallIgnored
    f.delete();
  }

  private static File resolvePersistentSubDir(Context ctx, String subDirName) {
    Context appCtx = ctx.getApplicationContext();
    File targetDir = new File(getPersistentBaseDir(appCtx), subDirName);
    File legacyDir = new File(appCtx.getCacheDir(), subDirName);
    if (!targetDir.equals(legacyDir) && !hasAnyFiles(targetDir) && hasAnyFiles(legacyDir)) {
      File parent = targetDir.getParentFile();
      if (parent != null && !parent.exists()) {
        //noinspection ResultOfMethodCallIgnored
        parent.mkdirs();
      }
      if (targetDir.exists()) {
        //noinspection ResultOfMethodCallIgnored
        targetDir.delete();
      }
      boolean moved = legacyDir.renameTo(targetDir);
      if (!moved) {
        copyRecursive(legacyDir, targetDir);
        if (hasAnyFiles(targetDir)) {
          deleteRecursive(legacyDir);
        }
      }
    }
    if (!targetDir.exists()) {
      //noinspection ResultOfMethodCallIgnored
      targetDir.mkdirs();
    }
    return targetDir;
  }

  public static synchronized SimpleCache getCache(Context ctx) {
    Context appCtx = ctx.getApplicationContext();
    if (sCache == null) {
      File dir = resolvePersistentSubDir(appCtx, CACHE_DIR_NAME);
      long maxBytes = getLimitMb(appCtx) * 1024L * 1024L;
      sEvictor = new DynamicLruCacheEvictor(maxBytes);
      sCache = new SimpleCache(dir, sEvictor, new StandaloneDatabaseProvider(appCtx));
    }
    return sCache;
  }

  private static final String DEFAULT_MUSIC_USER_AGENT =
      "PocketFans201807/7.0.41 (iPhone; iOS 16.3.1; Scale/2.00)";
  private static final int R2_UA_MAX_LEN = 200;
  private static final int R2_REFERER_MAX_LEN = 256;
  private static volatile String sR2MusicUserAgent = "";
  private static volatile String sR2MusicReferer = "";

  private static String sanitizeHeaderValue(@Nullable String raw, int maxLen) {
    if (raw == null || maxLen <= 0) return "";
    StringBuilder sb = new StringBuilder(Math.min(raw.length(), maxLen));
    for (int i = 0; i < raw.length(); i++) {
      char c = raw.charAt(i);
      if (c < 0x20 || c == 0x7f) continue;
      sb.append(c);
    }
    String trimmed = sb.toString().trim();
    return trimmed.length() > maxLen ? trimmed.substring(0, maxLen) : trimmed;
  }

  public static void setR2MusicHeaders(@Nullable String userAgent, @Nullable String referer) {
    sR2MusicUserAgent = sanitizeHeaderValue(userAgent, R2_UA_MAX_LEN);
    sR2MusicReferer = sanitizeHeaderValue(referer, R2_REFERER_MAX_LEN);
  }

  public static String getR2MusicUserAgent() {
    String ua = sR2MusicUserAgent;
    return (ua != null && !ua.isEmpty()) ? ua : DEFAULT_MUSIC_USER_AGENT;
  }

  public static String getR2MusicReferer() {
    String ref = sR2MusicReferer;
    return ref == null ? "" : ref;
  }

  private static Map<String, String> buildR2Headers(@Nullable Map<String, String> base) {
    Map<String, String> out = new HashMap<>();
    if (base != null) {
      for (Map.Entry<String, String> entry : base.entrySet()) {
        String key = entry.getKey();
        if (key == null) continue;
        String lower = key.toLowerCase(Locale.ROOT);
        if ("referer".equals(lower) || "origin".equals(lower) || "user-agent".equals(lower)) {
          continue;
        }
        if (entry.getValue() != null) out.put(key, entry.getValue());
      }
    }
    return out;
  }

  private static final class RoutingMusicHttpDataSource implements DataSource {
    private final DataSource defaultUpstream;
    private final Map<String, String> r2BaseHeaders;
    private final List<TransferListener> transferListeners = new ArrayList<>();
    @Nullable private DataSource active;

    RoutingMusicHttpDataSource(DataSource defaultUpstream, Map<String, String> r2BaseHeaders) {
      this.defaultUpstream = defaultUpstream;
      this.r2BaseHeaders = r2BaseHeaders;
    }

    @Override
    public void addTransferListener(TransferListener transferListener) {
      transferListeners.add(transferListener);
      defaultUpstream.addTransferListener(transferListener);
    }

    @Override
    public long open(DataSpec dataSpec) throws java.io.IOException {
      String uriStr = dataSpec != null && dataSpec.uri != null ? dataSpec.uri.toString() : "";
      if (isR2MusicUrl(uriStr)) {
        Map<String, String> liveHeaders = new HashMap<>(r2BaseHeaders);
        String liveReferer = getR2MusicReferer();
        if (!liveReferer.isEmpty()) {
          liveHeaders.put("Referer", liveReferer);
        }
        DefaultHttpDataSource r2Upstream = new DefaultHttpDataSource.Factory()
            .setUserAgent(getR2MusicUserAgent())
            .setDefaultRequestProperties(liveHeaders)
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(10000)
            .setReadTimeoutMs(15000)
            .createDataSource();
        for (TransferListener listener : transferListeners) {
          r2Upstream.addTransferListener(listener);
        }
        active = r2Upstream;
      } else {
        active = defaultUpstream;
      }
      return active.open(dataSpec);
    }

    @Override
    public int read(byte[] buffer, int offset, int length) throws java.io.IOException {
      return active == null ? C.RESULT_END_OF_INPUT : active.read(buffer, offset, length);
    }

    @Override
    @Nullable
    public Uri getUri() {
      return active == null ? null : active.getUri();
    }

    @Override
    public Map<String, List<String>> getResponseHeaders() {
      return active == null ? java.util.Collections.emptyMap() : active.getResponseHeaders();
    }

    @Override
    public void close() throws java.io.IOException {
      if (active != null) {
        try {
          active.close();
        } finally {
          active = null;
        }
      }
    }
  }

  public static CacheDataSource.Factory buildCacheDataSourceFactory(
      Context ctx,
      Map<String, String> headers) {
    Map<String, String> safeHeaders = headers == null ? new HashMap<>() : new HashMap<>(headers);
    Map<String, String> r2Headers = buildR2Headers(safeHeaders);
    SimpleCache cache = getCache(ctx);
    DefaultHttpDataSource.Factory defaultUpstream = new DefaultHttpDataSource.Factory()
        .setUserAgent(DEFAULT_MUSIC_USER_AGENT)
        .setDefaultRequestProperties(safeHeaders)
        .setAllowCrossProtocolRedirects(true)
        .setConnectTimeoutMs(10000)
        .setReadTimeoutMs(15000);
    DataSource.Factory routingUpstream = () ->
        new RoutingMusicHttpDataSource(defaultUpstream.createDataSource(), r2Headers);
    CacheDataSink.Factory writeSink = new CacheDataSink.Factory()
        .setCache(cache)
        .setFragmentSize(CACHE_FRAGMENT_BYTES);
    return new CacheDataSource.Factory()
        .setCache(cache)
        .setCacheWriteDataSinkFactory(writeSink)
        .setUpstreamDataSourceFactory(routingUpstream)
        .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR);
  }

  public static boolean isR2MusicUrl(@Nullable String url) {
    if (url == null || url.isEmpty()) return false;
    try {
      String host = Uri.parse(url).getHost();
      if (host == null) return false;
      String lower = host.toLowerCase(Locale.ROOT);
      return "music.gnz.hk".equals(lower)
          || "gnz.hk".equals(lower)
          || lower.endsWith(".r2.dev")
          || lower.endsWith(".r2.cloudflarestorage.com");
    } catch (Throwable ignored) {
      return false;
    }
  }

  public static boolean isFullyCached(@Nullable Context ctx, @Nullable String url) {
    if (ctx == null || url == null || url.isEmpty()) return false;
    try {
      SimpleCache cache = getCache(ctx);
      long contentLen = ContentMetadata.getContentLength(cache.getContentMetadata(url));
      if (contentLen <= 0L) return false;
      return cache.getCachedBytes(url, 0L, contentLen) >= contentLen;
    } catch (Throwable ignored) {
      return false;
    }
  }

  private static File getArtCacheDir(Context ctx) {
    return resolvePersistentSubDir(ctx, ART_CACHE_DIR_NAME);
  }

  @Nullable
  private static File artFileForUrl(Context ctx, String url) {
    if (ctx == null || url == null || url.isEmpty()) return null;
    try {
      MessageDigest md = MessageDigest.getInstance("SHA-256");
      byte[] digest = md.digest(url.getBytes(StandardCharsets.UTF_8));
      StringBuilder sb = new StringBuilder(digest.length * 2 + 4);
      for (byte b : digest) {
        sb.append(String.format(Locale.ROOT, "%02x", b));
      }
      sb.append(".bin");
      return new File(getArtCacheDir(ctx), sb.toString());
    } catch (Throwable ignored) {
      return null;
    }
  }

  @Nullable
  public static byte[] readCachedArt(@Nullable Context ctx, @Nullable String url) {
    File target = artFileForUrl(ctx, url);
    if (target == null) return null;
    synchronized (ART_LOCK) {
      if (!target.isFile() || target.length() <= 0L) return null;
      try (FileInputStream in = new FileInputStream(target);
           ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        //noinspection ResultOfMethodCallIgnored
        target.setLastModified(System.currentTimeMillis());
        byte[] out = bos.toByteArray();
        return out.length > 0 ? out : null;
      } catch (Throwable ignored) {
        return null;
      }
    }
  }

  public static void writeCachedArt(@Nullable Context ctx, @Nullable String url, @Nullable byte[] data) {
    if (ctx == null || data == null || data.length == 0) return;
    File target = artFileForUrl(ctx, url);
    if (target == null) return;
    synchronized (ART_LOCK) {
      File tmp = new File(target.getParentFile(), target.getName() + ".tmp");
      try (FileOutputStream out = new FileOutputStream(tmp)) {
        out.write(data);
        out.flush();
      } catch (Throwable ignored) {
        //noinspection ResultOfMethodCallIgnored
        tmp.delete();
        return;
      }
      if (target.exists()) {
        //noinspection ResultOfMethodCallIgnored
        target.delete();
      }
      if (!tmp.renameTo(target)) {
        //noinspection ResultOfMethodCallIgnored
        tmp.delete();
        return;
      }
      File[] files = target.getParentFile() == null ? null : target.getParentFile().listFiles();
      if (files != null && files.length > ART_MAX_FILES) {
        Arrays.sort(files, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
        int excess = files.length - ART_MAX_FILES;
        for (int i = 0; i < excess; i++) {
          if (files[i].isFile()) {
            //noinspection ResultOfMethodCallIgnored
            files[i].delete();
          }
        }
      }
    }
  }

  public static long getUsedBytes(Context ctx) {
    try {
      SimpleCache cache;
      synchronized (MusicCacheManager.class) {
        cache = sCache;
      }
      long mediaBytes;
      if (cache != null) {
        mediaBytes = Math.max(0L, cache.getCacheSpace());
      } else {
        File dir = resolvePersistentSubDir(ctx, CACHE_DIR_NAME);
        mediaBytes = dirSize(dir);
      }
      long artBytes = dirSize(getArtCacheDir(ctx));
      return mediaBytes + artBytes;
    } catch (Throwable ignored) {
      return 0L;
    }
  }

  public static CacheSnapshot getCachedSnapshot(@Nullable Context ctx) {
    List<String> fullyCached = new ArrayList<>();
    List<String> partial = new ArrayList<>();
    long usedBytes = 0L;
    int limitMb = DEFAULT_LIMIT_MB;
    String curActive = activePrecacheUrl == null ? "" : activePrecacheUrl;
    int queuedCount = 0;
    synchronized (PRECACHE_LOCK) {
      queuedCount = PRECACHE_QUEUE.size();
    }
    if (ctx != null) {
      usedBytes = getUsedBytes(ctx);
      limitMb = getLimitMb(ctx);
      try {
        SimpleCache cache = getCache(ctx);
        ArrayList<String> keys = new ArrayList<>(cache.getKeys());
        for (String key : keys) {
          if (key == null || key.isEmpty()) continue;
          try {
            if (isFullyCached(ctx, key)) {
              fullyCached.add(key);
            } else if (!cache.getCachedSpans(key).isEmpty()) {
              partial.add(key);
            }
          } catch (Throwable ignored) {}
        }
      } catch (Throwable ignored) {}
    }
    return new CacheSnapshot(usedBytes, limitMb, fullyCached, partial, curActive, queuedCount);
  }

  private static void emitCacheEvent(
      @Nullable Context ctx,
      @Nullable String url,
      boolean full,
      boolean cleared,
      boolean removed) {
    if (ctx == null) return;
    try {
      Map<String, Object> extra = new HashMap<>();
      extra.put("url", url == null ? "" : url);
      extra.put("full", full);
      extra.put("cleared", cleared);
      extra.put("removed", removed);
      extra.put("usedBytes", (double) getUsedBytes(ctx));
      extra.put("activeUrl", activePrecacheUrl == null ? "" : activePrecacheUrl);
      int qCount;
      synchronized (PRECACHE_LOCK) {
        qCount = PRECACHE_QUEUE.size();
      }
      extra.put("queuedCount", qCount);
      RadioExoModule.emitJs(ctx.getApplicationContext(), "cache_updated", extra);
    } catch (Throwable ignored) {}
  }

  public static void notifyTrackCachedIfFull(@Nullable final Context ctx, @Nullable final String url) {
    if (ctx == null || url == null || url.isEmpty()) return;
    final Context appCtx = ctx.getApplicationContext();
    IO_EXECUTOR.execute(() -> {
      try {
        if (isFullyCached(appCtx, url)) {
          emitCacheEvent(appCtx, url, true, false, false);
        }
      } catch (Throwable ignored) {}
    });
  }

  public static void checkAndCompleteTrackCacheAsync(
      @Nullable final Context ctx,
      @Nullable final String url,
      @Nullable final Map<String, String> headers,
      final boolean enqueueIfIncomplete,
      final boolean notifyFull,
      @Nullable final Runnable onNotifiedFull) {
    if (ctx == null || url == null || url.isEmpty()) return;
    final Context appCtx = ctx.getApplicationContext();
    final Map<String, String> headersCopy =
        headers == null ? new HashMap<>() : new HashMap<>(headers);
    IO_EXECUTOR.execute(() -> {
      try {
        if (isFullyCached(appCtx, url)) {
          if (notifyFull) {
            emitCacheEvent(appCtx, url, true, false, false);
            if (onNotifiedFull != null) {
              try {
                onNotifiedFull.run();
              } catch (Throwable ignored) {}
            }
          }
          return;
        }
        if (enqueueIfIncomplete) {
          enqueueFullCache(appCtx, url, headersCopy, false);
        }
      } catch (Throwable ignored) {}
    });
  }

  public static long clearCache(Context ctx) {
    cancelPrecache();
    synchronized (ART_LOCK) {
      try {
        File artDir = getArtCacheDir(ctx);
        File[] artFiles = artDir.listFiles();
        if (artFiles != null) {
          for (File f : artFiles) {
            if (f.isFile()) {
              //noinspection ResultOfMethodCallIgnored
              f.delete();
            }
          }
        }
      } catch (Throwable ignored) {}
    }
    try {
      SimpleCache cache = getCache(ctx);
      ArrayList<String> keys = new ArrayList<>(cache.getKeys());
      for (String key : keys) {
        try {
          cache.removeResource(key);
        } catch (Throwable ignored) {}
      }
      emitCacheEvent(ctx, "", false, true, false);
      return getUsedBytes(ctx);
    } catch (Throwable ignored) {
      return getUsedBytes(ctx);
    }
  }

  public static void cancelPrecache() {
    CacheWriter writer;
    synchronized (PRECACHE_LOCK) {
      PRECACHE_QUEUE.clear();
      PRECACHE_PENDING_URLS.clear();
      writer = activePrecacheWriter;
      activePrecacheUrl = "";
      activePrecacheExplicit = false;
      activePrecacheWriter = null;
    }
    if (writer != null) {
      try {
        writer.cancel();
      } catch (Throwable ignored) {}
    }
  }

  public static void cancelAutoPrecache() {
    CacheWriter writerToCancel = null;
    synchronized (PRECACHE_LOCK) {
      java.util.Iterator<PrecacheJob> it = PRECACHE_QUEUE.iterator();
      while (it.hasNext()) {
        PrecacheJob j = it.next();
        if (!j.explicit) {
          it.remove();
          PRECACHE_PENDING_URLS.remove(j.url);
        }
      }
      if (!activePrecacheExplicit) {
        writerToCancel = activePrecacheWriter;
        activePrecacheUrl = "";
        activePrecacheWriter = null;
      }
    }
    if (writerToCancel != null) {
      try {
        writerToCancel.cancel();
      } catch (Throwable ignored) {}
    }
  }

  public static long removeCachedTrack(@Nullable Context ctx, @Nullable String url) {
    if (ctx == null) return 0L;
    if (url != null && !url.isEmpty()) {
      CacheWriter writerToCancel = null;
      synchronized (PRECACHE_LOCK) {
        PRECACHE_PENDING_URLS.remove(url);
        java.util.Iterator<PrecacheJob> it = PRECACHE_QUEUE.iterator();
        while (it.hasNext()) {
          if (url.equals(it.next().url)) it.remove();
        }
        if (url.equals(activePrecacheUrl)) {
          writerToCancel = activePrecacheWriter;
          activePrecacheUrl = "";
          activePrecacheExplicit = false;
          activePrecacheWriter = null;
        }
      }
      if (writerToCancel != null) {
        try {
          writerToCancel.cancel();
        } catch (Throwable ignored) {}
      }
      try {
        SimpleCache cache = getCache(ctx);
        cache.removeResource(url);
      } catch (Throwable ignored) {}
      emitCacheEvent(ctx, url, false, false, true);
    }
    return getUsedBytes(ctx);
  }

  public static boolean enqueueFullCache(
      final Context ctx,
      final String url,
      final Map<String, String> headers,
      final boolean highPriority) {
    if (ctx == null || url == null || (!url.startsWith("http://") && !url.startsWith("https://"))) {
      return false;
    }
    final Context appCtx = ctx.getApplicationContext();
    if (isFullyCached(appCtx, url)) {
      return false;
    }
    final Map<String, String> copyHeaders = headers == null ? new HashMap<>() : new HashMap<>(headers);
    boolean shouldStart = false;
    synchronized (PRECACHE_LOCK) {
      if (url.equals(activePrecacheUrl)) {
        if (highPriority) {
          activePrecacheExplicit = true;
        }
        return false;
      }
      if (PRECACHE_PENDING_URLS.contains(url)) {
        if (highPriority) {
          for (PrecacheJob j : PRECACHE_QUEUE) {
            if (url.equals(j.url) && !j.explicit) {
              j.explicit = true;
              break;
            }
          }
        }
        return false;
      }
      if (!highPriority && PRECACHE_QUEUE.size() >= 12) {
        // 自动缓存队列只保留近期少量待缓存曲目，显式批量缓存不受限
        PrecacheJob oldestAuto = null;
        for (PrecacheJob j : PRECACHE_QUEUE) {
          if (!j.explicit) {
            oldestAuto = j;
            break;
          }
        }
        if (oldestAuto != null) {
          PRECACHE_QUEUE.remove(oldestAuto);
          PRECACHE_PENDING_URLS.remove(oldestAuto.url);
        }
      }
      PrecacheJob job = new PrecacheJob(url, copyHeaders, highPriority);
      if (highPriority) {
        PRECACHE_QUEUE.addFirst(job);
      } else {
        PRECACHE_QUEUE.addLast(job);
      }
      PRECACHE_PENDING_URLS.add(url);
      if (!precacheWorkerRunning) {
        precacheWorkerRunning = true;
        shouldStart = true;
      }
    }
    if (shouldStart) {
      PRECACHE_EXECUTOR.execute(() -> runPrecacheLoop(appCtx));
    }
    return true;
  }

  public static int[] enqueueFullCaches(
      final Context ctx,
      final List<String> urls,
      final Map<String, String> headers) {
    int queued = 0;
    int skipped = 0;
    if (ctx != null && urls != null) {
      for (String u : urls) {
        if (enqueueFullCache(ctx, u, headers, true)) {
          queued += 1;
        } else {
          skipped += 1;
        }
      }
    }
    return new int[]{queued, skipped};
  }

  private static void runPrecacheLoop(final Context appCtx) {
    while (true) {
      PrecacheJob nextJob;
      synchronized (PRECACHE_LOCK) {
        nextJob = PRECACHE_QUEUE.pollFirst();
        if (nextJob == null) {
          precacheWorkerRunning = false;
          activePrecacheUrl = "";
          activePrecacheWriter = null;
          return;
        }
        PRECACHE_PENDING_URLS.remove(nextJob.url);
        activePrecacheUrl = nextJob.url;
        activePrecacheExplicit = nextJob.explicit;
      }
      emitCacheEvent(appCtx, nextJob.url, false, false, false);
      boolean completed = false;
      try {
        if (!isFullyCached(appCtx, nextJob.url)) {
          CacheDataSource cds = buildCacheDataSourceFactory(appCtx, nextJob.headers).createDataSourceForDownloading();
          DataSpec spec = new DataSpec.Builder()
              .setUri(nextJob.url)
              .setPosition(0L)
              .setLength(C.LENGTH_UNSET)
              .build();
          CacheWriter writer = new CacheWriter(cds, spec, null, null);
          synchronized (PRECACHE_LOCK) {
            if (!nextJob.url.equals(activePrecacheUrl)) {
              writer.cancel();
              continue;
            }
            activePrecacheWriter = writer;
          }
          writer.cache();
        }
        completed = isFullyCached(appCtx, nextJob.url);
      } catch (Throwable ignored) {
        completed = isFullyCached(appCtx, nextJob.url);
      } finally {
        synchronized (PRECACHE_LOCK) {
          if (nextJob.url.equals(activePrecacheUrl)) {
            activePrecacheWriter = null;
            activePrecacheUrl = "";
            activePrecacheExplicit = false;
          }
        }
        emitCacheEvent(appCtx, nextJob.url, completed, false, false);
      }
    }
  }

  public static void precacheHeadAsync(
      final Context ctx,
      final String url,
      final Map<String, String> headers) {
    if (ctx == null || url == null || (!url.startsWith("http://") && !url.startsWith("https://"))) return;
    // R2 曲库不做 512KB Range 试探，直接由整首顺序缓存按需完成。
    if (isR2MusicUrl(url)) return;
    enqueueFullCache(ctx, url, headers, false);
  }

  public static void precacheFullTrackAsync(
      final Context ctx,
      final String url,
      final Map<String, String> headers) {
    enqueueFullCache(ctx, url, headers, false);
  }

  private static long dirSize(File f) {
    if (f == null || !f.exists()) return 0L;
    if (f.isFile()) return f.length();
    File[] children = f.listFiles();
    if (children == null) return 0L;
    long sum = 0L;
    for (File child : children) {
      sum += dirSize(child);
    }
    return sum;
  }

  private static final class DynamicLruCacheEvictor implements CacheEvictor {
    private final TreeSet<CacheSpan> leastRecentlyUsed;
    private volatile long maxBytes;
    private volatile boolean cacheInitialized = false;
    private long currentSize = 0L;

    DynamicLruCacheEvictor(long maxBytes) {
      this.maxBytes = Math.max(0L, maxBytes);
      this.leastRecentlyUsed = new TreeSet<>(DynamicLruCacheEvictor::compareSpans);
    }

    void setMaxBytes(long maxBytes) {
      this.maxBytes = Math.max(0L, maxBytes);
    }

    @Override
    public boolean requiresCacheSpanTouches() {
      return true;
    }

    @Override
    public void onCacheInitialized() {
      cacheInitialized = true;
    }

    @Override
    public void onStartFile(Cache cache, String key, long position, long length) {
      if (!cacheInitialized) return;
      if (length != C.LENGTH_UNSET) {
        long limit = maxBytes;
        long preEvict =
            limit > 0L
                ? Math.min(length, Math.min(8L * 1024L * 1024L, Math.max(0L, limit / 4L)))
                : length;
        evictInternal(cache, preEvict);
      }
    }

    @Override
    public void onSpanAdded(Cache cache, CacheSpan span) {
      synchronized (leastRecentlyUsed) {
        leastRecentlyUsed.add(span);
        currentSize += span.length;
      }
      if (cacheInitialized) {
        evictInternal(cache, 0L);
      }
    }

    @Override
    public void onSpanRemoved(Cache cache, CacheSpan span) {
      synchronized (leastRecentlyUsed) {
        leastRecentlyUsed.remove(span);
        currentSize -= span.length;
        if (currentSize < 0L) currentSize = 0L;
      }
    }

    @Override
    public void onSpanTouched(Cache cache, CacheSpan oldSpan, CacheSpan newSpan) {
      synchronized (leastRecentlyUsed) {
        if (leastRecentlyUsed.remove(oldSpan)) {
          currentSize -= oldSpan.length;
        }
        leastRecentlyUsed.add(newSpan);
        currentSize += newSpan.length;
        if (currentSize < 0L) currentSize = 0L;
      }
    }

    private CacheSpan pickEvictableSpanLocked(Set<String> unremovableKeys) {
      String active = activePrecacheUrl;
      for (CacheSpan span : leastRecentlyUsed) {
        if ((active == null || active.isEmpty() || !active.equals(span.key))
            && (unremovableKeys == null || span.key == null || !unremovableKeys.contains(span.key))) {
          return span;
        }
      }
      return null;
    }

    private void removeVictimWholeOrSpan(Cache cache, CacheSpan victim) {
      if (victim == null) return;
      if (cache instanceof SimpleCache && victim.key != null && !victim.key.isEmpty()) {
        try {
          ((SimpleCache) cache).removeResource(victim.key);
          return;
        } catch (Throwable ignored) {}
      }
      cache.removeSpan(victim);
    }

    void evictExternal(Cache cache) {
      Set<String> unremovableKeys = new HashSet<>();
      int maxLoops;
      synchronized (leastRecentlyUsed) {
        maxLoops = leastRecentlyUsed.size() + 4;
      }
      for (int i = 0; i < maxLoops; i++) {
        CacheSpan victim;
        long beforeSize;
        synchronized (leastRecentlyUsed) {
          if (currentSize <= maxBytes || leastRecentlyUsed.isEmpty()) return;
          victim = pickEvictableSpanLocked(unremovableKeys);
          beforeSize = currentSize;
        }
        if (victim == null) return;
        try {
          removeVictimWholeOrSpan(cache, victim);
        } catch (Throwable ignored) {
          if (victim.key == null) return;
          unremovableKeys.add(victim.key);
          continue;
        }
        synchronized (leastRecentlyUsed) {
          if (currentSize >= beforeSize) {
            if (victim.key == null) return;
            unremovableKeys.add(victim.key);
          }
        }
      }
    }

    private void evictInternal(Cache cache, long requiredSpace) {
      Set<String> unremovableKeys = new HashSet<>();
      int maxLoops;
      synchronized (leastRecentlyUsed) {
        maxLoops = leastRecentlyUsed.size() + 4;
      }
      for (int i = 0; i < maxLoops; i++) {
        CacheSpan victim;
        long beforeSize;
        synchronized (leastRecentlyUsed) {
          if (currentSize + requiredSpace <= maxBytes || leastRecentlyUsed.isEmpty()) return;
          victim = pickEvictableSpanLocked(unremovableKeys);
          beforeSize = currentSize;
        }
        if (victim == null) return;
        try {
          removeVictimWholeOrSpan(cache, victim);
        } catch (Throwable ignored) {
          if (victim.key == null) return;
          unremovableKeys.add(victim.key);
          continue;
        }
        synchronized (leastRecentlyUsed) {
          if (currentSize >= beforeSize) {
            if (victim.key == null) return;
            unremovableKeys.add(victim.key);
          }
        }
      }
    }

    private static int compareSpans(CacheSpan lhs, CacheSpan rhs) {
      long delta = lhs.lastTouchTimestamp - rhs.lastTouchTimestamp;
      if (delta == 0L) {
        return lhs.compareTo(rhs);
      }
      return delta < 0L ? -1 : 1;
    }
  }
}

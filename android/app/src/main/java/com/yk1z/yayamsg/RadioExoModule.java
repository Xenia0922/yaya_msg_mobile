package com.yk1z.yayamsg;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.LifecycleEventListener;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableArray;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;

import org.json.JSONArray;
import org.json.JSONObject;

import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class RadioExoModule extends ReactContextBaseJavaModule implements LifecycleEventListener {
  private static WeakReference<ReactApplicationContext> contextRef;
  private static volatile boolean pendingOpenFullScreen = false;
  private static volatile boolean hostResumed = true;
  private static final ExecutorService CACHE_EXECUTOR = Executors.newSingleThreadExecutor();
  private final Handler mainHandler = new Handler(Looper.getMainLooper());

  public RadioExoModule(ReactApplicationContext reactContext) {
    super(reactContext);
    contextRef = new WeakReference<>(reactContext);
    reactContext.addLifecycleEventListener(this);
  }

  static boolean isHostResumed() {
    return hostResumed;
  }

  @Override
  public void onHostResume() {
    hostResumed = true;
    YayaExoService.onHostForegrounded();
  }

  @Override
  public void onHostPause() {
    hostResumed = false;
  }

  @Override
  public void onHostDestroy() {
    hostResumed = false;
  }

  @Override
  public void invalidate() {
    try {
      getReactApplicationContext().removeLifecycleEventListener(this);
    } catch (Throwable ignored) {}
    super.invalidate();
  }

  @NonNull
  @Override
  public String getName() {
    return "RadioExoModule";
  }

  static boolean emitJs(Context ctx, String type, Map<String, Object> extra) {
    ReactApplicationContext rc = contextRef == null ? null : contextRef.get();
    if (rc == null || !rc.hasActiveReactInstance()) return false;
    WritableMap payload = Arguments.createMap();
    payload.putString("type", type);
    if (extra != null) {
      for (Map.Entry<String, Object> e : extra.entrySet()) {
        Object v = e.getValue();
        if (v instanceof String) payload.putString(e.getKey(), (String) v);
        else if (v instanceof Boolean) payload.putBoolean(e.getKey(), (Boolean) v);
        else if (v instanceof Integer) payload.putInt(e.getKey(), (Integer) v);
        else if (v instanceof Double) payload.putDouble(e.getKey(), (Double) v);
        else if (v instanceof Float) payload.putDouble(e.getKey(), ((Float) v).doubleValue());
        else if (v instanceof Long) payload.putDouble(e.getKey(), ((Long) v).doubleValue());
      }
    }
    try {
      rc.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class).emit("YayaExoEvent", payload);
      return true;
    } catch (Throwable ignored) {
      return false;
    }
  }

  public static void notifyOpenFullScreenMusic() {
    pendingOpenFullScreen = true;
    ReactApplicationContext rc = contextRef == null ? null : contextRef.get();
    if (rc == null || !rc.hasActiveReactInstance()) return;
    try {
      WritableMap payload = Arguments.createMap();
      payload.putBoolean("fromNotification", true);
      rc.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
          .emit("OpenFullScreenMusic", payload);
      pendingOpenFullScreen = false;
    } catch (Throwable ignored) {}
  }

  private void send(Intent i, boolean needsForegroundStart) {
    ReactApplicationContext ctx = getReactApplicationContext();
    try {
      if (!YayaExoService.serviceAlive && needsForegroundStart && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        i.putExtra("_fg", true);
        ctx.startForegroundService(i);
      } else {
        try {
          ctx.startService(i);
        } catch (IllegalStateException bgRestricted) {
          if (needsForegroundStart && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            i.putExtra("_fg", true);
            ctx.startForegroundService(i);
          } else {
            throw bgRestricted;
          }
        }
      }
    } catch (Throwable t) {
      android.util.Log.w("RadioExoModule", "start service failed action=" + i.getAction(), t);
    }
  }

  @ReactMethod
  public void playQueue(
      String queueJson,
      int index,
      double positionSec,
      boolean playing,
      String headersJson,
      double volume,
      int repeat,
      double speed) {
    Intent i = new Intent(getReactApplicationContext(), YayaExoService.class)
        .setAction(YayaExoService.ACTION_PLAY_QUEUE)
        .putExtra("queue", queueJson == null ? "[]" : queueJson)
        .putExtra("index", Math.max(0, index))
        .putExtra("position", positionSec)
        .putExtra("playing", playing)
        .putExtra("headers", headersJson == null ? "{}" : headersJson)
        .putExtra("volume", Math.max(0.0, Math.min(1.0, volume)))
        .putExtra("repeat", Math.max(0, repeat))
        .putExtra("speed", Math.max(0.5, Math.min(2.0, speed > 0 ? speed : 1.0)));
    send(i, true);
  }

  @ReactMethod
  public void control(String cmd, double value) {
    if ("stop".equals(cmd)) {
      if (YayaExoService.serviceAlive) {
        try {
          getReactApplicationContext().stopService(
              new Intent(getReactApplicationContext(), YayaExoService.class));
        } catch (Throwable ignored) {}
      }
      return;
    }
    boolean isStartCmd = "play".equals(cmd) || "resume".equals(cmd) || "play_pause".equals(cmd);
    if (!YayaExoService.serviceAlive && !isStartCmd) {
      return;
    }
    Intent i = new Intent(getReactApplicationContext(), YayaExoService.class)
        .putExtra("cmd", cmd)
        .putExtra("position", value);
    if ("repeat".equals(cmd)) {
      i.putExtra("repeat", (int) value);
    } else if ("speed".equals(cmd)) {
      i.putExtra("speed", value);
    } else if ("volume".equals(cmd)) {
      i.putExtra("volume", value);
    }
    send(i, isStartCmd);
  }

  @ReactMethod
  public void getPlaybackSnapshot(Promise promise) {
    mainHandler.post(() -> {
      try {
        Map<String, Object> snapshot = YayaExoService.getPlaybackSnapshot();
        WritableMap result = Arguments.createMap();
        for (Map.Entry<String, Object> e : snapshot.entrySet()) {
          Object v = e.getValue();
          if (v instanceof String) result.putString(e.getKey(), (String) v);
          else if (v instanceof Boolean) result.putBoolean(e.getKey(), (Boolean) v);
          else if (v instanceof Number) result.putDouble(e.getKey(), ((Number) v).doubleValue());
        }
        promise.resolve(result);
      } catch (Throwable t) {
        promise.reject("snapshot_error", t);
      }
    });
  }

  @ReactMethod
  public void setSkipHints(String nextJson, String prevJson) {
    if (!YayaExoService.serviceAlive) return;
    Intent i = new Intent(getReactApplicationContext(), YayaExoService.class)
        .setAction(YayaExoService.ACTION_SET_HINTS)
        .putExtra("next", nextJson == null ? "null" : nextJson)
        .putExtra("prev", prevJson == null ? "null" : prevJson);
    send(i, false);
  }

  @ReactMethod
  public void updateArt(String trackId, String artPath) {
    if (artPath == null || artPath.isEmpty() || !YayaExoService.serviceAlive) return;
    Intent i = new Intent(getReactApplicationContext(), YayaExoService.class)
        .setAction(YayaExoService.ACTION_UPDATE_ART)
        .putExtra("trackId", trackId == null ? "" : trackId)
        .putExtra("art", artPath);
    send(i, false);
  }

  @ReactMethod
  public void getMusicCacheStats(Promise promise) {
    final Context ctx = getReactApplicationContext();
    CACHE_EXECUTOR.execute(() -> {
      try {
        long usedBytes = MusicCacheManager.getUsedBytes(ctx);
        int limitMb = MusicCacheManager.getLimitMb(ctx);
        WritableMap m = Arguments.createMap();
        m.putDouble("usedBytes", (double) usedBytes);
        m.putInt("limitMb", limitMb);
        promise.resolve(m);
      } catch (Throwable t) {
        promise.reject("cache_stats_error", t);
      }
    });
  }

  @ReactMethod
  public void setMusicCacheLimitMb(int mb) {
    MusicCacheManager.setLimitMb(getReactApplicationContext(), mb);
  }

  @ReactMethod
  public void setR2MusicHeaders(@Nullable String userAgent, @Nullable String referer) {
    MusicCacheManager.setR2MusicHeaders(userAgent, referer);
  }

  private static WritableMap snapshotToWritableMap(MusicCacheManager.CacheSnapshot snap) {
    WritableMap m = Arguments.createMap();
    m.putDouble("usedBytes", (double) snap.usedBytes);
    m.putInt("limitMb", snap.limitMb);
    m.putString("activeUrl", snap.activeUrl == null ? "" : snap.activeUrl);
    m.putInt("queuedCount", snap.queuedCount);
    WritableArray fullArr = Arguments.createArray();
    if (snap.fullyCachedUrls != null) {
      for (String u : snap.fullyCachedUrls) fullArr.pushString(u);
    }
    WritableArray partialArr = Arguments.createArray();
    if (snap.partialUrls != null) {
      for (String u : snap.partialUrls) partialArr.pushString(u);
    }
    m.putArray("fullyCachedUrls", fullArr);
    m.putArray("partialUrls", partialArr);
    return m;
  }

  @ReactMethod
  public void getCachedMusicSnapshot(Promise promise) {
    final Context ctx = getReactApplicationContext();
    CACHE_EXECUTOR.execute(() -> {
      try {
        MusicCacheManager.CacheSnapshot snap = MusicCacheManager.getCachedSnapshot(ctx);
        promise.resolve(snapshotToWritableMap(snap));
      } catch (Throwable t) {
        promise.reject("cache_snapshot_error", t);
      }
    });
  }

  @ReactMethod
  public void precacheTracks(String urlsJson, String headersJson, Promise promise) {
    final Context ctx = getReactApplicationContext();
    CACHE_EXECUTOR.execute(() -> {
      try {
        List<String> urls = new ArrayList<>();
        if (urlsJson != null && !urlsJson.isEmpty()) {
          JSONArray arr = new JSONArray(urlsJson);
          for (int i = 0; i < arr.length(); i++) {
            String u = arr.optString(i, "").trim();
            if (!u.isEmpty()) urls.add(u);
          }
        }
        Map<String, String> headers = new HashMap<>();
        if (headersJson != null && !headersJson.isEmpty()) {
          JSONObject jo = new JSONObject(headersJson);
          Iterator<String> it = jo.keys();
          while (it.hasNext()) {
            String k = it.next();
            headers.put(k, jo.optString(k, ""));
          }
        }
        int[] counts = MusicCacheManager.enqueueFullCaches(ctx, urls, headers);
        WritableMap res = Arguments.createMap();
        res.putInt("queued", counts[0]);
        res.putInt("skipped", counts[1]);
        promise.resolve(res);
      } catch (Throwable t) {
        promise.reject("precache_tracks_error", t);
      }
    });
  }

  @ReactMethod
  public void removeCachedTrack(String url, Promise promise) {
    final Context ctx = getReactApplicationContext();
    CACHE_EXECUTOR.execute(() -> {
      try {
        MusicCacheManager.removeCachedTrack(ctx, url);
        MusicCacheManager.CacheSnapshot snap = MusicCacheManager.getCachedSnapshot(ctx);
        promise.resolve(snapshotToWritableMap(snap));
      } catch (Throwable t) {
        promise.reject("remove_cached_track_error", t);
      }
    });
  }

  @ReactMethod
  public void clearMusicCache(Promise promise) {
    final Context ctx = getReactApplicationContext();
    CACHE_EXECUTOR.execute(() -> {
      try {
        long usedBytes = MusicCacheManager.clearCache(ctx);
        int limitMb = MusicCacheManager.getLimitMb(ctx);
        WritableMap m = Arguments.createMap();
        m.putDouble("usedBytes", (double) usedBytes);
        m.putInt("limitMb", limitMb);
        promise.resolve(m);
      } catch (Throwable t) {
        promise.reject("cache_clear_error", t);
      }
    });
  }

  @ReactMethod
  public void consumePendingOpenFullScreen(Promise promise) {
    boolean val = pendingOpenFullScreen;
    pendingOpenFullScreen = false;
    promise.resolve(val);
  }
}

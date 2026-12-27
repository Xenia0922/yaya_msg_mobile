package com.yk1z.yayamsg;

import android.app.Activity;
import android.net.Uri;
import android.os.Build;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;

import androidx.annotation.NonNull;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.UiThreadUtil;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;

import java.io.File;
import java.lang.ref.WeakReference;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

public class LivePlayerModule extends ReactContextBaseJavaModule {
  private static WeakReference<ReactApplicationContext> contextRef;
  private final Map<String, LiveAudioChunks> transcripts = new ConcurrentHashMap<>();
  private volatile String activeTranscriptId;

  public LivePlayerModule(ReactApplicationContext reactContext) {
    super(reactContext);
    contextRef = new WeakReference<>(reactContext);
  }

  private static boolean safeHasActiveInstance(ReactApplicationContext context) {
    if (context == null) return false;
    try {
      return context.hasActiveReactInstance();
    } catch (Throwable ignored) {
      return false;
    }
  }

  private static void safeResolve(Promise promise, Object value) {
    try {
      promise.resolve(value);
    } catch (Throwable ignored) {
    }
  }

  private static void safeReject(Promise promise, String code, String message) {
    try {
      promise.reject(code, message);
    } catch (Throwable ignored) {
    }
  }

  @NonNull
  @Override
  public String getName() {
    return "LivePlayerModule";
  }

  @ReactMethod
  public void startTranscript(String url, Promise promise) {
    startTranscriptWithId(url, java.util.UUID.randomUUID().toString(), promise);
  }

  @ReactMethod
  public void startTranscriptWithId(String url, String rawSessionId, Promise promise) {
    final String sessionId = (rawSessionId == null || rawSessionId.trim().isEmpty())
        ? java.util.UUID.randomUUID().toString()
        : rawSessionId.trim();
    UiThreadUtil.runOnUiThread(() -> {
      ReactApplicationContext context = getReactApplicationContext();
      if (!safeHasActiveInstance(context)) {
        safeReject(promise, "E_LIVE_CONTEXT", "播放器上下文不可用");
        return;
      }
      String targetUrl = url == null ? "" : url.trim();
      LiveExoView view = LiveExoView.findTranscribableInstance(targetUrl);
      if (view == null || !view.canTranscribe(targetUrl)) {
        safeReject(promise, "E_LIVE_SOURCE", "当前直播源暂不支持转写");
        return;
      }
      String prevId = activeTranscriptId;
      if (prevId != null && !prevId.equals(sessionId)) {
        LiveAudioChunks prev = transcripts.remove(prevId);
        if (prev != null) prev.finish("source");
      }
      LiveAudioChunks sameId = transcripts.remove(sessionId);
      if (sameId != null) sameId.finish("source");

      File directory = new File(context.getCacheDir(), "live-transcript");
      final LiveAudioChunks[] holder = new LiveAudioChunks[1];
      LiveAudioChunks session = new LiveAudioChunks(directory, new LiveAudioChunks.Listener() {
        @Override
        public void onChunk(File file, long durationMs) {
          try {
            if (!safeHasActiveInstance(context)) {
              file.delete();
              return;
            }
            WritableMap data = Arguments.createMap();
            data.putString("sessionId", sessionId);
            data.putString("uri", Uri.fromFile(file).toString());
            data.putDouble("durationMs", durationMs);
            context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                .emit("YayaLiveAudioChunk", data);
          } catch (Throwable ignored) {
            file.delete();
          }
        }

        @Override
        public void onEnded(String reason) {
          try {
            boolean removed = transcripts.remove(sessionId, holder[0]);
            if (removed && sessionId.equals(activeTranscriptId)) {
              activeTranscriptId = null;
            }
            if (!safeHasActiveInstance(context)) return;
            WritableMap data = Arguments.createMap();
            data.putString("sessionId", sessionId);
            data.putString("reason", reason);
            context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                .emit("YayaLiveAudioEnded", data);
          } catch (Throwable ignored) {
          }
        }
      });
      holder[0] = session;
      transcripts.put(sessionId, session);
      activeTranscriptId = sessionId;
      safeResolve(promise, sessionId);
      view.attachTranscript(session);
    });
  }

  @ReactMethod
  public void stopTranscript(Promise promise) {
    UiThreadUtil.runOnUiThread(() -> stopTranscriptInternal(activeTranscriptId, promise));
  }

  @ReactMethod
  public void stopTranscriptById(String sessionId, Promise promise) {
    UiThreadUtil.runOnUiThread(() -> stopTranscriptInternal(sessionId, promise));
  }

  private void stopTranscriptInternal(String sessionId, Promise promise) {
    if (sessionId == null || sessionId.isEmpty()) {
      safeResolve(promise, null);
      return;
    }
    LiveAudioChunks session = transcripts.remove(sessionId);
    if (sessionId.equals(activeTranscriptId)) {
      activeTranscriptId = null;
    }
    if (session == null) {
      safeResolve(promise, null);
      return;
    }
    session.finish("stop").whenComplete((v, err) ->
        UiThreadUtil.runOnUiThread(() -> safeResolve(promise, null)));
  }

  @Override
  public void invalidate() {
    activeTranscriptId = null;
    for (Map.Entry<String, LiveAudioChunks> entry : transcripts.entrySet()) {
      LiveAudioChunks session = transcripts.remove(entry.getKey());
      if (session != null) session.finish("release");
    }
    ReactApplicationContext ref = contextRef == null ? null : contextRef.get();
    if (ref == null || ref == getReactApplicationContext()) {
      contextRef = null;
    }
    super.invalidate();
  }

  public static void emitLiveSize(String url, int width, int height) {
    emitLiveSize(url, width, height, width, height, width > height, false);
  }

  public static void emitLiveSize(
      String url,
      int width,
      int height,
      int visualWidth,
      int visualHeight,
      boolean isLandscape,
      boolean isPillarboxed) {
    ReactApplicationContext context = contextRef == null ? null : contextRef.get();
    if (context == null) return;
    try {
      if (!context.hasActiveCatalystInstance()) return;
      WritableMap payload = Arguments.createMap();
      payload.putString("url", url == null ? "" : url);
      payload.putInt("width", width);
      payload.putInt("height", height);
      payload.putInt("visualWidth", visualWidth > 0 ? visualWidth : width);
      payload.putInt("visualHeight", visualHeight > 0 ? visualHeight : height);
      payload.putBoolean("isLandscape", isLandscape);
      payload.putBoolean("isPillarboxed", isPillarboxed);
      context
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
          .emit("LivePlayer:size", payload);
    } catch (Throwable ignored) {
    }
  }

  public static void emitLiveError(String url, String message) {
    ReactApplicationContext context = contextRef == null ? null : contextRef.get();
    if (context == null) return;
    try {
      if (!context.hasActiveCatalystInstance()) return;
      WritableMap payload = Arguments.createMap();
      payload.putString("url", url == null ? "" : url);
      payload.putString("message", message == null ? "" : message);
      context
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
          .emit("LivePlayer:error", payload);
    } catch (Throwable ignored) {
    }
  }

  @ReactMethod
  public void setImmersive(boolean enabled) {
    Activity activity = getCurrentActivity();
    if (activity == null) return;
    activity.runOnUiThread(() -> {
      Window window = activity.getWindow();
      if (enabled) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          WindowInsetsController controller = window.getInsetsController();
          if (controller != null) {
            controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
            controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
          }
        } else {
          window.getDecorView().setSystemUiVisibility(
              View.SYSTEM_UI_FLAG_FULLSCREEN
                  | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                  | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                  | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                  | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                  | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
        }
      } else {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          WindowInsetsController controller = window.getInsetsController();
          if (controller != null) {
            controller.show(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
          }
        } else {
          window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
        }
      }
    });
  }
}

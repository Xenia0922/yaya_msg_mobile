package com.yk1z.yayamsg;

import android.app.Activity;
import android.app.PendingIntent;
import android.app.PictureInPictureParams;
import android.app.RemoteAction;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.res.Configuration;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Rational;
import android.view.Window;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;

public class PipModule extends ReactContextBaseJavaModule {

  private static final String TAG = "YayaPip";

  public static volatile boolean videoPlaying = false;

  public static volatile boolean pipEnabled = false;

  public static volatile boolean netfaceActive = false;

  private static volatile boolean compactWindowMode = false;
  private static volatile boolean internalParamsUpdate = false;

  private static volatile float pipAspectW = 16f;
  private static volatile float pipAspectH = 9f;

  public static final String ACTION_PIP_TOGGLE = "yaya.pip.toggle";

  public static final String EVENT_PIP_TOGGLE = "PipToggleCmd";

  public static final String EVENT_PIP_DENIED = "PipDenied";

  public static final String EVENT_SYSTEM_INSETS_CHANGED = "SystemInsetsChanged";

  private static volatile Boolean explicitWindowDark = null;
  private static volatile String lastInsetsSignature = null;

  private static volatile ReactApplicationContext savedReactContext;
  private static volatile Context savedAppContext;
  private static final Handler main = new Handler(Looper.getMainLooper());
  private boolean receiverRegistered = false;
  private final BroadcastReceiver toggleReceiver = new BroadcastReceiver() {
    @Override public void onReceive(Context context, Intent intent) {
      emitToggleToJs();
    }
  };

  public PipModule(ReactApplicationContext reactContext) {
    super(reactContext);
    savedReactContext = reactContext;
    savedAppContext = reactContext.getApplicationContext();
  }

  @NonNull
  @Override
  public String getName() {
    return "PipController";
  }

  @Override
  public void initialize() {
    super.initialize();
    Context appCtx = savedAppContext;
    if (appCtx == null) return;
    try {
      IntentFilter f = new IntentFilter(ACTION_PIP_TOGGLE);
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        appCtx.registerReceiver(toggleReceiver, f, Context.RECEIVER_NOT_EXPORTED);
      } else {
        appCtx.registerReceiver(toggleReceiver, f);
      }
      receiverRegistered = true;
    } catch (Throwable ignored) {

    }
  }

  @ReactMethod
  public void setVideoPlaying(boolean playing) {
    videoPlaying = playing;
    android.util.Log.i(TAG, "setVideoPlaying=" + playing + " pipEnabled=" + pipEnabled);
    diag("INFO", "setVideoPlaying=" + playing + " pipEnabled=" + pipEnabled);
    refreshPipActions();
  }

  @ReactMethod
  public void setPipEnabled(boolean enabled) {
    pipEnabled = enabled;
    android.util.Log.i(TAG, "setPipEnabled=" + enabled + " videoPlaying=" + videoPlaying);
    diag("INFO", "setPipEnabled=" + enabled + " videoPlaying=" + videoPlaying);
    refreshPipActions();
  }

  @ReactMethod
  public void setNetfaceActive(boolean active) {
    netfaceActive = active;
    android.util.Log.i(TAG, "setNetfaceActive=" + active);
    diag("INFO", "setNetfaceActive=" + active);
    refreshPipActions();
  }

  @ReactMethod
  public void getNavigationInset(Promise promise) {
    main.post(() -> {
      Activity activity = getCurrentActivity();
      if (activity == null) { promise.resolve(null); return; }
      WindowInsetsCompat compat = ViewCompat.getRootWindowInsets(activity.getWindow().getDecorView());
      if (compat == null) { promise.resolve(null); return; }
      int pixels = compat.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom;
      float density = activity.getResources().getDisplayMetrics().density;
      if (density <= 0f) density = 1f;
      promise.resolve(pixels / density);
    });
  }

  @ReactMethod
  public void getSystemInsets(Promise promise) {
    main.post(() -> {
      Activity activity = getCurrentActivity();
      if (activity == null) { promise.resolve(null); return; }
      WritableMap map = buildSystemInsetsMap(activity, null);
      promise.resolve(map);
    });
  }

  @ReactMethod
  public void setWindowTheme(boolean isDark) {
    explicitWindowDark = isDark;
    main.post(() -> {
      Activity activity = getCurrentActivity();
      if (activity != null && !activity.isFinishing() && !activity.isDestroyed()) {
        applyWindowThemeToActivity(activity, isDark);
      }
    });
  }

  @ReactMethod
  public void dismissSplash() {
    main.post(() -> {
      Activity activity = getCurrentActivity();
      if (activity instanceof MainActivity && !activity.isFinishing() && !activity.isDestroyed()) {
        ((MainActivity) activity).dismissNativeSplash();
      }
    });
  }

  public static void applyResolvedWindowTheme(@Nullable Activity activity) {
    if (activity == null || activity.isFinishing() || activity.isDestroyed()) return;
    Boolean explicit = explicitWindowDark;
    boolean isDark = explicit != null
        ? explicit
        : (activity.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
            == Configuration.UI_MODE_NIGHT_YES;
    applyWindowThemeToActivity(activity, isDark);
  }

  private static void applyWindowThemeToActivity(Activity activity, boolean isDark) {
    try {
      Window window = activity.getWindow();
      if (window != null) {
        window.setBackgroundDrawable(new ColorDrawable(isDark ? 0xFF0B0B0F : 0xFFECEDF1));
        try {
          WindowInsetsControllerCompat controller =
              WindowCompat.getInsetsController(window, window.getDecorView());
          if (controller != null) {
            controller.setAppearanceLightStatusBars(!isDark);
            controller.setAppearanceLightNavigationBars(!isDark);
          }
        } catch (Throwable ignored) {}
      }
    } catch (Throwable ignored) {}
  }

  private static double pxToDp(int px, float density) {
    if (px <= 0) return 0d;
    return Math.round((px / density) * 100.0) / 100.0;
  }

  private static int readSystemNavigationMode(Context ctx) {
    try {
      int mode = Settings.Secure.getInt(ctx.getContentResolver(), "navigation_mode", -1);
      if (mode == 0 || mode == 1 || mode == 2) return mode;
    } catch (Throwable ignored) {}
    try {
      int miui = Settings.Global.getInt(ctx.getContentResolver(), "force_fsg_nav_bar", -1);
      if (miui == 1) return 2;
      if (miui == 0) return 0;
    } catch (Throwable ignored) {}
    return -1;
  }

  private static String classifyNavMode(
      double bottomDp,
      double tappableBottomDp,
      double leftDp,
      double rightDp,
      int sysNavMode
  ) {
    if (tappableBottomDp > 0) return "buttons";
    double sideMax = Math.max(leftDp, rightDp);
    if (sideMax >= 36.0) return "buttons";
    if (bottomDp <= 0.0 && sideMax <= 0.0) return "none";
    if (sysNavMode == 2) return "gesture";
    if (sysNavMode == 0 || sysNavMode == 1) return "buttons";
    if (bottomDp >= 36.0) return "buttons";
    return "gesture";
  }

  @Nullable
  private static WritableMap buildSystemInsetsMap(
      @Nullable Activity activity,
      @Nullable WindowInsetsCompat overrideInsets
  ) {
    if (activity == null) return null;
    Window window = activity.getWindow();
    if (window == null) return null;
    WindowInsetsCompat compat = overrideInsets != null
        ? overrideInsets
        : ViewCompat.getRootWindowInsets(window.getDecorView());
    if (compat == null) return null;

    float density = activity.getResources().getDisplayMetrics().density;
    if (density <= 0f) density = 1f;

    Insets topInsets = compat.getInsets(
        WindowInsetsCompat.Type.statusBars() | WindowInsetsCompat.Type.displayCutout()
    );
    Insets navInsets = compat.getInsets(WindowInsetsCompat.Type.navigationBars());
    Insets tappableInsets = compat.getInsets(WindowInsetsCompat.Type.tappableElement());

    double topDp = pxToDp(topInsets.top, density);
    double bottomDp = pxToDp(navInsets.bottom, density);
    double leftDp = pxToDp(Math.max(topInsets.left, navInsets.left), density);
    double rightDp = pxToDp(Math.max(topInsets.right, navInsets.right), density);
    double tappableBottomDp = pxToDp(tappableInsets.bottom, density);
    int sysNavMode = readSystemNavigationMode(activity);
    String navMode = classifyNavMode(bottomDp, tappableBottomDp, leftDp, rightDp, sysNavMode);

    lastInsetsSignature = topDp + "|" + bottomDp + "|" + leftDp + "|" + rightDp + "|" + navMode;

    WritableMap map = Arguments.createMap();
    map.putDouble("top", topDp);
    map.putDouble("bottom", bottomDp);
    map.putDouble("left", leftDp);
    map.putDouble("right", rightDp);
    map.putDouble("tappableBottom", tappableBottomDp);
    map.putString("navMode", navMode);
    return map;
  }

  public static void notifySystemInsetsChanged(
      @Nullable Activity activity,
      @Nullable WindowInsetsCompat overrideInsets
  ) {
    if (activity == null || savedReactContext == null) return;
    String prevSig = lastInsetsSignature;
    WritableMap map = buildSystemInsetsMap(activity, overrideInsets);
    if (map == null) return;
    if (lastInsetsSignature != null && lastInsetsSignature.equals(prevSig)) return;
    main.post(() -> {
      try {
        if (savedReactContext == null) return;
        savedReactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
            .emit(EVENT_SYSTEM_INSETS_CHANGED, map);
      } catch (Throwable ignored) {}
    });
  }

  public static Activity getAppActivity() {
    return savedReactContext != null ? savedReactContext.getCurrentActivity() : null;
  }

  public static void setCompactWindowMode(boolean compact) {
    compactWindowMode = compact;
  }

  public static boolean isCompactWindowMode() {
    return compactWindowMode;
  }

  public static boolean isInternalParamsUpdate() {
    return internalParamsUpdate;
  }

  public static void setInternalParamsUpdate(boolean active) {
    internalParamsUpdate = active;
  }

  public static boolean isInPipMode() {
    if (savedReactContext != null) {
      Activity a = savedReactContext.getCurrentActivity();
      if (a != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        return a.isInPictureInPictureMode();
      }
    }
    return false;
  }

  public static boolean canUsePip(Context ctx) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
    try {
      android.app.AppOpsManager ops =
          (android.app.AppOpsManager) ctx.getSystemService(Context.APP_OPS_SERVICE);
      if (ops == null) return true;
      int mode = ops.checkOpNoThrow(
          android.app.AppOpsManager.OPSTR_PICTURE_IN_PICTURE,
          android.os.Process.myUid(),
          ctx.getPackageName());
      return mode != android.app.AppOpsManager.MODE_IGNORED && mode != android.app.AppOpsManager.MODE_ERRORED;
    } catch (Throwable t) {

      return true;
    }
  }

  public static void diag(String level, String msg) {
    Context ctx = savedReactContext != null ? savedReactContext.getApplicationContext() : null;
    if (ctx != null) NativeDiag.log(ctx, level, "pip", msg);
  }

  public static void emitPipDenied(String reason) {
    android.util.Log.w(TAG, "emitPipDenied reason=" + reason);
    diag("WARN", "emitPipDenied reason=" + reason);
    if (savedReactContext == null) return;
    main.post(() -> {
      try {
        WritableMap m = Arguments.createMap();
        m.putString("reason", reason);
        savedReactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
            .emit(EVENT_PIP_DENIED, m);
      } catch (Throwable ignored) {}
    });
  }

  private synchronized void cleanupModule() {
    if (receiverRegistered && savedAppContext != null) {
      try {
        savedAppContext.unregisterReceiver(toggleReceiver);
      } catch (Throwable ignored) {}
    }
    receiverRegistered = false;
    savedReactContext = null;
    savedAppContext = null;
  }

  @Override
  public void invalidate() {
    cleanupModule();
    super.invalidate();
  }

  @Override
  public void onCatalystInstanceDestroy() {
    cleanupModule();
    super.onCatalystInstanceDestroy();
  }

  @ReactMethod
  public void setAspectRatio(double w, double h) {
    if (w > 0 && h > 0) {
      float nextW = (float) w;
      float nextH = (float) h;
      if (Math.abs(pipAspectW - nextW) < 0.001f && Math.abs(pipAspectH - nextH) < 0.001f) {
        return;
      }
      pipAspectW = nextW;
      pipAspectH = nextH;
      refreshPipActions();
    }
  }

  @ReactMethod
  public void enterPip() {
    // 云握手通话期间禁止任何路径进入 PiP（包括 JS 显式调用），避免摄像头预览被系统小窗劫持。
    if (netfaceActive) {
      emitPipDenied("netface");
      return;
    }
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
    main.post(() -> {
      Activity activity = getCurrentActivity();
      if (activity == null || activity.isDestroyed() || activity.isFinishing() || activity.isInPictureInPictureMode()) return;
      if (!canUsePip(activity)) { emitPipDenied("appops"); return; }
      PipOverlayController.setHidden(activity, true);
      emitPipChanged(true);
      try {
        internalParamsUpdate = true;
        try {
          if (activity.enterPictureInPictureMode(buildPipParams(false))) return;
        } finally {
          internalParamsUpdate = false;
        }
      } catch (Exception ignored) {}
      PipOverlayController.setHidden(activity, false);
      emitPipChanged(false);
      emitPipDenied("enter-failed");
    });
  }

  public static void refreshPipActions() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
    if (savedReactContext == null) {
      android.util.Log.w(TAG, "refreshPip: savedReactContext=null");
      return;
    }
    final boolean vp = videoPlaying, pe = pipEnabled;
    main.post(() -> {
      try {
        ReactApplicationContext rc = savedReactContext;
        if (rc == null) return;
        Activity activity = rc.getCurrentActivity();
        if (activity == null || activity.isDestroyed()) {
          android.util.Log.w(TAG, "refreshPip: activity=" + activity);
          return;
        }
        PictureInPictureParams p = buildPipParams();
        internalParamsUpdate = true;
        try {
          activity.setPictureInPictureParams(p);
        } finally {
          internalParamsUpdate = false;
        }
        android.util.Log.i(TAG, "refreshPip ok autoEnter=" + (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && p.isAutoEnterEnabled())
            + " vp=" + vp + " pe=" + pe + " ratio=" + p.getAspectRatio());
        diag("INFO", "refreshPip ok autoEnter=" + (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && p.isAutoEnterEnabled())
            + " vp=" + vp + " pe=" + pe + " ratio=" + p.getAspectRatio());
      } catch (Throwable e) {
        android.util.Log.w(TAG, "refreshPip failed: " + e);
      }
    });
  }

  public static PictureInPictureParams buildPipParams() {
    return buildPipParams(videoPlaying && pipEnabled && !netfaceActive);
  }

  public static PictureInPictureParams buildPipParams(boolean autoEnter) {
    try {
      float ratio = Math.max(0.4185f, Math.min(2.39f, pipAspectW / pipAspectH));
      PictureInPictureParams.Builder b = new PictureInPictureParams.Builder()
          .setAspectRatio(new Rational(Math.round(ratio * 10000), 10000));
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        b.setAutoEnterEnabled(autoEnter);
        b.setSeamlessResizeEnabled(false);
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        RemoteAction action = buildToggleAction();
        if (action != null) b.setActions(java.util.Collections.singletonList(action));
      }
      return b.build();
    } catch (Exception e) {
      return new PictureInPictureParams.Builder().build();
    }
  }

  private static RemoteAction buildToggleAction() {
    if (savedAppContext == null) return null;
    try {
      int iconRes = videoPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play;
      String label = videoPlaying ? "pause" : "play";
      Intent intent = new Intent(ACTION_PIP_TOGGLE).setPackage(savedAppContext.getPackageName());
      int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
      PendingIntent pi = PendingIntent.getBroadcast(savedAppContext, 1001, intent, flags);
      return new RemoteAction(Icon.createWithResource(savedAppContext, iconRes), label, label, pi);
    } catch (Throwable t) {
      return null;
    }
  }

  private static void emitToggleToJs() {
    if (savedReactContext == null) return;
    main.post(() -> {
      try {
        WritableMap m = Arguments.createMap();
        m.putBoolean("playing", videoPlaying);
        savedReactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
            .emit(EVENT_PIP_TOGGLE, m);
      } catch (Throwable ignored) {

      }
    });
  }

  public static final String EVENT_PIP_CHANGED = "PipEnteredChanged";

  public static void emitPipChanged(boolean entered) {
    if (savedReactContext == null) return;
    main.post(() -> {
      try {
        savedReactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
            .emit(EVENT_PIP_CHANGED, entered);
      } catch (Throwable ignored) {}
    });
  }
}

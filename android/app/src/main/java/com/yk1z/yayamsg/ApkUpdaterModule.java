package com.yk1z.yayamsg;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.util.Log;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;

import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

public class ApkUpdaterModule extends ReactContextBaseJavaModule {
  private static final String NAME = "ApkUpdater";
  private static final String EVENT = "ApkUpdaterProgress";
  private static final long REUSE_VERIFIED_APK_TTL_MS = 30L * 60L * 1000L;

  private static final class VerifiedApk {
    final String canonicalPath;
    final long length;
    final long lastModified;

    VerifiedApk(String canonicalPath, long length, long lastModified) {
      this.canonicalPath = canonicalPath;
      this.length = length;
      this.lastModified = lastModified;
    }

    boolean matches(String path, File file) {
      return canonicalPath.equals(path)
          && file.exists()
          && file.isFile()
          && file.length() == length
          && file.lastModified() == lastModified;
    }
  }

  private static final class VerifyFailureException extends Exception {
    final String code;

    VerifyFailureException(String code, String message) {
      super(message);
      this.code = code;
    }
  }

  private volatile VerifiedApk lastVerified = null;

  private static final class DownloadTask {
    final AtomicBoolean cancelled = new AtomicBoolean(false);
    final AtomicReference<HttpURLConnection> connection = new AtomicReference<>(null);

    void cancel() {
      cancelled.set(true);
      HttpURLConnection conn = connection.getAndSet(null);
      if (conn != null) {
        Thread t = new Thread(() -> {
          try {
            conn.disconnect();
          } catch (Throwable ignored) {
          }
        }, "apk-updater-cancel");
        t.setDaemon(true);
        t.start();
      }
    }
  }

  private final ExecutorService io = Executors.newSingleThreadExecutor();
  private final AtomicReference<DownloadTask> activeDownload = new AtomicReference<>(null);

  public ApkUpdaterModule(ReactApplicationContext reactContext) {
    super(reactContext);
  }

  @Override
  public String getName() {
    return NAME;
  }

  @ReactMethod
  public void getDeviceAbi(Promise promise) {
    try {
      String[] abis = Build.SUPPORTED_ABIS;
      promise.resolve(abis != null && abis.length > 0 ? abis[0] : "");
    } catch (Throwable t) {
      promise.resolve("");
    }
  }

  @ReactMethod
  public void canInstall(Promise promise) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        promise.resolve(getReactApplicationContext().getPackageManager().canRequestPackageInstalls());
      } else {
        promise.resolve(true);
      }
    } catch (Throwable t) {
      promise.resolve(false);
    }
  }

  @ReactMethod
  public void openInstallPermissionSettings() {
    ReactApplicationContext ctx = getReactApplicationContext();
    try {
      Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
          Uri.parse("package:" + ctx.getPackageName()));
      i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
      ctx.startActivity(i);
    } catch (Throwable ignored) {

      try {
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.parse("package:" + ctx.getPackageName()));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(i);
      } catch (Throwable ignored2) {
      }
    }
  }

  @Override
  public void invalidate() {
    cancelDownload();
    try {
      io.shutdownNow();
    } catch (Throwable ignored) {
    }
    super.invalidate();
  }

  @ReactMethod
  public void cancelDownload() {
    DownloadTask prev = activeDownload.getAndSet(null);
    if (prev != null) {
      prev.cancel();
    }
  }

  @ReactMethod
  public void download(String url, String fallbackUrl, String fileName, Promise promise) {
    ReactApplicationContext ctx = getReactApplicationContext();
    File dir = new File(ctx.getCacheDir(), "updates");
    if (!dir.exists() && !dir.mkdirs()) {
      promise.reject("EIO", "无法创建下载目录");
      return;
    }
    final String safeName = safeUpdateFileName(fileName);
    if (safeName == null) {
      promise.reject("EINVAL", "下载文件名不合法");
      return;
    }
    final File out = new File(dir, safeName);
    final DownloadTask task = new DownloadTask();
    DownloadTask prev = activeDownload.getAndSet(task);
    if (prev != null) {
      prev.cancel();
    }
    final File tempOut = new File(dir, safeName + ".tmp." + System.nanoTime());

    try {
      io.execute(() -> {
        boolean promoted = false;
        try {
          cleanupStaleUpdates(dir, safeName);

          // 30 分钟内已下载并校验通过的同文件名安装包直接复用，避免授权返回或重开弹窗重复下载 80MB+。
          if (out.exists()
              && out.isFile()
              && out.length() > 0
              && (System.currentTimeMillis() - out.lastModified()) < REUSE_VERIFIED_APK_TTL_MS) {
            try {
              String outCanonical = out.getCanonicalPath();
              VerifiedApk cached = lastVerified;
              if (cached == null || !cached.matches(outCanonical, out)) {
                emitProgress(out.length(), out.length(), "verifying");
                verifyApkSinglePass(ctx, out);
                lastVerified = new VerifiedApk(outCanonical, out.length(), out.lastModified());
              } else {
                emitProgress(out.length(), out.length(), "verifying");
              }
              if (task.cancelled.get() || activeDownload.get() != task) {
                promise.reject("ECANCEL", "已取消下载");
                return;
              }
              promise.resolve(out.getAbsolutePath());
              return;
            } catch (Throwable ignored) {
              try {
                out.delete();
              } catch (Throwable ignored2) {
              }
              lastVerified = null;
            }
          }

          boolean ok = false;
          Exception last = null;
          try {
            ok = downloadToFile(url, tempOut, task);
          } catch (Exception e) {
            last = e;
          }
          if (!ok && !task.cancelled.get() && fallbackUrl != null && !fallbackUrl.isEmpty()) {
            try {
              ok = downloadToFile(fallbackUrl, tempOut, task);
              last = null;
            } catch (Exception e) {
              last = e;
            }
          }
          if (task.cancelled.get()) {
            promise.reject("ECANCEL", "已取消下载");
            return;
          }
          if (!ok) {
            throw last != null ? last : new Exception("下载失败");
          }

          long apkBytes = tempOut.length();
          emitProgress(apkBytes, apkBytes, "verifying");
          try {
            verifyApkSinglePass(ctx, tempOut);
          } catch (VerifyFailureException vfe) {
            promise.reject(vfe.code, vfe.getMessage());
            return;
          }

          if (task.cancelled.get() || activeDownload.get() != task) {
            promise.reject("ECANCEL", "已取消下载");
            return;
          }
          if (out.exists()) out.delete();
          if (!tempOut.renameTo(out)) {
            throw new Exception("保存安装包失败");
          }
          promoted = true;
          try {
            lastVerified = new VerifiedApk(out.getCanonicalPath(), out.length(), out.lastModified());
          } catch (Throwable ignored) {
            lastVerified = null;
          }
          promise.resolve(out.getAbsolutePath());
        } catch (Exception e) {
          if (task.cancelled.get()) {
            promise.reject("ECANCEL", "已取消下载");
          } else {
            promise.reject("EDOWNLOAD", e.getMessage() != null ? e.getMessage() : "下载失败");
          }
        } finally {
          activeDownload.compareAndSet(task, null);
          if (!promoted) {
            try {
              if (tempOut.exists()) tempOut.delete();
            } catch (Throwable ignored) {
            }
          }
        }
      });
    } catch (RejectedExecutionException re) {
      activeDownload.compareAndSet(task, null);
      promise.reject("ECANCEL", "更新器已销毁");
    }
  }

  @ReactMethod
  public void installFile(String path, Promise promise) {
    if (path == null || path.trim().isEmpty()) {
      promise.reject("EINVAL", "安装包路径无效");
      return;
    }
    final ReactApplicationContext ctx = getReactApplicationContext();
    try {
      io.execute(() -> {
        try {
          File updatesDir = new File(ctx.getCacheDir(), "updates");
          String updatesPrefix = updatesDir.getCanonicalPath() + File.separator;
          File f = new File(path);
          String targetCanonical = f.getCanonicalPath();
          if (!targetCanonical.startsWith(updatesPrefix)) {
            promise.reject("EACCESS", "仅允许安装更新缓存目录内的安装包");
            return;
          }
          if (!f.exists() || !f.isFile()) {
            promise.reject("ENOENT", "安装包不存在");
            return;
          }

          VerifiedApk cached = lastVerified;
          if (cached == null || !cached.matches(targetCanonical, f)) {
            try {
              verifyApkSinglePass(ctx, f);
            } catch (VerifyFailureException vfe) {
              promise.reject(vfe.code, vfe.getMessage());
              return;
            }
            lastVerified = new VerifiedApk(targetCanonical, f.length(), f.lastModified());
          }
          install(ctx, f);
          promise.resolve(true);
        } catch (InstallPermissionException pe) {
          promise.reject("NEED_PERMISSION", "需要「安装未知应用」权限");
        } catch (Exception e) {
          promise.reject("EINSTALL", e.getMessage() != null ? e.getMessage() : "无法启动安装器");
        }
      });
    } catch (RejectedExecutionException re) {
      promise.reject("EINSTALL", "更新器已销毁");
    }
  }

  private static Set<String> installedSignerDigests(PackageManager pm, String pkg) {
    Set<String> out = new HashSet<>();
    try {
      PackageInfo pi;
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        pi = pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES);
        if (pi == null || pi.signingInfo == null) return out;
        Signature[] sigs = pi.signingInfo.hasMultipleSigners()
            ? pi.signingInfo.getApkContentsSigners()
            : pi.signingInfo.getSigningCertificateHistory();
        if (sigs != null) for (Signature s : sigs) out.add(sha256Hex(s.toByteArray()));
      } else {
        pi = pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES);
        if (pi == null || pi.signatures == null) return out;
        for (Signature s : pi.signatures) out.add(sha256Hex(s.toByteArray()));
      }
    } catch (Throwable t) {
      Log.w("ApkUpdaterModule", "读取已安装应用签名失败 pkg=" + pkg, t);
    }
    return out;
  }

  private static Set<String> signerDigestsFromInfo(PackageInfo pi) {
    Set<String> out = new HashSet<>();
    if (pi == null) return out;
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        if (pi.signingInfo == null) return out;
        Signature[] sigs = pi.signingInfo.hasMultipleSigners()
            ? pi.signingInfo.getApkContentsSigners()
            : pi.signingInfo.getSigningCertificateHistory();
        if (sigs != null) for (Signature s : sigs) out.add(sha256Hex(s.toByteArray()));
      } else {
        if (pi.signatures == null) return out;
        for (Signature s : pi.signatures) out.add(sha256Hex(s.toByteArray()));
      }
    } catch (Throwable t) {
      Log.w("ApkUpdaterModule", "解析 APK 签名证书失败", t);
    }
    return out;
  }

  private static long versionCodeOf(PackageInfo pi) {
    if (pi == null) return -1L;
    return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? pi.getLongVersionCode() : pi.versionCode;
  }

  private static boolean isDowngradeApk(PackageManager pm, String pkg, PackageInfo apkInfo) {
    try {
      PackageInfo installed = pm.getPackageInfo(pkg, 0);
      long mine = versionCodeOf(installed);
      long theirs = versionCodeOf(apkInfo);
      return mine > 0 && theirs > 0 && theirs < mine;
    } catch (Throwable ignored) {
      return false;
    }
  }

  /** 单次解析 APK（包名 + 版本号 + 签名证书），避免多次整包扫描造成下载完成后卡顿数秒。 */
  private void verifyApkSinglePass(ReactApplicationContext ctx, File apk)
      throws VerifyFailureException {
    PackageManager pm = ctx.getPackageManager();
    int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
        ? PackageManager.GET_SIGNING_CERTIFICATES
        : PackageManager.GET_SIGNATURES;
    PackageInfo info = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
    if (info == null || !ctx.getPackageName().equals(info.packageName)) {
      throw new VerifyFailureException("EBADAPK", "安装包校验失败（不是本应用的安装包）");
    }
    if (isDowngradeApk(pm, ctx.getPackageName(), info)) {
      throw new VerifyFailureException("EDOWNGRADE", "安装包版本低于当前版本，已拒绝降级安装");
    }
    Set<String> mine = installedSignerDigests(pm, ctx.getPackageName());
    Set<String> theirs = signerDigestsFromInfo(info);
    if (mine.isEmpty() || theirs.isEmpty() || !mine.equals(theirs)) {
      Log.w(
          "ApkUpdaterModule",
          "签名校验失败：installed=" + mine.size() + " apk=" + theirs.size());
      throw new VerifyFailureException("EBADSIGN", "安装包签名校验失败（签名与本应用不一致，已拒绝安装）");
    }
  }

  private static void cleanupStaleUpdates(File dir, String keepName) {
    try {
      File[] files = dir.listFiles();
      if (files == null) return;
      long now = System.currentTimeMillis();
      for (File f : files) {
        if (!f.isFile()) continue;
        String name = f.getName();
        if (name.equals(keepName)) continue;
        if (name.endsWith(".apk") || (name.contains(".tmp.") && now - f.lastModified() > 10 * 60 * 1000L)) {
          try {
            f.delete();
          } catch (Throwable ignored) {
          }
        }
      }
    } catch (Throwable ignored) {
    }
  }

  private static String safeUpdateFileName(String raw) {
    if (raw == null) return null;
    String name = raw.trim();
    if (name.isEmpty() || name.length() > 128) return null;
    if (name.equals(".") || name.equals("..") || name.contains("..")) return null;
    if (name.indexOf('/') >= 0 || name.indexOf('\\') >= 0 || name.indexOf('\0') >= 0) return null;
    for (int i = 0; i < name.length(); i++) {
      if (name.charAt(i) < 0x20 || name.charAt(i) == 0x7f) return null;
    }
    if (!name.toLowerCase(java.util.Locale.ROOT).endsWith(".apk")) return null;
    return name;
  }

  private static String sha256Hex(byte[] data) {
    try {
      MessageDigest md = MessageDigest.getInstance("SHA-256");
      byte[] d = md.digest(data);
      StringBuilder sb = new StringBuilder(d.length * 2);
      for (byte b : d) sb.append(String.format("%02x", b));
      return sb.toString();
    } catch (Exception e) {
      return "";
    }
  }

  private boolean downloadToFile(String url, File out, DownloadTask task) throws Exception {
    HttpURLConnection conn = null;
    InputStream in = null;
    OutputStream fos = null;
    try {
      String current = url;
      for (int hop = 0; hop < 5; hop++) {
        if (task.cancelled.get()) throw new Exception("已取消下载");
        URL parsed = new URL(current);
        if (!"https".equalsIgnoreCase(parsed.getProtocol())) {
          throw new Exception("更新下载仅允许 HTTPS 协议");
        }
        conn = (HttpURLConnection) parsed.openConnection();
        task.connection.set(conn);
        if (task.cancelled.get()) {
          throw new Exception("已取消下载");
        }
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(20000);
        conn.setRequestProperty("User-Agent", "yaya-msg-updater");
        conn.setRequestProperty("Accept", "application/octet-stream");
        conn.setRequestProperty("Accept-Encoding", "identity");
        conn.connect();
        int code = conn.getResponseCode();
        if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
          String loc = conn.getHeaderField("Location");
          task.connection.compareAndSet(conn, null);
          conn.disconnect();
          conn = null;
          if (loc == null || loc.isEmpty()) throw new Exception("重定向地址缺失");
          current = loc.startsWith("http") ? loc : new URL(parsed, loc).toString();
          continue;
        }
        if (code != 200) throw new Exception("HTTP " + code);
        break;
      }
      if (conn == null) throw new Exception("下载失败");

      long total = conn.getContentLengthLong();
      in = conn.getInputStream();
      fos = new BufferedOutputStream(new FileOutputStream(out), 256 * 1024);
      byte[] buf = new byte[128 * 1024];
      long received = 0;
      long lastEmit = 0;
      int n;
      while ((n = in.read(buf)) > 0) {
        if (task.cancelled.get()) throw new Exception("已取消下载");
        fos.write(buf, 0, n);
        received += n;
        long now = System.currentTimeMillis();
        if (now - lastEmit >= 200) {
          lastEmit = now;
          emitProgress(received, total, "downloading");
        }
      }
      fos.flush();
      emitProgress(received, total > 0 ? total : received, "downloading");
      return received > 0;
    } finally {
      if (conn != null) task.connection.compareAndSet(conn, null);
      if (fos != null) try { fos.close(); } catch (Throwable ignored) {}
      if (in != null) try { in.close(); } catch (Throwable ignored) {}
      if (conn != null) try { conn.disconnect(); } catch (Throwable ignored) {}
    }
  }

  private void emitProgress(long received, long total, String stage) {
    ReactApplicationContext ctx = getReactApplicationContext();
    try {
      if (!ctx.hasActiveReactInstance()) return;
      WritableMap payload = Arguments.createMap();
      payload.putDouble("received", received);
      payload.putDouble("total", total);
      payload.putString("stage", stage);
      ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class).emit(EVENT, payload);
    } catch (Throwable ignored) {
    }
  }

  private void install(ReactApplicationContext ctx, File file) throws Exception {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
        && !ctx.getPackageManager().canRequestPackageInstalls()) {
      throw new InstallPermissionException();
    }
    Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", file);
    Intent intent = new Intent(Intent.ACTION_VIEW);
    intent.setDataAndType(uri, "application/vnd.android.package-archive");
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
    ctx.startActivity(intent);
  }

  private static class InstallPermissionException extends Exception {
    InstallPermissionException() {
      super("NEED_PERMISSION");
    }
  }
}

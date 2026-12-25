# 牙牙消息 · ProGuard/R8 keep 规则
# 覆盖 React Native / Hermes / Expo / Media3 / Zego / Sherpa-ONNX / PAG / OkHttp 与本项目全部原生模块。

# ---- 本项目自有原生代码全量保留（避免 ReactMethod / Service / Receiver / Broadcast / JNI 反射丢失） ----
-keep class com.yk1z.yayamsg.** { *; }
-dontwarn com.yk1z.yayamsg.**

# ---- React Native & Hermes 通用 ----
-keep class com.facebook.hermes.unicode.** { *; }
-keep class com.facebook.jni.** { *; }
-keep class com.facebook.hermes.** { *; }
-keep class com.facebook.react.** { *; }
-keep class com.facebook.soloader.** { *; }
-keep class com.facebook.fresco.** { *; }
-keep class com.facebook.fbjni.** { *; }
-keep class com.facebook.yoga.** { *; }
-keep class com.facebook.webpsupport.** { *; }
-keep class com.facebook.animated.** { *; }
-keep class com.facebook.nativefilters.** { *; }
-keep class com.facebook.nativeimagetranscoder.** { *; }
-keep class com.facebook.imagepipeline.** { *; }
-keep class com.facebook.drawee.** { *; }
-keep class com.facebook.react.bridge.** { *; }
-keepclassmembers class * extends com.facebook.react.bridge.ReactContextBaseJavaModule { *; }
-keepclassmembers class * extends com.facebook.react.bridge.BaseJavaModule { *; }
-keep class * extends com.facebook.react.uimanager.ViewManager { *; }
-keep class * extends com.facebook.react.uimanager.ReactShadowNode { *; }
-keep class * implements com.facebook.react.bridge.NativeModule { *; }
-keep class * implements com.facebook.react.ReactPackage { *; }

# 保留所有带 @ReactMethod / @ReactModule / @ReactProp 注解的成员
-keepclassmembers class * {
    @com.facebook.react.bridge.ReactMethod *;
    @com.facebook.react.bridge.ReactModule *;
    @com.facebook.react.uimanager.annotations.ReactProp *;
    @com.facebook.react.uimanager.annotations.ReactPropGroup *;
}
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,SourceFile,LineNumberTable

# ---- Expo & 常用 RN 原生三方库 ----
-keep class expo.modules.** { *; }
-keep class eightbitlab.com.blurview.** { *; }
-keep class com.eightbitlab.blurview.** { *; }
-dontwarn com.eightbitlab.blurview.**
-keep class com.facebook.react.modules.** { *; }
-keep class com.oblador.vectoricons.** { *; }
-keep class com.swmansion.** { *; }
-keep class com.th3rdwave.safeareacontext.** { *; }
-keep class com.shopify.reactnative.** { *; }
-keep class com.reactnativekeyboardcontroller.** { *; }
-keep class com.reactnativecommunity.** { *; }
-keep class com.brentvatne.** { *; }
-keep class com.google.android.exoplayer2.** { *; }
-keep class io.antmedia.rtmp_client.** { *; }
-dontwarn io.antmedia.rtmp_client.**
-keep class androidx.media3.** { *; }
-keep class androidx.swiperefreshlayout.** { *; }

# ---- ZEGO Express SDK（云握手音视频，im.zego.* 与底层 JNI com.zego.* 必须全量保留） ----
-keep class im.zego.** { *; }
-keep class com.zego.** { *; }
-keep class org.webrtc.** { *; }
-dontwarn im.zego.**
-dontwarn com.zego.**
-dontwarn org.webrtc.**

# ---- sherpa-onnx（本地离线语音转文字插件） ----
-keep class com.k2fsa.sherpa.onnx.** { *; }
-dontwarn com.k2fsa.sherpa.onnx.**

# ---- libpag（动效礼物渲染） ----
-keep class org.libpag.** { *; }
-dontwarn org.libpag.**

# ---- OkHttp / Okio / 常见非致命注解缺失警告抑制 ----
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn javax.annotation.**
-dontwarn org.codehaus.mojo.animal_sniffer.**
-dontwarn java.lang.invoke.**
-dontwarn org.bouncycastle.**
-dontwarn com.google.errorprone.**
-dontwarn com.facebook.react.**
-dontwarn expo.modules.**
-dontwarn androidx.media3.**

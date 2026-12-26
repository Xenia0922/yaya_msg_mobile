import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { runWhenIdle } from '../utils/idle';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import * as FileSystem from 'expo-file-system/legacy';
import * as MediaLibrary from 'expo-media-library';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import pocketApi from '../api/pocket48';
import ScreenHeader from '../components/ScreenHeader';
import { HeaderAction } from '../components/HeaderAction';
import { CenterSpinner } from '../components/Loaders';
import { ErrorState } from '../components/StateViews';
import { usePalette, radii, radiiAlias, fontFamily } from '../theme';
import { useI18n } from '../i18n';
import { useDockInset } from '../hooks/useDockInset';
import { useFocusedBackHandler } from '../hooks/useFocusedBackHandler';
import { useIosSwipeBackGuard } from '../hooks/useIosSwipeBackGuard';
import { useUiStore } from '../store';
import { sniffImageBase64Mime } from '../utils/dataUri';

const RECHARGE_URL = 'https://live.48.cn/Recharge/';
const RECHARGE_USER_AGENT =
  Platform.OS === 'ios'
    ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
    : 'Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
const QR_CAPTURE_TIMEOUT_MS = 5000;

interface ParsedIntentUrl {
  targetUrl: string;
  fallbackUrl: string;
}

function parseAndroidIntentUrl(rawUrl: string): ParsedIntentUrl {
  const withoutPrefix = rawUrl.replace(/^intent:\/\//i, '');
  const hashIdx = withoutPrefix.indexOf('#Intent;');
  if (hashIdx < 0) {
    return { targetUrl: '', fallbackUrl: '' };
  }
  const body = withoutPrefix.slice(0, hashIdx);
  const meta = withoutPrefix.slice(hashIdx + '#Intent;'.length).replace(/;end$/i, '');
  let scheme = '';
  let fallbackUrl = '';
  for (const part of meta.split(';')) {
    if (part.startsWith('scheme=')) {
      scheme = part.slice('scheme='.length).trim();
    } else if (part.startsWith('S.browser_fallback_url=')) {
      const encoded = part.slice('S.browser_fallback_url='.length).trim();
      try {
        fallbackUrl = decodeURIComponent(encoded);
      } catch {
        fallbackUrl = encoded;
      }
    }
  }
  const targetUrl = scheme && body ? `${scheme}://${body}` : '';
  const safeFallback = /^https?:\/\//i.test(fallbackUrl) ? fallbackUrl : '';
  return { targetUrl, fallbackUrl: safeFallback };
}

function extFromMime(mime: string): string {
  const lower = mime.toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('webp')) return 'webp';
  return 'png';
}

const EXTRACT_QR_JS = `
(function () {
  function post(payload) {
    try {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      }
    } catch (e) {}
  }

  function isVisible(el) {
    try {
      var st = window.getComputedStyle(el);
      if (!st || st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) {
        return false;
      }
      var r = el.getBoundingClientRect();
      return r.width >= 100 && r.height >= 100;
    } catch (e) {
      return false;
    }
  }

  function keywordScore(el) {
    var hay = [
      el.id || '',
      el.className && typeof el.className === 'string' ? el.className : '',
      el.getAttribute ? (el.getAttribute('alt') || '') : '',
      el.getAttribute ? (el.getAttribute('title') || '') : '',
      el.getAttribute ? (el.getAttribute('src') || '') : '',
      el.parentElement && el.parentElement.id ? el.parentElement.id : '',
      el.parentElement && typeof el.parentElement.className === 'string' ? el.parentElement.className : ''
    ].join(' ').toLowerCase();
    var score = 0;
    if (/qrcode|qr[-_ ]?code|ewm|erweima/.test(hay)) score += 60;
    else if (/qr|pay|code|weixin|wechat|alipay|wx/.test(hay)) score += 35;
    if (/data:image\//i.test(el.getAttribute ? (el.getAttribute('src') || '') : '')) score += 25;
    return score;
  }

  try {
    var candidates = [];
    var canvases = document.querySelectorAll('canvas');
    for (var i = 0; i < canvases.length; i++) {
      var c = canvases[i];
      if (!isVisible(c)) continue;
      var cr = c.getBoundingClientRect();
      var cRatio = Math.min(cr.width, cr.height) / Math.max(cr.width, cr.height);
      if (cRatio < 0.72) continue;
      var cScore = keywordScore(c) + (Math.min(cr.width, cr.height) >= 120 ? 30 : 10) + 15;
      candidates.push({ el: c, kind: 'canvas', score: cScore, area: cr.width * cr.height });
    }

    var imgs = document.querySelectorAll('img');
    for (var j = 0; j < imgs.length; j++) {
      var img = imgs[j];
      if (!isVisible(img)) continue;
      var src = img.currentSrc || img.src || '';
      if (!src) continue;
      var ir = img.getBoundingClientRect();
      var iRatio = Math.min(ir.width, ir.height) / Math.max(ir.width, ir.height);
      if (iRatio < 0.72) continue;
      var kw = keywordScore(img);
      var minSide = Math.min(ir.width, ir.height);
      if (kw === 0 && minSide < 120) continue;
      var iScore = kw + (minSide >= 120 ? 25 : 5);
      candidates.push({ el: img, kind: 'img', src: src, score: iScore, area: ir.width * ir.height });
    }

    if (!candidates.length) {
      post({ type: 'QR_NOT_FOUND' });
      return;
    }

    candidates.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return b.area - a.area;
    });

    var best = candidates[0];
    if (best.kind === 'canvas') {
      try {
        var cData = best.el.toDataURL('image/png');
        if (cData && cData.indexOf('data:image/') === 0) {
          post({ type: 'QR_DATA', dataUrl: cData });
          return;
        }
      } catch (e) {}
    } else if (best.kind === 'img') {
      if (/^data:image\//i.test(best.src)) {
        post({ type: 'QR_DATA', dataUrl: best.src });
        return;
      }
      try {
        var off = document.createElement('canvas');
        off.width = best.el.naturalWidth || Math.round(best.el.getBoundingClientRect().width);
        off.height = best.el.naturalHeight || Math.round(best.el.getBoundingClientRect().height);
        var ctx = off.getContext('2d');
        if (ctx && off.width > 0 && off.height > 0) {
          ctx.drawImage(best.el, 0, 0, off.width, off.height);
          var imgData = off.toDataURL('image/png');
          if (imgData && imgData.indexOf('data:image/') === 0) {
            post({ type: 'QR_DATA', dataUrl: imgData });
            return;
          }
        }
      } catch (e) {}
      if (/^https?:\/\//i.test(best.src)) {
        post({ type: 'QR_URL', url: best.src });
        return;
      }
    }

    post({ type: 'QR_NOT_FOUND' });
  } catch (err) {
    post({ type: 'QR_NOT_FOUND' });
  }
})();
true;
`;

export default function RechargeScreen() {
  const navigation = useNavigation();
  const palette = usePalette();
  const { t } = useI18n();
  const showToast = useUiStore((s) => s.showToast);
  const webBottomMargin = useDockInset(12, false, 'RechargeScreen');
  const [webError, setWebError] = useState('');

  const [selfPocketId, setSelfPocketId] = useState('');
  const [webSlow, setWebSlow] = useState(false);
  const [webLoading, setWebLoading] = useState(true);
  const [webReady, setWebReady] = useState(false);
  const [savingQr, setSavingQr] = useState(false);
  const [hintDismissed, setHintDismissed] = useState(false);
  const [webKey, setWebKey] = useState(0);

  const webViewRef = useRef<WebView>(null);
  const currentUrlRef = useRef(RECHARGE_URL);
  const canGoBackRef = useRef(false);
  const [canGoBack, setCanGoBack] = useState(false);

  useIosSwipeBackGuard(canGoBack);
  const mountedRef = useRef(true);
  const slowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const qrTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearQrTimer = useCallback(() => {
    if (qrTimer.current) {
      clearTimeout(qrTimer.current);
      qrTimer.current = null;
    }
  }, []);

  const armSlowTimer = useCallback(() => {
    if (slowTimer.current) clearTimeout(slowTimer.current);
    slowTimer.current = setTimeout(() => {
      if (mountedRef.current) setWebSlow(true);
    }, 8000);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const task = runWhenIdle(() => {
      if (!mountedRef.current) return;
      setWebReady(true);
      armSlowTimer();
      void (async () => {
        try {
          const res: any = await pocketApi.loginCheckToken();
          const id =
            res?.content?.userInfo?.baseUserInfo?.userId ??
            res?.content?.userInfo?.userId ??
            res?.content?.baseUserInfo?.userId ??
            res?.content?.userId ??
            '';
          if (id && mountedRef.current) setSelfPocketId(String(id));
        } catch {}
      })();
    });
    return () => {
      mountedRef.current = false;
      task.cancel();
      if (slowTimer.current) clearTimeout(slowTimer.current);
      clearQrTimer();
    };
  }, [armSlowTimer, clearQrTimer]);

  const injectPocketId = useCallback((pid: string) => {
    if (!pid) return;
    webViewRef.current?.injectJavaScript(`
      (function () {
        try {
          window.__POCKET_ID__ = ${JSON.stringify(pid)};
          var el = document.querySelector('#pocket_id');
          if (el && !el.value) {
            el.value = window.__POCKET_ID__;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          }
        } catch (e) {}
      })();
      true;
    `);
  }, []);

  useEffect(() => {
    if (selfPocketId) injectPocketId(selfPocketId);
  }, [injectPocketId, selfPocketId]);

  const saveLocalUriToGallery = useCallback(async (fileUri: string) => {
    const saveFn = (MediaLibrary as any)?.saveToLibraryAsync;
    if (typeof saveFn === 'function') {
      await saveFn(fileUri);
    } else {
      await MediaLibrary.createAssetAsync(fileUri);
    }
  }, []);

  const persistQrDataUrl = useCallback(
    async (dataUrl: string) => {
      let tempUri = '';
      try {
        const match = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(dataUrl.trim());
        if (!match) {
          if (mountedRef.current) showToast(t('未检测到付款二维码，请先在页面中生成支付码'));
          return;
        }
        const { status } = await MediaLibrary.requestPermissionsAsync();
        if (status !== 'granted') {
          if (mountedRef.current) showToast(t('需要相册权限才能保存二维码'));
          return;
        }
        const base64Body = match[2].replace(/\s+/g, '');
        const sniffedMime = sniffImageBase64Mime(base64Body.slice(0, 24)) || match[1];
        const ext = extFromMime(sniffedMime);
        tempUri = `${FileSystem.cacheDirectory || FileSystem.documentDirectory}recharge_qr_${Date.now()}.${ext}`;
        await FileSystem.writeAsStringAsync(tempUri, base64Body, {
          encoding: FileSystem.EncodingType.Base64,
        });
        await saveLocalUriToGallery(tempUri);
        if (mountedRef.current) showToast(t('付款二维码已保存到相册'));
      } catch {
        if (mountedRef.current) showToast(t('保存二维码失败，请重试'));
      } finally {
        if (tempUri) {
          void FileSystem.deleteAsync(tempUri, { idempotent: true }).catch(() => {});
        }
        if (mountedRef.current) setSavingQr(false);
      }
    },
    [saveLocalUriToGallery, showToast, t],
  );

  const persistQrRemoteUrl = useCallback(
    async (url: string) => {
      let tempUri = '';
      try {
        if (!/^https?:\/\//i.test(url)) {
          if (mountedRef.current) showToast(t('未检测到付款二维码，请先在页面中生成支付码'));
          return;
        }
        const { status } = await MediaLibrary.requestPermissionsAsync();
        if (status !== 'granted') {
          if (mountedRef.current) showToast(t('需要相册权限才能保存二维码'));
          return;
        }
        tempUri = `${FileSystem.cacheDirectory || FileSystem.documentDirectory}recharge_qr_${Date.now()}.png`;
        const dl = await FileSystem.downloadAsync(url, tempUri);
        if (!dl || dl.status < 200 || dl.status >= 300) {
          throw new Error('download_failed');
        }
        await saveLocalUriToGallery(dl.uri);
        if (mountedRef.current) showToast(t('付款二维码已保存到相册'));
      } catch {
        if (mountedRef.current) showToast(t('保存二维码失败，请重试'));
      } finally {
        if (tempUri) {
          void FileSystem.deleteAsync(tempUri, { idempotent: true }).catch(() => {});
        }
        if (mountedRef.current) setSavingQr(false);
      }
    },
    [saveLocalUriToGallery, showToast, t],
  );

  const handleWebMessage = useCallback(
    (event: WebViewMessageEvent) => {
      const raw = event?.nativeEvent?.data;
      if (!raw) return;
      let payload: any = null;
      try {
        payload = JSON.parse(raw);
      } catch {
        return;
      }
      if (!payload || typeof payload !== 'object') return;
      if (payload.type === 'QR_DATA' && typeof payload.dataUrl === 'string') {
        clearQrTimer();
        void persistQrDataUrl(payload.dataUrl);
      } else if (payload.type === 'QR_URL' && typeof payload.url === 'string') {
        clearQrTimer();
        void persistQrRemoteUrl(payload.url);
      } else if (payload.type === 'QR_NOT_FOUND') {
        clearQrTimer();
        if (mountedRef.current) {
          setSavingQr(false);
          showToast(t('未检测到付款二维码，请先在页面中生成支付码'));
        }
      }
    },
    [clearQrTimer, persistQrDataUrl, persistQrRemoteUrl, showToast, t],
  );

  const handleSaveQr = useCallback(() => {
    if (!webReady || savingQr) return;
    setSavingQr(true);
    clearQrTimer();
    qrTimer.current = setTimeout(() => {
      qrTimer.current = null;
      if (mountedRef.current) {
        setSavingQr(false);
        showToast(t('未检测到付款二维码，请先在页面中生成支付码'));
      }
    }, QR_CAPTURE_TIMEOUT_MS);
    webViewRef.current?.injectJavaScript(EXTRACT_QR_JS);
  }, [clearQrTimer, savingQr, showToast, t, webReady]);

  const openInBrowser = useCallback(() => {
    const url = /^https?:\/\//i.test(currentUrlRef.current) ? currentUrlRef.current : RECHARGE_URL;
    void Linking.openURL(url).catch(() => {
      if (mountedRef.current) showToast(t('无法打开浏览器'));
    });
  }, [showToast, t]);

  const reloadWeb = useCallback(() => {
    const shouldResetHome =
      Boolean(webError) || !/^https?:\/\/live\.48\.cn/i.test(currentUrlRef.current);
    setWebError('');
    setWebSlow(false);
    setWebLoading(true);
    armSlowTimer();
    if (shouldResetHome) {
      currentUrlRef.current = RECHARGE_URL;
      canGoBackRef.current = false;
      setCanGoBack(false);
      setWebKey((k) => k + 1);
    } else {
      webViewRef.current?.reload();
    }
  }, [armSlowTimer, webError]);

  useFocusedBackHandler(() => {
    if (canGoBackRef.current && webViewRef.current) {
      webViewRef.current.goBack();
      return true;
    }
    return false;
  });

  const handleBack = useCallback(() => {
    if (canGoBackRef.current && webViewRef.current) {
      webViewRef.current.goBack();
      return;
    }
    navigation.goBack();
  }, [navigation]);

  const handleExternalUrl = useCallback(
    async (rawUrl: string) => {
      const lower = rawUrl.toLowerCase();
      if (lower.startsWith('intent://')) {
        const { targetUrl, fallbackUrl } = parseAndroidIntentUrl(rawUrl);
        if (targetUrl) {
          try {
            await Linking.openURL(targetUrl);
            return;
          } catch {}
        }
        if (fallbackUrl) {
          try {
            await Linking.openURL(fallbackUrl);
            return;
          } catch {}
        }
        if (mountedRef.current) {
          showToast(t('未检测到对应支付应用，可保存二维码或用浏览器打开'));
        }
        return;
      }

      try {
        await Linking.openURL(rawUrl);
      } catch {
        if (!mountedRef.current) return;
        if (lower.startsWith('alipays://') || lower.startsWith('alipay://')) {
          showToast(t('未检测到支付宝，可保存二维码或用浏览器打开'));
        } else if (lower.startsWith('weixin://') || lower.startsWith('wechat://')) {
          showToast(t('未检测到微信，可保存二维码或用浏览器打开'));
        } else {
          showToast(t('未检测到对应支付应用，可保存二维码或用浏览器打开'));
        }
      }
    },
    [showToast, t],
  );

  return (
    <View style={styles.container}>
      <ScreenHeader
        title={t('鸡腿充值')}
        onBack={handleBack}
        right={<HeaderAction label={t('刷新')} loading={webLoading} onPress={reloadWeb} />}
      />

      <View style={styles.actionStrip}>
        <Pressable
          onPress={handleSaveQr}
          disabled={!webReady || savingQr}
          accessibilityRole="button"
          accessibilityLabel={t('保存二维码')}
          style={({ pressed }) => [
            styles.stripBtn,
            {
              backgroundColor: palette.tintSoft,
              borderColor: palette.tintBorder,
              opacity: !webReady ? 0.5 : pressed ? 0.8 : 1,
            },
          ]}
        >
          {savingQr ? (
            <ActivityIndicator size="small" color={palette.tint} />
          ) : (
            <MaterialCommunityIcons name="qrcode-scan" size={14} color={palette.tint} />
          )}
          <Text style={[styles.stripBtnText, { color: palette.tint }]} numberOfLines={1}>
            {t('保存二维码')}
          </Text>
        </Pressable>

        <Pressable
          onPress={openInBrowser}
          accessibilityRole="button"
          accessibilityLabel={t('浏览器')}
          style={({ pressed }) => [
            styles.stripBtn,
            {
              backgroundColor: palette.fill2,
              borderColor: palette.hairline,
              opacity: pressed ? 0.8 : 1,
            },
          ]}
        >
          <MaterialCommunityIcons name="open-in-new" size={14} color={palette.labelSecondary} />
          <Text style={[styles.stripBtnText, { color: palette.labelSecondary }]} numberOfLines={1}>
            {t('浏览器')}
          </Text>
        </Pressable>
      </View>

      {!hintDismissed ? (
        <View
          style={[
            styles.hintBar,
            { backgroundColor: palette.fill2, borderColor: palette.hairline },
          ]}
        >
          <MaterialCommunityIcons
            name="information-outline"
            size={14}
            color={palette.labelSecondary}
          />
          <Text style={[styles.hintText, { color: palette.labelSecondary }]} numberOfLines={2}>
            {t('微信扫码需另一设备或存图识别；支付宝支持存图相册扫一扫或直接拉起')}
          </Text>
          <Pressable
            onPress={() => setHintDismissed(true)}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel={t('关闭')}
          >
            <MaterialCommunityIcons name="close" size={15} color={palette.labelTertiary} />
          </Pressable>
        </View>
      ) : null}

      {webSlow && !webError ? (
        <View
          style={[
            styles.slowBar,
            { backgroundColor: palette.warningSoft, borderColor: palette.hairline },
          ]}
        >
          <MaterialCommunityIcons name="clock-alert-outline" size={14} color={palette.warning} />
          <Text style={[styles.slowText, { color: palette.warning }]} numberOfLines={1}>
            {t('加载时间过长，请重试')}
          </Text>
          <Pressable onPress={reloadWeb} hitSlop={8}>
            <Text style={[styles.slowRetry, { color: palette.tint }]}>{t('刷新')}</Text>
          </Pressable>
        </View>
      ) : null}

      <View
        style={[
          styles.webCard,
          {
            borderColor: palette.hairline,
            backgroundColor: palette.surface,
            overflow: 'hidden',
            marginBottom: webBottomMargin,
          },
        ]}
      >
        {webReady ? (
          <WebView
            key={webKey}
            ref={webViewRef}
            source={{ uri: RECHARGE_URL }}
            style={[
              styles.web,
              { backgroundColor: palette.name === 'dark' ? palette.surface : '#FFFFFF' },
            ]}
            javaScriptEnabled
            domStorageEnabled
            setSupportMultipleWindows={false}
            originWhitelist={['*']}
            allowsBackForwardNavigationGestures
            onMessage={handleWebMessage}
            onNavigationStateChange={(nav) => {
              const nextCanGoBack = Boolean(nav?.canGoBack);
              canGoBackRef.current = nextCanGoBack;
              setCanGoBack(nextCanGoBack);
              const nextUrl = String(nav?.url || '').trim();
              if (/^https?:\/\//i.test(nextUrl)) {
                currentUrlRef.current = nextUrl;
              }
            }}
            onShouldStartLoadWithRequest={(req) => {
              const u = String(req?.url || '').trim();
              if (!u) return false;
              if (/^javascript:/i.test(u)) return false;
              if (/^(https?|about|data|blob):/i.test(u)) {
                return true;
              }
              void handleExternalUrl(u);
              return false;
            }}
            mixedContentMode={Platform.OS === 'android' ? 'compatibility' : 'never'}
            startInLoadingState
            userAgent={RECHARGE_USER_AGENT}
            injectedJavaScriptBeforeContentLoaded={
              selfPocketId
                ? `window.__POCKET_ID__ = ${JSON.stringify(selfPocketId)}; true;`
                : undefined
            }
            injectedJavaScript={`
              (function () {
                try {
                  var el = document.querySelector('#pocket_id');
                  if (el && window.__POCKET_ID__ && !el.value) {
                    el.value = window.__POCKET_ID__;
                    el.dispatchEvent(new Event('input', { bubbles: true }));
                    el.dispatchEvent(new Event('change', { bubbles: true }));
                  }
                } catch (e) {}
              })();
              true;
            `}
            renderLoading={() => (
              <View style={[styles.webLoading, { backgroundColor: palette.surface }]}>
                <CenterSpinner text={t('正在打开官方充值页...')} />
              </View>
            )}
            onLoadStart={() => {
              setWebError('');
              setWebSlow(false);
              setWebLoading(true);
              armSlowTimer();
            }}
            onError={(event) => {
              if (slowTimer.current) clearTimeout(slowTimer.current);
              setWebLoading(false);
              setWebError(
                t('充值页加载失败：{msg}', {
                  msg: String(event.nativeEvent.description).slice(0, 160),
                }),
              );
            }}
            onLoadEnd={() => {
              if (slowTimer.current) clearTimeout(slowTimer.current);
              setWebSlow(false);
              setWebLoading(false);
              if (selfPocketId) injectPocketId(selfPocketId);
            }}
          />
        ) : (
          <View style={[styles.webLoading, { backgroundColor: palette.surface }]}>
            <CenterSpinner text={t('正在打开官方充值页...')} />
          </View>
        )}
        {webError ? (
          <View style={[styles.webErrorWrap, { backgroundColor: palette.surface }]}>
            <ErrorState
              icon="web-off"
              title={t('充值页加载失败')}
              hint={webError}
              onAction={reloadWeb}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  actionStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 12,
    marginTop: 4,
  },
  stripBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    minHeight: 32,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radiiAlias.chip,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  stripBtnText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  hintBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginHorizontal: 12,
    marginTop: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.sm,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  hintText: {
    flex: 1,
    fontSize: 11,
    lineHeight: 15,
    fontFamily: fontFamily.system,
  },
  slowBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginHorizontal: 12,
    marginTop: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.sm,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  slowText: {
    flex: 1,
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  slowRetry: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  webCard: {
    flex: 1,
    marginHorizontal: 12,
    marginTop: 8,
    borderRadius: radii.md,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  web: { flex: 1 },
  webLoading: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  webErrorWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    borderRadius: radii.md,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
  },
});

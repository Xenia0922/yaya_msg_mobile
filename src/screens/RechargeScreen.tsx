import React, { useState, useEffect, useRef, useCallback } from 'react';
import { InteractionManager, Linking, StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import pocketApi from '../api/pocket48';
import ScreenHeader from '../components/ScreenHeader';
import { HeaderAction } from '../components/HeaderAction';
import { CenterSpinner } from '../components/Loaders';
import { ErrorState } from '../components/StateViews';
import { usePalette, radii } from '../theme';
import { useI18n } from '../i18n';
import { useDockInset } from '../hooks/useDockInset';
import { useUiStore } from '../store';

const RECHARGE_URL = 'https://live.48.cn/Recharge/';

export default function RechargeScreen() {
  const palette = usePalette();
  const { t } = useI18n();
  const showToast = useUiStore((s) => s.showToast);
  const webBottomMargin = useDockInset(12, false, 'RechargeScreen');
  const [webError, setWebError] = useState('');

  const [selfPocketId, setSelfPocketId] = useState('');
  const [webSlow, setWebSlow] = useState(false);
  const [webLoading, setWebLoading] = useState(true);
  const [webReady, setWebReady] = useState(false);
  const webViewRef = useRef<WebView>(null);
  const slowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const armSlowTimer = useCallback(() => {
    if (slowTimer.current) clearTimeout(slowTimer.current);
    slowTimer.current = setTimeout(() => setWebSlow(true), 8000);
  }, []);

  useEffect(() => {
    let active = true;
    const task = InteractionManager.runAfterInteractions(() => {
      if (!active) return;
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
          if (id && active) setSelfPocketId(String(id));
        } catch {}
      })();
    });
    return () => {
      active = false;
      task.cancel();
      if (slowTimer.current) clearTimeout(slowTimer.current);
    };
  }, [armSlowTimer]);

  const injectPocketId = useCallback((pid: string) => {
    if (!pid) return;
    webViewRef.current?.injectJavaScript(`
      (function () {
        try {
          window.__POCKET_ID__ = ${JSON.stringify(pid)};
          var el = document.querySelector('#pocket_id');
          if (el && !el.value) el.value = window.__POCKET_ID__;
        } catch (e) {}
      })();
      true;
    `);
  }, []);

  useEffect(() => {
    if (selfPocketId) injectPocketId(selfPocketId);
  }, [injectPocketId, selfPocketId]);

  const reloadWeb = () => {
    setWebError('');
    setWebSlow(false);
    setWebLoading(true);
    armSlowTimer();
    webViewRef.current?.reload();
  };

  return (
    <View style={styles.container}>
      <ScreenHeader
        title={t('鸡腿充值')}
        right={<HeaderAction label={t('刷新')} loading={webLoading} onPress={reloadWeb} />}
      />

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
            ref={webViewRef}
            source={{ uri: RECHARGE_URL }}
            style={[
              styles.web,
              { backgroundColor: palette.name === 'dark' ? palette.surface : '#FFFFFF' },
            ]}
            javaScriptEnabled
            domStorageEnabled
            originWhitelist={['*']}
            onShouldStartLoadWithRequest={(req) => {
              const u = String(req?.url || '').trim();
              if (!u) return false;
              if (!/^https?:\/\//i.test(u) && !/^about:/i.test(u)) {
                void Linking.openURL(u).catch(() => {
                  showToast(t('操作失败'));
                });
                return false;
              }
              return true;
            }}
            mixedContentMode="never"
            startInLoadingState
            userAgent="Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 PocketFans201807"
            injectedJavaScriptBeforeContentLoaded={
              selfPocketId
                ? `window.__POCKET_ID__ = ${JSON.stringify(selfPocketId)}; true;`
                : undefined
            }
            injectedJavaScript={`
              (function () {
                try {
                  var el = document.querySelector('#pocket_id');
                  if (el && window.__POCKET_ID__ && !el.value) el.value = window.__POCKET_ID__;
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
              setWebLoading(true);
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
        {webError || webSlow ? (
          <View style={[styles.webErrorWrap, { backgroundColor: palette.surface }]}>
            <ErrorState
              icon="web-off"
              title={t('充值页加载失败')}
              hint={webError || t('加载时间过长，请重试')}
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

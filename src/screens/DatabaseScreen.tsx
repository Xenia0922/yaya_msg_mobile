import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { WebView } from 'react-native-webview';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { runWhenIdle } from '../utils/idle';
import ScreenHeader from '../components/ScreenHeader';
import { HeaderAction } from '../components/HeaderAction';
import { ErrorState } from '../components/StateViews';
import { FadeInView } from '../components/Motion';
import { Skeleton } from '../components/Skeleton';
import { useDockInset } from '../hooks/useDockInset';
import { useFocusedBackHandler } from '../hooks/useFocusedBackHandler';
import { useIosSwipeBackGuard } from '../hooks/useIosSwipeBackGuard';
import { useI18n } from '../i18n';
import { usePalette, radii } from '../theme';
import { hapticSelection } from '../utils/haptics';

const DB_URL = 'https://gnz.hk/database';

function DatabaseSkeleton() {
  return (
    <FadeInView duration={160} distance={4} style={styles.skeletonWrap} pointerEvents="none">
      <Skeleton width="100%" height={44} radius={14} />
      <View style={styles.skeletonRow}>
        <Skeleton width="48%" height={110} radius={16} />
        <Skeleton width="48%" height={110} radius={16} />
      </View>
      <Skeleton width="100%" height={84} radius={16} />
      <Skeleton width="100%" height={84} radius={16} />
    </FadeInView>
  );
}

export default function DatabaseScreen() {
  const { t } = useI18n();
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const bottomInset = useDockInset(0, false, 'DatabaseScreen');
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [webReady, setWebReady] = useState(false);
  const navigation = useNavigation();
  const webRef = useRef<WebView | null>(null);
  const canGoBackRef = useRef(false);
  const [canGoBack, setCanGoBack] = useState(false);

  useIosSwipeBackGuard(canGoBack);

  useFocusedBackHandler(() => {
    if (canGoBackRef.current && webRef.current) {
      webRef.current.goBack();
      return true;
    }
    return false;
  });

  const handleBack = useCallback(() => {
    if (canGoBackRef.current && webRef.current) {
      webRef.current.goBack();
      return;
    }
    navigation.goBack();
  }, [navigation]);

  useEffect(() => {
    const task = runWhenIdle(() => setWebReady(true));
    return () => task.cancel();
  }, []);

  const handleRefresh = useCallback(() => {
    hapticSelection();
    canGoBackRef.current = false;
    setCanGoBack(false);
    setFailed(false);
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  const handleOpenExternal = useCallback(() => {
    hapticSelection();
    void Linking.openURL(DB_URL).catch(() => {});
  }, []);

  return (
    <View style={styles.container}>
      <ScreenHeader
        title={t('数据库')}
        onBack={handleBack}
        right={
          <View style={styles.headerActions}>
            <HeaderAction
              icon="open-in-new"
              label={t('在浏览器中打开')}
              onPress={handleOpenExternal}
            />
            <HeaderAction label={t('刷新')} loading={loading} onPress={handleRefresh} />
          </View>
        }
      />
      <View
        style={[
          styles.body,
          {
            marginBottom: Math.max(bottomInset, insets.bottom, 8),
            borderColor: palette.hairline,
            backgroundColor: palette.surface,
          },
        ]}
      >
        {webReady ? (
          <WebView
            ref={webRef}
            key={reloadKey}
            source={{ uri: DB_URL }}
            style={[styles.web, { backgroundColor: palette.surface }]}
            javaScriptEnabled
            domStorageEnabled
            originWhitelist={['https://*', 'http://*']}
            mixedContentMode="compatibility"
            allowsBackForwardNavigationGestures
            onNavigationStateChange={(navState) => {
              const nextCanGoBack = Boolean(navState?.canGoBack);
              canGoBackRef.current = nextCanGoBack;
              setCanGoBack(nextCanGoBack);
            }}
            onLoadStart={() => {
              setFailed(false);
              setLoading(true);
            }}
            onLoadEnd={() => {
              setLoading(false);
            }}
            onError={() => {
              canGoBackRef.current = false;
              setCanGoBack(false);
              setLoading(false);
              setFailed(true);
            }}
            onHttpError={(e) => {
              if (e.nativeEvent.statusCode >= 400) {
                setLoading(false);
                setFailed(true);
              }
            }}
          />
        ) : null}
        {(!webReady || loading) && !failed ? (
          <View style={[styles.overlay, { backgroundColor: palette.surface }]}>
            <DatabaseSkeleton />
          </View>
        ) : null}
        {failed ? (
          <View style={[styles.overlay, { backgroundColor: palette.surface }]}>
            <ErrorState
              icon="web-off"
              title={t('页面加载失败，请检查网络')}
              onAction={handleRefresh}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  body: {
    flex: 1,
    marginHorizontal: 12,
    marginTop: 6,
    borderRadius: radii.md,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  web: { flex: 1 },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  skeletonWrap: {
    width: '100%',
    gap: 12,
  },
  skeletonRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
  },
});

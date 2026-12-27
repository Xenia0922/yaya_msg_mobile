import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Image, type ImageProps, Platform, StyleSheet, View } from 'react-native';
import type { ImageContentFit } from 'expo-image';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { USER_AGENT } from '../constants';
import { fetchCoverToFile, isR2MusicCoverHost, peekCoverFile } from '../utils/coverToFile';
import { buildImageFallbackCandidates } from '../utils/imageThumb';

const POCKET_IMAGE_HEADERS = { 'User-Agent': USER_AGENT, Referer: 'https://h5.48.cn/' };
const DEFAULT_IMAGE_HEADERS = { 'User-Agent': USER_AGENT };

let cachedIosExpoImage: React.ComponentType<any> | null | undefined;
function getIosExpoImage(): React.ComponentType<any> | null {
  if (Platform.OS !== 'ios') return null;
  if (cachedIosExpoImage !== undefined) return cachedIosExpoImage;
  try {
    const mod = require('expo-image');
    cachedIosExpoImage = mod?.Image || null;
  } catch {
    cachedIosExpoImage = null;
  }
  return cachedIosExpoImage ?? null;
}

type NetworkImageProps = ImageProps & {
  fallback?: boolean;

  fallbackIcon?: string;

  thumbnail?: number;

  highResFallback?: number;
};

function mapResizeModeToContentFit(mode?: ImageProps['resizeMode']): ImageContentFit {
  switch (mode) {
    case 'contain':
      return 'contain';
    case 'stretch':
      return 'fill';
    case 'center':
      return 'scale-down';
    case 'repeat':
      return 'none';
    case 'cover':
    default:
      return 'cover';
  }
}

function isPlainUriSource(src: unknown): src is { uri?: string; headers?: Record<string, string> } {
  if (!src || typeof src !== 'object' || Array.isArray(src)) return false;
  for (const key of Object.keys(src)) {
    if (key !== 'uri' && key !== 'headers') return false;
  }
  return true;
}

function headersEquivalent(a?: Record<string, string>, b?: Record<string, string>): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key]) return false;
  }
  return true;
}

function sourcesEquivalent(a: ImageProps['source'], b: ImageProps['source']): boolean {
  if (Object.is(a, b)) return true;
  if (!isPlainUriSource(a) || !isPlainUriSource(b)) return false;
  return (
    String(a.uri || '').trim() === String(b.uri || '').trim() &&
    headersEquivalent(a.headers, b.headers)
  );
}

function stylesEquivalent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  }
  return false;
}

function areNetworkImagePropsEqual(prev: NetworkImageProps, next: NetworkImageProps): boolean {
  const prevKeys = Object.keys(prev) as Array<keyof NetworkImageProps>;
  const nextKeys = Object.keys(next) as Array<keyof NetworkImageProps>;
  if (prevKeys.length !== nextKeys.length) return false;
  for (const key of prevKeys) {
    if (key === 'source') {
      if (!sourcesEquivalent(prev.source, next.source)) return false;
    } else if (key === 'style') {
      if (!stylesEquivalent(prev.style, next.style)) return false;
    } else if (!Object.is(prev[key], next[key])) {
      return false;
    }
  }
  return true;
}

function NetworkImageInner({
  fadeDuration,
  fallback = true,
  fallbackIcon,
  onError,
  onLoad,
  onLoadStart,
  onLoadEnd,
  resizeMode,
  blurRadius,
  tintColor,
  accessible,
  accessibilityLabel,
  testID,
  style,
  thumbnail,
  highResFallback,
  ...rest
}: NetworkImageProps) {
  const [errored, setErrored] = useState(false);
  const [candidateIdx, setCandidateIdx] = useState(0);

  const rawUri =
    rest.source && typeof rest.source === 'object' && 'uri' in rest.source
      ? String((rest.source as any).uri || '').trim()
      : undefined;

  const candidates = useMemo(
    () =>
      rawUri
        ? buildImageFallbackCandidates(rawUri, {
            thumbnail,
            highResWidth: highResFallback,
          })
        : [],
    [rawUri, thumbnail, highResFallback],
  );

  const active = candidates[candidateIdx] || candidates[0];
  const activeUri = active?.uri || '';
  const isR2Uri = Boolean(activeUri && isR2MusicCoverHost(activeUri));
  const [r2Resolved, setR2Resolved] = useState<{ remote: string; local: string }>(() => {
    if (!isR2Uri) return { remote: '', local: '' };
    const hit = peekCoverFile(activeUri);
    return { remote: activeUri, local: hit };
  });

  useEffect(() => {
    if (!isR2Uri) return;
    const hit = peekCoverFile(activeUri);
    if (hit) {
      setR2Resolved((prev) =>
        prev.remote === activeUri && prev.local === hit ? prev : { remote: activeUri, local: hit },
      );
      return;
    }
    let alive = true;
    void fetchCoverToFile(activeUri).then((local) => {
      if (!alive) return;
      if (local && local.startsWith('file://')) {
        setR2Resolved({ remote: activeUri, local });
      } else if (fallback) {
        setErrored(true);
      }
    });
    return () => {
      alive = false;
    };
  }, [activeUri, fallback, isR2Uri]);

  const effectiveR2Local = isR2Uri
    ? peekCoverFile(activeUri) || (r2Resolved.remote === activeUri ? r2Resolved.local : '')
    : '';

  const existingHeaders =
    rest.source && typeof rest.source === 'object' && 'headers' in rest.source
      ? ((rest.source as any).headers as Record<string, string> | undefined)
      : undefined;
  const plainSource = isPlainUriSource(rest.source);
  const extraSource = plainSource ? undefined : rest.source;

  const source = useMemo(() => {
    if (!active) return extraSource ?? rest.source;
    if (isR2Uri) {
      if (!effectiveR2Local) return null;
      const baseSource =
        extraSource && typeof extraSource === 'object' ? (extraSource as Record<string, any>) : {};
      const { headers: _unusedHeaders, ...otherFields } = baseSource;
      return { ...otherFields, uri: effectiveR2Local };
    }
    const baseSource =
      extraSource && typeof extraSource === 'object' ? (extraSource as Record<string, any>) : {};
    const { headers: _unusedHeaders, ...otherFields } = baseSource;
    const baseHeaders =
      active.headerMode === 'pocket'
        ? POCKET_IMAGE_HEADERS
        : active.headerMode === 'ua'
          ? DEFAULT_IMAGE_HEADERS
          : undefined;
    const mergedHeaders =
      baseHeaders || existingHeaders ? { ...baseHeaders, ...existingHeaders } : undefined;
    return mergedHeaders
      ? { ...otherFields, uri: active.uri, headers: mergedHeaders }
      : { ...otherFields, uri: active.uri };
  }, [active, effectiveR2Local, existingHeaders, extraSource, isR2Uri, rest.source]);

  const handleError = useCallback(
    (e: any) => {
      if (!isR2Uri && candidateIdx + 1 < candidates.length) {
        setCandidateIdx((idx) => idx + 1);
        return;
      }
      if (onError) onError(e);
      if (fallback) setErrored(true);
    },
    [candidateIdx, candidates.length, fallback, isR2Uri, onError],
  );

  useEffect(() => {
    setErrored((prev) => (prev ? false : prev));
    setCandidateIdx((prev) => (prev !== 0 ? 0 : prev));
  }, [rawUri, thumbnail, highResFallback]);

  if (errored || (isR2Uri && !effectiveR2Local)) {
    if (!fallback) return null;
    return (
      <View style={[styles.fallbackBox, style as any]}>
        {fallbackIcon ? (
          <MaterialCommunityIcons
            name={fallbackIcon as any}
            size={20}
            color="rgba(128,128,128,0.4)"
          />
        ) : null}
      </View>
    );
  }
  const IosExpoImage = getIosExpoImage();
  if (IosExpoImage) {
    const contentFit = mapResizeModeToContentFit(resizeMode);
    const transitionMs = typeof fadeDuration === 'number' ? fadeDuration : 0;
    return (
      <IosExpoImage
        source={source as any}
        style={style as any}
        contentFit={contentFit}
        cachePolicy="memory-disk"
        recyclingKey={effectiveR2Local || active?.uri || rawUri}
        transition={transitionMs}
        blurRadius={blurRadius}
        tintColor={typeof tintColor === 'string' ? tintColor : undefined}
        accessible={accessible}
        accessibilityLabel={accessibilityLabel}
        testID={testID}
        onError={handleError}
        onLoad={onLoad as any}
        onLoadStart={onLoadStart}
        onLoadEnd={onLoadEnd}
      />
    );
  }
  return (
    <Image
      {...rest}
      source={source as any}
      style={style}
      resizeMode={resizeMode}
      blurRadius={blurRadius}
      tintColor={tintColor}
      accessible={accessible}
      accessibilityLabel={accessibilityLabel}
      testID={testID}
      fadeDuration={typeof fadeDuration === 'number' ? fadeDuration : 0}
      onError={handleError}
      onLoad={onLoad}
      onLoadStart={onLoadStart}
      onLoadEnd={onLoadEnd}
    />
  );
}

const styles = StyleSheet.create({
  fallbackBox: {
    backgroundColor: 'rgba(128,128,128,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export const NetworkImage = React.memo(NetworkImageInner, areNetworkImagePropsEqual);

export default NetworkImage;

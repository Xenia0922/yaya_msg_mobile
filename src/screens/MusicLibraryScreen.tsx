import { useIsFocused, useNavigation } from '@react-navigation/native';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  type FlatList,
  Keyboard,
  Platform,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useFocusedBackHandler } from '../hooks/useFocusedBackHandler';
import { AppleBottomSheet } from '../components/AppleSheet';
import { AppRefreshControl } from '../components/AppRefreshControl';
import { PerfFlatList } from '../components/PerfFlatList';
import { useSystemInsets } from '../hooks/useSafeAreaInsets';
import {
  getMiniPlayerBottomOffset,
  getScreenBottomPadding,
  MINI_PLAYER_BAR_HEIGHT,
} from '../utils/safeAreaLayout';
import officialMediaApi from '../api/officialMedia';
import {
  getCachedMusicCatalog,
  getTrackCatalogMeta,
  loadMusicCatalog,
} from '../services/musicCatalog';
import { useSettingsStore, useUiStore } from '../store';
import { useMusicPlayerStore } from '../store/musicPlayerStore';
import { useMusicCacheStore } from '../store/musicCacheStore';
import {
  MusicEngine,
  getMusicHeadersForUrl,
  isGnzMusicUrl,
  MUSIC_HTTP_HEADERS,
  getR2MusicHeaders,
  getTrackPlayableUrlSync,
  mediaUrl as buildMediaUrl,
  isPlayableHost,
} from '../services/musicPlayer';
import { errorMessage } from '../utils/data';
import { formatCacheBytes, formatDuration, formatTrackSubtitle } from '../utils/format';
import { FloatingHeaderAction, getFloatingHeaderOffset } from '../components/FloatingTabHeader';
import ScreenHeader from '../components/ScreenHeader';
import CoverArt from '../components/CoverArt';
import { NetworkImage } from '../components/NetworkImage';
import { Skeleton } from '../components/Skeleton';
import { EmptyState, ErrorState } from '../components/StateViews';
import { FadeInView, ScalePressable, SpringIconPop } from '../components/Motion';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { usePalette, fontFamily, radii } from '../theme';
import { useI18n } from '../i18n';
import { GlassSegmentedScroll } from '../components/GlassSegmented';
import { SearchBar } from '../components/SearchBar';
import { hapticSelection, hapticSuccess } from '../utils/haptics';

const TRACK_ROW_HEIGHT = 66;

const EQ_PLAYING_SCALES = [0.55, 0.96, 0.68] as const;
const EQ_PAUSED_SCALES = [0.36, 0.48, 0.36] as const;

function EqualizerBars({
  color,
  size = 13,
  active = true,
}: {
  color: string;
  size?: number;
  active?: boolean;
}) {
  const scales = active ? EQ_PLAYING_SCALES : EQ_PAUSED_SCALES;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 2, height: size }}>
      {scales.map((scale, i) => (
        <View
          key={i}
          style={{
            width: 3,
            height: Math.max(4, Math.round(size * scale)),
            borderRadius: 1.5,
            borderCurve: 'continuous',
            backgroundColor: color,
            opacity: active ? 1 : 0.6,
          }}
        />
      ))}
    </View>
  );
}

const GROUP_TABS = [
  'ALL',
  ...(Platform.OS === 'android' ? ['CACHED'] : []),
  'FAV',
  'RECENT',
  'SNH48',
  'GNZ48',
  'BEJ48',
  'AKB48',
  'CKG48',
  'CGT48',
  'SHY48',
  'TSH48',
  'TPE48',
];
const GROUP_LABELS: Record<string, string> = {
  ALL: '全部',
  CACHED: '已缓存',
  FAV: '收藏',
  RECENT: '最近播放',
  SNH48: 'SNH48',
  GNZ48: 'GNZ48',
  BEJ48: 'BEJ48',
  AKB48: 'AKB48',
  CKG48: 'CKG48',
  CGT48: 'CGT48',
  SHY48: 'SHY48',
  TSH48: 'TSH48',
  TPE48: 'TPE48',
};

function trackMatchSig(item: any): string {
  if (!item) return '';
  const id = String(item.musicId || item.id || '');
  if (!id) return '';
  const title = String(item.title || '')
    .trim()
    .toLowerCase();
  const artist = String(item.artist || item.joinMemberNames || '')
    .trim()
    .toLowerCase();
  const album = String(item.album || item.albumName || '')
    .trim()
    .toLowerCase();
  return `${id}|${title}|${artist}|${album}`;
}

function isTrackInFavSet(favSet: Set<string>, track: any): boolean {
  if (!favSet.size || !track) return false;
  const meta = getTrackCatalogMeta(track);
  if (meta.id && favSet.has(meta.id)) return true;
  return (
    (meta.favKey3 !== '||' && favSet.has(meta.favKey3)) ||
    (meta.favKey2 !== '|' && favSet.has(meta.favKey2))
  );
}

function trackDurationSec(item: any): number {
  return item ? getTrackCatalogMeta(item).durSec : 0;
}

const AlbumGridCard = React.memo(function AlbumGridCard({
  item,
  cardWidth,
  labelColor,
  labelSecondaryColor,
  unknownGroupText,
  songsUnitText,
  onPress,
}: {
  item: { key: string; groupLabel: string; album: string; cover: string; count: number };
  cardWidth: number;
  labelColor: string;
  labelSecondaryColor: string;
  unknownGroupText: string;
  songsUnitText: string;
  onPress: (album: { groupLabel: string; album: string; cover: string }) => void;
}) {
  return (
    <ScalePressable
      pressedScale={0.97}
      onPress={() => {
        hapticSelection();
        onPress({ groupLabel: item.groupLabel, album: item.album, cover: item.cover });
      }}
      style={[styles.albumItem, { width: cardWidth }]}
    >
      <CoverArt
        uri={item.cover || undefined}
        title={item.album}
        size={cardWidth}
        borderRadius={16}
        thumbnail={320}
      />
      <Text numberOfLines={1} style={[styles.albumTitle, { color: labelColor }]}>
        {item.album}
      </Text>
      <Text numberOfLines={1} style={[styles.albumSub, { color: labelSecondaryColor }]}>
        {`${item.groupLabel || unknownGroupText} · ${item.count} ${songsUnitText}`}
      </Text>
    </ScalePressable>
  );
});

const TrackRow = React.memo(function TrackRow({
  item,
  index,
  showTrackNumber,
  active,
  isPlaying,
  isLoading,
  isFav,
  isCached,
  isCaching,
  tintColor,
  tintSoftColor,
  dangerColor,
  successColor,
  onTintColor,
  labelColor,
  labelSecondaryColor,
  labelTertiaryColor,
  untitledText,
  officialText,
  moreA11yLabel,
  onPlay,
  onToggleFav,
  onOpenMenu,
}: {
  item: any;
  index: number;
  showTrackNumber: boolean;
  active: boolean;
  isPlaying: boolean;
  isLoading: boolean;
  isFav: boolean;
  isCached: boolean;
  isCaching: boolean;
  tintColor: string;
  tintSoftColor: string;
  dangerColor: string;
  successColor: string;
  onTintColor: string;
  labelColor: string;
  labelSecondaryColor: string;
  labelTertiaryColor: string;
  untitledText: string;
  officialText: string;
  moreA11yLabel: string;
  onPlay: (item: any) => void;
  onToggleFav: (item: any) => void;
  onOpenMenu: (item: any) => void;
}) {
  const coverUrl = item.coverUrl || item.cover || item.thumbPath || '';
  const dur = trackDurationSec(item);
  const trackNumStr = String(
    typeof item.trackNumber === 'number' && item.trackNumber > 0 ? item.trackNumber : index + 1,
  ).padStart(2, '0');

  return (
    <ScalePressable
      pressedScale={0.985}
      activeOpacity={0.82}
      onPress={() => onPlay(item)}
      onLongPress={() => onOpenMenu(item)}
      style={[
        styles.trackRow,
        active && { backgroundColor: tintSoftColor, borderRadius: 14, borderCurve: 'continuous' },
      ]}
    >
      {showTrackNumber ? (
        <View style={styles.trackNumBox}>
          {active ? (
            isLoading ? (
              <ActivityIndicator size="small" color={tintColor} />
            ) : (
              <EqualizerBars color={tintColor} size={14} active={isPlaying} />
            )
          ) : (
            <Text style={[styles.trackNumText, { color: labelTertiaryColor }]}>{trackNumStr}</Text>
          )}
        </View>
      ) : (
        <View style={styles.rowCoverWrap}>
          <CoverArt
            uri={coverUrl || undefined}
            title={item.title || '♪'}
            size={50}
            borderRadius={10}
            thumbnail={120}
          />
          {active ? (
            <View style={styles.rowActiveOverlay}>
              {isLoading ? (
                <ActivityIndicator size="small" color={onTintColor} />
              ) : (
                <EqualizerBars color={onTintColor} size={14} active={isPlaying} />
              )}
            </View>
          ) : null}
        </View>
      )}

      <View style={styles.rowTextCol}>
        <Text
          numberOfLines={1}
          style={[
            styles.rowTitle,
            { color: active ? tintColor : labelColor, fontWeight: active ? '700' : '600' },
          ]}
        >
          {item.title || untitledText}
        </Text>
        <View style={styles.rowSubRow}>
          {isCached ? (
            <MaterialCommunityIcons
              name="check-circle"
              size={12}
              color={successColor}
              style={styles.rowCachedIcon}
            />
          ) : isCaching ? (
            <ActivityIndicator size={11} color={tintColor} style={styles.rowCachedIcon} />
          ) : null}
          <Text numberOfLines={1} style={[styles.rowSub, { color: labelSecondaryColor }]}>
            {formatTrackSubtitle(item) || officialText}
          </Text>
        </View>
      </View>

      <View style={styles.rowRightCol}>
        {dur > 0 ? (
          <Text style={[styles.rowDur, { color: labelTertiaryColor }]}>{formatDuration(dur)}</Text>
        ) : null}
        <ScalePressable
          pressedScale={0.84}
          onPress={() => onToggleFav(item)}
          hitSlop={{ top: 8, bottom: 8, left: 2, right: 2 }}
          style={styles.rowIconBtn}
        >
          <SpringIconPop active={isFav}>
            <MaterialCommunityIcons
              name={isFav ? 'heart' : 'heart-outline'}
              size={18}
              color={isFav ? dangerColor : labelTertiaryColor}
            />
          </SpringIconPop>
        </ScalePressable>
        <ScalePressable
          pressedScale={0.86}
          onPress={() => onOpenMenu(item)}
          hitSlop={{ top: 8, bottom: 8, left: 2, right: 2 }}
          accessibilityRole="button"
          accessibilityLabel={moreA11yLabel}
          style={styles.rowIconBtn}
        >
          <MaterialCommunityIcons name="dots-horizontal" size={19} color={labelTertiaryColor} />
        </ScalePressable>
      </View>
    </ScalePressable>
  );
});

export default function MusicLibraryScreen() {
  const navigation = useNavigation();
  const screenFocused = useIsFocused();
  const [appActive, setAppActive] = useState(
    () => !AppState.currentState || AppState.currentState === 'active',
  );
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      setAppActive(nextState === 'active');
    });
    return () => sub.remove();
  }, []);
  const { navMode, ...insets } = useSystemInsets();
  const { width: winW } = useWindowDimensions();
  const palette = usePalette();
  const { t } = useI18n();
  const showToast = useUiStore((state) => state.showToast);

  const playbackState = useMusicPlayerStore((s) => s.playbackState);
  const miniBarDismissed = useMusicPlayerStore((s) => s.miniBarDismissed);
  const miniBarEnabled = useSettingsStore((s) => s.settings.yaya_music_minibar_enabled !== false);
  const activeTrackSig = useMusicPlayerStore((s) => trackMatchSig(s.queue[s.currentIndex]));
  const hasQueueTrack = useMusicPlayerStore((s) => s.queue.length > 0 && s.currentIndex >= 0);
  const favorites = useMusicPlayerStore((s) => s.favorites);
  const recentIds = useMusicPlayerStore((s) => s.recentIds);
  const toggleFavorite = useMusicPlayerStore((s) => s.toggleFavorite);
  const fullyCachedSet = useMusicCacheStore((s) => s.fullyCachedSet);
  const cacheUsedBytes = useMusicCacheStore((s) => s.usedBytes);
  const activeCacheUrl = useMusicCacheStore((s) => s.activeUrl);
  const cacheRevision = useMusicCacheStore((s) => s.revision);

  const [songs, setSongs] = useState<any[]>(() => getCachedMusicCatalog() ?? []);
  const songsRef = useRef(songs);
  songsRef.current = songs;
  const applySongs = useCallback((list: any[]) => {
    songsRef.current = list;
    setSongs(list);
  }, []);

  const [listReady, setListReady] = useState(false);

  const [queryInput, setQueryInput] = useState('');
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [group, setGroup] = useState('ALL');
  const [viewMode, setViewMode] = useState<'songs' | 'albums'>('songs');
  const [albumFilter, setAlbumFilter] = useState<{
    groupLabel: string;
    album: string;
    cover: string;
  } | null>(null);
  const [actionTrack, setActionTrack] = useState<any | null>(null);
  const actionTrackRef = useRef(actionTrack);
  actionTrackRef.current = actionTrack;
  const lastActionTrackRef = useRef<any | null>(null);
  if (actionTrack) {
    lastActionTrackRef.current = actionTrack;
  }
  const displayActionTrack = actionTrack ?? lastActionTrackRef.current;
  const albumFilterRef = useRef(albumFilter);
  albumFilterRef.current = albumFilter;
  const searchOpenRef = useRef(searchOpen);
  searchOpenRef.current = searchOpen;

  const [status, setStatus] = useState('');
  const [statusIsError, setStatusIsError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const loadingRef = useRef(false);
  const songsListRef = useRef<FlatList<any>>(null);
  const albumsListRef = useRef<FlatList<any>>(null);
  const prevGroupRef = useRef(group);

  useEffect(() => {
    if (prevGroupRef.current === group) return;
    prevGroupRef.current = group;
    songsListRef.current?.scrollToOffset({ offset: 0, animated: false });
    albumsListRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [group]);

  const openAlbumFilter = useCallback(
    (next: { groupLabel: string; album: string; cover: string }) => {
      Keyboard.dismiss();
      setSearchOpen(false);
      setQueryInput('');
      setQuery('');
      setAlbumFilter(next);
    },
    [],
  );

  useEffect(() => {
    const trimmed = queryInput;
    if (!trimmed) {
      setQuery('');
      return;
    }
    const id = setTimeout(() => setQuery(trimmed), 180);
    return () => clearTimeout(id);
  }, [queryInput]);

  useFocusedBackHandler(() => {
    if (actionTrackRef.current) {
      setActionTrack(null);
      return true;
    }
    if (albumFilterRef.current) {
      setAlbumFilter(null);
      return true;
    }
    if (searchOpenRef.current) {
      setSearchOpen(false);
      setQueryInput('');
      setQuery('');
      return true;
    }
    return false;
  });

  const favSet = useMemo(() => new Set(favorites), [favorites]);
  const favCount = useMemo(
    () => songs.filter((tr) => isTrackInFavSet(favSet, tr)).length,
    [songs, favSet],
  );
  const cachedCount = useMemo(() => {
    if (!fullyCachedSet.size) return 0;
    let count = 0;
    for (const tr of songs) {
      const u = getTrackPlayableUrlSync(tr);
      if (u && fullyCachedSet.has(u)) count += 1;
    }
    return count;
  }, [songs, fullyCachedSet]);

  const songByIdMap = useMemo(() => {
    const m = new Map<string, any>();
    if (group !== 'RECENT') return m;
    for (const item of songs) {
      const id = getTrackCatalogMeta(item).id;
      if (id && !m.has(id)) m.set(id, item);
    }
    return m;
  }, [songs, group]);

  const filteredSongs = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    let list: any[];
    if (albumFilter) {
      list = songs
        .filter(
          (item) =>
            String(item.groupLabel || '') === albumFilter.groupLabel &&
            String(item.album || '') === albumFilter.album,
        )
        .sort((a, b) => {
          const da = Number(a.discNumber) || 1;
          const db = Number(b.discNumber) || 1;
          if (da !== db) return da - db;
          const ta = Number(a.trackNumber) || Number(a.sourceIndex) || 0;
          const tb = Number(b.trackNumber) || Number(b.sourceIndex) || 0;
          if (ta !== tb) return ta - tb;
          const ma = getTrackCatalogMeta(a);
          const mb = getTrackCatalogMeta(b);
          if (ma.titleLower === mb.titleLower) return 0;
          return ma.titleLower < mb.titleLower ? -1 : 1;
        });
    } else if (group === 'CACHED') {
      list = songs.filter((item) => {
        const u = getTrackPlayableUrlSync(item);
        return !!u && fullyCachedSet.has(u);
      });
    } else if (group === 'FAV') {
      list = songs.filter((item) => isTrackInFavSet(favSet, item));
    } else if (group === 'RECENT') {
      list = recentIds.map((id) => songByIdMap.get(id)).filter(Boolean);
    } else if (group !== 'ALL') {
      list = songs.filter((item) => getTrackCatalogMeta(item).groupFam === group);
    } else {
      list = songs;
    }

    if (keyword && !albumFilter) {
      const tokens = keyword.normalize('NFKC').split(/\s+/).filter(Boolean);
      if (tokens.length === 1) {
        const kw = tokens[0];
        list = list.filter((item) => getTrackCatalogMeta(item).search.includes(kw));
      } else if (tokens.length > 1) {
        list = list.filter((item) => {
          const hay = getTrackCatalogMeta(item).search;
          return tokens.every((tk) => hay.includes(tk));
        });
      }
    }
    return list;
  }, [query, songs, group, favSet, fullyCachedSet, recentIds, songByIdMap, albumFilter]);

  const displaySongs = useMemo(
    () => (listReady || filteredSongs.length <= 12 ? filteredSongs : filteredSongs.slice(0, 12)),
    [listReady, filteredSongs],
  );

  const groupSegOptions = useMemo(
    () =>
      GROUP_TABS.map((g) => ({
        key: g,
        label:
          g === 'CACHED'
            ? t('已缓存{count}', { count: cachedCount ? `(${cachedCount})` : '' })
            : g === 'FAV'
              ? t('收藏{count}', { count: favCount ? `(${favCount})` : '' })
              : t(GROUP_LABELS[g] || g),
      })),
    [cachedCount, favCount, t],
  );

  const hasMiniPlayer =
    miniBarEnabled && hasQueueTrack && playbackState !== 'idle' && !miniBarDismissed;
  const listBottomSpacerHeight = hasMiniPlayer
    ? getMiniPlayerBottomOffset(insets, navMode, false, Platform.OS) + MINI_PLAYER_BAR_HEIGHT + 20
    : getScreenBottomPadding(insets, 24);

  const albums = useMemo(() => {
    if (viewMode !== 'albums' || albumFilter) return [];
    const map = new Map<
      string,
      {
        key: string;
        groupLabel: string;
        album: string;
        cover: string;
        count: number;
        order: number;
        groupLower: string;
        albumLower: string;
      }
    >();
    for (const tr of filteredSongs) {
      const album = String(tr.album || '').trim();
      if (!album) continue;
      const meta = getTrackCatalogMeta(tr);
      const gl = String(tr.groupLabel || '');
      const key = `${gl}|${album}`;
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
        if (!existing.cover) existing.cover = String(tr.coverUrl || tr.cover || '');
      } else {
        map.set(key, {
          key,
          groupLabel: gl,
          album,
          cover: String(tr.coverUrl || tr.cover || ''),
          count: 1,
          order: meta.groupOrder,
          groupLower: meta.groupLower,
          albumLower: album.toLowerCase(),
        });
      }
    }
    return [...map.values()].sort((a, b) => {
      if (a.order !== b.order) return a.order - b.order;
      if (a.groupLower !== b.groupLower) return a.groupLower < b.groupLower ? -1 : 1;
      if (a.albumLower === b.albumLower) return 0;
      return a.albumLower < b.albumLower ? -1 : 1;
    });
  }, [filteredSongs, albumFilter, viewMode]);

  const displayAlbums = useMemo(
    () => (listReady || albums.length <= 8 ? albums : albums.slice(0, 8)),
    [listReady, albums],
  );

  const loadAll = async (force = false) => {
    void useMusicCacheStore.getState().refreshSnapshot(force);
    if (loadingRef.current) return;
    loadingRef.current = true;
    if (!songsRef.current.length) setLoading(true);
    setStatus('');
    setStatusIsError(false);
    try {
      const result = await loadMusicCatalog(force);
      if (force || result.songs !== songsRef.current) {
        applySongs(result.songs);
      }
    } catch (error) {
      setStatus(t('加载失败：{msg}', { msg: errorMessage(error) }));
      setStatusIsError(true);
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  };
  const loadAllRef = useRef(loadAll);
  loadAllRef.current = loadAll;

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await loadAllRef.current(true);
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    MusicEngine.setUrlResolver(async (track: any) => {
      if (track?.mp3 && /^https?:/i.test(String(track.mp3))) {
        const u = String(track.mp3);
        if (!isPlayableHost(u)) throw new Error(t('不支持的播放源'));
        return u;
      }
      try {
        const res = await officialMediaApi.getMusic(String(track.musicId || track.id));
        const data = res?.content?.data || res?.content || res?.data || {};
        const url = buildMediaUrl(
          String(
            data.filePath ||
              data.musicPath ||
              data.playStreamPath ||
              data.audioPath ||
              data.url ||
              '',
          ),
        );
        if (url) {
          if (!isPlayableHost(url)) throw new Error(t('不支持的播放源'));
          return url;
        }
      } catch {}
      const warmFallback = MusicEngine.getWarmUrl(track);
      if (warmFallback && isPlayableHost(warmFallback)) return warmFallback;
      const fb = buildMediaUrl(
        String(
          (track as any).filePath ||
            (track as any).musicPath ||
            (track as any).playStreamPath ||
            (track as any).audioPath ||
            (track as any).url ||
            '',
        ),
      );
      if (!fb) throw new Error(t('无法解析播放地址'));
      if (!isPlayableHost(fb)) throw new Error(t('不支持的播放源'));
      return fb;
    });
    let activated = false;
    void loadAllRef.current();
    const activate = () => {
      if (activated) return;
      activated = true;
      setListReady(true);
    };
    const frameId = requestAnimationFrame(activate);
    return () => {
      activated = true;
      cancelAnimationFrame(frameId);
    };
  }, [t]);

  const filteredSongsRef = useRef(filteredSongs);
  filteredSongsRef.current = filteredSongs;

  const playSong = useCallback((item: any) => {
    hapticSelection();
    const st = useMusicPlayerStore.getState();
    const cur = st.queue[st.currentIndex];
    const sameAsCurrent = !!cur && (cur.musicId || cur.id) === (item.musicId || item.id);
    if (sameAsCurrent && st.playbackState === 'playing') {
      st.openFullScreen('none');
      return;
    }
    if (sameAsCurrent && st.position > 0) {
      void MusicEngine.resume();
      return;
    }
    void MusicEngine.playTrack(item, [...filteredSongsRef.current]);
  }, []);

  useEffect(() => {
    if (screenFocused) {
      void useMusicCacheStore.getState().refreshSnapshot(false);
    }
  }, [screenFocused]);

  const handleCacheTrack = useCallback(
    async (item: any) => {
      if (!item) return;
      let url = getTrackPlayableUrlSync(item);
      if (!url) {
        url = (await MusicEngine.resolvePlayUrl(item)) || '';
      }
      if (!url) {
        showToast(t('当前无法获取歌曲地址'));
        return;
      }
      if (useMusicCacheStore.getState().fullyCachedSet.has(url)) {
        await useMusicCacheStore.getState().removeCachedUrl(url);
        showToast(t('已移除该歌曲缓存'));
        return;
      }
      const res = await useMusicCacheStore.getState().cacheUrls([url], getMusicHeadersForUrl(url));
      if (res.queued > 0) {
        showToast(t('正在离线缓存…'));
      } else {
        showToast(t('该歌曲已在缓存中'));
      }
    },
    [showToast, t],
  );

  const openActionMenu = useCallback((item: any) => {
    hapticSelection();
    setActionTrack(item);
  }, []);

  const handleBatchCache = useCallback(
    async (list: any[]) => {
      if (!list.length) return;
      hapticSelection();
      const truncated = list.length > 60;
      const capped = list.slice(0, 60);
      const urls: string[] = [];
      for (const tr of capped) {
        let u = getTrackPlayableUrlSync(tr);
        if (!u) {
          u = (await MusicEngine.resolvePlayUrl(tr)) || '';
        }
        if (u && !useMusicCacheStore.getState().fullyCachedSet.has(u)) {
          urls.push(u);
        }
      }
      if (!urls.length) {
        showToast(
          truncated
            ? t('批量缓存单次上限 60 首，前 60 首已全部离线缓存')
            : t('所选歌曲已全部离线缓存'),
        );
        return;
      }
      const r2Urls = urls.filter((u) => isGnzMusicUrl(u));
      const otherUrls = urls.filter((u) => !isGnzMusicUrl(u));
      const cacheStore = useMusicCacheStore.getState();
      let queued = 0;
      if (r2Urls.length) {
        const res = await cacheStore.cacheUrls(r2Urls, getR2MusicHeaders());
        queued += res.queued;
      }
      if (otherUrls.length) {
        const res = await cacheStore.cacheUrls(otherUrls, MUSIC_HTTP_HEADERS);
        queued += res.queued;
      }
      if (queued > 0) {
        showToast(
          truncated
            ? t('批量缓存单次上限 60 首，已将前 60 首加入队列')
            : t('已加入离线缓存（{count} 首）', { count: queued }),
        );
      } else {
        showToast(t('所选歌曲已全部离线缓存'));
      }
    },
    [showToast, t],
  );

  const handleToggleFav = useCallback(
    (item: any) => {
      const fid = String(item.musicId || item.id || '');
      if (fid) {
        const before = useMusicPlayerStore.getState().favorites.length;
        toggleFavorite(fid, item);
        const after = useMusicPlayerStore.getState().favorites.length;
        if (after > before) {
          hapticSuccess();
        } else {
          hapticSelection();
        }
      }
    },
    [toggleFavorite],
  );

  const playAllFiltered = useCallback(() => {
    const list = filteredSongsRef.current;
    if (!list.length) return;
    hapticSelection();
    useMusicPlayerStore.getState().setMode('sequential');
    void MusicEngine.playTrack(list[0], [...list]);
  }, []);

  const shuffleFiltered = useCallback(() => {
    const list = filteredSongsRef.current;
    if (!list.length) return;
    hapticSelection();
    useMusicPlayerStore.getState().setMode('random');
    const pick = list[Math.floor(Math.random() * list.length)];
    void MusicEngine.playTrack(pick, [...list]);
  }, []);

  const songKeyExtractor = useCallback((item: any) => {
    const meta = getTrackCatalogMeta(item);
    return `${meta.id || item.groupKey || ''}|${meta.favKey3 || item.title || ''}`;
  }, []);
  const albumKeyExtractor = useCallback((item: any) => item.key, []);
  const getSongItemLayout = useCallback(
    (_: any, index: number) => ({
      length: TRACK_ROW_HEIGHT,
      offset: 48 + TRACK_ROW_HEIGHT * index,
      index,
    }),
    [],
  );

  const headerOffset = getFloatingHeaderOffset(insets.top);
  const showSearch = searchOpen || queryInput.length > 0;
  const albumCardWidth = Math.max(110, Math.floor((winW - 38) / 2));
  const heroCoverSize = winW <= 375 ? 88 : 104;

  const unknownGroupText = t('未知团体');
  const songsUnitText = t('首');
  const untitledText = t('无标题');
  const officialText = t('官方音乐');
  const moreA11yLabel = t('更多');
  const playingNow = screenFocused && appActive && playbackState === 'playing';
  const loadingNow = playbackState === 'loading';

  const renderAlbumItem = useCallback(
    ({ item }: { item: any }) => (
      <AlbumGridCard
        item={item}
        cardWidth={albumCardWidth}
        labelColor={palette.label}
        labelSecondaryColor={palette.labelSecondary}
        unknownGroupText={unknownGroupText}
        songsUnitText={songsUnitText}
        onPress={openAlbumFilter}
      />
    ),
    [
      albumCardWidth,
      openAlbumFilter,
      palette.label,
      palette.labelSecondary,
      unknownGroupText,
      songsUnitText,
    ],
  );

  const renderSongItem = useCallback(
    ({ item, index }: { item: any; index: number }) => {
      const url = getTrackPlayableUrlSync(item);
      const isCached = !!url && fullyCachedSet.has(url);
      const isCaching = !!url && !isCached && activeCacheUrl === url;
      return (
        <TrackRow
          item={item}
          index={index}
          showTrackNumber={!!albumFilter}
          active={!!activeTrackSig && trackMatchSig(item) === activeTrackSig}
          isPlaying={playingNow}
          isLoading={loadingNow}
          isFav={isTrackInFavSet(favSet, item)}
          isCached={Platform.OS === 'android' && isCached}
          isCaching={Platform.OS === 'android' && isCaching}
          tintColor={palette.tint}
          tintSoftColor={palette.tintSoft}
          dangerColor={palette.danger}
          successColor={palette.success}
          onTintColor={palette.onTint}
          labelColor={palette.label}
          labelSecondaryColor={palette.labelSecondary}
          labelTertiaryColor={palette.name === 'light' ? '#63636A' : palette.labelTertiary}
          untitledText={untitledText}
          officialText={officialText}
          moreA11yLabel={moreA11yLabel}
          onPlay={playSong}
          onToggleFav={handleToggleFav}
          onOpenMenu={openActionMenu}
        />
      );
    },
    [
      albumFilter,
      activeTrackSig,
      playingNow,
      loadingNow,
      favSet,
      fullyCachedSet,
      activeCacheUrl,
      palette.name,
      palette.tint,
      palette.tintSoft,
      palette.danger,
      palette.success,
      palette.onTint,
      palette.label,
      palette.labelSecondary,
      palette.labelTertiary,
      untitledText,
      officialText,
      moreA11yLabel,
      playSong,
      handleToggleFav,
      openActionMenu,
    ],
  );

  const songToolbarHeader = useMemo(() => {
    if (albumFilter) {
      const heroCover =
        albumFilter.cover || String(filteredSongs[0]?.coverUrl || filteredSongs[0]?.cover || '');
      const albumAllCached =
        filteredSongs.length > 0 &&
        filteredSongs.every((tr) => {
          const u = getTrackPlayableUrlSync(tr);
          return !!u && fullyCachedSet.has(u);
        });
      return (
        <View style={[styles.albumHeroBox, { backgroundColor: palette.fill2 }]}>
          {heroCover ? (
            <NetworkImage
              source={{ uri: heroCover }}
              blurRadius={32}
              resizeMode="cover"
              style={[StyleSheet.absoluteFill, { opacity: 0.18 }]}
              fallback={false}
            />
          ) : null}
          <View style={styles.albumHeroInner}>
            <CoverArt
              uri={heroCover || undefined}
              title={albumFilter.album}
              size={heroCoverSize}
              borderRadius={16}
              thumbnail={280}
            />
            <View style={styles.albumHeroInfo}>
              <Text numberOfLines={2} style={[styles.albumHeroTitle, { color: palette.label }]}>
                {albumFilter.album}
              </Text>
              <Text
                numberOfLines={1}
                style={[styles.albumHeroMeta, { color: palette.labelSecondary }]}
              >
                {`${albumFilter.groupLabel || t('未知团体')} · ${filteredSongs.length} ${t('首')}`}
              </Text>
              <View style={styles.albumHeroBtns}>
                <ScalePressable
                  onPress={playAllFiltered}
                  pressedScale={0.95}
                  hitSlop={4}
                  style={[styles.albumHeroPrimaryBtn, { backgroundColor: palette.tint }]}
                >
                  <MaterialCommunityIcons name="play" size={16} color={palette.onTint} />
                  <Text style={[styles.albumHeroPrimaryText, { color: palette.onTint }]}>
                    {t('播放专辑')}
                  </Text>
                </ScalePressable>
                <ScalePressable
                  onPress={shuffleFiltered}
                  pressedScale={0.95}
                  hitSlop={4}
                  style={[styles.albumHeroSubBtn, { backgroundColor: palette.surfaceElevated }]}
                >
                  <MaterialCommunityIcons name="shuffle-variant" size={15} color={palette.label} />
                  <Text style={[styles.albumHeroSubText, { color: palette.label }]}>
                    {t('随机播')}
                  </Text>
                </ScalePressable>
                {Platform.OS === 'android' ? (
                  <ScalePressable
                    onPress={() => void handleBatchCache(filteredSongs)}
                    pressedScale={0.95}
                    hitSlop={4}
                    accessibilityRole="button"
                    accessibilityLabel={albumAllCached ? t('已缓存') : t('缓存全专')}
                    style={[styles.albumHeroSubBtn, { backgroundColor: palette.surfaceElevated }]}
                  >
                    <MaterialCommunityIcons
                      name={albumAllCached ? 'check-circle' : 'cloud-download-outline'}
                      size={15}
                      color={albumAllCached ? palette.success : palette.label}
                    />
                    <Text style={[styles.albumHeroSubText, { color: palette.label }]}>
                      {albumAllCached ? t('已缓存') : t('缓存全专')}
                    </Text>
                  </ScalePressable>
                ) : null}
              </View>
            </View>
          </View>
        </View>
      );
    }
    if (!filteredSongs.length) return null;
    return (
      <View style={styles.toolbarRow}>
        <ScalePressable
          onPress={playAllFiltered}
          pressedScale={0.96}
          hitSlop={4}
          style={[styles.playAllPill, { backgroundColor: palette.tintSoft }]}
        >
          <MaterialCommunityIcons name="play-circle" size={18} color={palette.tint} />
          <Text numberOfLines={1} style={[styles.playAllText, { color: palette.tint }]}>
            {`${t('播放全部')} (${filteredSongs.length})`}
          </Text>
        </ScalePressable>

        <View style={styles.toolbarRight}>
          {Platform.OS === 'android' && group === 'CACHED' && cacheUsedBytes > 0 ? (
            <View style={[styles.shufflePill, { backgroundColor: palette.fill2 }]}>
              <MaterialCommunityIcons name="harddisk" size={14} color={palette.labelSecondary} />
              <Text style={[styles.shuffleText, { color: palette.labelSecondary }]}>
                {formatCacheBytes(cacheUsedBytes)}
              </Text>
            </View>
          ) : null}
          {Platform.OS === 'android' && group === 'FAV' ? (
            <ScalePressable
              onPress={() => void handleBatchCache(filteredSongs)}
              pressedScale={0.95}
              hitSlop={4}
              style={[styles.shufflePill, { backgroundColor: palette.fill2 }]}
            >
              <MaterialCommunityIcons
                name="cloud-download-outline"
                size={15}
                color={palette.labelSecondary}
              />
              <Text style={[styles.shuffleText, { color: palette.labelSecondary }]}>
                {t('缓存')}
              </Text>
            </ScalePressable>
          ) : null}
          <ScalePressable
            onPress={shuffleFiltered}
            pressedScale={0.95}
            hitSlop={4}
            style={[styles.shufflePill, { backgroundColor: palette.fill2 }]}
          >
            <MaterialCommunityIcons
              name="shuffle-variant"
              size={16}
              color={palette.labelSecondary}
            />
            <Text style={[styles.shuffleText, { color: palette.labelSecondary }]}>
              {t('随机播')}
            </Text>
          </ScalePressable>
        </View>
      </View>
    );
  }, [
    albumFilter,
    group,
    cacheUsedBytes,
    fullyCachedSet,
    filteredSongs,
    handleBatchCache,
    heroCoverSize,
    palette.fill2,
    palette.tint,
    palette.tintSoft,
    palette.success,
    palette.onTint,
    palette.label,
    palette.labelSecondary,
    palette.surfaceElevated,
    playAllFiltered,
    shuffleFiltered,
    t,
  ]);

  const listFooter = useMemo(
    () => <View style={{ height: listBottomSpacerHeight }} />,
    [listBottomSpacerHeight],
  );

  const actionFav = displayActionTrack ? isTrackInFavSet(favSet, displayActionTrack) : false;
  const actionAlbum = displayActionTrack ? String(displayActionTrack.album || '').trim() : '';
  const actionUrl = displayActionTrack ? getTrackPlayableUrlSync(displayActionTrack) : '';
  const actionCached = !!actionUrl && fullyCachedSet.has(actionUrl);
  const actionCaching = !!actionUrl && !actionCached && activeCacheUrl === actionUrl;

  return (
    <View style={styles.container}>
      <ScreenHeader
        title={albumFilter ? albumFilter.album : t('音乐')}
        onBack={() => {
          if (albumFilter) setAlbumFilter(null);
          else navigation.goBack();
        }}
        style={styles.floatingHeader}
        right={
          albumFilter ? undefined : (
            <>
              <FloatingHeaderAction
                icon={showSearch ? 'close' : 'magnify'}
                active={showSearch}
                accessibilityLabel={showSearch ? t('关闭') : t('搜索歌曲、成员、专辑')}
                onPress={() => {
                  if (showSearch) {
                    Keyboard.dismiss();
                    setSearchOpen(false);
                    setQueryInput('');
                    setQuery('');
                  } else {
                    setSearchOpen(true);
                  }
                }}
              />
              <FloatingHeaderAction
                icon={viewMode === 'songs' ? 'album' : 'format-list-bulleted'}
                active={viewMode === 'albums'}
                accessibilityLabel={viewMode === 'songs' ? t('专辑') : t('单曲')}
                onPress={() => setViewMode((v) => (v === 'songs' ? 'albums' : 'songs'))}
              />
              <FloatingHeaderAction
                icon="refresh"
                active={loading}
                accessibilityLabel={t('刷新')}
                onPress={() => void loadAll(true)}
              />
            </>
          )
        }
      />

      {showSearch && !albumFilter ? (
        <FadeInView
          key="search-bar"
          duration={160}
          distance={4}
          style={{ paddingTop: headerOffset }}
        >
          <SearchBar
            value={queryInput}
            onChangeText={setQueryInput}
            placeholder={t('搜索歌曲、成员、专辑')}
            style={styles.searchBar}
          />
        </FadeInView>
      ) : null}

      {!albumFilter ? (
        <View style={[styles.tabsBarWrap, { paddingTop: showSearch ? 2 : headerOffset }]}>
          <GlassSegmentedScroll
            options={groupSegOptions}
            value={group}
            onChange={setGroup}
            height={36}
            labelFontSize={12}
          />
        </View>
      ) : (
        <View style={{ height: headerOffset }} />
      )}

      {status ? (
        statusIsError && songs.length === 0 ? (
          <FadeInView key="error-state" duration={180} distance={6}>
            <ErrorState title={t('加载失败')} hint={status} onAction={() => void loadAll()} />
          </FadeInView>
        ) : (
          <View pointerEvents="none" style={styles.statusInfo}>
            <Text style={[styles.status, { color: statusIsError ? palette.danger : palette.tint }]}>
              {status}
            </Text>
          </View>
        )
      ) : null}

      {songs.length === 0 && (loading || !listReady) ? (
        viewMode === 'albums' && !albumFilter ? (
          <FadeInView key="skeleton-albums" duration={160} distance={4} style={styles.listContent}>
            {[0, 1].map((row) => (
              <View key={row} style={styles.albumColumnWrap}>
                {[0, 1].map((col) => (
                  <View key={col} style={{ width: albumCardWidth }}>
                    <Skeleton width={albumCardWidth} height={albumCardWidth} radius={16} />
                    <Skeleton width="76%" height={13} radius={6} style={{ marginTop: 8 }} />
                    <Skeleton width="48%" height={10} radius={5} style={{ marginTop: 5 }} />
                  </View>
                ))}
              </View>
            ))}
          </FadeInView>
        ) : (
          <FadeInView key="skeleton-songs" duration={160} distance={4} style={styles.listContent}>
            {[0, 1, 2, 3, 4, 5].map((row) => (
              <View key={row} style={styles.skeletonRow}>
                <Skeleton width={50} height={50} radius={10} />
                <View style={{ flex: 1 }}>
                  <Skeleton width="62%" height={14} radius={6} />
                  <Skeleton width="42%" height={11} radius={5} style={{ marginTop: 7 }} />
                </View>
                <Skeleton width={32} height={12} radius={6} />
              </View>
            ))}
          </FadeInView>
        )
      ) : !loading && songs.length === 0 && !status ? (
        <FadeInView key="empty-library" duration={180} distance={6} style={styles.emptyWrap}>
          <EmptyState
            icon="music-off"
            title={t('暂无音乐')}
            hint={t('点击右上角刷新，拉取曲库')}
            actionLabel={t('重试')}
            onAction={() => void loadAll(true)}
          />
        </FadeInView>
      ) : !loading && filteredSongs.length === 0 ? (
        <FadeInView
          key={`empty-filtered-${group}`}
          duration={180}
          distance={6}
          style={styles.emptyWrap}
        >
          <EmptyState
            icon={
              group === 'CACHED'
                ? 'cloud-download-outline'
                : group === 'FAV'
                  ? 'heart-outline'
                  : group === 'RECENT'
                    ? 'history'
                    : 'magnify-close'
            }
            title={
              group === 'CACHED'
                ? t('暂无已缓存歌曲')
                : group === 'FAV'
                  ? t('还没有收藏歌曲')
                  : group === 'RECENT'
                    ? t('暂无最近播放')
                    : t('没有匹配的歌曲')
            }
            hint={
              group === 'CACHED'
                ? t('听过的歌会自动完整缓存，也可点歌曲右侧 ··· 手动离线缓存')
                : group === 'FAV'
                  ? t('点歌曲右侧 ♥ 即可收藏')
                  : group === 'RECENT'
                    ? t('播放歌曲后会显示在这里')
                    : t('换个关键词或分团试试')
            }
          />
        </FadeInView>
      ) : viewMode === 'albums' && !albumFilter ? (
        <FadeInView key="albums-grid-wrap" duration={200} distance={4} style={styles.listStage}>
          <PerfFlatList
            ref={albumsListRef}
            data={displayAlbums}
            key="albums-grid"
            keyExtractor={albumKeyExtractor}
            numColumns={2}
            initialNumToRender={8}
            maxToRenderPerBatch={6}
            windowSize={5}
            updateCellsBatchingPeriod={30}
            columnWrapperStyle={styles.albumColumnWrap}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.listContent}
            refreshControl={
              <AppRefreshControl
                refreshing={refreshing}
                onRefresh={() => void handleRefresh()}
                progressViewOffset={headerOffset}
                tintColor={palette.tint}
                colors={[palette.tint]}
                progressBackgroundColor={palette.surface}
              />
            }
            ListFooterComponent={listFooter}
            renderItem={renderAlbumItem}
          />
        </FadeInView>
      ) : (
        <FadeInView key="songs-rows-wrap" duration={200} distance={4} style={styles.listStage}>
          <PerfFlatList
            ref={songsListRef}
            data={displaySongs}
            key="songs-rows"
            extraData={`${activeTrackSig}:${playbackState}:${favorites.length}:${cacheRevision}:${activeCacheUrl}`}
            initialNumToRender={12}
            maxToRenderPerBatch={8}
            windowSize={5}
            updateCellsBatchingPeriod={30}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            keyExtractor={songKeyExtractor}
            getItemLayout={!albumFilter ? getSongItemLayout : undefined}
            contentContainerStyle={styles.listContent}
            refreshControl={
              <AppRefreshControl
                refreshing={refreshing}
                onRefresh={() => void handleRefresh()}
                progressViewOffset={headerOffset}
                tintColor={palette.tint}
                colors={[palette.tint]}
                progressBackgroundColor={palette.surface}
              />
            }
            ListHeaderComponent={songToolbarHeader}
            ListFooterComponent={listFooter}
            renderItem={renderSongItem}
          />
        </FadeInView>
      )}

      <AppleBottomSheet
        visible={Boolean(actionTrack)}
        onClose={() => setActionTrack(null)}
        backdropColor={palette.name === 'dark' ? 'rgba(0,0,0,0.58)' : 'rgba(12,14,22,0.44)'}
        radius={radii.sheet}
        sheetStyle={[
          styles.actionSheet,
          {
            paddingBottom: Math.max(20, insets.bottom + 12),
          },
        ]}
      >
        {displayActionTrack ? (
          <>
            <View style={styles.sheetHeader}>
              <CoverArt
                uri={displayActionTrack.coverUrl || displayActionTrack.cover || undefined}
                title={displayActionTrack.title || '♪'}
                size={48}
                borderRadius={10}
                thumbnail={120}
              />
              <View style={styles.sheetHeaderMeta}>
                <Text numberOfLines={1} style={[styles.sheetTitle, { color: palette.label }]}>
                  {displayActionTrack.title || t('未知')}
                </Text>
                <Text
                  numberOfLines={1}
                  style={[styles.sheetSub, { color: palette.labelSecondary }]}
                >
                  {formatTrackSubtitle(displayActionTrack) || t('官方音乐')}
                </Text>
              </View>
            </View>

            <ScalePressable
              onPress={() => {
                hapticSelection();
                const tr = displayActionTrack;
                setActionTrack(null);
                const st = useMusicPlayerStore.getState();
                if (!st.queue.length || st.playbackState === 'idle') {
                  void MusicEngine.playTrack(tr, [tr]);
                } else {
                  st.insertNextInQueue(tr);
                  showToast(t('已设为下一首播放'));
                }
              }}
              pressedScale={0.98}
              style={styles.sheetActionItem}
            >
              <MaterialCommunityIcons name="playlist-play" size={22} color={palette.tint} />
              <Text style={[styles.sheetActionLabel, { color: palette.label }]}>
                {t('下一首播放')}
              </Text>
            </ScalePressable>

            <ScalePressable
              onPress={() => {
                hapticSelection();
                const tr = displayActionTrack;
                setActionTrack(null);
                const st = useMusicPlayerStore.getState();
                if (!st.queue.length || st.playbackState === 'idle') {
                  void MusicEngine.playTrack(tr, [tr]);
                } else {
                  st.addToQueue(tr);
                  showToast(t('已加入播放队列'));
                }
              }}
              pressedScale={0.98}
              style={styles.sheetActionItem}
            >
              <MaterialCommunityIcons name="playlist-plus" size={22} color={palette.label} />
              <Text style={[styles.sheetActionLabel, { color: palette.label }]}>
                {t('加入播放队列')}
              </Text>
            </ScalePressable>

            {actionAlbum ? (
              <ScalePressable
                onPress={() => {
                  hapticSelection();
                  const tr = displayActionTrack;
                  setActionTrack(null);
                  openAlbumFilter({
                    groupLabel: String(tr.groupLabel || ''),
                    album: String(tr.album || ''),
                    cover: String(tr.coverUrl || tr.cover || ''),
                  });
                }}
                pressedScale={0.98}
                style={styles.sheetActionItem}
              >
                <MaterialCommunityIcons name="album" size={21} color={palette.label} />
                <Text style={[styles.sheetActionLabel, { color: palette.label }]}>
                  {t('查看所属专辑')}
                </Text>
              </ScalePressable>
            ) : null}

            {Platform.OS === 'android' ? (
              <ScalePressable
                onPress={() => {
                  hapticSelection();
                  const tr = displayActionTrack;
                  setActionTrack(null);
                  void handleCacheTrack(tr);
                }}
                pressedScale={0.98}
                style={styles.sheetActionItem}
              >
                <MaterialCommunityIcons
                  name={
                    actionCached
                      ? 'check-circle-outline'
                      : actionCaching
                        ? 'progress-download'
                        : 'cloud-download-outline'
                  }
                  size={21}
                  color={actionCached ? palette.success : palette.tint}
                />
                <Text style={[styles.sheetActionLabel, { color: palette.label }]}>
                  {actionCached
                    ? t('已离线缓存 · 点按移除')
                    : actionCaching
                      ? t('正在缓存这首歌…')
                      : t('离线缓存这首歌')}
                </Text>
              </ScalePressable>
            ) : null}

            <ScalePressable
              onPress={() => {
                hapticSelection();
                const tr = displayActionTrack;
                setActionTrack(null);
                handleToggleFav(tr);
              }}
              pressedScale={0.98}
              style={styles.sheetActionItem}
            >
              <MaterialCommunityIcons
                name={actionFav ? 'heart' : 'heart-outline'}
                size={21}
                color={actionFav ? palette.danger : palette.label}
              />
              <Text style={[styles.sheetActionLabel, { color: palette.label }]}>
                {actionFav ? t('取消收藏') : t('收藏')}
              </Text>
            </ScalePressable>
          </>
        ) : null}
      </AppleBottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  floatingHeader: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 20,
  },
  searchBar: {
    marginHorizontal: 16,
    marginBottom: 8,
  },
  tabsBarWrap: {
    paddingHorizontal: 16,
    marginBottom: 6,
  },
  status: { fontSize: 12, fontWeight: '700' },
  statusInfo: { paddingVertical: 6, alignItems: 'center' },
  listContent: { paddingHorizontal: 14, paddingTop: 4, paddingBottom: 16 },
  listStage: { flex: 1 },
  emptyWrap: { flex: 1, alignItems: 'stretch' },
  skeletonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    gap: 12,
    height: TRACK_ROW_HEIGHT,
  },
  toolbarRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
    paddingHorizontal: 2,
    gap: 8,
  },
  toolbarRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  playAllPill: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    gap: 6,
    paddingHorizontal: 14,
    height: 36,
    borderRadius: 18,
    borderCurve: 'continuous',
  },
  playAllText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  shufflePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    height: 34,
    borderRadius: 17,
    borderCurve: 'continuous',
  },
  shuffleText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  trackRow: {
    height: TRACK_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    gap: 10,
  },
  trackNumBox: {
    width: 32,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  trackNumText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  rowCoverWrap: {
    width: 50,
    height: 50,
    borderRadius: 10,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  rowActiveOverlay: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 10,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(0,0,0,0.44)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowTextCol: {
    flex: 1,
    minWidth: 0,
  },
  rowTitle: {
    fontSize: 15,
    fontFamily: fontFamily.system,
    lineHeight: 20,
  },
  rowSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
  },
  rowCachedIcon: {
    flexShrink: 0,
  },
  rowSub: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    lineHeight: 16,
    flexShrink: 1,
  },
  rowRightCol: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rowDur: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
    marginRight: 4,
  },
  rowIconBtn: {
    width: 32,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  albumColumnWrap: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  albumItem: {
    paddingBottom: 2,
  },
  albumTitle: {
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    lineHeight: 19,
    marginTop: 7,
  },
  albumSub: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    marginTop: 2,
  },
  albumHeroBox: {
    borderRadius: 20,
    borderCurve: 'continuous',
    overflow: 'hidden',
    padding: 14,
    marginBottom: 12,
  },
  albumHeroInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  albumHeroInfo: {
    flex: 1,
    minWidth: 0,
  },
  albumHeroTitle: {
    fontSize: 18,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    lineHeight: 23,
  },
  albumHeroMeta: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    marginTop: 4,
  },
  albumHeroBtns: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
  },
  albumHeroPrimaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 14,
    height: 34,
    borderRadius: 17,
    borderCurve: 'continuous',
  },
  albumHeroPrimaryText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  albumHeroSubBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    height: 34,
    borderRadius: 17,
    borderCurve: 'continuous',
  },
  albumHeroSubText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  actionSheet: {
    paddingHorizontal: 18,
    paddingTop: 2,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingBottom: 14,
    marginBottom: 6,
  },
  sheetHeaderMeta: { flex: 1, minWidth: 0 },
  sheetTitle: {
    fontSize: 16,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  sheetSub: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    marginTop: 3,
  },
  sheetActionItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
    paddingHorizontal: 6,
    borderRadius: 12,
    borderCurve: 'continuous',
  },
  sheetActionLabel: {
    fontSize: 15,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
});

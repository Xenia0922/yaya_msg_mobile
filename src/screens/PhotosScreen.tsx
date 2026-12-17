import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { PerfFlatList } from '../components/PerfFlatList';
import { NetworkImage } from '../components/NetworkImage';
import { useMemberStore, useSettingsStore, useUiStore } from '../store';
import { ScalePressable } from '../components/Motion';
import { Skeleton } from '../components/Skeleton';
import { EmptyState, ErrorState } from '../components/StateViews';
import ScreenHeader from '../components/ScreenHeader';
import { Member } from '../types';
import MemberPicker from '../components/MemberPicker';
import ZoomImageModal from '../components/ZoomImageModal';
import { HeaderAction } from '../components/HeaderAction';
import { FilterChips } from '../components/FilterChips';
import { GlassSurface } from '../components/GlassSurface';
import { errorMessage, normalizeUrl, pickText, unwrapList } from '../utils/data';
import pocketApi from '../api/pocket48';
import { enqueueDownload } from '../services/downloads';
import { usePalette, radii, fontFamily } from '../theme';
import { useI18n } from '../i18n';
import { shareRemoteImage } from '../services/shareImage';
import {
  fetchFollowedIdsShared,
  hydrateFollowedIdsShared,
  peekFollowedIdsShared,
  subscribeFollowedIds,
} from '../services/pocketSharedData';
import { useDockInset } from '../hooks/useDockInset';
import { AVATAR_THUMB_WIDTH } from '../utils/imageThumb';

type PhotoSource = 'nft' | 'archive';
type PhotoFilter = 'all' | PhotoSource;

interface PhotoEntry {
  key: string;
  url: string;
  source: PhotoSource;
  title: string;
}

const PAGE_SIZE = 20;
const GRID_COLUMNS = 3;
const GRID_GAP = 6;
const GRID_H_PAD = 12;

function normalizeImageUrl(value: any): string {
  const direct = normalizeUrl(value);
  if (!direct) return '';
  if (/^https?:\/\//i.test(direct)) return direct.replace(/^http:\/\//i, 'https://');
  if (/^(backstage|mediasource|202\d|20\d{6})\//i.test(direct))
    return `https://source.48.cn/${direct}`;
  return direct;
}

function deepFindImageUrl(value: any, depth = 0): string {
  if (!value || depth > 6) return '';
  if (typeof value === 'string') {
    const direct = normalizeImageUrl(value);
    if (
      /\.(jpe?g|png|webp|gif)(\?|$)/i.test(direct) ||
      direct.includes('source.48.cn') ||
      direct.includes('/image') ||
      direct.includes('backstage')
    ) {
      return direct;
    }
    return '';
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = deepFindImageUrl(item, depth + 1);
      if (found) return found;
    }
    return '';
  }
  if (typeof value === 'object') {
    const direct = normalizeImageUrl(
      pickText(value, [
        'url',
        'imageUrl',
        'imgUrl',
        'image',
        'cover',
        'coverUrl',
        'picUrl',
        'picPath',
        'photoUrl',
        'resourceUrl',
        'filePath',
        'path',
        'sourcePath',
        'originUrl',
        'thumbnail',
        'thumb',
        'smallUrl',
        'bigUrl',
        'nftImg',
        'nftImage',
        'nftPic',
        'cardImg',
        'cardImage',
        'coverImage',
        'imagePath',
        'picturePath',
        'fullPhoto1',
        'fullPhoto2',
        'fullPhoto3',
        'fullPhoto4',
        'starInfo.fullPhoto1',
        'starInfo.fullPhoto2',
        'starInfo.fullPhoto3',
        'starInfo.fullPhoto4',
      ]),
    );
    if (direct) return direct;
    for (const item of Object.values(value)) {
      const found = deepFindImageUrl(item, depth + 1);
      if (found) return found;
    }
  }
  return '';
}

function unwrapPhotoList(photoRes: any): any[] {
  return unwrapList(photoRes, [
    'content.nftList',
    'content.photoList',
    'content.imageList',
    'content.list',
    'content.data.nftList',
    'content.data.photoList',
    'content.data.imageList',
    'content.data.list',
    'data.nftList',
    'data.photoList',
    'data.imageList',
    'data.list',
    'nftList',
    'photoList',
    'imageList',
    'list',
  ]);
}

interface PhotoGridCellProps {
  item: PhotoEntry;
  index: number;
  cellSize: number;
  fillBg: string;
  fallbackIconColor: string;
  downloadLabel: string;
  selectMode: boolean;
  selected: boolean;
  tintColor: string;
  onTintColor: string;
  onPreview: (index: number) => void;
  onDownload: (url: string) => void;
  onToggleSelect: (key: string) => void;
  onEnterSelect: (key: string) => void;
}

const PhotoGridCell = React.memo(function PhotoGridCell({
  item,
  index,
  cellSize,
  fillBg,
  fallbackIconColor,
  downloadLabel,
  selectMode,
  selected,
  tintColor,
  onTintColor,
  onPreview,
  onDownload,
  onToggleSelect,
  onEnterSelect,
}: PhotoGridCellProps) {
  const handlePress = useCallback(() => {
    if (selectMode) {
      onToggleSelect(item.key);
    } else {
      onPreview(index);
    }
  }, [index, item.key, onPreview, onToggleSelect, selectMode]);
  const handleLongPress = useCallback(() => {
    if (selectMode) {
      onToggleSelect(item.key);
    } else {
      onEnterSelect(item.key);
    }
  }, [item.key, onEnterSelect, onToggleSelect, selectMode]);
  const handleDownload = useCallback(() => {
    if (item.url) onDownload(item.url);
  }, [item.url, onDownload]);

  return (
    <View style={[styles.gridCell, { width: cellSize, height: cellSize }]}>
      <ScalePressable
        style={[
          styles.photoCell,
          selected ? [styles.photoCellSelected, { borderColor: tintColor }] : null,
        ]}
        activeOpacity={0.9}
        pressedScale={0.96}
        onPress={handlePress}
        onLongPress={handleLongPress}
        accessibilityRole="imagebutton"
        accessibilityLabel={item.title}
      >
        {item.url ? (
          <NetworkImage
            source={{ uri: item.url }}
            style={[styles.photo, { backgroundColor: fillBg }]}
            resizeMode="cover"
            thumbnail={400}
          />
        ) : (
          <View style={[styles.photo, styles.photoFallback, { backgroundColor: fillBg }]}>
            <MaterialCommunityIcons name="image-off-outline" size={20} color={fallbackIconColor} />
          </View>
        )}
        {selectMode ? (
          <View
            pointerEvents="none"
            style={[
              styles.selectCheck,
              {
                backgroundColor: selected ? tintColor : 'rgba(0,0,0,0.42)',
                borderColor: selected ? tintColor : 'rgba(255,255,255,0.82)',
              },
            ]}
          >
            {selected ? (
              <MaterialCommunityIcons name="check" size={13} color={onTintColor} />
            ) : null}
          </View>
        ) : null}
      </ScalePressable>
      {!selectMode && item.url ? (
        <ScalePressable
          style={styles.cellDownloadBtn}
          pressedScale={0.88}
          hitSlop={8}
          onPress={handleDownload}
          accessibilityRole="button"
          accessibilityLabel={downloadLabel}
        >
          <MaterialCommunityIcons name="download-outline" size={14} color="#FFFFFF" />
        </ScalePressable>
      ) : null}
    </View>
  );
});

const SKELETON_ROWS = [0, 1, 2, 3];
const SKELETON_COLS = [0, 1, 2];

export default function PhotosScreen() {
  const palette = usePalette();
  const { t } = useI18n();
  const { width: winW } = useWindowDimensions();
  const bottomInset = useDockInset(24, false, 'PhotosScreen');
  const showToast = useUiStore((state) => state.showToast);
  const p48Token = useSettingsStore((state) => state.settings.p48Token);
  const members = useMemberStore((state) => state.members);

  const [selectedMember, setSelectedMember] = useState<Member | null>(null);
  const [photos, setPhotos] = useState<PhotoEntry[]>([]);
  const [filter, setFilter] = useState<PhotoFilter>('all');
  const [previewIndex, setPreviewIndex] = useState(-1);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [followedIds, setFollowedIds] = useState<string[]>(() =>
    Array.from(peekFollowedIdsShared(p48Token)),
  );
  const [selectMode, setSelectMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [batchSaving, setBatchSaving] = useState(false);

  const runIdRef = useRef(0);
  const pageRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const photosRef = useRef<PhotoEntry[]>([]);
  photosRef.current = photos;
  const selectedMemberRef = useRef<Member | null>(null);
  selectedMemberRef.current = selectedMember;

  useEffect(() => {
    const tk = String(p48Token || '').trim();
    if (!tk) {
      setFollowedIds([]);
      return;
    }
    let alive = true;
    setFollowedIds(Array.from(peekFollowedIdsShared(tk)));
    const unsub = subscribeFollowedIds((ids, targetTk) => {
      if (!alive || targetTk !== tk) return;
      setFollowedIds(Array.from(ids).map(String));
    });
    hydrateFollowedIdsShared(tk)
      .then((res) => {
        if (!alive) return;
        const next = Array.from(res.ids).map(String);
        setFollowedIds(next);
        if (next.length === 0) {
          void fetchFollowedIdsShared(tk)
            .then((fresh) => {
              if (!alive) return;
              setFollowedIds(Array.from(fresh).map(String));
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
      unsub();
    };
  }, [p48Token]);

  const followedMembers = useMemo(() => {
    if (!followedIds.length || !members.length) return [];
    const byId = new Map<string, Member>();
    for (const m of members) {
      for (const rawId of [m.id, m.userId, m.memberId, m.account]) {
        const key = String(rawId || '').trim();
        if (key && !byId.has(key)) byId.set(key, m);
      }
    }
    const seen = new Set<string>();
    const list: Member[] = [];
    for (const fid of followedIds) {
      const hit = byId.get(String(fid).trim());
      if (!hit || !hit.id || seen.has(hit.id)) continue;
      seen.add(hit.id);
      list.push(hit);
    }
    return list;
  }, [followedIds, members]);

  const cellSize = useMemo(
    () =>
      Math.max(
        88,
        Math.floor((winW - GRID_H_PAD * 2 - GRID_GAP * (GRID_COLUMNS - 1)) / GRID_COLUMNS),
      ),
    [winW],
  );

  const loadPhotos = useCallback(
    async (member: Member, isRefresh = false) => {
      const runId = ++runIdRef.current;
      const isSameMember = selectedMemberRef.current?.id === member.id;
      setSelectedMember(member);
      setLoading(true);
      setLoadingMore(false);
      loadingMoreRef.current = false;
      setLoadError('');
      pageRef.current = 0;
      if (!isSameMember && !isRefresh) {
        setPhotos([]);
        setFilter('all');
        setHasMore(false);
        setSelectMode(false);
        setSelectedKeys([]);
      }

      try {
        const [photoSettled, archiveSettled] = await Promise.allSettled([
          pocketApi.getMemberPhotos(member.id, 0, PAGE_SIZE),
          pocketApi.getStarArchives(Number(member.id)),
        ]);

        if (runId !== runIdRef.current) return;
        if (photoSettled.status === 'rejected' && archiveSettled.status === 'rejected') {
          throw photoSettled.reason || archiveSettled.reason;
        }
        const photoRes = photoSettled.status === 'fulfilled' ? photoSettled.value : null;
        const archiveRes = archiveSettled.status === 'fulfilled' ? archiveSettled.value : null;
        const nftList = unwrapPhotoList(photoRes);
        const starInfo =
          archiveRes?.content?.starInfo ||
          archiveRes?.content ||
          archiveRes?.data?.starInfo ||
          archiveRes?.data ||
          {};

        const seen = new Set<string>();
        const merged: PhotoEntry[] = [];

        nftList.forEach((item: any, idx: number) => {
          const url = deepFindImageUrl(item);
          if (!url || seen.has(url)) return;
          seen.add(url);
          const rawId = item?.id || item?.nftId || idx;
          merged.push({
            key: `nft-${String(rawId)}-${url.slice(-16)}`,
            url,
            source: 'nft',
            title: String(item?.name || item?.title || t('成员照片')),
          });
        });

        ['fullPhoto1', 'fullPhoto2', 'fullPhoto3', 'fullPhoto4', 'avatar', 'starAvatar'].forEach(
          (field, idx) => {
            const url = deepFindImageUrl(starInfo?.[field]);
            if (!url || seen.has(url)) return;
            seen.add(url);
            merged.push({
              key: `archive-${field}-${idx}`,
              url,
              source: 'archive',
              title: t('成员照片'),
            });
          },
        );

        if (
          isRefresh &&
          photosRef.current.length > 0 &&
          merged.length === 0 &&
          (photoSettled.status === 'rejected' || archiveSettled.status === 'rejected')
        ) {
          throw (
            (photoSettled.status === 'rejected' && photoSettled.reason) ||
            (archiveSettled.status === 'rejected' && archiveSettled.reason)
          );
        }

        setPhotos(merged);
        setHasMore(nftList.length >= PAGE_SIZE);
      } catch (error) {
        if (runId !== runIdRef.current) return;
        const msg = errorMessage(error);
        setLoadError(msg);
        if (isRefresh && photosRef.current.length > 0) {
          useUiStore.getState().showToast(t('加载失败：{msg}', { msg }));
        }
        if (!isSameMember && !isRefresh) setPhotos([]);
      } finally {
        if (runId === runIdRef.current) setLoading(false);
      }
    },
    [t],
  );

  const loadMorePhotos = useCallback(async () => {
    const member = selectedMemberRef.current;
    if (!member || loading || loadingMoreRef.current || !hasMore || filter === 'archive') return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    const runId = runIdRef.current;
    const nextPage = pageRef.current + 1;

    try {
      const photoRes = await pocketApi.getMemberPhotos(member.id, nextPage, PAGE_SIZE);
      if (runId !== runIdRef.current) return;
      const nftList = unwrapPhotoList(photoRes);
      if (!nftList.length) {
        setHasMore(false);
        return;
      }
      pageRef.current = nextPage;
      const prev = photosRef.current;
      const seen = new Set(prev.map((entry) => entry.url));
      const appended: PhotoEntry[] = [];
      nftList.forEach((item: any, idx: number) => {
        const url = deepFindImageUrl(item);
        if (!url || seen.has(url)) return;
        seen.add(url);
        const rawId = item?.id || item?.nftId || `${nextPage}-${idx}`;
        appended.push({
          key: `nft-${String(rawId)}-${url.slice(-16)}`,
          url,
          source: 'nft',
          title: String(item?.name || item?.title || t('成员照片')),
        });
      });
      if (appended.length > 0) {
        const next = [...prev, ...appended];
        photosRef.current = next;
        setPhotos(next);
      }
      setHasMore(nftList.length >= PAGE_SIZE && appended.length > 0);
    } catch (error) {
      if (runId === runIdRef.current) {
        showToast(t('加载失败：{msg}', { msg: errorMessage(error) }));
      }
    } finally {
      loadingMoreRef.current = false;
      if (runId === runIdRef.current) setLoadingMore(false);
    }
  }, [filter, hasMore, loading, showToast, t]);

  const downloadPhoto = useCallback(
    async (url: string) => {
      const member = selectedMemberRef.current;
      try {
        await enqueueDownload({
          url,
          type: 'image',
          name: member ? `${member.ownerName}-photo` : 'member-photo',
        });
        showToast(t('已加入下载管理'));
      } catch (error) {
        showToast(t('下载失败：{msg}', { msg: errorMessage(error) }));
      }
    },
    [showToast, t],
  );

  const counts = useMemo(() => {
    let nft = 0;
    let archive = 0;
    for (const p of photos) {
      if (p.source === 'nft') nft += 1;
      else archive += 1;
    }
    return { all: photos.length, nft, archive };
  }, [photos]);

  const visiblePhotos = useMemo(() => {
    if (filter === 'all') return photos;
    return photos.filter((p) => p.source === filter);
  }, [filter, photos]);

  const galleryUrls = useMemo(() => visiblePhotos.map((p) => p.url), [visiblePhotos]);

  const filterItems = useMemo(
    () => [
      { key: 'all', label: `${t('全部')} (${counts.all})` },
      { key: 'nft', label: `${t('个人相册')} (${counts.nft})` },
      { key: 'archive', label: `${t('公式照')} (${counts.archive})` },
    ],
    [counts.all, counts.archive, counts.nft, t],
  );

  const handleSelectMember = useCallback(
    (member: Member) => {
      void loadPhotos(member, false);
    },
    [loadPhotos],
  );

  const handleRefresh = useCallback(() => {
    const member = selectedMemberRef.current;
    if (member) void loadPhotos(member, true);
  }, [loadPhotos]);

  const handlePreview = useCallback((idx: number) => {
    setPreviewIndex(idx);
  }, []);

  const handleClosePreview = useCallback(() => {
    setPreviewIndex(-1);
  }, []);

  const handleFilterSelect = useCallback((key: string) => {
    setFilter(key as PhotoFilter);
    setPreviewIndex(-1);
    setSelectedKeys([]);
  }, []);

  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys]);

  const toggleSelectKey = useCallback((key: string) => {
    setSelectedKeys((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
    );
  }, []);

  const enterSelectWithKey = useCallback((key: string) => {
    setSelectMode(true);
    setSelectedKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
  }, []);

  const exitSelectMode = useCallback(() => {
    setSelectMode(false);
    setSelectedKeys([]);
  }, []);

  const allVisibleSelected = useMemo(
    () => visiblePhotos.length > 0 && visiblePhotos.every((item) => selectedSet.has(item.key)),
    [selectedSet, visiblePhotos],
  );

  const toggleSelectAll = useCallback(() => {
    if (!visiblePhotos.length) return;
    if (allVisibleSelected) {
      setSelectedKeys([]);
    } else {
      setSelectedKeys(visiblePhotos.map((item) => item.key));
    }
  }, [allVisibleSelected, visiblePhotos]);

  const runBatchSave = useCallback(async () => {
    if (batchSaving || !selectedKeys.length) return;
    const picked = visiblePhotos.filter((item) => item.url && selectedSet.has(item.key));
    if (!picked.length) return;
    const seenUrls = new Set<string>();
    const uniqueTargets: PhotoEntry[] = [];
    for (const entry of picked) {
      if (seenUrls.has(entry.url)) continue;
      seenUrls.add(entry.url);
      uniqueTargets.push(entry);
    }
    setBatchSaving(true);
    try {
      const member = selectedMemberRef.current;
      const baseName = member ? `${member.ownerName}-photo` : 'member-photo';
      let saved = 0;
      let failed = 0;
      let cursor = 0;
      const concurrency = Math.min(2, uniqueTargets.length);
      const workers = Array.from({ length: concurrency }, async () => {
        while (cursor < uniqueTargets.length) {
          const idx = cursor++;
          const entry = uniqueTargets[idx];
          try {
            await enqueueDownload({
              url: entry.url,
              type: 'image',
              name: `${baseName}-${idx + 1}`,
            });
            saved += 1;
          } catch {
            failed += 1;
          }
        }
      });
      await Promise.all(workers);

      if (saved > 0) {
        showToast(
          failed > 0
            ? t('已保存 {count} 张（{failed} 张失败）', { count: saved, failed })
            : t('已保存 {count} 张图片', { count: saved }),
        );
      } else if (failed > 0) {
        showToast(t('批量保存失败，请稍后重试'));
      }
      setSelectMode(false);
      setSelectedKeys([]);
    } finally {
      setBatchSaving(false);
    }
  }, [batchSaving, selectedKeys.length, selectedSet, showToast, t, visiblePhotos]);

  const handleModalDownload = useCallback(
    (activeUrl?: string) => {
      const targetUrl = activeUrl || galleryUrls[previewIndex] || '';
      if (!targetUrl) return;
      const member = selectedMemberRef.current;
      return enqueueDownload({
        url: targetUrl,
        type: 'image',
        name: member ? `${member.ownerName}-${Date.now()}.jpg` : `photo-${Date.now()}.jpg`,
      })
        .then(() => showToast(t('下载完成')))
        .catch((err) => {
          showToast(errorMessage(err));
          throw err;
        });
    },
    [galleryUrls, previewIndex, showToast, t],
  );

  const handleModalShare = useCallback(
    (activeUrl?: string) => {
      const targetUrl = activeUrl || galleryUrls[previewIndex] || '';
      if (!targetUrl) return;
      void shareRemoteImage(targetUrl).catch(() => showToast(t('分享失败')));
    },
    [galleryUrls, previewIndex, showToast, t],
  );

  const keyExtractor = useCallback((item: PhotoEntry) => item.key, []);

  // FlatList with numColumns > 1 invokes getItemLayout with the ROW index (not flat item index).
  const getItemLayout = useCallback(
    (_data: ArrayLike<PhotoEntry> | null | undefined, rowIndex: number) => {
      const rowHeight = cellSize + GRID_GAP;
      return { length: rowHeight, offset: rowHeight * rowIndex, index: rowIndex };
    },
    [cellSize],
  );

  const downloadLabel = t('下载');
  const renderPhotoItem = useCallback(
    ({ item, index }: { item: PhotoEntry; index: number }) => (
      <PhotoGridCell
        item={item}
        index={index}
        cellSize={cellSize}
        fillBg={palette.fill3}
        fallbackIconColor={palette.labelTertiary}
        downloadLabel={downloadLabel}
        selectMode={selectMode}
        selected={selectMode && selectedSet.has(item.key)}
        tintColor={palette.tint}
        onTintColor={palette.onTint}
        onPreview={handlePreview}
        onDownload={downloadPhoto}
        onToggleSelect={toggleSelectKey}
        onEnterSelect={enterSelectWithKey}
      />
    ),
    [
      cellSize,
      downloadLabel,
      downloadPhoto,
      enterSelectWithKey,
      handlePreview,
      palette.fill3,
      palette.labelTertiary,
      palette.onTint,
      palette.tint,
      selectMode,
      selectedSet,
      toggleSelectKey,
    ],
  );

  const listFooter = useMemo(() => {
    if (!visiblePhotos.length) return null;
    if (loadingMore) {
      return (
        <View style={styles.footerWrap}>
          <ActivityIndicator size="small" color={palette.tint} />
        </View>
      );
    }
    return (
      <Text style={[styles.footerText, { color: palette.labelTertiary }]}>
        {hasMore && filter !== 'archive' ? t('上滑加载更多') : t('没有更多了')}
      </Text>
    );
  }, [filter, hasMore, loadingMore, palette.labelTertiary, palette.tint, t, visiblePhotos.length]);

  return (
    <View style={styles.container}>
      <ScreenHeader
        title={t('个人相册')}
        right={
          <View style={styles.headerRightRow}>
            {visiblePhotos.length > 0 ? (
              <HeaderAction
                label={selectMode ? t('取消') : t('多选')}
                onPress={() => {
                  if (selectMode) exitSelectMode();
                  else setSelectMode(true);
                }}
                disabled={batchSaving}
              />
            ) : null}
            <HeaderAction
              label={t('刷新')}
              onPress={handleRefresh}
              disabled={!selectedMember || loading || batchSaving}
              loading={loading}
            />
          </View>
        }
      />
      <View style={styles.body}>
        <View style={styles.pickerCard}>
          {followedMembers.length > 0 ? (
            <View style={styles.followedStripWrap}>
              <Text style={[styles.followedStripLabel, { color: palette.labelSecondary }]}>
                {t('我的关注')}
              </Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.followedStripContent}
              >
                {followedMembers.map((m) => {
                  const active = selectedMember?.id === m.id;
                  const shortName = m.ownerName.split('-').pop() || m.ownerName;
                  return (
                    <ScalePressable
                      key={m.id}
                      pressedScale={0.94}
                      onPress={() => handleSelectMember(m)}
                      accessibilityRole="button"
                      accessibilityLabel={m.ownerName}
                      style={styles.followedChip}
                    >
                      <View
                        style={[
                          styles.followedAvatarRing,
                          {
                            backgroundColor: palette.tintSoft,
                            borderColor: active ? palette.tint : palette.hairline,
                            borderWidth: active ? 2 : StyleSheet.hairlineWidth,
                          },
                        ]}
                      >
                        <NetworkImage
                          source={{ uri: m.avatar }}
                          style={styles.avatarImg}
                          resizeMode="cover"
                          thumbnail={AVATAR_THUMB_WIDTH}
                        />
                      </View>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.followedName,
                          {
                            color: active ? palette.tint : palette.labelSecondary,
                            fontWeight: active ? '700' : '500',
                          },
                        ]}
                      >
                        {shortName}
                      </Text>
                    </ScalePressable>
                  );
                })}
              </ScrollView>
            </View>
          ) : null}
          <GlassSurface
            radius={22}
            role="card"
            style={[styles.pickerRow, { borderColor: palette.hairline }]}
          >
            <View style={[styles.avatar, { backgroundColor: palette.tintSoft }]}>
              {selectedMember ? (
                <NetworkImage
                  source={{ uri: selectedMember.avatar }}
                  style={styles.avatarImg}
                  resizeMode="cover"
                  thumbnail={AVATAR_THUMB_WIDTH}
                />
              ) : (
                <MaterialCommunityIcons name="account" size={22} color={palette.tint} />
              )}
            </View>
            <View style={styles.pickerInfo}>
              <Text style={[styles.pickerName, { color: palette.label }]} numberOfLines={1}>
                {selectedMember ? selectedMember.ownerName : t('选择成员查看相册')}
              </Text>
              <Text style={[styles.pickerSub, { color: palette.labelTertiary }]} numberOfLines={1}>
                {selectedMember
                  ? t('加载完成：{count} 张图片', { count: visiblePhotos.length })
                  : t('搜索并选择成员，查看个人照片')}
              </Text>
            </View>
            {selectedMember && counts.all > 0 ? (
              <View style={[styles.countPill, { backgroundColor: palette.tintSoft }]}>
                <Text style={[styles.countPillText, { color: palette.tint }]}>{counts.all}</Text>
              </View>
            ) : null}
          </GlassSurface>

          <View style={styles.pickerBody}>
            <MemberPicker compact selectedMember={selectedMember} onSelect={handleSelectMember} />
          </View>

          {photos.length > 0 && counts.nft > 0 && counts.archive > 0 ? (
            <FilterChips
              items={filterItems}
              value={filter}
              onSelect={handleFilterSelect}
              style={styles.filterBar}
            />
          ) : null}
        </View>

        <ZoomImageModal
          url={previewIndex >= 0 ? galleryUrls[previewIndex] || '' : ''}
          images={galleryUrls}
          initialIndex={Math.max(0, previewIndex)}
          onClose={handleClosePreview}
          onDownload={handleModalDownload}
          onShare={handleModalShare}
        />

        {loading && photos.length === 0 ? (
          <View style={styles.skeletonWrap}>
            {SKELETON_ROWS.map((r) => (
              <View key={r} style={styles.skeletonRow}>
                {SKELETON_COLS.map((c) => (
                  <Skeleton
                    key={`${r}-${c}`}
                    width={cellSize}
                    height={cellSize}
                    radius={radii.md}
                  />
                ))}
              </View>
            ))}
          </View>
        ) : loadError && photos.length === 0 ? (
          <View style={styles.body}>
            <ErrorState title={t('加载失败')} hint={loadError} onAction={handleRefresh} />
          </View>
        ) : visiblePhotos.length === 0 ? (
          <View style={styles.body}>
            <EmptyState
              icon="image-multiple-outline"
              title={selectedMember ? t('暂无图片') : t('选择成员查看相册')}
              hint={
                selectedMember ? t('该成员暂时没有公开照片') : t('搜索并选择成员，查看个人照片')
              }
            />
          </View>
        ) : (
          <PerfFlatList
            data={visiblePhotos}
            numColumns={GRID_COLUMNS}
            keyExtractor={keyExtractor}
            getItemLayout={getItemLayout}
            columnWrapperStyle={styles.columnRow}
            contentContainerStyle={[
              styles.list,
              { paddingBottom: selectMode ? bottomInset + 72 : bottomInset },
            ]}
            renderItem={renderPhotoItem}
            onEndReached={loadMorePhotos}
            onEndReachedThreshold={0.4}
            ListFooterComponent={listFooter}
            initialNumToRender={12}
            maxToRenderPerBatch={12}
            windowSize={7}
            refreshControl={
              <RefreshControl
                refreshing={loading}
                onRefresh={handleRefresh}
                tintColor={palette.tint}
                colors={[palette.tint]}
              />
            }
          />
        )}

        {selectMode && visiblePhotos.length > 0 ? (
          <GlassSurface
            radius={20}
            role="bar"
            frostedOnly
            style={[
              styles.batchBar,
              {
                bottom: Math.max(14, bottomInset - 8),
                borderColor: palette.innerStroke,
              },
            ]}
          >
            <ScalePressable
              pressedScale={0.95}
              disabled={batchSaving}
              onPress={toggleSelectAll}
              style={[styles.batchSelectAllBtn, { backgroundColor: palette.fill2 }]}
            >
              <Text style={[styles.batchSelectAllText, { color: palette.labelSecondary }]}>
                {allVisibleSelected ? t('取消全选') : t('全选')}
              </Text>
            </ScalePressable>
            <ScalePressable
              pressedScale={0.96}
              disabled={batchSaving || selectedKeys.length === 0}
              onPress={() => void runBatchSave()}
              style={[
                styles.batchSaveBtn,
                {
                  backgroundColor: palette.tint,
                  opacity: batchSaving || selectedKeys.length === 0 ? 0.5 : 1,
                },
              ]}
            >
              <MaterialCommunityIcons name="download" size={16} color={palette.onTint} />
              <Text numberOfLines={1} style={[styles.batchSaveText, { color: palette.onTint }]}>
                {batchSaving
                  ? t('保存中…')
                  : t('已选 {count} 张 · 批量保存', { count: selectedKeys.length })}
              </Text>
            </ScalePressable>
          </GlassSurface>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  headerRightRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  body: { flex: 1 },
  pickerCard: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 4 },
  followedStripWrap: { marginBottom: 8 },
  followedStripLabel: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    marginBottom: 6,
  },
  followedStripContent: { flexDirection: 'row', gap: 10, paddingRight: 4 },
  followedChip: { width: 46, alignItems: 'center', gap: 4 },
  followedAvatarRing: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  followedName: {
    fontSize: 10.5,
    fontFamily: fontFamily.system,
    textAlign: 'center',
  },
  pickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radii.lg,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  avatar: {
    width: 46,
    height: 46,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarImg: { width: '100%', height: '100%' },
  pickerInfo: { flex: 1, minWidth: 0, marginLeft: 12, marginRight: 8 },
  pickerName: { fontSize: 15, fontFamily: fontFamily.system, fontWeight: '600', lineHeight: 20 },
  pickerSub: { fontSize: 12, fontFamily: fontFamily.system, lineHeight: 16, marginTop: 2 },
  countPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radii.pill,
    borderCurve: 'continuous',
  },
  countPillText: { fontSize: 12, fontFamily: fontFamily.system, fontWeight: '700', lineHeight: 16 },
  pickerBody: { marginTop: 10 },
  filterBar: { marginTop: 10 },
  list: { paddingHorizontal: GRID_H_PAD, paddingTop: 8 },
  columnRow: { gap: GRID_GAP, marginBottom: GRID_GAP },
  gridCell: { position: 'relative' },
  photoCell: {
    flex: 1,
    borderRadius: radii.md,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  photoCellSelected: { borderWidth: 2.5 },
  selectCheck: {
    position: 'absolute',
    top: 6,
    left: 6,
    width: 20,
    height: 20,
    borderRadius: 10,
    borderCurve: 'continuous',
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  batchBar: {
    position: 'absolute',
    left: 16,
    right: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 20,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  batchSelectAllBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 12,
    borderCurve: 'continuous',
    flexShrink: 0,
  },
  batchSelectAllText: {
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  batchSaveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 14,
    borderCurve: 'continuous',
    flexShrink: 1,
  },
  batchSaveText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    flexShrink: 1,
  },
  photo: { width: '100%', height: '100%' },
  photoFallback: { alignItems: 'center', justifyContent: 'center' },
  cellDownloadBtn: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    width: 28,
    height: 28,
    borderRadius: 14,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(18,20,28,0.56)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerWrap: { paddingVertical: 16, alignItems: 'center' },
  footerText: {
    paddingVertical: 14,
    textAlign: 'center',
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    lineHeight: 16,
  },
  skeletonWrap: { paddingHorizontal: GRID_H_PAD, paddingTop: 8, gap: GRID_GAP },
  skeletonRow: { flexDirection: 'row', gap: GRID_GAP },
});

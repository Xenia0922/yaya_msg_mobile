import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { NetworkImage } from '../components/NetworkImage';
import { PerfFlatList } from '../components/PerfFlatList';
import { useFocusedBackHandler } from '../hooks/useFocusedBackHandler';
import { useDockInset } from '../hooks/useDockInset';
import PlayerScreen, { buildPocketHeaders } from '../player';
import { Member } from '../types';
import MemberPicker from '../components/MemberPicker';
import { SearchBar } from '../components/SearchBar';
import { useSettingsStore, useUiStore } from '../store';
import { ScalePressable } from '../components/Motion';
import ScreenHeader from '../components/ScreenHeader';
import { HeaderAction } from '../components/HeaderAction';
import { Skeleton } from '../components/Skeleton';
import { EmptyState, ErrorState } from '../components/StateViews';
import { GlassSurface } from '../components/GlassSurface';
import pocketApi from '../api/pocket48';
import { translate, useI18n } from '../i18n';
import {
  enqueueDownload,
  findDownloadByUrl,
  resolvePlayableUri,
  resumeDownloadItem,
} from '../services/downloads';
import { buildReplayDownloadName } from '../utils/hlsParse';
import { extractReplayDownloadMeta, fetchReplayDanmakuItems } from '../services/replayDanmaku';
import { errorMessage, normalizeUrl, parseMaybeJson, pickText, unwrapList } from '../utils/data';
import { formatTimestamp } from '../utils/format';
import { insertCalendarEvent, isCalendarExportAvailable } from '../native/CalendarExport';
import { buildOpenLiveCalendarPayload } from '../utils/calendarExport';
import { usePalette, fontFamily } from '../theme';
import type { Palette } from '../theme/colors';

interface OpenLiveItem {
  key: string;
  liveId: string;
  pageId: string;
  title: string;
  nickname: string;
  cover: string;
  msgTime: number;
  formattedTime: string;
  searchKey: string;
  raw: any;
}

interface ParticipantRow {
  id: string;
  name: string;
  avatar: string;
  team: string;
}

function parseExtInfo(item: any) {
  const raw = item?.extInfo || item?.ext || item?.body || item?.bodys || item?.msgContent || '';
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  const fixed = String(raw).replace(/:\s*([0-9]{16,})/g, ':"$1"');
  return parseMaybeJson(fixed) || {};
}

function normalizeCover(value: string) {
  const url = String(value || '').trim();
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  return `https://source.48.cn${url.startsWith('/') ? '' : '/'}${url}`;
}

function messageTime(item: any) {
  const time = Number(item?.msgTime || item?.ctime || item?.time || 0);
  return Number.isFinite(time) ? time : 0;
}

function normalizeOpenLiveMessage(item: any, index: number): OpenLiveItem | null {
  const info = parseExtInfo(item);
  const liveId = String(info.liveId || info.live_id || info.videoId || '').trim();
  const pageId = String(info.id || info.openLivePageId || liveId || '').trim();
  if (!liveId && !pageId) return null;
  const title = String(info.title || info.liveTitle || item?.title || translate('公演记录'));
  const nickname = String(
    info.user?.nickname || info.nickname || info.memberName || info.ownerName || '',
  );
  const msgTime = messageTime(item);
  const msgId = String(item?.msgidClient || item?.msgId || item?.messageId || item?.id || '');
  const resolvedLiveId = liveId || pageId;
  return {
    key: msgId || `${resolvedLiveId}-${msgTime}-${index}`,
    liveId: resolvedLiveId,
    pageId: pageId || liveId,
    title,
    nickname,
    cover: normalizeCover(String(info.coverUrl || info.coverPath || info.picPath || '')),
    msgTime,
    formattedTime: formatTimestamp(msgTime),
    searchKey: `${title} ${nickname} ${resolvedLiveId}`.toLowerCase(),
    raw: item,
  };
}

function normalizeOpenLiveList(res: any): OpenLiveItem[] {
  const source = res?.content ?? res?.data ?? res;
  const list = Array.isArray(source?.message)
    ? source.message
    : Array.isArray(source?.messageList)
      ? source.messageList
      : unwrapList(res, [
          'content.message',
          'content.messageList',
          'content.list',
          'data.message',
          'data.messageList',
          'message',
          'messageList',
          'list',
        ]);
  return list
    .map((item: any, index: number) => normalizeOpenLiveMessage(item, index))
    .filter(Boolean) as OpenLiveItem[];
}

function nextTimeFrom(res: any) {
  const value = Number(pickText(res, ['content.nextTime', 'data.nextTime', 'nextTime']));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function mergeOpenLive(prev: OpenLiveItem[], next: OpenLiveItem[]) {
  const seen = new Set(prev.map((item) => item.key || item.liveId));
  const merged = [...prev];
  next.forEach((item) => {
    const key = item.key || item.liveId;
    if (!key || seen.has(key)) return;
    seen.add(key);
    merged.push(item);
  });
  return merged;
}

function scoreStream(url: string) {
  const lower = url.toLowerCase();
  if (lower.includes('.mp4')) return 100;
  if (lower.includes('.m3u8')) return 90;
  if (lower.includes('.flv')) return 70;
  if (lower.startsWith('rtmp://')) return 60;
  return 40;
}

function pickPlayableUrl(res: any) {
  const streams = unwrapList(res, [
    'content.playStreams',
    'content.streams',
    'data.playStreams',
    'playStreams',
  ]);
  const highQuality = streams.find((stream: any) => Number(stream?.streamType) === 2);
  const highQualityUrl = normalizeUrl(
    pickText(highQuality, ['streamPath', 'playStreamPath', 'url', 'playUrl']),
  );
  if (highQualityUrl) return highQualityUrl;
  const urls = [
    ...streams.map((item) =>
      normalizeUrl(
        pickText(item, ['streamPath', 'playStreamPath', 'url', 'playUrl', 'flv', 'm3u8']),
      ),
    ),
    normalizeUrl(
      pickText(res, [
        'content.playStreamPath',
        'content.streamPath',
        'content.playUrl',
        'content.url',
        'data.playStreamPath',
        'data.streamPath',
        'data.playUrl',
        'playStreamPath',
        'streamPath',
        'url',
      ]),
    ),
  ].filter(Boolean);
  return Array.from(new Set(urls)).sort((a, b) => scoreStream(b) - scoreStream(a))[0] || '';
}

function shortMemberName(member?: Member | null) {
  return String(member?.ownerName || '').replace(/^(SNH48|GNZ48|BEJ48|CKG48|CGT48)-/, '');
}

interface OpenLiveCardProps {
  item: OpenLiveItem;
  fallbackName: string;
  palette: Palette;
  playLabel: string;
  downloadLabel: string;
  participantsLabel: string;
  calendarLabel: string;
  onPlay: (item: OpenLiveItem) => void;
  onDownload: (item: OpenLiveItem) => void;
  onParticipants: (item: OpenLiveItem) => void;
  onCalendar: (item: OpenLiveItem) => void;
}

const OpenLiveCard = React.memo(function OpenLiveCard({
  item,
  fallbackName,
  palette,
  playLabel,
  downloadLabel,
  participantsLabel,
  calendarLabel,
  onPlay,
  onDownload,
  onParticipants,
  onCalendar,
}: OpenLiveCardProps) {
  const handlePlay = useCallback(() => onPlay(item), [item, onPlay]);
  const handleDownload = useCallback(() => onDownload(item), [item, onDownload]);
  const handleParticipants = useCallback(() => onParticipants(item), [item, onParticipants]);
  const handleCalendar = useCallback(() => onCalendar(item), [item, onCalendar]);

  return (
    <GlassSurface
      radius={22}
      role="card"
      frostedOnly
      style={[
        styles.card,
        {
          borderColor: palette.innerStroke,
        },
      ]}
    >
      <ScalePressable
        activeOpacity={0.86}
        pressedScale={0.985}
        onPress={handlePlay}
        onLongPress={handleDownload}
        style={styles.cardTop}
        accessibilityRole="button"
        accessibilityLabel={`${item.title} ${playLabel}`}
      >
        <View style={styles.coverWrap}>
          {item.cover ? (
            <NetworkImage
              source={{ uri: item.cover }}
              style={[styles.cover, { backgroundColor: palette.fill2 }]}
              resizeMode="cover"
              thumbnail={360}
            />
          ) : (
            <View
              style={[styles.cover, styles.coverPlaceholder, { backgroundColor: palette.tintSoft }]}
            >
              <MaterialCommunityIcons name="play" size={24} color={palette.tint} />
            </View>
          )}
          <View style={styles.coverPlayBadge} pointerEvents="none">
            <MaterialCommunityIcons name="play" size={14} color="#FFFFFF" />
          </View>
        </View>
        <View style={styles.cardBody}>
          <Text style={[styles.cardTitle, { color: palette.label }]} numberOfLines={2}>
            {item.title}
          </Text>
          <View style={styles.metaRow}>
            <Text style={[styles.meta, { color: palette.labelSecondary }]} numberOfLines={1}>
              {item.nickname || fallbackName}
            </Text>
            {item.formattedTime ? (
              <Text style={[styles.time, { color: palette.labelTertiary }]} numberOfLines={1}>
                {item.formattedTime}
              </Text>
            ) : null}
          </View>
        </View>
      </ScalePressable>

      <View style={[styles.actionBar, { borderTopColor: palette.hairline }]}>
        <ScalePressable
          pressedScale={0.95}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel={playLabel}
          onPress={handlePlay}
          style={[styles.actionPill, { backgroundColor: palette.tintSoft }]}
        >
          <MaterialCommunityIcons name="play" size={14} color={palette.tint} />
          <Text style={[styles.actionText, { color: palette.tint }]} numberOfLines={1}>
            {playLabel}
          </Text>
        </ScalePressable>

        <ScalePressable
          pressedScale={0.95}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel={downloadLabel}
          onPress={handleDownload}
          style={[styles.actionPill, { backgroundColor: palette.fill2 }]}
        >
          <MaterialCommunityIcons name="download-outline" size={14} color={palette.label} />
          <Text style={[styles.actionText, { color: palette.label }]} numberOfLines={1}>
            {downloadLabel}
          </Text>
        </ScalePressable>

        <ScalePressable
          pressedScale={0.95}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel={participantsLabel}
          onPress={handleParticipants}
          style={[styles.actionPill, { backgroundColor: palette.fill2 }]}
        >
          <MaterialCommunityIcons name="account-group-outline" size={14} color={palette.label} />
          <Text style={[styles.actionText, { color: palette.label }]} numberOfLines={1}>
            {participantsLabel}
          </Text>
        </ScalePressable>

        {item.msgTime > 0 && isCalendarExportAvailable ? (
          <ScalePressable
            pressedScale={0.95}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel={calendarLabel}
            onPress={handleCalendar}
            style={[styles.iconActionPill, { backgroundColor: palette.fill2 }]}
          >
            <MaterialCommunityIcons name="calendar-plus" size={15} color={palette.labelSecondary} />
          </ScalePressable>
        ) : null}
      </View>
    </GlassSurface>
  );
});

const ParticipantListRow = React.memo(function ParticipantListRow({
  entry,
  palette,
}: {
  entry: ParticipantRow;
  palette: Palette;
}) {
  return (
    <View style={styles.participantRow}>
      {entry.avatar ? (
        <NetworkImage
          source={{ uri: entry.avatar }}
          style={styles.participantAvatar}
          thumbnail={64}
        />
      ) : (
        <View style={[styles.participantAvatar, { backgroundColor: palette.fill2 }]} />
      )}
      <Text style={[styles.participantName, { color: palette.label }]} numberOfLines={1}>
        {entry.name}
      </Text>
      {entry.team ? (
        <Text style={[styles.participantTeam, { color: palette.labelSecondary }]} numberOfLines={1}>
          {entry.team}
        </Text>
      ) : null}
    </View>
  );
});

const SKELETON_INDICES = [0, 1, 2, 3];

export default function OpenLiveScreen() {
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const listBottomInset = useDockInset(24, false, 'OpenLiveScreen');
  const { t } = useI18n();
  const showToast = useUiStore((state) => state.showToast);
  const token = useSettingsStore((state) => state.settings.p48Token);

  const [member, setMember] = useState<Member | null>(null);
  const [items, setItems] = useState<OpenLiveItem[]>([]);
  const [query, setQuery] = useState('');
  const [nextTime, setNextTime] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [status, setStatus] = useState('');
  const [listError, setListError] = useState('');
  const [playing, setPlaying] = useState<{ url: string; title: string } | null>(null);
  const [participants, setParticipants] = useState<{
    title: string;
    loading: boolean;
    error: string;
    rows: ParticipantRow[];
  } | null>(null);

  const playingRef = useRef(playing);
  playingRef.current = playing;
  const memberRef = useRef(member);
  memberRef.current = member;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const nextTimeRef = useRef(nextTime);
  nextTimeRef.current = nextTime;
  const showRequestRef = useRef(0);
  const playRequestRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const participantRequest = useRef(0);

  useFocusedBackHandler(() => {
    if (!playingRef.current) return false;
    setPlaying(null);
    return true;
  });

  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase();
    if (!text) return items;
    return items.filter((item) => item.searchKey.includes(text));
  }, [items, query]);

  const loadMemberShows = useCallback(
    async (nextMember: Member, append = false) => {
      if (append) {
        if (loadingMoreRef.current) return;
        loadingMoreRef.current = true;
        setLoadingMore(true);
      } else {
        const isSwitching = memberRef.current?.id !== nextMember.id;
        showRequestRef.current += 1;
        loadingMoreRef.current = false;
        setLoadingMore(false);
        setLoading(true);
        setMember(nextMember);
        if (isSwitching) {
          setItems([]);
          setQuery('');
          setNextTime(0);
          setHasMore(false);
          participantRequest.current += 1;
          setParticipants(null);
        }
        setStatus('');
        setListError('');
      }

      const reqId = showRequestRef.current;
      try {
        const cursor = append ? nextTimeRef.current : 0;
        const res = await pocketApi.getOpenLive({ memberId: nextMember.id, nextTime: cursor });
        if (reqId !== showRequestRef.current) return;
        const nextItems = normalizeOpenLiveList(res);
        const nextCursor = nextTimeFrom(res);
        const merged = append ? mergeOpenLive(itemsRef.current, nextItems) : nextItems;
        setItems(merged);
        setNextTime(nextCursor);
        setHasMore(nextItems.length > 0 && !!nextCursor && nextCursor !== cursor);
        const text = merged.length
          ? t('共 {count} 场', { count: merged.length })
          : t('未找到相关记录');
        setStatus(text);
        if (!append) showToast(text);
      } catch (error) {
        if (reqId !== showRequestRef.current) return;
        const errText = errorMessage(error);
        const text = t('加载失败：{error}', { error: errText });
        if (!append) setListError(errText);
        setStatus(text);
        showToast(text);
      } finally {
        if (append) {
          loadingMoreRef.current = false;
          if (reqId === showRequestRef.current) setLoadingMore(false);
        } else if (reqId === showRequestRef.current) {
          setLoading(false);
        }
      }
    },
    [showToast, t],
  );

  const loadMore = useCallback(() => {
    const curMember = memberRef.current;
    if (!curMember || loading || loadingMoreRef.current || !hasMore || !nextTimeRef.current) return;
    if (query.trim()) return;
    void loadMemberShows(curMember, true);
  }, [hasMore, loadMemberShows, loading, query]);

  const handleRefresh = useCallback(() => {
    const curMember = memberRef.current;
    if (curMember) void loadMemberShows(curMember, false);
  }, [loadMemberShows]);

  const handleSelectMember = useCallback(
    (next: Member) => {
      void loadMemberShows(next, false);
    },
    [loadMemberShows],
  );

  const resolveStream = useCallback(
    async (item: OpenLiveItem): Promise<{ url: string; detail: any }> => {
      const detail = await pocketApi.getOpenLiveOne(item.liveId);
      const url = pickPlayableUrl(detail);
      if (!url) throw new Error(t('没有解析到播放地址'));
      return { url, detail };
    },
    [t],
  );

  const playItem = useCallback(
    async (item: OpenLiveItem) => {
      const reqId = ++playRequestRef.current;
      setStatus(t('正在解析播放地址...'));
      try {
        const { url } = await resolveStream(item);
        if (reqId !== playRequestRef.current) return;
        setPlaying({ url, title: item.title });
        setStatus(t('播放地址已就绪'));
      } catch (error) {
        if (reqId !== playRequestRef.current) return;
        const text = t('播放失败：{error}', { error: errorMessage(error) });
        setStatus(text);
        showToast(text);
      }
    },
    [resolveStream, showToast, t],
  );

  const downloadItem = useCallback(
    async (item: OpenLiveItem) => {
      const curMember = memberRef.current;
      try {
        const { url, detail } = await resolveStream(item);
        const existing = await findDownloadByUrl(url).catch(() => null);
        if (existing?.status === 'downloading' || existing?.status === 'queued') {
          showToast(t('该录播正在下载中，可在下载管理查看进度'));
          return;
        }
        if (existing?.status === 'paused') {
          const rawDetail = detail?.content || detail?.data || detail || {};
          const replayMeta = extractReplayDownloadMeta({
            ...item,
            ...rawDetail,
            cover: rawDetail?.coverPath || rawDetail?.liveCover || item.cover,
            nickname: item.nickname || shortMemberName(curMember),
            startTime: rawDetail?.startTime || item.msgTime,
          });
          showToast(t('已继续后台下载，可在「下载管理」查看进度'));
          resumeDownloadItem(existing.id, {
            resolveDanmaku: () =>
              fetchReplayDanmakuItems({
                liveId: replayMeta.liveId || item.liveId,
                lrcUrl: replayMeta.danmakuUrl,
              }),
          })
            .then((doneItem) => {
              if (doneItem?.status === 'done') {
                showToast(t('录播下载完成：{name}', { name: item.title }));
              }
            })
            .catch((err) => {
              showToast(t('下载失败：{error}', { error: errorMessage(err) }));
            });
          return;
        }
        if (existing?.status === 'done') {
          const playable = await resolvePlayableUri(url).catch(() => null);
          if (playable) {
            showToast(t('该录播已下载，可在下载管理查看'));
            return;
          }
        }
        const rawDetail = detail?.content || detail?.data || detail || {};
        const replayMeta = extractReplayDownloadMeta({
          ...item,
          ...rawDetail,
          cover: rawDetail?.coverPath || rawDetail?.liveCover || item.cover,
          nickname: item.nickname || shortMemberName(curMember),
          startTime: rawDetail?.startTime || item.msgTime,
        });
        const name = buildReplayDownloadName({
          title: item.title,
          nickname: replayMeta.nickname,
          startTime: replayMeta.startTime,
        });
        showToast(t('已开始后台下载，可在「下载管理」查看进度'));
        enqueueDownload({
          url,
          type: 'replay',
          name,
          replayMeta,
          resolveDanmaku: () =>
            fetchReplayDanmakuItems({
              liveId: replayMeta.liveId || item.liveId,
              lrcUrl: replayMeta.danmakuUrl,
            }),
        })
          .then((doneItem) => {
            if (doneItem?.status === 'done') {
              showToast(t('录播下载完成：{name}', { name: item.title }));
            }
          })
          .catch((err) => {
            showToast(t('下载失败：{error}', { error: errorMessage(err) }));
          });
      } catch (error) {
        showToast(t('下载失败：{error}', { error: errorMessage(error) }));
      }
    },
    [resolveStream, showToast, t],
  );

  const showParticipants = useCallback(
    async (item: OpenLiveItem) => {
      const request = ++participantRequest.current;
      setParticipants({ title: item.title, loading: true, error: '', rows: [] });
      if (!token) {
        setParticipants({
          title: item.title,
          loading: false,
          error: t('登录后可查看参与成员'),
          rows: [],
        });
        return;
      }
      try {
        const res = await pocketApi.getOpenLiveMemberRank(item.liveId);
        if (participantRequest.current !== request) return;
        const rows: ParticipantRow[] = (Array.isArray(res?.content) ? res.content : [])
          .map((entry: any) => ({
            id: String(entry?.user?.userId || ''),
            name: String(entry?.user?.userName || entry?.user?.nickName || '').trim(),
            avatar: normalizeUrl(String(entry?.user?.userAvatar || '')),
            team: String(entry?.userTeam?.teamName || ''),
          }))
          .filter((entry: ParticipantRow) => entry.name && /^[1-9]\d{0,31}$/.test(entry.id));
        setParticipants({ title: item.title, loading: false, error: '', rows });
      } catch (error) {
        if (participantRequest.current === request) {
          setParticipants({
            title: item.title,
            loading: false,
            error: errorMessage(error),
            rows: [],
          });
        }
      }
    },
    [t, token],
  );

  const handleAddCalendar = useCallback(
    (item: OpenLiveItem) => {
      const payload = buildOpenLiveCalendarPayload(item);
      if (!payload) return;
      void insertCalendarEvent(payload).catch((err) =>
        useUiStore.getState().showToast(t('打开日历失败：{msg}', { msg: errorMessage(err) })),
      );
    },
    [t],
  );

  const closeParticipants = useCallback(() => {
    participantRequest.current += 1;
    setParticipants(null);
  }, []);

  const clearQuery = useCallback(() => setQuery(''), []);

  const fallbackMemberName = useMemo(() => shortMemberName(member) || t('成员'), [member, t]);
  const playLabel = t('播放');
  const downloadLabel = t('下载');
  const participantsLabel = t('参与成员');
  const calendarLabel = t('加入日历');

  const keyExtractor = useCallback((item: OpenLiveItem) => item.key, []);
  const participantKeyExtractor = useCallback((entry: ParticipantRow) => entry.id, []);

  const renderItem = useCallback(
    ({ item }: { item: OpenLiveItem }) => (
      <OpenLiveCard
        item={item}
        fallbackName={fallbackMemberName}
        palette={palette}
        playLabel={playLabel}
        downloadLabel={downloadLabel}
        participantsLabel={participantsLabel}
        calendarLabel={calendarLabel}
        onPlay={playItem}
        onDownload={downloadItem}
        onParticipants={showParticipants}
        onCalendar={handleAddCalendar}
      />
    ),
    [
      calendarLabel,
      downloadItem,
      downloadLabel,
      fallbackMemberName,
      handleAddCalendar,
      palette,
      participantsLabel,
      playItem,
      playLabel,
      showParticipants,
    ],
  );

  const renderParticipantItem = useCallback(
    ({ item }: { item: ParticipantRow }) => <ParticipantListRow entry={item} palette={palette} />,
    [palette],
  );

  const listEmpty = useMemo(() => {
    if (loading) {
      return (
        <View style={styles.skeletonWrap}>
          {SKELETON_INDICES.map((i) => (
            <GlassSurface
              radius={22}
              role="card"
              key={i}
              style={[styles.skeletonCard, { borderColor: palette.hairline }]}
            >
              <View style={styles.cardTop}>
                <Skeleton width={56} height={56} radius={14} />
                <View style={styles.skeletonBody}>
                  <Skeleton width="76%" height={14} />
                  <Skeleton width="48%" height={11} style={styles.skeletonLine} />
                </View>
              </View>
              <View style={[styles.skeletonActions, { borderTopColor: palette.hairline }]}>
                <Skeleton width={64} height={28} radius={14} />
                <Skeleton width={64} height={28} radius={14} />
                <Skeleton width={82} height={28} radius={14} />
              </View>
            </GlassSurface>
          ))}
        </View>
      );
    }
    if (listError) {
      return <ErrorState title={t('加载失败')} hint={listError} onAction={handleRefresh} />;
    }
    if (query.trim() && items.length > 0) {
      return (
        <EmptyState
          icon="magnify-remove-outline"
          title={t('未找到相关记录')}
          actionLabel={t('清除筛选')}
          onAction={clearQuery}
        />
      );
    }
    return (
      <EmptyState
        icon="playlist-play"
        title={member ? t('暂无公演记录') : t('请搜索选择成员查看公演记录')}
      />
    );
  }, [
    clearQuery,
    handleRefresh,
    items.length,
    listError,
    loading,
    member,
    palette.hairline,
    query,
    t,
  ]);

  const listFooter = useMemo(() => {
    if (!filtered.length) return null;
    if (loadingMore) {
      return (
        <View style={styles.footerLoading}>
          <ActivityIndicator size="small" color={palette.tint} />
        </View>
      );
    }
    if (query.trim()) return null;
    return (
      <Text style={[styles.footerText, { color: palette.labelTertiary }]}>
        {hasMore ? t('上滑加载更多') : t('没有更多了')}
      </Text>
    );
  }, [filtered.length, hasMore, loadingMore, palette.labelTertiary, palette.tint, query, t]);

  if (playing) {
    return (
      <View style={styles.playerPage}>
        <PlayerScreen
          source={{ kind: 'vod', url: playing.url, headers: buildPocketHeaders() }}
          meta={{ title: playing.title }}
          features={{ kernelSwitch: true, rate: true }}
          onClose={() => setPlaying(null)}
          persistent
        >
          <TouchableOpacity
            activeOpacity={0.7}
            style={[styles.externalBtn, { backgroundColor: palette.tint }]}
            onPress={() => Linking.openURL(String(playing.url || '')).catch(() => {})}
          >
            <Text style={[styles.externalText, { color: palette.onTint }]}>{t('外部打开')}</Text>
          </TouchableOpacity>
        </PlayerScreen>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <ScreenHeader
        title={t('公演记录')}
        right={
          <HeaderAction
            label={t('刷新')}
            disabled={!member || loading}
            loading={loading}
            onPress={handleRefresh}
          />
        }
      />

      <View style={styles.body}>
        <View style={styles.controls}>
          <MemberPicker
            compact
            selectedMember={member}
            onSelect={handleSelectMember}
            placeholder={t('搜索成员并打开公演记录...')}
          />

          {items.length > 0 || query.trim() ? (
            <SearchBar
              value={query}
              onChangeText={setQuery}
              placeholder={t('筛选标题、成员、liveId...')}
            />
          ) : null}
          {member && status && !(loading && !items.length) ? (
            <Text style={[styles.status, { color: palette.labelSecondary }]}>{status}</Text>
          ) : null}
        </View>

        <PerfFlatList
          data={filtered}
          keyExtractor={keyExtractor}
          contentContainerStyle={[styles.list, { paddingBottom: listBottomInset }]}
          initialNumToRender={10}
          maxToRenderPerBatch={10}
          windowSize={7}
          onEndReached={loadMore}
          onEndReachedThreshold={0.35}
          ListEmptyComponent={listEmpty}
          ListFooterComponent={listFooter}
          renderItem={renderItem}
          refreshControl={
            <RefreshControl
              refreshing={loading && items.length > 0}
              onRefresh={handleRefresh}
              tintColor={palette.tint}
              colors={[palette.tint]}
            />
          }
        />
      </View>

      <Modal
        visible={!!participants}
        transparent
        animationType="fade"
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={closeParticipants}
      >
        <View
          style={[
            styles.modalBackdrop,
            {
              backgroundColor: palette.name === 'dark' ? 'rgba(0,0,0,0.56)' : 'rgba(12,14,22,0.40)',
            },
          ]}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={closeParticipants} />
          <View
            style={[
              styles.participantsSheet,
              {
                backgroundColor: palette.surfaceGlassStrong,
                paddingBottom: Math.max(18, insets.bottom + 12),
              },
            ]}
          >
            <View style={[styles.sheetGrabber, { backgroundColor: palette.fill3 }]} />
            <View style={styles.participantsHeader}>
              <Text style={[styles.cardTitle, { color: palette.label, flex: 1 }]} numberOfLines={1}>
                {participants?.title} · {participantsLabel}
              </Text>
              <ScalePressable
                pressedScale={0.88}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={t('关闭')}
                onPress={closeParticipants}
                style={[styles.closeBtn, { backgroundColor: palette.fill2 }]}
              >
                <MaterialCommunityIcons name="close" size={20} color={palette.labelSecondary} />
              </ScalePressable>
            </View>
            {participants?.loading ? (
              <ActivityIndicator color={palette.tint} style={styles.participantsSpinner} />
            ) : participants?.error ? (
              <Text style={[styles.participantsMessage, { color: palette.labelSecondary }]}>
                {participants.error}
              </Text>
            ) : participants?.rows.length ? (
              <PerfFlatList
                data={participants.rows}
                keyExtractor={participantKeyExtractor}
                renderItem={renderParticipantItem}
                initialNumToRender={12}
                maxToRenderPerBatch={12}
                windowSize={5}
              />
            ) : (
              <Text style={[styles.participantsMessage, { color: palette.labelSecondary }]}>
                {t('暂无参与成员数据')}
              </Text>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  body: { flex: 1 },
  controls: { paddingHorizontal: 16, gap: 8, marginBottom: 8 },
  status: { fontSize: 12, fontFamily: fontFamily.system, lineHeight: 18 },
  list: { paddingHorizontal: 16, paddingTop: 6 },
  card: {
    padding: 12,
    marginVertical: 5,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  coverWrap: {
    position: 'relative',
    width: 56,
    height: 56,
  },
  cover: { width: 56, height: 56, borderRadius: 14, borderCurve: 'continuous' },
  coverPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  coverPlayBadge: {
    position: 'absolute',
    right: 4,
    bottom: 4,
    width: 20,
    height: 20,
    borderRadius: 10,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(18,20,28,0.62)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardBody: { flex: 1, minWidth: 0, paddingLeft: 12 },
  cardTitle: { fontSize: 14.5, fontFamily: fontFamily.system, fontWeight: '700', lineHeight: 20 },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
  },
  meta: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    lineHeight: 16,
    flexShrink: 1,
  },
  time: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    lineHeight: 16,
    flexShrink: 0,
  },
  actionBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  actionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 34,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  iconActionPill: {
    minWidth: 34,
    minHeight: 34,
    paddingHorizontal: 9,
    borderRadius: 999,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    lineHeight: 16,
  },
  footerLoading: { paddingVertical: 14, alignItems: 'center' },
  footerText: {
    marginVertical: 14,
    textAlign: 'center',
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    lineHeight: 16,
  },
  playerPage: { flex: 1, backgroundColor: '#000000' },
  externalBtn: {
    margin: 16,
    minHeight: 44,
    borderRadius: 18,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  externalText: { fontSize: 14, fontFamily: fontFamily.system, fontWeight: '800' },
  modalBackdrop: { flex: 1, justifyContent: 'flex-end' },
  participantsSheet: {
    maxHeight: '72%',
    minHeight: 180,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderCurve: 'continuous',
    paddingHorizontal: 18,
    paddingTop: 10,
  },
  sheetGrabber: {
    width: 38,
    height: 4,
    borderRadius: 2,
    borderCurve: 'continuous',
    alignSelf: 'center',
    marginBottom: 12,
  },
  participantsHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 10 },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  participantsSpinner: { marginVertical: 24 },
  participantsMessage: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    lineHeight: 20,
    textAlign: 'center',
    marginVertical: 24,
  },
  participantRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
  participantAvatar: { width: 36, height: 36, borderRadius: 18, borderCurve: 'continuous' },
  participantName: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    lineHeight: 20,
  },
  participantTeam: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    lineHeight: 16,
    flexShrink: 0,
    maxWidth: 110,
  },
  skeletonWrap: { paddingVertical: 4 },
  skeletonCard: {
    padding: 12,
    marginVertical: 5,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  skeletonBody: { marginLeft: 12, flex: 1 },
  skeletonLine: { marginTop: 8 },
  skeletonActions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});

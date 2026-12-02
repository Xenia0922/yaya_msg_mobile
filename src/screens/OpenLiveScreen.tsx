import React, { useMemo, useRef, useState } from 'react';
import { NetworkImage } from '../components/NetworkImage';
import { PerfFlatList } from '../components/PerfFlatList';

import {
  ActivityIndicator,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useFocusedBackHandler } from '../hooks/useFocusedBackHandler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDockInset } from '../hooks/useDockInset';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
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
import { GlassSurface } from '../components/GlassSurface';

interface OpenLiveItem {
  key: string;
  liveId: string;
  pageId: string;
  title: string;
  nickname: string;
  cover: string;
  msgTime: number;
  raw: any;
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
  return {
    key: msgId || `${liveId || pageId}-${msgTime}-${index}`,
    liveId: liveId || pageId,
    pageId: pageId || liveId,
    title,
    nickname,
    cover: normalizeCover(String(info.coverUrl || info.coverPath || info.picPath || '')),
    msgTime,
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
  const [status, setStatus] = useState('');
  const [listError, setListError] = useState('');
  const [playing, setPlaying] = useState<{ url: string; title: string } | null>(null);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const loadingRef = useRef(false);
  const participantRequest = useRef(0);
  const [participants, setParticipants] = useState<{
    title: string;
    loading: boolean;
    error: string;
    rows: { id: string; name: string; avatar: string; team: string }[];
  } | null>(null);

  useFocusedBackHandler(() => {
    if (!playingRef.current) return false;
    setPlaying(null);
    return true;
  });

  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase();
    if (!text) return items;
    return items.filter((item) =>
      `${item.title} ${item.nickname} ${item.liveId}`.toLowerCase().includes(text),
    );
  }, [items, query]);

  const loadMemberShows = async (nextMember: Member, append = false) => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setMember(nextMember);
    if (!append) {
      setItems([]);
      setNextTime(0);
      setHasMore(false);
    }
    setStatus('');
    setListError('');
    try {
      const cursor = append ? nextTime : 0;
      const res = await pocketApi.getOpenLive({ memberId: nextMember.id, nextTime: cursor });
      const nextItems = normalizeOpenLiveList(res);
      const nextCursor = nextTimeFrom(res);
      const merged = append ? mergeOpenLive(items, nextItems) : nextItems;
      setItems((prev) => (append ? mergeOpenLive(prev, nextItems) : nextItems));
      setNextTime(nextCursor);
      setHasMore(nextItems.length > 0 && !!nextCursor && nextCursor !== cursor);
      const text = merged.length
        ? t('共 {count} 场', { count: merged.length })
        : t('未找到相关记录');
      setStatus(text);
      showToast(text);
    } catch (error) {
      const text = t('加载失败：{error}', { error: errorMessage(error) });
      setListError(errorMessage(error));
      setStatus(text);
      showToast(text);
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  };

  const loadMore = () => {
    if (!member || loading || loadingRef.current || !hasMore || !nextTime) return;
    loadMemberShows(member, true);
  };

  const resolveStream = async (item: OpenLiveItem): Promise<{ url: string; detail: any }> => {
    const detail = await pocketApi.getOpenLiveOne(item.liveId);
    const url = pickPlayableUrl(detail);
    if (!url) throw new Error(t('没有解析到播放地址'));
    return { url, detail };
  };

  const playItem = async (item: OpenLiveItem) => {
    setStatus(t('正在解析播放地址...'));
    try {
      const { url } = await resolveStream(item);

      setPlaying({ url, title: item.title });
      setStatus(t('播放地址已就绪'));
    } catch (error) {
      const text = t('播放失败：{error}', { error: errorMessage(error) });
      setStatus(text);
      showToast(text);
    }
  };

  const downloadItem = async (item: OpenLiveItem) => {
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
          nickname: item.nickname || shortMemberName(member),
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
        nickname: item.nickname || shortMemberName(member),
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
  };

  const showParticipants = async (item: OpenLiveItem) => {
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
      const rows = (Array.isArray(res?.content) ? res.content : [])
        .map((entry: any) => ({
          id: String(entry?.user?.userId || ''),
          name: String(entry?.user?.userName || entry?.user?.nickName || '').trim(),
          avatar: normalizeUrl(String(entry?.user?.userAvatar || '')),
          team: String(entry?.userTeam?.teamName || ''),
        }))
        .filter(
          (entry: { id: string; name: string }) => entry.name && /^[1-9]\d{0,31}$/.test(entry.id),
        );
      setParticipants({ title: item.title, loading: false, error: '', rows });
    } catch (error) {
      if (participantRequest.current === request)
        setParticipants({
          title: item.title,
          loading: false,
          error: errorMessage(error),
          rows: [],
        });
    }
  };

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
            onPress={() => member && loadMemberShows(member)}
          />
        }
      />

      <View style={{ flex: 1 }}>
        <View style={styles.controls}>
          <MemberPicker
            compact
            selectedMember={member}
            onSelect={(next) => loadMemberShows(next, false)}
            placeholder={t('搜索成员并打开公演记录...')}
          />

          {items.length > 0 || query.trim() ? (
            <SearchBar
              value={query}
              onChangeText={setQuery}
              placeholder={t('筛选标题、成员、liveId...')}
            />
          ) : null}
          {member && status ? (
            <Text style={[styles.status, { color: palette.labelSecondary }]}>
              {loading && !items.length ? '' : status}
            </Text>
          ) : null}
        </View>

        <PerfFlatList
          data={filtered}
          keyExtractor={(item) => item.key}
          contentContainerStyle={[styles.list, { paddingBottom: listBottomInset }]}
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={7}
          onEndReached={loadMore}
          onEndReachedThreshold={0.35}
          ListEmptyComponent={
            loading ? (
              <View style={styles.skeletonWrap}>
                {Array.from({ length: 4 }).map((_, i) => (
                  <GlassSurface
                    radius={22}
                    role="card"
                    key={i}
                    style={[
                      styles.skeletonCard,
                      { backgroundColor: 'transparent', borderColor: palette.hairline },
                    ]}
                  >
                    <Skeleton width={56} height={56} radius={12} />
                    <View style={{ marginLeft: 12, flex: 1 }}>
                      <Skeleton width="70%" height={13} />
                      <Skeleton width="40%" height={10} style={{ marginTop: 8 }} />
                      <Skeleton width="50%" height={10} style={{ marginTop: 8 }} />
                    </View>
                  </GlassSurface>
                ))}
              </View>
            ) : listError ? (
              <ErrorState
                title={t('加载失败')}
                hint={listError}
                onAction={() => member && loadMemberShows(member)}
              />
            ) : (
              <EmptyState
                icon="playlist-play"
                title={member ? t('暂无公演记录') : t('请搜索选择成员查看公演记录')}
              />
            )
          }
          ListFooterComponent={
            items.length ? (
              <Text style={[styles.footerText, { color: palette.labelTertiary }]}>
                {loading ? '' : hasMore ? t('上滑加载更多') : t('没有更多了')}
              </Text>
            ) : null
          }
          renderItem={({ item }) => (
            <ScalePressable
              activeOpacity={0.85}
              pressedScale={0.97}
              onPress={() => playItem(item)}
              onLongPress={() => downloadItem(item)}
            >
              <GlassSurface
                radius={22}
                role="card"
                frostedOnly
                style={[
                  styles.card,
                  {
                    backgroundColor: 'transparent',
                    borderColor: palette.innerStroke,
                    borderWidth: StyleSheet.hairlineWidth,
                  },
                ]}
              >
                {item.cover ? (
                  <NetworkImage
                    source={{ uri: item.cover }}
                    style={[styles.cover, { backgroundColor: palette.fill2 }]}
                    resizeMode="cover"
                    thumbnail={360}
                  />
                ) : (
                  <View
                    style={[
                      styles.cover,
                      styles.coverPlaceholder,
                      { backgroundColor: palette.tintSoft },
                    ]}
                  >
                    <MaterialCommunityIcons name="play" size={24} color={palette.tint} />
                  </View>
                )}
                <View style={styles.cardBody}>
                  <Text style={[styles.cardTitle, { color: palette.label }]} numberOfLines={2}>
                    {item.title}
                  </Text>
                  <Text style={[styles.meta, { color: palette.labelSecondary }]} numberOfLines={1}>
                    {item.nickname || shortMemberName(member) || t('成员')}
                  </Text>
                  <View style={styles.cardFoot}>
                    <Text style={[styles.time, { color: palette.labelSecondary }]}>
                      {formatTimestamp(item.msgTime)}
                    </Text>
                    <View style={styles.footRight}>
                      {item.msgTime > 0 && isCalendarExportAvailable ? (
                        <TouchableOpacity
                          accessibilityRole="button"
                          accessibilityLabel={t('加入日历')}
                          onPress={(event) => {
                            event.stopPropagation();
                            const payload = buildOpenLiveCalendarPayload(item);
                            if (!payload) return;
                            void insertCalendarEvent(payload).catch((err) =>
                              useUiStore
                                .getState()
                                .showToast(t('打开日历失败：{msg}', { msg: errorMessage(err) })),
                            );
                          }}
                          style={[styles.badge, { backgroundColor: palette.fill2 }]}
                        >
                          <MaterialCommunityIcons
                            name="calendar-plus"
                            size={12}
                            color={palette.labelSecondary}
                          />
                        </TouchableOpacity>
                      ) : null}
                      <TouchableOpacity
                        accessibilityRole="button"
                        onPress={(event) => {
                          event.stopPropagation();
                          void showParticipants(item);
                        }}
                        style={[styles.badge, { backgroundColor: palette.tintSoft }]}
                      >
                        <MaterialCommunityIcons
                          name="account-group-outline"
                          size={12}
                          color={palette.tint}
                        />
                        <Text style={[styles.badgeText, { color: palette.tint }]}>
                          {t('参与成员')}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                </View>
                <MaterialCommunityIcons
                  name="chevron-right"
                  size={20}
                  color={palette.labelTertiary}
                  style={styles.chevron}
                />
              </GlassSurface>
            </ScalePressable>
          )}
        />
      </View>
      <Modal
        visible={!!participants}
        transparent
        animationType="fade"
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={() => {
          participantRequest.current++;
          setParticipants(null);
        }}
      >
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => {
              participantRequest.current++;
              setParticipants(null);
            }}
          />
          <View
            style={[
              styles.participantsSheet,
              {
                backgroundColor: palette.surfaceGlassStrong,
                paddingBottom: Math.max(18, insets.bottom + 12),
              },
            ]}
          >
            <View
              style={{
                width: 38,
                height: 4,
                borderRadius: 2,
                borderCurve: 'continuous',
                backgroundColor: palette.fill3,
                alignSelf: 'center',
                marginBottom: 10,
              }}
            />
            <View style={styles.participantsHeader}>
              <Text style={[styles.cardTitle, { color: palette.label, flex: 1 }]} numberOfLines={1}>
                {participants?.title} · {t('参与成员')}
              </Text>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={t('关闭')}
                onPress={() => {
                  participantRequest.current++;
                  setParticipants(null);
                }}
              >
                <MaterialCommunityIcons name="close" size={24} color={palette.labelSecondary} />
              </TouchableOpacity>
            </View>
            {participants?.loading ? (
              <ActivityIndicator color={palette.tint} style={{ margin: 24 }} />
            ) : participants?.error ? (
              <Text style={[styles.participantsMessage, { color: palette.labelSecondary }]}>
                {participants.error}
              </Text>
            ) : participants?.rows.length ? (
              <ScrollView>
                {participants.rows.map((entry) => (
                  <View key={entry.id} style={styles.participantRow}>
                    {entry.avatar ? (
                      <NetworkImage
                        source={{ uri: entry.avatar }}
                        style={styles.participantAvatar}
                        thumbnail={64}
                      />
                    ) : (
                      <View
                        style={[styles.participantAvatar, { backgroundColor: palette.fill2 }]}
                      />
                    )}
                    <Text style={{ color: palette.label, flex: 1 }}>{entry.name}</Text>
                    {entry.team ? (
                      <Text style={{ color: palette.labelSecondary }}>{entry.team}</Text>
                    ) : null}
                  </View>
                ))}
              </ScrollView>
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
  controls: { paddingHorizontal: 16, gap: 8, marginBottom: 8 },
  status: { fontSize: 12, lineHeight: 18 },
  list: { paddingHorizontal: 16, paddingTop: 6 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    marginVertical: 4,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  cover: { width: 56, height: 56, borderRadius: 14, borderCurve: 'continuous' },
  coverPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  cardBody: { flex: 1, minWidth: 0, paddingLeft: 12 },
  cardTitle: { fontSize: 14, fontFamily: fontFamily.system, fontWeight: '700', lineHeight: 20 },
  meta: { fontSize: 12, marginTop: 3 },
  cardFoot: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
  },
  footRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  time: { fontSize: 11, fontFamily: fontFamily.system },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  badgeText: { fontSize: 11, fontFamily: fontFamily.system, fontWeight: '700' },
  chevron: { marginLeft: 6 },
  footerText: { marginVertical: 14, textAlign: 'center', fontSize: 12, fontWeight: '700' },
  playerPage: { flex: 1, backgroundColor: '#000000' },
  externalBtn: {
    margin: 16,
    minHeight: 44,
    borderRadius: 18,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  externalText: { fontWeight: '900' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  participantsSheet: {
    maxHeight: '70%',
    minHeight: 160,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderCurve: 'continuous',
    padding: 18,
  },
  participantsHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 10 },
  participantsMessage: { textAlign: 'center', marginVertical: 24 },
  participantRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7 },
  participantAvatar: { width: 36, height: 36, borderRadius: 18, borderCurve: 'continuous' },
  skeletonWrap: { padding: 4 },
  skeletonCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    marginVertical: 4,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
});

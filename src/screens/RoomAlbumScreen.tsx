import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { RouteProp, useRoute } from '@react-navigation/native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';

import ScreenHeader from '../components/ScreenHeader';
import { HeaderAction } from '../components/HeaderAction';
import { PerfFlatList } from '../components/PerfFlatList';
import { NetworkImage } from '../components/NetworkImage';
import MemberPicker from '../components/MemberPicker';
import ZoomImageModal from '../components/ZoomImageModal';
import { RoomGateCard } from '../components/RoomGateCard';
import { GlassSegmented } from '../components/GlassSegmented';
import { ScalePressable } from '../components/Motion';
import { Skeleton } from '../components/Skeleton';
import { EmptyState, ErrorState } from '../components/StateViews';
import PlayerScreen from '../player';
import { buildPocketHeaders } from '../player/resolve/streamResolver';

import pocketApi from '../api/pocket48';
import { enqueueDownload } from '../services/downloads';
import { refreshMemberRoomMapping } from '../services/roomMapCache';
import { useMemberStore, useUiStore } from '../store';
import { useI18n } from '../i18n';
import type { RootStackParamList } from '../navigation/types';
import { shareRemoteImage } from '../services/shareImage';
import { errorMessage, normalizeUrl, parseMaybeJson, pickText, unwrapList } from '../utils/data';
import { formatDuration } from '../utils/format';
import { normalizeImageHost } from '../utils/imageThumb';
import {
  isRoomChannelMissingError,
  isRoomPermissionDeniedError,
  type RoomGateInfo,
} from '../utils/roomGate';
import { usePalette, radiiAlias, fontFamily } from '../theme';
import { typography } from '../theme/typography';
import type { Member } from '../types';
import { useDockInset } from '../hooks/useDockInset';

type RoomMode = 'big' | 'small';

type AlbumItem = {
  id: string;
  url: string;
  coverUrl?: string;
  type: 'image' | 'video';
  title: string;
  time: number;
  duration: number;
  mode: RoomMode;
};

const COLUMNS = 2;

const THUMB_W = 360;

function parseAlbumBody(item: any): any {
  const raw = item?.bodys ?? item?.body ?? item?.msgContent ?? item?.content ?? item?.message;
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return {};
  const direct = parseMaybeJson(raw);
  if (direct && typeof direct === 'object') return direct;
  if (typeof direct === 'string') {
    const unwrapped = parseMaybeJson(direct);
    if (unwrapped && typeof unwrapped === 'object') return unwrapped;
  }
  let clean = raw.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  if (clean.startsWith('"') && clean.endsWith('"')) clean = clean.slice(1, -1);
  const again = parseMaybeJson(clean);
  return again && typeof again === 'object' ? again : {};
}

function normalizeAlbumMediaUrl(rawUrl: string): string {
  const clean = String(rawUrl || '')
    .trim()
    .replace(/\\\//g, '/');
  if (!clean) return '';
  if (/^(avatar|mediasource|backstage|20\d\d)\//i.test(clean)) {
    return normalizeImageHost(`https://source.48.cn/${clean}`);
  }
  return normalizeImageHost(normalizeUrl(clean));
}

function mediaUrl(item: any, preParsedBody?: any): string {
  const body = preParsedBody ?? parseAlbumBody(item);
  const raw =
    pickText(body, [
      'url',
      'imageUrl',
      'imgUrl',
      'picUrl',
      'pictureUrl',
      'videoUrl',
      'mp4Url',
      'mediaUrl',
      'path',
      'msg.url',
      'message.url',
      'imageInfo.url',
      'imageInfo.imgUrl',
    ]) || pickText(item, ['url', 'imageUrl', 'imgUrl', 'videoUrl']);
  return normalizeAlbumMediaUrl(raw);
}

function mediaCoverUrl(item: any, preParsedBody?: any): string {
  const body = preParsedBody ?? parseAlbumBody(item);
  const raw =
    pickText(body, ['coverUrl', 'cover', 'poster', 'videoCover', 'thumbUrl', 'picPath']) ||
    pickText(item, ['coverUrl', 'cover']);
  return normalizeAlbumMediaUrl(raw);
}

function isVideoItem(item: any, url: string, preParsedBody?: any): boolean {
  const body = preParsedBody ?? parseAlbumBody(item);
  const ext = String(body?.ext || '').trim();
  const marker =
    `${item?.sourceType || ''} ${item?.msgType || ''} ${item?.extMsgType || ''} ${body?.messageType || ''} ${body?.type || ''} ${url}`.toUpperCase();
  return (
    marker.includes('VIDEO') ||
    /^(mp4|mov|m4v|3gp|webm)$/i.test(ext) ||
    Boolean(body?.videoUrl || body?.mp4Url) ||
    /\.(mp4|mov|m4v|3gp|webm)(\?|$)/i.test(url)
  );
}

function mediaDuration(item: any, preParsedBody?: any): number {
  const body = preParsedBody ?? parseAlbumBody(item);
  const n = Number(
    pickText(body, ['duration', 'time', 'videoDuration', 'videoTime', 'length']) ||
      pickText(item, ['duration', 'videoDuration', 'videoTime', 'length']),
  );
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function formatAlbumDate(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts < 1e12 ? ts * 1000 : ts);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${m}-${day}`;
}

function toItems(res: any, mode: RoomMode): AlbumItem[] {
  const list = unwrapList(res, [
    'content.messageList',
    'content.message',
    'content.list',
    'content.data',
    'data.messageList',
    'messageList',
    'message',
    'list',
  ]);
  return list
    .map((raw: any, index: number) => {
      const body = parseAlbumBody(raw);
      const url = mediaUrl(raw, body);
      const type: AlbumItem['type'] = isVideoItem(raw, url, body) ? 'video' : 'image';
      const coverUrl = type === 'video' ? mediaCoverUrl(raw, body) : '';
      const time = Number(raw?.createTime || raw?.msgTime || raw?.ctime || body?.time || 0);
      return {
        id: String(raw?.id || raw?.msgId || raw?.messageId || `${mode}-${time}-${index}`),
        url,
        coverUrl: coverUrl || undefined,
        type,
        title: pickText(raw, ['starName', 'senderName', 'senderNickName', 'nickName'], ''),
        time: Number.isFinite(time) ? time : 0,
        duration: mediaDuration(raw, body),
        mode,
      };
    })
    .filter((item: AlbumItem) => !!item.url);
}

function nextCursor(res: any, list: AlbumItem[]): number {
  const direct = Number(
    pickText(res, ['content.nextTime', 'content.next', 'data.nextTime', 'nextTime']),
  );
  if (Number.isFinite(direct) && direct > 0) return direct;
  const times = list.map((item) => item.time).filter((time) => Number.isFinite(time) && time > 0);
  return times.length ? Math.min(...times) : 0;
}

export default function RoomAlbumScreen() {
  const palette = usePalette();
  const { t } = useI18n();
  const route = useRoute<RouteProp<RootStackParamList, 'RoomAlbumScreen'>>();
  const routeMember = route.params?.member ?? null;
  const routeInitialMode: RoomMode = route.params?.initialMode === 'small' ? 'small' : 'big';
  const lockedMember = Boolean(route.params?.lockedMember && routeMember);
  const members = useMemberStore((s) => s.members);
  const resolvedRouteMember = useMemo(() => {
    if (!routeMember) return null;
    if (routeMember.yklzId && routeMember.channelId) return routeMember;
    const hit = members.find(
      (m) =>
        String(m.id || '') === String(routeMember.id || '') ||
        (!!routeMember.channelId && String(m.channelId || '') === String(routeMember.channelId)),
    );
    return hit
      ? {
          ...routeMember,
          ...hit,
          channelId: hit.channelId || routeMember.channelId,
          yklzId: hit.yklzId || routeMember.yklzId,
        }
      : routeMember;
  }, [routeMember, members]);
  const gridBottomInset = useDockInset(24, false, 'RoomAlbumScreen');
  const showToast = useUiStore((state) => state.showToast);

  const [member, setMember] = useState<Member | null>(() => resolvedRouteMember);
  const [mode, setMode] = useState<RoomMode>(() =>
    resolvedRouteMember?.yklzId ? routeInitialMode : 'big',
  );
  const [items, setItems] = useState<AlbumItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  const [playing, setPlaying] = useState<AlbumItem | null>(null);
  const [roomGate, setRoomGate] = useState<Exclude<RoomGateInfo, { kind: 'open' }> | null>(null);
  const roomGateRef = useRef<Exclude<RoomGateInfo, { kind: 'open' }> | null>(null);
  roomGateRef.current = roomGate;
  const [roomGateAnswer, setRoomGateAnswer] = useState('');
  const [roomGateSubmitting, setRoomGateSubmitting] = useState(false);
  const [roomGateError, setRoomGateError] = useState('');

  const reqRef = useRef(0);
  const busyRef = useRef(false);
  const cursorRef = useRef(0);
  const missingRetriedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setMember((prev) => {
      if (!prev) return prev;
      const hit = members.find(
        (m) =>
          String(m.id || '') === String(prev.id || '') ||
          (!!prev.channelId && String(m.channelId || '') === String(prev.channelId)),
      );
      if (!hit) return prev;
      const nextCid = hit.channelId || prev.channelId;
      const nextYklz = hit.yklzId || prev.yklzId;
      const nextSid = hit.serverId || prev.serverId;
      if (nextCid === prev.channelId && nextYklz === prev.yklzId && nextSid === prev.serverId) {
        return prev;
      }
      return { ...prev, ...hit, channelId: nextCid, yklzId: nextYklz, serverId: nextSid };
    });
  }, [members]);

  const load = useCallback(
    async (target: Member, roomMode: RoomMode, append: boolean) => {
      if (!append) {
        setRoomGate(null);
        setRoomGateAnswer('');
        setRoomGateError('');
        setRoomGateSubmitting(false);
      }
      const channelId = roomMode === 'small' ? target.yklzId : target.channelId;
      if (!channelId) {
        ++reqRef.current;
        busyRef.current = false;
        setLoading(false);
        setError(roomMode === 'small' ? t('这个成员没有小房间') : t('这个成员没有大房间'));
        setItems([]);
        setHasMore(false);
        return;
      }
      const rid = ++reqRef.current;
      busyRef.current = true;
      setLoading(true);
      if (!append) setError('');
      const sentCursor = append ? cursorRef.current : 0;
      try {
        const res = await pocketApi.getRoomAlbum({
          channelId: String(channelId),
          nextTime: sentCursor,
        });
        if (rid !== reqRef.current) return;
        const page = toItems(res, roomMode);
        const next = nextCursor(res, page);
        setItems((prev) => {
          if (!append) return page;
          const seen = new Set(prev.map((item) => item.id));
          return [...prev, ...page.filter((item) => !seen.has(item.id))];
        });

        const advanced = next > 0 && next !== sentCursor;
        cursorRef.current = advanced ? next : cursorRef.current;
        setHasMore(page.length > 0 && advanced);
      } catch (e) {
        if (rid !== reqRef.current) return;
        const tryRefreshMissingSmall = async (): Promise<boolean> => {
          const targetId = String(target.id || '').trim();
          const retryKey = `${targetId}:${String(channelId)}`;
          if (!targetId || missingRetriedRef.current.has(retryKey)) {
            return false;
          }
          missingRetriedRef.current.add(retryKey);
          const probed = await refreshMemberRoomMapping(target, {
            force: true,
            droppedYklzId: String(channelId),
          }).catch(() => null);
          if (rid !== reqRef.current) return true;
          if (probed?.yklzId && probed.yklzId !== String(channelId)) {
            const patchedMember: Member = {
              ...target,
              serverId: probed.serverId || target.serverId,
              channelId: probed.channelId || target.channelId,
              yklzId: probed.yklzId,
            };
            setMember((prev) =>
              prev && String(prev.id || '') === targetId ? { ...prev, ...patchedMember } : prev,
            );
            void loadRef.current(patchedMember, 'small', false);
            return true;
          }
          if (probed?.clearedYklz) {
            setMember((prev) =>
              prev && String(prev.id || '') === targetId
                ? {
                    ...prev,
                    serverId: probed.serverId || prev.serverId,
                    channelId: probed.channelId || prev.channelId,
                    yklzId: '',
                  }
                : prev,
            );
          }
          return false;
        };

        if (roomMode === 'small' && isRoomChannelMissingError(e)) {
          if (await tryRefreshMissingSmall()) return;
          if (rid !== reqRef.current) return;
          setRoomGate({ kind: 'missing', message: errorMessage(e), status: 500 });
          setError('');
          if (!append) setItems([]);
          setHasMore(false);
          return;
        }

        if (roomMode === 'small' && isRoomPermissionDeniedError(e)) {
          const gate = await pocketApi.getRoomGateInfo(String(channelId)).catch(() => ({
            kind: 'forbidden' as const,
            message: errorMessage(e),
            status: 403,
          }));
          if (rid !== reqRef.current) return;
          if (gate.kind === 'missing') {
            if (await tryRefreshMissingSmall()) return;
            if (rid !== reqRef.current) return;
            setRoomGate(gate);
          } else if (gate.kind !== 'open') {
            setRoomGate(gate);
          } else {
            setRoomGate({ kind: 'forbidden', message: errorMessage(e), status: 403 });
          }
          setError('');
          if (!append) setItems([]);
          setHasMore(false);
          return;
        }

        setError(errorMessage(e));
        if (!append) setItems([]);
        setHasMore(false);
      } finally {
        if (rid === reqRef.current) {
          busyRef.current = false;
          setLoading(false);
        }
      }
    },
    [t],
  );

  const pickMember = useCallback(
    (next: Member) => {
      setMember(next);
      setMode('big');
      setItems([]);
      setHasMore(false);
      setError('');
      setRoomGate(null);
      setRoomGateAnswer('');
      setRoomGateError('');
      setRoomGateSubmitting(false);
      cursorRef.current = 0;
      load(next, 'big', false);
    },
    [load],
  );

  const loadRef = useRef(load);
  loadRef.current = load;
  const loadedRouteKeyRef = useRef('');

  useEffect(() => {
    if (!resolvedRouteMember) {
      loadedRouteKeyRef.current = '';
      return;
    }
    const routeKey = `${String(resolvedRouteMember.id || resolvedRouteMember.channelId || '')}:${routeInitialMode}:${resolvedRouteMember.yklzId || ''}:${lockedMember ? 1 : 0}`;
    if (loadedRouteKeyRef.current === routeKey) return;
    loadedRouteKeyRef.current = routeKey;
    const initialMode: RoomMode =
      routeInitialMode === 'small' && resolvedRouteMember.yklzId ? 'small' : 'big';
    setMember(resolvedRouteMember);
    setMode(initialMode);
    setItems([]);
    setHasMore(false);
    setRoomGate(null);
    setRoomGateAnswer('');
    setRoomGateError('');
    setRoomGateSubmitting(false);
    cursorRef.current = 0;
    void loadRef.current(resolvedRouteMember, initialMode, false);
  }, [resolvedRouteMember, routeInitialMode, lockedMember]);

  const switchMode = useCallback(
    (next: RoomMode) => {
      if (!member || next === mode) return;
      setMode(next);
      setItems([]);
      setHasMore(false);
      setError('');
      setRoomGate(null);
      setRoomGateAnswer('');
      setRoomGateError('');
      setRoomGateSubmitting(false);
      cursorRef.current = 0;
      load(member, next, false);
    },
    [member, mode, load],
  );

  const handleSubmitRoomGateAnswer = useCallback(async () => {
    const gate = roomGateRef.current;
    if (!gate || gate.kind !== 'question' || !member || roomGateSubmitting) return;
    const answer = roomGateAnswer.trim();
    if (!answer) {
      setRoomGateError(t('请先输入暗号答案'));
      return;
    }
    setRoomGateSubmitting(true);
    setRoomGateError('');
    try {
      await pocketApi.verifyRoomQuestionAnswer(gate.questionId, answer);
      Keyboard.dismiss();
      setRoomGate(null);
      setRoomGateAnswer('');
      setRoomGateError('');
      showToast(t('验证成功，正在加载小房间相册'));
      cursorRef.current = 0;
      void load(member, 'small', false);
    } catch (err) {
      setRoomGateError(errorMessage(err));
    } finally {
      setRoomGateSubmitting(false);
    }
  }, [load, member, roomGateAnswer, roomGateSubmitting, showToast, t]);

  const refresh = useCallback(() => {
    if (!member) return;
    cursorRef.current = 0;
    load(member, mode, false);
  }, [member, mode, load]);

  const loadMore = useCallback(() => {
    if (!member || loading || busyRef.current || !hasMore) return;
    load(member, mode, true);
  }, [member, mode, loading, hasMore, load]);

  const download = useCallback(
    async (item: AlbumItem) => {
      try {
        await enqueueDownload({
          url: item.url,
          type: item.type,
          name: `${member?.ownerName || 'room'}-${item.mode === 'small' ? t('小房间') : t('大房间')}-${item.id}`,
        });
        showToast(t('已加入下载管理'));
      } catch (e) {
        showToast(t('下载失败：{msg}', { msg: errorMessage(e) }));
      }
    },
    [member, showToast, t],
  );

  const openItem = useCallback((item: AlbumItem) => {
    if (item.type === 'video') setPlaying(item);
    else setPreviewUrl(item.url);
  }, []);

  const imageGalleryUrls = useMemo(
    () => items.filter((item) => item.type === 'image' && !!item.url).map((item) => item.url),
    [items],
  );
  const previewIndex = useMemo(() => {
    if (!previewUrl) return 0;
    const idx = imageGalleryUrls.indexOf(previewUrl);
    return idx >= 0 ? idx : 0;
  }, [previewUrl, imageGalleryUrls]);

  const counts = useMemo(() => {
    let image = 0;
    let video = 0;
    for (const item of items) {
      if (item.type === 'video') video += 1;
      else image += 1;
    }
    return { image, video };
  }, [items]);

  const renderItem = useCallback(
    ({ item }: { item: AlbumItem }) => (
      <View style={styles.cell}>
        <ScalePressable
          style={[styles.card, { backgroundColor: palette.fill3 }]}
          onPress={() => openItem(item)}
          onLongPress={() => download(item)}
          accessibilityLabel={item.type === 'video' ? t('视频') : t('图片')}
          pressedScale={0.96}
        >
          {item.type === 'video' ? (
            item.coverUrl ? (
              <NetworkImage
                source={{ uri: item.coverUrl }}
                style={StyleSheet.absoluteFill}
                resizeMode="cover"
                thumbnail={THUMB_W}
              />
            ) : (
              <View style={styles.videoFallbackBg} pointerEvents="none" />
            )
          ) : (
            <NetworkImage
              source={{ uri: item.url }}
              style={StyleSheet.absoluteFill}
              resizeMode="cover"
              thumbnail={THUMB_W}
            />
          )}
          {item.type === 'video' ? (
            <>
              <View style={styles.videoShade} pointerEvents="none" />
              <View style={styles.playWrap} pointerEvents="none">
                <MaterialCommunityIcons name="play" size={20} color="#FFFFFF" />
              </View>
              {item.duration > 0 ? (
                <View style={styles.durationBadge} pointerEvents="none">
                  <Text style={styles.durationText}>{formatDuration(item.duration)}</Text>
                </View>
              ) : null}
              {!item.coverUrl && item.time > 0 ? (
                <View style={styles.videoDateBadge} pointerEvents="none">
                  <Text style={styles.durationText}>{formatAlbumDate(item.time)}</Text>
                </View>
              ) : null}
            </>
          ) : null}
        </ScalePressable>
      </View>
    ),
    [palette.fill3, openItem, download, t],
  );

  const renderFooter = useCallback(() => {
    if (loading && items.length > 0) {
      return <Text style={[styles.footer, { color: palette.labelTertiary }]}>{t('加载中…')}</Text>;
    }
    if (items.length > 0 && !hasMore) {
      return (
        <Text style={[styles.footer, { color: palette.labelTertiary }]}>{t('没有更多了')}</Text>
      );
    }
    return null;
  }, [loading, items.length, hasMore, palette.labelTertiary, t]);

  if (playing) {
    return (
      <View style={styles.playerPage}>
        <PlayerScreen
          source={{ kind: 'vod', url: playing.url, headers: buildPocketHeaders() }}
          meta={{ title: playing.title || t('房间视频') }}
          features={{ kernelSwitch: true }}
          onClose={() => setPlaying(null)}
          persistent
        />
      </View>
    );
  }

  const modeOptions = [
    { key: 'big' as const, label: t('大房间') },
    { key: 'small' as const, label: t('小房间') },
  ];
  const displayMemberName = String(member?.ownerName || '').trim();
  const headerTitle =
    lockedMember && displayMemberName ? `${displayMemberName} · ${t('房间相册')}` : t('房间相册');
  const showTopControls =
    !lockedMember ||
    !!member?.yklzId ||
    mode === 'small' ||
    !!roomGate ||
    (!!member && items.length > 0);

  return (
    <View style={styles.container}>
      <ScreenHeader
        title={headerTitle}
        right={
          member ? (
            <HeaderAction
              label={t('刷新')}
              onPress={refresh}
              loading={loading && items.length > 0}
            />
          ) : undefined
        }
      />

      {showTopControls ? (
        <View style={styles.top}>
          {!lockedMember ? (
            <MemberPicker
              compact
              activeOnly
              selectedMember={member}
              onSelect={pickMember}
              placeholder={t('输入成员名搜索，如“柏欣妤”')}
            />
          ) : null}
          {member?.yklzId || mode === 'small' ? (
            <GlassSegmented options={modeOptions} value={mode} onChange={switchMode} />
          ) : null}
          {member && items.length > 0 ? (
            <View style={styles.countRow}>
              <MaterialCommunityIcons
                name="image-multiple"
                size={13}
                color={palette.labelTertiary}
              />
              <Text style={[styles.countText, { color: palette.labelTertiary }]}>
                {t('图片 {image} · 视频 {video}', { image: counts.image, video: counts.video })}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {!member ? (
        <EmptyState
          icon="account-search-outline"
          title={t('先选一位成员')}
          hint={t('在上方搜索框输入成员名（支持拼音），点选后即可浏览 TA 的房间相册')}
        />
      ) : roomGate && !loading ? (
        <RoomGateCard
          gate={roomGate}
          answer={roomGateAnswer}
          onChangeAnswer={(v) => {
            setRoomGateAnswer(v);
            if (roomGateError) setRoomGateError('');
          }}
          submitting={roomGateSubmitting}
          error={roomGateError}
          onSubmitAnswer={() => void handleSubmitRoomGateAnswer()}
          onRetry={refresh}
          onBackToBig={() => switchMode('big')}
          bottomPadding={Math.max(24, gridBottomInset)}
        />
      ) : error ? (
        <ErrorState title={t('加载失败')} hint={error} onAction={refresh} />
      ) : loading && items.length === 0 ? (
        <SkeletonGrid />
      ) : items.length === 0 ? (
        <EmptyState
          icon="image-multiple-outline"
          title={t('暂无相册内容')}
          hint={
            mode === 'small'
              ? t('该成员的小房间还没有图片或视频')
              : t('该成员的大房间还没有图片或视频')
          }
        />
      ) : (
        <PerfFlatList
          data={items}
          numColumns={COLUMNS}
          keyExtractor={(item) => `${item.mode}-${item.id}`}
          renderItem={renderItem}
          contentContainerStyle={[styles.grid, { paddingBottom: gridBottomInset }]}
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={7}
          onEndReached={loadMore}
          onEndReachedThreshold={0.4}
          ListFooterComponent={renderFooter}
          refreshControl={
            <RefreshControl
              refreshing={loading && items.length > 0}
              onRefresh={refresh}
              tintColor={palette.tint}
              colors={[palette.tint]}
            />
          }
        />
      )}

      <ZoomImageModal
        url={previewUrl}
        images={imageGalleryUrls}
        initialIndex={previewIndex}
        onClose={() => setPreviewUrl('')}
        onDownload={(activeUrl) => {
          const u = activeUrl || previewUrl;
          if (!u) return;
          return enqueueDownload({ url: u, type: 'image', name: `album-${Date.now()}.jpg` })
            .then(() => showToast(t('下载完成')))
            .catch((err) => {
              showToast(errorMessage(err));
              throw err;
            });
        }}
        onShare={(activeUrl) => {
          const u = activeUrl || previewUrl;
          if (!u) return;
          void shareRemoteImage(u).catch(() => showToast(t('分享失败')));
        }}
      />
    </View>
  );
}

function SkeletonGrid() {
  return (
    <View style={styles.skeletonWrap}>
      {[0, 1, 2].map((row) => (
        <View key={row} style={styles.skeletonRow}>
          {Array.from({ length: COLUMNS }).map((_, col) => (
            <View key={col} style={styles.cell}>
              <Skeleton height={0} style={styles.skeletonCard} radius={radiiAlias.cardCompact} />
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  top: { paddingHorizontal: 16, gap: 10, paddingBottom: 12 },
  countRow: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 2 },
  countText: { ...typography.footnote },

  grid: { paddingHorizontal: 11, paddingTop: 2 },

  cell: { width: `${100 / COLUMNS}%` as any, padding: 5 },
  card: {
    width: '100%',
    aspectRatio: 3 / 4,
    borderRadius: radiiAlias.cardCompact,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },

  videoShade: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.16)' },
  videoFallbackBg: { ...StyleSheet.absoluteFillObject, backgroundColor: '#181820' },
  playWrap: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    width: 40,
    height: 40,
    marginTop: -20,
    marginLeft: -20,
    borderRadius: 20,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.42)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.55)',
  },
  durationBadge: {
    position: 'absolute',
    top: 6,
    right: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 8,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  videoDateBadge: {
    position: 'absolute',
    bottom: 6,
    left: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 8,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  durationText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },

  footer: { ...typography.footnote, textAlign: 'center', paddingVertical: 14 },

  skeletonWrap: { paddingHorizontal: 11, paddingTop: 2 },
  skeletonRow: { flexDirection: 'row' },

  skeletonCard: { width: '100%' as any, aspectRatio: 3 / 4, height: undefined },

  playerPage: { flex: 1, backgroundColor: '#000000' },
});

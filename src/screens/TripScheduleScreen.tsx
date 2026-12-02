import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import pocketApi from '../api/pocket48';
import { useI18n } from '../i18n';
import { usePalette, fontFamily, radii } from '../theme';
import { unwrapList, errorMessage } from '../utils/data';
import { insertCalendarEvent, isCalendarExportAvailable } from '../native/CalendarExport';
import { buildTripCalendarPayload } from '../utils/calendarExport';
import { useUiStore } from '../store';
import ScreenHeader from '../components/ScreenHeader';
import { PerfFlatList } from '../components/PerfFlatList';
import { GlassSurface } from '../components/GlassSurface';
import { GlassSegmented, GlassSegmentedScroll } from '../components/GlassSegmented';
import { ScalePressable } from '../components/Motion';
import { EmptyState, ErrorState } from '../components/StateViews';
import { useDockInset } from '../hooks/useDockInset';

type ScheduleTab = 'trip' | 'performance';

const GROUP_OPTIONS = [
  { key: '0', label: '全部' },
  { key: '10', label: 'SNH48' },
  { key: '12', label: 'GNZ48' },
  { key: '11', label: 'BEJ48' },
  { key: '14', label: 'CKG48' },
  { key: '21', label: 'CGT48' },
];

export default function TripScheduleScreen() {
  const navigation = useNavigation();
  const palette = usePalette();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const bottomInset = useDockInset(24, true, 'TripScheduleScreen');
  const showToast = useUiStore((s) => s.showToast);

  const [tab, setTab] = useState<ScheduleTab>('trip');
  const [groupId, setGroupId] = useState<string>('0');
  const [items, setItems] = useState<Record<string, any>[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const loadSchedule = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError('');
      try {
        const gid = Number(groupId) || 0;
        const res =
          tab === 'trip'
            ? await pocketApi.getTripList({ groupId: gid, lastTime: '0', isMore: false })
            : await pocketApi.getSeinePerformanceList(gid, 0);
        const list = unwrapList(res, [
          'content.tripList',
          'content.trips',
          'content.list',
          'content.data',
          'content.performList',
          'content.activityList',
          'data.list',
          'data',
          'list',
        ]) as Record<string, any>[];
        setItems(list.filter(Boolean));
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [groupId, tab],
  );

  useEffect(() => {
    void loadSchedule(false);
  }, [loadSchedule]);

  const handleAddToCalendar = useCallback(
    async (item: Record<string, any>) => {
      const payload = buildTripCalendarPayload(item);
      if (!payload) {
        showToast(t('该日程缺少有效时间，暂无法导入日历'));
        return;
      }
      if (!isCalendarExportAvailable) {
        showToast(t('当前平台暂不支持一键导出系统日历'));
        return;
      }
      try {
        await insertCalendarEvent(payload);
      } catch (err) {
        showToast(t('打开日历失败：{msg}', { msg: errorMessage(err) }));
      }
    },
    [showToast, t],
  );

  const renderItem = useCallback(
    ({ item }: { item: Record<string, any> }) => {
      const title = String(item.title || item.showName || item.subtitle || t('行程日程')).trim();
      const dateStr = String(item.showDate || item.date || '').trim();
      const timeStr = String(item.showTime || item.time || '').trim();
      const when = [dateStr, timeStr].filter(Boolean).join(' ');
      const location = String(item.location || item.address || '').trim();
      const subtitle = String(item.subtitle || item.description || item.liveText || '').trim();
      const members = Array.isArray(item.members)
        ? item.members.map((m: unknown) => String(m || '').trim()).filter(Boolean)
        : [];
      const ticketUrl = String(item.ticketUrl || item.jumpUrl || '').trim();
      const hasValidTime = !!buildTripCalendarPayload(item);

      return (
        <GlassSurface
          radius={radii.lg}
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
          <View style={styles.cardHeader}>
            <Text style={[styles.cardTitle, { color: palette.label }]} numberOfLines={2}>
              {title}
            </Text>
            {hasValidTime ? (
              <ScalePressable
                pressedScale={0.93}
                onPress={() => void handleAddToCalendar(item)}
                style={[styles.calendarBtn, { backgroundColor: palette.tintSoft }]}
                accessibilityLabel={t('加入日历')}
              >
                <MaterialCommunityIcons name="calendar-plus" size={14} color={palette.tint} />
                <Text style={[styles.calendarBtnText, { color: palette.tint }]}>
                  {t('加入日历')}
                </Text>
              </ScalePressable>
            ) : null}
          </View>
          {when ? (
            <View style={styles.metaRow}>
              <MaterialCommunityIcons
                name="clock-outline"
                size={13}
                color={palette.labelSecondary}
              />
              <Text style={[styles.metaText, { color: palette.labelSecondary }]} numberOfLines={1}>
                {when}
              </Text>
            </View>
          ) : null}
          {location ? (
            <View style={styles.metaRow}>
              <MaterialCommunityIcons
                name="map-marker-outline"
                size={13}
                color={palette.labelSecondary}
              />
              <Text style={[styles.metaText, { color: palette.labelSecondary }]} numberOfLines={1}>
                {location}
              </Text>
            </View>
          ) : null}
          {members.length > 0 ? (
            <Text style={[styles.membersText, { color: palette.labelSecondary }]} numberOfLines={2}>
              {t('参与成员')}：{members.join('、')}
            </Text>
          ) : null}
          {subtitle && subtitle !== title ? (
            <Text style={[styles.subText, { color: palette.labelTertiary }]} numberOfLines={3}>
              {subtitle}
            </Text>
          ) : null}
          {ticketUrl && /^https?:\/\//i.test(ticketUrl) ? (
            <TouchableOpacity
              onPress={() => void Linking.openURL(ticketUrl).catch(() => {})}
              style={styles.linkBtn}
              activeOpacity={0.8}
            >
              <Text style={[styles.linkText, { color: palette.tint }]} numberOfLines={1}>
                {t('查看详情 / 购票')}
              </Text>
              <MaterialCommunityIcons name="open-in-new" size={12} color={palette.tint} />
            </TouchableOpacity>
          ) : null}
        </GlassSurface>
      );
    },
    [handleAddToCalendar, palette, t],
  );

  return (
    <View style={[styles.container, { paddingTop: insets.top ? 0 : 4 }]}>
      <ScreenHeader
        title={t('行程与公演')}
        onBack={() => navigation.goBack()}
        right={
          <ScalePressable
            pressedScale={0.9}
            onPress={() => void loadSchedule(true)}
            style={styles.refreshIconBtn}
            accessibilityLabel={t('刷新')}
          >
            <MaterialCommunityIcons name="refresh" size={20} color={palette.label} />
          </ScalePressable>
        }
      />

      <View style={styles.controlsWrap}>
        <GlassSegmented
          options={[
            { key: 'trip', label: t('成员行程') },
            { key: 'performance', label: t('公演日程') },
          ]}
          value={tab}
          onChange={(k) => setTab(k as ScheduleTab)}
          height={36}
          frostedOnly
        />
        <GlassSegmentedScroll
          options={GROUP_OPTIONS.map((g) => ({ key: g.key, label: t(g.label) }))}
          value={groupId}
          onChange={setGroupId}
          height={32}
          frostedOnly
        />
      </View>

      {loading && items.length === 0 ? (
        <View style={styles.centerBox}>
          <ActivityIndicator color={palette.tint} />
        </View>
      ) : error && items.length === 0 ? (
        <ErrorState title={t('加载失败')} hint={error} onAction={() => void loadSchedule(false)} />
      ) : (
        <PerfFlatList
          data={items}
          keyExtractor={(it, idx) => String(it.id || it.showId || it.title || idx)}
          renderItem={renderItem}
          contentContainerStyle={[styles.listContent, { paddingBottom: bottomInset }]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadSchedule(true)}
              tintColor={palette.tint}
            />
          }
          ListEmptyComponent={
            <EmptyState
              icon="calendar-blank-outline"
              title={t('暂无行程或公演安排')}
              actionLabel={t('刷新')}
              onAction={() => void loadSchedule(false)}
            />
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  controlsWrap: { paddingHorizontal: 16, gap: 8, marginBottom: 8 },
  refreshIconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  listContent: { paddingHorizontal: 16, paddingTop: 4, gap: 10 },
  card: {
    padding: 14,
    gap: 6,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 15,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    lineHeight: 21,
  },
  calendarBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderCurve: 'continuous',
    flexShrink: 0,
  },
  calendarBtnText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  metaText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    flex: 1,
  },
  membersText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    lineHeight: 17,
  },
  subText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    lineHeight: 17,
  },
  linkBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
    paddingTop: 2,
  },
  linkText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
});

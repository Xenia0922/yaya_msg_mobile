import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { useI18n } from '../i18n';
import { resolveMemberRoomPushScope, type MemberRoomPushScope } from '../services/realtimePush';
import { fontFamily, usePalette } from '../theme';
import type { Member } from '../types';
import { normalizeUrl } from '../utils/data';
import { hapticSelection } from '../utils/haptics';
import { AppleBottomSheet } from './AppleSheet';
import { GlassSegmented } from './GlassSegmented';
import { ScalePressable } from './Motion';
import { NetworkImage } from './NetworkImage';

export type MemberScopeKind = 'both' | 'big' | 'small';

export function getMemberScopeKind(
  member: Member,
  roomScopes: Record<string, MemberRoomPushScope>,
): MemberScopeKind {
  const scope = resolveMemberRoomPushScope(member, roomScopes);
  if (scope.notifyBigRoom && !scope.notifySmallRoom) return 'big';
  if (!scope.notifyBigRoom && scope.notifySmallRoom) return 'small';
  return 'both';
}

export interface RealtimeMemberCandidate {
  member: Member;
  canonicalId: string;
  searchText: string;
  isFollowed: boolean;
  selected: boolean;
  coveredByGroup: boolean;
}

export interface RealtimeMemberPickerModalProps {
  visible: boolean;
  initialTab?: 'all' | 'selected';
  candidates: RealtimeMemberCandidate[];
  roomScopes: Record<string, MemberRoomPushScope>;
  hasSelection: boolean;
  includeGuestIdols: boolean;
  watchedRoomCount: number;
  onClose: () => void;
  onToggleMember: (_member: Member) => void;
  onCycleScope: (_member: Member, _canonicalId: string) => void;
  onSelectPinned: () => void;
  onSelectMany: (_entries: RealtimeMemberCandidate[]) => void;
  onClearAll: () => void;
}

const ROW_HEIGHT = 64;
const MAX_QUICK_SELECT_ALL = 40;

type PickerTab = 'all' | 'selected';

const MemberPickerRow = React.memo(function MemberPickerRow({
  item,
  scopeKind,
  onToggleMember,
  onCycleScope,
}: {
  item: RealtimeMemberCandidate;
  scopeKind: MemberScopeKind;
  onToggleMember: (_member: Member) => void;
  onCycleScope: (_member: Member, _canonicalId: string) => void;
}) {
  const palette = usePalette();
  const { t } = useI18n();
  const { member, canonicalId, isFollowed, selected, coveredByGroup } = item;
  const isWatched = selected || coveredByGroup;
  const avatarUri = normalizeUrl(member.avatar || '');
  const displayName = member.ownerName || canonicalId;
  const teamLabel = member.team || member.groupName || '';

  const scopeLabel =
    scopeKind === 'big' ? t('仅大房') : scopeKind === 'small' ? t('仅小房') : t('全部');
  const scopeBg =
    scopeKind === 'big'
      ? palette.tintSoft
      : scopeKind === 'small'
        ? palette.infoSoft
        : palette.fill2;
  const scopeBorder =
    scopeKind === 'big'
      ? palette.tintBorder
      : scopeKind === 'small'
        ? palette.info
        : palette.hairline;
  const scopeColor =
    scopeKind === 'big'
      ? palette.tint
      : scopeKind === 'small'
        ? palette.info
        : palette.labelSecondary;

  return (
    <View style={[styles.row, { borderBottomColor: palette.innerStroke }]}>
      <ScalePressable
        onPress={() => {
          hapticSelection();
          onToggleMember(member);
        }}
        pressedScale={0.985}
        style={styles.rowMain}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: isWatched }}
        accessibilityLabel={displayName}
      >
        {avatarUri ? (
          <NetworkImage
            source={{ uri: avatarUri }}
            style={[styles.avatar, { backgroundColor: palette.fill2 }]}
            fallbackIcon="account"
            thumbnail={96}
          />
        ) : (
          <View style={[styles.avatar, styles.avatarFallback, { backgroundColor: palette.fill2 }]}>
            <MaterialCommunityIcons name="account" size={18} color={palette.labelTertiary} />
          </View>
        )}
        <View style={styles.rowInfo}>
          <Text style={[styles.rowName, { color: palette.label }]} numberOfLines={1}>
            {displayName}
          </Text>
          <View style={styles.rowMetaWrap}>
            {teamLabel ? (
              <Text style={[styles.rowTeam, { color: palette.labelSecondary }]} numberOfLines={1}>
                {teamLabel}
              </Text>
            ) : null}
            {isFollowed && !coveredByGroup ? (
              <View style={[styles.metaBadge, { backgroundColor: palette.tintSoft }]}>
                <Text style={[styles.metaBadgeText, { color: palette.tint }]}>{t('已关注')}</Text>
              </View>
            ) : null}
            {coveredByGroup ? (
              <View style={[styles.metaBadge, { backgroundColor: palette.infoSoft }]}>
                <Text style={[styles.metaBadgeText, { color: palette.info }]}>
                  {t('已由分组包含')}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
      </ScalePressable>

      <View style={styles.rowActions}>
        {isWatched ? (
          <ScalePressable
            onPress={() => {
              hapticSelection();
              onCycleScope(member, canonicalId);
            }}
            pressedScale={0.92}
            hitSlop={{ top: 7, bottom: 7, left: 4, right: 4 }}
            style={[
              styles.scopePill,
              {
                backgroundColor: scopeBg,
                borderColor: scopeBorder,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel={t('{name} 提醒范围：{scope}，点击切换', {
              name: displayName,
              scope: scopeLabel,
            })}
          >
            <Text style={[styles.scopePillText, { color: scopeColor }]} numberOfLines={1}>
              {scopeLabel}
            </Text>
          </ScalePressable>
        ) : null}

        <ScalePressable
          onPress={() => {
            hapticSelection();
            onToggleMember(member);
          }}
          hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
          style={styles.checkHit}
          activeOpacity={0.7}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: isWatched }}
          accessibilityLabel={displayName}
        >
          <MaterialCommunityIcons
            name={isWatched ? 'checkbox-marked-circle' : 'checkbox-blank-circle-outline'}
            size={22}
            color={selected ? palette.tint : coveredByGroup ? palette.info : palette.labelTertiary}
          />
        </ScalePressable>
      </View>
    </View>
  );
});

export function RealtimeMemberPickerModal({
  visible,
  initialTab = 'all',
  candidates,
  roomScopes,
  hasSelection,
  includeGuestIdols,
  watchedRoomCount,
  onClose,
  onToggleMember,
  onCycleScope,
  onSelectPinned,
  onSelectMany,
  onClearAll,
}: RealtimeMemberPickerModalProps) {
  const palette = usePalette();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const kbHeight = useKeyboardHeight(visible);
  const prevVisibleRef = useRef(false);

  const [tab, setTab] = useState<PickerTab>(initialTab);
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (visible && !prevVisibleRef.current) {
      setTab(initialTab);
      setSearch('');
    }
    prevVisibleRef.current = visible;
  }, [initialTab, visible]);

  const selectedList = useMemo(
    () => candidates.filter((entry) => entry.selected || entry.coveredByGroup),
    [candidates],
  );

  const hasGroupCoveredInSelected = useMemo(
    () => selectedList.some((entry) => entry.coveredByGroup && !entry.selected),
    [selectedList],
  );

  const trimmedSearch = search.trim().toLowerCase();

  const displayList = useMemo(() => {
    const base = tab === 'selected' ? selectedList : candidates;
    if (!trimmedSearch) return base;
    return base.filter((entry) => entry.searchText.includes(trimmedSearch));
  }, [candidates, selectedList, tab, trimmedSearch]);

  const selectableCurrent = useMemo(
    () => displayList.filter((entry) => !entry.selected && !entry.coveredByGroup),
    [displayList],
  );

  const showSelectAllBtn =
    tab === 'all' &&
    displayList.length > 0 &&
    (trimmedSearch.length > 0 || displayList.length <= MAX_QUICK_SELECT_ALL);

  const segmentOptions = useMemo(
    () => [
      { key: 'all' as PickerTab, label: t('全部 ({count})', { count: candidates.length }) },
      { key: 'selected' as PickerTab, label: t('已选 ({count})', { count: selectedList.length }) },
    ],
    [candidates.length, selectedList.length, t],
  );

  const keyExtractor = useCallback((item: RealtimeMemberCandidate) => item.canonicalId, []);

  const getItemLayout = useCallback(
    (_data: ArrayLike<RealtimeMemberCandidate> | null | undefined, index: number) => ({
      length: ROW_HEIGHT,
      offset: ROW_HEIGHT * index,
      index,
    }),
    [],
  );

  const renderItem = useCallback(
    ({ item }: { item: RealtimeMemberCandidate }) => {
      const scopeKind =
        item.selected || item.coveredByGroup ? getMemberScopeKind(item.member, roomScopes) : 'both';
      return (
        <MemberPickerRow
          item={item}
          scopeKind={scopeKind}
          onToggleMember={onToggleMember}
          onCycleScope={onCycleScope}
        />
      );
    },
    [onCycleScope, onToggleMember, roomScopes],
  );

  const bottomPad = kbHeight > 0 ? kbHeight + 10 : Math.max(16, insets.bottom + 8);

  return (
    <AppleBottomSheet
      visible={visible}
      onClose={onClose}
      backdropColor="rgba(0,0,0,0.48)"
      radius={24}
      sheetStyle={[
        styles.sheet,
        {
          backgroundColor: palette.surfaceElevated,
        },
      ]}
    >
      <View style={styles.fixedHeader}>
        <View style={styles.titleRow}>
          <View style={styles.titleCol}>
            <Text style={[styles.title, { color: palette.label }]} numberOfLines={1}>
              {t('选择提醒成员')}
            </Text>
            <Text style={[styles.subtitle, { color: palette.labelSecondary }]} numberOfLines={1}>
              {t('已选 {count} 人', { count: selectedList.length })}
            </Text>
          </View>
          <ScalePressable
            onPress={() => {
              hapticSelection();
              onClose();
            }}
            pressedScale={0.94}
            hitSlop={{ top: 6, bottom: 6, left: 8, right: 8 }}
            style={[styles.doneBtn, { backgroundColor: palette.tintSoft }]}
            accessibilityRole="button"
            accessibilityLabel={t('完成')}
          >
            <Text style={[styles.doneBtnText, { color: palette.tint }]}>{t('完成')}</Text>
          </ScalePressable>
        </View>

        <View
          style={[
            styles.searchBox,
            { backgroundColor: palette.fill2, borderColor: palette.hairline },
          ]}
        >
          <MaterialCommunityIcons name="magnify" size={18} color={palette.labelTertiary} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder={t('搜索成员或队伍')}
            placeholderTextColor={palette.labelTertiary}
            style={[styles.searchInput, { color: palette.label }]}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
          />
          {search ? (
            <ScalePressable
              onPress={() => {
                hapticSelection();
                setSearch('');
              }}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityRole="button"
              accessibilityLabel={t('清除搜索')}
            >
              <MaterialCommunityIcons
                name="close-circle"
                size={16}
                color={palette.labelSecondary}
              />
            </ScalePressable>
          ) : null}
        </View>

        <View style={styles.segmentWrap}>
          <GlassSegmented
            options={segmentOptions}
            value={tab}
            onChange={(next) => setTab(next)}
            height={34}
            frostedOnly
          />
        </View>

        <View style={[styles.actionBar, { borderBottomColor: palette.innerStroke }]}>
          <View style={styles.actionBarLeft}>
            <ScalePressable
              onPress={() => {
                hapticSelection();
                onSelectPinned();
              }}
              pressedScale={0.95}
              hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
              style={[
                styles.actionChip,
                { backgroundColor: palette.tintSoft, borderColor: palette.tintBorder },
              ]}
            >
              <MaterialCommunityIcons name="pin-outline" size={13} color={palette.tint} />
              <Text style={[styles.actionChipText, { color: palette.tint }]}>
                {t('一键勾选置顶')}
              </Text>
            </ScalePressable>
            {showSelectAllBtn ? (
              <ScalePressable
                onPress={() => {
                  hapticSelection();
                  onSelectMany(selectableCurrent);
                }}
                disabled={selectableCurrent.length === 0}
                pressedScale={0.95}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                style={[
                  styles.actionChip,
                  {
                    backgroundColor: palette.fill2,
                    borderColor: palette.hairline,
                    opacity: selectableCurrent.length === 0 ? 0.45 : 1,
                  },
                ]}
              >
                <MaterialCommunityIcons name="check-all" size={13} color={palette.label} />
                <Text style={[styles.actionChipText, { color: palette.label }]}>
                  {t('全选当前')}
                </Text>
              </ScalePressable>
            ) : null}
          </View>
          <ScalePressable
            onPress={() => {
              hapticSelection();
              onClearAll();
            }}
            disabled={!hasSelection}
            pressedScale={0.95}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 4 }}
            style={[styles.clearBtn, { opacity: hasSelection ? 1 : 0.4 }]}
          >
            <Text style={[styles.clearBtnText, { color: palette.labelSecondary }]}>
              {t('清空已选')}
            </Text>
          </ScalePressable>
        </View>
      </View>

      <FlatList
        style={styles.list}
        data={displayList}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        getItemLayout={getItemLayout}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        automaticallyAdjustContentInsets={false}
        initialNumToRender={16}
        maxToRenderPerBatch={16}
        windowSize={9}
        removeClippedSubviews={Platform.OS === 'android'}
        contentContainerStyle={[
          styles.listContent,
          { paddingBottom: bottomPad },
          displayList.length === 0 ? styles.listEmptyGrow : null,
        ]}
        ListHeaderComponent={
          includeGuestIdols && watchedRoomCount > 15 ? (
            <View style={[styles.warnStrip, { backgroundColor: palette.warningSoft }]}>
              <MaterialCommunityIcons
                name="battery-alert-variant-outline"
                size={14}
                color={palette.warning}
              />
              <Text style={[styles.warnStripText, { color: palette.labelSecondary }]}>
                {t(
                  '已选 {count} 个房间且开启了串门提醒，后台耗电会明显增加，建议只勾主推或关闭串门提醒。',
                  { count: watchedRoomCount },
                )}
              </Text>
            </View>
          ) : null
        }
        ListFooterComponent={
          tab === 'selected' && hasGroupCoveredInSelected ? (
            <Text style={[styles.footerNote, { color: palette.labelTertiary }]}>
              {t('带「已由分组包含」标记的成员来自自定义分组，如需整体移除请取消对应分组')}
            </Text>
          ) : null
        }
        ListEmptyComponent={
          <View style={styles.emptyWrap}>
            <MaterialCommunityIcons
              name={
                trimmedSearch
                  ? 'account-search-outline'
                  : tab === 'selected'
                    ? 'account-plus-outline'
                    : 'account-group-outline'
              }
              size={34}
              color={palette.labelTertiary}
            />
            <Text style={[styles.emptyText, { color: palette.labelSecondary }]}>
              {trimmedSearch
                ? t('没有匹配的成员')
                : tab === 'selected'
                  ? t('尚未选择任何提醒成员')
                  : t('暂未读取到成员列表')}
            </Text>
            {tab === 'selected' && !trimmedSearch ? (
              <ScalePressable
                onPress={() => {
                  hapticSelection();
                  setTab('all');
                }}
                pressedScale={0.95}
                style={[
                  styles.emptyActionBtn,
                  { backgroundColor: palette.tintSoft, borderColor: palette.tintBorder },
                ]}
              >
                <Text style={[styles.emptyActionText, { color: palette.tint }]}>
                  {t('去全部列表选择')}
                </Text>
              </ScalePressable>
            ) : null}
          </View>
        }
      />
    </AppleBottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: {
    height: '88%',
  },
  fixedHeader: {
    paddingHorizontal: 16,
    gap: 10,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  titleCol: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  title: {
    fontSize: 17,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  subtitle: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontVariant: ['tabular-nums'],
  },
  doneBtn: {
    minHeight: 34,
    paddingHorizontal: 15,
    borderRadius: 999,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneBtnText: {
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 40,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    fontFamily: fontFamily.system,
    paddingVertical: 0,
  },
  segmentWrap: {
    width: '100%',
  },
  actionBar: {
    height: 42,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  actionBarLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  actionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 30,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  actionChipText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  clearBtn: {
    minHeight: 32,
    paddingHorizontal: 6,
    justifyContent: 'center',
  },
  clearBtnText: {
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  list: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: 16,
  },
  listEmptyGrow: {
    flexGrow: 1,
  },
  warnStrip: {
    marginTop: 10,
    marginBottom: 4,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 12,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
  },
  warnStripText: {
    flex: 1,
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    lineHeight: 16,
  },
  row: {
    height: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowMain: {
    flex: 1,
    minWidth: 0,
    height: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  avatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    overflow: 'hidden',
  },
  avatarFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowInfo: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  rowName: {
    fontSize: 14.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  rowMetaWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rowTeam: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    flexShrink: 1,
  },
  metaBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 6,
    borderCurve: 'continuous',
  },
  metaBadgeText: {
    fontSize: 10,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  rowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  scopePill: {
    minWidth: 54,
    height: 30,
    paddingHorizontal: 9,
    borderRadius: 10,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scopePillText: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  checkHit: {
    width: 32,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerNote: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    lineHeight: 16,
    textAlign: 'center',
    paddingVertical: 14,
    paddingHorizontal: 8,
  },
  emptyWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingVertical: 48,
  },
  emptyText: {
    fontSize: 13.5,
    fontFamily: fontFamily.system,
  },
  emptyActionBtn: {
    marginTop: 4,
    minHeight: 36,
    paddingHorizontal: 16,
    borderRadius: 999,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyActionText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
});

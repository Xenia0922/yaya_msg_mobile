import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Modal, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useI18n } from '../i18n';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { memberMatchesGroupIds, useRoomGroupsStore, type RoomGroup } from '../services/roomGroups';
import { useUiStore } from '../store';
import { fontFamily, usePalette } from '../theme';
import { showDialog } from './AppDialog';
import { ScalePressable } from './Motion';

export interface RoomGroupMemberOption {
  memberId: string;
  name: string;
  team?: string;
  aliasIds?: string[];
}

function matchMemberIdsAgainstGroup(
  groupMemberIds: readonly string[],
  memberId?: string,
  aliasIds?: readonly string[],
): boolean {
  if (!groupMemberIds.length) return false;
  if (memberMatchesGroupIds(groupMemberIds, memberId, null)) return true;
  if (!aliasIds || !aliasIds.length) return false;
  const groupSet = new Set(groupMemberIds.map((id) => String(id || '').trim()).filter(Boolean));
  return aliasIds.some((id) => {
    const clean = String(id || '').trim();
    return Boolean(clean) && groupSet.has(clean);
  });
}

function analyzeGroupMembers(
  group: RoomGroup,
  followedMembers?: RoomGroupMemberOption[],
): {
  activeCount: number;
  keepIds: string[];
  staleIds: string[];
} {
  const cleanGroupIds = Array.from(
    new Set(group.memberIds.map((id) => String(id || '').trim()).filter(Boolean)),
  );
  if (!followedMembers) {
    return {
      activeCount: cleanGroupIds.length,
      keepIds: cleanGroupIds,
      staleIds: [],
    };
  }
  const groupSet = new Set(cleanGroupIds);
  const matchedRawIds = new Set<string>();
  let activeCount = 0;
  for (const m of followedMembers) {
    const candidates = Array.from(
      new Set(
        [m.memberId, ...(m.aliasIds || [])].map((id) => String(id || '').trim()).filter(Boolean),
      ),
    );
    const matchedIds = candidates.filter((id) => groupSet.has(id));
    if (matchedIds.length > 0) {
      activeCount += 1;
      for (const id of matchedIds) matchedRawIds.add(id);
    }
  }
  const staleIds = cleanGroupIds.filter((id) => !matchedRawIds.has(id));
  return {
    activeCount,
    keepIds: Array.from(matchedRawIds),
    staleIds,
  };
}

export function RoomGroupsModal({
  visible,
  onClose,
  memberId,
  memberName,
  memberAliasIds,
  followedMembers,
  onGroupDeleted,
}: {
  visible: boolean;
  onClose: () => void;
  memberId?: string;
  memberName?: string;
  memberAliasIds?: string[];
  followedMembers?: RoomGroupMemberOption[];
  onGroupDeleted?: (_groupId: string) => void;
}) {
  const { t } = useI18n();
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const kbHeight = useKeyboardHeight(visible);
  const showToast = useUiStore((s) => s.showToast);
  const groups = useRoomGroupsStore((s) => s.groups);
  const createGroup = useRoomGroupsStore((s) => s.createGroup);
  const renameGroup = useRoomGroupsStore((s) => s.renameGroup);
  const deleteGroup = useRoomGroupsStore((s) => s.deleteGroup);
  const toggleMemberInGroup = useRoomGroupsStore((s) => s.toggleMemberInGroup);
  const pruneGroupMembers = useRoomGroupsStore((s) => s.pruneGroupMembers);

  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState('');
  const [editingText, setEditingText] = useState('');
  const [managingGroupId, setManagingGroupId] = useState('');
  const toggleInFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (visible) {
      void useRoomGroupsStore.getState().hydrate();
      setNewName('');
      setEditingId('');
      setEditingText('');
      setManagingGroupId('');
      toggleInFlightRef.current.clear();
    }
  }, [visible]);

  const isAssignMode = Boolean(memberId);
  const managingGroup = useMemo(
    () =>
      !isAssignMode && managingGroupId
        ? groups.find((g) => g.id === managingGroupId) || null
        : null,
    [groups, isAssignMode, managingGroupId],
  );
  const managingStats = useMemo(
    () => (managingGroup ? analyzeGroupMembers(managingGroup, followedMembers) : null),
    [followedMembers, managingGroup],
  );
  const sortedManageMembers = useMemo(() => {
    if (!managingGroup || !followedMembers) return [];
    const checked: RoomGroupMemberOption[] = [];
    const unchecked: RoomGroupMemberOption[] = [];
    for (const m of followedMembers) {
      if (matchMemberIdsAgainstGroup(managingGroup.memberIds, m.memberId, m.aliasIds)) {
        checked.push(m);
      } else {
        unchecked.push(m);
      }
    }
    return [...checked, ...unchecked];
  }, [followedMembers, managingGroup]);

  const handleCreate = async () => {
    const clean = newName.trim();
    if (!clean) return;
    const created = await createGroup(clean);
    if (!created) {
      showToast(t('分组数量已达上限或名称无效'));
      return;
    }
    setNewName('');
    if (memberId) {
      await toggleMemberInGroup(created.id, memberId, memberAliasIds);
      showToast(t('已创建分组并加入「{name}」', { name: created.name }));
    } else {
      showToast(t('已创建分组「{name}」', { name: created.name }));
    }
  };

  const handleToggleAssignGroup = async (group: RoomGroup) => {
    if (!memberId) return;
    const lockKey = `assign:${group.id}:${memberId}`;
    if (toggleInFlightRef.current.has(lockKey)) return;
    toggleInFlightRef.current.add(lockKey);
    try {
      const added = await toggleMemberInGroup(group.id, memberId, memberAliasIds);
      showToast(
        added
          ? t('已加入「{name}」', { name: group.name })
          : t('已移出「{name}」', { name: group.name }),
      );
    } finally {
      toggleInFlightRef.current.delete(lockKey);
    }
  };

  const handleToggleManageMember = async (group: RoomGroup, member: RoomGroupMemberOption) => {
    const lockKey = `member:${group.id}:${member.memberId}`;
    if (toggleInFlightRef.current.has(lockKey)) return;
    toggleInFlightRef.current.add(lockKey);
    try {
      await toggleMemberInGroup(group.id, member.memberId, member.aliasIds);
    } finally {
      toggleInFlightRef.current.delete(lockKey);
    }
  };

  const handlePruneStale = async () => {
    if (!managingGroup || !managingStats || managingStats.staleIds.length === 0) return;
    const removed = await pruneGroupMembers(managingGroup.id, managingStats.keepIds);
    if (removed > 0) {
      showToast(t('已清理 {count} 条未关注记录', { count: removed }));
    }
  };

  const confirmDelete = (g: RoomGroup) => {
    showDialog(t('删除分组'), t('确定删除分组「{name}」？（不会取消关注成员）', { name: g.name }), [
      { text: t('取消'), style: 'cancel' },
      {
        text: t('删除'),
        style: 'destructive',
        onPress: () => {
          void deleteGroup(g.id).then(() => {
            if (managingGroupId === g.id) setManagingGroupId('');
            onGroupDeleted?.(g.id);
          });
        },
      },
    ]);
  };

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => {
        if (managingGroup) {
          setManagingGroupId('');
        } else {
          onClose();
        }
      }}
    >
      <View style={styles.shade}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View
          style={[
            styles.panel,
            {
              backgroundColor: palette.surfaceElevated,
              paddingBottom: kbHeight > 0 ? kbHeight + 12 : Math.max(20, insets.bottom + 12),
            },
          ]}
        >
          <View style={[styles.handleBar, { backgroundColor: palette.fill3 }]} />
          <View style={styles.header}>
            {managingGroup ? (
              <TouchableOpacity
                onPress={() => setManagingGroupId('')}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel={t('返回分组列表')}
                style={styles.backBtn}
              >
                <MaterialCommunityIcons name="arrow-left" size={20} color={palette.label} />
              </TouchableOpacity>
            ) : null}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[styles.title, { color: palette.label }]} numberOfLines={1}>
                {managingGroup
                  ? t('{name} · 成员管理', { name: managingGroup.name })
                  : isAssignMode
                    ? t('设置分组 · {name}', { name: memberName || '' })
                    : t('管理房间分组')}
              </Text>
              {managingGroup && managingStats ? (
                <Text style={[styles.headerSubtitle, { color: palette.labelTertiary }]}>
                  {t('{count} 人', { count: managingStats.activeCount })}
                </Text>
              ) : null}
            </View>
            <TouchableOpacity
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={t('关闭')}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              style={styles.closeBtn}
            >
              <MaterialCommunityIcons name="close" size={22} color={palette.labelSecondary} />
            </TouchableOpacity>
          </View>

          {managingGroup && managingStats ? (
            <>
              {managingStats.staleIds.length > 0 ? (
                <View
                  style={[
                    styles.staleBanner,
                    {
                      backgroundColor: palette.fill2,
                      borderColor: palette.warning,
                    },
                  ]}
                >
                  <MaterialCommunityIcons
                    name="alert-circle-outline"
                    size={16}
                    color={palette.warning}
                  />
                  <Text
                    style={[styles.staleBannerText, { color: palette.labelSecondary }]}
                    numberOfLines={2}
                  >
                    {t('有 {count} 条未关注或已离队成员记录', {
                      count: managingStats.staleIds.length,
                    })}
                  </Text>
                  <ScalePressable
                    pressedScale={0.95}
                    onPress={() => void handlePruneStale()}
                    style={[styles.pruneBtn, { backgroundColor: palette.tintSoft }]}
                  >
                    <Text style={[styles.pruneBtnText, { color: palette.tint }]}>
                      {t('清理未关注')}
                    </Text>
                  </ScalePressable>
                </View>
              ) : null}

              {sortedManageMembers.length === 0 ? (
                <View style={styles.emptyBox}>
                  <MaterialCommunityIcons
                    name="account-group-outline"
                    size={34}
                    color={palette.labelTertiary}
                  />
                  <Text style={[styles.emptyText, { color: palette.labelTertiary }]}>
                    {t('暂无可管理的已关注成员')}
                  </Text>
                </View>
              ) : (
                <FlatList
                  data={sortedManageMembers}
                  keyExtractor={(m) => m.memberId}
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode="on-drag"
                  contentContainerStyle={styles.listContent}
                  renderItem={({ item: m }) => {
                    const checked = matchMemberIdsAgainstGroup(
                      managingGroup.memberIds,
                      m.memberId,
                      m.aliasIds,
                    );
                    return (
                      <ScalePressable
                        pressedScale={0.97}
                        onPress={() => void handleToggleManageMember(managingGroup, m)}
                        style={[
                          styles.groupRow,
                          {
                            backgroundColor: palette.fill2,
                            borderColor: checked ? palette.tint : palette.innerStroke,
                          },
                        ]}
                      >
                        <MaterialCommunityIcons
                          name={
                            checked ? 'checkbox-marked-circle' : 'checkbox-blank-circle-outline'
                          }
                          size={21}
                          color={checked ? palette.tint : palette.labelTertiary}
                        />
                        <Text
                          style={[styles.groupName, { color: palette.label }]}
                          numberOfLines={1}
                        >
                          {m.name}
                        </Text>
                        {m.team ? (
                          <Text
                            style={[styles.memberTeam, { color: palette.labelTertiary }]}
                            numberOfLines={1}
                          >
                            {m.team}
                          </Text>
                        ) : null}
                      </ScalePressable>
                    );
                  }}
                />
              )}
            </>
          ) : (
            <>
              <View style={styles.createRow}>
                <TextInput
                  value={newName}
                  onChangeText={setNewName}
                  placeholder={t('输入新分组名（如：主推、SNH48）')}
                  placeholderTextColor={palette.labelTertiary}
                  style={[
                    styles.createInput,
                    {
                      color: palette.label,
                      backgroundColor: palette.fill2,
                      borderColor: palette.innerStroke,
                    },
                  ]}
                  onSubmitEditing={() => void handleCreate()}
                  returnKeyType="done"
                />
                <ScalePressable
                  pressedScale={0.95}
                  onPress={() => void handleCreate()}
                  style={[styles.createBtn, { backgroundColor: palette.tint }]}
                >
                  <Text style={[styles.createBtnText, { color: palette.onTint }]}>{t('新建')}</Text>
                </ScalePressable>
              </View>

              {groups.length === 0 ? (
                <View style={styles.emptyBox}>
                  <MaterialCommunityIcons
                    name="folder-heart-outline"
                    size={34}
                    color={palette.labelTertiary}
                  />
                  <Text style={[styles.emptyText, { color: palette.labelTertiary }]}>
                    {t('暂无自定义分组，在上方新建后即可快速筛选房间')}
                  </Text>
                </View>
              ) : (
                <FlatList
                  data={groups}
                  keyExtractor={(g) => g.id}
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode="on-drag"
                  contentContainerStyle={styles.listContent}
                  renderItem={({ item }) => {
                    const checked = memberId
                      ? matchMemberIdsAgainstGroup(item.memberIds, memberId, memberAliasIds)
                      : false;
                    const isEditing = editingId === item.id;
                    const stats = analyzeGroupMembers(item, followedMembers);
                    const countLabel =
                      followedMembers && stats.staleIds.length > 0
                        ? t('{active} 人（另有 {stale} 人未关注）', {
                            active: stats.activeCount,
                            stale: stats.staleIds.length,
                          })
                        : t('{count} 人', { count: stats.activeCount });
                    return (
                      <View
                        style={[
                          styles.groupRow,
                          {
                            backgroundColor: palette.fill2,
                            borderColor: checked ? palette.tint : palette.innerStroke,
                          },
                        ]}
                      >
                        {isAssignMode ? (
                          <ScalePressable
                            pressedScale={0.97}
                            onPress={() => void handleToggleAssignGroup(item)}
                            style={styles.assignTap}
                          >
                            <MaterialCommunityIcons
                              name={
                                checked ? 'checkbox-marked-circle' : 'checkbox-blank-circle-outline'
                              }
                              size={21}
                              color={checked ? palette.tint : palette.labelTertiary}
                            />
                            <Text
                              style={[styles.groupName, { color: palette.label }]}
                              numberOfLines={1}
                            >
                              {item.name}
                            </Text>
                            <Text style={[styles.groupCount, { color: palette.labelTertiary }]}>
                              {countLabel}
                            </Text>
                          </ScalePressable>
                        ) : isEditing ? (
                          <View style={styles.editRow}>
                            <TextInput
                              value={editingText}
                              onChangeText={setEditingText}
                              style={[
                                styles.renameInput,
                                { color: palette.label, backgroundColor: palette.fill3 },
                              ]}
                              autoFocus
                              onSubmitEditing={() => {
                                void renameGroup(item.id, editingText);
                                setEditingId('');
                              }}
                            />
                            <ScalePressable
                              pressedScale={0.95}
                              onPress={() => {
                                void renameGroup(item.id, editingText);
                                setEditingId('');
                              }}
                              accessibilityRole="button"
                              accessibilityLabel={t('确认重命名')}
                              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                              style={[styles.iconBtn, { backgroundColor: palette.tintSoft }]}
                            >
                              <MaterialCommunityIcons name="check" size={17} color={palette.tint} />
                            </ScalePressable>
                          </View>
                        ) : (
                          <>
                            <TouchableOpacity
                              activeOpacity={followedMembers ? 0.7 : 1}
                              disabled={!followedMembers}
                              onPress={() => setManagingGroupId(item.id)}
                              style={styles.groupMeta}
                            >
                              <View style={styles.groupMetaText}>
                                <Text
                                  style={[styles.groupName, { color: palette.label }]}
                                  numberOfLines={1}
                                >
                                  {item.name}
                                </Text>
                                <Text
                                  style={[styles.groupCount, { color: palette.labelTertiary }]}
                                  numberOfLines={1}
                                >
                                  {countLabel}
                                </Text>
                              </View>
                            </TouchableOpacity>
                            {followedMembers ? (
                              <ScalePressable
                                pressedScale={0.92}
                                onPress={() => setManagingGroupId(item.id)}
                                accessibilityRole="button"
                                accessibilityLabel={t('成员管理')}
                                hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                                style={[styles.iconBtn, { backgroundColor: palette.tintSoft }]}
                              >
                                <MaterialCommunityIcons
                                  name="account-group-outline"
                                  size={16}
                                  color={palette.tint}
                                />
                              </ScalePressable>
                            ) : null}
                            <ScalePressable
                              pressedScale={0.92}
                              onPress={() => {
                                setEditingId(item.id);
                                setEditingText(item.name);
                              }}
                              accessibilityRole="button"
                              accessibilityLabel={t('重命名')}
                              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                              style={[styles.iconBtn, { backgroundColor: palette.fill3 }]}
                            >
                              <MaterialCommunityIcons
                                name="pencil-outline"
                                size={16}
                                color={palette.labelSecondary}
                              />
                            </ScalePressable>
                            <ScalePressable
                              pressedScale={0.92}
                              onPress={() => confirmDelete(item)}
                              accessibilityRole="button"
                              accessibilityLabel={t('删除分组')}
                              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                              style={styles.iconBtn}
                            >
                              <MaterialCommunityIcons
                                name="delete-outline"
                                size={17}
                                color={palette.danger}
                              />
                            </ScalePressable>
                          </>
                        )}
                      </View>
                    );
                  }}
                />
              )}
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  shade: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.48)',
    justifyContent: 'flex-end',
  },
  panel: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderCurve: 'continuous',
    paddingTop: 12,
    paddingHorizontal: 16,
    maxHeight: '86%',
    minHeight: '46%',
  },
  handleBar: {
    width: 38,
    height: 4,
    borderRadius: 2,
    borderCurve: 'continuous',
    alignSelf: 'center',
    marginBottom: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
    gap: 10,
  },
  backBtn: {
    minWidth: 38,
    minHeight: 38,
    alignItems: 'center',
    justifyContent: 'center',
    paddingRight: 2,
  },
  closeBtn: {
    minWidth: 38,
    minHeight: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 17,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  headerSubtitle: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    marginTop: 2,
  },
  staleBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 12,
  },
  staleBannerText: {
    flex: 1,
    fontSize: 12,
    fontFamily: fontFamily.system,
  },
  pruneBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    borderCurve: 'continuous',
  },
  pruneBtnText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  createRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },
  createInput: {
    flex: 1,
    height: 38,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    fontSize: 13,
    fontFamily: fontFamily.system,
  },
  createBtn: {
    height: 38,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  createBtnText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  listContent: {
    gap: 8,
    paddingBottom: 12,
  },
  groupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  assignTap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  groupMeta: {
    flex: 1,
    minWidth: 0,
  },
  groupMetaText: {
    gap: 2,
  },
  groupName: {
    flexShrink: 1,
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  groupCount: {
    fontSize: 12,
    fontFamily: fontFamily.system,
  },
  memberTeam: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    maxWidth: 110,
  },
  editRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  renameInput: {
    flex: 1,
    height: 34,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderCurve: 'continuous',
    fontSize: 13,
    fontFamily: fontFamily.system,
  },
  iconBtn: {
    minWidth: 38,
    minHeight: 38,
    borderRadius: 12,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 40,
    gap: 10,
  },
  emptyText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    textAlign: 'center',
  },
});

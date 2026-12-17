import React, { useEffect, useState } from 'react';
import { FlatList, Modal, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useI18n } from '../i18n';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { useRoomGroupsStore, type RoomGroup } from '../services/roomGroups';
import { useUiStore } from '../store';
import { fontFamily, usePalette } from '../theme';
import { showDialog } from './AppDialog';
import { ScalePressable } from './Motion';

export function RoomGroupsModal({
  visible,
  onClose,
  memberId,
  memberName,
  onGroupDeleted,
}: {
  visible: boolean;
  onClose: () => void;
  memberId?: string;
  memberName?: string;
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

  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState('');
  const [editingText, setEditingText] = useState('');

  useEffect(() => {
    if (visible) {
      void useRoomGroupsStore.getState().hydrate();
      setNewName('');
      setEditingId('');
      setEditingText('');
    }
  }, [visible]);

  const isAssignMode = Boolean(memberId);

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
      await toggleMemberInGroup(created.id, memberId);
      showToast(t('已创建分组并加入「{name}」', { name: created.name }));
    } else {
      showToast(t('已创建分组「{name}」', { name: created.name }));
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
      onRequestClose={onClose}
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
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[styles.title, { color: palette.label }]} numberOfLines={1}>
                {isAssignMode
                  ? t('设置分组 · {name}', { name: memberName || '' })
                  : t('管理推单分组')}
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <MaterialCommunityIcons name="close" size={22} color={palette.labelSecondary} />
            </TouchableOpacity>
          </View>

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
                const checked = memberId ? item.memberIds.includes(memberId) : false;
                const isEditing = editingId === item.id;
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
                        onPress={() => memberId && void toggleMemberInGroup(item.id, memberId)}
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
                          {t('{count} 人', { count: item.memberIds.length })}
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
                          style={[styles.iconBtn, { backgroundColor: palette.tintSoft }]}
                        >
                          <MaterialCommunityIcons name="check" size={16} color={palette.tint} />
                        </ScalePressable>
                      </View>
                    ) : (
                      <>
                        <View style={styles.groupMeta}>
                          <Text
                            style={[styles.groupName, { color: palette.label }]}
                            numberOfLines={1}
                          >
                            {item.name}
                          </Text>
                          <Text style={[styles.groupCount, { color: palette.labelTertiary }]}>
                            {t('{count} 人', { count: item.memberIds.length })}
                          </Text>
                        </View>
                        <ScalePressable
                          pressedScale={0.92}
                          onPress={() => {
                            setEditingId(item.id);
                            setEditingText(item.name);
                          }}
                          style={[styles.iconBtn, { backgroundColor: palette.fill3 }]}
                        >
                          <MaterialCommunityIcons
                            name="pencil-outline"
                            size={15}
                            color={palette.labelSecondary}
                          />
                        </ScalePressable>
                        <ScalePressable
                          pressedScale={0.92}
                          onPress={() => confirmDelete(item)}
                          style={styles.iconBtn}
                        >
                          <MaterialCommunityIcons
                            name="delete-outline"
                            size={16}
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
  title: {
    fontSize: 17,
    fontFamily: fontFamily.system,
    fontWeight: '700',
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
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  groupName: {
    flex: 1,
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  groupCount: {
    fontSize: 12,
    fontFamily: fontFamily.system,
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
    width: 30,
    height: 30,
    borderRadius: 10,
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

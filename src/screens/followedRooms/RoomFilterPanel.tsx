import React from 'react';
import { ScrollView, Text, View } from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { ScalePressable } from '../../components/Motion';
import type { Palette } from '../../theme/colors';
import type {
  RoomMessageDateFilter,
  RoomMessageNonAllType,
  RoomMessageTypeFilter,
} from '../../utils/roomTimeline';
import { styles } from './styles';

interface AvailableDateOption {
  key: string;
  label: string;
  count: number;
}

interface Props {
  typeOptions: ReadonlyArray<{ key: RoomMessageTypeFilter; label: string }>;
  dateOptions: ReadonlyArray<{ key: RoomMessageDateFilter; label: string }>;
  availableDates: ReadonlyArray<AvailableDateOption>;
  selectedTypes: ReadonlyArray<RoomMessageNonAllType>;
  selectedDate: RoomMessageDateFilter;
  typeCounts: Record<RoomMessageTypeFilter, number>;
  isSpecificDateActive: boolean;
  customDateChipLabel: string;
  hasActiveFilters: boolean;
  palette: Palette;
  resetLabel: string;
  onToggleType: (key: RoomMessageTypeFilter) => void;
  onSelectDate: (key: RoomMessageDateFilter) => void;
  onOpenCalendar: () => void;
  onReset: () => void;
}

export const RoomFilterPanel = React.memo(function RoomFilterPanel({
  typeOptions,
  dateOptions,
  availableDates,
  selectedTypes,
  selectedDate,
  typeCounts,
  isSpecificDateActive,
  customDateChipLabel,
  hasActiveFilters,
  palette,
  resetLabel,
  onToggleType,
  onSelectDate,
  onOpenCalendar,
  onReset,
}: Props) {
  return (
    <View style={styles.roomTypeFilterWrap}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.roomTypeFilterScroll}
      >
        {typeOptions.map((opt) => {
          const active =
            opt.key === 'all' ? selectedTypes.length === 0 : selectedTypes.includes(opt.key);
          const cnt = typeCounts[opt.key];
          return (
            <ScalePressable
              key={opt.key}
              activeOpacity={0.72}
              hitSlop={{ top: 5, bottom: 5, left: 4, right: 4 }}
              onPress={() => onToggleType(opt.key)}
              style={[
                styles.roomTypeFilterChip,
                {
                  backgroundColor: active ? palette.tint : palette.surface,
                  borderColor: active ? palette.tint : palette.innerStroke,
                },
              ]}
            >
              <Text
                style={[
                  styles.roomTypeFilterChipText,
                  { color: active ? palette.onTint : palette.labelSecondary },
                ]}
              >
                {cnt > 0 ? `${opt.label} ${cnt}` : opt.label}
              </Text>
            </ScalePressable>
          );
        })}
      </ScrollView>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.roomTypeFilterScroll}
      >
        <ScalePressable
          key="__calendar_jump__"
          activeOpacity={0.72}
          hitSlop={{ top: 5, bottom: 5, left: 4, right: 4 }}
          onPress={onOpenCalendar}
          style={[
            styles.roomDateFilterChip,
            {
              flexDirection: 'row',
              gap: 4,
              backgroundColor: isSpecificDateActive ? palette.tint : palette.surface,
              borderColor: isSpecificDateActive ? palette.tint : palette.innerStroke,
            },
          ]}
        >
          <MaterialCommunityIcons
            name="calendar-month-outline"
            size={12}
            color={isSpecificDateActive ? palette.onTint : palette.tint}
          />
          <Text
            style={[
              styles.roomDateFilterChipText,
              { color: isSpecificDateActive ? palette.onTint : palette.tint },
            ]}
          >
            {customDateChipLabel}
          </Text>
        </ScalePressable>
        {dateOptions.map((opt) => {
          const active = selectedDate === opt.key;
          return (
            <ScalePressable
              key={opt.key}
              activeOpacity={0.72}
              hitSlop={{ top: 5, bottom: 5, left: 4, right: 4 }}
              onPress={() => onSelectDate(opt.key)}
              style={[
                styles.roomDateFilterChip,
                {
                  backgroundColor: active ? palette.tint : palette.surface,
                  borderColor: active ? palette.tint : palette.innerStroke,
                },
              ]}
            >
              <Text
                style={[
                  styles.roomDateFilterChipText,
                  { color: active ? palette.onTint : palette.labelSecondary },
                ]}
              >
                {opt.label}
              </Text>
            </ScalePressable>
          );
        })}
        {availableDates.map((d) => {
          const active = selectedDate === d.key;
          return (
            <ScalePressable
              key={d.key}
              activeOpacity={0.72}
              hitSlop={{ top: 5, bottom: 5, left: 4, right: 4 }}
              onPress={() => onSelectDate(d.key)}
              style={[
                styles.roomDateFilterChip,
                {
                  backgroundColor: active ? palette.tint : palette.surface,
                  borderColor: active ? palette.tint : palette.innerStroke,
                },
              ]}
            >
              <Text
                style={[
                  styles.roomDateFilterChipText,
                  { color: active ? palette.onTint : palette.labelSecondary },
                ]}
              >
                {`${d.label} ${d.count}`}
              </Text>
            </ScalePressable>
          );
        })}
        {hasActiveFilters ? (
          <ScalePressable
            key="__reset__"
            activeOpacity={0.72}
            hitSlop={{ top: 5, bottom: 5, left: 4, right: 4 }}
            onPress={onReset}
            style={[
              styles.roomDateFilterChip,
              {
                backgroundColor: palette.tintSoft,
                borderColor: palette.tint,
              },
            ]}
          >
            <Text style={[styles.roomDateFilterChipText, { color: palette.tint }]}>
              {resetLabel}
            </Text>
          </ScalePressable>
        ) : null}
      </ScrollView>
    </View>
  );
});

export default RoomFilterPanel;

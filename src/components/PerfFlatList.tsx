import React, { forwardRef } from 'react';
import { FlatList, FlatListProps, Platform } from 'react-native';

const PERF_DEFAULTS = {
  initialNumToRender: 6,
  maxToRenderPerBatch: 5,
  updateCellsBatchingPeriod: 32,
  windowSize: 7,

  removeClippedSubviews: false,
  showsVerticalScrollIndicator: false,
};

function PerfFlatListInner<T>(props: FlatListProps<T>, ref: React.ForwardedRef<FlatList<T>>) {
  return (
    <FlatList
      ref={ref}
      {...PERF_DEFAULTS}
      {...props}
      keyboardDismissMode={
        props.keyboardDismissMode ?? (Platform.OS === 'ios' ? 'interactive' : 'on-drag')
      }
      keyboardShouldPersistTaps={props.keyboardShouldPersistTaps ?? 'handled'}
    />
  );
}

export const PerfFlatList = forwardRef(PerfFlatListInner) as <T>(
  props: FlatListProps<T> & { ref?: React.Ref<FlatList<T>> },
) => React.ReactElement;

export default PerfFlatList;

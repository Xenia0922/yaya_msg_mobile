import React, { forwardRef, useCallback, useEffect, useRef } from 'react';
import { FlatList, FlatListProps, Platform } from 'react-native';
import { setBlurFreeze } from '../utils/blurFreeze';

const PERF_DEFAULTS = {
  initialNumToRender: 6,
  maxToRenderPerBatch: 5,
  updateCellsBatchingPeriod: 32,
  windowSize: 7,

  removeClippedSubviews: false,
  showsVerticalScrollIndicator: false,
};

let nextScrollFreezeId = 1;

function PerfFlatListInner<T>(props: FlatListProps<T>, ref: React.ForwardedRef<FlatList<T>>) {
  const {
    onScrollBeginDrag,
    onScrollEndDrag,
    onMomentumScrollBegin,
    onMomentumScrollEnd,
    ...rest
  } = props;
  const freezeBlurEnabled = Platform.OS === 'android' && !props.horizontal;
  const freezeKeyRef = useRef<string | null>(null);
  if (freezeBlurEnabled && !freezeKeyRef.current) {
    freezeKeyRef.current = `list-scroll-${nextScrollFreezeId++}`;
  }

  useEffect(() => {
    const key = freezeKeyRef.current;
    return () => {
      if (key) setBlurFreeze(key, false);
    };
  }, []);

  const handleScrollBeginDrag = useCallback<NonNullable<FlatListProps<T>['onScrollBeginDrag']>>(
    (e) => {
      if (freezeKeyRef.current) setBlurFreeze(freezeKeyRef.current, true, 5000);
      onScrollBeginDrag?.(e);
    },
    [onScrollBeginDrag],
  );

  const handleScrollEndDrag = useCallback<NonNullable<FlatListProps<T>['onScrollEndDrag']>>(
    (e) => {
      if (freezeKeyRef.current) setBlurFreeze(freezeKeyRef.current, true, 120);
      onScrollEndDrag?.(e);
    },
    [onScrollEndDrag],
  );

  const handleMomentumScrollBegin = useCallback<
    NonNullable<FlatListProps<T>['onMomentumScrollBegin']>
  >(
    (e) => {
      if (freezeKeyRef.current) setBlurFreeze(freezeKeyRef.current, true, 2400);
      onMomentumScrollBegin?.(e);
    },
    [onMomentumScrollBegin],
  );

  const handleMomentumScrollEnd = useCallback<NonNullable<FlatListProps<T>['onMomentumScrollEnd']>>(
    (e) => {
      if (freezeKeyRef.current) setBlurFreeze(freezeKeyRef.current, false);
      onMomentumScrollEnd?.(e);
    },
    [onMomentumScrollEnd],
  );

  if (!freezeBlurEnabled) {
    return <FlatList ref={ref} {...PERF_DEFAULTS} {...props} />;
  }

  return (
    <FlatList
      ref={ref}
      {...PERF_DEFAULTS}
      {...rest}
      onScrollBeginDrag={handleScrollBeginDrag}
      onScrollEndDrag={handleScrollEndDrag}
      onMomentumScrollBegin={handleMomentumScrollBegin}
      onMomentumScrollEnd={handleMomentumScrollEnd}
    />
  );
}

export const PerfFlatList = forwardRef(PerfFlatListInner) as <T>(
  props: FlatListProps<T> & { ref?: React.Ref<FlatList<T>> },
) => React.ReactElement;

export default PerfFlatList;

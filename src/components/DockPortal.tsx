import React, { useSyncExternalStore } from 'react';
import { AppTabBar, type TabBarItem } from './AppTabBar';
import { FloatingTopDockBar, type TopDockEntry } from './FloatingTopDockBar';

export interface BottomDockState {
  items: TabBarItem[];
  activeKey: string;
  onSelect: (key: string) => void;
  hidden: boolean;
}

let bottomDockState: BottomDockState | null = null;
const bottomListeners = new Set<() => void>();

export function setBottomDockState(next: BottomDockState | null) {
  bottomDockState = next;
  for (const listener of bottomListeners) listener();
}

function subscribeBottomDock(listener: () => void) {
  bottomListeners.add(listener);
  return () => {
    bottomListeners.delete(listener);
  };
}

function getBottomDockSnapshot() {
  return bottomDockState;
}

export function useBottomDockVisible(): boolean {
  const state = useSyncExternalStore(
    subscribeBottomDock,
    getBottomDockSnapshot,
    getBottomDockSnapshot,
  );
  return Boolean(state && !state.hidden);
}

export const BottomDockHost = React.memo(function BottomDockHost() {
  const state = useSyncExternalStore(
    subscribeBottomDock,
    getBottomDockSnapshot,
    getBottomDockSnapshot,
  );
  return state ? (
    <AppTabBar
      items={state.items}
      activeKey={state.activeKey}
      onSelect={state.onSelect}
      hidden={state.hidden}
    />
  ) : null;
});

const topDockMap = new Map<string, TopDockEntry>();
let topDockSnapshot: TopDockEntry[] = [];
let lastActiveTopDock: TopDockEntry | null = null;
const topListeners = new Set<() => void>();

function emitTopDock() {
  topDockSnapshot = Array.from(topDockMap.values());
  if (topDockSnapshot.length > 0) {
    lastActiveTopDock = topDockSnapshot[topDockSnapshot.length - 1];
  }
  for (const listener of topListeners) listener();
}

export function setTopDockEntry(id: string, entry: TopDockEntry) {
  topDockMap.set(id, entry);
  emitTopDock();
}

export function removeTopDockEntry(id: string) {
  if (topDockMap.delete(id)) emitTopDock();
}

function subscribeTopDock(listener: () => void) {
  topListeners.add(listener);
  return () => {
    topListeners.delete(listener);
  };
}

function getTopDockSnapshot() {
  return topDockSnapshot;
}

export const TopDockHost = React.memo(function TopDockHost() {
  const entries = useSyncExternalStore(subscribeTopDock, getTopDockSnapshot, getTopDockSnapshot);
  const active = entries[entries.length - 1] ?? null;
  if (active) {
    return <FloatingTopDockBar entry={active} />;
  }
  if (lastActiveTopDock) {
    return <FloatingTopDockBar entry={{ ...lastActiveTopDock, hidden: true }} />;
  }
  return null;
});

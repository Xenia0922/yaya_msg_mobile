export interface IdleHandle {
  cancel: () => void;
}

interface IdleGlobal {
  requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number;
  cancelIdleCallback?: (id: number) => void;
  requestAnimationFrame?: (callback: () => void) => number;
  cancelAnimationFrame?: (id: number) => void;
}

const IDLE_TIMEOUT_MS = 1200;

export function runWhenIdle(fn: () => void, delayMs = 0): IdleHandle {
  const g = globalThis as unknown as IdleGlobal;
  let cancelled = false;
  let delayTimer: ReturnType<typeof setTimeout> | null = null;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let idleId: number | null = null;
  let rafId1: number | null = null;
  let rafId2: number | null = null;

  const scheduleIdle = () => {
    if (cancelled) return;

    if (typeof g.requestIdleCallback === 'function') {
      idleId = g.requestIdleCallback(
        () => {
          idleId = null;
          if (!cancelled) fn();
        },
        { timeout: IDLE_TIMEOUT_MS },
      );
      return;
    }

    if (typeof g.requestAnimationFrame === 'function') {
      const raf = g.requestAnimationFrame;
      rafId1 = raf(() => {
        rafId1 = null;
        if (cancelled) return;
        rafId2 = raf(() => {
          rafId2 = null;
          if (cancelled) return;
          flushTimer = setTimeout(() => {
            flushTimer = null;
            if (!cancelled) fn();
          }, 0);
        });
      });
      return;
    }

    flushTimer = setTimeout(() => {
      flushTimer = null;
      if (!cancelled) fn();
    }, 0);
  };

  if (delayMs > 0) {
    delayTimer = setTimeout(() => {
      delayTimer = null;
      scheduleIdle();
    }, delayMs);
  } else {
    scheduleIdle();
  }

  return {
    cancel: () => {
      cancelled = true;
      if (delayTimer !== null) {
        clearTimeout(delayTimer);
        delayTimer = null;
      }
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (idleId !== null && typeof g.cancelIdleCallback === 'function') {
        g.cancelIdleCallback(idleId);
        idleId = null;
      }
      if (rafId1 !== null && typeof g.cancelAnimationFrame === 'function') {
        g.cancelAnimationFrame(rafId1);
        rafId1 = null;
      }
      if (rafId2 !== null && typeof g.cancelAnimationFrame === 'function') {
        g.cancelAnimationFrame(rafId2);
        rafId2 = null;
      }
    },
  };
}

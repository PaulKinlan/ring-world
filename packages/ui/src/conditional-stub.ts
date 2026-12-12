// Conditional lazy-panel stubbing & viewport/input triggers (#4765, #5374).
// Separated from `lazy.ts` so trigger-driven panels (`perf-hud`, `atlas`, `survey-readout`,
// `mobile-menu`, `touch-controls`, `waypoints`, `discovery-toast`, `errors`) stay out of
// cold-boot chunks while obeying per-file line budgets.
import type { ObsRecord } from '@arcward/core';
import type { Panel, PanelArea, PanelContext, PanelInstance, UiApi, UiState } from './types.ts';

export interface LazySlotHandlers {
  readonly isDestroyed: () => boolean;
  readonly onMounted: (panel: Panel, inst: PanelInstance) => void;
  readonly onLoadError: (err: unknown) => void;
  readonly onMountError: (err: unknown) => void;
}

interface ConditionalWhenContext {
  readonly win: Window | null;
  readonly el: HTMLElement;
  readonly hudShown: boolean;
}

interface ConditionalTriggerContext {
  readonly doc: Document;
  readonly el: HTMLElement;
  readonly probe: () => void;
}

export interface ConditionalPanelSpec {
  readonly id: string;
  readonly area: PanelArea;
  readonly order: number;
  readonly devOnly?: boolean;
  readonly toggled?: boolean;
  readonly bufferRecords?: 'errors' | 'perf';
  readonly when: (api: UiApi, state: Readonly<UiState>, extra?: ConditionalWhenContext) => boolean;
  readonly attachTriggers?: (ctx: ConditionalTriggerContext) => () => void;
  readonly load: () => Promise<{ readonly default: Panel }>;
}

export interface ConditionalSlot {
  readonly panelInst: PanelInstance;
  /** Checks `spec.when(api, state, extra)` and starts loading when active. Returns false once settled. */
  readonly check: () => boolean;
}

const MAX_BUFFERED_ERROR_RECORDS = 20;
const MAX_BUFFERED_PERF_RECORDS = 128;

export function destroySafely(inst: PanelInstance | undefined): void {
  try {
    inst?.destroy?.();
  } catch {
    // Ignore teardown errors if host destroyed mid-mount.
  }
}

export function startPanelLoad(
  load: () => Promise<{ readonly default: Panel }>,
  isInactive: () => boolean,
  onLoaded: (panel: Panel) => void,
  onError: (err: unknown) => void,
): void {
  load().then(
    (mod) => {
      if (isInactive()) return;
      onLoaded(mod.default);
    },
    (err) => {
      if (!isInactive()) onError(err);
    },
  );
}

export function isCoarsePointerDevice(win: Window | null): boolean {
  if (!win || typeof win !== 'object') return false;
  try {
    return win.matchMedia?.('(pointer: coarse)')?.matches === true;
  } catch {
    return false;
  }
}

export function isPhoneViewportActive(win: Window | null): boolean {
  if (!win || !isCoarsePointerDevice(win)) return false;
  try {
    const w = win.innerWidth;
    const h = win.innerHeight;
    return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && Math.min(w, h) < 500;
  } catch {
    return false;
  }
}

export function attachPhoneLayoutTriggers({ doc, probe }: ConditionalTriggerContext): () => void {
  const win = doc.defaultView;
  if (!win || typeof win.addEventListener !== 'function') return () => {};
  let coarse: MediaQueryList | undefined;
  try {
    coarse = win.matchMedia?.('(pointer: coarse)');
  } catch {
    coarse = undefined;
  }
  win.addEventListener('resize', probe, { passive: true });
  try {
    coarse?.addEventListener?.('change', probe);
  } catch {
    // Ignore non-standard MediaQueryList implementations.
  }
  return () => {
    win.removeEventListener('resize', probe);
    try {
      coarse?.removeEventListener?.('change', probe);
    } catch {
      // Ignore cleanup errors.
    }
  };
}

export function attachTouchControlsTriggers({
  doc,
  el,
  probe,
}: ConditionalTriggerContext): () => void {
  const win = doc.defaultView;
  let coarse: MediaQueryList | undefined;
  try {
    coarse = win?.matchMedia?.('(pointer: coarse)');
  } catch {
    coarse = undefined;
  }
  const onPointerDown = (e: Event) => {
    if ((e as PointerEvent).pointerType !== 'touch') return;
    if (el.dataset) el.dataset.awTouchSeen = '1';
    probe();
  };
  try {
    doc.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
  } catch {
    // Ignore minimal docs.
  }
  try {
    coarse?.addEventListener?.('change', probe);
  } catch {
    // Ignore non-standard MediaQueryList implementations.
  }
  return () => {
    try {
      doc.removeEventListener('pointerdown', onPointerDown, { capture: true });
    } catch {
      // Ignore cleanup errors.
    }
    try {
      coarse?.removeEventListener?.('change', probe);
    } catch {
      // Ignore cleanup errors.
    }
  };
}

/**
 * Installs a hidden placeholder for a state/api-gated panel until `spec.when(ctx.api, ctx.state)`
 * turns true, keeping gated bundles out of bare `/` boot while replaying buffered records cleanly.
 */
export function installConditionalStub(
  spec: ConditionalPanelSpec,
  ctx: PanelContext,
  handlers: LazySlotHandlers,
  options?: { readonly getHudShown?: () => boolean; readonly onTriggerProbe?: () => void },
): ConditionalSlot {
  let cancelled = false;
  let loading = false;
  let mounted = false;
  let hasVisibleUpdate = false;
  let desiredVisible = Boolean(options?.getHudShown?.() ?? ctx.api.dev);
  const bufferedRecords: ObsRecord[] = [];
  const recordMode = spec.bufferRecords ?? (spec.devOnly ? 'errors' : undefined);
  let detachTriggers: (() => void) | undefined;

  const stopTriggers = () => {
    const fn = detachTriggers;
    detachTriggers = undefined;
    try {
      fn?.();
    } catch {
      // Ignore teardown errors.
    }
  };

  if (spec.attachTriggers) {
    try {
      detachTriggers = spec.attachTriggers({
        doc: ctx.el.ownerDocument,
        el: ctx.el,
        probe: () => {
          if (cancelled || loading || mounted || handlers.isDestroyed()) return;
          if (check()) return;
          options?.onTriggerProbe?.();
        },
      });
    } catch {
      detachTriggers = undefined;
    }
  }

  const mountLoadedPanel = (realPanel: Panel) => {
    if (cancelled || mounted || handlers.isDestroyed()) return;
    mounted = true;
    stopTriggers();
    const toggledShow = hasVisibleUpdate
      ? desiredVisible
      : Boolean(options?.getHudShown?.() ?? ctx.api.dev);
    ctx.el.hidden = spec.toggled ? !toggledShow : false;

    let inst: PanelInstance | undefined;
    try {
      inst = realPanel.mount(ctx) ?? {};
    } catch (err) {
      bufferedRecords.length = 0;
      handlers.onMountError(err);
      return;
    }

    if (cancelled || handlers.isDestroyed()) {
      bufferedRecords.length = 0;
      destroySafely(inst);
      return;
    }

    if (spec.toggled && hasVisibleUpdate) {
      try {
        inst.setVisible?.(desiredVisible);
      } catch {
        // Isolate pre-mount visibility replay errors.
      }
    }

    if (bufferedRecords.length > 0) {
      const replay = bufferedRecords.splice(0, bufferedRecords.length);
      try {
        inst.records?.(replay);
      } catch {
        // Isolate pre-mount record replay errors.
      }
    }

    handlers.onMounted(realPanel, inst);
  };

  const check = (): boolean => {
    if (cancelled || mounted || handlers.isDestroyed()) return false;
    if (loading) return false;

    let active = false;
    try {
      active = Boolean(
        spec.when(ctx.api, ctx.state, {
          win: ctx.el.ownerDocument.defaultView ?? null,
          el: ctx.el,
          hudShown: Boolean(options?.getHudShown?.() ?? ctx.api.dev),
        }),
      );
    } catch {
      return true;
    }
    if (!active) return true;

    loading = true;
    stopTriggers();
    startPanelLoad(
      spec.load,
      () => cancelled || mounted || handlers.isDestroyed(),
      mountLoadedPanel,
      (err) => {
        bufferedRecords.length = 0;
        handlers.onLoadError(err);
      },
    );
    return false;
  };

  return {
    panelInst: {
      setVisible(show) {
        if (cancelled || mounted || handlers.isDestroyed()) return;
        hasVisibleUpdate = true;
        desiredVisible = show;
        if (show) check();
      },
      records(records) {
        if (!recordMode || cancelled || mounted || handlers.isDestroyed()) return;
        const max = recordMode === 'perf' ? MAX_BUFFERED_PERF_RECORDS : MAX_BUFFERED_ERROR_RECORDS;
        for (const r of records) {
          if (!r) continue;
          if (recordMode === 'errors' && r.k !== 'error') continue;
          if (bufferedRecords.length >= max) bufferedRecords.shift();
          bufferedRecords.push(r);
        }
      },
      destroy() {
        if (cancelled) return;
        cancelled = true;
        stopTriggers();
        bufferedRecords.length = 0;
      },
    },
    check,
  };
}

// Lazy-loaded `?flags=digging` main-thread controller wiring `@arcward/sim` terrain digging,
// `@arcward/worldgen` `VolumeStore` + `fillPaddedChunk`, auto-discovered `MessagePort` chunk
// streaming into `DiggingPass`, OPFS/IDB/memory per-ring edit-log persistence, conflict-free
// `KeyQ` / `Shift+Q` hotkeys, ARIA `aria-live="polite"` feedback, and `obs` telemetry.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  createWorld,
  DIGGING_FLAG,
  type DigBrushPatch,
  type DigBrushTool,
  drainDirtyChunks,
  getActiveDigVolume,
  getDiggingState,
  MAX_DIG_RADIUS_M,
  MIN_DIG_RADIUS_M,
  setDigBrush,
  setWorldDigging,
  TICK_HZ,
  teleport,
  type World,
} from '@arcward/sim';
import type { PaddedChunkField, RingContext } from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { isSharedEditsBridgeActive } from '../shared-edits/player-tools.ts';
import { SHARED_EDITS_DELTA_EVENT } from '../shared-edits/types.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { DIG_HOTKEY_CODE, shouldIgnoreDiggingHotkey } from '../skeleton/digging-hotkey.ts';
import { resolveDigAimHit } from './aim.ts';
import {
  type ApplyOpsHost,
  executeApplyDigOp,
  executeClearAllDig,
  executeDigAtView,
  executeUndoDig,
} from './boot/apply-ops.ts';
import { mountDiggingHud } from './boot/hud.ts';
import {
  computeDigAimStatus,
  refreshDiggingHudUi,
  updateDiggingReticle,
} from './boot/hud-state.ts';
import {
  drainAndSyncDirtyChunks,
  handleDigRingChange,
  handleWorkerDigPatch,
  loadPersistedRing,
  resetWorldVolume,
} from './boot/sync-ops.ts';
import {
  type AttachDiggingOptions,
  BRUSH_KINDS,
  DEFAULT_WEB_DIG_RADIUS_M,
  DEFAULT_WEB_DIG_STRENGTH,
  DIG_RETICLE_FLASH_MS,
  type DiggingController,
  type DiggingControllerStats,
  type DigHudHandles,
  isFinitePos,
} from './boot/types.ts';
import {
  DIG_HOW_TO_HINT,
  DIG_SALVAGE_YIELD_EVENT,
  DIG_STRATA_GENERATORS,
  type DigGeneratorStrataProfile,
  type DigSalvageYieldDetail,
  hasCuratedWebDigStrataProfile,
  isWebDigPosOnOptionBWindow,
  resolveWebDigOptionBBandPairs,
  resolveWebDigStrataProfile,
  shouldCloseDiggingOnEscape,
  type WebDigStratum,
} from './excavation-bridge.ts';
import { createDiggingRenderSender, type DiggingRenderSender } from './render-bridge.ts';
import { DiggingSharedSync } from './shared-sync.ts';
import { createDiggingSimSender, type DiggingSimSender } from './sim-bridge.ts';
import { createDiggingStore, type DiggingPersistedEntry, type DiggingRingSave } from './store.ts';

export { DIGGING_HUD_CSS, DIGGING_HUD_STYLE_ID } from './boot/hud.ts';
export {
  type AttachDiggingOptions,
  DEFAULT_WEB_DIG_RADIUS_M,
  DEFAULT_WEB_DIG_STRENGTH,
  DIG_MISS_LABEL,
  DIG_RETICLE_FLASH_MS,
  DIGGING_STATE_EVENT,
  type DigAimStatus,
  type DiggingController,
  type DiggingControllerStats,
  type DiggingRenderSyncBatch,
} from './boot/types.ts';
export {
  createDiggingSimSender,
  type DiggingSimPortMessage,
  type DiggingSimPortPayload,
  type DiggingSimSender,
  isDiggingSimPortMessage,
} from './sim-bridge.ts';
export {
  DIG_HOTKEY_CODE,
  DIG_HOW_TO_HINT,
  DIG_SALVAGE_YIELD_EVENT,
  DIG_STRATA_GENERATORS,
  type DigGeneratorStrataProfile,
  type DigSalvageYieldDetail,
  hasCuratedWebDigStrataProfile,
  isWebDigPosOnOptionBWindow,
  resolveDigAimHit,
  resolveWebDigOptionBBandPairs,
  resolveWebDigStrataProfile,
  shouldCloseDiggingOnEscape,
  shouldIgnoreDiggingHotkey,
  type WebDigStratum,
};

/**
 * Attaches the `?flags=digging` main-thread simulation, OPFS edit-log store,
 * `MessagePort` `DiggingPass` chunk bridge, conflict-free `KeyQ`/`Shift+Q` controls,
 * and `aria-live="polite"` status feedback cleanly to `app`.
 */
export function attachDiggingBridge(
  app: Pick<App, 'spec' | 'sim' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> & {
    readonly address?: App['address'];
  },
  opts: AttachDiggingOptions = {},
): DiggingController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const nowMs = opts.nowMs ?? (() => Date.now());
  const ownsStore = opts.store === undefined;
  const store = opts.store ?? createDiggingStore(opts);
  const ownsSender = opts.renderSender === undefined && opts.renderPort != null;
  const renderSender: DiggingRenderSender | null =
    opts.renderSender ?? (opts.renderPort ? createDiggingRenderSender(opts.renderPort) : null);
  const ownsSimSender = opts.simSender === undefined && opts.simPort != null;
  const cursor = { command: 0, revision: 0 };
  const simSender: DiggingSimSender | null =
    opts.simSender ?? (opts.simPort ? createDiggingSimSender(opts.simPort, cursor) : null);

  const world: World = createWorld([DIGGING_FLAG]);
  setWorldDigging(world, true);
  setDigBrush(world, {
    radiusM: DEFAULT_WEB_DIG_RADIUS_M,
    strength: DEFAULT_WEB_DIG_STRENGTH,
  });

  const startMs = nowMs();
  let tickBase = 0;
  let stopped = false;
  let loadGen = 0;
  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = activeSpec ? ringKey(activeSpec) : '';
  let cachedCtxSpec: RingSpec | undefined;
  let cachedCtx: RingContext | null = null;
  let paddedScratch: PaddedChunkField | undefined;
  const syncedColumnCompanions = new Map<string, Set<string>>();

  let panelOpen = false;
  let seamOverlay = false;
  let lastMessage = '';
  let lastReason: string | null = null;
  let lastSalvageYield: DigSalvageYieldDetail | null = null;
  let persistedEntries: DiggingPersistedEntry[] = [];
  let nextPersistedSeq = 1;
  let dirtyPersistence = false;
  let fallbackView: { readonly pos: RingPos; readonly look: readonly [number, number] } | null =
    null;

  let hudHandles: DigHudHandles | null = null;
  let reticleFlashTimer: ReturnType<typeof setTimeout> | null = null;

  const getContext = (spec: RingSpec): RingContext | null => {
    if (cachedCtxSpec === spec) return cachedCtx;
    cachedCtxSpec = spec;
    try {
      cachedCtx = sharedMainRingContext(spec);
    } catch {
      cachedCtx = null;
    }
    return cachedCtx;
  };

  const elapsedSessionTicks = (): number =>
    Math.floor(Math.max(0, nowMs() - startMs) * (TICK_HZ / 1000));

  const syncWorldView = (): void => {
    const view = app.readCurrentView?.() ?? app.readLiveView?.() ?? fallbackView;
    if (view && isFinitePos(view.pos)) {
      const yaw = Number.isFinite(view.look?.[0]) ? (view.look[0] as number) : world.view.yaw;
      const pitch = Number.isFinite(view.look?.[1]) ? (view.look[1] as number) : world.view.pitch;
      teleport(world, view.pos, [yaw, pitch]);
    }
    const targetTick = tickBase + elapsedSessionTicks();
    if (targetTick > world.tick) {
      world.tick = targetTick;
    }
  };

  const buildStats = (): DiggingControllerStats => {
    const rt = getDiggingState(world);
    const active = getActiveDigVolume(world);
    return {
      active: Boolean(activeSpec),
      ringKey: activeRingKey,
      panelOpen,
      seamOverlay,
      tool: { ...rt.tool },
      editCount: persistedEntries.length,
      undoDepth: rt.log.length,
      editedChunkCount: active ? active.store.editedChunkCount : 0,
      volumeByteLength: active ? active.store.byteLength : 0,
      totalFoundationHits: rt.totalFoundationHits,
      lastMessage,
      lastReason,
    };
  };

  const computeAimStatus = () =>
    computeDigAimStatus(world, stopped, activeSpec, syncWorldView, getContext);

  const triggerReticleFlash = (): void => {
    if (!hudHandles || !panelOpen) return;
    hudHandles.reticleEl.setAttribute('data-flash', 'true');
    if (reticleFlashTimer !== null) {
      clearTimeout(reticleFlashTimer);
      reticleFlashTimer = null;
    }
    const timer = setTimeout(() => {
      reticleFlashTimer = null;
      if (!stopped && hudHandles) {
        hudHandles.reticleEl.setAttribute('data-flash', 'false');
      }
    }, DIG_RETICLE_FLASH_MS);
    (timer as { unref?: () => void }).unref?.();
    reticleFlashTimer = timer;
  };

  const refreshUi = (): void =>
    refreshDiggingHudUi(hudHandles, doc, buildStats(), activeSpec, lastMessage, computeAimStatus);

  const announce = (msg: string): void => {
    lastMessage = msg;
    opts.onStatusMessage?.(msg);
    refreshUi();
  };

  const persistCurrentRing = (): void => {
    if (stopped || activeRingKey.length === 0 || sharedSync.active) return;
    dirtyPersistence = false;
    const rt = getDiggingState(world);
    const record: DiggingRingSave = {
      version: 1,
      ringKey: activeRingKey,
      updatedAtMs: Math.max(0, Math.round(nowMs())),
      tool: { ...rt.tool },
      entries: persistedEntries.slice(),
    };
    store.save(record);
  };

  const syncDirtyChunks = (): void =>
    drainAndSyncDirtyChunks({
      stopped,
      activeSpec,
      activeRingKey,
      world,
      renderSender,
      syncedColumnCompanions,
      getContext,
      getPaddedScratch: () => paddedScratch,
      setPaddedScratch: (next) => {
        paddedScratch = next;
      },
      drainDirtyChunks,
      onRenderSync: opts.onRenderSync,
    });

  const onDigPatch = ({ data }: MessageEvent): void =>
    handleWorkerDigPatch({
      data,
      stopped,
      activeSpec,
      activeRingKey,
      world,
      cursor,
      persistedEntries,
      allocatePersistedSeq: () => nextPersistedSeq++,
      persistCurrentRing,
      syncDirtyChunks,
      refreshUi,
    });

  if (ownsSimSender) {
    opts.simPort?.addEventListener('message', onDigPatch);
    opts.simPort?.start();
  }

  const resetWorldVolumeForRing = (
    spec: RingSpec,
    spawn?: RingPos,
    look?: readonly [number, number],
  ): void =>
    resetWorldVolume(
      world,
      spec,
      fallbackView,
      () => app.readCurrentView?.() ?? app.readLiveView?.(),
      spawn,
      look,
    );

  const loadRingAsync = (spec: RingSpec, rk: string, gen: number): Promise<void> =>
    loadPersistedRing({
      spec,
      rk,
      gen,
      store,
      world,
      ownsSimSender,
      simSender,
      isStale: (g, k) => stopped || g !== loadGen || activeRingKey !== k,
      getPersistedEntries: () => persistedEntries,
      resetPersistedEntries: () => {
        persistedEntries = [];
        nextPersistedSeq = 1;
      },
      allocatePersistedSeq: () => nextPersistedSeq++,
      resetWorldVolumeForRing,
      getContext,
      elapsedSessionTicks,
      bumpTickBase: (minBase) => {
        tickBase = Math.max(tickBase, minBase);
      },
      syncWorldView,
      persistCurrentRing,
      clearDirtyPersistence: () => {
        dirtyPersistence = false;
      },
      syncDirtyChunks,
      refreshUi,
      announce,
    });

  const sharedSync = new DiggingSharedSync({
    doc,
    world,
    simSender,
    getSpec: () => activeSpec,
    getRingKey: () => activeRingKey,
    getPersistedEntries: () => persistedEntries,
    allocatePersistedSeq: () => nextPersistedSeq++,
    resetForReplay: (spec) => resetWorldVolumeForRing(spec),
    isWindowBlocked: (spec, op) => isWebDigPosOnOptionBWindow(spec, op.centre, op.radiusM),
    syncDirtyChunks,
    syncWorldView,
    refreshUi,
    announce,
  });

  const applyHost: ApplyOpsHost = {
    world,
    doc,
    renderSender,
    simSender,
    sharedSync,
    syncedColumnCompanions,
    isStopped: () => stopped,
    getActiveSpec: () => activeSpec,
    getActiveRingKey: () => activeRingKey,
    getPersistedEntries: () => persistedEntries,
    resetPersistedEntries: () => {
      persistedEntries = [];
      nextPersistedSeq = 1;
    },
    allocatePersistedSeq: () => nextPersistedSeq++,
    setLastReason: (reason) => {
      lastReason = reason;
    },
    setLastSalvageYield: (detail) => {
      lastSalvageYield = detail;
    },
    getContext,
    syncWorldView,
    persistCurrentRing,
    syncDirtyChunks,
    triggerReticleFlash,
    announce,
    resetWorldVolumeForRing,
    onRenderSync: opts.onRenderSync,
  };

  const setTool = (patch: DigBrushPatch): DigBrushTool => {
    const next = setDigBrush(world, patch);
    if (persistedEntries.length > 0) {
      persistCurrentRing();
    }
    announce(`Tool: ${next.kind} (${next.radiusM.toFixed(1)} m)`);
    return next;
  };

  const setPanelOpen = (open: boolean): void => {
    if (stopped) return;
    panelOpen = Boolean(open);
    if (hudHandles?.reticleRaf) {
      if (panelOpen) hudHandles.reticleRaf.resume();
      else hudHandles.reticleRaf.pause();
    }
    refreshUi();
  };

  const setDebugSeamOverlay = (enabled: boolean): void => {
    if (stopped) return;
    seamOverlay = Boolean(enabled);
    renderSender?.setDebugSeamOverlay(seamOverlay, activeRingKey || undefined);
    announce(seamOverlay ? 'Voxel seam overlay enabled.' : 'Voxel seam overlay disabled.');
  };

  if (
    opts.mountHud !== false &&
    doc &&
    typeof doc.createElement === 'function' &&
    doc.body &&
    typeof doc.body.append === 'function'
  ) {
    hudHandles = mountDiggingHud(doc, win, {
      isStopped: () => stopped,
      isPanelOpen: () => panelOpen,
      onCycleKind: () => {
        const cur = getDiggingState(world).tool.kind;
        const next = BRUSH_KINDS[(BRUSH_KINDS.indexOf(cur) + 1) % BRUSH_KINDS.length] ?? 'dig';
        setTool({ kind: next });
      },
      onStepRadius: (delta) => {
        const cur = getDiggingState(world).tool.radiusM;
        setTool({
          radiusM: Math.min(MAX_DIG_RADIUS_M, Math.max(MIN_DIG_RADIUS_M, cur + delta)),
        });
      },
      onApply: () => {
        executeDigAtView(applyHost, { ignoreCadence: true });
      },
      onUndo: () => {
        executeUndoDig(applyHost);
      },
      onToggleSeam: () => {
        setDebugSeamOverlay(!seamOverlay);
      },
      onReset: () => {
        executeClearAllDig(applyHost);
      },
      onReticleFrame: () => updateDiggingReticle(hudHandles, panelOpen, computeAimStatus),
    });
  }

  const offView = app.sim?.on('view', (m) => {
    if (stopped || !isFinitePos(m.pos)) return;
    fallbackView = { pos: m.pos, look: [m.look[0], m.look[1]] };
  });
  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc || shouldIgnoreDiggingHotkey(ev, doc)) return;
    ev.preventDefault();
    if (ev.shiftKey) setPanelOpen(!panelOpen);
    else {
      if (!panelOpen) setPanelOpen(true);
      executeDigAtView(applyHost);
    }
  };
  const onEscapeKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !shouldCloseDiggingOnEscape(ev, doc, panelOpen)) return;
    ev.preventDefault();
    ev.stopPropagation?.();
    setPanelOpen(false);
  };
  const onSharedDelta = (ev: Event): void => {
    if (!stopped) sharedSync.handleDeltaEvent(ev);
  };
  doc?.addEventListener(SHARED_EDITS_DELTA_EVENT, onSharedDelta as EventListener);
  win?.addEventListener('keydown', onKeyDown as EventListener);
  win?.addEventListener('keydown', onEscapeKeyDown as EventListener, true);

  let readyPromise: Promise<void> = Promise.resolve();
  if (activeSpec) {
    activeRingKey = ringKey(activeSpec);
    const sharedActive = isSharedEditsBridgeActive(app, opts);
    sharedSync.resetRing(sharedActive, activeRingKey);
    resetWorldVolumeForRing(activeSpec);
    if (sharedActive) sharedSync.hydrateFromHost();
    refreshUi();
    obs.event('dig.web.ready', { ringKey: activeRingKey });
    if (!sharedActive) {
      readyPromise = loadRingAsync(activeSpec, activeRingKey, ++loadGen);
    }
  }

  const offRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    const nextReady = handleDigRingChange({
      app,
      opts,
      next,
      store,
      world,
      sharedSync,
      renderSender,
      simSender,
      syncedColumnCompanions,
      cursor,
      getActiveRingKey: () => activeRingKey,
      isDirtyPersistence: () => dirtyPersistence,
      persistCurrentRing,
      setActiveState: (spec, rk) => {
        activeSpec = spec;
        activeRingKey = rk;
        persistedEntries = [];
        nextPersistedSeq = 1;
        dirtyPersistence = false;
        lastReason = null;
        lastSalvageYield = null;
      },
      nextLoadGen: () => ++loadGen,
      resetWorldVolumeForRing,
      announce,
      loadRingAsync,
    });
    if (nextReady) readyPromise = nextReady;
  });

  return {
    get ready() {
      return readyPromise;
    },
    get store() {
      return store;
    },
    get panelOpen() {
      return panelOpen;
    },
    getTool: () => ({ ...getDiggingState(world).tool }),
    setTool,
    getStats: buildStats,
    setPanelOpen,
    setDebugSeamOverlay,
    getAimStatus: computeAimStatus,
    digAtView: (digOpts) => executeDigAtView(applyHost, digOpts),
    applyOp: (op, digOpts) => executeApplyDigOp(applyHost, op, digOpts),
    undo: () => executeUndoDig(applyHost),
    clearAll: () => executeClearAllDig(applyHost),
    flush: () => store.flush(),
    getLastSalvageYield: () => lastSalvageYield,
    stop() {
      if (stopped) return;
      if (activeRingKey.length > 0 && dirtyPersistence) {
        persistCurrentRing();
      }
      stopped = true;
      loadGen++;
      lastSalvageYield = null;
      offRing?.();
      offView?.();
      doc?.removeEventListener(SHARED_EDITS_DELTA_EVENT, onSharedDelta as EventListener);
      win?.removeEventListener('keydown', onKeyDown as EventListener);
      win?.removeEventListener('keydown', onEscapeKeyDown as EventListener, true);
      if (reticleFlashTimer !== null) {
        clearTimeout(reticleFlashTimer);
        reticleFlashTimer = null;
      }
      hudHandles?.unmount();
      hudHandles = null;
      renderSender?.clear(activeRingKey || undefined);
      if (ownsSender) renderSender?.close();
      simSender?.clear(activeRingKey || undefined);
      if (ownsSimSender) {
        opts.simPort?.removeEventListener('message', onDigPatch);
        simSender?.close();
      }
      void store
        .flush()
        .catch(() => {})
        .finally(() => {
          if (ownsStore) {
            try {
              store.dispose();
            } catch {
              // Isolate dispose errors during teardown.
            }
          }
        });
    },
  };
}

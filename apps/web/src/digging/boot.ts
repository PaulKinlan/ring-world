// Lazy-loaded `?flags=digging` main-thread controller wiring `@arcward/sim` terrain digging,
// `@arcward/worldgen` `VolumeStore` + `fillPaddedChunk`, auto-discovered `MessagePort` chunk
// streaming into `DiggingPass`, OPFS/IDB/memory per-ring edit-log persistence, conflict-free
// `KeyQ` / `Shift+Q` hotkeys, ARIA `aria-live="polite"` feedback, and `obs` telemetry.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  type ApplyDigOptions,
  type ApplyDigOutcome,
  applyDigAtView,
  applyDigOp,
  createWorld,
  DIGGING_FLAG,
  type DigBrushKind,
  type DigBrushPatch,
  type DigBrushTool,
  getActiveDigVolume,
  getDiggingState,
  MAX_DIG_RADIUS_M,
  MIN_DIG_RADIUS_M,
  setDigBrush,
  setRing,
  setWorldDigging,
  TICK_HZ,
  teleport,
  undoWorldDig,
  type World,
} from '@arcward/sim';
import {
  baseHeightAt,
  chunkKeyId,
  chunkOriginS,
  fillPaddedChunk,
  type PaddedChunkField,
  type RingContext,
  VOLUME_CHUNK_SPAN_M,
  VOLUME_CHUNK_VOXELS,
  VOLUME_PAD,
  VOLUME_VOXEL_M,
  type VolumeBrushOp,
  type VolumeChunkKey,
} from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import {
  DIG_SALVAGE_YIELD_EVENT,
  type DigSalvageYieldDetail,
  evaluateWebDigSalvageYield,
  isWebDigPosOnOptionBWindow,
  resolveWebDigOptionBBandPairs,
  shouldCloseDiggingOnEscape,
  type WebDigStratum,
} from './excavation-bridge.ts';
import {
  createDiggingRenderSender,
  type DiggingDensityChunkPayload,
  type DiggingRenderSender,
} from './render-bridge.ts';

export {
  DIG_SALVAGE_YIELD_EVENT,
  type DigSalvageYieldDetail,
  isWebDigPosOnOptionBWindow,
  resolveWebDigOptionBBandPairs,
  shouldCloseDiggingOnEscape,
  type WebDigStratum,
};

import {
  createDiggingStore,
  type DiggingPersistedEntry,
  type DiggingRingSave,
  type DiggingStore,
  type DiggingStoreOptions,
} from './store.ts';

/** Primary conflict-free hotkey: unshifted applies brush at gaze; Shift+Q toggles HUD pill. */
export const DIG_HOTKEY_CODE = 'KeyQ';
/** CustomEvent dispatched on `doc` whenever digging state or ARIA status updates. */
export const DIGGING_STATE_EVENT = 'arcward:digging-state';

const BRUSH_KINDS: readonly DigBrushKind[] = ['dig', 'fill', 'flatten', 'smooth'];
const RADIUS_STEP_M = 0.5;

export interface DiggingRenderSyncBatch {
  readonly ringKey: string;
  readonly upserts: readonly DiggingDensityChunkPayload[];
  readonly removals: readonly string[];
}

export interface DiggingControllerStats {
  readonly active: boolean;
  readonly ringKey: string;
  readonly panelOpen: boolean;
  readonly seamOverlay: boolean;
  readonly tool: DigBrushTool;
  readonly editCount: number;
  readonly undoDepth: number;
  readonly editedChunkCount: number;
  readonly volumeByteLength: number;
  readonly totalFoundationHits: number;
  readonly lastMessage: string;
  readonly lastReason: string | null;
}

export interface DiggingController {
  readonly ready: Promise<void>;
  readonly store: DiggingStore;
  readonly panelOpen: boolean;
  getTool(): DigBrushTool;
  setTool(patch: DigBrushPatch): DigBrushTool;
  getStats(): DiggingControllerStats;
  setPanelOpen(open: boolean): void;
  setDebugSeamOverlay(enabled: boolean): void;
  digAtView(opts?: ApplyDigOptions): ApplyDigOutcome;
  applyOp(op: VolumeBrushOp, opts?: ApplyDigOptions): ApplyDigOutcome;
  undo(): boolean;
  clearAll(): boolean;
  flush(): Promise<void>;
  /** Returns the most recent M5 excavation salvage yield, or `null` if none yet / after ring swap. */
  getLastSalvageYield(): DigSalvageYieldDetail | null;
  stop(): void;
}

export interface AttachDiggingOptions extends DiggingStoreOptions {
  /** Dedicated MessagePort transferred to `apps/web/src/workers/render.ts`. */
  readonly renderPort?: MessagePort | null;
  /** Optional injected sender for tests. */
  readonly renderSender?: DiggingRenderSender | null;
  /** Optional pre-built persistence store (not disposed automatically on `stop()`). */
  readonly store?: DiggingStore;
  /** Override document (`globalThis.document`). */
  readonly doc?: Document;
  /** Override window (`globalThis.window`). */
  readonly win?: Window;
  /** Monotonic ms clock for deterministic cadence tests (`() => Date.now()`). */
  readonly nowMs?: () => number;
  /** Mount compact corner HUD + `aria-live="polite"` status node when DOM supports it (default true). */
  readonly mountHud?: boolean;
  /** Test observer invoked on every chunk batch synced toward `DiggingPass`. */
  readonly onRenderSync?: (batch: DiggingRenderSyncBatch) => void;
  /** Test observer invoked when ARIA live feedback changes. */
  readonly onStatusMessage?: (message: string) => void;
}

/**
 * Guards `KeyQ` / `Shift+Q` against modifiers (`Ctrl`/`Meta`/`Alt`), key-repeat, editable text
 * controls, open modal `<dialog>`s, and `.aw-clean` screenshot/presentation mode.
 */
export function shouldIgnoreDiggingHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== DIG_HOTKEY_CODE) return true;
  let pathTarget: EventTarget | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      pathTarget = e.composedPath()[0] ?? undefined;
    } catch {
      pathTarget = undefined;
    }
  }
  if (isEditableKeyTarget(pathTarget ?? e.target) || isEditableKeyTarget(doc?.activeElement)) {
    return true;
  }
  if (hasOpenModalDialog(doc)) return true;
  if (
    doc?.documentElement?.classList?.contains('aw-clean') ||
    doc?.body?.classList?.contains('aw-clean')
  ) {
    return true;
  }
  if (typeof doc?.querySelector === 'function') {
    try {
      if (
        doc.querySelector('[aria-modal="true"]:not([hidden])') !== null ||
        doc.querySelector('.aw-ui.aw-clean') !== null
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function emitEvent(doc: Pick<Document, 'dispatchEvent'>, type: string, detail: unknown): void {
  if (typeof CustomEvent === 'function') {
    doc.dispatchEvent(new CustomEvent(type, { detail }));
  } else {
    doc.dispatchEvent({ type, detail } as unknown as Event);
  }
}

function formatOutcomeMessage(kind: DigBrushKind, outcome: ApplyDigOutcome): string {
  if (outcome.applied) {
    const verb =
      kind === 'dig'
        ? 'Excavated'
        : kind === 'fill'
          ? 'Filled'
          : kind === 'flatten'
            ? 'Flattened'
            : 'Smoothed';
    const chunkCount = outcome.dirtyChunks.length;
    const base = `${verb} ${chunkCount} ${chunkCount === 1 ? 'chunk' : 'chunks'}`;
    return outcome.result?.hitFoundation
      ? `${base} (reached unbreakable ring foundation).`
      : `${base}.`;
  }
  switch (outcome.reason) {
    case 'no-hit':
      return 'No terrain within 16 m reach.';
    case 'out-of-reach':
      return 'Target is out of 16 m reach.';
    case 'cadence':
      return 'Brush cooling down.';
    case 'no-change':
      return outcome.result?.hitFoundation
        ? 'Blocked by unbreakable ring foundation.'
        : 'No terrain change at target.';
    case 'no-ring':
      return 'Waiting for ring to finish loading.';
    case 'disabled':
      return 'Digging is disabled.';
    default:
      return 'Dig edit skipped.';
  }
}

/**
 * Attaches the `?flags=digging` main-thread simulation, OPFS edit-log store,
 * `MessagePort` `DiggingPass` chunk bridge, conflict-free `KeyQ`/`Shift+Q` controls,
 * and `aria-live="polite"` status feedback cleanly to `app`.
 */
export function attachDiggingBridge(
  app: Pick<App, 'spec' | 'sim' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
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

  const world: World = createWorld([DIGGING_FLAG]);
  setWorldDigging(world, true);

  const startMs = nowMs();
  let stopped = false;
  let loadGen = 0;
  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = activeSpec ? ringKey(activeSpec) : '';
  let cachedCtxSpec: RingSpec | undefined;
  let cachedCtx: RingContext | null = null;
  let paddedScratch: PaddedChunkField | undefined;
  const originTsScratch: [number, number] = [0, 0];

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

  // DOM handles (only mounted when `mountHud !== false` and real/capable Document is present).
  let liveRegionEl: HTMLElement | null = null;
  let hudRootEl: HTMLElement | null = null;
  let hudStatusEl: HTMLElement | null = null;
  let hudKindEl: HTMLElement | null = null;
  let hudRadiusEl: HTMLElement | null = null;
  let hudCountsEl: HTMLElement | null = null;
  let hudSeamBtn: HTMLButtonElement | null = null;
  let mountObserver: MutationObserver | null = null;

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

  const syncWorldView = (): void => {
    const view = app.readCurrentView?.() ?? app.readLiveView?.() ?? fallbackView;
    if (view && isFinitePos(view.pos)) {
      const yaw = Number.isFinite(view.look?.[0]) ? (view.look[0] as number) : world.view.yaw;
      const pitch = Number.isFinite(view.look?.[1]) ? (view.look[1] as number) : world.view.pitch;
      teleport(world, view.pos, [yaw, pitch]);
    }
    const elapsedTicks = Math.floor(Math.max(0, nowMs() - startMs) * (TICK_HZ / 1000));
    if (elapsedTicks > world.tick) {
      world.tick = elapsedTicks;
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

  const refreshUi = (): void => {
    const stats = buildStats();
    if (liveRegionEl) {
      liveRegionEl.textContent = lastMessage;
    }
    if (hudRootEl) {
      hudRootEl.hidden = !panelOpen;
    }
    if (hudKindEl) {
      hudKindEl.textContent = stats.tool.kind;
    }
    if (hudRadiusEl) {
      hudRadiusEl.textContent = `${stats.tool.radiusM.toFixed(1)} m`;
    }
    if (hudCountsEl) {
      hudCountsEl.textContent = `${stats.editCount} edits · ${stats.editedChunkCount} chunks`;
    }
    if (hudSeamBtn) {
      hudSeamBtn.setAttribute('aria-pressed', seamOverlay ? 'true' : 'false');
      hudSeamBtn.textContent = seamOverlay ? 'Seam Grid: On' : 'Seam Grid: Off';
    }
    if (hudStatusEl) {
      hudStatusEl.textContent = lastMessage || 'Ready (press Q to dig)';
    }
    if (doc) {
      emitEvent(doc, DIGGING_STATE_EVENT, stats);
    }
  };

  const announce = (msg: string): void => {
    lastMessage = msg;
    opts.onStatusMessage?.(msg);
    refreshUi();
  };

  const persistCurrentRing = (): void => {
    if (stopped || activeRingKey.length === 0) return;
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

  const syncDirtyChunks = (dirtyChunks: readonly VolumeChunkKey[]): void => {
    if (stopped || !activeSpec || activeRingKey.length === 0 || dirtyChunks.length === 0) return;
    const ctx = getContext(activeSpec);
    if (!ctx) return;

    const activeVol = getActiveDigVolume(world);
    if (!activeVol) {
      renderSender?.clear(activeRingKey);
      const removals: string[] = [];
      const seen = new Set<string>();
      for (let i = 0; i < dirtyChunks.length; i++) {
        const k = dirtyChunks[i] as VolumeChunkKey;
        const id = chunkKeyId(k.cs, k.cu, k.ch);
        if (!seen.has(id)) {
          seen.add(id);
          removals.push(id);
        }
      }
      opts.onRenderSync?.({ ringKey: activeRingKey, upserts: [], removals });
      return;
    }

    const seen = new Set<string>();
    const upserts: DiggingDensityChunkPayload[] = [];
    const removals: string[] = [];

    for (let i = 0; i < dirtyChunks.length; i++) {
      const k = dirtyChunks[i] as VolumeChunkKey;
      const keyStr = chunkKeyId(k.cs, k.cu, k.ch);
      if (seen.has(keyStr)) continue;
      seen.add(keyStr);

      paddedScratch = fillPaddedChunk(ctx, activeVol.store, k, paddedScratch, {
        spanVoxels: VOLUME_CHUNK_VOXELS,
        lod: 0,
      });

      if (!paddedScratch.hasEdits) {
        removals.push(keyStr);
        continue;
      }

      chunkOriginS(paddedScratch.key.cs, originTsScratch);
      upserts.push({
        key: keyStr,
        origin: {
          ts0: originTsScratch[0],
          s: originTsScratch[1],
          u: paddedScratch.key.cu * VOLUME_CHUNK_SPAN_M,
          h: paddedScratch.key.ch * VOLUME_CHUNK_SPAN_M,
        },
        size: paddedScratch.size,
        pad: VOLUME_PAD,
        voxelSizeM: VOLUME_VOXEL_M,
        positiveIsSolid: true,
        foundationMaterialId: ctx.materialIds.foundation,
        sdf: paddedScratch.sdf.slice(),
        material: paddedScratch.material.slice(),
      });
    }

    if (upserts.length === 0 && removals.length === 0) return;
    renderSender?.syncChunks(activeRingKey, upserts, removals);
    opts.onRenderSync?.({ ringKey: activeRingKey, upserts, removals });
  };

  const resetWorldVolumeForRing = (
    spec: RingSpec,
    spawn?: RingPos,
    look?: readonly [number, number],
  ): void => {
    const rt = getDiggingState(world);
    const savedTool = { ...rt.tool };
    setWorldDigging(world, false);
    const liveView = app.readCurrentView?.() ?? app.readLiveView?.() ?? fallbackView;
    const initPos =
      spawn && isFinitePos(spawn) ? spawn : (liveView?.pos ?? { ts0: 0, s: 0, u: 0, h: 10 });
    const initLook: readonly [number, number] =
      look && Number.isFinite(look[0]) && Number.isFinite(look[1])
        ? look
        : (liveView?.look ?? [0, 0]);
    setRing(world, spec, initPos, initLook);
    setWorldDigging(world, true);
    setDigBrush(world, savedTool);
  };

  const loadRingAsync = async (spec: RingSpec, rk: string, gen: number): Promise<void> => {
    let saved: DiggingRingSave | null = null;
    try {
      saved = await store.load(rk);
    } catch (err) {
      obs.error(err, { kind: 'dig.store.load' });
      return;
    }
    if (stopped || gen !== loadGen || activeRingKey !== rk) return;
    if (!saved) {
      refreshUi();
      return;
    }

    if (saved.tool) {
      setDigBrush(world, saved.tool);
    }

    if (saved.entries.length === 0) {
      refreshUi();
      return;
    }

    // Preserve any live edits that occurred while OPFS load was in flight by replaying persisted
    // edits first and appending early local edits cleanly on top.
    const earlyEntries = persistedEntries.slice();
    const combinedOps = [
      ...saved.entries.map((e) => ({ tick: e.tick, op: e.op })),
      ...earlyEntries.map((e) => ({ tick: e.tick, op: e.op })),
    ];

    resetWorldVolumeForRing(spec);
    persistedEntries = [];
    nextPersistedSeq = 1;

    const allDirty: VolumeChunkKey[] = [];
    const ctx = getContext(spec);
    for (let i = 0; i < combinedOps.length; i++) {
      const item = combinedOps[i];
      if (!item) continue;
      const op = item.op;
      // Temporarily align view pos close to edit center so replay respects MAX_DIG_REACH_M cleanly.
      teleport(world, op.centre, [world.view.yaw, world.view.pitch]);
      world.tick = Math.max(world.tick, item.tick);
      const outcome = applyDigOp(world, op, { ignoreCadence: true });
      if (outcome.applied && outcome.entry) {
        persistedEntries.push({
          seq: nextPersistedSeq++,
          tick: outcome.entry.tick,
          op: outcome.entry.op,
        });
        for (let j = 0; j < outcome.dirtyChunks.length; j++) {
          const dk = outcome.dirtyChunks[j];
          if (dk) allDirty.push(dk);
        }
      }
    }
    syncWorldView();

    if (earlyEntries.length > 0) {
      persistCurrentRing();
    } else {
      dirtyPersistence = false;
    }

    if (allDirty.length > 0) {
      syncDirtyChunks(allDirty);
    }

    const vol = getActiveDigVolume(world);
    const editedChunks = vol ? vol.store.editedChunkCount : 0;
    obs.event('dig.web.restore', {
      entries: persistedEntries.length,
      editedChunks,
      hasCtx: Boolean(ctx),
    });
    announce(
      editedChunks > 0
        ? `Restored ${persistedEntries.length} ${persistedEntries.length === 1 ? 'edit' : 'edits'} across ${editedChunks} ${editedChunks === 1 ? 'chunk' : 'chunks'}.`
        : 'Digging ready.',
    );
  };

  const applyOutcomeAndSync = (
    outcome: ApplyDigOutcome,
    toolKind: DigBrushKind,
  ): ApplyDigOutcome => {
    lastReason = outcome.reason ?? null;
    if (outcome.applied && outcome.entry) {
      persistedEntries.push({
        seq: nextPersistedSeq++,
        tick: outcome.entry.tick,
        op: outcome.entry.op,
      });
      persistCurrentRing();
      syncDirtyChunks(outcome.dirtyChunks);
      const vol = getActiveDigVolume(world);
      obs.count('dig.web.apply', 1);
      obs.event('dig.web.apply', {
        kind: toolKind,
        dirtyChunks: outcome.dirtyChunks.length,
        editedChunks: vol ? vol.store.editedChunkCount : 0,
        hitFoundation: Boolean(outcome.result?.hitFoundation),
      });
      if (toolKind === 'dig' && activeSpec) {
        const digCtx = getContext(activeSpec);
        const centre = outcome.entry.op.centre;
        let surfaceH = centre.h;
        if (digCtx) {
          const sampled = baseHeightAt(digCtx, centre.ts0, centre.s, centre.u);
          if (Number.isFinite(sampled)) surfaceH = sampled;
        }
        const yieldDetail = evaluateWebDigSalvageYield(
          activeSpec,
          activeRingKey,
          centre,
          surfaceH,
          outcome.entry.op.radiusM,
          outcome.entry.op.strength ?? getDiggingState(world).tool.strength,
        );
        lastSalvageYield = yieldDetail;
        if (doc) {
          emitEvent(doc, DIG_SALVAGE_YIELD_EVENT, yieldDetail);
        }
      }
    } else if (outcome.result?.hitFoundation) {
      obs.count('dig.web.foundation', 1);
    } else {
      obs.count('dig.web.miss', 1);
    }
    announce(formatOutcomeMessage(toolKind, outcome));
    return outcome;
  };

  const digAtView = (digOpts: ApplyDigOptions = {}): ApplyDigOutcome => {
    if (stopped || !activeSpec) {
      return {
        applied: false,
        reason: stopped ? 'disabled' : 'no-ring',
        entry: null,
        result: null,
        dirtyChunks: [],
      };
    }
    syncWorldView();
    const rt = getDiggingState(world);
    if (isWebDigPosOnOptionBWindow(activeSpec, world.view.pos, rt.tool.radiusM)) {
      lastReason = 'option-b-window';
      obs.count('dig.web.option_b_blocked', 1);
      announce("Cannot excavate O'Neill Option B glass window strip.");
      return {
        applied: false,
        reason: 'invalid-op',
        entry: null,
        result: null,
        dirtyChunks: [],
      };
    }
    const outcome = applyDigAtView(world, digOpts);
    return applyOutcomeAndSync(outcome, rt.tool.kind);
  };

  const applyOp = (op: VolumeBrushOp, digOpts: ApplyDigOptions = {}): ApplyDigOutcome => {
    if (stopped || !activeSpec) {
      return {
        applied: false,
        reason: stopped ? 'disabled' : 'no-ring',
        entry: null,
        result: null,
        dirtyChunks: [],
      };
    }
    syncWorldView();
    if (op?.centre && isWebDigPosOnOptionBWindow(activeSpec, op.centre, op.radiusM)) {
      lastReason = 'option-b-window';
      obs.count('dig.web.option_b_blocked', 1);
      announce("Cannot excavate O'Neill Option B glass window strip.");
      return {
        applied: false,
        reason: 'invalid-op',
        entry: null,
        result: null,
        dirtyChunks: [],
      };
    }
    const outcome = applyDigOp(world, op, digOpts);
    return applyOutcomeAndSync(outcome, op.kind);
  };

  const undo = (): boolean => {
    if (stopped || !activeSpec) return false;
    syncWorldView();
    const undone = undoWorldDig(world);
    if (!undone) {
      lastReason = 'no-change';
      announce('Nothing to undo.');
      return false;
    }
    lastReason = null;
    if (persistedEntries.length > 0) {
      persistedEntries.pop();
    }
    persistCurrentRing();
    syncDirtyChunks(undone.dirtyChunks);
    obs.event('dig.web.undo', {
      dirtyChunks: undone.dirtyChunks.length,
      remainingEdits: persistedEntries.length,
    });
    announce(`Undid edit (${persistedEntries.length} remaining).`);
    return true;
  };

  const clearAll = (): boolean => {
    if (stopped || !activeSpec) return false;
    const hadAny =
      persistedEntries.length > 0 || (getActiveDigVolume(world)?.store.editedChunkCount ?? 0) > 0;
    persistedEntries = [];
    nextPersistedSeq = 1;
    resetWorldVolumeForRing(activeSpec);
    persistCurrentRing();
    renderSender?.clear(activeRingKey);
    opts.onRenderSync?.({ ringKey: activeRingKey, upserts: [], removals: [] });
    obs.event('dig.web.clear', { ringKey: activeRingKey });
    announce(hadAny ? 'Cleared all ring excavations.' : 'No excavations to clear.');
    return hadAny;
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
    refreshUi();
  };

  const setDebugSeamOverlay = (enabled: boolean): void => {
    if (stopped) return;
    seamOverlay = Boolean(enabled);
    renderSender?.setDebugSeamOverlay(seamOverlay, activeRingKey || undefined);
    announce(seamOverlay ? 'Voxel seam overlay enabled.' : 'Voxel seam overlay disabled.');
  };

  // Mount compact accessible HUD + discrete aria-live status node if DOM supports it.
  if (
    opts.mountHud !== false &&
    doc &&
    typeof doc.createElement === 'function' &&
    doc.body &&
    typeof doc.body.append === 'function'
  ) {
    const liveEl = doc.createElement('div');
    liveEl.className = 'aw-digging-live';
    liveEl.setAttribute('role', 'status');
    liveEl.setAttribute('aria-live', 'polite');
    liveEl.setAttribute('aria-atomic', 'true');
    liveEl.style.cssText =
      'position:fixed;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;';
    doc.body.append(liveEl);
    liveRegionEl = liveEl;

    const pill = doc.createElement('section');
    pill.className = 'aw-digging-hud';
    pill.setAttribute('aria-label', 'Terrain Digging Controls');
    pill.hidden = !panelOpen;
    pill.style.cssText =
      'position:fixed;left:0.75rem;bottom:2.75rem;z-index:12;min-width:220px;max-width:290px;' +
      'padding:0.55rem 0.7rem;border-radius:8px;background:rgba(12,16,22,0.88);color:#e9eef5;' +
      'font:12px/1.35 system-ui,sans-serif;border:1px solid rgba(255,255,255,0.14);backdrop-filter:blur(6px);';

    const header = doc.createElement('div');
    header.style.cssText =
      'display:flex;justify-content:space-between;align-items:center;gap:0.5rem;margin-bottom:0.35rem;';
    const title = doc.createElement('strong');
    title.textContent = 'Terrain Digging';
    const shortcut = doc.createElement('span');
    shortcut.textContent = 'Q carve · Shift+Q panel';
    shortcut.style.opacity = '0.72';
    header.append(title, shortcut);
    pill.append(header);

    const row = doc.createElement('div');
    row.style.cssText = 'display:flex;gap:0.35rem;flex-wrap:wrap;margin-bottom:0.35rem;';

    const kindBtn = doc.createElement('button');
    kindBtn.type = 'button';
    kindBtn.textContent = 'dig';
    kindBtn.addEventListener('click', () => {
      const cur = getDiggingState(world).tool.kind;
      const idx = BRUSH_KINDS.indexOf(cur);
      const next = BRUSH_KINDS[(idx + 1) % BRUSH_KINDS.length] ?? 'dig';
      setTool({ kind: next });
    });
    hudKindEl = kindBtn;

    const radDownBtn = doc.createElement('button');
    radDownBtn.type = 'button';
    radDownBtn.textContent = '-';
    radDownBtn.setAttribute('aria-label', 'Decrease brush radius');
    radDownBtn.addEventListener('click', () => {
      const cur = getDiggingState(world).tool.radiusM;
      setTool({ radiusM: Math.max(MIN_DIG_RADIUS_M, cur - RADIUS_STEP_M) });
    });

    const radSpan = doc.createElement('span');
    radSpan.style.cssText = 'align-self:center;min-width:3.2em;text-align:center;';
    hudRadiusEl = radSpan;

    const radUpBtn = doc.createElement('button');
    radUpBtn.type = 'button';
    radUpBtn.textContent = '+';
    radUpBtn.setAttribute('aria-label', 'Increase brush radius');
    radUpBtn.addEventListener('click', () => {
      const cur = getDiggingState(world).tool.radiusM;
      setTool({ radiusM: Math.min(MAX_DIG_RADIUS_M, cur + RADIUS_STEP_M) });
    });

    row.append(kindBtn, radDownBtn, radSpan, radUpBtn);
    pill.append(row);

    const actions = doc.createElement('div');
    actions.style.cssText = 'display:flex;gap:0.35rem;flex-wrap:wrap;margin-bottom:0.35rem;';

    const applyBtn = doc.createElement('button');
    applyBtn.type = 'button';
    applyBtn.textContent = 'Apply (Q)';
    applyBtn.addEventListener('click', () => {
      digAtView({ ignoreCadence: true });
    });

    const undoBtn = doc.createElement('button');
    undoBtn.type = 'button';
    undoBtn.textContent = 'Undo';
    undoBtn.addEventListener('click', () => {
      undo();
    });

    const seamBtn = doc.createElement('button');
    seamBtn.type = 'button';
    seamBtn.textContent = 'Seam Grid: Off';
    seamBtn.setAttribute('aria-pressed', 'false');
    seamBtn.addEventListener('click', () => {
      setDebugSeamOverlay(!seamOverlay);
    });
    hudSeamBtn = seamBtn;

    const clearBtn = doc.createElement('button');
    clearBtn.type = 'button';
    clearBtn.textContent = 'Reset';
    clearBtn.addEventListener('click', () => {
      clearAll();
    });

    actions.append(applyBtn, undoBtn, seamBtn, clearBtn);
    pill.append(actions);

    const countsEl = doc.createElement('div');
    countsEl.style.cssText = 'font-size:11px;opacity:0.8;margin-bottom:0.2rem;';
    hudCountsEl = countsEl;

    const statusEl = doc.createElement('div');
    statusEl.style.cssText = 'font-size:11px;opacity:0.95;';
    hudStatusEl = statusEl;

    pill.append(countsEl, statusEl);

    const attachToArea = (): boolean => {
      const area =
        doc.querySelector?.('.aw-area.aw-bottom-left') ??
        doc.querySelector?.('.aw-area.aw-bottom-right');
      if (!area) return false;
      area.append(pill);
      return true;
    };

    if (!attachToArea()) {
      doc.body.append(pill);
      if (typeof MutationObserver !== 'undefined') {
        const obsMut = new MutationObserver(() => {
          if (stopped || !hudRootEl) {
            obsMut.disconnect();
            mountObserver = null;
            return;
          }
          if (attachToArea()) {
            obsMut.disconnect();
            mountObserver = null;
          }
        });
        obsMut.observe(doc.body, { childList: true, subtree: true });
        mountObserver = obsMut;
      }
    }
    hudRootEl = pill;
  }

  const offView = app.sim?.on('view', (m) => {
    if (stopped || !isFinitePos(m.pos)) return;
    fallbackView = {
      pos: m.pos,
      look: [m.look[0], m.look[1]],
    };
  });

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc || shouldIgnoreDiggingHotkey(ev, doc)) return;
    ev.preventDefault();
    if (ev.shiftKey) {
      setPanelOpen(!panelOpen);
    } else {
      digAtView();
    }
  };
  const onEscapeKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !shouldCloseDiggingOnEscape(ev, doc, panelOpen)) return;
    ev.preventDefault();
    setPanelOpen(false);
  };
  win?.addEventListener('keydown', onKeyDown as EventListener);
  win?.addEventListener('keydown', onEscapeKeyDown as EventListener, true);

  let readyPromise: Promise<void> = Promise.resolve();
  if (activeSpec) {
    activeRingKey = ringKey(activeSpec);
    resetWorldVolumeForRing(activeSpec);
    refreshUi();
    obs.event('dig.web.ready', { ringKey: activeRingKey });
    const myGen = ++loadGen;
    readyPromise = loadRingAsync(activeSpec, activeRingKey, myGen);
  }

  const offRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    if (activeRingKey.length > 0 && dirtyPersistence) {
      persistCurrentRing();
      void store.flush().catch(() => {});
    }
    const prevKey = activeRingKey;
    activeSpec = next.spec;
    activeRingKey = next.spec ? ringKey(next.spec) : '';
    persistedEntries = [];
    nextPersistedSeq = 1;
    dirtyPersistence = false;
    lastReason = null;
    lastSalvageYield = null;
    if (prevKey) {
      renderSender?.clear(prevKey);
    }
    const myGen = ++loadGen;
    if (!next.spec) {
      setWorldDigging(world, false);
      announce('No ring active.');
      return;
    }
    resetWorldVolumeForRing(next.spec, next.spawn, next.look);
    announce('Digging ready for ring.');
    obs.event('dig.web.ready', { ringKey: activeRingKey });
    readyPromise = loadRingAsync(next.spec, activeRingKey, myGen);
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
    digAtView,
    applyOp,
    undo,
    clearAll,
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
      win?.removeEventListener('keydown', onKeyDown as EventListener);
      win?.removeEventListener('keydown', onEscapeKeyDown as EventListener, true);
      mountObserver?.disconnect();
      mountObserver = null;
      hudRootEl?.remove();
      hudRootEl = null;
      liveRegionEl?.remove();
      liveRegionEl = null;
      hudStatusEl = null;
      hudKindEl = null;
      hudRadiusEl = null;
      hudCountsEl = null;
      hudSeamBtn = null;
      renderSender?.clear(activeRingKey || undefined);
      if (ownsSender) {
        renderSender?.close();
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

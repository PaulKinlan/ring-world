import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  applyDigOp,
  getActiveDigVolume,
  getDiggingState,
  MIN_DIG_CADENCE_TICKS,
  setDigBrush,
  setRing,
  setWorldDigging,
  teleport,
  undoWorldDig,
  type World,
} from '@arcward/sim';
import {
  chunkKeyId,
  type PaddedChunkField,
  type RingContext,
  type VolumeBrushOp,
  type VolumeChunkKey,
} from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../../app.ts';
import { isSharedEditsBridgeActive } from '../../shared-edits/player-tools.ts';
import { extractDirtyChunkSyncBatch } from '../aim.ts';
import type { DiggingRenderSender } from '../render-bridge.ts';
import type { DiggingSharedSync } from '../shared-sync.ts';
import type { DiggingSimSender } from '../sim-bridge.ts';
import {
  type DiggingPersistedEntry,
  type DiggingRingSave,
  type DiggingStore,
  MAX_PERSISTED_DIG_EDITS,
  sanitizeBrushOp,
} from '../store.ts';
import { type AttachDiggingOptions, type DiggingRenderSyncBatch, isFinitePos } from './types.ts';

interface SyncDirtyChunksContext {
  readonly stopped: boolean;
  readonly activeSpec: RingSpec | undefined;
  readonly activeRingKey: string;
  readonly world: World;
  readonly renderSender: DiggingRenderSender | null;
  readonly syncedColumnCompanions: Map<string, Set<string>>;
  getContext(spec: RingSpec): RingContext | null;
  getPaddedScratch(): PaddedChunkField | undefined;
  setPaddedScratch(next: PaddedChunkField | undefined): void;
  drainDirtyChunks(world: World): readonly VolumeChunkKey[];
  onRenderSync?: (batch: DiggingRenderSyncBatch) => void;
}

export function drainAndSyncDirtyChunks(params: SyncDirtyChunksContext): void {
  // recordDirtyChunks only reports newly queued keys; consume each batch so a
  // second edit or undo in the very same chunk invalidates the mesh again.
  const dirtyChunks = params.drainDirtyChunks(params.world);
  if (
    params.stopped ||
    !params.activeSpec ||
    params.activeRingKey.length === 0 ||
    dirtyChunks.length === 0
  ) {
    return;
  }
  const ctx = params.getContext(params.activeSpec);
  if (!ctx) return;

  const activeVol = getActiveDigVolume(params.world);
  if (!activeVol) {
    params.renderSender?.clear(params.activeRingKey);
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
    params.onRenderSync?.({ ringKey: params.activeRingKey, upserts: [], removals });
    return;
  }

  const batch = extractDirtyChunkSyncBatch(
    ctx,
    activeVol.store,
    dirtyChunks,
    params.getPaddedScratch(),
    params.syncedColumnCompanions,
  );
  params.setPaddedScratch(batch.paddedScratch);
  if (batch.upserts.length === 0 && batch.removals.length === 0) return;
  params.renderSender?.syncChunks(params.activeRingKey, batch.upserts, batch.removals);
  params.onRenderSync?.({
    ringKey: params.activeRingKey,
    upserts: batch.upserts,
    removals: batch.removals,
  });
}

export function resetWorldVolume(
  world: World,
  spec: RingSpec,
  fallbackView: { readonly pos: RingPos; readonly look: readonly [number, number] } | null,
  readView: () =>
    | { readonly pos: RingPos; readonly look: readonly [number, number] }
    | null
    | undefined,
  spawn?: RingPos,
  look?: readonly [number, number],
): void {
  const rt = getDiggingState(world);
  const savedTool = { ...rt.tool };
  setWorldDigging(world, false);
  const liveView = readView() ?? fallbackView;
  const initPos =
    spawn && isFinitePos(spawn) ? spawn : (liveView?.pos ?? { ts0: 0, s: 0, u: 0, h: 10 });
  const initLook: readonly [number, number] =
    look && Number.isFinite(look[0]) && Number.isFinite(look[1])
      ? look
      : (liveView?.look ?? [0, 0]);
  setRing(world, spec, initPos, initLook);
  setWorldDigging(world, true);
  setDigBrush(world, savedTool);
}

interface HandleDigPatchContext {
  readonly data: MessageEvent['data'];
  readonly stopped: boolean;
  readonly activeSpec: RingSpec | undefined;
  readonly activeRingKey: string;
  readonly world: World;
  readonly cursor: { command: number; revision: number };
  readonly persistedEntries: DiggingPersistedEntry[];
  allocatePersistedSeq(): number;
  persistCurrentRing(): void;
  syncDirtyChunks(): void;
  refreshUi(): void;
}

export function handleWorkerDigPatch(ctx: HandleDigPatchContext): void {
  const { data } = ctx;
  if (
    ctx.stopped ||
    !ctx.activeSpec ||
    data?.type !== 'digPatch' ||
    data.ringKey !== ctx.activeRingKey ||
    data.command !== ctx.cursor.command ||
    !Number.isSafeInteger(data.revision) ||
    data.revision <= ctx.cursor.revision ||
    !Number.isSafeInteger(data.keep) ||
    data.keep < 0 ||
    data.keep > ctx.persistedEntries.length ||
    ctx.persistedEntries.length - data.keep > getDiggingState(ctx.world).log.length ||
    !Array.isArray(data.ops) ||
    data.ops.length > MAX_PERSISTED_DIG_EDITS
  ) {
    return;
  }
  const ops: VolumeBrushOp[] = [];
  for (const raw of data.ops) {
    const op = sanitizeBrushOp(raw);
    if (!op) return;
    ops.push(op);
  }
  ctx.cursor.revision = data.revision;
  const rt = getDiggingState(ctx.world);
  const lastEditTick = rt.lastEditTick;
  while (ctx.persistedEntries.length > data.keep) {
    const undone = undoWorldDig(ctx.world);
    if (!undone) return;
    ctx.persistedEntries.pop();
  }
  for (const op of ops) {
    const outcome = applyDigOp(ctx.world, op, { ignoreCadence: true, reachOrigin: op.centre });
    if (!outcome.entry) continue;
    ctx.persistedEntries.push({
      seq: ctx.allocatePersistedSeq(),
      tick: outcome.entry.tick,
      op: outcome.entry.op,
    });
  }
  rt.lastEditTick = lastEditTick;
  ctx.persistCurrentRing();
  ctx.syncDirtyChunks();
  ctx.refreshUi();
}

interface LoadPersistedRingParams {
  readonly spec: RingSpec;
  readonly rk: string;
  readonly gen: number;
  readonly store: DiggingStore;
  readonly world: World;
  readonly ownsSimSender: boolean;
  readonly simSender: DiggingSimSender | null;
  isStale(gen: number, rk: string): boolean;
  getPersistedEntries(): DiggingPersistedEntry[];
  resetPersistedEntries(): void;
  allocatePersistedSeq(): number;
  resetWorldVolumeForRing(spec: RingSpec): void;
  getContext(spec: RingSpec): RingContext | null;
  elapsedSessionTicks(): number;
  bumpTickBase(minBase: number): void;
  syncWorldView(): void;
  persistCurrentRing(): void;
  clearDirtyPersistence(): void;
  syncDirtyChunks(): void;
  refreshUi(): void;
  announce(msg: string): void;
}

export async function loadPersistedRing(params: LoadPersistedRingParams): Promise<void> {
  let saved: DiggingRingSave | null = null;
  try {
    saved = await params.store.load(params.rk);
  } catch (err) {
    obs.error(err, { kind: 'dig.store.load' });
    return;
  }
  if (params.isStale(params.gen, params.rk)) return;
  if (!saved) {
    params.refreshUi();
    return;
  }

  if (saved.tool) {
    setDigBrush(params.world, saved.tool);
  }

  if (saved.entries.length === 0) {
    params.refreshUi();
    return;
  }

  // Preserve any live edits that occurred while OPFS load was in flight by replaying persisted
  // edits first and appending early local edits cleanly on top.
  const earlyEntries = params.getPersistedEntries().slice();
  const combinedOps = [
    ...saved.entries.map((e) => ({ tick: e.tick, op: e.op })),
    ...earlyEntries.map((e) => ({ tick: e.tick, op: e.op })),
  ];

  params.resetWorldVolumeForRing(params.spec);
  params.resetPersistedEntries();

  const ctx = params.getContext(params.spec);
  const entries = params.getPersistedEntries();
  for (let i = 0; i < combinedOps.length; i++) {
    const item = combinedOps[i];
    if (!item) continue;
    const op = item.op;
    // Temporarily align view pos close to edit center so replay respects MAX_DIG_REACH_M cleanly.
    teleport(params.world, op.centre, [params.world.view.yaw, params.world.view.pitch]);
    params.world.tick = Math.max(params.world.tick, item.tick);
    const outcome = applyDigOp(params.world, op, { ignoreCadence: true });
    if (outcome.applied && outcome.entry) {
      entries.push({
        seq: params.allocatePersistedSeq(),
        tick: outcome.entry.tick,
        op: outcome.entry.op,
      });
    }
  }
  const sessionNow = params.elapsedSessionTicks();
  // Prevent historical OPFS tick numbers from freezing `world.tick` and locking out future digs
  // with `cadence`, while keeping live cadence intact when early local edits were merged (#5781).
  const cadenceHeadroom = earlyEntries.length === 0 ? MIN_DIG_CADENCE_TICKS : 0;
  params.bumpTickBase(params.world.tick - sessionNow + cadenceHeadroom);
  params.syncWorldView();

  if (earlyEntries.length > 0) {
    params.persistCurrentRing();
  } else {
    params.clearDirtyPersistence();
  }

  params.syncDirtyChunks();
  if (entries.length > 0) {
    params.simSender?.restore(
      // The worker still owns early strokes and their authenticated task IDs.
      // Send only the historical prefix, not a second copy of the live edits.
      (params.ownsSimSender ? saved.entries : entries).map((e) => e.op),
      params.rk,
    );
  }

  const vol = getActiveDigVolume(params.world);
  const editedChunks = vol ? vol.store.editedChunkCount : 0;
  obs.event('dig.web.restore', {
    entries: entries.length,
    editedChunks,
    hasCtx: Boolean(ctx),
  });
  params.announce(
    editedChunks > 0
      ? `Restored ${entries.length} ${entries.length === 1 ? 'edit' : 'edits'} across ${editedChunks} ${editedChunks === 1 ? 'chunk' : 'chunks'}.`
      : 'Digging ready.',
  );
}

interface HandleRingChangeParams {
  readonly app: Pick<App, 'spec' | 'sim' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> & {
    readonly address?: App['address'];
  };
  readonly opts: AttachDiggingOptions;
  readonly next: AppRingUpdate;
  readonly store: DiggingStore;
  readonly world: World;
  readonly sharedSync: DiggingSharedSync;
  readonly renderSender: DiggingRenderSender | null;
  readonly simSender: DiggingSimSender | null;
  readonly syncedColumnCompanions: Map<string, Set<string>>;
  readonly cursor: { command: number; revision: number };
  getActiveRingKey(): string;
  isDirtyPersistence(): boolean;
  persistCurrentRing(): void;
  setActiveState(spec: RingSpec | undefined, rk: string): void;
  nextLoadGen(): number;
  resetWorldVolumeForRing(spec: RingSpec, spawn?: RingPos, look?: readonly [number, number]): void;
  announce(msg: string): void;
  loadRingAsync(spec: RingSpec, rk: string, gen: number): Promise<void>;
}

export function handleDigRingChange(params: HandleRingChangeParams): Promise<void> | null {
  const prevKey = params.getActiveRingKey();
  if (prevKey.length > 0 && params.isDirtyPersistence() && !params.sharedSync.active) {
    params.persistCurrentRing();
    void params.store.flush().catch(() => {});
  }
  const nextRingKey = params.next.spec ? ringKey(params.next.spec) : '';
  params.setActiveState(params.next.spec, nextRingKey);
  params.syncedColumnCompanions.clear();
  if (prevKey) {
    params.renderSender?.clear(prevKey);
    params.simSender?.clear(prevKey);
  }
  if (prevKey !== nextRingKey) {
    params.cursor.command = 0;
    params.cursor.revision = 0;
  }
  const myGen = params.nextLoadGen();
  if (!params.next.spec) {
    params.sharedSync.resetRing(false, '');
    setWorldDigging(params.world, false);
    params.announce('No ring active.');
    return null;
  }
  const sharedActive = isSharedEditsBridgeActive(params.app, params.opts);
  params.sharedSync.resetRing(sharedActive, nextRingKey);
  params.resetWorldVolumeForRing(params.next.spec, params.next.spawn, params.next.look);
  if (sharedActive) params.sharedSync.hydrateFromHost();
  params.announce('Digging ready for ring.');
  obs.event('dig.web.ready', { ringKey: nextRingKey });
  return sharedActive
    ? Promise.resolve()
    : params.loadRingAsync(params.next.spec, nextRingKey, myGen);
}

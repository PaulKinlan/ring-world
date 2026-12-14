// Stateful bridge synchronizing `?flags=digging` voxels, DiggingPass meshes, and
// sim-worker collision with `/w/<ring>` shared-edits ops and deltas (#6195).
import type { RingSpec } from '@arcward/core';
import {
  type ApplyDigOptions,
  type ApplyDigOutcome,
  applyDigOp,
  type DigBrushKind,
  getDiggingState,
  rollbackWorldDigByTask,
  teleport,
  type World,
} from '@arcward/sim';
import type { VolumeBrushOp } from '@arcward/worldgen';
import {
  createSharedClientOpId,
  createSharedToolEntityId,
  dispatchSharedToolOp,
  isLocalSharedAuthor,
  readActiveSharedEdits,
  reconcileActiveDigOps,
  sharedOpToVolumeBrushOp,
  volumeBrushOpToSharedOp,
} from '../shared-edits/player-tools.ts';
import type { SharedEditDeltaEventDetail, SharedEditOverlayEntry } from '../shared-edits/types.ts';
import type { DiggingSimSender } from './sim-bridge.ts';
import type { DiggingPersistedEntry } from './store.ts';

export interface PendingLocalDigMeta {
  readonly clientOpId: string;
  readonly entityId: string;
}

interface TrackedSharedDig {
  readonly clientOpId: string;
  readonly op: VolumeBrushOp;
  readonly author: string;
  readonly persistedSeq: number;
  readonly isLocal: boolean;
}

export interface DiggingSharedSyncHost {
  readonly doc: Document | undefined;
  readonly world: World;
  readonly simSender: DiggingSimSender | null;
  readonly getSpec: () => RingSpec | undefined;
  readonly getRingKey: () => string;
  readonly getPersistedEntries: () => DiggingPersistedEntry[];
  readonly allocatePersistedSeq: () => number;
  readonly resetForReplay: (spec: RingSpec) => void;
  readonly isWindowBlocked: (spec: RingSpec, op: VolumeBrushOp) => boolean;
  readonly syncDirtyChunks: () => void;
  readonly syncWorldView: () => void;
  readonly refreshUi: () => void;
  readonly announce: (msg: string) => void;
}

export class DiggingSharedSync {
  readonly #host: DiggingSharedSyncHost;
  #active = false;
  #ringKey = '';
  readonly #tracked = new Map<string, TrackedSharedDig>();
  readonly #knownClientOpIds = new Set<string>();

  constructor(host: DiggingSharedSyncHost) {
    this.#host = host;
  }

  get active(): boolean {
    return this.#active;
  }

  resetRing(active: boolean, ringKey: string): void {
    this.#active = active;
    this.#ringKey = ringKey;
    this.#tracked.clear();
    this.#knownClientOpIds.clear();
  }

  prepareLocalApply(digOpts: ApplyDigOptions): {
    readonly digOpts: ApplyDigOptions;
    readonly pending: PendingLocalDigMeta | null;
  } {
    if (!this.#active) return { digOpts, pending: null };
    const clientOpId = createSharedClientOpId('dig');
    const entityId = createSharedToolEntityId('dig');
    return {
      digOpts: {
        ...digOpts,
        author: 'local',
        taskId: clientOpId,
      },
      pending: { clientOpId, entityId },
    };
  }

  recordLocalApplied(
    outcome: ApplyDigOutcome,
    persistedSeq: number,
    pending: PendingLocalDigMeta | null,
  ): void {
    if (!this.#active || !pending || !outcome.applied || !outcome.entry) return;
    const author = outcome.entry.author ?? 'local';
    this.#knownClientOpIds.add(pending.clientOpId);
    this.#tracked.set(pending.clientOpId, {
      clientOpId: pending.clientOpId,
      op: outcome.entry.op,
      author,
      persistedSeq,
      isLocal: true,
    });
    dispatchSharedToolOp(
      this.#host.doc,
      volumeBrushOpToSharedOp({
        op: outcome.entry.op,
        entityId: pending.entityId,
        clientOpId: pending.clientOpId,
      }),
      this.#ringKey,
    );
  }

  findLastLocalPersistedSeq(): number | null {
    if (!this.#active) return null;
    const entries = this.#host.getPersistedEntries();
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (!e) continue;
      for (const tracked of this.#tracked.values()) {
        if (tracked.persistedSeq === e.seq && tracked.isLocal) return e.seq;
      }
    }
    return null;
  }

  undoLocalEntryBySeq(persistedSeq: number): boolean {
    let target: TrackedSharedDig | null = null;
    for (const tracked of this.#tracked.values()) {
      if (tracked.persistedSeq === persistedSeq) {
        target = tracked;
        break;
      }
    }
    if (!target) return false;
    return this.#rollbackTracked(target, null);
  }

  hydrateFromHost(): void {
    if (!this.#active || !this.#ringKey) return;
    const snapshot = readActiveSharedEdits(this.#host.doc, this.#ringKey);
    if (!snapshot.available) return;
    if (this.#reconcileFromActiveOps(snapshot.ops)) {
      this.#host.refreshUi();
    }
  }

  handleDeltaEvent(ev: Event): void {
    if (!this.#active) return;
    const detail = (ev as CustomEvent<SharedEditDeltaEventDetail> | undefined)?.detail;
    if (!detail || typeof detail !== 'object') return;
    const rk = this.#host.getRingKey();
    if (detail.ringKey && rk && detail.ringKey !== rk) return;

    if (detail.reason === 'filter' || detail.reason === 'reset') {
      const snapshot = readActiveSharedEdits(this.#host.doc, rk);
      if (snapshot.available && this.#reconcileFromActiveOps(snapshot.ops)) {
        if (detail.message) this.#host.announce(detail.message);
        else this.#host.refreshUi();
      }
      return;
    }

    if (detail.reason === 'rollback') {
      this.#handleRollback(detail);
      return;
    }

    const op = detail.op;
    if (op?.kind !== 'dig') return;
    if (detail.reason === 'confirmed') {
      this.#knownClientOpIds.add(op.clientOpId);
      return;
    }
    if (this.#knownClientOpIds.has(op.clientOpId)) return;
    this.#knownClientOpIds.add(op.clientOpId);
    if (this.#applyRemoteEntry(op)) {
      this.#host.syncDirtyChunks();
      this.#host.refreshUi();
    }
  }

  #applyRemoteEntry(entry: SharedEditOverlayEntry): boolean {
    const spec = this.#host.getSpec();
    if (!spec) return false;
    const rt = getDiggingState(this.#host.world);
    const brushOp = sharedOpToVolumeBrushOp(entry, rt.tool.fillMaterial);
    if (!brushOp || this.#host.isWindowBlocked(spec, brushOp)) return false;

    const isRemote = !isLocalSharedAuthor(this.#host.doc, entry);
    const taskAuthor = isRemote ? entry.authorId || 'remote' : 'local';
    const prevYaw = this.#host.world.view.yaw;
    const prevPitch = this.#host.world.view.pitch;
    teleport(this.#host.world, brushOp.centre, [prevYaw, prevPitch]);
    const outcome = applyDigOp(this.#host.world, brushOp, {
      ignoreCadence: true,
      reachOrigin: brushOp.centre,
      author: taskAuthor,
      taskId: entry.clientOpId,
    });
    this.#host.syncWorldView();
    if (!outcome.applied || !outcome.entry) return false;

    const seq = this.#host.allocatePersistedSeq();
    this.#host.getPersistedEntries().push({
      seq,
      tick: outcome.entry.tick,
      op: outcome.entry.op,
    });
    this.#tracked.set(entry.clientOpId, {
      clientOpId: entry.clientOpId,
      op: outcome.entry.op,
      author: outcome.entry.author ?? taskAuthor,
      persistedSeq: seq,
      isLocal: !isRemote,
    });
    this.#host.simSender?.applyOp(outcome.entry.op, this.#ringKey);
    return true;
  }

  #rollbackTracked(tracked: TrackedSharedDig, notice: string | null): boolean {
    this.#tracked.delete(tracked.clientOpId);
    const entries = this.#host.getPersistedEntries();
    const idx = entries.findIndex((e) => e.seq === tracked.persistedSeq);
    const wasTail = idx >= 0 && idx === entries.length - 1;
    if (idx >= 0) entries.splice(idx, 1);

    const res = rollbackWorldDigByTask(this.#host.world, tracked.author, tracked.clientOpId);
    if (res && res.removedCount > 0) {
      this.#host.syncDirtyChunks();
      if (wasTail) {
        this.#host.simSender?.undo(this.#ringKey);
      } else {
        this.#host.simSender?.clear(this.#ringKey);
        for (const e of entries) {
          this.#host.simSender?.applyOp(e.op, this.#ringKey);
        }
      }
      if (notice) this.#host.announce(notice);
      else this.#host.refreshUi();
      return true;
    }

    // Fallback replay from remaining tracked/persisted entries if log history was trimmed.
    const spec = this.#host.getSpec();
    if (!spec) return false;
    const surviving = entries.slice();
    entries.length = 0;
    this.#host.resetForReplay(spec);
    this.#host.simSender?.clear(this.#ringKey);
    for (const item of surviving) {
      const prevYaw = this.#host.world.view.yaw;
      const prevPitch = this.#host.world.view.pitch;
      teleport(this.#host.world, item.op.centre, [prevYaw, prevPitch]);
      const outcome = applyDigOp(this.#host.world, item.op, {
        ignoreCadence: true,
        reachOrigin: item.op.centre,
      });
      if (outcome.applied && outcome.entry) {
        entries.push({ seq: item.seq, tick: outcome.entry.tick, op: outcome.entry.op });
        this.#host.simSender?.applyOp(outcome.entry.op, this.#ringKey);
      }
    }
    this.#host.syncWorldView();
    this.#host.syncDirtyChunks();
    if (notice) this.#host.announce(notice);
    else this.#host.refreshUi();
    return true;
  }

  #handleRollback(detail: SharedEditDeltaEventDetail): void {
    const op = detail.op;
    if (!op) {
      const snapshot = readActiveSharedEdits(this.#host.doc, this.#host.getRingKey());
      if (snapshot.available && this.#reconcileFromActiveOps(snapshot.ops)) {
        this.#host.announce(detail.message || 'Terrain edits reconciled.');
      }
      return;
    }
    if (op.kind !== 'dig') return;
    const tracked = this.#tracked.get(op.clientOpId);
    if (!tracked) return;
    this.#rollbackTracked(tracked, detail.message || 'Terrain edit rolled back.');
  }

  #reconcileFromActiveOps(ops: readonly SharedEditOverlayEntry[]): boolean {
    const spec = this.#host.getSpec();
    if (!spec) return false;
    const desired = reconcileActiveDigOps(ops);
    const desiredIds = new Set(desired.map((o) => o.clientOpId));

    let needsRebuild = false;
    for (const id of this.#tracked.keys()) {
      if (!desiredIds.has(id)) {
        needsRebuild = true;
        break;
      }
    }

    if (!needsRebuild) {
      let appliedAny = false;
      for (const op of desired) {
        if (this.#knownClientOpIds.has(op.clientOpId)) continue;
        this.#knownClientOpIds.add(op.clientOpId);
        if (this.#applyRemoteEntry(op)) {
          appliedAny = true;
        }
      }
      if (appliedAny) this.#host.syncDirtyChunks();
      return appliedAny;
    }

    this.#tracked.clear();
    this.#knownClientOpIds.clear();
    this.#host.getPersistedEntries().length = 0;
    this.#host.resetForReplay(spec);
    this.#host.simSender?.clear(this.#ringKey);

    for (const op of desired) {
      this.#knownClientOpIds.add(op.clientOpId);
      this.#applyRemoteEntry(op);
    }
    this.#host.syncDirtyChunks();
    return true;
  }
}

/** Formats user-facing ARIA status text for a completed local dig outcome. */
export function formatDigOutcomeMessage(kind: DigBrushKind, outcome: ApplyDigOutcome): string {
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

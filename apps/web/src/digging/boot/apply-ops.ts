import type { RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  type ApplyDigOptions,
  type ApplyDigOutcome,
  applyDigAtView,
  applyDigOp,
  DIG_ANCHOR_OFFSET_M,
  type DigBrushKind,
  getActiveDigVolume,
  getDiggingState,
  MAX_DIG_REACH_M,
  undoWorldDig,
  type World,
} from '@arcward/sim';
import { heightAt, type RingContext, type VolumeBrushOp } from '@arcward/worldgen';
import { buildToolBrushOpForHit, resolveDigAimHit } from '../aim.ts';
import {
  DIG_SALVAGE_YIELD_EVENT,
  type DigSalvageYieldDetail,
  evaluateWebDigSalvageYield,
  isWebDigPosOnOptionBWindow,
} from '../excavation-bridge.ts';
import type { DiggingRenderSender } from '../render-bridge.ts';
import {
  type DiggingSharedSync,
  formatDigOutcomeMessage,
  type PendingLocalDigMeta,
} from '../shared-sync.ts';
import type { DiggingSimSender } from '../sim-bridge.ts';
import type { DiggingPersistedEntry } from '../store.ts';
import { type DiggingRenderSyncBatch, emitEvent } from './types.ts';

export interface ApplyOpsHost {
  readonly world: World;
  readonly doc: Document | undefined;
  readonly renderSender: DiggingRenderSender | null;
  readonly simSender: DiggingSimSender | null;
  readonly sharedSync: DiggingSharedSync;
  readonly syncedColumnCompanions: Map<string, Set<string>>;
  isStopped(): boolean;
  getActiveSpec(): RingSpec | undefined;
  getActiveRingKey(): string;
  getPersistedEntries(): DiggingPersistedEntry[];
  resetPersistedEntries(): void;
  allocatePersistedSeq(): number;
  setLastReason(reason: string | null): void;
  setLastSalvageYield(detail: DigSalvageYieldDetail | null): void;
  getContext(spec: RingSpec): RingContext | null;
  syncWorldView(): void;
  persistCurrentRing(): void;
  syncDirtyChunks(): void;
  triggerReticleFlash(): void;
  announce(msg: string): void;
  resetWorldVolumeForRing(spec: RingSpec): void;
  onRenderSync?: (batch: DiggingRenderSyncBatch) => void;
}

function applyDigOutcomeAndSync(
  host: ApplyOpsHost,
  outcome: ApplyDigOutcome,
  toolKind: DigBrushKind,
  pendingMeta: PendingLocalDigMeta | null = null,
): ApplyDigOutcome {
  host.setLastReason(outcome.reason ?? null);
  const activeSpec = host.getActiveSpec();
  const activeRingKey = host.getActiveRingKey();
  if (outcome.applied && outcome.entry) {
    const seq = host.allocatePersistedSeq();
    host.getPersistedEntries().push({
      seq,
      tick: outcome.entry.tick,
      op: outcome.entry.op,
    });
    host.persistCurrentRing();
    host.syncDirtyChunks();
    host.simSender?.applyOp(outcome.entry.op, activeRingKey);
    host.sharedSync.recordLocalApplied(outcome, seq, pendingMeta);
    host.triggerReticleFlash();
    const vol = getActiveDigVolume(host.world);
    obs.count('dig.web.apply', 1);
    obs.event('dig.web.apply', {
      kind: toolKind,
      dirtyChunks: outcome.dirtyChunks.length,
      editedChunks: vol ? vol.store.editedChunkCount : 0,
      hitFoundation: Boolean(outcome.result?.hitFoundation),
    });
    if (toolKind === 'dig' && activeSpec) {
      const digCtx = host.getContext(activeSpec);
      const centre = outcome.entry.op.centre;
      let surfaceH = centre.h;
      if (digCtx) {
        const sampled = heightAt(digCtx, centre.ts0, centre.s, centre.u);
        if (Number.isFinite(sampled)) surfaceH = sampled;
      }
      const yieldDetail = evaluateWebDigSalvageYield(
        activeSpec,
        activeRingKey,
        centre,
        surfaceH,
        outcome.entry.op.radiusM,
        outcome.entry.op.strength ?? getDiggingState(host.world).tool.strength,
      );
      host.setLastSalvageYield(yieldDetail);
      if (host.doc) {
        emitEvent(host.doc, DIG_SALVAGE_YIELD_EVENT, yieldDetail);
      }
    }
  } else if (outcome.result?.hitFoundation) {
    obs.count('dig.web.foundation', 1);
  } else {
    obs.count('dig.web.miss', 1);
  }
  host.announce(formatDigOutcomeMessage(toolKind, outcome));
  return outcome;
}

function rejectOptionBWindow(host: ApplyOpsHost): ApplyDigOutcome {
  host.setLastReason('option-b-window');
  obs.count('dig.web.option_b_blocked', 1);
  host.announce(
    "Hull Glass Protected — Cannot Excavate Window Bay (O'Neill Option B glass window strip).",
  );
  return {
    applied: false,
    reason: 'invalid-op',
    entry: null,
    result: null,
    dirtyChunks: [],
  };
}

export function executeDigAtView(
  host: ApplyOpsHost,
  digOpts: ApplyDigOptions = {},
): ApplyDigOutcome {
  const activeSpec = host.getActiveSpec();
  if (host.isStopped() || !activeSpec) {
    return {
      applied: false,
      reason: host.isStopped() ? 'disabled' : 'no-ring',
      entry: null,
      result: null,
      dirtyChunks: [],
    };
  }
  host.syncWorldView();
  const rt = getDiggingState(host.world);
  if (isWebDigPosOnOptionBWindow(activeSpec, host.world.view.pos, rt.tool.radiusM)) {
    return rejectOptionBWindow(host);
  }
  const ctx = host.getContext(activeSpec);
  const activeVol = getActiveDigVolume(host.world);
  const maxReachM =
    digOpts.maxReachM !== undefined && Number.isFinite(digOpts.maxReachM) && digOpts.maxReachM > 0
      ? Math.min(MAX_DIG_REACH_M, digOpts.maxReachM)
      : MAX_DIG_REACH_M;
  const resolved = ctx
    ? resolveDigAimHit(ctx, activeVol?.store ?? null, host.world.view, maxReachM)
    : null;
  if (resolved?.usedAssist && resolved.hit.hit) {
    if (isWebDigPosOnOptionBWindow(activeSpec, resolved.hit.pos, rt.tool.radiusM)) {
      return rejectOptionBWindow(host);
    }
    const op = buildToolBrushOpForHit(rt.tool, resolved.hit);
    const safeOp =
      op.kind === 'dig' && resolved.hit.distM > maxReachM - DIG_ANCHOR_OFFSET_M - 0.01
        ? { ...op, centre: resolved.hit.pos }
        : op;
    const { digOpts: safeDigOpts, pending } = host.sharedSync.prepareLocalApply(digOpts);
    const outcome = applyDigOp(host.world, safeOp, safeDigOpts);
    return applyDigOutcomeAndSync(host, { ...outcome, hit: resolved.hit }, rt.tool.kind, pending);
  }
  const { digOpts: safeDigOpts, pending } = host.sharedSync.prepareLocalApply(digOpts);
  const outcome = applyDigAtView(host.world, safeDigOpts);
  return applyDigOutcomeAndSync(host, outcome, rt.tool.kind, pending);
}

export function executeApplyDigOp(
  host: ApplyOpsHost,
  op: VolumeBrushOp,
  digOpts: ApplyDigOptions = {},
): ApplyDigOutcome {
  const activeSpec = host.getActiveSpec();
  if (host.isStopped() || !activeSpec) {
    return {
      applied: false,
      reason: host.isStopped() ? 'disabled' : 'no-ring',
      entry: null,
      result: null,
      dirtyChunks: [],
    };
  }
  host.syncWorldView();
  if (op?.centre && isWebDigPosOnOptionBWindow(activeSpec, op.centre, op.radiusM)) {
    return rejectOptionBWindow(host);
  }
  const { digOpts: safeDigOpts, pending } = host.sharedSync.prepareLocalApply(digOpts);
  const outcome = applyDigOp(host.world, op, safeDigOpts);
  return applyDigOutcomeAndSync(host, outcome, op.kind, pending);
}

export function executeUndoDig(host: ApplyOpsHost): boolean {
  if (host.isStopped() || !host.getActiveSpec()) return false;
  host.syncWorldView();
  if (host.sharedSync.active) {
    host.setLastReason('shared-undo-unsupported');
    host.announce(
      'Shared terrain edits cannot be undone with Ctrl+Z; use Shared Edits Rollback or the fill brush.',
    );
    return false;
  }
  const undone = undoWorldDig(host.world);
  if (!undone) {
    host.setLastReason('no-change');
    host.announce('Nothing to undo.');
    return false;
  }
  host.setLastReason(null);
  const entries = host.getPersistedEntries();
  if (entries.length > 0) {
    entries.pop();
  }
  host.persistCurrentRing();
  host.syncDirtyChunks();
  host.simSender?.undo(host.getActiveRingKey());
  obs.event('dig.web.undo', {
    dirtyChunks: undone.dirtyChunks.length,
    remainingEdits: entries.length,
  });
  host.announce(`Undid edit (${entries.length} remaining).`);
  return true;
}

export function executeClearAllDig(host: ApplyOpsHost): boolean {
  const activeSpec = host.getActiveSpec();
  if (host.isStopped() || !activeSpec) return false;
  if (host.sharedSync.active) {
    host.setLastReason('shared-clear-unsupported');
    host.announce('Shared world excavations cannot be reset locally; use Shared Edits Rollback.');
    return false;
  }
  const entries = host.getPersistedEntries();
  const hadAny =
    entries.length > 0 || (getActiveDigVolume(host.world)?.store.editedChunkCount ?? 0) > 0;
  host.resetPersistedEntries();
  host.syncedColumnCompanions.clear();
  host.resetWorldVolumeForRing(activeSpec);
  host.persistCurrentRing();
  const activeRingKey = host.getActiveRingKey();
  host.renderSender?.clear(activeRingKey);
  host.simSender?.clear(activeRingKey);
  host.onRenderSync?.({ ringKey: activeRingKey, upserts: [], removals: [] });
  obs.event('dig.web.clear', { ringKey: activeRingKey });
  host.announce(hadAny ? 'Cleared all ring excavations.' : 'No excavations to clear.');
  return hadAny;
}

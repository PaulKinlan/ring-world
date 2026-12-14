// Bidirectional bridges translating `@arcward/sim` op-logs (`RingCairnLog`, `RingEchoStoneLog`,
// `RingMarkingLog`) + `apps/web` stores to and from Phase-1 `/_/w/` collector ops.
import type { RingPos } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  type CairnKind,
  type CairnOp,
  type EchoStoneOp,
  isValidCairnPhrase,
  isValidEchoCadence,
  isValidEchoTimbre,
  isValidPigmentId,
  isValidStampId,
  type RingCairnLog,
  type RingEchoStoneLog,
  type RingMarkingLog,
  type Vec3,
  type WorldMarkingOp,
} from '@arcward/sim';
import type { CairnStore } from '../cairns/store.ts';
import type { EchoStoneStore } from '../echo-stones/store.ts';
import type { WorldMarkingStore } from '../world-markings/store.ts';
import type { SharedWorldRejectedOp, SharedWorldSyncClient } from './client.ts';
import {
  isValidSharedWorldPos as isValidPos,
  regionCoordForPos,
  resolveMaxTrackedOptimisticOps,
  type SharedWorldAuthorKind,
  type SharedWorldOpRecord,
  type SharedWorldOpSubmission,
  type SharedWorldRejectionKind,
  trimOptimisticRollbackMap,
} from './types.ts';

export interface SharedWorldOptimisticRollback {
  readonly op: SharedWorldOpSubmission;
  readonly status: number;
  readonly reason: string;
  readonly kind: SharedWorldRejectionKind;
  readonly rolledBack: boolean;
}

function safeObsCount(name: string, value: number): void {
  try {
    obs.count(name, value);
  } catch {
    // Never let telemetry errors disrupt rollback handling.
  }
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function isValidVec3(raw: unknown): raw is Vec3 {
  if (!Array.isArray(raw) || raw.length !== 3) return false;
  if (!Object.hasOwn(raw, 0) || !Object.hasOwn(raw, 1) || !Object.hasOwn(raw, 2)) return false;
  const [x, y, z] = raw;
  if (
    typeof x !== 'number' ||
    !Number.isFinite(x) ||
    typeof y !== 'number' ||
    !Number.isFinite(y) ||
    typeof z !== 'number' ||
    !Number.isFinite(z)
  ) {
    return false;
  }
  const magSq = x * x + y * y + z * z;
  return Number.isFinite(magSq) && magSq >= 1e-6 && magSq <= 4;
}

function safeSaveSnapshot<T>(store: { save(snap: T): void } | null | undefined, snap: T): void {
  if (!store || typeof store.save !== 'function') return;
  try {
    store.save(snap);
  } catch {
    // Isolate storage errors during remote op application or rollback.
  }
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown throws.
  }
}

function nextClientOpId(prefix: string, entityId: string, seq: number): string {
  const safeEntity = entityId.replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 32) || 'e';
  return `${prefix}:${safeEntity}:${seq}`;
}

/** Encodes a local `CairnOp` into a wire `SharedWorldOpSubmission` for `POST /_/w/:ringKey/ops`. */
export function encodeCairnOp(
  op: CairnOp,
  circumferenceM: number,
  authorId: string,
  authorKind: SharedWorldAuthorKind,
  fallbackPos?: RingPos,
  clientOpId?: string,
): SharedWorldOpSubmission {
  const pos = op.kind === 'place' ? op.pos : fallbackPos;
  const { rs, ru } = regionCoordForPos(pos, circumferenceM);
  const id = clientOpId ?? nextClientOpId('cairn', op.id, op.seq);
  if (op.kind === 'place') {
    return {
      rs,
      ru,
      kind: 'cairn',
      action: 'place',
      entityId: op.id,
      clientOpId: id,
      authorId,
      authorKind,
      simTimeS: op.simTimeS,
      payload: {
        cairnKind: op.cairnKind,
        pos: op.pos,
        phrase: op.phrase,
      },
    };
  }
  return {
    rs,
    ru,
    kind: 'cairn',
    action: op.kind,
    entityId: op.id,
    clientOpId: id,
    authorId,
    authorKind,
    simTimeS: op.simTimeS,
    payload: {},
  };
}

/** Encodes a local `EchoStoneOp` into a wire `SharedWorldOpSubmission`. */
export function encodeEchoStoneOp(
  op: EchoStoneOp,
  circumferenceM: number,
  authorId: string,
  authorKind: SharedWorldAuthorKind,
  fallbackPos?: RingPos,
  clientOpId?: string,
): SharedWorldOpSubmission {
  const pos = op.kind === 'place' ? op.pos : fallbackPos;
  const { rs, ru } = regionCoordForPos(pos, circumferenceM);
  const id = clientOpId ?? nextClientOpId('echo', op.id, op.seq);
  if (op.kind === 'place') {
    return {
      rs,
      ru,
      kind: 'echo-stone',
      action: 'place',
      entityId: op.id,
      clientOpId: id,
      authorId,
      authorKind,
      simTimeS: op.simTimeS,
      payload: {
        pos: op.pos,
        timbre: op.timbre,
        cadence: op.cadence,
        phrase: op.phrase,
      },
    };
  }
  return {
    rs,
    ru,
    kind: 'echo-stone',
    action: 'remove',
    entityId: op.id,
    clientOpId: id,
    authorId,
    authorKind,
    simTimeS: op.simTimeS,
    payload: {},
  };
}

/** Encodes a local `WorldMarkingOp` into a wire `SharedWorldOpSubmission`. */
export function encodeMarkingOp(
  op: WorldMarkingOp,
  circumferenceM: number,
  authorId: string,
  authorKind: SharedWorldAuthorKind,
  fallbackPos?: RingPos,
  clientOpId?: string,
): SharedWorldOpSubmission {
  const pos = op.kind === 'stamp' ? op.pos : fallbackPos;
  const { rs, ru } = regionCoordForPos(pos, circumferenceM);
  const id = clientOpId ?? nextClientOpId('mark', op.id, op.seq);
  if (op.kind === 'stamp') {
    return {
      rs,
      ru,
      kind: 'marking',
      action: 'stamp',
      entityId: op.id,
      clientOpId: id,
      authorId,
      authorKind,
      simTimeS: op.simTimeS,
      payload: {
        pos: op.pos,
        normal: op.normal,
        tangent: op.tangent,
        radiusM: op.radiusM,
        stampId: op.stampId,
        pigment: op.pigment,
        sheltered: op.sheltered,
      },
    };
  }
  return {
    rs,
    ru,
    kind: 'marking',
    action: 'erase',
    entityId: op.id,
    clientOpId: id,
    authorId,
    authorKind,
    simTimeS: op.simTimeS,
    payload: {},
  };
}

/** Applies a validated remote `cairn` op into `RingCairnLog` and persists via optional `CairnStore`. */
export function applyRemoteOpToCairnLog(
  remote: SharedWorldOpRecord,
  log: RingCairnLog,
  circumferenceM: number,
  store?: Pick<CairnStore, 'save'> | null,
): boolean {
  if (!remote || typeof remote !== 'object' || Array.isArray(remote) || remote.kind !== 'cairn') {
    return false;
  }
  if (remote.ringKey && log.ringKey && remote.ringKey !== log.ringKey) return false;
  if (remote.action === 'place') {
    const rawPayload = remote.payload;
    if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) return false;
    const p = rawPayload as Record<string, unknown>;
    const cairnKind = own(p, 'cairnKind');
    const pos = own(p, 'pos');
    const phrase = own(p, 'phrase');
    if ((cairnKind !== 'trail' && cairnKind !== 'beacon') || !isValidPos(pos)) return false;
    if (!isValidCairnPhrase(phrase)) return false;
    log.applyPlace(
      pos,
      cairnKind as CairnKind,
      phrase,
      remote.simTimeS,
      circumferenceM,
      remote.authorId,
      remote.entityId,
      undefined,
      false,
    );
    safeSaveSnapshot(store, log.exportSnapshot());
    return true;
  }
  if (remote.action === 'remove') {
    const applied = log.applyRemove(
      remote.entityId,
      remote.simTimeS,
      remote.authorId,
      undefined,
      false,
    );
    if (applied) safeSaveSnapshot(store, log.exportSnapshot());
    return applied !== null;
  }
  if (remote.action === 'recharge') {
    const applied = log.applyRecharge(
      remote.entityId,
      remote.simTimeS,
      remote.authorId,
      undefined,
      false,
    );
    if (applied) safeSaveSnapshot(store, log.exportSnapshot());
    return applied !== null;
  }
  return false;
}

/** Applies a validated remote `echo-stone` op into `RingEchoStoneLog` and optional `EchoStoneStore`. */
export function applyRemoteOpToEchoStoneLog(
  remote: SharedWorldOpRecord,
  log: RingEchoStoneLog,
  circumferenceM: number,
  store?: Pick<EchoStoneStore, 'save'> | null,
): boolean {
  if (
    !remote ||
    typeof remote !== 'object' ||
    Array.isArray(remote) ||
    remote.kind !== 'echo-stone'
  ) {
    return false;
  }
  if (remote.ringKey && log.ringKey && remote.ringKey !== log.ringKey) return false;
  if (remote.action === 'place') {
    const rawPayload = remote.payload;
    if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) return false;
    const p = rawPayload as Record<string, unknown>;
    const pos = own(p, 'pos');
    const timbre = own(p, 'timbre');
    const cadence = own(p, 'cadence');
    const phrase = own(p, 'phrase');
    if (!isValidPos(pos)) return false;
    if (!isValidEchoTimbre(timbre) || !isValidEchoCadence(cadence)) return false;
    if (!isValidCairnPhrase(phrase)) return false;
    log.applyPlace(
      pos,
      timbre,
      cadence,
      phrase,
      remote.simTimeS,
      circumferenceM,
      remote.authorId,
      remote.entityId,
      undefined,
      false,
    );
    safeSaveSnapshot(store, log.exportSnapshot());
    return true;
  }
  if (remote.action === 'remove') {
    const applied = log.applyRemove(
      remote.entityId,
      remote.simTimeS,
      remote.authorId,
      undefined,
      false,
    );
    if (applied) safeSaveSnapshot(store, log.exportSnapshot());
    return applied !== null;
  }
  return false;
}

/** Applies a validated remote `marking` op into `RingMarkingLog` and optional `WorldMarkingStore`. */
export function applyRemoteOpToMarkingLog(
  remote: SharedWorldOpRecord,
  log: RingMarkingLog,
  circumferenceM: number,
  store?: Pick<WorldMarkingStore, 'save'> | null,
): boolean {
  if (!remote || typeof remote !== 'object' || Array.isArray(remote) || remote.kind !== 'marking') {
    return false;
  }
  if (remote.ringKey && log.ringKey && remote.ringKey !== log.ringKey) return false;
  if (remote.action === 'stamp') {
    const rawPayload = remote.payload;
    if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) return false;
    const p = rawPayload as Record<string, unknown>;
    const pos = own(p, 'pos');
    const normal = own(p, 'normal');
    const tangent = own(p, 'tangent');
    const stampId = own(p, 'stampId');
    const pigment = own(p, 'pigment');
    const radiusM = own(p, 'radiusM');
    const sheltered = own(p, 'sheltered');
    if (!isValidPos(pos) || !isValidVec3(normal) || !isValidVec3(tangent)) return false;
    if (!isValidStampId(stampId) || !isValidPigmentId(pigment)) return false;
    if (
      typeof radiusM !== 'number' ||
      !Number.isFinite(radiusM) ||
      radiusM < 0.2 ||
      radiusM > 1.5
    ) {
      return false;
    }
    try {
      log.applyStamp(
        pos,
        normal,
        tangent,
        radiusM,
        stampId,
        pigment,
        Boolean(sheltered),
        remote.simTimeS,
        circumferenceM,
        remote.authorId,
        remote.entityId,
      );
    } catch {
      return false;
    }
    safeSaveSnapshot(store, log.exportSnapshot());
    return true;
  }
  if (remote.action === 'erase') {
    const applied = log.applyErase(remote.entityId, remote.simTimeS, remote.authorId);
    if (applied) safeSaveSnapshot(store, log.exportSnapshot());
    return applied !== null;
  }
  return false;
}

export interface SharedWorldStoreBridgeTargets {
  readonly circumferenceM: () => number;
  readonly authorId: string;
  readonly authorKind?: SharedWorldAuthorKind;
  readonly cairns?: {
    readonly log: RingCairnLog;
    readonly store?: Pick<CairnStore, 'save'> | null;
  };
  readonly echoStones?: {
    readonly log: RingEchoStoneLog;
    readonly store?: Pick<EchoStoneStore, 'save'> | null;
  };
  readonly markings?: {
    readonly log: RingMarkingLog;
    readonly store?: Pick<WorldMarkingStore, 'save'> | null;
  };
  readonly onApplied?: (op: SharedWorldOpRecord) => void;
  /** Called whenever a rejected/exhausted/evicted optimistic local op is rolled back. */
  readonly onRollback?: (info: SharedWorldOptimisticRollback) => void;
}

export interface SharedWorldStoreBridge {
  pushCairnOp(op: CairnOp, fallbackPos?: RingPos): boolean;
  pushEchoStoneOp(op: EchoStoneOp, fallbackPos?: RingPos): boolean;
  pushMarkingOp(op: WorldMarkingOp, fallbackPos?: RingPos): boolean;
  rollbackCount(): number;
  pendingOptimisticCount(): number;
  stop(): void;
}

/** Wires local sim op-logs and persistence stores cleanly to a `SharedWorldSyncClient`. */
export function createSharedWorldStoreBridge(
  client: SharedWorldSyncClient,
  targets: SharedWorldStoreBridgeTargets,
): SharedWorldStoreBridge {
  const authorKind: SharedWorldAuthorKind = targets.authorKind ?? 'human';
  const maxTrackedOptimisticOps = resolveMaxTrackedOptimisticOps(
    typeof client.maxPendingOps === 'function' ? client.maxPendingOps() : Number.NaN,
  );
  const optimistic = new Map<string, SharedWorldOpSubmission>();
  let rollbacks = 0;
  let enqueueDepth = 0;
  let stopped = false;

  const enqueue = (submission: SharedWorldOpSubmission): boolean => {
    if (stopped) return false;
    // Overflow can reject this placement synchronously. Track it before enqueue,
    // without letting a duplicate submission erase the original rollback record.
    const id = submission.clientOpId;
    if (optimistic.has(id)) return false;
    if (
      (submission.kind === 'cairn' && submission.action === 'place') ||
      (submission.kind === 'echo-stone' && submission.action === 'place') ||
      (submission.kind === 'marking' && submission.action === 'stamp')
    ) {
      optimistic.set(id, submission);
    }
    enqueueDepth += 1;
    let queued = false;
    try {
      queued = client.enqueueOp(submission);
    } finally {
      enqueueDepth -= 1;
      if (!queued || stopped) optimistic.delete(id);
      if (enqueueDepth === 0 && !stopped) {
        trimOptimisticRollbackMap(
          optimistic,
          maxTrackedOptimisticOps,
          typeof client.status === 'function' ? client.status().pendingCount : 0,
        );
      }
    }
    return queued;
  };

  const unsub = client.onRemoteOp((remote) => {
    if (stopped) return;
    const circM = targets.circumferenceM();
    let applied = false;
    if (remote.kind === 'cairn' && targets.cairns) {
      applied = applyRemoteOpToCairnLog(remote, targets.cairns.log, circM, targets.cairns.store);
    } else if (remote.kind === 'echo-stone' && targets.echoStones) {
      applied = applyRemoteOpToEchoStoneLog(
        remote,
        targets.echoStones.log,
        circM,
        targets.echoStones.store,
      );
    } else if (remote.kind === 'marking' && targets.markings) {
      applied = applyRemoteOpToMarkingLog(
        remote,
        targets.markings.log,
        circM,
        targets.markings.store,
      );
    }
    if (applied && typeof targets.onApplied === 'function') {
      try {
        targets.onApplied(remote);
      } catch {
        // Isolate callback errors.
      }
    }
  });

  const unsubAck = client.onOpAck((ack) => {
    if (stopped) return;
    optimistic.delete(ack.op.clientOpId);
  });

  const unsubRejected = client.onOpRejected((info: SharedWorldRejectedOp) => {
    if (stopped) return;
    const tracked = optimistic.get(info.op.clientOpId);
    if (!tracked) return;
    optimistic.delete(info.op.clientOpId);

    let rolledBack = false;
    if (tracked.kind === 'cairn' && tracked.action === 'place' && targets.cairns) {
      const removed = targets.cairns.log.applyRemove(
        tracked.entityId,
        tracked.simTimeS + 0.001,
        tracked.authorId,
        undefined,
        false,
      );
      if (removed !== null) {
        targets.cairns.store?.save(targets.cairns.log.exportSnapshot());
        rolledBack = true;
      }
    } else if (tracked.kind === 'echo-stone' && tracked.action === 'place' && targets.echoStones) {
      const removed = targets.echoStones.log.applyRemove(
        tracked.entityId,
        tracked.simTimeS + 0.001,
        tracked.authorId,
        undefined,
        false,
      );
      if (removed !== null) {
        targets.echoStones.store?.save(targets.echoStones.log.exportSnapshot());
        rolledBack = true;
      }
    } else if (tracked.kind === 'marking' && tracked.action === 'stamp' && targets.markings) {
      const erased = targets.markings.log.applyErase(
        tracked.entityId,
        tracked.simTimeS + 0.001,
        tracked.authorId,
      );
      if (erased !== null) {
        targets.markings.store?.save(targets.markings.log.exportSnapshot());
        rolledBack = true;
      }
    }

    if (rolledBack) {
      rollbacks += 1;
      safeObsCount('shared_world.op_rollback', 1);
    }
    if (typeof targets.onRollback === 'function') {
      try {
        targets.onRollback({
          op: tracked,
          status: info.status,
          reason: info.reason,
          kind: info.kind ?? 'permanent',
          rolledBack,
        });
      } catch {
        // Isolate rollback callback errors.
      }
    }
  });

  return {
    pushCairnOp(op, fallbackPos) {
      if (stopped) return false;
      const submission = encodeCairnOp(
        op,
        targets.circumferenceM(),
        targets.authorId,
        authorKind,
        fallbackPos,
      );
      return enqueue(submission);
    },
    pushEchoStoneOp(op, fallbackPos) {
      if (stopped) return false;
      const submission = encodeEchoStoneOp(
        op,
        targets.circumferenceM(),
        targets.authorId,
        authorKind,
        fallbackPos,
      );
      return enqueue(submission);
    },
    pushMarkingOp(op, fallbackPos) {
      if (stopped) return false;
      const submission = encodeMarkingOp(
        op,
        targets.circumferenceM(),
        targets.authorId,
        authorKind,
        fallbackPos,
      );
      return enqueue(submission);
    },
    rollbackCount: () => rollbacks,
    pendingOptimisticCount: () => optimistic.size,
    stop() {
      if (stopped) return;
      stopped = true;
      safeCall(unsub);
      safeCall(unsubAck);
      safeCall(unsubRejected);
      optimistic.clear();
    },
  };
}

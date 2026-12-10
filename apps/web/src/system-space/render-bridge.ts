// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=system-space` (#1411, #1394):
// Transfers a dedicated MessagePort into `apps/web/src/workers/render.ts` so the main-thread
// controller can drive `SystemSpacePass.setSystemState(...)` and `setReducedMotion(...)`
// without modifying `@arcward/core`'s MainToRender union.
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import type { SystemSpaceCraftRegime, SystemSpacePlumePhase } from './jump-sequence.ts';

export interface SystemSpaceRenderSnapshot {
  readonly active: boolean;
  readonly blendAlpha?: number;
  readonly camStarPosM?: readonly [number, number, number];
  readonly camForward?: readonly [number, number, number];
  readonly camRight?: readonly [number, number, number];
  readonly camUp?: readonly [number, number, number];
  readonly ringPos?: RingPos;
  readonly fovRad?: number;
  readonly launchArcProgress?: number;
  readonly gateAnglesRad?: readonly number[];
  readonly shadowPhaseRad?: number;
  readonly mirrorDeploy?: number;
  /** Additive v3 telemetry: M6 orbital handoff readiness from `arcward:craft-flight-envelope`. */
  readonly orbitalHandoffReady?: boolean;
  /** Additive v3 telemetry: active `#3410` craft flight-envelope regime. */
  readonly craftRegime?: SystemSpaceCraftRegime;
  /** Additive v3 telemetry: Rim Launch Plume / orbital climb sequence phase. */
  readonly plumeClimbPhase?: SystemSpacePlumePhase;
  /** Additive v3 telemetry: normalized Builders' Jump Gate approach proximity `[0, 1]`. */
  readonly gateApproach01?: number;
  /** Additive v3 telemetry: normalized O'Neill Option B land/window pair count (`3` for `3L+3W`). */
  readonly oneillBandPairs?: number;
  /** Additive v3 telemetry: exterior O'Neill solar mirror bank angle (`45` deg when deployed). */
  readonly mirrorBankDeg?: number;
  /** Additive v3 telemetry: O'Neill cylinder exterior radius (`m`, `0` on open rings). */
  readonly axialZeroGRadiusM?: number;
}

export interface SystemSpacePortMessage {
  readonly __arcwardSystemSpacePort: true;
  readonly port: MessagePort;
}

export type SystemSpacePortPayload =
  | {
      readonly type: 'setState';
      readonly ringKey: RingKey;
      readonly snapshot: SystemSpaceRenderSnapshot;
      readonly reducedMotion?: boolean;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface SystemSpacePassTaker {
  setSystemState(snapshot: SystemSpaceRenderSnapshot | null): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface SystemSpaceSender {
  send(rk: RingKey, snapshot: SystemSpaceRenderSnapshot | null, reducedMotion?: boolean): void;
  clear(rk?: RingKey): void;
  close(): void;
}

const takesSystemSpace = (pass: RenderPass): pass is RenderPass & SystemSpacePassTaker =>
  typeof (pass as Partial<SystemSpacePassTaker>).setSystemState === 'function';

export function isSystemSpacePortMessage(value: unknown): value is SystemSpacePortMessage {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  if (rec.__arcwardSystemSpacePort !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

export function createSystemSpaceSender(port: MessagePort): SystemSpaceSender {
  let closed = false;
  const post = (payload: SystemSpacePortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore failures after worker teardown or port closure.
    }
  };
  return {
    send(rk: RingKey, snapshot: SystemSpaceRenderSnapshot | null, reducedMotion = false): void {
      if (!snapshot?.active) {
        post({ type: 'clear', ringKey: rk });
        return;
      }
      post({ type: 'setState', ringKey: rk, snapshot, reducedMotion });
    },
    clear(rk?: RingKey): void {
      post(rk !== undefined ? { type: 'clear', ringKey: rk } : { type: 'clear' });
    },
    close(): void {
      if (closed) return;
      closed = true;
      try {
        port.close();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}

export function attachSystemSpaceRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latest: {
    readonly ringKey: RingKey;
    readonly snapshot: SystemSpaceRenderSnapshot;
    readonly reducedMotion: boolean;
  } | null = null;
  let takers: SystemSpacePassTaker[] = [];

  const pushToTakers = (
    snapshot: SystemSpaceRenderSnapshot | null,
    reducedMotion = false,
  ): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        if (!snapshot) {
          taker.setSystemState(null);
        } else {
          taker.setReducedMotion?.(reducedMotion);
          taker.setSystemState(snapshot);
        }
      } catch (err) {
        obs.error(err, { kind: 'render.system-space.set' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latest !== null && (activeRingKey === null || latest.ringKey === activeRingKey)) {
      pushToTakers(latest.snapshot, latest.reducedMotion);
    } else {
      pushToTakers(null);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev.data as Partial<SystemSpacePortPayload> | null | undefined;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'clear') {
      if (data.ringKey === undefined || latest?.ringKey === data.ringKey) {
        latest = null;
      }
      if (data.ringKey === undefined || activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(null);
      }
      return;
    }
    if (
      data.type === 'setState' &&
      typeof data.ringKey === 'string' &&
      data.snapshot &&
      typeof data.snapshot === 'object'
    ) {
      latest = {
        ringKey: data.ringKey,
        snapshot: data.snapshot,
        reducedMotion: Boolean(data.reducedMotion),
      };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(data.snapshot, Boolean(data.reducedMotion));
      }
    }
  };

  const safeRingKey = (spec: RingSpec | null | undefined): RingKey | null => {
    if (!spec) return null;
    try {
      return ringKey(spec);
    } catch {
      return null;
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
      } catch {
        // Ignore teardown errors on closed ports.
      }
      try {
        activePort.close();
      } catch {
        // Ignore already-closed ports.
      }
    }
    activePort = port;
    port.addEventListener('message', onPortMessage);
    try {
      port.start?.();
    } catch {
      // Ignore start() errors on already-closed ports.
    }
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    if (!isSystemSpacePortMessage(ev?.data)) return;
    bindPort(ev.data.port);
  });

  return {
    onInit(init) {
      baseHooks?.onInit?.(init);
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        latest = null;
        pushToTakers(null);
      }
      baseHooks?.onRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = safeRingKey(ring);
      takers = Array.isArray(passes) ? passes.filter(takesSystemSpace) : [];
      replayActive();
      baseHooks?.onPasses?.(passes, ring);
    },
  };
}

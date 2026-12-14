// Main-thread <-> Render-worker MessagePort bridge for `?flags=survival` (`SurvivalCuesPass`, #5964, #5967).
// Auto-discovered lazily by `apps/web/src/workers/render-bridges-lazy.ts` (`../survival/render-bridge.ts`).
import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';

export const SURVIVAL_PORT_KEY = '__arcwardSurvivalPort';

export interface SurvivalCuesPayload {
  readonly cold: number;
  readonly thirst: number;
  readonly air: number;
  readonly enabled: boolean;
  readonly reducedMotion: boolean;
}

interface SurvivalCuesPassHandle extends RenderPass {
  set(input: SurvivalCuesPayload): void;
}

interface SurvivalRenderSender {
  send(payload: SurvivalCuesPayload): void;
  clear(): void;
  close(): void;
}

type PortMessage =
  | ({ readonly type: 'setCues' } & SurvivalCuesPayload)
  | { readonly type: 'clear' };

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function own(rec: Record<string, unknown>, k: string): unknown {
  return Object.hasOwn(rec, k) ? rec[k] : undefined;
}

function clamp01(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return 0;
  return v >= 1 ? 1 : v;
}

function isSurvivalCuesPass(pass: RenderPass): pass is SurvivalCuesPassHandle {
  const candidate = pass as Partial<SurvivalCuesPassHandle> | null | undefined;
  return Boolean(
    candidate && candidate.name === 'survival-cues' && typeof candidate.set === 'function',
  );
}

function sanitizePayload(raw: unknown): SurvivalCuesPayload | null {
  if (!isPlainRecord(raw)) return null;
  const cold = clamp01(own(raw, 'cold'));
  const thirst = clamp01(own(raw, 'thirst'));
  const air = clamp01(own(raw, 'air'));
  return {
    cold,
    thirst,
    air,
    enabled: own(raw, 'enabled') !== false,
    reducedMotion: own(raw, 'reducedMotion') === true,
  };
}

/** Attaches inside the Render Worker lazily when `?flags=survival` sends its port handoff. */
export function attachRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePass: SurvivalCuesPassHandle | null = null;
  let port: MessagePort | null = null;
  let lastPayload: SurvivalCuesPayload = {
    cold: 0,
    thirst: 0,
    air: 0,
    enabled: true,
    reducedMotion: false,
  };

  const applyToPass = (payload: SurvivalCuesPayload): void => {
    lastPayload = payload;
    if (!activePass) return;
    try {
      activePass.set(payload);
    } catch (err) {
      try {
        obs.error(err, { kind: 'survival.render-bridge.apply' });
      } catch {
        // Ignore obs errors inside worker.
      }
    }
  };

  const bindPort = (nextPort: MessagePort): void => {
    if (port === nextPort) return;
    if (port) {
      try {
        port.close();
      } catch {
        // Ignore previous closed port.
      }
    }
    port = nextPort;
    nextPort.addEventListener('message', (ev) => {
      const rec = isPlainRecord(ev.data) ? ev.data : null;
      if (!rec) return;
      const type = own(rec, 'type');
      if (type === 'clear') {
        applyToPass({ cold: 0, thirst: 0, air: 0, enabled: false, reducedMotion: false });
        return;
      }
      if (type === 'setCues') {
        const parsed = sanitizePayload(rec);
        if (parsed) applyToPass(parsed);
      }
    });
    nextPort.start?.();
  };

  scope.addEventListener('message', (ev) => {
    const rec = isPlainRecord((ev as MessageEvent).data)
      ? ((ev as MessageEvent).data as Record<string, unknown>)
      : null;
    if (!rec || own(rec, SURVIVAL_PORT_KEY) !== true) return;
    const candidatePort = own(rec, 'port');
    if (
      candidatePort &&
      typeof candidatePort === 'object' &&
      typeof (candidatePort as Partial<MessagePort>).addEventListener === 'function'
    ) {
      bindPort(candidatePort as MessagePort);
    }
  });

  return {
    ...baseHooks,
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      baseHooks.onPasses?.(passes, ring);
      activePass = passes.find(isSurvivalCuesPass) ?? null;
      if (activePass) applyToPass(lastPayload);
    },
  };
}

/** Creates a zero-redundant-post main-thread sender over a `MessagePort`. */
export function createSurvivalRenderSender(
  port: Pick<MessagePort, 'postMessage' | 'close'> | null | undefined,
): SurvivalRenderSender {
  let closed = false;
  let lastCold = -1;
  let lastThirst = -1;
  let lastAir = -1;
  let lastEnabled: boolean | null = null;
  let lastReduced: boolean | null = null;

  const post = (msg: PortMessage): void => {
    if (closed || !port) return;
    try {
      port.postMessage(msg);
    } catch {
      // Ignore closed/disposed worker ports cleanly.
    }
  };

  return {
    send(payload) {
      if (closed || !port) return;
      const cold = Math.round(clamp01(payload.cold) * 100) / 100;
      const thirst = Math.round(clamp01(payload.thirst) * 100) / 100;
      const air = Math.round(clamp01(payload.air) * 100) / 100;
      const enabled = payload.enabled !== false;
      const reducedMotion = payload.reducedMotion === true;
      if (
        cold === lastCold &&
        thirst === lastThirst &&
        air === lastAir &&
        enabled === lastEnabled &&
        reducedMotion === lastReduced
      ) {
        return;
      }
      lastCold = cold;
      lastThirst = thirst;
      lastAir = air;
      lastEnabled = enabled;
      lastReduced = reducedMotion;
      post({ type: 'setCues', cold, thirst, air, enabled, reducedMotion });
    },
    clear() {
      lastCold = 0;
      lastThirst = 0;
      lastAir = 0;
      lastEnabled = false;
      post({ type: 'clear' });
    },
    close() {
      if (closed) return;
      post({ type: 'clear' });
      closed = true;
      try {
        port?.close();
      } catch {
        // Ignore already-closed port.
      }
    },
  };
}

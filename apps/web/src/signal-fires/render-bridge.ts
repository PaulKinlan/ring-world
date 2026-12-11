// Carries signal fires from the page to `SignalFiresPass` in the render worker over a private
// MessagePort (`?flags=signal-fires`, task web-signal-fires). The render worker loads this
// file by itself when the page hands it `{ __arcwardSignalFiresPort: true, port }`
// (`workers/render-bridges-lazy.ts`), so `@arcward/core`'s message types are untouched.
import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import type { RenderFire } from './model.ts';

/** Same limits as the pass: four fires close by, and a buffer's worth of points. */
export const SIGNAL_FIRES_BRIDGE_MAX_NEAR = 4;
export const SIGNAL_FIRES_BRIDGE_MAX_FAR = 4096;

export interface SignalFiresPortMessage {
  readonly __arcwardSignalFiresPort: true;
  readonly port: MessagePort;
}

type Payload =
  | {
      readonly type: 'setFires';
      readonly ringKey: string;
      readonly near: readonly RenderFire[];
      readonly far: readonly RenderFire[];
      readonly reducedMotion: boolean;
    }
  | { readonly type: 'clear' };

interface FiresTaker {
  setFires(near: readonly RenderFire[], far: readonly RenderFire[]): void;
  setReducedMotion?(reduced: boolean): void;
}

const takesFires = (pass: RenderPass): pass is RenderPass & FiresTaker =>
  !!pass &&
  pass.name === 'signal-fires' &&
  typeof (pass as Partial<FiresTaker>).setFires === 'function';

const num = (o: Record<string, unknown>, k: string): number =>
  Object.hasOwn(o, k) && typeof o[k] === 'number' && Number.isFinite(o[k])
    ? (o[k] as number)
    : Number.NaN;

/** Keeps only well-formed fires, and only a place and a strength of each. */
export function sanitizeFireList(raw: unknown, max: number): RenderFire[] {
  const out: RenderFire[] = [];
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (out.length >= max) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const p = Object.hasOwn(rec, 'pos') ? rec.pos : null;
    if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
    const pr = p as Record<string, unknown>;
    const pos = { ts0: num(pr, 'ts0'), s: num(pr, 's'), u: num(pr, 'u'), h: num(pr, 'h') };
    if (Number.isNaN(pos.ts0 + pos.s + pos.u + pos.h)) continue;
    const strength = num(rec, 'strength');
    out.push({ pos, strength: Number.isNaN(strength) ? 1 : Math.min(1, Math.max(0, strength)) });
  }
  return out;
}

export interface SignalFiresSender {
  send(
    ringKey: string,
    near: readonly RenderFire[],
    far: readonly RenderFire[],
    reducedMotion: boolean,
  ): void;
  clear(): void;
  close(): void;
}

/** The page's end of the port. */
export function createSignalFiresSender(port: MessagePort): SignalFiresSender {
  let closed = false;
  const post = (payload: Payload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // The worker has gone; the next page load starts a new one.
    }
  };
  return {
    send: (ringKey, near, far, reducedMotion) =>
      post({ type: 'setFires', ringKey, near, far, reducedMotion }),
    clear: () => post({ type: 'clear' }),
    close() {
      if (closed) return;
      post({ type: 'clear' });
      closed = true;
      try {
        port.close();
      } catch {
        // Already closed.
      }
    },
  };
}

/** The render worker's end: receives the port, then feeds every `signal-fires` pass. */
export function attachRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let takers: FiresTaker[] = [];
  let near: RenderFire[] = [];
  let far: RenderFire[] = [];
  let reducedMotion = false;
  /** The ring the fires belong to, and the ring being drawn (null until known). */
  let firesRing: string | null = null;
  let drawnRing: string | null = null;

  const push = (): void => {
    // Fires of another ring are held back until the page sends this ring's.
    const mine = drawnRing === null || firesRing === null || firesRing === drawnRing;
    for (const taker of takers) {
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setFires(mine ? near : [], mine ? far : []);
      } catch (err) {
        obs.error(err, { kind: 'render.signal-fires.set' });
      }
    }
  };

  const onPayload = (e: MessageEvent): void => {
    const d = e.data as Record<string, unknown> | null;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'clear') {
      near = [];
      far = [];
    } else if (d.type === 'setFires') {
      near = sanitizeFireList(d.near, SIGNAL_FIRES_BRIDGE_MAX_NEAR);
      far = sanitizeFireList(d.far, SIGNAL_FIRES_BRIDGE_MAX_FAR);
      firesRing = typeof d.ringKey === 'string' ? d.ringKey : null;
      reducedMotion = d.reducedMotion === true;
    } else {
      return;
    }
    push();
  };

  scope.addEventListener('message', (e: MessageEvent) => {
    const d = e.data as Partial<SignalFiresPortMessage> | null;
    if (!d || typeof d !== 'object' || d.__arcwardSignalFiresPort !== true || !d.port) return;
    d.port.onmessage = onPayload;
  });

  return {
    ...baseHooks,
    onRing(spec: RingSpec) {
      baseHooks.onRing?.(spec);
      try {
        drawnRing = ringKey(spec);
      } catch {
        drawnRing = null;
      }
      push();
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      baseHooks.onPasses?.(passes, ring);
      takers = passes.filter(takesFires);
      push();
    },
  };
}

// Carries a ring pulse from the page to `RingPulsePass` in the render worker over a private
// MessagePort (`?flags=ring-pulse`). The render worker loads this file by itself when the page
// hands it `{ __arcwardRingPulsePort: true, port }` (`workers/render-bridges-lazy.ts`).
import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import type { RenderWorkerHooks, RingPulseInput } from '@arcward/render';

export interface PulsePayload {
  /** Null takes away a pulse that is out. */
  readonly pulse: RingPulseInput | null;
  readonly reducedMotion: boolean;
}

interface PulseTaker {
  setPulse(pulse: RingPulseInput | null): void;
  setReducedMotion(reduced: boolean): void;
}

const takesPulse = (pass: RenderPass): pass is RenderPass & PulseTaker =>
  pass?.name === 'ring-pulse' && typeof (pass as Partial<PulseTaker>).setPulse === 'function';

export function attachRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
  nowMs: () => number = () => performance.now(),
): RenderWorkerHooks {
  let takers: PulseTaker[] = [];
  let latest: PulsePayload | null = null;
  let latestAtMs = 0;
  // The pass loads after the first frame and is rebuilt when quality changes, so a pulse can be
  // older than the pass that draws it. Its age puts the light where the captions say it is.
  const give = (taker: PulseTaker): void => {
    if (!latest) return;
    const { pulse, reducedMotion } = latest;
    taker.setReducedMotion(reducedMotion);
    taker.setPulse(pulse && { ...pulse, ageS: (nowMs() - latestAtMs) / 1000 });
  };
  scope.addEventListener('message', (e: MessageEvent) => {
    const d = e.data as { __arcwardRingPulsePort?: unknown; port?: MessagePort } | null;
    if (d?.__arcwardRingPulsePort !== true || !d.port) return;
    d.port.onmessage = (m: MessageEvent<PulsePayload>) => {
      latest = m.data;
      latestAtMs = nowMs();
      for (const taker of takers) give(taker);
    };
  });
  return {
    ...baseHooks,
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      baseHooks.onPasses?.(passes, ring);
      takers = passes.filter(takesPulse);
      for (const taker of takers) give(taker);
    },
  };
}

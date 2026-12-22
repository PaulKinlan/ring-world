import type { RenderPass, RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { attachRenderBridge, type PulsePayload } from './render-bridge.ts';

const RING = {} as RingSpec;
const PULSE = { originS: 12, playS: 30 };

function wire() {
  const listeners: ((e: MessageEvent) => void)[] = [];
  const scope = {
    addEventListener: (_t: string, fn: (e: MessageEvent) => void) => void listeners.push(fn),
  };
  const clock = { ms: 1000 };
  const hooks = attachRenderBridge(scope as never, {}, () => clock.ms);
  const port = { onmessage: null as ((m: { data: PulsePayload }) => void) | null };
  for (const fn of listeners) {
    fn({ data: { __arcwardRingPulsePort: true, port } } as unknown as MessageEvent);
  }
  const pass = { name: 'ring-pulse', setPulse: vi.fn(), setReducedMotion: vi.fn() };
  return {
    clock,
    pass,
    addPass: () => hooks.onPasses?.([pass as unknown as RenderPass], RING),
    send: (data: PulsePayload) => port.onmessage?.({ data }),
  };
}

describe('ring pulse render bridge', () => {
  it('hands a pulse to the pass at once', () => {
    const w = wire();
    w.addPass();
    w.send({ pulse: PULSE, reducedMotion: true });
    expect(w.pass.setReducedMotion).toHaveBeenLastCalledWith(true);
    expect(w.pass.setPulse).toHaveBeenLastCalledWith({ ...PULSE, ageS: 0 });
  });

  it('hands over a pulse sent before the pass had loaded, with its age', () => {
    const w = wire();
    w.send({ pulse: PULSE, reducedMotion: false });
    w.clock.ms += 2500;
    w.addPass();
    expect(w.pass.setPulse).toHaveBeenLastCalledWith({ ...PULSE, ageS: 2.5 });
  });

  it('takes a pulse away, also for a pass that loads later', () => {
    const w = wire();
    w.send({ pulse: PULSE, reducedMotion: false });
    w.send({ pulse: null, reducedMotion: false });
    w.addPass();
    expect(w.pass.setPulse).toHaveBeenLastCalledWith(null);
  });
});

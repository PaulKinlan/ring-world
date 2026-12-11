// Node tests for the signal fires render bridge (`web-signal-fires`, #4926).
import type { RenderPass, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { ringSpecFromName } from '../world.ts';
import {
  attachRenderBridge,
  createSignalFiresSender,
  SIGNAL_FIRES_BRIDGE_MAX_FAR,
  sanitizeFireList,
} from './render-bridge.ts';

const fire = (s: number, strength = 1) => ({ pos: { ts0: 0, s, u: 0, h: 0 }, strength });

function wire() {
  const listeners: ((e: MessageEvent) => void)[] = [];
  const scope = {
    addEventListener: (_t: string, fn: (e: MessageEvent) => void) => void listeners.push(fn),
  };
  const hooks = attachRenderBridge(scope as never, {});
  const channel = new MessageChannel();
  for (const fn of listeners) {
    fn({ data: { __arcwardSignalFiresPort: true, port: channel.port2 } } as MessageEvent);
  }
  const pass = { name: 'signal-fires', setFires: vi.fn(), setReducedMotion: vi.fn() };
  const sender = createSignalFiresSender(channel.port1);
  const settle = () => new Promise((r) => setTimeout(r, 20));
  return { hooks, pass, sender, settle, close: () => channel.port1.close() };
}

const RING = {} as RingSpec;

describe('signal fires render bridge', () => {
  it('carries near and far fires from the page to the pass', async () => {
    const w = wire();
    w.hooks.onPasses?.([w.pass as unknown as RenderPass], RING);
    w.sender.send('ring-a', [fire(10)], [fire(20), fire(30)], false);
    await w.settle();
    expect(w.pass.setFires).toHaveBeenLastCalledWith([fire(10)], [fire(20), fire(30)]);
    w.close();
  });

  it('replays the latest fires when the passes are rebuilt', async () => {
    const w = wire();
    w.sender.send('ring-a', [fire(10)], [], true);
    await w.settle();
    w.hooks.onPasses?.([w.pass as unknown as RenderPass], RING);
    expect(w.pass.setFires).toHaveBeenLastCalledWith([fire(10)], []);
    expect(w.pass.setReducedMotion).toHaveBeenLastCalledWith(true);
    w.close();
  });

  it('clear empties the pass', async () => {
    const w = wire();
    w.hooks.onPasses?.([w.pass as unknown as RenderPass], RING);
    w.sender.send('ring-a', [fire(10)], [fire(20)], false);
    w.sender.clear();
    await w.settle();
    expect(w.pass.setFires).toHaveBeenLastCalledWith([], []);
    w.close();
  });

  it('drops anything that is not a fire, and anything extra on one', () => {
    expect(
      sanitizeFireList(
        [
          fire(1),
          null,
          'x',
          { pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 } },
          { pos: { ts0: 0, s: 2, u: 0, h: 0 }, strength: 9, text: 'hello' },
        ],
        10,
      ),
    ).toEqual([fire(1), fire(2)]);
    const many = Array.from({ length: SIGNAL_FIRES_BRIDGE_MAX_FAR + 50 }, (_, i) => fire(i % 60));
    expect(sanitizeFireList(many, SIGNAL_FIRES_BRIDGE_MAX_FAR)).toHaveLength(
      SIGNAL_FIRES_BRIDGE_MAX_FAR,
    );
    expect(sanitizeFireList('nope', 4)).toEqual([]);
  });

  it('holds back fires that belong to another ring', async () => {
    const w = wire();
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
    w.hooks.onPasses?.([w.pass as unknown as RenderPass], spec);
    w.hooks.onRing?.(spec);
    w.sender.send('some-other-ring', [fire(10)], [fire(20)], false);
    await w.settle();
    expect(w.pass.setFires).toHaveBeenLastCalledWith([], []);
    w.sender.send(ringKey(spec), [fire(10)], [fire(20)], false);
    await w.settle();
    expect(w.pass.setFires).toHaveBeenLastCalledWith([fire(10)], [fire(20)]);
    w.close();
  });

  it('keeps the hooks it was given', () => {
    const onRing = vi.fn();
    const hooks = attachRenderBridge({ addEventListener() {} } as never, { onRing });
    hooks.onRing?.(RING);
    expect(onRing).toHaveBeenCalledWith(RING);
  });
});

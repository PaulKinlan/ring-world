import type { MainToRender, RenderPass } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { createWaterHouseBridge, enqueueRenderWorkerEarly } from './pass-targets.ts';

const spec = {
  ...ringSpecFromName('sill-weir', { ringClass: 'small' }).spec,
  terrainVersion: 2 as const,
};
const other = ringSpecFromName('amber-hollow').spec;
const flags = new Set(['hero-landmarks', 'water-house', 'ring-repairs']);
const pos = { ts0: 272725, s: 21.3333, u: -214435.11, h: 681.13 };
const site = { faultId: 'ls-8', pos, completed: true };
const update = { v: 1, type: 'setWaterHouseSite', ringKey: ringKey(spec), site } as const;
const clear = { ...update, site: null };

function target() {
  const setWaterHouseSite = vi.fn();
  const passes = [{ name: 'hero-landmarks', setWaterHouseSite }] as unknown as RenderPass[];
  return { passes, setWaterHouseSite };
}

describe('solo water-house bridge', () => {
  it('pins the primary fixture identity', () => {
    expect(update.ringKey).toBe('1-dev:d1257431e23b586d:4905dbdbb0bf4874');
  });

  it('keeps the web default atmosphere and offline fixture save keys distinct', () => {
    const live = ringSpecFromName(
      'sill-weir',
      { ringClass: 'small' },
      { terrainVersion: 2, classAtmosphere: true },
    ).spec;
    const liveUpdate = { ...update, ringKey: ringKey(live) };
    const bridge = createWaterHouseBridge();
    const pass = target();
    bridge.setRing(live, flags);
    bridge.mount(pass.passes, live, true);
    const early: MainToRender[] = [];
    for (const message of [update, liveUpdate, clear]) enqueueRenderWorkerEarly(early, message, 16);
    for (const message of early) if (message.type === 'setWaterHouseSite') bridge.apply(message);
    expect(pass.setWaterHouseSite.mock.calls).toEqual([[site]]);
    bridge.apply(clear);
    expect(pass.setWaterHouseSite).toHaveBeenCalledTimes(1);
    bridge.apply({ ...liveUpdate, site: null });
    expect(pass.setWaterHouseSite).toHaveBeenLastCalledWith(null);
  });

  it('coalesces early clear and discards updates across A → B → A', () => {
    const early: MainToRender[] = [];
    const queue = (m: MainToRender) => enqueueRenderWorkerEarly(early, m, 16);
    queue(update);
    queue(clear);
    expect(early).toEqual([clear]);
    queue(update);
    queue({ v: 1, type: 'setRing', spec: other });
    queue({ v: 1, type: 'setRing', spec });
    expect(early.map((m) => m.type)).toEqual(['setRing']);
  });

  it('replays once on late mount and recovery, never after a clear or ring swap', () => {
    const bridge = createWaterHouseBridge();
    const first = target();
    const recovered = target();
    bridge.setRing(spec, flags);
    bridge.apply(update);
    bridge.apply(update);
    bridge.mount(first.passes, spec, false);
    expect(first.setWaterHouseSite).not.toHaveBeenCalled();
    bridge.mount(first.passes, spec, true);
    bridge.mount(first.passes, spec, true);
    bridge.apply(update);
    expect(first.setWaterHouseSite.mock.calls).toEqual([[site]]);
    bridge.mount(recovered.passes, spec, true);
    bridge.apply({ ...clear, ringKey: ringKey(other) });
    expect(recovered.setWaterHouseSite.mock.calls).toEqual([[site]]);
    bridge.apply(clear);
    bridge.mount(first.passes, spec, true);
    expect(first.setWaterHouseSite).toHaveBeenCalledTimes(1);
    bridge.apply(update);
    bridge.setRing(other, flags);
    bridge.apply(update);
    bridge.setRing(spec, flags);
    bridge.mount(recovered.passes, spec, true);
    expect(recovered.setWaterHouseSite.mock.calls).toEqual([[site], [null]]);
    bridge.apply(update);
    bridge.reset();
    expect(recovered.setWaterHouseSite).toHaveBeenLastCalledWith(null);
  });

  it('rejects invalid payloads, unsupported rings and disabled flags', () => {
    const bridge = createWaterHouseBridge();
    const pass = target();
    bridge.setRing(spec, flags);
    bridge.mount(pass.passes, spec, true);
    for (const bad of [
      { ...site, faultId: 'ls-9' },
      { ...site, completed: 1 },
      ...['ts0', 's', 'u', 'h'].flatMap((k) =>
        [NaN, Infinity, 1].map((n) => ({ ...site, pos: { ...pos, [k]: n } })),
      ),
    ]) {
      bridge.apply({ ...update, site: bad as typeof site });
    }
    bridge.apply({ ...update, ringKey: ringKey(other) });
    bridge.setRing(other, flags);
    bridge.apply({ ...update, ringKey: ringKey(other) });
    bridge.setRing(spec, new Set([...flags, 'shared-worlds']));
    bridge.apply(update);
    bridge.setRing(spec, new Set());
    bridge.apply(update);
    expect(pass.setWaterHouseSite).not.toHaveBeenCalled();
  });
});

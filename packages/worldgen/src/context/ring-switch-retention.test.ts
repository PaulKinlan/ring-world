import v8 from 'node:v8';
import vm from 'node:vm';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createCaveSample } from '../caves/index.ts';
import { caveSampleInto } from '../caves/sdf.ts';
import { featuresNear } from '../features/walking.ts';
import { placePlants } from '../life/placement/place.ts';
import { generateOverview } from '../overview/overview.ts';
import { telescopeView } from '../telescope/view.ts';
import { generateTile } from '../terrain/tile.ts';
import { fillPaddedChunk } from '../volume/field.ts';
import { raycastVolume } from '../volume/raycast.ts';
import { createVolumeStore } from '../volume/store.ts';
import { carvePoint, resetPointCache } from '../water/carve/valley.ts';
import { type RingContext, ringContext } from './ring-context.ts';

async function forceGc(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
  v8.setFlagsFromString('--expose_gc');
  const gc = vm.runInNewContext('gc') as (() => void) | undefined;
  gc?.();
  gc?.();
}

describe('worldgen ring-switch memory retention (#6076)', () => {
  it('releases prior RingContext across A -> B -> A single-place, tile, cave, feature, and volume queries', async () => {
    resetPointCache();

    const exerciseRing = (
      preset: typeof presets.great | typeof presets.small,
    ): WeakRef<RingContext> => {
      const ctx = ringContext(ringSpecFromName('amber-reach', preset).spec);
      carvePoint(ctx, 10, 12, 16, 40, true, null);
      generateTile(ctx, { level: 0, ts: 10, tu: 0 });
      placePlants(ctx, { level: 2, ts: 2, tu: 0 });
      const caveOut = createCaveSample();
      caveSampleInto(ctx, 10, 12, 16, -20, 40, -100, caveOut);
      telescopeView(ctx, { ts0: 10, s: 12, u: 16 }, 512, 0);
      featuresNear(ctx, { ts0: 10, s: 12, u: 16, h: 40 }, 300);
      generateOverview(ctx, 32, 8);
      const store = createVolumeStore(ctx);
      fillPaddedChunk(ctx, store, { cs: 40, cu: 0, ch: 0 });
      raycastVolume(ctx, store, { ts0: 10, s: 12, u: 16, h: 120 }, [0, 0, -1], 200);
      return new WeakRef(ctx);
    };

    const refA1 = exerciseRing(presets.great);
    const refB1 = exerciseRing(presets.small);
    await forceGc();
    expect(refA1.deref()).toBeUndefined();

    const refA2 = exerciseRing(presets.great);
    await forceGc();
    expect(refB1.deref()).toBeUndefined();

    const refB2 = exerciseRing(presets.small);
    await forceGc();
    expect(refA2.deref()).toBeUndefined();
    expect(refB2.deref()).toBeDefined();

    resetPointCache();
  });
});

import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import {
  ensureGeneratorForSpec,
  getWorldGenerator,
  registerWorldGenerator,
  survivalProfileOf,
  unregisterWorldGenerator,
} from '@arcward/worldgen';
import { expect, it } from 'vitest';
import { SurvivalWorldAdapter } from './world-adapter.ts';

it('uses loaded terrain for snapshots and survival ticks without resetting the ring', async () => {
  const generator = 'oneill-habitat-v1';
  const previous = getWorldGenerator(generator);
  const spec = {
    ...ringSpecFromName('island-repair', cylinderPresets.islandThree).spec,
    condition: 'failing' as const,
  };
  const pos = { ts0: 0, s: 0, u: 0, h: 15 };
  function start() {
    const adapter = new SurvivalWorldAdapter({
      storage: null,
      nowMs: () => 0,
      pathname: '/',
      playerId: 'solo',
      defaultNewRingMode: 'survival',
      waterLevelM: 0,
    });
    adapter.resetForRing(spec, pos);
    return adapter;
  }
  unregisterWorldGenerator(generator);
  try {
    const adapter = start();
    const cold = adapter.getSnapshot();
    const initialHydration = cold.survival.hydration;
    await ensureGeneratorForSpec(spec);
    const ready = survivalProfileOf(spec);
    expect(cold.profile?.waterRate).not.toBe(ready.waterRate);
    expect(adapter.getSnapshot().profile).toBe(ready);

    const app = {
      spec,
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 60, mode: 'walk' as const }),
      readLiveView: () => null,
      onRingChange: () => () => {},
    };
    const tick = adapter.step(app).snapshot;
    expect(tick.survival.hydration).toBeLessThan(initialHydration);
    expect(tick.survival.hydration).toBe(start().step(app).snapshot.survival.hydration);
  } finally {
    unregisterWorldGenerator(generator);
    if (previous.id === generator) registerWorldGenerator(previous);
  }
});

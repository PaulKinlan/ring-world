import { INPUT_BUTTONS } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import {
  createFlatGround,
  createWorld,
  discoverCoreSystems,
  EYE_HEIGHT_M,
  setCraftReducedMotion,
  setCraftTier,
  setPlayerGround,
  setRing,
  setThermalsFeatureSource,
  setThermalsGround,
  stepWorld,
  TICK_S,
  thermalsSystem,
} from '@arcward/sim';
import { expect, it, vi } from 'vitest';
import { serveWing } from './wing-sim.ts';
import type { WingFrame } from './wing-view.ts';

it('tracks real thermal ownership and trim through launch, flare, landing and mount', () => {
  const { spec } = ringSpecFromName('wing-test', { ringClass: 'small' });
  const world = createWorld(['ring-thermals', 'craft', 'traversal-feel']);
  const systems = [...discoverCoreSystems(), thermalsSystem].sort((a, b) => a.order - b.order);
  const ground = createFlatGround(spec.circumferenceM, 0);
  setPlayerGround(world, ground);
  setThermalsGround(world, ground);
  setThermalsFeatureSource(world, () => []);
  setRing(world, spec, { ts0: 2, s: 10, u: 0, h: 10 + EYE_HEIGHT_M }, [0, 0]);
  setCraftTier(world, 'suit');
  const postMessage = vi.fn<(frame: WingFrame) => void>();
  const port = { postMessage } as unknown as MessagePort;
  serveWing(port, () => world, 0);
  const sample = () => {
    port.onmessage?.(new MessageEvent('message', { data: 1 }));
    return postMessage.mock.calls.at(-1)?.[0];
  };
  const tick = (buttons = 0, jumpPresses = 0) =>
    stepWorld(world, systems, { ...world.input.cur, buttons, jumpPresses }, { x: 0, y: 0 }, TICK_S);
  tick();
  tick();
  expect(sample()).toMatchObject({
    ringKey: ringKey(spec),
    pose: { open: 0 },
    eyeHeight: EYE_HEIGHT_M,
  });
  tick(INPUT_BUTTONS.jump, 1);
  expect(sample()?.pose?.open).toBe(0); // Suit boost, not a glide yet.
  for (let i = 0; i < 60 && !sample()?.pose?.flare; i++) tick(INPUT_BUTTONS.jump, 1);
  expect(sample()?.pose?.flare).toBe(1);
  for (let i = 0; i < 20; i++) tick(0, 1);
  expect(sample()?.pose).toMatchObject({ open: 1, flare: 0 });
  setCraftReducedMotion(world, true);
  tick(INPUT_BUTTONS.jump, 2);
  expect(sample()?.pose).toEqual({ open: 1, flare: 1, bank: 0 });
  for (let i = 0; i < 600 && world.view.pos.h > EYE_HEIGHT_M; i++) tick(INPUT_BUTTONS.crouch, 2);
  expect(world.view.pos.h).toBeCloseTo(EYE_HEIGHT_M);
  expect(sample()?.pose?.open).toBe(0);
  setCraftTier(world, 'ship');
  expect(sample()?.pose).toBeNull();
});

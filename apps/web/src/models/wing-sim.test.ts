import { INPUT_BUTTONS } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import * as sim from '@arcward/sim';
import { expect, it, vi } from 'vitest';
import { serveWing } from './wing-sim.ts';
import type { WingFrame } from './wing-view.ts';

it('tracks real thermal ownership and trim through launch, flare, landing and mount', () => {
  const { spec } = ringSpecFromName('wing-test', { ringClass: 'small' });
  const world = sim.createWorld(['ring-thermals', 'craft', 'traversal-feel']);
  const systems = sim.sortSystems([...sim.discoverCoreSystems(), sim.thermalsSystem]);
  const ground = sim.createFlatGround(spec.circumferenceM, 0);
  const eyeHeight = sim.EYE_HEIGHT_M;
  sim.setPlayerGround(world, ground);
  sim.setThermalsGround(world, ground);
  sim.setThermalsFeatureSource(world, () => []);
  sim.setRing(world, spec, { ts0: 2, s: 10, u: 0, h: 10 + eyeHeight }, [0, 0]);
  sim.setCraftTier(world, 'suit');
  const postMessage = vi.fn<(frame: WingFrame) => void>();
  const port = { postMessage } as unknown as MessagePort;
  serveWing(port, () => world, 0);
  const sample = () => {
    port.onmessage?.(new MessageEvent('message', { data: 1 }));
    return postMessage.mock.calls.at(-1)?.[0];
  };
  const tick = (buttons = 0, jumpPresses = 0) => {
    const input = { ...world.input.cur, buttons, jumpPresses };
    sim.stepWorld(world, systems, input, { x: 0, y: 0 });
  };
  tick();
  tick();
  expect(sample()).toMatchObject({ ringKey: ringKey(spec), pose: { open: 0 }, eyeHeight });
  tick(INPUT_BUTTONS.jump, 1);
  expect(sample()?.pose?.open).toBe(0); // Suit boost, not a glide yet.
  for (let i = 0; i < 60 && !sample()?.pose?.flare; i++) tick(INPUT_BUTTONS.jump, 1);
  expect(sample()?.pose?.flare).toBe(1);
  for (let i = 0; i < 20; i++) tick(0, 1);
  expect(sample()?.pose).toMatchObject({ open: 1, flare: 0 });
  sim.setCraftReducedMotion(world, true);
  tick(INPUT_BUTTONS.jump, 2);
  expect(sample()?.pose).toEqual({ open: 1, flare: 1, bank: 0 });
  for (let i = 0; i < 600 && world.view.pos.h > eyeHeight; i++) tick(INPUT_BUTTONS.crouch, 2);
  expect(world.view.pos.h).toBeCloseTo(eyeHeight);
  expect(sample()?.pose?.open).toBe(0);
  sim.setCraftTier(world, 'ship');
  expect(sample()?.pose).toBeNull();
});

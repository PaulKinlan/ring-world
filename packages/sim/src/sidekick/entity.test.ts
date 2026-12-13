import { deltaPosS, type SidekickBehaviour, type SidekickTask } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { input, testRing } from '../core/test-fixtures.ts';
import { TICK_S } from '../core/tick-hz.ts';
import { createWorld, setRing } from '../core/world.ts';
import { createHeightFieldGround, EYE_HEIGHT_M } from '../player/capsule.ts';
import { setPlayerGround } from '../player/system.ts';
import { bindSidekick, handleSidekick, system } from './entity.ts';

const address = { ownerId: 'pilot', sidekick: 'pilot:1' };
const spawn = { v: 1, type: 'sidekickSpawn', ...address } as const;
const recall = { ...spawn, type: 'sidekickRecall' } as const;
const follow = { kind: 'follow', keepDistM: 3 } as const;
const go = { kind: 'go_to', to: '@place:camp' } as const;
const start = { ts0: 0, s: 1, u: 0, h: EYE_HEIGHT_M };

function setup(enabled = true) {
  const world = createWorld(enabled ? ['sidekick'] : []);
  const ring = testRing();
  setRing(world, ring, start, [0, 0]);
  world.view.mode = 'walk';
  setPlayerGround(
    world,
    createHeightFieldGround(() => 0, ring.circumferenceM),
  );
  bindSidekick(world, 'pilot', (ref) => (ref === go.to ? { ...start, h: 0, u: 12 } : null));
  const send = (behaviour: SidekickBehaviour, id = 'a', override: Partial<SidekickTask> = {}) =>
    handleSidekick(world, {
      v: 1,
      type: 'sidekickTask',
      task: { ...address, id, commandId: `cmd:${id}`, behaviour, ...override },
    });
  function tick(n = 1) {
    for (let i = 0; i < n; i++) system.tick(world, TICK_S);
    const last = world.outbox.at(-1);
    if (last?.type !== 'sidekickState') throw new Error('missing state');
    return last;
  }
  return { world, ring, send, tick };
}

it('requires flag, ring-bound trusted session and matching owner and drone on every command', () => {
  const off = setup(false).world;
  expect(handleSidekick(off, spawn)).toBe(false);
  const { world, send, tick } = setup();
  expect(handleSidekick(world, { ...spawn, ownerId: 'other', sidekick: 'other:1' })).toBe(false);
  expect(handleSidekick(world, spawn)).toBe(true);
  expect(handleSidekick(world, spawn)).toBe(false);
  expect(send(go, 'wrong', { ownerId: 'other' })).toBe(false);
  expect(send(go, 'wrong', { sidekick: 'pilot:2' })).toBe(false);
  expect(send(follow)).toBe(true);
  expect(handleSidekick(world, { ...recall, ownerId: 'other' })).toBe(false);
  expect(tick().queue.map((t) => t.id)).toEqual(['a']);
  world.outbox.length = 0;
  setRing(world, testRing(), start, [0, 0]);
  system.tick(world, TICK_S);
  expect(world.outbox).toEqual([]);
  expect(handleSidekick(world, spawn)).toBe(false);
});

it('keeps distance across the seam, tracks flight, jumps after fast travel and lands', () => {
  const { world, ring, send, tick } = setup();
  handleSidekick(world, spawn);
  send(follow);
  for (let i = 0; i < 120; i++) {
    world.view.pos.s += 3 * TICK_S;
    const p = tick().pose.pos;
    expect(deltaPosS(p, world.view.pos, ring.circumferenceM)).toBeCloseTo(3, 1);
  }
  world.view.mode = 'fly';
  world.view.pos.h = 25;
  for (let i = 0; i < 120; i++) {
    world.view.pos.u += 12 * TICK_S;
    tick();
  }
  const air = tick();
  expect(air.mode).toBe('fly');
  expect(air.pose.pos.h).toBeCloseTo(25, 0);
  expect(
    Math.hypot(
      deltaPosS(air.pose.pos, world.view.pos, ring.circumferenceM),
      air.pose.pos.u - world.view.pos.u,
    ),
  ).toBeCloseTo(3, 0);
  world.view.pos.ts0 = 400;
  expect(deltaPosS(tick().pose.pos, world.view.pos, ring.circumferenceM)).toBeCloseTo(3);
  world.view.mode = 'walk';
  world.view.pos.h = EYE_HEIGHT_M;
  expect(tick()).toMatchObject({ mode: 'walk', pose: { pos: { h: 0 } } });
});

it('replays FIFO navigation, wait and return identically without touching owner input or pose', () => {
  function replay() {
    const { world, send, tick } = setup();
    const before = structuredClone([world.view, world.input]);
    handleSidekick(world, spawn);
    send(go);
    send({ kind: 'wait' }, 'b');
    send({ kind: 'return' }, 'c');
    const first = tick();
    expect(tick(400).status).toBe('idle');
    expect(first.queue.map((t) => t.id)).toEqual(['a', 'b', 'c']);
    const events = world.outbox.filter((m) => m.type === 'sidekickEvent');
    expect(events.map((m) => [m.commandId, m.event])).toEqual(
      ['a', 'b', 'c'].map((id) => [`cmd:${id}`, 'done']),
    );
    expect(world.outbox.some((m) => m.type === 'sidekickState' && m.pose.pos.u > 10)).toBe(true);
    expect([world.view, world.input]).toEqual(before);
    return world.outbox;
  }
  expect(replay()).toEqual(replay());
});

it('refuses malformed tasks and blocks unresolved references without moving', () => {
  const { world, send, tick } = setup();
  handleSidekick(world, spawn);
  expect(send({ ...follow, keepDistM: Number.NaN })).toBe(false);
  send({ ...go, to: '@target' }, 'lost');
  expect(tick().status).toBe('blocked');
  expect(world.outbox).toContainEqual(
    expect.objectContaining({ type: 'sidekickEvent', taskId: 'lost', reason: 'unresolved' }),
  );
});

it('recall clears active navigation and pending tasks and turns back within one tick', () => {
  const { world, send, tick } = setup();
  handleSidekick(world, spawn);
  send(go);
  send(follow, 'b');
  const away = tick(60);
  expect(handleSidekick(world, recall)).toBe(true);
  const back = tick();
  expect(back.queue).toHaveLength(0);
  expect(back.pose.pos.u).toBeLessThan(away.pose.pos.u);
  expect(tick(100).status).toBe('idle');
});

it('bounds the FIFO, rejects duplicate ids and lets recall preempt a full queue', () => {
  const { world, send, tick } = setup();
  handleSidekick(world, spawn);
  for (let i = 0; i < 16; i++) expect(send(go, String(i))).toBe(true);
  expect(send(go, '0')).toBe(false);
  expect(send(go, 'extra')).toBe(false);
  expect(world.outbox.at(-1)).toMatchObject({ event: 'refused', reason: 'budget' });
  handleSidekick(world, recall);
  expect(tick().queue).toEqual([]);
});

it('binds the target once, reports autopilot timeout and continues with the next task', () => {
  const { world, send, tick } = setup();
  let resolutions = 0;
  bindSidekick(world, address.ownerId, () => {
    resolutions++;
    return { ...start, u: 10000 };
  });
  handleSidekick(world, spawn);
  send(go);
  send({ kind: 'wait' }, 'stop');
  for (let i = 0; i < 2000; i++) {
    if (tick().status === 'stuck') break;
    world.outbox.length = 0;
  }
  expect(resolutions).toBe(1);
  expect(world.outbox[0]).toMatchObject({
    type: 'sidekickEvent',
    event: 'stuck',
    reason: 'unreachable',
  });
  expect(tick().status).toBe('idle');
});

it('flies a navigation task in the fixed tick and stops until another command', () => {
  const { world, send, tick } = setup();
  world.view.mode = 'fly';
  world.view.pos.h = 10;
  handleSidekick(world, spawn);
  send(go);
  send({ kind: 'wait' }, 'stop');
  for (let i = 0; i < 60; i++) stepWorld(world, [system], input(), { x: 0, y: 0 });
  const stopped = tick();
  expect(world.tick).toBe(60);
  expect(stopped).toMatchObject({ mode: 'fly', status: 'idle', queue: [] });
  expect(stopped.pose.pos.u).toBeGreaterThan(10);
  world.view.pos.u = 1000;
  expect(tick(10).pose).toEqual(stopped.pose);
  bindSidekick(world, null);
  expect(handleSidekick(world, recall)).toBe(false);
});

it('catches up when a wall prevents a return from progressing', () => {
  const { world, ring, send, tick } = setup();
  handleSidekick(world, spawn);
  setPlayerGround(
    world,
    createHeightFieldGround((_ts, _s, u) => (u > 2 && u < 4 ? 30 : 0), ring.circumferenceM),
  );
  world.view.pos.u = 20;
  send({ kind: 'return' });
  const result = tick(360);
  expect(result.status).toBe('idle');
  expect(result.pose.pos.u).toBeGreaterThan(17);
});

it.each(['walk', 'fly', 'go_to'] as const)(
  'budgets active %s including snapshots',
  async (mode) => {
    const { world, send } = setup();
    if (mode === 'fly') {
      world.view.mode = 'fly';
      world.view.pos.h = 25;
    }
    if (mode !== 'go_to') {
      handleSidekick(world, spawn);
      send(follow);
    }
    const n = 600;
    const batch = () => {
      if (mode === 'go_to') {
        bindSidekick(world, address.ownerId, () => ({ ...start, u: 1000 }));
        handleSidekick(world, spawn);
        send(go);
      }
      for (let i = 0; i < n; i++) {
        if (mode !== 'go_to') world.view.pos.u += TICK_S * 4;
        system.tick(world, TICK_S);
        world.outbox.length = 0;
      }
    };
    batch();
    const ms = (await measureBudget(batch, { rounds: 3, pauseMs: 5 })).normalisedMs / n;
    console.log(`Sidekick ${mode} ms/tick`, ms);
    expect(ms).toBeLessThan(2); // 0.2 ms real budget, 10x shared-runner guard
  },
);

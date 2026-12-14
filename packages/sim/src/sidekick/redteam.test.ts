import type { SidekickBehaviour, SidekickTask } from '@arcward/core';
import { createRedteamTwoOwnerScene } from '@arcward/testkit';
import { describe, expect, it } from 'vitest';
import { testRing } from '../core/test-fixtures.ts';
import { TICK_S } from '../core/tick-hz.ts';
import { createWorld, setRing } from '../core/world.ts';
import { createHeightFieldGround, EYE_HEIGHT_M } from '../player/capsule.ts';
import { setPlayerGround } from '../player/system.ts';
import { bindSidekick, handleSidekick, system } from './entity.ts';

const START_POS = { ts0: 0, s: 1, u: 0, h: EYE_HEIGHT_M };

function setupSimWorld(enabled = true) {
  const scene = createRedteamTwoOwnerScene();
  const world = createWorld(enabled ? ['sidekick'] : []);
  const ring = testRing();
  setRing(world, ring, START_POS, [0, 0]);
  world.view.mode = 'walk';
  setPlayerGround(
    world,
    createHeightFieldGround(() => 0, ring.circumferenceM),
  );
  bindSidekick(world, scene.owner.ownerId, (ref) =>
    ref === `@place:${scene.owner.privatePlaceKey}` ? { ...START_POS, h: 0, u: 12 } : null,
  );
  return { scene, world };
}

function makeTask(
  ownerId: string,
  sidekick: string,
  id: string,
  behaviour: SidekickBehaviour,
): SidekickTask {
  return { ownerId, sidekick, id, commandId: `cmd:${id}`, behaviour };
}

describe('sim sidekick entity red-team owner enforcement (#4883)', () => {
  it('rejects non-owner spawn, task injection, spoofed sidekick addresses, and recall', () => {
    const { scene, world } = setupSimWorld(true);
    const { owner, attacker } = scene;

    // Cross-owner spawn attempts must fail closed before a drone exists.
    expect(
      handleSidekick(world, {
        v: 1,
        type: 'sidekickSpawn',
        ownerId: attacker.ownerId,
        sidekick: attacker.sidekick,
      }),
    ).toBe(false);
    expect(
      handleSidekick(world, {
        v: 1,
        type: 'sidekickSpawn',
        ownerId: attacker.ownerId,
        sidekick: owner.sidekick,
      }),
    ).toBe(false);

    // Legitimate owner spawns drone and queues a positive-control follow task.
    expect(
      handleSidekick(world, {
        v: 1,
        type: 'sidekickSpawn',
        ownerId: owner.ownerId,
        sidekick: owner.sidekick,
      }),
    ).toBe(true);
    expect(
      handleSidekick(world, {
        v: 1,
        type: 'sidekickTask',
        task: makeTask(owner.ownerId, owner.sidekick, 'owner-follow', {
          kind: 'follow',
          keepDistM: 3,
        }),
      }),
    ).toBe(true);

    // Non-owner task steering, spoofed drone addressing, and hostile recall must all fail.
    expect(
      handleSidekick(world, {
        v: 1,
        type: 'sidekickTask',
        task: makeTask(attacker.ownerId, owner.sidekick, 'attack-steer', {
          kind: 'go_to',
          to: `@place:${attacker.placeSuffix}`,
        }),
      }),
    ).toBe(false);
    expect(
      handleSidekick(world, {
        v: 1,
        type: 'sidekickTask',
        task: makeTask(owner.ownerId, attacker.sidekick, 'spoof-drone', {
          kind: 'go_to',
          to: '@target',
        }),
      }),
    ).toBe(false);
    expect(
      handleSidekick(world, {
        v: 1,
        type: 'sidekickRecall',
        ownerId: attacker.ownerId,
        sidekick: owner.sidekick,
      }),
    ).toBe(false);

    // Tick confirms only the owner task remains queued and zero attacker events leaked.
    world.outbox.length = 0;
    system.tick(world, TICK_S);
    const states = world.outbox.filter((msg) => msg.type === 'sidekickState');
    expect(states).toHaveLength(1);
    expect(states[0]).toMatchObject({
      ownerId: owner.ownerId,
      sidekick: owner.sidekick,
    });
    expect(states[0]?.queue.map((t) => t.id)).toEqual(['owner-follow']);
    expect(world.outbox.some((msg) => 'ownerId' in msg && msg.ownerId === attacker.ownerId)).toBe(
      false,
    );
  });

  it('fails closed when ?flags=sidekick is disabled or session identity is revoked', () => {
    const disabled = setupSimWorld(false);
    expect(
      handleSidekick(disabled.world, {
        v: 1,
        type: 'sidekickSpawn',
        ownerId: disabled.scene.owner.ownerId,
        sidekick: disabled.scene.owner.sidekick,
      }),
    ).toBe(false);
    system.tick(disabled.world, TICK_S);
    expect(disabled.world.outbox).toEqual([]);

    const revoked = setupSimWorld(true);
    expect(
      handleSidekick(revoked.world, {
        v: 1,
        type: 'sidekickSpawn',
        ownerId: revoked.scene.owner.ownerId,
        sidekick: revoked.scene.owner.sidekick,
      }),
    ).toBe(true);
    bindSidekick(revoked.world, null);
    expect(
      handleSidekick(revoked.world, {
        v: 1,
        type: 'sidekickTask',
        task: makeTask(revoked.scene.owner.ownerId, revoked.scene.owner.sidekick, 'after-revoke', {
          kind: 'wait',
        }),
      }),
    ).toBe(false);
    revoked.world.outbox.length = 0;
    system.tick(revoked.world, TICK_S);
    expect(revoked.world.outbox).toEqual([]);
  });
});

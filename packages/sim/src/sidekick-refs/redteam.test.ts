import { type Feature, fromAbsS, type SidekickRef } from '@arcward/core';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { assertNoRawIdentityTokens, createRedteamTwoOwnerScene } from '@arcward/testkit';
import { heightAt } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { createWorld, setRing } from '../core/world.ts';
import { sharedRingContext } from '../water/state.ts';
import { createRefResolver } from './resolver.ts';

describe('sim sidekick-refs red-team isolation & sanitization (#4883)', () => {
  const { spec } = ringSpecFromName('redteam-refs', presets.small);
  const ctx = sharedRingContext(spec);
  const key = ringKey(spec);
  const basePos = { ts0: 0, s: 2, u: 0, h: heightAt(ctx, 0, 2, 0) + 12 };

  function makeWorld() {
    const world = createWorld(['sidekick', 'no-sim-water']);
    setRing(world, spec, basePos, [0, -Math.PI / 2]);
    return world;
  }

  it('isolates private places across owners and strips hostile feature annotations', () => {
    const scene = createRedteamTwoOwnerScene();
    const { owner, attacker } = scene;
    const world = makeWorld();
    world.view.yaw = Math.PI;
    world.view.pitch = 0;

    const hostileFeatures: Feature[] = [
      {
        id: 77,
        kind: 'canyon',
        pos: {
          ...fromAbsS(-12, spec.circumferenceM, 0, basePos.h),
          label: attacker.hostileBuildText,
          name: attacker.hostileMarkText,
        } as Feature['pos'],
        sizeM: 9,
        nameSeed: 1,
        score: 1,
        // Simulate untrusted third-party properties piggybacking on feature entries.
        label: attacker.cairnId,
        description: attacker.hostileEditText,
      } as Feature,
    ];

    const ownerResolver = createRefResolver(
      { ownerId: owner.ownerId, sidekick: owner.sidekick },
      { featuresNear: () => hostileFeatures },
    );
    const attackerResolver = createRefResolver({
      ownerId: attacker.ownerId,
      sidekick: attacker.sidekick,
    });

    const ownerCamp = { ...basePos, u: 18 };
    const attackerSpot = { ...basePos, u: -18 };
    expect(ownerResolver.places.name(key, owner.privatePlaceKey, ownerCamp)).toBe(true);
    expect(attackerResolver.places.name(key, attacker.placeSuffix, attackerSpot)).toBe(true);

    // Cross-owner or cross-sidekick requests to ownerResolver must fail closed (`null`).
    expect(
      ownerResolver.handle(world, {
        v: 1,
        type: 'resolveRefs',
        ownerId: attacker.ownerId,
        sidekick: owner.sidekick,
        id: 1,
        refs: [`@place:${owner.privatePlaceKey}`],
      }),
    ).toBeNull();
    expect(
      ownerResolver.handle(world, {
        v: 1,
        type: 'resolveRefs',
        ownerId: owner.ownerId,
        sidekick: attacker.sidekick,
        id: 2,
        refs: ['@player'],
      }),
    ).toBeNull();

    // Attacker's own resolver cannot look up the owner's private place.
    const attackerProbe = attackerResolver.handle(world, {
      v: 1,
      type: 'resolveRefs',
      ownerId: attacker.ownerId,
      sidekick: attacker.sidekick,
      id: 3,
      refs: [`@place:${owner.privatePlaceKey}`, `feature:${attacker.featureSuffix}` as SidekickRef],
    });
    expect(attackerProbe?.refs).toEqual([]);

    // Owner resolving hostile nearest feature + private place receives only allowlisted fields.
    const ownerReply = ownerResolver.handle(world, {
      v: 1,
      type: 'resolveRefs',
      ownerId: owner.ownerId,
      sidekick: owner.sidekick,
      id: 4,
      refs: [`@place:${owner.privatePlaceKey}`, 'feature:nearest'],
    });
    expect(ownerReply?.refs).toHaveLength(2);
    expect(ownerReply?.refs[0]).toMatchObject({
      ref: `@place:${owner.privatePlaceKey}`,
      pos: ownerCamp,
    });
    expect(ownerReply?.refs[1]).toEqual({
      ref: 'feature:nearest',
      pos: fromAbsS(-12, spec.circumferenceM, 0, basePos.h),
      radiusM: 9,
      surface: expect.any(Number),
      slopeDeg: expect.any(Number),
      featureKind: 'canyon',
    });

    assertNoRawIdentityTokens(
      ownerReply?.refs,
      [
        attacker.cairnId,
        attacker.hostileBuildText,
        attacker.hostileEditText,
        attacker.hostileMarkText,
      ],
      'resolver.refs',
    );
    expect(world.outbox).toEqual([]);
  });
});

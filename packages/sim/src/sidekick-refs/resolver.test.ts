import { type Feature, fromAbsS, type SidekickRef } from '@arcward/core';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { heightAt, raycastGround, sectorFeatures } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { createWorld, setRing } from '../core/world.ts';
import { createHeightFieldGround } from '../player/capsule.ts';
import { setPlayerGround } from '../player/system.ts';
import { viewDirection } from '../survey/arch.ts';
import { groundSurveyRangeM } from '../survey/survey.ts';
import { setWorldWater, sharedRingContext } from '../water/state.ts';
import { createRefResolver } from './resolver.ts';

const { spec } = ringSpecFromName('sidekick-refs', presets.small);
const ctx = sharedRingContext(spec);
const key = ringKey(spec);
const owner = { ownerId: 'a', sidekick: 'a:1' };
const pos = { ts0: 0, s: 2, u: 0, h: heightAt(ctx, 0, 2, 0) + 12 };
function request(...refs: SidekickRef[]) {
  return { v: 1, type: 'resolveRefs', ...owner, id: 1, refs } as const;
}
function fixture() {
  const world = createWorld(['sidekick', 'no-sim-water']);
  setRing(world, spec, pos, [0, -Math.PI / 2]);
  return world;
}

describe('bound sidekick references', () => {
  it('binds the reticle and player separately without triggering survey actions', () => {
    const world = fixture();
    const resolver = createRefResolver(owner);
    const reply = resolver.handle(world, request('@target', '@player'));
    expect(reply).toMatchObject({ v: 1, type: 'refsResolved', ...owner, id: 1 });
    const [target, player] = reply?.refs ?? [];
    // setRing clamps pitch, so the ray lands a little beyond the player's column.
    const dir = viewDirection(world.view.yaw, world.view.pitch);
    const hit = raycastGround(ctx, pos, dir, groundSurveyRangeM(spec));
    expect(hit.hit).toBe(true);
    expect(target).toMatchObject({
      ref: '@target',
      radiusM: 6,
      surface: hit.material,
      pos: hit.pos,
    });
    expect(target?.slopeDeg).toBeGreaterThanOrEqual(0);
    expect(target?.slopeDeg).toBeLessThan(90);
    expect(player).toMatchObject({ ref: '@player', pos });
    world.view.pos.h = 2000;
    world.view.yaw = Math.PI / 2;
    world.view.pitch = Math.PI / 6;
    expect(player?.pos).toEqual(pos);
    expect(resolver.handle(world, { ...request('@target'), id: 2 })).toMatchObject({
      id: 2,
      refs: [],
    });
    expect(world.outbox).toEqual([]);
  });

  it('hits active lake water before terrain', () => {
    const world = fixture();
    world.flags = new Set(['sidekick']);
    setWorldWater(world, {
      waterAt: () => ({ kind: 'lake', surfaceM: pos.h - 5, depthM: 7, flowS: 0, flowU: 0 }),
    });
    const hit = createRefResolver(owner).handle(world, request('@target'))?.refs[0];
    expect(hit?.pos.h).toBeCloseTo(pos.h - 5, 1);
    expect(hit).toMatchObject({ surface: ctx.materialIds.water, slopeDeg: 0 });
  });

  it('chooses the nearest in-cone landmark across the seam, with stable ties and no labels', () => {
    const world = fixture();
    world.view.yaw = Math.PI;
    world.view.pitch = 0;
    const peak = (id: number, s: number, u: number): Feature => ({
      id,
      kind: 'peak',
      pos: fromAbsS(s, spec.circumferenceM, u, pos.h),
      sizeM: 8,
      nameSeed: 2,
      score: 1,
    });
    const near = peak(1, -20, 1);
    const candidates = [
      peak(3, 2, 5),
      peak(4, -40, 0),
      peak(2, -20, -1),
      { ...near, label: 'hostile', pos: { ...near.pos, label: 'hostile' } },
    ];
    const resolver = createRefResolver(owner, { featuresNear: () => candidates });
    const first = resolver.handle(world, request('feature:nearest'))?.refs[0];
    expect(first).toEqual({
      ref: 'feature:nearest',
      pos: near.pos,
      featureKind: 'peak',
      radiusM: 8,
      surface: expect.any(Number),
      slopeDeg: expect.any(Number),
    });
    candidates.reverse();
    expect(resolver.handle(world, request('feature:nearest'))?.refs[0]).toEqual(first);
    world.view.pitch = Math.PI / 2;
    expect(resolver.handle(world, request('feature:nearest'))?.refs).toEqual([]);
  });

  it('looks up canonical sector/id handles, not arbitrary strings or bare ids', () => {
    const world = fixture();
    const feature = sectorFeatures(ctx, 0, 0).features[0];
    if (!feature) throw new Error('fixture needs a landmark');
    const ref = `feature:0/0/${feature.id}` as const;
    const reply = createRefResolver(owner).handle(
      world,
      request(ref, `feature:${feature.id}`, 'feature:hostile', 'feature:-1/0/1', '@place:unknown'),
    );
    expect(reply?.refs).toMatchObject([{ ref, featureKind: feature.kind, pos: feature.pos }]);
  });

  it('uses the live ground for slopes and does not scan nearby terrain for a sector hit', () => {
    const world = fixture();
    setPlayerGround(
      world,
      createHeightFieldGround((_ts, _s, u) => 100 + u, spec.circumferenceM),
    );
    const resolver = createRefResolver(owner, {
      featuresNear() {
        throw new Error('unnecessary scan');
      },
    });
    const reply = resolver.handle(world, request('@player', 'feature:0/0/1'));
    expect(reply?.refs).toMatchObject([{ slopeDeg: 45 }, { ref: 'feature:0/0/1' }]);
  });

  it('isolates place snapshots by trusted sidekick, owner and ring and forgets locally', () => {
    const world = fixture();
    const a = createRefResolver(owner);
    const b = createRefResolver({ ownerId: 'b', sidekick: 'b:1' });
    const other = createRefResolver({ ...owner, sidekick: 'a:2' });
    const input = { ...pos, label: 'hostile' };
    expect(a.places.name(key, 'camp', input)).toBe(true);
    input.u = 12;
    b.places.name(key, 'camp', input);
    expect(other.places.list(key)).toEqual([]);
    expect(a.places.list(key)).toEqual([{ name: 'camp', pos }]);
    expect(a.places.name(key, 'bad\nlabel', pos)).toBe(false);
    expect(a.places.name(key, 'bad', { ...pos, h: NaN })).toBe(false);
    const msg = request('@place:camp');
    expect(a.handle(world, msg)?.refs).toMatchObject([{ pos }]);
    expect(a.handle(world, { ...msg, ownerId: 'b' })).toBeNull();
    const copy = a.places.list(key)[0];
    if (copy) copy.pos.u = 99;
    expect(a.handle(world, msg)?.refs[0]?.pos).toEqual(pos);
    expect(b.handle(world, msg)).toBeNull();
    expect(b.handle(world, { ...msg, ownerId: 'b', sidekick: 'b:1' })?.refs[0]?.pos.u).toBe(12);
    expect(other.handle(world, msg)).toBeNull();
    world.ring = ringSpecFromName('other', presets.small).spec;
    expect(a.handle(world, msg)?.refs).toEqual([]);
    world.ring = spec;
    expect(a.places.forget(key, 'camp')).toBe(true);
    expect(a.handle(world, msg)?.refs).toEqual([]);
    expect(b.places.list(key)).toHaveLength(1);
  });

  it('fails closed when disabled, malformed or unbound', () => {
    const world = fixture();
    const resolver = createRefResolver(owner);
    const msg = request('@player');
    expect(resolver.handle(world, { ...msg, id: NaN })).toBeNull();
    expect(resolver.handle(world, { ...msg, refs: Array(7).fill('@player') })).toBeNull();
    expect(resolver.handle(world, { ...msg, v: 2 } as never)).toBeNull();
    expect(
      resolver.handle(world, request(null as never, {} as never, '@other' as never))?.refs,
    ).toEqual([]);
    world.flags = new Set();
    expect(resolver.handle(world, msg)).toBeNull();
    expect(resolver.handle(createWorld(['sidekick']), msg)).toBeNull();
  });
});

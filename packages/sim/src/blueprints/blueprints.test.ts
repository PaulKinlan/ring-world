import { TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { expect, it } from 'vitest';
import {
  getBuildingLog,
  placeWorldBuildingPart,
  rollbackWorldBuildingByAuthor,
} from '../building/system.ts';
import { BUILDING_PART_KINDS } from '../building/types.ts';
import { setLandPermissions } from '../core/land-permissions.ts';
import { createWorld, setRing } from '../core/world.ts';
import { createFlatGround } from '../player/capsule.ts';
import { setPlayerGround } from '../player/system.ts';
import { checkSite, instantiateBlueprint, type SiteOptions, validateBlueprint } from './index.ts';

const part = { kind: 'timber-beam', s: 0, u: 0, h: 0, rot: 0 } as const;
const plan = { v: 1, parts: [{ ...part, s: 2 }, part], footprintM: [6, 2] } as const;
const ring = ringSpecFromName('blueprint-test', { ...presets.small, gravityG: 1 }).spec;
const C = ring.circumferenceM;
const anchor = { ts0: C / TILE_BASE_M - 1, s: TILE_BASE_M - 2, u: 100, h: 0 };
const options = { featureSource: { featuresNear: () => [] }, job: '7' };
function site(flags = ['building', 'sidekick', 'sidekick-build']) {
  const world = createWorld(flags);
  setRing(world, ring, { ...anchor }, [0, 0]);
  setPlayerGround(world, createFlatGround(C, 0));
  return world;
}

it('uses a ring- and player-bound shared snapshot, including empty seam cells', () => {
  const world = site(['building', 'sidekick', 'sidekick-build', 'shared-edits']);
  const snapshot = {
    ringKey: 'test',
    owner: 'pilot',
    denied: [{ ts0: 0, s: 0, u: 101.5, halfM: 0.5 }],
  };
  const check = (owner = 'pilot') => checkSite(world, plan, anchor, owner, options);
  expect(setLandPermissions(world, 'test', snapshot)).toBe(true);
  expect(check()).toMatchObject({ reason: 'claimed' });
  expect(setLandPermissions(world, 'test', { ...snapshot, denied: [] })).toBe(true);
  expect(check().ok).toBe(true);
  expect(check('stranger')).toMatchObject({ reason: 'claimed' });
  const old = world.canBuildOnLand;
  expect(setLandPermissions(world, 'other', snapshot)).toBe(false);
  expect(old?.(anchor, 'pilot')).toBe(false);
  expect(check()).toMatchObject({ reason: 'claimed' });
  expect(setLandPermissions(world, 'test', { ...snapshot, denied: [{}] })).toBe(false);
  expect(setLandPermissions(world, 'test', { ...snapshot, denied: [] })).toBe(true);
  setRing(world, { ...ring }, anchor, [0, 0]);
  expect(check()).toMatchObject({ reason: 'claimed' });
});

it('bounds untrusted records and rejects hidden oversized layouts', () => {
  expect(validateBlueprint(plan).ok).toBe(true);
  for (const bp of [
    null,
    {},
    { ...plan, v: 2 },
    { ...plan, parts: [] },
    { ...plan, parts: Array(513).fill(part) },
    { ...plan, parts: [null] },
    { ...plan, footprintM: [66, 2] },
    { ...plan, footprintM: [4, 2] },
    { ...plan, footprintM: [6, NaN] },
    { ...plan, tags: [123] },
    {
      ...plan,
      parts: [
        { ...part, s: -2 },
        { ...part, s: 2 },
      ],
    },
  ])
    expect(validateBlueprint(bp)).toMatchObject({ ok: false, reason: expect.any(String) });
  for (const patch of [
    { kind: '__proto__' },
    { kind: 'laser' },
    { rot: 4 },
    { rot: 0.5 },
    { mat: -1 },
    { mat: 99 },
    { mat: '0' },
    { h: 22 },
    { h: -22 },
    { u: 0.1 },
    { s: NaN },
    { u: Infinity },
    { s: 1e90 },
    { h: Number.MAX_SAFE_INTEGER },
  ])
    expect(validateBlueprint({ ...plan, parts: [{ ...part, ...patch }] }).ok).toBe(false);
});

it('accepts the full catalogue and preserves material variants through placement', () => {
  for (const kind of BUILDING_PART_KINDS) {
    const bp = { ...plan, parts: [{ ...part, kind, mat: 2 }] };
    expect(instantiateBlueprint(bp, anchor, C, 'pilot')[0]).toMatchObject({ kind, mat: 2 });
    expect(validateBlueprint({ ...plan, parts: [{ ...part, kind, mat: 3 }] }).ok).toBe(false);
  }
  const world = site();
  const bp = { ...plan, parts: [{ ...part, kind: 'floor', mat: 1 }] };
  const result = checkSite(world, bp, anchor, 'pilot', options);
  if (!result.ok) throw new Error(result.reason);
  for (const op of result.ops) expect(placeWorldBuildingPart(world, op).placed).toBe(true);
  expect(getBuildingLog(world).parts[0]).toMatchObject({ kind: 'floor', mat: 1 });
});

it('snaps and wraps across the seam, preserving input and stable order within each layer', () => {
  const bp = { ...plan, parts: [{ ...part, h: 1, rot: 3 }, ...plan.parts] };
  const result = checkSite(site(), bp, anchor, 'pilot', options);
  if (!result.ok) throw new Error(result.reason);
  const ops = instantiateBlueprint(bp, anchor, C, 'agent:sidekick:pilot:7');
  expect(result.ops).toEqual(ops);
  expect(ops.map((op) => op.pos)).toEqual([
    { ...anchor, ts0: 0, s: 2 },
    anchor,
    { ...anchor, h: 1.5 },
  ]);
  expect(ops[2]).toMatchObject({
    author: 'agent:sidekick:pilot:7',
    authorKind: 'agent',
    yawRad: 1.5 * Math.PI,
  });
  expect(bp.parts[0]?.h).toBe(1);
});

it('checks the entire rectangle, including an empty claimed cell and protected far edge', () => {
  const world = site();
  const canBuild: SiteOptions['canBuild'] = (pos, owner) =>
    pos.ts0 !== 0 || pos.s !== 0 || owner === 'pilot';
  expect(checkSite(world, plan, anchor, 'other', { ...options, canBuild })).toMatchObject({
    reason: 'claimed',
  });
  expect(checkSite(world, plan, anchor, 'pilot', { ...options, canBuild }).ok).toBe(true);
  expect(
    checkSite(world, plan, anchor, 'pilot', {
      ...options,
      spawnAnchor: { ...anchor, ts0: 0, s: 36 },
    }),
  ).toMatchObject({ reason: 'protected-zone' });
  expect(getBuildingLog(world).parts).toHaveLength(0);
});

it('requires both flags, trustworthy ownership, and shared permissions', () => {
  for (const flags of [
    ['building', 'sidekick'],
    ['building', 'sidekick-build'],
  ]) {
    expect(checkSite(site(flags), plan, anchor, 'pilot', options)).toMatchObject({
      reason: 'inactive',
    });
  }
  expect(checkSite(site(), plan, anchor, 'x'.repeat(80), options).ok).toBe(false);
  expect(
    checkSite(
      site(['building', 'sidekick', 'sidekick-build', 'shared-edits']),
      plan,
      anchor,
      'pilot',
      options,
    ).ok,
  ).toBe(false);
});

it('rejects reach, slope, capacity and late overlap before applying even the first op', () => {
  const world = site();
  const log = getBuildingLog(world);
  expect(checkSite(world, plan, { ...anchor, u: 130 }, 'pilot', options)).toMatchObject({
    reason: 'out-of-reach',
  });
  log.maxParts = 1;
  expect(checkSite(world, plan, anchor, 'pilot', options)).toMatchObject({
    reason: 'capacity-full',
  });
  log.maxParts = 512;
  setPlayerGround(world, {
    heightAt: (_t, _s, u) => 2 * (u - 100),
    sweepCapsule: (_from, to) => ({ pos: to }),
  });
  expect(checkSite(world, plan, anchor, 'pilot', options)).toMatchObject({ reason: 'steep-slope' });
  setPlayerGround(world, createFlatGround(C, 0));
  expect(placeWorldBuildingPart(world, { kind: part.kind, pos: anchor }).placed).toBe(true);
  expect(checkSite(world, plan, anchor, 'pilot', options)).toMatchObject({ reason: 'occupied' });
  expect(log.parts).toHaveLength(1);
  expect(log.ops).toHaveLength(1);
});

it('keeps a negative offset, uses the real building log and rolls back only the checked job', () => {
  const world = site();
  const bp = { ...plan, parts: [{ ...part, s: -1, mat: 0 }, part] };
  const checked = checkSite(world, bp, anchor, 'pilot', options);
  if (!checked.ok) throw new Error(checked.reason);
  expect(checked.ops[0]?.pos.s).toBe(anchor.s - 2);
  expect(getBuildingLog(world).ops).toHaveLength(0);
  for (const op of checked.ops) expect(placeWorldBuildingPart(world, op).placed).toBe(true);
  expect(rollbackWorldBuildingByAuthor(world, 'agent:sidekick:pilot:6').removedOps).toBe(0);
  expect(rollbackWorldBuildingByAuthor(world, 'agent:sidekick:pilot:7').removedOps).toBe(2);
});

it('fails closed on invalid positions and missing permission or protection data', () => {
  const world = site();
  expect(checkSite(world, plan, { ...anchor, s: NaN }, 'pilot', options)).toMatchObject({
    reason: 'invalid-pos',
  });
  expect(
    checkSite(world, plan, anchor, 'pilot', {
      ...options,
      canBuild: () => {
        throw new Error('offline');
      },
    }),
  ).toMatchObject({ reason: 'claimed' });
  expect(
    checkSite(world, plan, anchor, 'pilot', {
      featureSource: {
        featuresNear: () => {
          throw new Error('unavailable');
        },
      },
    }),
  ).toMatchObject({ reason: 'protected-zone' });
  expect(
    validateBlueprint({
      ...plan,
      parts: [
        { ...part, h: -11 },
        { ...part, h: 11 },
      ],
    }),
  ).toMatchObject({ reason: 'height' });
});

it('validates 512 parts within the 2 ms budget (10x test ceiling)', async () => {
  const parts = Array.from({ length: 512 }, (_, i) => ({ ...part, s: i % 32, u: i >> 5 }));
  const bp = { v: 1, parts, footprintM: [64, 32] };
  expect(validateBlueprint(bp).ok).toBe(true);
  const n = 100;
  const res = await measureBudget(
    () => {
      for (let i = 0; i < n; i++) validateBlueprint(bp);
    },
    { rounds: 5, warmups: 2 },
  );
  console.log(
    `[blueprints] 512 parts: ${res.ms / n} ms raw, ${res.normalisedMs / n} ms normalised`,
  );
  expect(res.normalisedMs / n).toBeLessThan(20);
});

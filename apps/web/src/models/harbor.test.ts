import { readFileSync } from 'node:fs';
import { parseAddress } from '@arcward/address';
import {
  absS,
  MODEL_INSTANCE_FIELD as F,
  type ModelManifest,
  MODEL_INSTANCE_STRIDE as STRIDE,
  WATER_KIND_IDS,
} from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { groundAndWaterAt, ringContext } from '@arcward/worldgen';
import { expect, it } from 'vitest';
import { placeFromAddress } from '../world.ts';
import { harborSites } from './harbor.ts';
import { packModelInstancesInto } from './packer.ts';

const spec = ringSpecFromName(
  'umber-reach',
  { ringClass: 'orbital' },
  { classAtmosphere: true },
).spec;
const key = ringKey(spec);
const sites = harborSites(key, true);
const camera = { ts0: 37, s: 28, u: 1224, h: 2.2 };

it('pins the dry approach and both submerged footprints to the surveyed terrain only', () => {
  const address = parseAddress('/r/umber-reach/ba-bil/-521.892,1.224?class=orbital');
  if ('error' in address) throw new Error(address.error);
  const approach = placeFromAddress(spec, address)?.pos;
  if (!approach) throw new Error('Invalid harbor address');
  expect(absS(approach)).toBeCloseTo(absS(camera));
  expect(approach.u).toBe(camera.u);
  const ctx = ringContext(spec);
  const info = { kind: 0, surfaceM: 0, flowS: 0, flowU: 0 };
  expect(groundAndWaterAt(ctx, approach.ts0, approach.s, approach.u, info)).toBeGreaterThan(0);
  expect(harborSites(key, false)).toHaveLength(0);
  expect(harborSites(ringKey({ ...spec, terrainVersion: 2 }), true)).toHaveLength(0);
  expect(harborSites(ringKey({ ...spec, seed: spec.seed + 1n }), true)).toHaveLength(0);
  expect(sites).toHaveLength(3);
  for (const [id, length, beam, draft] of [
    ['craft/hydro-skiff', 7.2, 3.4, 0.3],
    ['craft/catamaran-sailer', 10.4, 5.6, 0.45],
  ] as const) {
    const berth = sites.find((s) => s.modelId === id);
    if (!berth) throw new Error(`Missing ${id}`);
    const { pos, scale, yawRad } = berth;
    expect([scale, yawRad, pos.h]).toEqual([1, 0, -draft]);
    let min = Infinity,
      max = 0;
    for (let x = -Math.ceil(length / 2); x <= Math.ceil(length / 2); x++)
      for (let y = -Math.ceil(beam / 2); y <= Math.ceil(beam / 2); y++) {
        const ground = groundAndWaterAt(ctx, pos.ts0, pos.s + x, pos.u + y, info);
        expect(info.kind).toBe(WATER_KIND_IDS.sea);
        expect(info.surfaceM).toBe(0);
        min = Math.min(min, -ground);
        max = Math.max(max, -ground);
      }
    expect(min).toBeGreaterThan(draft + 0.1);
    console.log(id, { min, max });
  }
});

it('packs exact shipped IDs even with no terrain sites; missing craft never substitute, drift or bypass culling', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../../../../assets/models/manifest.json', import.meta.url), 'utf8'),
  ) as ModelManifest;
  const out = new Float32Array(STRIDE * 3);
  const pack = (m: ModelManifest, s: number) =>
    packModelInstancesInto(out, [], { ...camera, s }, spec.circumferenceM, m, { fixtures: sites });
  expect(pack(manifest, camera.s)).toBe(3);
  const first = out.slice();
  expect(pack(manifest, camera.s + 1)).toBe(3);
  for (let i = 0; i < 3; i++) {
    const base = i * STRIDE;
    expect(manifest.models[Number(out[base + F.modelIndex])]?.id).toBe(sites[i]?.modelId);
    expect(out[base + F.x]).toBe(Number(first[base + F.x]) - 1);
  }
  expect(pack(manifest, camera.s)).toBe(3);
  expect(out).toEqual(first);
  expect(
    pack(
      { ...manifest, models: manifest.models.filter((m) => m.id !== 'craft/hydro-skiff') },
      camera.s,
    ),
  ).toBe(2);
  expect(pack(manifest, 5000)).toBe(0);
});

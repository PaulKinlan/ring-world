import { readFileSync } from 'node:fs';
import {
  MODEL_INSTANCE_FIELD as F,
  type ModelManifest,
  type RingPos,
  MODEL_INSTANCE_STRIDE as STRIDE,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { packModelInstancesInto } from '../models/packer.ts';
import { BERTHS, berthView, clearBerths, dockFixtures, visitBerths } from './berths.ts';

const gate: RingPos = { ts0: 10, s: 60, u: 0, h: 6400 };
const manifest: ModelManifest = JSON.parse(
  readFileSync(new URL('../../../../assets/models/manifest.json', import.meta.url), 'utf8'),
);

describe('Zenith inspection deck', () => {
  it('frames each hull outside its bounds, removes the mounted hull and forgets local visits', () => {
    const owner = {};
    visitBerths(owner, gate, 65536);
    visitBerths(owner, gate, 65536);
    for (const berth of BERTHS) {
      const eye = berthView(gate, berth);
      const sites = dockFixtures(owner, eye, false);
      expect(sites).toHaveLength(6);
      const hull = sites?.find((s) => s.modelId === berth.modelId);
      expect(hull?.pos.u).toBe(eye.u);
      expect(hull?.pos.h).toBe(eye.h - 6);
      expect(dockFixtures({}, eye, false)).toBeUndefined();
      expect(dockFixtures(owner, eye, true)?.map((s) => s.modelId)).not.toContain(
        'craft/personal-ship',
      );
      expect(dockFixtures(owner, { ...eye, h: 0 }, false)).toBeUndefined();
    }
    clearBerths(owner);
    expect(dockFixtures(owner, gate, false)).toBeUndefined();
  });

  it('packs shipped IDs across a tile edge with camera clearance, simpler far meshes and no substitution', () => {
    const owner = {};
    visitBerths(owner, gate, 65536);
    const eye = berthView(gate, BERTHS[0]);
    const fixtures = dockFixtures(owner, eye, false);
    if (!fixtures) throw new Error('No dock fixtures');
    const out = new Float32Array(6 * STRIDE);
    expect(packModelInstancesInto(out, [], eye, 65536, manifest, { fixtures })).toBe(6);
    fixtures.forEach((site, i) => {
      const model = manifest.models[out[i * STRIDE + F.modelIndex] ?? -1];
      if (!model) throw new Error('Missing model');
      expect(model.id).toBe(site.modelId);
      expect(out[i * STRIDE + F.x]).toBeGreaterThan(model.boundsM.radius);
      expect(model.lods[2]?.indexCount).toBeLessThan(model.lods[0]?.indexCount ?? 0);
    });
    const missing = {
      ...manifest,
      models: manifest.models.filter((m) => m.id !== 'craft/orbital-shuttle'),
    };
    expect(packModelInstancesInto(out, [], eye, 65536, missing, { fixtures })).toBe(5);
    const far = { ...berthView(gate, BERTHS[1]), h: gate.h + 650 };
    const fading = dockFixtures(owner, far, false);
    if (!fading) throw new Error('Missing distant berths');
    expect(packModelInstancesInto(out, [], far, 65536, manifest, { fixtures: fading })).toBe(6);
    expect(out[F.fade]).toBeCloseTo(0.5);
  });
});

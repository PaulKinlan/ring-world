import { MODEL_INSTANCE_STRIDE, type ModelManifest, type RingPos } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { packModelInstancesInto } from '../models/packer.ts';
import { BERTHS, berthView, clearBerths, dockFixtures, visitBerths } from './berths.ts';

const gate: RingPos = { ts0: 10, s: 60, u: 0, h: 6400 };

describe('Zenith inspection deck', () => {
  it('frames each hull outside its bounds, removes the mounted hull and forgets local visits', () => {
    const owner = {};
    const other = {};
    visitBerths(owner, gate);
    visitBerths(owner, gate);
    for (const berth of BERTHS) {
      const eye = berthView(gate, berth);
      const sites = dockFixtures(owner, eye, false);
      expect(sites).toHaveLength(6);
      const hull = sites.find((s) => s.modelId === berth.modelId);
      expect(hull?.pos.u).toBe(eye.u);
      expect(hull?.pos.h).toBe(eye.h - 6);
      expect(dockFixtures(other, eye, false)).toBeUndefined();
      expect(dockFixtures(owner, eye, true)?.map((s) => s.modelId)).not.toContain('craft/personal-ship');
    }
    clearBerths(owner);
    expect(dockFixtures(owner, gate, false)).toBeUndefined();
  });

  it('packs exact manifest entries across a tile edge and skips absent GLBs without substitution', () => {
    const owner = {};
    visitBerths(owner, gate);
    const eye = berthView(gate, BERTHS[0]);
    const fixtures = dockFixtures(owner, eye, false)!;
    const out = new Float32Array(6 * MODEL_INSTANCE_STRIDE);
    const manifest = { version: 1, models: fixtures.slice(1).map((s) => ({ id: s.modelId, kind: s.modelKind })) } as ModelManifest;
    expect(packModelInstancesInto(out, [], eye, 65536, manifest, { fixtures })).toBe(5);
    expect(out[0]).toBeGreaterThan(12);
  });
});

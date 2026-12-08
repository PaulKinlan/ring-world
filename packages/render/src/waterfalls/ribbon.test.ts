import { describe, expect, it } from 'vitest';
import { skyPresetById } from '../sky/presets.ts';
import { buildWaterfallPreset } from './features.ts';
import {
  buildRibbonMesh,
  evaluateRibbonProfile,
  evaluateRibbonSurface,
  RIBBON_U_SEGMENTS,
  RIBBON_V_MAX,
  RIBBON_V_MIN,
  RIBBON_V_SEGMENTS,
  RIBBON_VERTEX_STRIDE_FLOATS,
  ribbonLipOverlapM,
  ribbonPlungeSinkM,
} from './ribbon.ts';

describe('waterfall ribbon mesh and drop trajectory', () => {
  const ring = skyPresetById('small').spec;

  it('builds a clean manifold indexed grid covering upstream lip overlap and full drop', () => {
    const mesh = buildRibbonMesh();
    expect(mesh.vertexCount).toBe((RIBBON_U_SEGMENTS + 1) * (RIBBON_V_SEGMENTS + 1));
    expect(mesh.indexCount).toBe(RIBBON_U_SEGMENTS * RIBBON_V_SEGMENTS * 6);

    let minU = Number.POSITIVE_INFINITY;
    let maxU = Number.NEGATIVE_INFINITY;
    let minV = Number.POSITIVE_INFINITY;
    let maxV = Number.NEGATIVE_INFINITY;
    let hasZeroV = false;
    for (let i = 0; i < mesh.vertexCount; i++) {
      const o = i * RIBBON_VERTEX_STRIDE_FLOATS;
      const u = mesh.vertices[o] ?? 0;
      const v = mesh.vertices[o + 1] ?? 0;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
      if (Math.abs(v) < 1e-6) hasZeroV = true;
    }
    expect(minU).toBeCloseTo(-0.5, 5);
    expect(maxU).toBeCloseTo(0.5, 5);
    expect(minV).toBeCloseTo(RIBBON_V_MIN, 5);
    expect(maxV).toBeCloseTo(RIBBON_V_MAX, 5);
    expect(hasZeroV).toBe(true);

    for (let t = 0; t < mesh.indexCount; t += 3) {
      const i0 = mesh.indices[t] ?? 0;
      const i1 = mesh.indices[t + 1] ?? 0;
      const i2 = mesh.indices[t + 2] ?? 0;
      expect(i0).toBeLessThan(mesh.vertexCount);
      expect(i1).toBeLessThan(mesh.vertexCount);
      expect(i2).toBeLessThan(mesh.vertexCount);
      const u0 = mesh.vertices[i0 * RIBBON_VERTEX_STRIDE_FLOATS] ?? 0;
      const v0 = mesh.vertices[i0 * RIBBON_VERTEX_STRIDE_FLOATS + 1] ?? 0;
      const u1 = mesh.vertices[i1 * RIBBON_VERTEX_STRIDE_FLOATS] ?? 0;
      const v1 = mesh.vertices[i1 * RIBBON_VERTEX_STRIDE_FLOATS + 1] ?? 0;
      const u2 = mesh.vertices[i2 * RIBBON_VERTEX_STRIDE_FLOATS] ?? 0;
      const v2 = mesh.vertices[i2 * RIBBON_VERTEX_STRIDE_FLOATS + 1] ?? 0;
      const area2 = Math.abs((u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0));
      expect(area2).toBeGreaterThan(1e-7);
    }
  });

  it('meets the cliff lip with zero gap and tucks upstream into the river surface', () => {
    for (const id of ['cascade-10m', 'cataract-300m', 'rim-cascade-5km'] as const) {
      const f = buildWaterfallPreset(id, ring).features[0];
      if (!f) throw new Error(`missing preset ${id}`);
      const atMinus = evaluateRibbonProfile(f, 0, -1e-6);
      const atZero = evaluateRibbonProfile(f, 0, 0);
      const atPlus = evaluateRibbonProfile(f, 0, 1e-6);

      expect(Math.abs(atZero.forwardM)).toBeLessThan(1e-9);
      expect(atZero.h).toBeCloseTo(f.lipH, 6);
      expect(Math.abs(atMinus.h - atZero.h)).toBeLessThan(0.01);
      expect(Math.abs(atPlus.h - atZero.h)).toBeLessThan(0.01);
      expect(Math.abs(atMinus.forwardM - atZero.forwardM)).toBeLessThan(0.02);
      expect(Math.abs(atPlus.forwardM - atZero.forwardM)).toBeLessThan(0.02);

      const atUpstream = evaluateRibbonProfile(f, 0, RIBBON_V_MIN);
      expect(atUpstream.forwardM).toBeCloseTo(-ribbonLipOverlapM(f.widthM, f.chuteRunM), 3);
      expect(atUpstream.h).toBeGreaterThanOrEqual(f.lipH);
    }
  });

  it('follows the drop monotonically and plunges cleanly below the pool bed', () => {
    for (const id of ['cascade-10m', 'cataract-300m', 'rim-cascade-5km'] as const) {
      const f = buildWaterfallPreset(id, ring).features[0];
      if (!f) throw new Error(`missing preset ${id}`);
      let prevH = Number.POSITIVE_INFINITY;
      let prevFwd = Number.NEGATIVE_INFINITY;
      for (let step = 0; step <= 40; step++) {
        const v = RIBBON_V_MIN + ((RIBBON_V_MAX - RIBBON_V_MIN) * step) / 40;
        const p = evaluateRibbonProfile(f, 0, v);
        expect(p.h).toBeLessThanOrEqual(prevH + 1e-9);
        expect(p.forwardM).toBeGreaterThanOrEqual(prevFwd - 1e-9);
        prevH = p.h;
        prevFwd = p.forwardM;
      }

      const end = evaluateRibbonProfile(f, 0, 1);
      expect(end.forwardM).toBeCloseTo(f.chuteRunM, 3);
      expect(end.h).toBeCloseTo(f.lipH - f.dropM - ribbonPlungeSinkM(f.dropM), 3);
    }
  });

  it('maps cross-stream edges symmetrically and handles curved cylinder placement at 200 km', () => {
    const rim = buildWaterfallPreset('rim-cascade-5km', ring).features[0];
    if (!rim) throw new Error('missing rim-cascade-5km');
    const leftLip = evaluateRibbonSurface(rim, -0.5, 0, 200_000, 0, 100, ring.radiusM);
    const rightLip = evaluateRibbonSurface(rim, 0.5, 0, 200_000, 0, 100, ring.radiusM);
    const span = Math.hypot(leftLip.dsLocal - rightLip.dsLocal, leftLip.duLocal - rightLip.duLocal);
    expect(span).toBeCloseTo(rim.widthM, 4);
    expect(leftLip.h).toBeCloseTo(rightLip.h, 5);

    const nLen = Math.hypot(...leftLip.normal);
    expect(nLen).toBeCloseTo(1, 5);
    expect(leftLip.camRelPos[2]).toBeGreaterThan(rim.lipH - 100);
    const leftBot = evaluateRibbonSurface(rim, -0.5, 1, 200_000, 0, 100, ring.radiusM);
    const rightBot = evaluateRibbonSurface(rim, 0.5, 1, 200_000, 0, 100, ring.radiusM);
    const botSpan = Math.hypot(
      leftBot.dsLocal - rightBot.dsLocal,
      leftBot.duLocal - rightBot.duLocal,
    );
    expect(botSpan).toBeGreaterThan(rim.widthM * 1.5);
  });
});

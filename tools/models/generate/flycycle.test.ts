// Tests for the flycycle generator (task assets-model-flycycle, #1105).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isModelMaterialName, MODEL_LIMITS, type SourceMesh } from '@arcward/core';
import { describe, it } from 'vitest';
import { buildFlycycle, buildFlycycleModel, FLYCYCLE_MATERIAL, FLYCYCLE_SIZE } from './flycycle.ts';

const mesh = buildFlycycle();
const vertexCount = mesh.positions.length / 3;
const triCount = mesh.indices.length / 3;

const v = (m: SourceMesh, i: number): [number, number, number] => [
  m.positions[i * 3] ?? Number.NaN,
  m.positions[i * 3 + 1] ?? Number.NaN,
  m.positions[i * 3 + 2] ?? Number.NaN,
];

function bounds(m: SourceMesh) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i++) {
    const x = m.positions[i] ?? 0;
    const c = i % 3;
    min[c] = Math.min(min[c] ?? 0, x);
    max[c] = Math.max(max[c] ?? 0, x);
  }
  return { min, max };
}

const hash = (m: SourceMesh) => {
  const h = createHash('sha256');
  for (const a of [m.positions, m.normals, m.uvs, m.materialIds, m.indices]) {
    h.update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
  }
  return h.digest('hex');
};

describe('buildFlycycle', () => {
  it('has consistent array lengths and indices in range', () => {
    assert.equal(mesh.positions.length % 3, 0);
    assert.equal(mesh.normals.length, vertexCount * 3);
    assert.equal(mesh.uvs.length, vertexCount * 2);
    assert.equal(mesh.materialIds.length, vertexCount);
    assert.equal(mesh.indices.length % 3, 0);
    for (const i of mesh.indices) assert.ok(i < vertexCount);
  });

  it('fits the craft level-0 triangle ceiling', () => {
    const [lod0] = MODEL_LIMITS.craft.maxTrianglesPerLod;
    console.log(`flycycle: ${triCount} triangles (ceiling ${lod0}), ${vertexCount} vertices`);
    assert.ok(triCount <= lod0, `${triCount} > ${lod0}`);
    assert.ok(triCount > lod0 * 0.5, 'uses the detail budget it has');
  });

  it('names every material id it uses, with valid names, one material per triangle', () => {
    const { materials } = buildFlycycleModel();
    assert.ok(materials.length <= MODEL_LIMITS.craft.maxMaterials);
    for (const n of materials) assert.ok(isModelMaterialName(n), n);
    assert.equal(new Set(materials).size, materials.length);
    const used = new Set<number>();
    for (let t = 0; t < triCount; t++) {
      const [a = 0, b = 0, c = 0] = mesh.indices.subarray(t * 3, t * 3 + 3);
      const m = mesh.materialIds[a];
      assert.equal(mesh.materialIds[b], m);
      assert.equal(mesh.materialIds[c], m);
      used.add(m ?? -1);
    }
    assert.deepEqual(
      [...used].sort(),
      materials.map((_, i) => i),
      'every named id is used, and every used id is named',
    );
    assert.deepEqual(
      [...new Set(Object.values(FLYCYCLE_MATERIAL))].sort(),
      materials.map((_, i) => i),
    );
  });

  it('has unit normals and uvs in 0..1', () => {
    for (let i = 0; i < vertexCount; i++) {
      const n = Math.hypot(
        mesh.normals[i * 3] ?? 0,
        mesh.normals[i * 3 + 1] ?? 0,
        mesh.normals[i * 3 + 2] ?? 0,
      );
      assert.ok(Math.abs(n - 1) < 1e-4, `normal ${i} has length ${n}`);
    }
    for (const x of mesh.uvs) assert.ok(x >= 0 && x <= 1);
  });

  it('has no degenerate triangles', () => {
    for (let t = 0; t < triCount; t++) {
      const [ia = 0, ib = 0, ic = 0] = mesh.indices.subarray(t * 3, t * 3 + 3);
      const a = v(mesh, ia);
      const b = v(mesh, ib);
      const c = v(mesh, ic);
      const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const area =
        0.5 *
        Math.hypot(
          (e1[1] ?? 0) * (e2[2] ?? 0) - (e1[2] ?? 0) * (e2[1] ?? 0),
          (e1[2] ?? 0) * (e2[0] ?? 0) - (e1[0] ?? 0) * (e2[2] ?? 0),
          (e1[0] ?? 0) * (e2[1] ?? 0) - (e1[1] ?? 0) * (e2[0] ?? 0),
        );
      assert.ok(area > 1e-8, `triangle ${t} has area ${area} m²`);
    }
  });

  it('is a closed, consistently wound surface with outward-facing triangles', () => {
    // Weld by exact position: material seams and hard edges duplicate vertices.
    const ids = new Map<string, number>();
    const weld: number[] = [];
    for (let i = 0; i < vertexCount; i++) {
      const k = v(mesh, i).join(',');
      if (!ids.has(k)) ids.set(k, ids.size);
      weld.push(ids.get(k) ?? -1);
    }
    const edges = new Map<string, number>();
    let volume = 0;
    for (let t = 0; t < triCount; t++) {
      const tri = [...mesh.indices.subarray(t * 3, t * 3 + 3)];
      const w = tri.map((i) => weld[i] ?? -1);
      for (let e = 0; e < 3; e++) {
        const k = `${w[e]}>${w[(e + 1) % 3]}`;
        edges.set(k, (edges.get(k) ?? 0) + 1);
      }
      const [a, b, c] = tri.map((i) => v(mesh, i));
      if (a && b && c) {
        volume +=
          (a[0] * (b[1] * c[2] - b[2] * c[1]) -
            a[1] * (b[0] * c[2] - b[2] * c[0]) +
            a[2] * (b[0] * c[1] - b[1] * c[0])) /
          6;
      }
    }
    const bad: string[] = [];
    for (const [k, count] of edges) {
      const [a, b] = k.split('>');
      if (count !== 1 || edges.get(`${b}>${a}`) !== 1) bad.push(`${k} x${count}`);
    }
    assert.deepEqual(bad.slice(0, 10), [], `${bad.length} open or non-manifold edges`);
    // Every solid is wound outward, so the summed signed volume is positive and plausible.
    console.log(`flycycle: enclosed volume ${volume.toFixed(3)} m³`);
    assert.ok(volume > 0.2 && volume < 1.5, `volume ${volume}`);
  });

  it('matches the craft size the sim flies, within 5%', () => {
    const { min, max } = bounds(mesh);
    const length = (max[2] ?? 0) - (min[2] ?? 0);
    const width = (max[0] ?? 0) - (min[0] ?? 0);
    const height = (max[1] ?? 0) - (min[1] ?? 0);
    console.log(`flycycle: ${length.toFixed(3)} x ${width.toFixed(3)} x ${height.toFixed(3)} m`);
    const near = (got: number, want: number) =>
      assert.ok(Math.abs(got - want) <= want * 0.05, `${got} is not within 5% of ${want}`);
    near(length, FLYCYCLE_SIZE.lengthM);
    near(width, FLYCYCLE_SIZE.widthM);
    near(height, FLYCYCLE_SIZE.heightM);
    // Base centre at the origin: resting on y = 0, centred in x and z.
    assert.ok(Math.abs(min[1] ?? 1) < 1e-6);
    assert.ok(Math.abs((max[0] ?? 0) + (min[0] ?? 0)) < 1e-6, 'symmetric in x');
    assert.ok(Math.abs((max[2] ?? 0) + (min[2] ?? 0)) < 0.05 * FLYCYCLE_SIZE.lengthM);
    // The rider's eye sits where the sim puts the camera (tuning.ts flycycle eyeOffsetM).
    const SIM_EYE_OFFSET_M = 1.35;
    near(FLYCYCLE_SIZE.seatTopM + FLYCYCLE_SIZE.seatedEyeAboveSeatM, SIM_EYE_OFFSET_M);
  });

  it('gives the same bytes on every run', () => {
    assert.equal(hash(buildFlycycle()), hash(mesh));
  });
});

it('keeps four distinct raised vanes on each pod inside the craft envelope', () => {
  for (const side of [-1, 1]) {
    const peaks = new Set<number>();
    for (let i = 0; i < vertexCount; i++) {
      const [x, y, z] = v(mesh, i);
      if (side * x > 0.65 && y > 0.682 && z > -0.9 && z < -0.25) {
        assert.ok(side * x < FLYCYCLE_SIZE.widthM / 2);
        peaks.add(Math.round(z * 100));
      }
    }
    assert.deepEqual(
      [...peaks].sort((a, b) => a - b),
      [-85, -67, -49, -31],
    );
  }
});

it('adds chase-readable windscreen brow, fork struts, rider supports, and tail stabilizer symmetrically (#6897)', () => {
  let hasBrow = false;
  let hasRearLamp = false;
  let hasTailFin = false;
  let leftSupports = 0;
  let rightSupports = 0;
  for (let i = 0; i < vertexCount; i++) {
    const [x, y, z] = v(mesh, i);
    const mat = mesh.materialIds[i];
    if (mat === FLYCYCLE_MATERIAL.trim && z > 0.41 && z < 0.49 && y > 1.02) hasBrow = true;
    if (mat === FLYCYCLE_MATERIAL.glass && z < -1.43 && y > 0.44 && y < 0.52) hasRearLamp = true;
    if (mat === FLYCYCLE_MATERIAL.accent && z < -1.05 && z > -1.43 && y > 0.72) hasTailFin = true;
    if (mat === FLYCYCLE_MATERIAL.accent && z > -0.56 && z < -0.1 && y > 0.38 && y < 0.44) {
      if (x > 0.35) leftSupports++;
      if (x < -0.35) rightSupports++;
    }
  }
  assert.ok(hasBrow, 'windscreen brow frame present');
  assert.ok(hasRearLamp, 'recessed rear tail-lamp lens present');
  assert.ok(hasTailFin, 'centerline dorsal tail stabilizer present');
  assert.ok(
    leftSupports > 0 && leftSupports === rightSupports,
    'symmetric footbed heel-guard rails',
  );
});

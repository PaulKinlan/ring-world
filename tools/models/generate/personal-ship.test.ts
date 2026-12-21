import { MODEL_LIMITS } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { buildPersonalShip, PERSONAL_SHIP_MATERIALS, PERSONAL_SHIP_SPEC } from './personal-ship.ts';

function num(arr: Float32Array | Uint32Array | Uint8Array, index: number): number {
  const v = arr[index];
  if (v === undefined) throw new RangeError(`index ${index} out of bounds`);
  return v;
}

function posKey(positions: Float32Array, index: number): string {
  const x = Math.round(num(positions, index * 3) * 1e4);
  const y = Math.round(num(positions, index * 3 + 1) * 1e4);
  const z = Math.round(num(positions, index * 3 + 2) * 1e4);
  return `${x},${y},${z}`;
}

function bytesEqual(a: ArrayBufferView, b: ArrayBufferView): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const ua = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const ub = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < ua.byteLength; i++) {
    if (ua[i] !== ub[i]) return false;
  }
  return true;
}

describe('buildPersonalShip (assets-model-personal-ship)', () => {
  it('returns a valid SourceMesh inside the level-0 triangle ceiling with all 5 craft materials', () => {
    const mesh = buildPersonalShip();
    const vertexCount = mesh.positions.length / 3;
    const triCount = mesh.indices.length / 3;

    expect(Number.isInteger(vertexCount)).toBe(true);
    expect(Number.isInteger(triCount)).toBe(true);
    expect(vertexCount).toBeGreaterThan(100);
    expect(triCount).toBeGreaterThan(800);
    expect(triCount).toBeLessThanOrEqual(MODEL_LIMITS.craft.maxTrianglesPerLod[0]);

    expect(mesh.normals.length).toBe(vertexCount * 3);
    expect(mesh.uvs.length).toBe(vertexCount * 2);
    expect(mesh.materialIds.length).toBe(vertexCount);

    for (let i = 0; i < vertexCount; i++) {
      const px = num(mesh.positions, i * 3);
      const py = num(mesh.positions, i * 3 + 1);
      const pz = num(mesh.positions, i * 3 + 2);
      expect(Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)).toBe(true);

      const nx = num(mesh.normals, i * 3);
      const ny = num(mesh.normals, i * 3 + 1);
      const nz = num(mesh.normals, i * 3 + 2);
      const nLen = Math.hypot(nx, ny, nz);
      expect(Number.isFinite(nLen)).toBe(true);
      expect(nLen).toBeGreaterThan(0.99);
      expect(nLen).toBeLessThan(1.01);

      const u = num(mesh.uvs, i * 2);
      const v = num(mesh.uvs, i * 2 + 1);
      expect(Number.isFinite(u) && u >= 0 && u <= 1).toBe(true);
      expect(Number.isFinite(v) && v >= 0 && v <= 1).toBe(true);

      const mat = num(mesh.materialIds, i);
      expect(mat).toBeGreaterThanOrEqual(0);
      expect(mat).toBeLessThan(MODEL_LIMITS.craft.maxMaterials);
    }

    const triCountsByMaterial = new Map<number, number>();
    for (let t = 0; t < triCount; t++) {
      const i0 = num(mesh.indices, t * 3);
      const i1 = num(mesh.indices, t * 3 + 1);
      const i2 = num(mesh.indices, t * 3 + 2);
      expect(i0).toBeLessThan(vertexCount);
      expect(i1).toBeLessThan(vertexCount);
      expect(i2).toBeLessThan(vertexCount);

      const m0 = num(mesh.materialIds, i0);
      expect(num(mesh.materialIds, i1)).toBe(m0);
      expect(num(mesh.materialIds, i2)).toBe(m0);
      triCountsByMaterial.set(m0, (triCountsByMaterial.get(m0) ?? 0) + 1);
    }

    for (const matId of Object.values(PERSONAL_SHIP_MATERIALS)) {
      expect(triCountsByMaterial.get(matId) ?? 0).toBeGreaterThan(12);
    }
  });

  it('has closed 2-manifold surfaces, positive signed volume, and zero degenerate triangles', () => {
    const mesh = buildPersonalShip();
    const triCount = mesh.indices.length / 3;
    const halfEdges = new Map<string, number>();
    let signedVolume6 = 0;

    for (let t = 0; t < triCount; t++) {
      const i0 = num(mesh.indices, t * 3);
      const i1 = num(mesh.indices, t * 3 + 1);
      const i2 = num(mesh.indices, t * 3 + 2);

      const ax = num(mesh.positions, i0 * 3);
      const ay = num(mesh.positions, i0 * 3 + 1);
      const az = num(mesh.positions, i0 * 3 + 2);
      const bx = num(mesh.positions, i1 * 3);
      const by = num(mesh.positions, i1 * 3 + 1);
      const bz = num(mesh.positions, i1 * 3 + 2);
      const cx = num(mesh.positions, i2 * 3);
      const cy = num(mesh.positions, i2 * 3 + 1);
      const cz = num(mesh.positions, i2 * 3 + 2);

      const abx = bx - ax;
      const aby = by - ay;
      const abz = bz - az;
      const acx = cx - ax;
      const acy = cy - ay;
      const acz = cz - az;

      const crx = aby * acz - abz * acy;
      const cry = abz * acx - abx * acz;
      const crz = abx * acy - aby * acx;
      const doubleArea = Math.hypot(crx, cry, crz);
      expect(doubleArea).toBeGreaterThan(1e-6);

      // Outward normal agreement for every corner vertex.
      const invLen = 1 / doubleArea;
      const fnx = crx * invLen;
      const fny = cry * invLen;
      const fnz = crz * invLen;
      for (const vi of [i0, i1, i2]) {
        const dot =
          fnx * num(mesh.normals, vi * 3) +
          fny * num(mesh.normals, vi * 3 + 1) +
          fnz * num(mesh.normals, vi * 3 + 2);
        expect(dot).toBeGreaterThan(0.05);
      }

      // Signed volume contribution: a . (b x c)
      signedVolume6 +=
        ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);

      const k0 = posKey(mesh.positions, i0);
      const k1 = posKey(mesh.positions, i1);
      const k2 = posKey(mesh.positions, i2);
      expect(k0).not.toBe(k1);
      expect(k1).not.toBe(k2);
      expect(k2).not.toBe(k0);

      for (const [u, v] of [
        [k0, k1],
        [k1, k2],
        [k2, k0],
      ] as const) {
        const edge = `${u}->${v}`;
        halfEdges.set(edge, (halfEdges.get(edge) ?? 0) + 1);
      }
    }

    let boundaryOrUnmatched = 0;
    let nonManifold = 0;
    for (const [edge, count] of halfEdges) {
      if (count !== 1) nonManifold++;
      const [u, v] = edge.split('->');
      if (halfEdges.get(`${v}->${u}`) !== count) boundaryOrUnmatched++;
    }

    expect(nonManifold).toBe(0);
    expect(boundaryOrUnmatched).toBe(0);
    expect(signedVolume6 / 6).toBeGreaterThan(8);
  });

  it('matches sim craft dimensions within 5%, rests on base y=0, and frames eyeOffsetM = 1.8 m', () => {
    const mesh = buildPersonalShip();
    const vertexCount = mesh.positions.length / 3;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let canopyMinX = Infinity;
    let canopyMaxX = -Infinity;
    let canopyMinY = Infinity;
    let canopyMaxY = -Infinity;
    let thrusterMinX = Infinity;

    for (let i = 0; i < vertexCount; i++) {
      const x = num(mesh.positions, i * 3);
      const y = num(mesh.positions, i * 3 + 1);
      const z = num(mesh.positions, i * 3 + 2);
      const mat = num(mesh.materialIds, i);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      if (mat === PERSONAL_SHIP_MATERIALS.glass) {
        if (x < canopyMinX) canopyMinX = x;
        if (x > canopyMaxX) canopyMaxX = x;
        if (y < canopyMinY) canopyMinY = y;
        if (y > canopyMaxY) canopyMaxY = y;
      }
      if (mat === PERSONAL_SHIP_MATERIALS.thruster) {
        if (x < thrusterMinX) thrusterMinX = x;
      }
    }

    // SourceMesh convention (+x forward, +y up = ring +h, -z starboard = ring +u).
    const length = maxX - minX;
    const height = maxY - minY;
    const wingspan = maxZ - minZ;

    expect(Math.abs(length - PERSONAL_SHIP_SPEC.lengthM) / PERSONAL_SHIP_SPEC.lengthM).toBeLessThan(
      0.05,
    );
    expect(
      Math.abs(wingspan - PERSONAL_SHIP_SPEC.wingspanM) / PERSONAL_SHIP_SPEC.wingspanM,
    ).toBeLessThan(0.05);
    expect(Math.abs(height - PERSONAL_SHIP_SPEC.heightM) / PERSONAL_SHIP_SPEC.heightM).toBeLessThan(
      0.05,
    );

    // Origin at model's base centre: y rests on 0, symmetric across z=0, centred fore/aft in x.
    expect(Math.abs(minY)).toBeLessThan(1e-4);
    expect(Math.abs(minZ + maxZ)).toBeLessThan(1e-4);
    expect(Math.abs(minX + maxX)).toBeLessThan(0.05);

    // Canopy frames the sim's eyeOffsetM = 1.8 m seat position (docs/tasks/sim-flycycle-and-boost.md).
    const eyeH = PERSONAL_SHIP_SPEC.eyeOffsetM;
    expect(eyeH).toBe(1.8);
    expect(canopyMinY).toBeLessThan(eyeH);
    expect(canopyMaxY).toBeGreaterThan(eyeH);
    expect(canopyMaxX).toBeGreaterThan(PERSONAL_SHIP_SPEC.seatPos[0]);
    expect(canopyMinX).toBeLessThan(PERSONAL_SHIP_SPEC.seatPos[0]);

    // Rear thruster bell sits at the aft extremity of the craft.
    expect(Math.abs(thrusterMinX - minX)).toBeLessThan(0.05);
  });

  it('produces byte-identical output on every run', () => {
    const a = buildPersonalShip();
    const b = buildPersonalShip();

    expect(bytesEqual(a.positions, b.positions)).toBe(true);
    expect(bytesEqual(a.normals, b.normals)).toBe(true);
    expect(bytesEqual(a.uvs, b.uvs)).toBe(true);
    expect(bytesEqual(a.materialIds, b.materialIds)).toBe(true);
    expect(bytesEqual(a.indices, b.indices)).toBe(true);
  });
});

it('steps three wing fences down towards each tip, clear of the shoulder intakes', () => {
  const { positions } = buildPersonalShip();
  for (const side of [-1, 1]) {
    const peaks = [0, 0, 0];
    for (let i = 0; i < positions.length; i += 3) {
      const span = side * num(positions, i + 2);
      if (span < 1.55 || span > 2.35) continue;
      const fence = Math.round((span - 1.63) / 0.3);
      peaks[fence] = Math.max(peaks[fence] ?? 0, num(positions, i + 1));
    }
    expect(peaks.map((y) => Math.round(y * 1000))).toEqual([1360, 1325, 1290]);
  }
});

it('adds continuous canopy spine, nose beacon, wingtip nav-pods, and recessed rear nacelle bells (#6897)', () => {
  const mesh = buildPersonalShip();
  const vertexCount = mesh.positions.length / 3;
  let hasCenterSpine = false;
  let hasNoseBeacon = false;
  let leftTipGlass = 0;
  let rightTipGlass = 0;
  let leftAftNacelle = 0;
  let rightAftNacelle = 0;
  for (let i = 0; i < vertexCount; i++) {
    const x = num(mesh.positions, i * 3);
    const y = num(mesh.positions, i * 3 + 1);
    const z = num(mesh.positions, i * 3 + 2);
    const mat = num(mesh.materialIds, i);
    if (
      mat === PERSONAL_SHIP_MATERIALS.trim &&
      Math.abs(z) < 0.04 &&
      x > 1.5 &&
      x < 2.3 &&
      y > 1.85
    ) {
      hasCenterSpine = true;
    }
    if (
      mat === PERSONAL_SHIP_MATERIALS.glass &&
      Math.abs(z) < 0.1 &&
      x > 4.15 &&
      y > 0.8 &&
      y < 0.95
    ) {
      hasNoseBeacon = true;
    }
    if (mat === PERSONAL_SHIP_MATERIALS.glass && x < -1.2 && x > -1.7 && Math.abs(z) > 2.8) {
      if (z > 0) leftTipGlass++;
      else rightTipGlass++;
    }
    if (mat === PERSONAL_SHIP_MATERIALS.thruster && x < -4.05 && Math.abs(z) > 0.8) {
      if (z > 0) leftAftNacelle++;
      else rightAftNacelle++;
    }
  }
  expect(hasCenterSpine).toBe(true);
  expect(hasNoseBeacon).toBe(true);
  expect(leftTipGlass).toBeGreaterThan(0);
  expect(leftTipGlass).toBe(rightTipGlass);
  expect(leftAftNacelle).toBeGreaterThan(0);
  expect(leftAftNacelle).toBe(rightAftNacelle);
});

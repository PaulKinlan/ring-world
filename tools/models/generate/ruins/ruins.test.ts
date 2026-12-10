import assert from 'node:assert/strict';
import { MODEL_LIMITS, type SourceMesh } from '@arcward/core';
import { describe, it } from 'vitest';
import {
  buildRuinPiece,
  RUIN_MATERIAL,
  RUIN_MATERIALS,
  RUIN_MODULE_M,
  RUIN_PIECE_KINDS,
  RUIN_SINK_M,
  type RuinPieceKind,
  ruinFootprint,
  ruinStyle,
} from './index.ts';
import { MeshBuilder } from './mesh.ts';
import { encodePng, render, sheet } from './preview.ts';
import { makeRng, noise1 } from './rng.ts';

const SEEDS = Array.from({ length: 24 }, (_, i) => (i * 2654435761) >>> 0);
const LIMITS = MODEL_LIMITS.ruin;
const VALID_RUIN_MATERIALS = new Set<number>(Object.values(RUIN_MATERIAL));

// Read-only piece caches so the 7 independent verification suites inspect each (kind, seed)
// mesh without rebuilding identical geometry 6-8 times; the determinism test still calls
// `buildRuinPiece` fresh every time to prove zero hidden state between invocations.
const fullPieceCache = new Map<string, SourceMesh>();
const barePieceCache = new Map<string, SourceMesh>();

function cachedPiece(kind: RuinPieceKind, seed: number): SourceMesh {
  const k = `${kind}:${seed}`;
  let m = fullPieceCache.get(k);
  if (!m) {
    m = buildRuinPiece(kind, seed);
    fullPieceCache.set(k, m);
  }
  return m;
}

function cachedBarePiece(kind: RuinPieceKind, seed: number): SourceMesh {
  const k = `${kind}:${seed}`;
  let m = barePieceCache.get(k);
  if (!m) {
    m = buildRuinPiece(kind, seed, { rubble: false });
    barePieceCache.set(k, m);
  }
  return m;
}

/** Edges (by welded position) used by other than exactly one triangle each way. */
function openEdges(mesh: SourceMesh): number {
  const p = mesh.positions;
  const verts = p.length / 3;
  const welded = new Int32Array(verts);
  const bigIds = new Map<bigint, number>();
  const strIds = new Map<string, number>();
  let nextId = 0;
  for (let i = 0; i < verts; i++) {
    const qx = Math.round((p[i * 3] as number) * 1e4);
    const qy = Math.round((p[i * 3 + 1] as number) * 1e4);
    const qz = Math.round((p[i * 3 + 2] as number) * 1e4);
    if (
      qx >= -0x100000 &&
      qx < 0x100000 &&
      qy >= -0x100000 &&
      qy < 0x100000 &&
      qz >= -0x100000 &&
      qz < 0x100000
    ) {
      const k =
        (BigInt(qx + 0x100000) << 42n) | (BigInt(qy + 0x100000) << 21n) | BigInt(qz + 0x100000);
      let id = bigIds.get(k);
      if (id === undefined) {
        id = nextId++;
        bigIds.set(k, id);
      }
      welded[i] = id;
    } else {
      const k = `${qx},${qy},${qz}`;
      let id = strIds.get(k);
      if (id === undefined) {
        id = nextId++;
        strIds.set(k, id);
      }
      welded[i] = id;
    }
  }

  const stride = Math.max(1, nextId);
  const directed = new Map<number, number>();
  const idx = mesh.indices;
  for (let t = 0; t < idx.length; t += 3) {
    const v0 = welded[idx[t] as number] as number;
    const v1 = welded[idx[t + 1] as number] as number;
    const v2 = welded[idx[t + 2] as number] as number;
    const e0 = v0 * stride + v1;
    const e1 = v1 * stride + v2;
    const e2 = v2 * stride + v0;
    directed.set(e0, (directed.get(e0) ?? 0) + 1);
    directed.set(e1, (directed.get(e1) ?? 0) + 1);
    directed.set(e2, (directed.get(e2) ?? 0) + 1);
  }
  let bad = 0;
  for (const [e, n] of directed) {
    const a = Math.floor(e / stride);
    const b = e - a * stride;
    if (n !== 1 || directed.get(b * stride + a) !== 1) bad++;
  }
  return bad;
}

function bounds(mesh: SourceMesh) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i++) {
    const v = mesh.positions[i] as number;
    min[i % 3] = Math.min(min[i % 3] as number, v);
    max[i % 3] = Math.max(max[i % 3] as number, v);
  }
  return { min, max };
}

/** Highest point in each of 12 slices across x and across z: the piece's outline. */
function silhouette(mesh: SourceMesh, half: number): number[] {
  const bins = 12;
  const out = new Array(bins * 2).fill(0);
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i] as number;
    const y = mesh.positions[i + 1] as number;
    const z = mesh.positions[i + 2] as number;
    const bx = Math.floor(((x + half) / (2 * half)) * bins);
    const bz = Math.floor(((z + half) / (2 * half)) * bins);
    if (bx >= 0 && bx < bins) out[bx] = Math.max(out[bx], y);
    if (bz >= 0 && bz < bins) out[bins + bz] = Math.max(out[bins + bz], y);
  }
  return out;
}

function halfWidth(kind: RuinPieceKind, seed: number): { x: number; z: number } {
  const f = ruinFootprint(kind, seed);
  return { x: (f.x * RUIN_MODULE_M) / 2, z: (f.z * RUIN_MODULE_M) / 2 };
}

// Building ~300 pieces takes several seconds on a shared CI machine.
describe('ruin kit', { timeout: 120_000 }, () => {
  for (const kind of RUIN_PIECE_KINDS) {
    describe(kind, () => {
      it('is made of closed solids', () => {
        for (const seed of SEEDS) {
          const mesh = cachedPiece(kind, seed);
          assert.equal(openEdges(mesh), 0, `${kind} seed ${seed} has open or shared edges`);
        }
      });

      it('faces outward: counter-clockwise front faces, positive volume', () => {
        for (const seed of SEEDS.slice(0, 8)) {
          const m = cachedPiece(kind, seed);
          const p = m.positions;
          const idx = m.indices;
          const norm = m.normals;
          let vol = 0;
          for (let t = 0; t < idx.length; t += 3) {
            const a = (idx[t] as number) * 3;
            const b = (idx[t + 1] as number) * 3;
            const c = (idx[t + 2] as number) * 3;
            const ax = p[a] as number,
              ay = p[a + 1] as number,
              az = p[a + 2] as number;
            const bx = p[b] as number,
              by = p[b + 1] as number,
              bz = p[b + 2] as number;
            const cx = p[c] as number,
              cy = p[c + 1] as number,
              cz = p[c + 2] as number;
            vol +=
              (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
            // Stored normals agree with the winding.
            const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
            const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
            const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
            const d =
              nx * (norm[a] as number) +
              ny * (norm[a + 1] as number) +
              nz * (norm[a + 2] as number);
            if (!(d >= -1e-9)) {
              assert.fail(`${kind} ${seed}: triangle ${t / 3} faces against its normal`);
            }
          }
          assert.ok(vol > 1, `${kind} ${seed}: volume ${vol}`);
        }
      });

      it('fits the ruin limits and the SourceMesh layout', () => {
        for (const seed of SEEDS) {
          const m = cachedPiece(kind, seed);
          const verts = m.positions.length / 3;
          const tris = m.indices.length / 3;
          assert.ok(tris > 200, `${kind} ${seed}: only ${tris} triangles`);
          assert.ok(
            tris <= (LIMITS.maxTrianglesPerLod[0] as number),
            `${kind} ${seed}: ${tris} triangles`,
          );
          // Runtime file: 24-byte vertices plus finest-level indices and the coarser levels.
          const bytes = verts * 24 + tris * 3 * 4 * 1.3;
          assert.ok(bytes < LIMITS.maxFileBytes * 0.8, `${kind} ${seed}: about ${bytes} bytes`);
          assert.equal(m.normals.length, verts * 3);
          assert.equal(m.uvs.length, verts * 2);
          assert.equal(m.materialIds.length, verts);
          const idx = m.indices;
          for (let j = 0; j < idx.length; j++) {
            if (!((idx[j] as number) < verts)) assert.fail(`index ${idx[j]} >= ${verts}`);
          }
          const mats = m.materialIds;
          for (let j = 0; j < mats.length; j++) {
            const id = mats[j] as number;
            if (!VALID_RUIN_MATERIALS.has(id) || !(id < LIMITS.maxMaterials)) {
              assert.fail(`invalid material id ${id}`);
            }
          }
          const uvs = m.uvs;
          for (let j = 0; j < uvs.length; j++) {
            const u = uvs[j] as number;
            if (!(u >= 0 && u <= 1)) assert.fail(`uv out of [0,1]: ${u}`);
          }
          const norm = m.normals;
          for (let i = 0; i < verts; i++) {
            const nx = norm[i * 3] as number;
            const ny = norm[i * 3 + 1] as number;
            const nz = norm[i * 3 + 2] as number;
            const l2 = nx * nx + ny * ny + nz * nz;
            if (!(Math.abs(l2 - 1) < 2e-4)) {
              const l = Math.sqrt(l2);
              assert.ok(Math.abs(l - 1) < 1e-4, `normal ${i} has length ${l}`);
            }
          }
        }
      });

      it('stands on its whole-module footprint, base at y = 0', () => {
        for (const seed of SEEDS) {
          const m = cachedBarePiece(kind, seed);
          const { min, max } = bounds(m);
          const h = halfWidth(kind, seed);
          const slack = 0.05; // weathering jitter
          assert.ok(
            (min[0] as number) >= -h.x - slack && (max[0] as number) <= h.x + slack,
            `${kind} ${seed} x ${min[0]}..${max[0]}`,
          );
          assert.ok(
            (min[2] as number) >= -h.z - slack && (max[2] as number) <= h.z + slack,
            `${kind} ${seed} z ${min[2]}..${max[2]}`,
          );
          assert.ok(
            Math.abs((min[1] as number) + RUIN_SINK_M) < 0.05,
            `${kind} ${seed} base ${min[1]}`,
          );
          assert.ok((max[1] as number) > 0.5);
          if (kind === 'wall' || kind === 'arch') {
            // Ends flush with the module lines, so pieces butt end to end.
            assert.ok(
              Math.abs((min[0] as number) + h.x) < slack &&
                Math.abs((max[0] as number) - h.x) < slack,
            );
          }
        }
      });

      it('gives different silhouettes for different seeds', () => {
        for (let i = 0; i + 1 < SEEDS.length; i++) {
          const a = SEEDS[i] as number;
          const b = SEEDS[i + 1] as number;
          const half = Math.max(halfWidth(kind, a).x, halfWidth(kind, b).x);
          const sa = silhouette(cachedBarePiece(kind, a), half);
          const sb = silhouette(cachedBarePiece(kind, b), half);
          let diff = 0;
          for (let k = 0; k < sa.length; k++)
            diff += Math.abs((sa[k] as number) - (sb[k] as number));
          assert.ok(
            diff / sa.length > 0.1,
            `${kind} seeds ${a} and ${b} look alike (${diff / sa.length})`,
          );
        }
      });

      it('gives the same bytes for the same seed', () => {
        for (const seed of SEEDS.slice(0, 6)) {
          const a = cachedPiece(kind, seed);
          buildRuinPiece('tower', seed + 1); // no hidden state between calls
          const b = buildRuinPiece(kind, seed);
          for (const k of ['positions', 'normals', 'uvs', 'materialIds', 'indices'] as const) {
            assert.deepEqual(
              new Uint8Array(a[k].buffer, a[k].byteOffset, a[k].byteLength),
              new Uint8Array(b[k].buffer, b[k].byteOffset, b[k].byteLength),
              `${kind} ${seed} ${k}`,
            );
          }
        }
      });

      it('uses every material the culture calls for', () => {
        const seen = new Set<number>();
        for (const seed of SEEDS)
          for (const id of cachedPiece(kind, seed).materialIds) seen.add(id);
        for (const id of Object.values(RUIN_MATERIAL)) {
          assert.ok(seen.has(id), `${kind} never uses ${RUIN_MATERIALS[id]}`);
        }
        assert.equal(RUIN_MATERIALS.length, LIMITS.maxMaterials);
      });
    });
  }

  it('builds a wall and an arch of one culture to the same thickness', () => {
    for (const seed of SEEDS) {
      const w = bounds(cachedBarePiece('wall', seed));
      const a = bounds(cachedBarePiece('arch', seed));
      assert.ok(Math.abs((w.max[2] as number) - (a.max[2] as number)) < 0.06, `seed ${seed}`);
      assert.ok(Math.abs((w.min[2] as number) - (a.min[2] as number)) < 0.06, `seed ${seed}`);
    }
  });

  it('gives each seed its own culture', () => {
    const styles = new Set(
      SEEDS.map((s) => JSON.stringify({ ...ruinStyle(s), seed: 0, glyphSeed: 0 })),
    );
    assert.equal(styles.size, SEEDS.length);
  });

  it('refuses an unknown or prototype-inherited kind and guards nullish options, rng, mesh, and preview inputs', () => {
    assert.throws(() => buildRuinPiece('dome' as RuinPieceKind, 1), /unknown ruin piece kind/);
    assert.throws(() => buildRuinPiece('toString' as RuinPieceKind, 1), /unknown ruin piece kind/);
    assert.throws(
      () => ruinFootprint('constructor' as RuinPieceKind, 1),
      /unknown ruin piece kind/,
    );
    const withNullOpts = buildRuinPiece('wall', 1, null as unknown as { rubble?: boolean });
    assert.ok(withNullOpts.indices.length > 0);

    const rng = makeRng(7);
    assert.throws(() => rng.pick(['a', 'b'], [-1, 2]), RangeError);
    assert.throws(() => rng.pick(['a', 'b'], [Number.NaN, 1]), RangeError);
    assert.throws(() => rng.pick(['a', 'b'], [0, 0]), RangeError);
    assert.equal(noise1(7, Number.NaN), 0);
    assert.equal(noise1(7, Number.POSITIVE_INFINITY), 0);

    const mb = new MeshBuilder();
    assert.throws(() => mb.hexa([] as unknown as [], { bevel: 0, mat: RUIN_MATERIAL.structure }));
    assert.throws(
      () =>
        mb.prism(
          [
            [0, 0],
            [1, 0],
          ],
          0,
          [1, 1],
          1,
          RUIN_MATERIAL.structure,
          RUIN_MATERIAL.structure,
        ),
      RangeError,
    );
    assert.throws(
      () =>
        mb.prism(
          [
            [0, 0],
            [1, 0],
            [0, 1],
          ],
          0,
          [1],
          1,
          RUIN_MATERIAL.structure,
          RUIN_MATERIAL.structure,
        ),
      RangeError,
    );

    // Preview rasteriser / sheet / PNG encoder bounds & fallback safety.
    assert.throws(
      () => render(null as unknown as [], { width: 16, height: 16, azimuth: 0, elevation: 0.3 }),
      RangeError,
    );
    assert.throws(
      () => render([], { width: 0, height: 16, azimuth: 0, elevation: 0.3 }),
      RangeError,
    );
    const emptyRgba = render([], {
      width: 8,
      height: 8,
      azimuth: 0,
      elevation: Math.PI / 2,
      supersample: 1,
    });
    assert.equal(emptyRgba.length, 8 * 8 * 4);
    const png = encodePng(emptyRgba, 8, 8);
    assert.equal(png[0], 137);
    assert.throws(() => encodePng(new Uint8Array(4), 8, 8), RangeError);
    assert.throws(() => sheet([], 8, 8, 2), RangeError);
    assert.throws(() => sheet([emptyRgba], 8, 8, 0), RangeError);
    const tiled = sheet([emptyRgba, emptyRgba], 8, 8, 2, 2);
    assert.equal(tiled.width, 22);
    assert.equal(tiled.height, 12);
  });
});

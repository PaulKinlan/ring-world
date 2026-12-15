import { expect, it } from 'vitest';
import {
  buildBuildingBatchFromItems,
  createBuildingPackScratch,
  packBuildingBatchInto,
} from '../batch.ts';
import { buildAllBuildingMeshes } from '../meshes.ts';
import {
  BUILDING_INSTANCE_BYTES,
  BUILDING_PART_ID,
  BUILDING_VERTEX_FLOATS,
  MAX_VISIBLE_BUILDINGS,
} from '../types.ts';
import { buildSiteParts, type SitePart } from './site.ts';

const mesh = buildAllBuildingMeshes();
// Transform the real mesh (pitch, then yaw as in building.wgsl). Conservative
// envelopes for a swept capsule and a contact graph, independent of materials.
function bounds(part: SitePart, skyline: number[]) {
  const range = mesh.ranges[BUILDING_PART_ID[part.kind]];
  if (!range) throw Error(part.kind);
  const xs = [],
    ys = [],
    zs = [];
  const c = Math.cos(part.pitchRad),
    s = Math.sin(part.pitchRad);
  const cy = Math.cos(part.yawRad),
    sy = Math.sin(part.yawRad);
  for (let i = range.firstIndex; i < range.firstIndex + range.indexCount; i++) {
    const j = (range.baseVertex + (mesh.indices[i] ?? 0)) * BUILDING_VERTEX_FLOATS;
    const x = (mesh.vertices[j] ?? 0) * part.size[0];
    const y = (mesh.vertices[j + 1] ?? 0) * part.size[1];
    const z = (mesh.vertices[j + 2] ?? 0) * part.size[2];
    xs.push(part.s + (x * c - z * s) * cy - y * sy);
    ys.push(part.u + (x * c - z * s) * sy + y * cy);
    zs.push(part.h + x * s + z * c);
  }
  // Unlit front projection. Sample the actual triangle edges at 20 cm
  // intervals so a pitched roof doesn't read as its enclosing rectangle.
  for (let i = 0; i < ys.length; i++) {
    const j = i % 3 === 2 ? i - 2 : i + 1;
    const y0 = ys[i] ?? 0;
    const y1 = ys[j] ?? 0;
    if (y0 === y1) continue;
    const start = Math.max(0, Math.ceil(5 * Math.min(y0, y1)) + 30);
    const end = Math.min(60, Math.floor(5 * Math.max(y0, y1)) + 30);
    for (let k = start; k <= end; k++) {
      const t = ((k - 30) / 5 - y0) / (y1 - y0);
      skyline[k] = Math.max(skyline[k] ?? 0, (1 - t) * (zs[i] ?? 0) + t * (zs[j] ?? 0));
    }
  }
  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    near: Math.min(...ys),
    far: Math.max(...ys),
    bottom: Math.min(...zs),
    top: Math.max(...zs),
  };
}
const families = ['water-house', 'ridge-relay', 'flood-court'] as const;
for (const family of families)
  for (const grade of [-0.22, 0, 0.22]) {
    it(`${family} | grade ${grade} | three connected, distinct elevations`, () => {
      const ground = (x: number, y: number) => 30 + grade * (y - x);
      const profiles = new Set<string>();
      for (const state of ['intact', 'abandoned', 'repaired'] as const) {
        const site = buildSiteParts(42, family, state, { ground });
        expect(site).toEqual(buildSiteParts(42, family, state, { ground }));
        expect(site.items).not.toEqual(buildSiteParts(43, family, state, { ground }).items);
        expect(site.items.length).toBeLessThanOrEqual(96);
        expect(site.entrance).toMatchObject({ width: 1.2, height: 2, x: -1.5, y: 0 });
        expect(site.attachments.length).toBeGreaterThanOrEqual(2);
        const heights = Array<number>(61).fill(site.floor);
        const boxes = site.items.map((part) => bounds(part, heights));
        const grounded = new Set<(typeof boxes)[number]>();
        for (const [i, part] of site.items.entries()) {
          // Positive determinant preserves the tested CW winding of every part.
          expect(part.size.every((v) => v >= 0.2 && v <= 6)).toBe(true);
          expect(part.ownedByLocal).toBeUndefined();
          const b = boxes[i];
          if (!b) throw Error('missing mesh');
          expect(Object.values(b).every(Number.isFinite)).toBe(true);
          if (b.left < 0.35 && b.near < 0.6 && b.far > -0.6 && b.top > site.floor + 1e-5)
            expect(b.bottom).toBeGreaterThanOrEqual(site.floor + 2);
          if (b.bottom <= ground(part.s, part.u) + 1e-5) grounded.add(b);
          if (part.kind === 'roof-slate') expect(part.pitchRad * part.u).toBeLessThan(0);
        }
        for (const a of grounded)
          for (const b of boxes) {
            if (
              a.left <= b.right + 1e-5 &&
              a.right >= b.left - 1e-5 &&
              a.near <= b.far + 1e-5 &&
              a.far >= b.near - 1e-5 &&
              a.bottom <= b.top + 1e-5 &&
              a.top >= b.bottom - 1e-5
            )
              grounded.add(b);
          }
        expect(boxes.filter((b) => !grounded.has(b))).toEqual([]);
        const skyline = heights.map((h) => Math.round(10 * (h - site.floor)));
        profiles.add(skyline.join());
        const peak = Math.max(...skyline);
        if (family === 'ridge-relay') {
          expect(peak).toBeGreaterThan(80);
          expect(
            boxes.some(
              (b) => b.near < 0 && b.far > 0 && b.bottom < site.floor + 6 && b.top > site.floor + 4,
            ),
          ).toBe(false);
        } else if (family === 'water-house') {
          expect(peak).toBeLessThan(50);
          expect(skyline[30]).toBeGreaterThan(skyline[20] ?? 0);
        } else {
          expect(skyline[55]).toBeGreaterThan(24);
          expect(
            boxes.some(
              (b) =>
                b.left < 0 && b.right > 0 && b.near < 2 && b.far > 2 && b.top >= site.floor - 0.01,
            ),
          ).toBe(false);
        }
      }
      expect(profiles.size).toBe(3);
    });
  }
it('packs mixed scenery to the 64 byte instance limit but never as local builds', () => {
  const items = families.flatMap((f) => buildSiteParts(42, f, 'intact', { ground: () => 0 }).items);
  const parts = Array.from(
    { length: MAX_VISIBLE_BUILDINGS + 1 },
    (_, i) => items[i % items.length] as SitePart,
  );
  const batch = {
    ...buildBuildingBatchFromItems('debug-ring', parts),
    scaleX: Float32Array.from(parts, (p) => p.size[0]),
    scaleY: Float32Array.from(parts, (p) => p.size[1]),
    scaleZ: Float32Array.from(parts, (p) => p.size[2]),
  };
  expect(batch.preview).toBeUndefined();
  expect(BUILDING_INSTANCE_BYTES).toBe(64);
  const scratch = createBuildingPackScratch();
  const camera = { ts0: 0, s: -200, u: 0, h: 2 };
  expect(packBuildingBatchInto(batch, camera, 1e6, scratch)).toBe(2048);
  expect([...scratch.partCounts].filter(Boolean)).toHaveLength(5);
  expect(packBuildingBatchInto(batch, camera, 1e6, scratch, 480, null, true)).toBe(0);
});

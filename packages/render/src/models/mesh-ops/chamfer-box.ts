// Chamfered (`bevelSegments = 1`) and SDF-filleted (`bevelSegments >= 2`) architectural box
// generator with welded seams, strict outward CW winding (`frontFace: 'cw'`), and crease normals.
import { clamp } from './cw.ts';
import { computeCreaseNormals } from './normals.ts';
import type { ChamferBoxOptions, MeshGeometry } from './types.ts';
import { weldVertices } from './weld.ts';

function addBoxQuad(
  posList: number[],
  uvList: number[],
  tagList: number[],
  indices: number[],
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  c: readonly [number, number, number],
  d: readonly [number, number, number],
  tag: number,
): void {
  const base = posList.length / 3;
  posList.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
  uvList.push(0, 0, 1, 0, 1, 1, 0, 1);
  tagList.push(tag, tag, tag, tag);
  indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function addBoxTri(
  posList: number[],
  uvList: number[],
  tagList: number[],
  indices: number[],
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  c: readonly [number, number, number],
  tag: number,
): void {
  const base = posList.length / 3;
  posList.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  uvList.push(0, 0, 1, 0, 0.5, 1);
  tagList.push(tag, tag, tag);
  indices.push(base, base + 1, base + 2);
}

function buildSharpChamferBox(
  hx: number,
  hy: number,
  hz: number,
  b: number,
  cx: number,
  cy: number,
  cz: number,
  tag: number,
): {
  positions: Float32Array;
  uvs: Float32Array;
  tags: Float32Array;
  indices: Uint32Array;
} {
  const ix = hx - b;
  const iy = hy - b;
  const iz = hz - b;

  const p = (x: number, y: number, z: number): readonly [number, number, number] => [
    cx + x,
    cy + y,
    cz + z,
  ];
  const posList: number[] = [];
  const uvList: number[] = [];
  const tagList: number[] = [];
  const indices: number[] = [];

  // 6 planar faces
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(hx, -iy, -iz),
    p(hx, -iy, iz),
    p(hx, iy, iz),
    p(hx, iy, -iz),
    tag,
  );
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(-hx, iy, -iz),
    p(-hx, iy, iz),
    p(-hx, -iy, iz),
    p(-hx, -iy, -iz),
    tag,
  );
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(ix, hy, -iz),
    p(ix, hy, iz),
    p(-ix, hy, iz),
    p(-ix, hy, -iz),
    tag,
  );
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(-ix, -hy, -iz),
    p(-ix, -hy, iz),
    p(ix, -hy, iz),
    p(ix, -hy, -iz),
    tag,
  );
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(ix, -iy, hz),
    p(-ix, -iy, hz),
    p(-ix, iy, hz),
    p(ix, iy, hz),
    tag,
  );
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(ix, iy, -hz),
    p(-ix, iy, -hz),
    p(-ix, -iy, -hz),
    p(ix, -iy, -hz),
    tag,
  );

  // 4 top chamfers (+Z edges)
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(hx, -iy, iz),
    p(ix, -iy, hz),
    p(ix, iy, hz),
    p(hx, iy, iz),
    tag,
  );
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(-hx, iy, iz),
    p(-ix, iy, hz),
    p(-ix, -iy, hz),
    p(-hx, -iy, iz),
    tag,
  );
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(ix, hy, iz),
    p(ix, iy, hz),
    p(-ix, iy, hz),
    p(-ix, hy, iz),
    tag,
  );
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(-ix, -hy, iz),
    p(-ix, -iy, hz),
    p(ix, -iy, hz),
    p(ix, -hy, iz),
    tag,
  );

  // 4 bottom chamfers (-Z edges)
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(ix, -iy, -hz),
    p(hx, -iy, -iz),
    p(hx, iy, -iz),
    p(ix, iy, -hz),
    tag,
  );
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(-ix, iy, -hz),
    p(-hx, iy, -iz),
    p(-hx, -iy, -iz),
    p(-ix, -iy, -hz),
    tag,
  );
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(ix, iy, -hz),
    p(ix, hy, -iz),
    p(-ix, hy, -iz),
    p(-ix, iy, -hz),
    tag,
  );
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(-ix, -iy, -hz),
    p(-ix, -hy, -iz),
    p(ix, -hy, -iz),
    p(ix, -iy, -hz),
    tag,
  );

  // 4 vertical chamfers
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(hx, iy, -iz),
    p(hx, iy, iz),
    p(ix, hy, iz),
    p(ix, hy, -iz),
    tag,
  );
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(-ix, hy, -iz),
    p(-ix, hy, iz),
    p(-hx, iy, iz),
    p(-hx, iy, -iz),
    tag,
  );
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(-hx, -iy, -iz),
    p(-hx, -iy, iz),
    p(-ix, -hy, iz),
    p(-ix, -hy, -iz),
    tag,
  );
  addBoxQuad(
    posList,
    uvList,
    tagList,
    indices,
    p(ix, -hy, -iz),
    p(ix, -hy, iz),
    p(hx, -iy, iz),
    p(hx, -iy, -iz),
    tag,
  );

  // 8 corner bevel triangles
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        addBoxTri(
          posList,
          uvList,
          tagList,
          indices,
          p(sx * hx, sy * iy, sz * iz),
          p(sx * ix, sy * hy, sz * iz),
          p(sx * ix, sy * iy, sz * hz),
          tag,
        );
      }
    }
  }

  return {
    positions: new Float32Array(posList),
    uvs: new Float32Array(uvList),
    tags: new Float32Array(tagList),
    indices: new Uint32Array(indices),
  };
}

/**
 * Generates an architectural chamfered (`bevelSegments = 1`) or filleted (`>= 2`) box,
 * welded at all shared seams, oriented strictly outward CW, and crease-normal smoothed.
 */
export function chamferBox(options: ChamferBoxOptions): MeshGeometry {
  const hx = Math.max(1e-4, options.width * 0.5);
  const hy = Math.max(1e-4, options.depth * 0.5);
  const hz = Math.max(1e-4, options.height * 0.5);
  const bevel = Math.min(Math.max(0, options.bevel), hx * 0.45, hy * 0.45, hz * 0.45);
  const segs = Math.max(1, Math.floor(options.bevelSegments ?? 1));
  const [cx, cy, cz] = options.center ?? [0, 0, 0];
  const tag = options.tag ?? 0;
  const creaseDeg = options.creaseDeg ?? 38;
  const useWasm = options.useWasm ?? true;

  if (bevel <= 1e-6 || segs === 1) {
    const raw =
      bevel <= 1e-6
        ? buildSharpChamferBox(hx, hy, hz, Math.min(hx, hy, hz) * 0.001, cx, cy, cz, tag)
        : buildSharpChamferBox(hx, hy, hz, bevel, cx, cy, cz, tag);
    const welded = weldVertices(raw, { tolerance: 1e-5, preserveTags: true });
    return computeCreaseNormals(welded, {
      creaseDeg,
      weightMode: 'area',
      orient: { mode: 'closed-volume' },
      useWasm,
    });
  }

  // Filleted SDF cube projection for bevelSegments >= 2.
  const ix = hx - bevel;
  const iy = hy - bevel;
  const iz = hz - bevel;
  const gridSteps = segs * 2 + 1;
  const axisSamples = (inner: number): number[] => {
    const vals: number[] = [];
    for (let i = 0; i <= segs; i++) {
      vals.push(-inner - bevel * Math.cos((i / segs) * (Math.PI * 0.5)));
    }
    for (let i = 0; i <= segs; i++) {
      vals.push(inner + bevel * Math.sin((i / segs) * (Math.PI * 0.5)));
    }
    return vals;
  };
  const xs = axisSamples(ix);
  const ys = axisSamples(iy);
  const zs = axisSamples(iz);

  const posList: number[] = [];
  const uvList: number[] = [];
  const tagList: number[] = [];
  const indices: number[] = [];

  const emitFace = (
    uArr: readonly number[],
    vArr: readonly number[],
    mapFn: (u: number, v: number) => readonly [number, number, number],
  ): void => {
    const base = posList.length / 3;
    const cols = uArr.length;
    const rows = vArr.length;
    for (let r = 0; r < rows; r++) {
      const vv = vArr[r] ?? 0;
      for (let c = 0; c < cols; c++) {
        const uu = uArr[c] ?? 0;
        const [px, py, pz] = mapFn(uu, vv);
        const qx = clamp(px, -ix, ix);
        const qy = clamp(py, -iy, iy);
        const qz = clamp(pz, -iz, iz);
        const dx = px - qx;
        const dy = py - qy;
        const dz = pz - qz;
        const dl = Math.hypot(dx, dy, dz);
        const s = dl > 1e-7 ? bevel / dl : 0;
        posList.push(cx + qx + dx * s, cy + qy + dy * s, cz + qz + dz * s);
        uvList.push(c / gridSteps, r / gridSteps);
        tagList.push(tag);
      }
    }
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const i00 = base + r * cols + c;
        const i10 = base + r * cols + (c + 1);
        const i01 = base + (r + 1) * cols + c;
        const i11 = base + (r + 1) * cols + (c + 1);
        indices.push(i00, i10, i11, i00, i11, i01);
      }
    }
  };

  emitFace(ys, zs, (u, v) => [hx, u, v]);
  emitFace(ys, zs, (u, v) => [-hx, -u, v]);
  emitFace(xs, zs, (u, v) => [-u, hy, v]);
  emitFace(xs, zs, (u, v) => [u, -hy, v]);
  emitFace(xs, ys, (u, v) => [-u, v, hz]);
  emitFace(xs, ys, (u, v) => [u, v, -hz]);

  const welded = weldVertices(
    {
      positions: new Float32Array(posList),
      uvs: new Float32Array(uvList),
      tags: new Float32Array(tagList),
      indices: new Uint32Array(indices),
    },
    { tolerance: 1e-5, preserveTags: true },
  );

  return computeCreaseNormals(welded, {
    creaseDeg,
    weightMode: 'area',
    orient: { mode: 'closed-volume' },
    useWasm,
  });
}

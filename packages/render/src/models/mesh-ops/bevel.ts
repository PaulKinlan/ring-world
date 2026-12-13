// Architectural edge chamfer and bevel prism generators with crease-angle smooth
// normals and strict outward CW winding (`frontFace: 'cw'`) for relics & landmarks.
import { computeCreaseNormals } from './normals.ts';
import type { BeveledPrismOptions, MeshGeometry } from './types.ts';
import { weldVertices } from './weld.ts';

export type RingPoint2D = readonly [number, number];

/**
 * Generates a 2D polygonal ring (`rx`, `ry`), optionally chamfering or rounding every
 * corner (`cornerBevel > 0`) via 1-segment bevels or quadratic Bézier fillets.
 */
export function buildBeveledPolygonRing(
  sides: number,
  rx: number,
  ry: number = rx,
  cornerBevel = 0,
  cornerSegments = 1,
  phaseRad = 0,
  centerX = 0,
  centerY = 0,
): RingPoint2D[] {
  const nSides = Math.max(3, Math.floor(sides));
  const raw: RingPoint2D[] = [];
  for (let i = 0; i < nSides; i++) {
    const a = phaseRad + (i / nSides) * Math.PI * 2;
    raw.push([centerX + Math.cos(a) * rx, centerY + Math.sin(a) * ry]);
  }
  if (cornerBevel <= 1e-6) return raw;

  const segs = Math.max(1, Math.floor(cornerSegments));
  const ring: RingPoint2D[] = [];
  for (let i = 0; i < nSides; i++) {
    const prev = raw[(i - 1 + nSides) % nSides] as RingPoint2D;
    const curr = raw[i] as RingPoint2D;
    const next = raw[(i + 1) % nSides] as RingPoint2D;

    const pvx = prev[0] - curr[0];
    const pvy = prev[1] - curr[1];
    const nvx = next[0] - curr[0];
    const nvy = next[1] - curr[1];
    const pLen = Math.hypot(pvx, pvy);
    const nLen = Math.hypot(nvx, nvy);
    const maxInset = Math.min(pLen, nLen) * 0.42;
    const b = Math.min(cornerBevel, maxInset);
    if (b <= 1e-6) {
      ring.push(curr);
      continue;
    }

    const ax = curr[0] + (pvx / pLen) * b;
    const ay = curr[1] + (pvy / pLen) * b;
    const bx = curr[0] + (nvx / nLen) * b;
    const by = curr[1] + (nvy / nLen) * b;

    if (segs === 1) {
      ring.push([ax, ay], [bx, by]);
    } else {
      for (let k = 0; k <= segs; k++) {
        const t = k / segs;
        const u = 1 - t;
        const x = u * u * ax + 2 * u * t * curr[0] + t * t * bx;
        const y = u * u * ay + 2 * u * t * curr[1] + t * t * by;
        ring.push([x, y]);
      }
    }
  }
  return ring;
}

/**
 * Generates an architectural N-sided tapered prism/monolith (`z0..z1`) with optional
 * XY corner bevels and top/bottom rim chamfers, welded and crease-split outward CW.
 */
export function buildBeveledPrism(options: BeveledPrismOptions): MeshGeometry {
  const {
    sides,
    z0,
    z1,
    rx0,
    ry0 = rx0,
    rx1 = rx0,
    ry1 = rx1 === rx0 ? ry0 : rx1,
    cornerBevel = 0,
    cornerSegments = 1,
    bevelBottom = 0,
    bevelTop = 0,
    bevelSegments = 1,
    phaseRad = 0,
    centerXY = [0, 0],
    capBottom = true,
    capTop = true,
    tag = 0,
    creaseDeg = 38,
    useWasm = true,
  } = options;

  const height = z1 - z0;
  if (height <= 1e-6 || rx0 <= 1e-6 || ry0 <= 1e-6) {
    return {
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      uvs: new Float32Array(0),
      tags: new Float32Array(0),
      indices: new Uint32Array(0),
      vertexCount: 0,
      triangleCount: 0,
    };
  }

  const [cx, cy] = centerXY;
  const maxVertBevel = height * 0.45;
  const bBot = Math.min(Math.max(0, bevelBottom), maxVertBevel, rx0 * 0.45, ry0 * 0.45);
  const bTop = Math.min(Math.max(0, bevelTop), maxVertBevel, rx1 * 0.45, ry1 * 0.45);
  const segs = Math.max(1, Math.floor(bevelSegments));

  interface Station {
    readonly t: number;
    readonly inset: number;
    readonly z: number;
  }
  const stations: Station[] = [];

  if (bBot > 1e-6) {
    if (segs === 1) {
      stations.push({ t: 0, inset: bBot, z: z0 });
      stations.push({ t: bBot / height, inset: 0, z: z0 + bBot });
    } else {
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * (Math.PI * 0.5);
        const z = z0 + bBot * (1 - Math.cos(a));
        const inset = bBot * (1 - Math.sin(a));
        stations.push({ t: (z - z0) / height, inset, z });
      }
    }
  } else {
    stations.push({ t: 0, inset: 0, z: z0 });
  }

  if (bTop > 1e-6) {
    if (segs === 1) {
      stations.push({ t: (height - bTop) / height, inset: 0, z: z1 - bTop });
      stations.push({ t: 1, inset: bTop, z: z1 });
    } else {
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * (Math.PI * 0.5);
        const z = z1 - bTop + bTop * Math.sin(a);
        const inset = bTop * (1 - Math.cos(a));
        stations.push({ t: (z - z0) / height, inset, z });
      }
    }
  } else {
    stations.push({ t: 1, inset: 0, z: z1 });
  }

  const rings: RingPoint2D[][] = [];
  const ringZ: number[] = [];
  const ringV: number[] = [];
  for (const st of stations) {
    const rx = Math.max(1e-5, rx0 + (rx1 - rx0) * st.t - st.inset);
    const ry = Math.max(1e-5, ry0 + (ry1 - ry0) * st.t - st.inset);
    const cBev = Math.max(0, cornerBevel * (1 - st.inset / Math.max(rx0, ry0, 1e-4)));
    rings.push(buildBeveledPolygonRing(sides, rx, ry, cBev, cornerSegments, phaseRad, cx, cy));
    ringZ.push(st.z);
    ringV.push(st.t);
  }

  const cols = rings[0]?.length ?? 0;
  if (cols < 3) {
    return {
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      uvs: new Float32Array(0),
      tags: new Float32Array(0),
      indices: new Uint32Array(0),
      vertexCount: 0,
      triangleCount: 0,
    };
  }

  const posList: number[] = [];
  const uvList: number[] = [];
  const tagList: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r] as RingPoint2D[];
    const z = ringZ[r] ?? z0;
    const v = ringV[r] ?? 0;
    for (let c = 0; c < cols; c++) {
      const pt = ring[c] as RingPoint2D;
      posList.push(pt[0], pt[1], z);
      uvList.push(c / cols, v);
      tagList.push(tag);
    }
  }

  for (let r = 0; r < rings.length - 1; r++) {
    const base0 = r * cols;
    const base1 = (r + 1) * cols;
    for (let c = 0; c < cols; c++) {
      const cNext = (c + 1) % cols;
      const a0 = base0 + c;
      const a1 = base0 + cNext;
      const b0 = base1 + c;
      const b1 = base1 + cNext;
      indices.push(a0, a1, b1, a0, b1, b0);
    }
  }

  if (capBottom) {
    const poleIdx = posList.length / 3;
    posList.push(cx, cy, z0);
    uvList.push(0.5, 0);
    tagList.push(tag);
    for (let c = 0; c < cols; c++) {
      const cNext = (c + 1) % cols;
      indices.push(poleIdx, cNext, c);
    }
  }

  if (capTop) {
    const poleIdx = posList.length / 3;
    const topBase = (rings.length - 1) * cols;
    posList.push(cx, cy, z1);
    uvList.push(0.5, 1);
    tagList.push(tag);
    for (let c = 0; c < cols; c++) {
      const cNext = (c + 1) % cols;
      indices.push(poleIdx, topBase + c, topBase + cNext);
    }
  }

  const welded = weldVertices(
    {
      positions: new Float32Array(posList),
      uvs: new Float32Array(uvList),
      tags: new Float32Array(tagList),
      indices: new Uint32Array(indices),
    },
    { tolerance: 1e-5, preserveTags: true, preserveUvs: false },
  );

  return computeCreaseNormals(welded, {
    creaseDeg,
    weightMode: 'area',
    orient: { mode: 'closed-volume' },
    useWasm,
  });
}

// Cubic Bézier curve sampling and smooth revolution/lathe geometry generator
// with crease-angle normal splitting and strict outward CW winding (`frontFace: 'cw'`).
import { clamp, orientOutwardCw } from './cw.ts';
import { computeCreaseNormals } from './normals.ts';
import type {
  BezierPoint2D,
  CubicBezierSegment2D,
  LatheBezierOptions,
  MeshGeometry,
  ProfilePoint2D,
} from './types.ts';

/** Evaluates a 2D cubic Bézier curve segment at `steps + 1` evenly spaced parameter values. */
export function sampleCubicBezier2D(
  segment: CubicBezierSegment2D,
  steps = segment.steps ?? 8,
): ProfilePoint2D[] {
  const n = Math.max(1, Math.floor(steps));
  const out: ProfilePoint2D[] = [];
  const { p0, p1, p2, p3, tag, hardAfter } = segment;

  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    const u2 = u * u;
    const t2 = t * t;
    const b0 = u2 * u;
    const b1 = 3 * u2 * t;
    const b2 = 3 * u * t2;
    const b3 = t2 * t;
    const r = Math.max(0, b0 * p0.r + b1 * p1.r + b2 * p2.r + b3 * p3.r);
    const z = b0 * p0.z + b1 * p1.z + b2 * p2.z + b3 * p3.z;
    out.push({
      r,
      z,
      tag,
      hardAfter: i === n ? hardAfter : undefined,
    });
  }
  return out;
}

/** Stitches multi-segment 2D cubic Bézier profiles and computes normalized arc-length `v` coords. */
export function sampleBezierProfile2D(
  segments: readonly CubicBezierSegment2D[],
  defaultSteps = 8,
  defaultTag = 0,
): ProfilePoint2D[] {
  if (segments.length === 0) return [];
  const raw: ProfilePoint2D[] = [];

  for (let s = 0; s < segments.length; s++) {
    const seg = segments[s];
    if (!seg) continue;
    const segPts = sampleCubicBezier2D(seg, seg.steps ?? defaultSteps);
    for (let i = 0; i < segPts.length; i++) {
      const pt = segPts[i];
      if (!pt) continue;
      if (i === 0 && raw.length > 0) {
        const prev = raw[raw.length - 1];
        const prevTag = prev?.tag ?? defaultTag;
        const nextTag = pt.tag ?? seg.tag ?? defaultTag;
        const dist = prev ? Math.hypot(pt.r - prev.r, pt.z - prev.z) : 1;
        if (prev && dist <= 1e-6 && !prev.hardAfter && Math.abs(prevTag - nextTag) <= 1e-4) {
          continue;
        }
      }
      raw.push({
        r: pt.r,
        z: pt.z,
        tag: pt.tag ?? seg.tag ?? defaultTag,
        hardAfter: pt.hardAfter,
      });
    }
  }

  let totalArc = 0;
  const cum = new Float64Array(raw.length);
  for (let i = 1; i < raw.length; i++) {
    const a = raw[i - 1];
    const b = raw[i];
    if (a && b) {
      totalArc += Math.hypot(b.r - a.r, b.z - a.z);
    }
    cum[i] = totalArc;
  }
  const invArc = totalArc > 1e-8 ? 1 / totalArc : 0;

  return raw.map((pt, i) => ({
    r: pt.r,
    z: pt.z,
    v: (cum[i] ?? 0) * invArc,
    tag: pt.tag ?? defaultTag,
    hardAfter: pt.hardAfter,
  }));
}

function buildLathePos(
  r: number,
  z: number,
  angle: number,
  cx: number,
  cy: number,
  cz: number,
  axis: 'z' | 'y',
): readonly [number, number, number] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  if (axis === 'y') {
    return [cx + c * r, cy + z, cz + s * r];
  }
  return [cx + c * r, cy + s * r, cz + z];
}

/**
 * Generates an outward-CW revolved lathe mesh from 2D cubic Bézier segments or profile points,
 * computing crease-split smooth normals (`creaseDeg = 38` default) via the v128 WASM kernel.
 */
export function latheBezierProfile(options: LatheBezierOptions): MeshGeometry {
  const defaultSteps = options.curveSteps ?? 8;
  const defaultTag = options.defaultTag ?? 0;
  const axis = options.axis ?? 'z';
  const [cx, cy, cz] = options.center ?? [0, 0, 0];

  let profile: ProfilePoint2D[];
  if (options.segments && options.segments.length > 0) {
    profile = sampleBezierProfile2D(options.segments, defaultSteps, defaultTag);
  } else if (options.profile && options.profile.length >= 2) {
    profile = options.profile.map((pt, idx) => ({
      r: Math.max(0, pt.r),
      z: pt.z,
      v: pt.v ?? idx / Math.max(1, (options.profile?.length ?? 2) - 1),
      tag: pt.tag ?? defaultTag,
      hardAfter: pt.hardAfter,
    }));
  } else {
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

  const firstPt = profile[0];
  const lastPt = profile[profile.length - 1];
  if (!firstPt || !lastPt || profile.length < 2) {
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

  const workProfile: ProfilePoint2D[] = [...profile];
  if (options.capBottom && firstPt.r > 1e-5) {
    workProfile.unshift({
      r: 0,
      z: firstPt.z,
      v: firstPt.v ?? 0,
      tag: firstPt.tag ?? defaultTag,
      hardAfter: true,
    });
  }
  if (options.capTop && lastPt.r > 1e-5) {
    const topEnd = workProfile[workProfile.length - 1];
    if (topEnd) {
      workProfile[workProfile.length - 1] = { ...topEnd, hardAfter: true };
    }
    workProfile.push({
      r: 0,
      z: lastPt.z,
      v: lastPt.v ?? 1,
      tag: lastPt.tag ?? defaultTag,
    });
  }

  const radialSegs = Math.max(3, Math.floor(options.radialSegments ?? 20));
  const startAngle = options.startAngle ?? 0;
  const arcAngle = clamp(options.arcAngle ?? Math.PI * 2, -Math.PI * 2, Math.PI * 2);
  if (Math.abs(arcAngle) <= 1e-6) {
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
  const fullCircle = Math.abs(Math.abs(arcAngle) - Math.PI * 2) <= 1e-4;
  const ringCols = fullCircle ? radialSegs : radialSegs + 1;

  // Duplicate profile rings cleanly where `hardAfter` is set so explicit crease boundaries stay sharp.
  const ringData: ProfilePoint2D[] = [];
  const connectNext: boolean[] = [];
  for (let i = 0; i < workProfile.length; i++) {
    const pt = workProfile[i];
    if (!pt) continue;
    ringData.push(pt);
    if (i < workProfile.length - 1) {
      if (pt.hardAfter) {
        connectNext.push(true);
        ringData.push({ ...pt, hardAfter: false });
        connectNext.push(false);
      } else {
        connectNext.push(true);
      }
    }
  }

  const posList: number[] = [];
  const uvList: number[] = [];
  const tagList: number[] = [];
  const indicesList: number[] = [];
  const hintList: number[] = [];
  const ringVertStart: number[] = [];
  const ringIsPole: boolean[] = [];

  for (let ri = 0; ri < ringData.length; ri++) {
    const pt = ringData[ri];
    if (!pt) continue;
    const isPole = pt.r <= 1e-5;
    ringIsPole.push(isPole);
    ringVertStart.push(posList.length / 3);
    const vCoord = pt.v ?? ri / Math.max(1, ringData.length - 1);
    const tag = pt.tag ?? defaultTag;

    if (isPole) {
      const [px, py, pz] = buildLathePos(0, pt.z, startAngle, cx, cy, cz, axis);
      posList.push(px, py, pz);
      uvList.push(0.5, vCoord);
      tagList.push(tag);
    } else {
      for (let s = 0; s < ringCols; s++) {
        const u = s / radialSegs;
        const ang = startAngle + u * arcAngle;
        const [px, py, pz] = buildLathePos(pt.r, pt.z, ang, cx, cy, cz, axis);
        posList.push(px, py, pz);
        uvList.push(u, vCoord);
        tagList.push(tag);
      }
    }
  }

  const pushTri = (a: number, b: number, c: number, hx: number, hy: number, hz: number): void => {
    if (a === b || b === c || c === a) return;
    indicesList.push(a, b, c);
    hintList.push(hx, hy, hz);
  };

  for (let ri = 0; ri < ringData.length - 1; ri++) {
    if (!connectNext[ri]) continue;
    const pA = ringData[ri];
    const pB = ringData[ri + 1];
    if (!pA || !pB) continue;

    const poleA = ringIsPole[ri] ?? false;
    const poleB = ringIsPole[ri + 1] ?? false;
    if (poleA && poleB) continue;

    const dr = pB.r - pA.r;
    const dz = pB.z - pA.z;
    if (Math.hypot(dr, dz) <= 1e-7) continue;

    // 2D outward curve normal in (r, z): rotated +90 deg clockwise for ascending profile (+dz, -dr).
    const nr = dz;
    const nz = -dr;
    const startA = ringVertStart[ri] ?? 0;
    const startB = ringVertStart[ri + 1] ?? 0;

    for (let s = 0; s < radialSegs; s++) {
      const sNext = fullCircle ? (s + 1) % radialSegs : s + 1;
      const midAng = startAngle + ((s + 0.5) / radialSegs) * arcAngle;
      const hx = axis === 'y' ? Math.cos(midAng) * nr : Math.cos(midAng) * nr;
      const hy = axis === 'y' ? nz : Math.sin(midAng) * nr;
      const hz = axis === 'y' ? Math.sin(midAng) * nr : nz;

      if (poleA) {
        const b0 = startB + s;
        const b1 = startB + sNext;
        pushTri(startA, b1, b0, hx, hy, hz);
      } else if (poleB) {
        const a0 = startA + s;
        const a1 = startA + sNext;
        pushTri(a0, a1, startB, hx, hy, hz);
      } else {
        const a0 = startA + s;
        const a1 = startA + sNext;
        const b0 = startB + s;
        const b1 = startB + sNext;
        pushTri(a0, a1, b1, hx, hy, hz);
        pushTri(a0, b1, b0, hx, hy, hz);
      }
    }
  }

  const positions = new Float32Array(posList);
  const uvs = new Float32Array(uvList);
  const tags = new Float32Array(tagList);
  const hints = new Float32Array(hintList);
  const oriented = orientOutwardCw(
    { positions, indices: new Uint32Array(indicesList) },
    { mode: 'hints', hints },
  );

  return computeCreaseNormals(
    { positions, uvs, tags, indices: oriented.indices },
    {
      creaseDeg: options.creaseDeg ?? 38,
      weightMode: 'area',
      useWasm: options.useWasm ?? true,
    },
  );
}

export type { BezierPoint2D };

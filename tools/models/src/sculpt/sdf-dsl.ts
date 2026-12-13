// Declarative Volumetric SDF DSL, postfix bytecode compiler, and TS reference grid evaluator
// matching `eval_sdf_grid_simd` in tools/models/src/sculpt/wasm/sdf-nets-kernel.wat.
import type { SdfNode, Vec3 } from './types.ts';

export const SDF_OP = {
  SPHERE: 1,
  BOX: 2,
  CAPSULE: 3,
  TORUS: 4,
  ELLIPSOID: 5,
  CYLINDER: 6,
  UNION: 10,
  SUBTRACT: 11,
  INTERSECT: 12,
  SMIN: 13,
  SMAX: 14,
  SSUB: 15,
  PUSH_AFFINE: 20,
  POP_COORD: 21,
  SCALE_DIST: 22,
  PUSH_WARP: 23,
} as const;

export interface CompiledSdfBytecode {
  readonly opCount: number;
  readonly ops: Int32Array;
  readonly params: Float32Array;
}

function catmullRom1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/** Compiles declarative `SdfNode` AST into postfix bytecode for WASM `v128` or TS evaluation. */
export function compileSdfBytecode(root: SdfNode): CompiledSdfBytecode {
  const opsList: number[] = [];
  const paramsList: number[] = [];

  const pushOp = (opcode: number, floats: readonly number[], aux0 = 0, aux1 = 0): void => {
    const pByteOff = paramsList.length * 4;
    for (let i = 0; i < floats.length; i++) {
      paramsList.push(floats[i] ?? 0);
    }
    while (paramsList.length % 4 !== 0) paramsList.push(0);
    opsList.push(opcode, pByteOff, aux0, aux1);
  };

  const emitCapsule = (a: Vec3, b: Vec3, r0: number, r1: number): void => {
    const bax = b[0] - a[0];
    const bay = b[1] - a[1];
    const baz = b[2] - a[2];
    const dot = bax * bax + bay * bay + baz * baz;
    const invDot = dot > 1e-10 ? 1 / dot : 0;
    pushOp(SDF_OP.CAPSULE, [a[0], a[1], a[2], r0, bax, bay, baz, invDot, r1 - r0, 0, 0, 0]);
  };

  const emitNode = (node: SdfNode): void => {
    switch (node.kind) {
      case 'sphere': {
        const [cx, cy, cz] = node.center ?? [0, 0, 0];
        pushOp(SDF_OP.SPHERE, [cx, cy, cz, node.radius]);
        break;
      }
      case 'box': {
        const [cx, cy, cz] = node.center ?? [0, 0, 0];
        const roundR = Math.max(0, node.round ?? 0);
        const rx = Math.max(1e-5, node.halfExtents[0] - roundR);
        const ry = Math.max(1e-5, node.halfExtents[1] - roundR);
        const rz = Math.max(1e-5, node.halfExtents[2] - roundR);
        pushOp(SDF_OP.BOX, [cx, cy, cz, roundR, rx, ry, rz, 0]);
        break;
      }
      case 'capsule': {
        emitCapsule(node.a, node.b, node.radiusA, node.radiusB ?? node.radiusA);
        break;
      }
      case 'torus': {
        const [cx, cy, cz] = node.center ?? [0, 0, 0];
        pushOp(SDF_OP.TORUS, [cx, cy, cz, node.majorRadius, node.minorRadius, 0, 0, 0]);
        break;
      }
      case 'ellipsoid': {
        const [cx, cy, cz] = node.center ?? [0, 0, 0];
        const invX = 1 / Math.max(1e-4, node.radii[0]);
        const invY = 1 / Math.max(1e-4, node.radii[1]);
        const invZ = 1 / Math.max(1e-4, node.radii[2]);
        pushOp(SDF_OP.ELLIPSOID, [
          cx,
          cy,
          cz,
          invX,
          invY,
          invZ,
          invX * invX,
          invY * invY,
          invZ * invZ,
          0,
          0,
          0,
        ]);
        break;
      }
      case 'cylinder': {
        const [cx, cy, cz] = node.center ?? [0, 0, 0];
        const roundR = Math.max(0, node.round ?? 0);
        const r = Math.max(1e-5, node.radius - roundR);
        const hh = Math.max(1e-5, node.halfHeight - roundR);
        pushOp(SDF_OP.CYLINDER, [cx, cy, cz, r, hh, roundR, 0, 0]);
        break;
      }
      case 'union': {
        emitNode(node.a);
        emitNode(node.b);
        pushOp(SDF_OP.UNION, []);
        break;
      }
      case 'subtract': {
        emitNode(node.a);
        emitNode(node.b);
        pushOp(SDF_OP.SUBTRACT, []);
        break;
      }
      case 'intersect': {
        emitNode(node.a);
        emitNode(node.b);
        pushOp(SDF_OP.INTERSECT, []);
        break;
      }
      case 'smoothUnion': {
        emitNode(node.a);
        emitNode(node.b);
        pushOp(SDF_OP.SMIN, [Math.max(1e-5, node.k)]);
        break;
      }
      case 'smoothSubtract': {
        emitNode(node.a);
        emitNode(node.b);
        pushOp(SDF_OP.SSUB, [Math.max(1e-5, node.k)]);
        break;
      }
      case 'smoothIntersect': {
        emitNode(node.a);
        emitNode(node.b);
        pushOp(SDF_OP.SMAX, [Math.max(1e-5, node.k)]);
        break;
      }
      case 'translate': {
        const [tx, ty, tz] = node.offset;
        pushOp(SDF_OP.PUSH_AFFINE, [1, 0, 0, -tx, 0, 1, 0, -ty, 0, 0, 1, -tz]);
        emitNode(node.child);
        pushOp(SDF_OP.POP_COORD, []);
        break;
      }
      case 'scale': {
        const s = Math.max(1e-5, node.factor);
        const inv = 1 / s;
        pushOp(SDF_OP.PUSH_AFFINE, [inv, 0, 0, 0, 0, inv, 0, 0, 0, 0, inv, 0]);
        emitNode(node.child);
        pushOp(SDF_OP.POP_COORD, []);
        pushOp(SDF_OP.SCALE_DIST, [s]);
        break;
      }
      case 'rotateEuler': {
        const [rx, ry, rz] = node.eulerRad;
        const cx = Math.cos(rx);
        const sx = Math.sin(rx);
        const cy = Math.cos(ry);
        const sy = Math.sin(ry);
        const cz = Math.cos(rz);
        const sz = Math.sin(rz);
        // Inverse = R^T for R = Rz * Ry * Rx
        const m00 = cy * cz;
        const m01 = cy * sz;
        const m02 = -sy;
        const m10 = sx * sy * cz - cx * sz;
        const m11 = sx * sy * sz + cx * cz;
        const m12 = sx * cy;
        const m20 = cx * sy * cz + sx * sz;
        const m21 = cx * sy * sz - sx * cz;
        const m22 = cx * cy;
        pushOp(SDF_OP.PUSH_AFFINE, [m00, m01, m02, 0, m10, m11, m12, 0, m20, m21, m22, 0]);
        emitNode(node.child);
        pushOp(SDF_OP.POP_COORD, []);
        break;
      }
      case 'twistY': {
        pushOp(SDF_OP.PUSH_WARP, [node.rate], 0);
        emitNode(node.child);
        pushOp(SDF_OP.POP_COORD, []);
        break;
      }
      case 'bendX': {
        pushOp(SDF_OP.PUSH_WARP, [node.rate], 1);
        emitNode(node.child);
        pushOp(SDF_OP.POP_COORD, []);
        break;
      }
      case 'catmullRomChain': {
        const pts = node.points;
        if (pts.length < 2) {
          pushOp(SDF_OP.SPHERE, [0, 0, 0, node.radiusStart]);
          break;
        }
        const total = Math.max(2, Math.floor(node.samples ?? 16));
        const r0 = node.radiusStart;
        const r1 = node.radiusEnd ?? r0;
        const smoothK = Math.max(1e-5, node.smoothK ?? 0.04);
        const sampled: { p: Vec3; r: number }[] = [];
        for (let i = 0; i <= total; i++) {
          const u = i / total;
          const segF = u * (pts.length - 1);
          const idx = Math.min(pts.length - 2, Math.floor(segF));
          const lt = segF - idx;
          const p0 = pts[Math.max(0, idx - 1)] as Vec3;
          const p1 = pts[idx] as Vec3;
          const p2 = pts[Math.min(pts.length - 1, idx + 1)] as Vec3;
          const p3 = pts[Math.min(pts.length - 1, idx + 2)] as Vec3;
          sampled.push({
            p: [
              catmullRom1D(p0[0], p1[0], p2[0], p3[0], lt),
              catmullRom1D(p0[1], p1[1], p2[1], p3[1], lt),
              catmullRom1D(p0[2], p1[2], p2[2], p3[2], lt),
            ],
            r: r0 + (r1 - r0) * u,
          });
        }
        for (let i = 0; i < sampled.length - 1; i++) {
          const a = sampled[i];
          const b = sampled[i + 1];
          if (!a || !b) continue;
          emitCapsule(a.p, b.p, a.r, b.r);
          if (i > 0) pushOp(SDF_OP.SMIN, [smoothK]);
        }
        break;
      }
      case 'bezierLathe': {
        const [cx, cy, cz] = node.center ?? [0, 0, 0];
        const smoothK = Math.max(1e-5, node.smoothK ?? 0.02);
        let segCount = 0;
        for (const seg of node.segments) {
          const steps = Math.max(2, Math.floor(seg.steps ?? 6));
          for (let i = 0; i < steps; i++) {
            const t0 = i / steps;
            const t1 = (i + 1) / steps;
            const evalPt = (t: number): readonly [number, number] => {
              const u = 1 - t;
              const b0 = u * u * u;
              const b1 = 3 * u * u * t;
              const b2 = 3 * u * t * t;
              const b3 = t * t * t;
              return [
                Math.max(1e-4, b0 * seg.p0.r + b1 * seg.p1.r + b2 * seg.p2.r + b3 * seg.p3.r),
                b0 * seg.p0.y + b1 * seg.p1.y + b2 * seg.p2.y + b3 * seg.p3.y,
              ];
            };
            const [rA, yA] = evalPt(t0);
            const [rB, yB] = evalPt(t1);
            emitCapsule([cx, cy + yA, cz], [cx, cy + yB, cz], rA, rB);
            if (segCount > 0) pushOp(SDF_OP.SMIN, [smoothK]);
            segCount++;
          }
        }
        if (segCount === 0) pushOp(SDF_OP.SPHERE, [cx, cy, cz, 0.1]);
        break;
      }
    }
  };

  emitNode(root);
  return {
    opCount: (opsList.length / 4) | 0,
    ops: new Int32Array(opsList),
    params: new Float32Array(paramsList),
  };
}

/** Pure TypeScript SDF grid evaluator matching `eval_sdf_grid_simd` voxel-for-voxel. */
export function evalSdfGridTs(
  compiled: CompiledSdfBytecode,
  nx: number,
  ny: number,
  nz: number,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
): Float32Array {
  const out = new Float32Array(nx * ny * nz);
  const { opCount, ops, params } = compiled;
  const valStack = new Float32Array(64);
  const coordStack = new Float32Array(64 * 3);

  for (let iz = 0; iz < nz; iz++) {
    const wz = oz + iz * dz;
    for (let iy = 0; iy < ny; iy++) {
      const wy = oy + iy * dy;
      const rowBase = (iz * ny + iy) * nx;
      for (let ix = 0; ix < nx; ix++) {
        let vx = ox + ix * dx;
        let vy = wy;
        let vz = wz;
        let vTop = 0;
        let cTop = 0;

        for (let i = 0; i < opCount; i++) {
          const opOff = i * 4;
          const op = ops[opOff] ?? 0;
          const pIdx = (ops[opOff + 1] ?? 0) >>> 2;
          const aux0 = ops[opOff + 2] ?? 0;

          if (op === SDF_OP.SPHERE) {
            const qx = vx - (params[pIdx] ?? 0);
            const qy = vy - (params[pIdx + 1] ?? 0);
            const qz = vz - (params[pIdx + 2] ?? 0);
            valStack[vTop++] = Math.hypot(qx, qy, qz) - (params[pIdx + 3] ?? 0);
          } else if (op === SDF_OP.BOX) {
            const qx = Math.abs(vx - (params[pIdx] ?? 0)) - (params[pIdx + 4] ?? 0);
            const qy = Math.abs(vy - (params[pIdx + 1] ?? 0)) - (params[pIdx + 5] ?? 0);
            const qz = Math.abs(vz - (params[pIdx + 2] ?? 0)) - (params[pIdx + 6] ?? 0);
            valStack[vTop++] =
              Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) +
              Math.min(Math.max(qx, qy, qz), 0) -
              (params[pIdx + 3] ?? 0);
          } else if (op === SDF_OP.CAPSULE) {
            const qx = vx - (params[pIdx] ?? 0);
            const qy = vy - (params[pIdx + 1] ?? 0);
            const qz = vz - (params[pIdx + 2] ?? 0);
            const bax = params[pIdx + 4] ?? 0;
            const bay = params[pIdx + 5] ?? 0;
            const baz = params[pIdx + 6] ?? 0;
            const h = Math.min(
              1,
              Math.max(0, (qx * bax + qy * bay + qz * baz) * (params[pIdx + 7] ?? 0)),
            );
            const dxC = qx - bax * h;
            const dyC = qy - bay * h;
            const dzC = qz - baz * h;
            valStack[vTop++] =
              Math.hypot(dxC, dyC, dzC) - ((params[pIdx + 3] ?? 0) + (params[pIdx + 8] ?? 0) * h);
          } else if (op === SDF_OP.TORUS) {
            const qx = vx - (params[pIdx] ?? 0);
            const qy = vy - (params[pIdx + 1] ?? 0);
            const qz = vz - (params[pIdx + 2] ?? 0);
            const ring = Math.hypot(qx, qz) - (params[pIdx + 3] ?? 0);
            valStack[vTop++] = Math.hypot(ring, qy) - (params[pIdx + 4] ?? 0);
          } else if (op === SDF_OP.ELLIPSOID) {
            const qx = vx - (params[pIdx] ?? 0);
            const qy = vy - (params[pIdx + 1] ?? 0);
            const qz = vz - (params[pIdx + 2] ?? 0);
            const k0 = Math.hypot(
              qx * (params[pIdx + 3] ?? 1),
              qy * (params[pIdx + 4] ?? 1),
              qz * (params[pIdx + 5] ?? 1),
            );
            const k1 = Math.max(
              1e-6,
              Math.hypot(
                qx * (params[pIdx + 6] ?? 1),
                qy * (params[pIdx + 7] ?? 1),
                qz * (params[pIdx + 8] ?? 1),
              ),
            );
            valStack[vTop++] = (k0 * (k0 - 1)) / k1;
          } else if (op === SDF_OP.CYLINDER) {
            const qx = vx - (params[pIdx] ?? 0);
            const qy = Math.abs(vy - (params[pIdx + 1] ?? 0)) - (params[pIdx + 4] ?? 0);
            const qz = vz - (params[pIdx + 2] ?? 0);
            const dXZ = Math.hypot(qx, qz) - (params[pIdx + 3] ?? 0);
            valStack[vTop++] =
              Math.hypot(Math.max(dXZ, 0), Math.max(qy, 0)) +
              Math.min(Math.max(dXZ, qy), 0) -
              (params[pIdx + 5] ?? 0);
          } else if (op >= SDF_OP.UNION && op <= SDF_OP.SSUB) {
            vTop--;
            const b = valStack[vTop] ?? 0;
            const a = valStack[vTop - 1] ?? 0;
            if (op === SDF_OP.UNION) {
              valStack[vTop - 1] = Math.min(a, b);
            } else if (op === SDF_OP.SUBTRACT) {
              valStack[vTop - 1] = Math.max(a, -b);
            } else if (op === SDF_OP.INTERSECT) {
              valStack[vTop - 1] = Math.max(a, b);
            } else {
              const k = params[pIdx] ?? 1e-4;
              const bb = op === SDF_OP.SSUB ? -b : b;
              const h = Math.max(k - Math.abs(a - bb), 0) / k;
              valStack[vTop - 1] =
                op === SDF_OP.SMIN
                  ? Math.min(a, bb) - h * h * k * 0.25
                  : Math.max(a, bb) + h * h * k * 0.25;
            }
          } else if (op === SDF_OP.PUSH_AFFINE) {
            const cb = cTop * 3;
            coordStack[cb] = vx;
            coordStack[cb + 1] = vy;
            coordStack[cb + 2] = vz;
            cTop++;
            const nxV =
              vx * (params[pIdx] ?? 1) +
              vy * (params[pIdx + 1] ?? 0) +
              vz * (params[pIdx + 2] ?? 0) +
              (params[pIdx + 3] ?? 0);
            const nyV =
              vx * (params[pIdx + 4] ?? 0) +
              vy * (params[pIdx + 5] ?? 1) +
              vz * (params[pIdx + 6] ?? 0) +
              (params[pIdx + 7] ?? 0);
            const nzV =
              vx * (params[pIdx + 8] ?? 0) +
              vy * (params[pIdx + 9] ?? 0) +
              vz * (params[pIdx + 10] ?? 1) +
              (params[pIdx + 11] ?? 0);
            vx = nxV;
            vy = nyV;
            vz = nzV;
          } else if (op === SDF_OP.POP_COORD) {
            cTop--;
            const cb = cTop * 3;
            vx = coordStack[cb] ?? 0;
            vy = coordStack[cb + 1] ?? 0;
            vz = coordStack[cb + 2] ?? 0;
          } else if (op === SDF_OP.SCALE_DIST) {
            valStack[vTop - 1] = (valStack[vTop - 1] ?? 0) * (params[pIdx] ?? 1);
          } else if (op === SDF_OP.PUSH_WARP) {
            const cb = cTop * 3;
            coordStack[cb] = vx;
            coordStack[cb + 1] = vy;
            coordStack[cb + 2] = vz;
            cTop++;
            const rate = params[pIdx] ?? 0;
            if (aux0 === 0) {
              const ang = vy * rate;
              const ca = Math.cos(ang);
              const sa = Math.sin(ang);
              const nxx = ca * vx - sa * vz;
              vz = sa * vx + ca * vz;
              vx = nxx;
            } else {
              const ang = vx * rate;
              const ca = Math.cos(ang);
              const sa = Math.sin(ang);
              const nxx = ca * vx - sa * vy;
              vy = sa * vx + ca * vy;
              vx = nxx;
            }
          }
        }
        out[rowBase + ix] = valStack[0] ?? 0;
      }
    }
  }
  return out;
}

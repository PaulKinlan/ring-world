// 3D surface ray-triangle picking & Feedback Pin annotation store for `/wb/sculpt/` (#5860).
import type { DecodedModel, ModelLodRange, SourceMesh } from '@arcward/core';
import type { TurnaroundViewId } from './camera.ts';

interface SurfaceHit {
  readonly point: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly triangleIndex: number;
  readonly distance: number;
}

export interface FeedbackPin {
  readonly id: number;
  readonly position: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly note: string;
  readonly viewPreset: TurnaroundViewId;
  readonly createdAt: string;
}

interface AnnotationsExportDoc {
  readonly v: 1;
  readonly modelId: string;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly pins: readonly FeedbackPin[];
}

/**
 * Exact Möller–Trumbore ray-triangle surface intersection across active LOD triangles.
 * Returns the closest hit with positive ray distance `t > 1e-4`, or `null` on miss.
 */
export function pickMeshSurface(
  mesh: Pick<DecodedModel | SourceMesh, 'positions' | 'indices'>,
  origin: readonly [number, number, number],
  dir: readonly [number, number, number],
  lodRange?: ModelLodRange,
): SurfaceHit | null {
  const pos = mesh.positions;
  const idx = mesh.indices;
  const start = lodRange?.firstIndex ?? 0;
  const end = Math.min(idx.length, start + (lodRange?.indexCount ?? idx.length));
  const eps = 1e-6;

  let bestDist = Number.POSITIVE_INFINITY;
  let bestTri = -1;
  let bestNx = 0;
  let bestNy = 1;
  let bestNz = 0;

  const ox = origin[0];
  const oy = origin[1];
  const oz = origin[2];
  const dx = dir[0];
  const dy = dir[1];
  const dz = dir[2];

  for (let i = start; i + 2 < end; i += 3) {
    const i0 = idx[i] ?? 0;
    const i1 = idx[i + 1] ?? 0;
    const i2 = idx[i + 2] ?? 0;

    const ax = pos[i0 * 3] ?? 0;
    const ay = pos[i0 * 3 + 1] ?? 0;
    const az = pos[i0 * 3 + 2] ?? 0;
    const bx = pos[i1 * 3] ?? 0;
    const by = pos[i1 * 3 + 1] ?? 0;
    const bz = pos[i1 * 3 + 2] ?? 0;
    const cx = pos[i2 * 3] ?? 0;
    const cy = pos[i2 * 3 + 1] ?? 0;
    const cz = pos[i2 * 3 + 2] ?? 0;

    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;

    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < eps) continue;

    const invDet = 1 / det;
    const tx = ox - ax;
    const ty = oy - ay;
    const tz = oz - az;
    const u = (tx * px + ty * py + tz * pz) * invDet;
    if (u < 0 || u > 1) continue;

    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * invDet;
    if (v < 0 || u + v > 1) continue;

    const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
    if (t > 1e-4 && t < bestDist) {
      bestDist = t;
      bestTri = Math.floor((i - start) / 3);
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const nl = Math.hypot(nx, ny, nz) || 1;
      bestNx = nx / nl;
      bestNy = ny / nl;
      bestNz = nz / nl;
    }
  }

  if (bestTri < 0) return null;
  return {
    point: [ox + dx * bestDist, oy + dy * bestDist, oz + dz * bestDist],
    normal: [bestNx, bestNy, bestNz],
    triangleIndex: bestTri,
    distance: bestDist,
  };
}

export function createFeedbackPin(
  existingPins: readonly FeedbackPin[],
  hit: SurfaceHit,
  note: string,
  viewPreset: TurnaroundViewId,
): FeedbackPin {
  const nextId = existingPins.reduce((m, p) => Math.max(m, p.id), 0) + 1;
  return {
    id: nextId,
    position: hit.point,
    normal: hit.normal,
    note: note.trim() || `Review pin #${nextId}`,
    viewPreset,
    createdAt: new Date().toISOString(),
  };
}

export function exportAnnotationsJson(
  modelId: string,
  vertexCount: number,
  triangleCount: number,
  pins: readonly FeedbackPin[],
): string {
  const doc: AnnotationsExportDoc = {
    v: 1,
    modelId,
    vertexCount,
    triangleCount,
    pins,
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export function parseAnnotationsJson(raw: string): AnnotationsExportDoc {
  const doc = JSON.parse(raw) as Partial<AnnotationsExportDoc>;
  if (doc?.v !== 1 || !Array.isArray(doc.pins)) {
    throw new Error('Invalid annotations JSON (expected v: 1)');
  }
  return {
    v: 1,
    modelId: String(doc.modelId ?? ''),
    vertexCount: Number(doc.vertexCount ?? 0),
    triangleCount: Number(doc.triangleCount ?? 0),
    pins: doc.pins,
  };
}

// Declarative Volumetric SDF AST builder helpers for tools/models/src/sculpt/.
import type { BezierLatheSegment, SdfNode, Vec3 } from './types.ts';

export const sdfSphere = (radius: number, center?: Vec3): SdfNode => ({
  kind: 'sphere',
  center,
  radius,
});

export const sdfBox = (halfExtents: Vec3, center?: Vec3): SdfNode => ({
  kind: 'box',
  center,
  halfExtents,
  round: 0,
});

export const sdfRoundBox = (halfExtents: Vec3, round: number, center?: Vec3): SdfNode => ({
  kind: 'box',
  center,
  halfExtents,
  round,
});

export const sdfCapsule = (a: Vec3, b: Vec3, radiusA: number, radiusB = radiusA): SdfNode => ({
  kind: 'capsule',
  a,
  b,
  radiusA,
  radiusB,
});

export const sdfTorus = (majorRadius: number, minorRadius: number, center?: Vec3): SdfNode => ({
  kind: 'torus',
  center,
  majorRadius,
  minorRadius,
});

export const sdfEllipsoid = (radii: Vec3, center?: Vec3): SdfNode => ({
  kind: 'ellipsoid',
  center,
  radii,
});

export const sdfCylinder = (
  radius: number,
  halfHeight: number,
  round = 0,
  center?: Vec3,
): SdfNode => ({
  kind: 'cylinder',
  center,
  radius,
  halfHeight,
  round,
});

export const sdfUnion = (a: SdfNode, b: SdfNode): SdfNode => ({ kind: 'union', a, b });
export const sdfSubtract = (a: SdfNode, b: SdfNode): SdfNode => ({ kind: 'subtract', a, b });
export const sdfIntersect = (a: SdfNode, b: SdfNode): SdfNode => ({ kind: 'intersect', a, b });

export const sdfSmoothUnion = (a: SdfNode, b: SdfNode, k: number): SdfNode => ({
  kind: 'smoothUnion',
  a,
  b,
  k,
});

export const sdfSmoothSubtract = (a: SdfNode, b: SdfNode, k: number): SdfNode => ({
  kind: 'smoothSubtract',
  a,
  b,
  k,
});

export const sdfSmoothIntersect = (a: SdfNode, b: SdfNode, k: number): SdfNode => ({
  kind: 'smoothIntersect',
  a,
  b,
  k,
});

export const sdfTranslate = (child: SdfNode, offset: Vec3): SdfNode => ({
  kind: 'translate',
  child,
  offset,
});

export const sdfScale = (child: SdfNode, factor: number): SdfNode => ({
  kind: 'scale',
  child,
  factor,
});

export const sdfRotateEuler = (child: SdfNode, eulerRad: Vec3): SdfNode => ({
  kind: 'rotateEuler',
  child,
  eulerRad,
});

export const sdfTwistY = (child: SdfNode, rate: number): SdfNode => ({
  kind: 'twistY',
  child,
  rate,
});

export const sdfBendX = (child: SdfNode, rate: number): SdfNode => ({
  kind: 'bendX',
  child,
  rate,
});

export const sdfCatmullRomChain = (
  points: readonly Vec3[],
  radiusStart: number,
  radiusEnd = radiusStart,
  samples = 16,
  smoothK = 0.04,
): SdfNode => ({
  kind: 'catmullRomChain',
  points,
  radiusStart,
  radiusEnd,
  samples,
  smoothK,
});

export const sdfBezierLathe = (
  segments: readonly BezierLatheSegment[],
  center?: Vec3,
  smoothK = 0.02,
): SdfNode => ({
  kind: 'bezierLathe',
  segments,
  center,
  smoothK,
});

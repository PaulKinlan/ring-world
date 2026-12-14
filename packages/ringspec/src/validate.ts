// Checks a built spec against its class data and the physics of 01 and 02. Used by tests;
// not part of the public API.

import { ringClasses, starClasses } from '@arcward/content';
import { CIRC_QUANTUM_M, CYLINDER_CIRC_QUANTUM_M, type RingSpec } from '@arcward/core';
import { datan2, dcos, dsin } from '@arcward/detmath';
import {
  AU_M,
  CYLINDER_RADIUS_RANGE_M,
  CYLINDER_WIDTH_RANGE_M,
  G0,
  MAX_CYLINDER_BANDS,
  RIM_WALL_SCALE_HEIGHTS,
  SCALE_HEIGHT_1G_M,
  SUN_RADIUS_M,
  TWO_PI,
} from './constants.ts';
import type { Range } from './draw.ts';

const CONDITIONS = new Set(['pristine', 'weathered', 'failing', 'wrecked']);
/** Relative slack for values recomputed from a rounded circumference. */
const SLACK = 1e-12;

function within(v: number, r: Range, slack = SLACK): boolean {
  return v >= r[0] * (1 - slack) && v <= r[1] * (1 + slack);
}

function rel(a: number, b: number): number {
  if (b === 0) return a === 0 ? 0 : Number.POSITIVE_INFINITY;
  return Math.abs(a - b) / Math.abs(b);
}

function allFinite(v: unknown, path: string, out: string[], seen = new WeakSet<object>()): void {
  if (typeof v === 'number' && !Number.isFinite(v)) out.push(`${path} is not finite`);
  else if (typeof v === 'object' && v !== null) {
    if (seen.has(v)) {
      out.push(`${path} has cyclic reference`);
      return;
    }
    seen.add(v);
    try {
      for (const [k, x] of Object.entries(v)) allFinite(x, `${path}.${k}`, out, seen);
    } finally {
      seen.delete(v);
    }
  }
}

const MAX_GENERATOR_ID_LENGTH = 64;

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isValidRgb(v: unknown): v is readonly [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    typeof v[0] === 'number' &&
    Number.isFinite(v[0]) &&
    v[0] >= 0 &&
    typeof v[1] === 'number' &&
    Number.isFinite(v[1]) &&
    v[1] >= 0 &&
    typeof v[2] === 'number' &&
    Number.isFinite(v[2]) &&
    v[2] >= 0
  );
}

/** Every rule a spec must keep. Empty when valid. */
export function specProblems(s: RingSpec): string[] {
  if (!isPlainRecord(s)) return ['spec must be an object'];
  const p: string[] = [];
  allFinite(s, 'spec', p);
  const hasStar = isPlainRecord(s.star);
  const hasLight = isPlainRecord(s.light);
  const hasAtmosphere = isPlainRecord(s.atmosphere);
  if (!hasStar) p.push('missing star');
  if (!hasLight) p.push('missing light');
  if (!hasAtmosphere) p.push('missing atmosphere');
  if (!hasStar || !hasLight || !hasAtmosphere) return p;
  const rc = ringClasses.find((c) => c.id === s.ringClass);
  const sc = starClasses.find((c) => c.id === s.star.starClass);
  if (!rc) return [...p, `no ring class ${s.ringClass}`];
  if (!sc) return [...p, `no star class ${s.star.starClass}`];

  if (s.ends !== undefined && s.ends !== 'rim' && s.ends !== 'caps') {
    p.push(`invalid ends ${String(s.ends)}`);
  }
  if (s.terrainVersion !== undefined && s.terrainVersion !== 1 && s.terrainVersion !== 2) {
    p.push(`invalid terrainVersion ${String(s.terrainVersion)}`);
  }
  if (s.bands !== undefined) {
    if (
      !Number.isInteger(s.bands) ||
      s.bands < 1 ||
      (s.bands > 1 && (s.bands % 2 !== 0 || s.bands > MAX_CYLINDER_BANDS))
    ) {
      p.push(`invalid bands ${s.bands}`);
    }
  }
  if (
    s.generator !== undefined &&
    (typeof s.generator !== 'string' ||
      s.generator.trim() === '' ||
      s.generator.length > MAX_GENERATOR_ID_LENGTH ||
      hasControlChars(s.generator))
  ) {
    p.push('invalid generator');
  }

  const isCylinder = s.ends === 'caps';
  const quantumM = isCylinder ? CYLINDER_CIRC_QUANTUM_M : CIRC_QUANTUM_M;
  const n = s.circumferenceM / quantumM;
  if (!Number.isInteger(n) || n < 1) p.push(`circumference ${s.circumferenceM} not quantised`);
  if (rel(s.radiusM, s.circumferenceM / TWO_PI) > 1e-15) p.push('radius != C / 2π');
  const radiusRange = isCylinder ? CYLINDER_RADIUS_RANGE_M : rc.radiusM;
  const widthRange = isCylinder ? CYLINDER_WIDTH_RANGE_M : rc.widthM;
  if (!within(s.radiusM, radiusRange)) p.push(`radius ${s.radiusM} outside class`);
  if (!within(s.widthM, widthRange)) p.push(`width ${s.widthM} outside class`);
  if (!within(s.gravityG, rc.gravityG)) p.push(`gravity ${s.gravityG} outside class`);
  const v = Math.sqrt(s.gravityG * G0 * s.radiusM);
  if (rel(s.spinMps, v) > 1e-9) p.push('spin != sqrt(g r)');
  if (rel(s.rotationS, (TWO_PI * s.radiusM) / v) > 1e-9) p.push('rotation != 2πr / v');
  if (isCylinder) {
    if (rel(s.rimWallHeightM, s.radiusM) > 1e-9) p.push('cylinder end-cap height != radius');
  } else {
    if (!within(s.rimWallHeightM, rc.rimWallHeightM)) p.push('rim wall outside class');
    if (s.rimWallHeightM < (RIM_WALL_SCALE_HEIGHTS * SCALE_HEIGHT_1G_M) / s.gravityG) {
      p.push('rim wall too low to hold the air');
    }
  }

  if (!within(s.star.luminositySun, sc.luminositySun)) p.push('luminosity outside star class');
  const dist = rc.starInside ? s.radiusM : Math.sqrt(s.star.luminositySun) * AU_M;
  if (rel(s.star.angularRadiusRad, (sc.radiusSun * SUN_RADIUS_M) / dist) > 1e-9) {
    p.push('star angular radius inconsistent');
  }

  const opt = rc.light.find((l) => l.kind === s.light.kind);
  if (!opt) p.push(`light ${s.light.kind} not offered by class`);
  if (s.light.kind === 'squares') {
    if (!rc.starInside) p.push('squares without the star inside');
    const pl = s.light.plates;
    if (!pl || typeof pl !== 'object' || Array.isArray(pl)) {
      p.push('missing plates');
    } else {
      if (!Number.isInteger(pl.count)) p.push('plate count not whole');
      if (opt?.plateCount && !within(pl.count, opt.plateCount, 0)) p.push('plate count outside');
      if (opt?.dayLengthS && !within(pl.periodS / pl.count, opt.dayLengthS, 1e-12)) {
        p.push('squares day outside');
      }
      if (pl.angularLength * pl.count >= TWO_PI) p.push('plates cover the whole sky');
      if (pl.plateRadiusM <= 0 || pl.plateRadiusM >= s.radiusM) p.push('plate ring radius');
      const starR = sc.radiusSun * SUN_RADIUS_M;
      if (pl.plateRadiusM <= starR) p.push('plates inside the star');
      // Exact geometry: seen from the ring under a plate's centre, the plate's edge must lie
      // outside the star's limb, or that night is never a full eclipse.
      const half = pl.angularLength / 2;
      const edge = datan2(pl.plateRadiusM * dsin(half), s.radiusM - pl.plateRadiusM * dcos(half));
      const sinA = starR / s.radiusM;
      if (!(sinA >= 0 && sinA < 1)) {
        p.push('star wider than the ring');
      } else if (edge < datan2(sinA, Math.sqrt(1 - sinA * sinA))) {
        p.push('plates too narrow to hide the star');
      }
    }
  } else if (s.light.kind === 'orbital') {
    if (rc.starInside) p.push('orbital with the star inside');
    if (!s.light.orbit || typeof s.light.orbit !== 'object' || Array.isArray(s.light.orbit)) {
      p.push('missing orbit');
    } else {
      if (s.light.orbit.dayLengthS !== s.rotationS) p.push('orbital day != rotation');
      if (opt?.tiltRad && !within(s.light.orbit.tiltRad, opt.tiltRad, 0)) p.push('tilt outside');
    }
  } else if (s.light.kind === 'artificial') {
    const a = s.light.artificial;
    if (!a || typeof a !== 'object' || Array.isArray(a)) {
      p.push('missing artificial light');
    } else {
      if (opt?.dayLengthS && !within(a.dayLengthS, opt.dayLengthS)) p.push('artificial day');
      if (!opt?.artificialKinds?.includes(a.kind)) p.push('artificial kind not offered');
      if (a.condition < 0 || a.condition > 1) p.push('artificial condition');
    }
  }

  if (s.oceanFraction < 0 || s.oceanFraction > 1) p.push('ocean fraction');
  if (!CONDITIONS.has(s.condition)) p.push('condition');
  if (s.atmosphere.density <= 0) p.push('atmosphere density');
  const starRgb: unknown = s.star.colorRGB;
  if (!isValidRgb(starRgb)) {
    p.push('missing star colorRGB');
  }
  const tint: unknown = s.atmosphere.tintRGB;
  if (!isValidRgb(tint)) {
    p.push('missing atmosphere tintRGB');
  } else if (Math.max(...tint) !== 1) {
    p.push('tint not normalised');
  }
  return p;
}

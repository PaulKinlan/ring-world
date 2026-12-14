// 3D ring-coordinate photo framing, terrain occlusion raymarch, and candidate selection (#5987).
import { deltaPosS, type RingPos, TILE_BASE_M } from '@arcward/core';
import type { FaunaBehaviorState } from '@arcward/sim';
import {
  DEFAULT_SPECIES_PHOTO_FOV_DEG,
  DEFAULT_SPECIES_PHOTO_RANGE_M,
  type NaturalistSpeciesProfile,
} from './species-catalog.ts';

export interface PhotoFramingCameraInput {
  readonly ringKey: string;
  readonly pos: Readonly<RingPos>;
  readonly look: { readonly yaw: number; readonly pitch: number };
  readonly circumferenceM: number;
  readonly fovDeg?: number;
  readonly aspect?: number;
  readonly maxRangeM?: number;
  readonly submerged?: boolean;
  readonly sampleGroundH?: (ts0: number, s: number, u: number) => number | undefined;
}

export interface PhotoFramingSubjectInput {
  readonly ringKey: string;
  readonly speciesKey: string;
  readonly speciesId: number;
  readonly pos: Readonly<RingPos>;
  readonly bodyLengthM?: number;
  readonly shoulderHeightM?: number;
  readonly behavior?: FaunaBehaviorState | null;
  readonly occluded?: boolean;
  readonly submerged?: boolean;
}

export type PhotoVisibilityReason =
  | 'framed'
  | 'wrong-ring'
  | 'invalid'
  | 'too-close'
  | 'out-of-range'
  | 'behind-camera'
  | 'off-camera'
  | 'occluded';

export interface PhotoVisibilityResult {
  readonly visible: boolean;
  readonly reason: PhotoVisibilityReason;
  readonly distanceM: number;
  readonly offsetDeg: number;
  readonly verticalOffsetDeg: number;
  readonly angularRadiusDeg: number;
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

export function resolveSpeciesProfileRef(
  profiles: readonly NaturalistSpeciesProfile[],
  ref: { speciesId?: number | null; speciesKey?: string | null; speciesName?: string | null },
): NaturalistSpeciesProfile | null {
  if (typeof ref.speciesKey === 'string' && ref.speciesKey.trim()) {
    const key = ref.speciesKey.trim().toLowerCase();
    const hit = profiles.find((p) => p.speciesKey.toLowerCase() === key);
    if (hit) return hit;
  }
  if (typeof ref.speciesId === 'number' && Number.isInteger(ref.speciesId)) {
    const hit = profiles.find((p) => p.speciesId === ref.speciesId);
    if (hit) return hit;
  }
  if (typeof ref.speciesName === 'string' && ref.speciesName.trim()) {
    const nm = ref.speciesName.trim().toLowerCase();
    const hit = profiles.find((p) => p.name.toLowerCase() === nm);
    if (hit) return hit;
  }
  return null;
}

/**
 * Verifies in 3D ring coordinates whether a camera frame captures an unoccluded subject.
 * Matches `packages/sim/src/field-notes/facts.ts` axes (`0 = +s`, `+pi/2 = +u`).
 */
export function evaluateSpeciesPhotoVisibility(
  camera: PhotoFramingCameraInput,
  subject: PhotoFramingSubjectInput,
): PhotoVisibilityResult {
  const miss = (reason: PhotoVisibilityReason, distanceM = 0): PhotoVisibilityResult => ({
    visible: false,
    reason,
    distanceM,
    offsetDeg: 0,
    verticalOffsetDeg: 0,
    angularRadiusDeg: 0,
  });

  if (!camera?.ringKey || !subject?.ringKey || camera.ringKey !== subject.ringKey) {
    return miss('wrong-ring');
  }
  const C = camera.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return miss('invalid');
  const { pos: cPos, look } = camera;
  const { pos: sPos } = subject;
  if (
    !cPos ||
    !sPos ||
    !Number.isFinite(cPos.ts0) ||
    !Number.isFinite(cPos.s) ||
    !Number.isFinite(cPos.u) ||
    !Number.isFinite(cPos.h) ||
    !Number.isFinite(sPos.ts0) ||
    !Number.isFinite(sPos.s) ||
    !Number.isFinite(sPos.u) ||
    !Number.isFinite(sPos.h) ||
    !Number.isFinite(look?.yaw) ||
    !Number.isFinite(look?.pitch)
  ) {
    return miss('invalid');
  }

  const ds = deltaPosS(cPos, sPos, C);
  const du = sPos.u - cPos.u;
  const shoulderH = Math.max(0.4, subject.shoulderHeightM ?? 1.0);
  const bodyLen = Math.max(0.6, subject.bodyLengthM ?? 1.4);
  const dh = sPos.h + shoulderH * 0.5 - cPos.h;
  const distM = Math.hypot(ds, du, dh);
  const maxRangeM = camera.maxRangeM ?? DEFAULT_SPECIES_PHOTO_RANGE_M;

  if (!(distM > 0.25)) return miss('too-close', distM);
  if (distM > maxRangeM) return miss('out-of-range', distM);

  const yaw = look.yaw;
  const pitch = clamp(look.pitch, -Math.PI * 0.495, Math.PI * 0.495);
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const invDist = 1 / distM;
  const dx = ds * invDist;
  const dy = du * invDist;
  const dz = dh * invDist;

  const fDot = dx * (cp * cy) + dy * (cp * sy) + dz * sp;
  if (!(fDot > 1e-4)) return miss('behind-camera', distM);

  const rDot = dx * -sy + dy * cy;
  const uDot = dx * (-sp * cy) + dy * (-sp * sy) + dz * cp;
  const hAngle = Math.atan2(rDot, fDot);
  const vAngle = Math.atan2(uDot, fDot);

  const fovDeg = clamp(camera.fovDeg ?? DEFAULT_SPECIES_PHOTO_FOV_DEG, 15, 140);
  const aspect = clamp(camera.aspect ?? 16 / 9, 0.4, 4);
  const halfV = (fovDeg * Math.PI) / 360;
  const halfH = Math.atan(Math.tan(halfV) * aspect);
  const angularRad = Math.atan2(Math.max(bodyLen, shoulderH) * 0.5, distM);

  const offsetDeg = (hAngle * 180) / Math.PI;
  const verticalOffsetDeg = (vAngle * 180) / Math.PI;
  const angularRadiusDeg = (angularRad * 180) / Math.PI;

  if (Math.abs(hAngle) > halfH + angularRad * 0.5 || Math.abs(vAngle) > halfV + angularRad * 0.5) {
    return {
      visible: false,
      reason: 'off-camera',
      distanceM: distM,
      offsetDeg,
      verticalOffsetDeg,
      angularRadiusDeg,
    };
  }
  if (
    subject.occluded === true ||
    (camera.submerged === false && subject.submerged === true && dh < -1.5)
  ) {
    return {
      visible: false,
      reason: 'occluded',
      distanceM: distM,
      offsetDeg,
      verticalOffsetDeg,
      angularRadiusDeg,
    };
  }
  if (typeof camera.sampleGroundH === 'function') {
    for (let i = 1; i < 6; i++) {
      const t = i / 6;
      const rayH = cPos.h + dh * t;
      const sampleS = cPos.s + ds * t;
      const sampleU = cPos.u + du * t;
      const carry = Math.floor(sampleS / TILE_BASE_M);
      try {
        const gh = camera.sampleGroundH(cPos.ts0 + carry, sampleS - carry * TILE_BASE_M, sampleU);
        if (typeof gh === 'number' && Number.isFinite(gh) && gh > rayH + 0.35) {
          return {
            visible: false,
            reason: 'occluded',
            distanceM: distM,
            offsetDeg,
            verticalOffsetDeg,
            angularRadiusDeg,
          };
        }
      } catch {
        // Ignore optional height sampler failures cleanly.
      }
    }
  }
  return {
    visible: true,
    reason: 'framed',
    distanceM: distM,
    offsetDeg,
    verticalOffsetDeg,
    angularRadiusDeg,
  };
}

/** Picks a single unambiguous visible framed subject from candidates, or explains why none matched. */
export function selectFramedPhotoSubject(
  camera: PhotoFramingCameraInput,
  candidates: readonly PhotoFramingSubjectInput[],
  profiles: readonly NaturalistSpeciesProfile[],
):
  | {
      readonly ok: true;
      readonly candidate: PhotoFramingSubjectInput;
      readonly profile: NaturalistSpeciesProfile;
      readonly vis: PhotoVisibilityResult;
    }
  | { readonly ok: false; readonly reason: PhotoVisibilityReason | 'unrelated' | 'ambiguous' } {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return { ok: false, reason: 'unrelated' };
  }
  const evaluated: {
    candidate: PhotoFramingSubjectInput;
    profile: NaturalistSpeciesProfile;
    vis: PhotoVisibilityResult;
  }[] = [];
  let firstMiss: PhotoVisibilityReason | 'unrelated' = 'unrelated';

  for (const cand of candidates) {
    const profile = resolveSpeciesProfileRef(profiles, cand);
    if (!profile) continue;
    const vis = evaluateSpeciesPhotoVisibility(camera, cand);
    if (vis.visible) {
      evaluated.push({ candidate: cand, profile, vis });
    } else if (firstMiss === 'unrelated') {
      firstMiss = vis.reason === 'invalid' ? 'unrelated' : vis.reason;
    }
  }
  if (evaluated.length === 0) return { ok: false, reason: firstMiss };

  evaluated.sort(
    (a, b) =>
      Math.abs(a.vis.offsetDeg) - Math.abs(b.vis.offsetDeg) || a.vis.distanceM - b.vis.distanceM,
  );
  const top = evaluated[0];
  if (!top) return { ok: false, reason: 'unrelated' };
  const second = evaluated[1];
  if (
    second &&
    second.profile.speciesKey !== top.profile.speciesKey &&
    Math.abs(second.vis.offsetDeg - top.vis.offsetDeg) < 4 &&
    Math.abs(second.vis.distanceM - top.vis.distanceM) < 12
  ) {
    return { ok: false, reason: 'ambiguous' };
  }
  return { ok: true, candidate: top.candidate, profile: top.profile, vis: top.vis };
}

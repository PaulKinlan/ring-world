// The hunt predicate over (pose, time): is the camera at the place, in the window, and pointed at
// the subject? Pure, and read entirely from the hunt's data. The sim adds field of view and
// terrain line of sight (`sim-vista-check`).
import { deltaPosS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { datan2, dcos, dsin, dsqrt } from '@arcward/detmath';
import type { VistaFacts, VistaHunt, VistaLight, VistaPose, VistaSubject } from './types.ts';
import { fractionInWindow } from './window.ts';

type Dir = readonly [number, number, number];

/** Elevation of the arch above the spinward and antispinward horizons that a photo should frame. */
export const ARCH_ELEVATION_RAD = 0.35;

const UP: Dir = [0, 0, 1];

function finitePos(pos: RingPos | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function normalised(v: readonly number[] | undefined): Dir {
  const x = Number(v?.[0]);
  const y = Number(v?.[1]);
  const z = Number(v?.[2]);
  const len = dsqrt(x * x + y * y + z * z);
  if (!Number.isFinite(len) || len < 1e-9) return UP;
  return [x / len, y / len, z / len];
}

/** Directions (local frame) a photo may frame for `subject` at this place and time. */
export function vistaSubjectDirs(
  spec: RingSpec,
  subject: VistaSubject,
  light: VistaLight,
  absS: number,
  u: number,
  timeS: number,
): readonly Dir[] {
  if (subject === 'arch') {
    const c = dcos(ARCH_ELEVATION_RAD);
    const s = dsin(ARCH_ELEVATION_RAD);
    return [
      [c, 0, s],
      [-c, 0, s],
    ];
  }
  return [normalised(light.lightAt(spec, absS, u, timeS).sunDirLocal)];
}

/** Yaw and pitch that look along a local direction. */
export function lookAlong(dir: Dir): { yaw: number; pitch: number } {
  const flat = dsqrt(dir[0] * dir[0] + dir[1] * dir[1]);
  return { yaw: flat < 1e-9 ? 0 : datan2(dir[1], dir[0]), pitch: datan2(dir[2], flat) };
}

function angleBetween(a: Dir, b: Dir): number {
  const cx = a[1] * b[2] - a[2] * b[1];
  const cy = a[2] * b[0] - a[0] * b[2];
  const cz = a[0] * b[1] - a[1] * b[0];
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return datan2(dsqrt(cx * cx + cy * cy + cz * cz), dot);
}

/** Each part of the hunt's predicate at `pose` and `timeS`. Never throws on bad input. */
export function vistaFacts(
  spec: RingSpec,
  hunt: VistaHunt,
  pose: VistaPose,
  timeS: number,
  light: VistaLight,
): VistaFacts {
  const target = hunt.place.pos;
  const absS = target.ts0 * TILE_BASE_M + target.s;
  let distanceM = Number.POSITIVE_INFINITY;
  if (finitePos(pose?.pos) && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0) {
    const ds = deltaPosS(target, pose.pos, spec.circumferenceM);
    const du = pose.pos.u - target.u;
    const d = dsqrt(ds * ds + du * du);
    if (Number.isFinite(d)) distanceM = d;
  }
  const timeOk = Number.isFinite(timeS);
  const safeTime = timeOk ? timeS : 0;
  const rawFraction = light.dayFractionAt(spec, absS, safeTime);
  const dayFraction = Number.isFinite(rawFraction) ? rawFraction : 0;
  const time =
    timeOk &&
    (hunt.window.dayLengthS === 0 ||
      fractionInWindow(dayFraction, hunt.window.startFraction, hunt.window.endFraction));

  const subjectDirs = vistaSubjectDirs(spec, hunt.subject, light, absS, target.u, safeTime);
  let aimErrorRad = Math.PI;
  const yaw = pose?.look?.yaw;
  const pitch = pose?.look?.pitch;
  if (Number.isFinite(yaw) && Number.isFinite(pitch)) {
    const cp = dcos(pitch as number);
    const look: Dir = [cp * dcos(yaw as number), cp * dsin(yaw as number), dsin(pitch as number)];
    for (const dir of subjectDirs) {
      const a = angleBetween(look, dir);
      if (a < aimErrorRad) aimErrorRad = a;
    }
  }
  return {
    place: distanceM <= hunt.tolerance.distanceM,
    time,
    framed: aimErrorRad <= hunt.tolerance.aimRad,
    distanceM,
    dayFraction,
    subjectDirs,
    aimErrorRad,
  };
}

/** The whole predicate: at the place, in the window, pointed at the subject. */
export function vistaHolds(
  spec: RingSpec,
  hunt: VistaHunt,
  pose: VistaPose,
  timeS: number,
  light: VistaLight,
): boolean {
  const f = vistaFacts(spec, hunt, pose, timeS, light);
  return f.place && f.time && f.framed;
}

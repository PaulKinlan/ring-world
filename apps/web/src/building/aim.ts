// Where Build will put a part: the ground the player is looking at (issue #4832). Before this,
// parts were placed at the player's own position, under or behind the camera, with no preview.
// Pure functions, no DOM: `boot.ts` draws the reticle and sends the preview part to the renderer.
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import { digRaycastView } from '@arcward/sim';
import type { RingContext } from '@arcward/worldgen';
import { isBuildingPosOnOptionBWindow } from './enclosure.ts';
import {
  BUILDING_PREVIEW_BLOCKED,
  BUILDING_PREVIEW_NONE,
  BUILDING_PREVIEW_VALID,
  type BuildingPartKind,
  type BuildingPartRecord,
} from './types.ts';

/** How far away a part can be placed, metres. Close enough to see what you are doing. */
export const BUILD_REACH_M = 12;
/**
 * When the player is not looking at ground within reach (looking ahead, up, or out over a
 * slope that falls away), the part goes on the ground in front of them instead. These pitches
 * are tried in turn, shallowest first: from eye height on level ground the first lands about
 * 5 to 6 m ahead, which is still in view; the steeper ones find ground on a downhill slope.
 */
export const BUILD_AHEAD_PITCHES_RAD: readonly number[] = [-0.3, -0.6, -0.9, -1.2];

export type BuildAimState =
  /** A part can be placed at `pos`. */
  | 'ok'
  /** The same part, facing the same way, is already in that cell. */
  | 'occupied'
  /** An O'Neill cylinder window strip: nothing to stand a part on. */
  | 'window'
  /** The ring's part limit is reached. */
  | 'limit'
  /** No ground in front of the player to build on. */
  | 'no-ground'
  /** The aim cannot be worked out here (no view direction or no terrain): place at the player. */
  | 'unknown';

export interface BuildAim {
  readonly state: BuildAimState;
  /** The snapped place the part would go; null when there is none. */
  readonly pos: RingPos | null;
  /** Metres from the eye to the target along the ray. */
  readonly distM: number | null;
  /** True when the target is the "in front of you" fallback, not the exact point looked at. */
  readonly ahead: boolean;
}

export interface BuildAimView {
  readonly pos: RingPos;
  readonly yaw: number;
  readonly pitch: number;
}

export interface BuildAimInput {
  readonly ctx: RingContext | null;
  readonly spec: RingSpec | null | undefined;
  readonly view: BuildAimView | null;
  readonly parts: readonly BuildingPartRecord[];
  readonly kind: BuildingPartKind;
  readonly yawRad: number;
  readonly maxParts: number;
  /** Snaps a ground point onto the build grid (boot.ts `snapBuildingPos` with the snap setting). */
  snap(pos: RingPos): RingPos;
}

const UNKNOWN: BuildAim = { state: 'unknown', pos: null, distM: null, ahead: false };

const SAME_CELL_M = 0.05;
const SAME_YAW_RAD = 0.01;

function yawDelta(a: number, b: number): number {
  const twoPi = Math.PI * 2;
  let d = (a - b) % twoPi;
  if (d > Math.PI) d -= twoPi;
  if (d < -Math.PI) d += twoPi;
  return Math.abs(d);
}

/**
 * True when a part of the same kind, facing the same way, already sits at `pos`. A different
 * part (a roof over a wall) or the same part turned (a corner) may share the cell.
 */
export function isBuildCellOccupied(
  parts: readonly BuildingPartRecord[],
  pos: RingPos,
  kind: BuildingPartKind,
  yawRad: number,
  circumferenceM: number,
): boolean {
  for (const p of parts) {
    if (!p || p.kind !== kind) continue;
    if (Math.abs(p.pos.u - pos.u) > SAME_CELL_M || Math.abs(p.pos.h - pos.h) > SAME_CELL_M) {
      continue;
    }
    if (Math.abs(deltaPosS(pos, p.pos, circumferenceM)) > SAME_CELL_M) continue;
    if (yawDelta(p.yawRad, yawRad) <= SAME_YAW_RAD) return true;
  }
  return false;
}

/** Works out where the selected part would go and whether it can go there. */
export function resolveBuildAim(input: BuildAimInput): BuildAim {
  const { ctx, spec, view } = input;
  if (
    !ctx ||
    !spec ||
    !view ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch) ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return UNKNOWN;
  }
  let hit: ReturnType<typeof digRaycastView>;
  let ahead = false;
  try {
    hit = digRaycastView(ctx, null, view, BUILD_REACH_M);
    for (const pitch of BUILD_AHEAD_PITCHES_RAD) {
      if (hit.hit) break;
      if (pitch >= view.pitch) continue;
      ahead = true;
      hit = digRaycastView(ctx, null, { pos: view.pos, yaw: view.yaw, pitch }, BUILD_REACH_M);
    }
  } catch {
    return UNKNOWN;
  }
  if (!hit.hit) return { state: 'no-ground', pos: null, distM: null, ahead: false };
  const pos = input.snap(hit.pos);
  const base = { pos, distM: hit.distM, ahead };
  if (input.parts.length >= input.maxParts) return { state: 'limit', ...base };
  if (isBuildingPosOnOptionBWindow(spec, pos)) return { state: 'window', ...base };
  if (isBuildCellOccupied(input.parts, pos, input.kind, input.yawRad, spec.circumferenceM)) {
    return { state: 'occupied', ...base };
  }
  return { state: 'ok', ...base };
}

/** "stone-wall" -> "stone wall". */
export function buildPartLabel(kind: BuildingPartKind): string {
  return String(kind).replace(/-/g, ' ');
}

/** The line under the Build reticle. Words carry the meaning; colour and shape only repeat it. */
export function buildAimLabel(aim: BuildAim, kind: BuildingPartKind): string {
  const name = buildPartLabel(kind);
  switch (aim.state) {
    case 'ok':
      return `B to place ${name} here · R to turn it`;
    case 'occupied':
      return `There is already a ${name} here`;
    case 'window':
      return "Can't build on the glass window strip";
    case 'limit':
      return 'Part limit reached. Remove one first';
    case 'no-ground':
      return 'Look at the ground nearby to place';
    default:
      return `B to place ${name}`;
  }
}

/** True when a preview ghost (valid green or blocked red) should be drawn at `aim.pos`. */
export function showsBuildPreview(aim: BuildAim): aim is BuildAim & { pos: RingPos } {
  return (
    aim.pos !== null &&
    (aim.state === 'ok' ||
      aim.state === 'occupied' ||
      aim.state === 'window' ||
      aim.state === 'limit')
  );
}

/** Preview flag (`1`=valid green ghost, `2`=blocked red ghost, `0`=none) for `aim`. */
export function buildPreviewMode(
  aim: BuildAim,
): typeof BUILDING_PREVIEW_NONE | typeof BUILDING_PREVIEW_VALID | typeof BUILDING_PREVIEW_BLOCKED {
  if (!showsBuildPreview(aim)) return BUILDING_PREVIEW_NONE;
  return aim.state === 'ok' ? BUILDING_PREVIEW_VALID : BUILDING_PREVIEW_BLOCKED;
}

/**
 * The index of the placed part in the aimed cell, whatever its kind or facing (#4833); the
 * newest when several share the cell, -1 when there is none.
 */
export function partIndexAtAim(
  parts: readonly BuildingPartRecord[],
  pos: RingPos | null,
  circumferenceM: number,
): number {
  if (!pos) return -1;
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    if (!p) continue;
    if (Math.abs(p.pos.u - pos.u) > SAME_CELL_M || Math.abs(p.pos.h - pos.h) > SAME_CELL_M) {
      continue;
    }
    if (Math.abs(deltaPosS(pos, p.pos, circumferenceM)) <= SAME_CELL_M) return i;
  }
  return -1;
}

function sentenceCase(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** Under the reticle while aiming at a placed part: what can be done with it. */
export function buildAdjustLabel(kind: BuildingPartKind): string {
  return `${sentenceCase(buildPartLabel(kind))} · E to pick up · R to turn · Del to remove`;
}

/** Under the reticle while carrying a picked-up part. */
export function buildMoveLabel(kind: BuildingPartKind, canPlace: boolean): string {
  const name = buildPartLabel(kind);
  return canPlace
    ? `Moving ${name} · B to put it down · Esc to put it back`
    : `Moving ${name} · can't go here · Esc to put it back`;
}

// Temporary local mirror of #7187 (PR #7210, @arcward/core sidekick-build) and
// #7189 (PR #7214, packages/sim/src/blueprints).
// Replace with direct imports from '@arcward/core' and '../blueprints/index.ts'
// once #7187 and #7189 merge onto main.
import type { RingPos, SidekickAddress, SidekickRef } from '@arcward/core';
import { featuresNear } from '@arcward/worldgen';
import type { FeatureSource } from '../atlas/state.ts';
import { BUILDING_PART_SPECS, isValidBuildingPartKind } from '../building/catalog.ts';
import { RingBuildingLog, snapBuildingGridPos } from '../building/log.ts';
import {
  approxTerrainSlopeRad,
  isPosFinite,
  normalizeAuthorString,
} from '../building/log-shared.ts';
import { buildingEnabled, getBuildingLog } from '../building/system.ts';
import {
  BUILDING_GRID_M,
  BUILDING_MAX_PARTS,
  BUILDING_MAX_SLOPE_RAD,
  BUILDING_PART_KINDS,
  BUILDING_STEP_H_M,
  type BuildingPartKind,
  type BuildingPlaceRequest,
  MAX_BUILDING_PLACE_REACH_M,
} from '../building/types.ts';
import { PROTECTED_ZONE_RADIUS_M } from '../cairns/types.ts';
import type { World } from '../core/types.ts';
import { RIM_MARGIN_M } from '../craft/tuning.ts';
import { getPlayerGround, isFullRingSpec } from '../player/system.ts';
import { isProtectedTerraformArea, ringDistanceM } from '../sidekick-terraform/guards.ts';
import { isValidSidekickIdentifier } from '../sidekick-terraform/undo.ts';
import { sharedRingContext } from '../water/state.ts';

/** Design 77 §3. Match the sim building grid and catalogue without importing layer 1. */
export const BLUEPRINT_GRID_M = 2;
export const BLUEPRINT_STEP_H_M = 1.5;
export const BLUEPRINT_MAX_PARTS = 512;
export const BLUEPRINT_MAX_FOOTPRINT_M = 64;
export const BLUEPRINT_MAX_HEIGHT_M = 32;

/** Design 77 §3: signed cell offsets from an anchor, not world metres. */
export interface BlueprintPart {
  kind: BuildingPartKind;
  s: number;
  u: number;
  h: number;
  rot: 0 | 1 | 2 | 3;
  mat?: number;
}

/** Design 77 §3: data only. Tags are private to the owner. */
export interface Blueprint {
  v: 1;
  parts: BlueprintPart[];
  tags?: string[];
  footprintM: [number, number];
}

const PHASES = [
  'waiting',
  'thinking',
  'building',
  'checking',
  'done',
  'partial',
  'failed',
  'stopped',
] as const;

export type BuildJobPhase = (typeof PHASES)[number];

/** Design 77 §1: id groups edits for undo; taskId links to the owner's session input. */
export interface BuildJob extends SidekickAddress {
  id: string;
  taskId: string;
  /** Owner's words, local to the panel. */
  request: string;
  phase: BuildJobPhase;
  partsPlaced: number;
  stepsSkipped: number;
  reason?: string;
}

/** Design 77 §2: one streamed instruction. Only place and modify go to the sim. */
export type BuildStep =
  | { kind: 'place'; blueprint: Blueprint; at: SidekickRef }
  | ({ kind: 'modify'; target: '@selected' } & (
      | { op: 'taller' | 'shorter' | 'wider'; cells: number }
      | { op: 'rotate'; turns: 1 | 2 | 3 }
      | { op: 'swap_material'; mat: number }
      | { op: 'remove_group'; group: BuildingPartKind }
    ))
  | { kind: 'layout_script'; source: string; at: SidekickRef }
  | { kind: 'save'; tags?: string[] };

/** Design 77 §§1–2: one world edit per message; scripts stay in the sandbox. */
export type SidekickBuildJobMessage = {
  v: 1;
  type: 'sidekickBuildJob';
  job: Pick<BuildJob, 'id' | 'taskId' | 'ownerId' | 'sidekick'>;
  step: Extract<BuildStep, { kind: 'place' | 'modify' }>;
};

export type SidekickJobStateMessage = { v: 1; type: 'sidekickJobState' } & Omit<
  BuildJob,
  'request'
>;

export type SidekickJobStopMessage = {
  v: 1;
  type: 'sidekickJobStop';
  jobId: string;
} & SidekickAddress;

export interface SiteOptions {
  /** Supply the session job id to receive job-scoped requests, otherwise preflight only. */
  readonly job?: string;
  readonly spawnAnchor?: RingPos;
  readonly featureSource?: FeatureSource;
  /** Trusted permission query for a whole 2 m cell. Shared edits require it (#7216). */
  readonly canBuild?: (cell: Readonly<RingPos>, owner: string) => boolean;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function tags(value: unknown): value is string[] | undefined {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  for (const tag of value) if (typeof tag !== 'string') return false;
  return true;
}

function partKind(value: unknown): value is BuildingPartKind {
  return BUILDING_PART_KINDS.some((kind) => kind === value);
}

function dimension(value: unknown): boolean {
  return (
    count(value) &&
    value > 0 &&
    value <= BLUEPRINT_MAX_FOOTPRINT_M &&
    value % BLUEPRINT_GRID_M === 0
  );
}

function ref(value: unknown): value is SidekickRef {
  return (
    text(value) &&
    (value === '@player' ||
      value === '@target' ||
      value.startsWith('@place:') ||
      value.startsWith('feature:'))
  );
}

/** Wire shape and scalar limits only. Sim checks geometry, material catalogue and site. */
export function isBlueprint(value: unknown): value is Blueprint {
  if (
    !record(value) ||
    value.v !== 1 ||
    !Array.isArray(value.parts) ||
    value.parts.length === 0 ||
    value.parts.length > BLUEPRINT_MAX_PARTS ||
    !Array.isArray(value.footprintM) ||
    value.footprintM.length !== 2 ||
    !dimension(value.footprintM[0]) ||
    !dimension(value.footprintM[1]) ||
    !tags(value.tags) ||
    Object.keys(value).some((key) => !['v', 'parts', 'tags', 'footprintM'].includes(key))
  ) {
    return false;
  }
  for (const part of value.parts) {
    if (
      !record(part) ||
      !partKind(part.kind) ||
      !Number.isSafeInteger(part.s) ||
      !Number.isSafeInteger(part.u) ||
      typeof part.h !== 'number' ||
      !Number.isSafeInteger(part.h) ||
      Math.abs(part.h) * BLUEPRINT_STEP_H_M > BLUEPRINT_MAX_HEIGHT_M ||
      !count(part.rot) ||
      part.rot > 3 ||
      (part.mat !== undefined && !count(part.mat)) ||
      Object.keys(part).some((key) => !['kind', 's', 'u', 'h', 'rot', 'mat'].includes(key))
    ) {
      return false;
    }
  }
  return true;
}

export function isBuildJobPhase(value: unknown): value is BuildJobPhase {
  return PHASES.some((phase) => phase === value);
}

/** Design 77 §2: malformed steps can be skipped independently. */
export function isBuildStep(value: unknown): value is BuildStep {
  if (!record(value)) return false;
  switch (value.kind) {
    case 'place':
      return ref(value.at) && isBlueprint(value.blueprint);
    case 'layout_script':
      return ref(value.at) && text(value.source);
    case 'save':
      return tags(value.tags);
    case 'modify':
      if (value.target !== '@selected') return false;
      switch (value.op) {
        case 'taller':
        case 'shorter':
        case 'wider':
          return count(value.cells) && value.cells > 0;
        case 'rotate':
          return count(value.turns) && value.turns > 0 && value.turns <= 3;
        case 'swap_material':
          return count(value.mat);
        case 'remove_group':
          return partKind(value.group);
        default:
          return false;
      }
    default:
      return false;
  }
}

function reject(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

/** Signed offsets include the anchor cell. Any spare footprint extends towards +s/+u. */
export function validateBlueprint(value: unknown) {
  if (!isBlueprint(value)) return reject('invalid-blueprint');
  let minS = 0;
  let minU = 0;
  let maxS = 0;
  let maxU = 0;
  let bottom = 0;
  let top = 0;
  for (const { kind, s, u, h, mat } of value.parts) {
    if (!isValidBuildingPartKind(kind)) return reject('invalid-part');
    // The current five specs have only their default material (slot zero).
    if (mat !== undefined && mat !== 0) return reject('invalid-material');
    minS = Math.min(minS, s);
    minU = Math.min(minU, u);
    maxS = Math.max(maxS, s);
    maxU = Math.max(maxU, u);
    bottom = Math.min(bottom, h * BUILDING_STEP_H_M);
    top = Math.max(top, h * BUILDING_STEP_H_M + BUILDING_PART_SPECS[kind].heightM);
  }
  if (top - bottom > BLUEPRINT_MAX_HEIGHT_M) return reject('height');
  if (
    (maxS - minS + 1) * BUILDING_GRID_M > value.footprintM[0] ||
    (maxU - minU + 1) * BUILDING_GRID_M > value.footprintM[1]
  ) {
    return reject('footprint');
  }
  return { ok: true as const, blueprint: value, minS, minU };
}

export function gridPosition(
  origin: RingPos,
  s: number,
  u: number,
  h: number,
  circumferenceM: number,
): RingPos {
  return snapBuildingGridPos(
    {
      ts0: origin.ts0,
      s: origin.s + s * BUILDING_GRID_M,
      u: origin.u + u * BUILDING_GRID_M,
      h: origin.h + h * BUILDING_STEP_H_M,
    },
    circumferenceM,
  );
}

function buildRequests(
  bp: Blueprint,
  origin: RingPos,
  circumferenceM: number,
  author: string,
): BuildingPlaceRequest[] {
  return [...bp.parts]
    .sort((a, b) => a.h - b.h)
    .map((part) => ({
      kind: part.kind,
      pos: gridPosition(origin, part.s, part.u, part.h, circumferenceM),
      yawRad: (part.rot * Math.PI) / 2,
      author,
      authorKind: 'agent',
    }));
}

/** Data-only conversion for previews. Use checkSite's checked requests for placement. */
export function instantiateBlueprint(
  value: unknown,
  anchor: RingPos,
  circumferenceM: number,
  author: string,
): BuildingPlaceRequest[] {
  const result = validateBlueprint(value);
  if (
    !result.ok ||
    !isPosFinite(anchor) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return [];
  }
  return buildRequests(
    result.blueprint,
    snapBuildingGridPos(anchor, circumferenceM),
    circumferenceM,
    author,
  );
}

/** No placement or log mutation. The behaviour still submits each op through normal building checks. */
export function checkSite(
  world: World,
  value: unknown,
  anchor: RingPos,
  owner: string,
  options: SiteOptions = {},
) {
  const { ring, flags } = world;
  if (!ring || !flags.has('sidekick') || !flags.has('sidekick-build') || !buildingEnabled(world)) {
    return reject('inactive');
  }
  if (!isFullRingSpec(ring)) return reject('out-of-bounds');
  const result = validateBlueprint(value);
  if (!result.ok) return result;
  const { blueprint, minS, minU } = result;
  const { job, canBuild } = options;
  if (
    !isValidSidekickIdentifier(owner) ||
    owner.includes(':') ||
    (job !== undefined && (!isValidSidekickIdentifier(job) || job.includes(':')))
  ) {
    return reject('invalid-author');
  }
  const author = `agent:sidekick:${owner}:${job ?? 'preview'}`;
  if (normalizeAuthorString(author) !== author) return reject('invalid-author');
  if (!canBuild && (flags.has('shared-edits') || flags.has('shared-worlds'))) {
    return reject('claimed');
  }
  if (!isPosFinite(anchor) || !isPosFinite(world.view.pos)) return reject('invalid-pos');
  const live = getBuildingLog(world);
  if (
    !Number.isFinite(live.maxParts) ||
    live.parts.length + blueprint.parts.length > Math.min(live.maxParts, BUILDING_MAX_PARTS)
  ) {
    return reject('capacity-full');
  }

  const C = ring.circumferenceM;
  const origin = snapBuildingGridPos(anchor, C);
  if (ringDistanceM(world.view.pos, origin, C) > MAX_BUILDING_PLACE_REACH_M) {
    return reject('out-of-reach');
  }
  const [width, depth] = blueprint.footprintM;
  const ground = getPlayerGround(world, ring);
  const ctx = sharedRingContext(ring);
  const radius = BUILDING_GRID_M / Math.SQRT2;
  const search = PROTECTED_ZONE_RADIUS_M + Math.hypot(width, depth);
  let nearby: ReturnType<FeatureSource['featuresNear']>;
  try {
    nearby = options.featureSource
      ? options.featureSource.featuresNear(ring, origin, search)
      : featuresNear(ctx, origin, search);
  } catch {
    return reject('protected-zone');
  }
  if (!Array.isArray(nearby) || (options.spawnAnchor && !isPosFinite(options.spawnAnchor))) {
    return reject('protected-zone');
  }
  const guards = {
    spawnAnchor: options.spawnAnchor ?? { ts0: 0, s: 0, u: 0, h: 0 },
    featureSource: { featuresNear: () => nearby },
  };
  for (let s = 0; s < width / BUILDING_GRID_M; s++) {
    for (let u = 0; u < depth / BUILDING_GRID_M; u++) {
      const cell = gridPosition(origin, minS + s, minU + u, 0, C);
      if (Math.abs(cell.u) > ring.widthM / 2 - RIM_MARGIN_M) return reject('out-of-bounds');
      if (ringDistanceM(world.view.pos, cell, C) > MAX_BUILDING_PLACE_REACH_M) {
        return reject('out-of-reach');
      }
      if (isProtectedTerraformArea(ctx, cell, radius, guards)) return reject('protected-zone');
      try {
        if (canBuild && canBuild(cell, owner) !== true) return reject('claimed');
      } catch {
        return reject('claimed');
      }
      if (approxTerrainSlopeRad(ground, cell, C) > BUILDING_MAX_SLOPE_RAD) {
        return reject('steep-slope');
      }
    }
  }

  const trial = new RingBuildingLog();
  trial.parts.push(...live.parts);
  const ops = buildRequests(blueprint, origin, C, author);
  for (const op of ops) {
    const outcome = trial.place(op, ring, world.view.pos, ground, world.tick);
    if (!outcome.placed) return reject(outcome.reason);
  }
  return { ok: true as const, ops: job === undefined ? [] : ops };
}

// Limits, input contract, error types, and worker protocol for the layout script sandbox
// (Design 77 §6, Issue #7196).
import {
  BLUEPRINT_GRID_M,
  BLUEPRINT_MAX_FOOTPRINT_M,
  BLUEPRINT_MAX_PARTS,
  BLUEPRINT_STEP_H_M,
  type Blueprint,
  type BuildingPartKind,
} from '@arcward/core';
import { BUILDING_PART_KINDS } from './blueprint-output.ts';

/** Design 77 §6 hard limits. Callers may clamp lower, never raise above these. */
export const SANDBOX_MAX_SOURCE_BYTES = 24 * 1024;
export const SANDBOX_MAX_WALL_MS = 1_500;
/** Extra host-side time for the worker to fetch and compile the engine before running. */
export const SANDBOX_COLD_START_GRACE_MS = 2_500;
export const SANDBOX_MAX_MEMORY_BYTES = 32 * 1024 * 1024;
export const SANDBOX_MAX_STACK_BYTES = 512 * 1024;
export const SANDBOX_MAX_PARTS = BLUEPRINT_MAX_PARTS;
/** Serialized JSON cap before parsing to block oversized output allocations. */
export const SANDBOX_MAX_OUTPUT_BYTES = 256 * 1024;

/** Exact player-facing failure message for any limit violation (Design 77 §6). */
export const SANDBOX_TOO_BIG_MESSAGE = 'the layout was too big';

const MAX_REQUEST_NUMBERS = 64;
const FORBIDDEN_NUMBER_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PART_KIND_SET: ReadonlySet<string> = new Set(BUILDING_PART_KINDS);
const utf8Encoder = new TextEncoder();

/** Frozen bound-site slice passed into a layout script (Design 77 §6). */
export interface SandboxSiteInput {
  readonly footprintM: readonly [number, number];
  readonly gridM: number;
  readonly stepHM: number;
  readonly colsS: number;
  readonly colsU: number;
  readonly groundH: readonly number[];
  readonly waterCells: readonly boolean[];
  readonly seed: number;
}

/** Catalogue entry exposed to layout scripts (kinds and material variant counts only). */
export interface SandboxCatalogEntry {
  readonly kind: BuildingPartKind;
  readonly materials: number;
}

/** Complete frozen input visible to a layout script: bound site, catalogue, and request numbers. */
export interface SandboxInput {
  readonly site: SandboxSiteInput;
  readonly catalog: readonly SandboxCatalogEntry[];
  readonly numbers: Readonly<Record<string, number>>;
}

export type SandboxErrorCode =
  | 'source_too_large'
  | 'timeout'
  | 'memory_limit'
  | 'part_limit'
  | 'output_too_large'
  | 'invalid_input'
  | 'invalid_output'
  | 'runtime_error'
  | 'aborted'
  | 'worker_error'
  | 'engine_unavailable';

export interface SandboxTiming {
  readonly coldStartMs: number;
  readonly runMs: number;
  readonly totalMs: number;
}

export type SandboxResult =
  | {
      readonly ok: true;
      readonly blueprint: Blueprint;
      readonly timing: SandboxTiming;
    }
  | {
      readonly ok: false;
      readonly code: SandboxErrorCode;
      readonly message: string;
      readonly detail: string;
      readonly timing: SandboxTiming;
    };

export interface LayoutWorkerRequest {
  readonly v: 1;
  readonly type: 'run';
  readonly id: number;
  readonly source: string;
  readonly input: SandboxInput;
  readonly timeoutMs: number;
  readonly memoryLimitBytes: number;
}

export type LayoutWorkerResponse =
  | {
      readonly v: 1;
      readonly type: 'result';
      readonly id: number;
      readonly ok: true;
      readonly blueprint: Blueprint;
      readonly coldStartMs: number;
      readonly runMs: number;
    }
  | {
      readonly v: 1;
      readonly type: 'result';
      readonly id: number;
      readonly ok: false;
      readonly code: SandboxErrorCode;
      readonly detail: string;
      readonly coldStartMs: number;
      readonly runMs: number;
    };

/** Returns exact UTF-8 byte length of a string. */
export function measureUtf8Bytes(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

/** Recursively freezes an object graph in place. */
export function deepFreeze<T>(value: T): Readonly<T> {
  if (typeof value !== 'object' || value === null) return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    const child = (value as Record<string, unknown>)[key];
    if (typeof child === 'object' && child !== null) {
      deepFreeze(child);
    }
  }
  return value;
}

/** Maps a sandbox failure code to a safe player-facing message. */
export function userMessageForError(code: SandboxErrorCode): string {
  switch (code) {
    case 'source_too_large':
    case 'timeout':
    case 'memory_limit':
    case 'part_limit':
    case 'output_too_large':
      return SANDBOX_TOO_BIG_MESSAGE;
    case 'aborted':
      return 'the layout was stopped';
    case 'engine_unavailable':
      return 'the layout sandbox engine is unavailable';
    case 'invalid_input':
    case 'invalid_output':
    case 'runtime_error':
    case 'worker_error':
      return 'the layout script failed';
  }
}

export type PreparedSandboxInput =
  | { readonly ok: true; readonly input: SandboxInput }
  | { readonly ok: false; readonly reason: string };

/**
 * Validates, clones, and deeply freezes the site, catalogue, and request numbers before they cross
 * into the layout worker. Rejects non-finite values, mismatched grid lengths, and extra/hostile keys.
 */
export function prepareSandboxInput(raw: unknown): PreparedSandboxInput {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, reason: 'input must be an object' };
  }
  const obj = raw as Record<string, unknown>;
  const siteRaw = obj.site;
  if (typeof siteRaw !== 'object' || siteRaw === null || Array.isArray(siteRaw)) {
    return { ok: false, reason: 'input.site must be an object' };
  }
  const site = siteRaw as Record<string, unknown>;
  const fp = site.footprintM;
  if (
    !Array.isArray(fp) ||
    fp.length !== 2 ||
    typeof fp[0] !== 'number' ||
    typeof fp[1] !== 'number' ||
    !Number.isSafeInteger(fp[0]) ||
    !Number.isSafeInteger(fp[1]) ||
    fp[0] <= 0 ||
    fp[1] <= 0 ||
    fp[0] > BLUEPRINT_MAX_FOOTPRINT_M ||
    fp[1] > BLUEPRINT_MAX_FOOTPRINT_M ||
    fp[0] % BLUEPRINT_GRID_M !== 0 ||
    fp[1] % BLUEPRINT_GRID_M !== 0
  ) {
    return { ok: false, reason: 'site.footprintM must be positive 2 m multiples up to 64 m' };
  }
  if (site.gridM !== BLUEPRINT_GRID_M || site.stepHM !== BLUEPRINT_STEP_H_M) {
    return {
      ok: false,
      reason: `site gridM/stepHM must be ${BLUEPRINT_GRID_M}/${BLUEPRINT_STEP_H_M}`,
    };
  }
  const expectedColsS = fp[0] / BLUEPRINT_GRID_M;
  const expectedColsU = fp[1] / BLUEPRINT_GRID_M;
  if (site.colsS !== expectedColsS || site.colsU !== expectedColsU) {
    return { ok: false, reason: 'site colsS/colsU must match footprintM / gridM' };
  }
  const cellCount = expectedColsS * expectedColsU;
  if (!Array.isArray(site.groundH) || site.groundH.length !== cellCount) {
    return { ok: false, reason: `site.groundH must contain ${cellCount} finite heights` };
  }
  const groundH: number[] = [];
  for (let i = 0; i < cellCount; i++) {
    const h = site.groundH[i];
    if (typeof h !== 'number' || !Number.isFinite(h)) {
      return { ok: false, reason: `site.groundH[${i}] must be a finite number` };
    }
    groundH.push(h);
  }
  if (!Array.isArray(site.waterCells) || site.waterCells.length !== cellCount) {
    return { ok: false, reason: `site.waterCells must contain ${cellCount} booleans` };
  }
  const waterCells: boolean[] = [];
  for (let i = 0; i < cellCount; i++) {
    const w = site.waterCells[i];
    if (typeof w !== 'boolean') {
      return { ok: false, reason: `site.waterCells[${i}] must be a boolean` };
    }
    waterCells.push(w);
  }
  if (
    typeof site.seed !== 'number' ||
    !Number.isSafeInteger(site.seed) ||
    site.seed < 0 ||
    site.seed > 0xffff_ffff
  ) {
    return { ok: false, reason: 'site.seed must be an unsigned 32-bit integer' };
  }

  if (!Array.isArray(obj.catalog) || obj.catalog.length === 0) {
    return { ok: false, reason: 'input.catalog must be a non-empty array' };
  }
  const catalog: SandboxCatalogEntry[] = [];
  for (let i = 0; i < obj.catalog.length; i++) {
    const entry = obj.catalog[i];
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return { ok: false, reason: `catalog[${i}] must be an object` };
    }
    const rec = entry as Record<string, unknown>;
    if (typeof rec.kind !== 'string' || !PART_KIND_SET.has(rec.kind)) {
      return { ok: false, reason: `catalog[${i}].kind is not a known building part kind` };
    }
    if (
      typeof rec.materials !== 'number' ||
      !Number.isSafeInteger(rec.materials) ||
      rec.materials < 1 ||
      rec.materials > 64
    ) {
      return { ok: false, reason: `catalog[${i}].materials must be an integer between 1 and 64` };
    }
    catalog.push({ kind: rec.kind as BuildingPartKind, materials: rec.materials });
  }

  if (typeof obj.numbers !== 'object' || obj.numbers === null || Array.isArray(obj.numbers)) {
    return { ok: false, reason: 'input.numbers must be a plain record of finite numbers' };
  }
  const numKeys = Object.keys(obj.numbers);
  if (numKeys.length > MAX_REQUEST_NUMBERS) {
    return { ok: false, reason: `input.numbers has more than ${MAX_REQUEST_NUMBERS} entries` };
  }
  const numbers: Record<string, number> = {};
  for (const key of numKeys) {
    if (FORBIDDEN_NUMBER_KEYS.has(key) || key.length === 0 || key.length > 64) {
      return { ok: false, reason: `input.numbers has disallowed key "${key}"` };
    }
    const val = (obj.numbers as Record<string, unknown>)[key];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      return { ok: false, reason: `input.numbers["${key}"] must be a finite number` };
    }
    numbers[key] = val;
  }

  const frozen = deepFreeze<SandboxInput>({
    site: {
      footprintM: [fp[0], fp[1]],
      gridM: BLUEPRINT_GRID_M,
      stepHM: BLUEPRINT_STEP_H_M,
      colsS: expectedColsS,
      colsU: expectedColsU,
      groundH,
      waterCells,
      seed: site.seed,
    },
    catalog,
    numbers,
  });
  return { ok: true, input: frozen };
}

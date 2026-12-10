import { clamp, dcos, dsin, dsqrt } from '../../packages/detmath/src/index.ts';
import {
  TERMINATOR_WASM_BYTES,
  stepTerminatorFieldTs,
  stepTerminatorFieldWasm,
} from './wasm.ts';

export type LabRingId = 'great' | 'small' | 'bishop';
export type ComputeEngine = 'wasm' | 'ts';

export interface TerminatorLabInput {
  readonly ringId: LabRingId;
  readonly squareCount: number;
  readonly thermalInertia: number;
  readonly dayFrac?: number;
  readonly sampleCount?: number;
  readonly engine?: ComputeEngine;
}

export interface TerminatorLabResult {
  readonly ringId: LabRingId;
  readonly ringLabel: string;
  readonly radiusM: number;
  readonly spinVelocityMps: number;
  readonly squareCount: number;
  readonly thermalInertia: number;
  readonly windScaleMps: number;
  readonly engineUsed: ComputeEngine;
  readonly wasmBinaryBytes: number;
  readonly minTempC: number;
  readonly maxTempC: number;
  readonly thermalDropC: number;
  readonly peakShearMps: number;
  readonly tempsC: Float64Array;
  readonly shearsMps: Float64Array;
}

interface RingShape {
  readonly label: string;
  readonly radiusM: number;
  readonly gravityG: number;
  readonly defaultSquares: number;
  readonly baseWindScaleMps: number;
}

const EARTH_G_MS2 = 9.80665;

export const LAB_RINGS: Record<LabRingId, RingShape> = {
  great: {
    label: 'Great Ring',
    radiusM: 153_000_000_000,
    gravityG: 1,
    defaultSquares: 20,
    baseWindScaleMps: 24.5,
  },
  small: {
    label: 'Small Ring',
    radiusM: 5_000_000,
    gravityG: 1,
    defaultSquares: 4,
    baseWindScaleMps: 31.0,
  },
  bishop: {
    label: 'Bishop Ring',
    radiusM: 1_000_000,
    gravityG: 1,
    defaultSquares: 2,
    baseWindScaleMps: 36.5,
  },
};

export function normZero(v: number): number {
  return !Number.isFinite(v) || v === 0 ? 0 : v;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function resolveLabRingId(rawId: unknown): LabRingId {
  return typeof rawId === 'string' && Object.hasOwn(LAB_RINGS, rawId)
    ? (rawId as LabRingId)
    : 'great';
}

/**
 * Evaluates Ringworld shadow-square terminator temperature drop & storm-shear wave
 * across the ring using the 535 B WASM kernel or exact TypeScript parity fallback.
 */
export function runTerminatorWeather(input: TerminatorLabInput): TerminatorLabResult {
  const safeInput = isPlainRecord(input) ? input : {};
  const ringId = resolveLabRingId(ownProp(safeInput, 'ringId'));
  const ring = LAB_RINGS[ringId];
  const squareCount = Math.trunc(
    clamp(finiteOr(ownProp(safeInput, 'squareCount') as number | undefined, ring.defaultSquares), 1, 40),
  );
  const thermalInertia = normZero(
    clamp(finiteOr(ownProp(safeInput, 'thermalInertia') as number | undefined, 0.35), 0.05, 1.0),
  );
  const dayFrac = normZero(
    clamp(finiteOr(ownProp(safeInput, 'dayFrac') as number | undefined, 0), 0, 1),
  );
  const n = Math.trunc(
    clamp(finiteOr(ownProp(safeInput, 'sampleCount') as number | undefined, 128), 8, 8192),
  );

  const spinVelocityMps = normZero(dsqrt(ring.gravityG * EARTH_G_MS2 * ring.radiusM));
  // Mild orbital modulation factor via @arcward/detmath
  const mod = 1 + 0.06 * dsin(dayFrac * 2 * Math.PI) + 0.04 * dcos(squareCount * 0.1);
  const windScaleMps = normZero(ring.baseWindScaleMps * mod);

  const tempsC = new Float64Array(n);
  const shearsMps = new Float64Array(n);
  const reqEngine: ComputeEngine = ownProp(safeInput, 'engine') === 'ts' ? 'ts' : 'wasm';

  let engineUsed: ComputeEngine = 'ts';
  if (reqEngine === 'wasm') {
    engineUsed = stepTerminatorFieldWasm(
      n,
      dayFrac,
      squareCount,
      0.5,
      thermalInertia,
      windScaleMps,
      tempsC,
      shearsMps,
    );
  } else {
    stepTerminatorFieldTs(
      n,
      dayFrac,
      squareCount,
      0.5,
      thermalInertia,
      windScaleMps,
      tempsC,
      shearsMps,
    );
  }

  let minTempC = Number.POSITIVE_INFINITY;
  let maxTempC = Number.NEGATIVE_INFINITY;
  let peakShearMps = 0;
  for (let i = 0; i < n; i += 1) {
    const t = tempsC[i] ?? 0;
    const s = shearsMps[i] ?? 0;
    if (t < minTempC) minTempC = t;
    if (t > maxTempC) maxTempC = t;
    if (s > peakShearMps) peakShearMps = s;
  }

  return {
    ringId,
    ringLabel: ring.label,
    radiusM: ring.radiusM,
    spinVelocityMps,
    squareCount,
    thermalInertia,
    windScaleMps,
    engineUsed,
    wasmBinaryBytes: TERMINATOR_WASM_BYTES,
    minTempC: normZero(minTempC),
    maxTempC: normZero(maxTempC),
    thermalDropC: normZero(maxTempC - minTempC),
    peakShearMps: normZero(peakShearMps),
    tempsC,
    shearsMps,
  };
}

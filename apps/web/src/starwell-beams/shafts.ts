import { absS, fromAbsS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp, dcos, dsin, floorMod } from '@arcward/detmath';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '@arcward/render';

export type StarwellBeamKind = 'skylight' | 'biovent' | 'uplink';

export interface StarwellBeamSpawnInput {
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly heightM: number;
  readonly intensity: number;
  readonly kind: StarwellBeamKind;
  readonly phaseOffset: number;
}

export interface StarwellBeamFieldSample {
  readonly beams: readonly StarwellBeamSpawnInput[];
  readonly skyLight: number;
  readonly airDensity: number;
  readonly modeLabel: 'SKYLIGHT' | 'BIOVENT' | 'VACUUM';
}

const KINDS: readonly StarwellBeamKind[] = ['skylight', 'biovent', 'uplink'];
const MAX_FIELD_BEAMS = 8;
const SECTOR_STRIDE_M = 860;
const TAU = 2 * Math.PI;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownFiniteNumber(rec: Record<string, unknown>, key: string): number | null {
  if (!Object.hasOwn(rec, key)) return null;
  const v = rec[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * Overflow-safe circumferential wrap for `pos` onto `[0, circM)`.
 * Prevents `absS(viewPos)` -> `Infinity` from crashing `BigInt(centerCell * 4 + 1)` at `ts0 = 1e305`.
 */
export function wrapStarwellBeamsAbsS(pos: Readonly<RingPos>, circM: number): number {
  if (!isPlainRecord(pos) || !Number.isFinite(circM) || circM <= 0) return 0;
  const ts0 = ownFiniteNumber(pos, 'ts0');
  const s = ownFiniteNumber(pos, 's');
  if (ts0 === null || s === null) return 0;
  const raw = absS(pos as RingPos);
  if (Number.isFinite(raw)) {
    const w = floorMod(raw, circM);
    return w === 0 ? 0 : w;
  }
  const tileRem = floorMod(TILE_BASE_M, circM);
  const ts0Mod = floorMod(ts0, circM);
  const prod = ts0Mod * tileRem;
  const wrappedS = floorMod(s, circM);
  const total = Number.isFinite(prod)
    ? floorMod(floorMod(prod, circM) + wrappedS, circM)
    : wrappedS;
  if (!Number.isFinite(total)) return 0;
  return total === 0 ? 0 : total;
}

function seedHash01(seed: bigint, slot: number): number {
  const safeSlot = Number.isFinite(slot) ? Math.trunc(slot) : 0;
  let x = (seed ^ BigInt(safeSlot * 0x9e3779b1 + 31)) & 0xffffffffn;
  x = ((x >> 16n) ^ x) * 0x45d9f3bn;
  x = ((x >> 16n) ^ x) * 0x45d9f3bn;
  x = (x ^ (x >> 16n)) & 0xffffffffn;
  return Number(x) / 4_294_967_296;
}

/**
 * Computes deterministic vertical Starwell skylight & subterranean bioluminescent vent columns
 * around `viewPos` via `@arcward/light` + `@arcward/detmath` (`0` banned `Math.*`/`Date`/`**`).
 * `cylinderSources` is the page's `?flags=cylinder-light-sources`: with it, a closed cylinder that
 * lists light sources is lit by them (`frameLightAtInto`), as the frame light is; otherwise, and on
 * any other ring, by the ring's scheme.
 */
export function computeStarwellBeamField(
  spec: RingSpec,
  viewPos: Readonly<RingPos>,
  timeS: number,
  cylinderSources: boolean,
  reducedMotion = false,
): StarwellBeamFieldSample {
  if (!isPlainRecord(spec) || !isPlainRecord(viewPos)) {
    return { beams: [], skyLight: 0, airDensity: 0, modeLabel: 'VACUUM' };
  }
  const airDensity = Number.isFinite(spec?.atmosphere?.density)
    ? clamp(spec.atmosphere.density, 0, 2)
    : 0;
  if (airDensity <= 0.005 || !Number.isFinite(spec?.circumferenceM) || spec.circumferenceM <= 0) {
    return { beams: [], skyLight: 0, airDensity: 0, modeLabel: 'VACUUM' };
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const light = createLightSample();
  const baseS = wrapStarwellBeamsAbsS(viewPos, spec.circumferenceM);
  const rawU = ownFiniteNumber(viewPos, 'u') ?? 0;
  const halfW = Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM * 0.5 : 500_000;
  const clampedU = clamp(rawU, -halfW, halfW);
  frameLightAtInto(spec, baseS, clampedU, safeTime, light, cylinderSources);
  const skyLight = clamp(light.skyLight, 0, 1.5);
  const modeLabel = light.sunVisible <= 0.15 ? 'BIOVENT' : 'SKYLIGHT';
  const seed = typeof spec.seed === 'bigint' ? spec.seed : 736n;
  const shimmerTime = reducedMotion ? 0 : floorMod(safeTime, 3600);

  const beams: StarwellBeamSpawnInput[] = [];
  const centerCell = Math.floor(baseS / SECTOR_STRIDE_M);

  for (let idx = 0; idx < MAX_FIELD_BEAMS; idx++) {
    const cell = centerCell + idx - 3;
    const h0 = seedHash01(seed, cell * 4 + 1);
    const h1 = seedHash01(seed, cell * 4 + 2);
    const h2 = seedHash01(seed, cell * 4 + 3);
    const h3 = seedHash01(seed, cell * 4 + 4);

    // Subterranean vents stay strongly visible during umbra; skylights peak during sunlit phases.
    const kind =
      modeLabel === 'BIOVENT'
        ? idx % 2 === 0
          ? 'biovent'
          : 'uplink'
        : (KINDS[Math.floor(h2 * KINDS.length) % KINDS.length] ?? 'skylight');

    const absBeamS = (cell + 0.18 + 0.64 * h0) * SECTOR_STRIDE_M;
    const posRaw = fromAbsS(absBeamS, spec.circumferenceM);
    const uOffset = (h1 - 0.5) * 420 + 18 * dsin(shimmerTime * 0.12 + h3 * TAU);
    const baseH = kind === 'biovent' ? -140 + (h2 - 0.5) * 40 : -70 + (h2 - 0.5) * 35;

    const pulseMod = reducedMotion ? 1 : 0.92 + 0.08 * dcos(shimmerTime * 0.18 + h0 * TAU);
    const baseIntensity =
      kind === 'biovent'
        ? clamp(0.85 + 0.3 * (1 - clamp(skyLight, 0, 1)), 0.7, 1.25)
        : clamp(0.45 + 0.65 * clamp(skyLight, 0, 1), 0.4, 1.25);

    beams.push({
      pos: {
        ts0: posRaw.ts0,
        s: posRaw.s,
        u: uOffset,
        h: baseH,
      },
      radiusM: 22 + 24 * h2,
      heightM: 640 + 520 * h3,
      intensity: clamp(baseIntensity * pulseMod, 0.25, 1.35),
      kind,
      phaseOffset: h3,
    });
  }

  return {
    beams,
    skyLight,
    airDensity,
    modeLabel,
  };
}

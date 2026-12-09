// Temporary isolated compatibility mirror for `sim-fauna` (PR #1316), `render-fauna` (PR #1338),
// and `audio-fauna` (PR #1313) while those upstream PRs finish their automated review windows.
// Backed directly by LIVE `@arcward/worldgen` `generateFaunaCatalog` & `placeFaunaCell` (merged #1286).
// Deleted and swapped 1:1 to direct `@arcward/sim`, `@arcward/render`, and `@arcward/audio` imports
// once all three upstream PRs land on `origin/main`.
import {
  deltaPosS,
  floorMod,
  type Rgb,
  type RingKey,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  tilesAround,
} from '@arcward/core';
import {
  FAUNA_CELL_SIZE_M,
  type FaunaBodyPlan,
  type FaunaCatalog,
  type FaunaSpecies,
  generateFaunaCatalog,
  type HerdTile,
  placeFaunaCell,
  type RingContext,
  ringContext,
} from '@arcward/worldgen';

export type { FaunaBodyPlan, FaunaCatalog, FaunaSpecies };

export const SIM_FAUNA_FLAG = 'fauna';
export const FAUNA_ACTIVE_RADIUS_M = 400;
export const FAUNA_DESPAWN_RADIUS_M = 460;
export const FAUNA_MAX_CREATURES = 192;
export const FAUNA_MAX_ACTIVE_HERDS = 72;

export const FAUNA_BEHAVIOR_ID: Readonly<
  Record<
    'graze' | 'roam' | 'flee' | 'curious' | 'roost' | 'swim' | 'glide' | 'burrow' | 'patrol',
    number
  >
> = {
  graze: 0,
  roam: 1,
  flee: 2,
  curious: 3,
  roost: 4,
  swim: 5,
  glide: 6,
  burrow: 7,
  patrol: 8,
};

export interface FaunaCreatureBuffer {
  readonly capacity: number;
  count: number;
  readonly ts0: Float64Array;
  readonly s: Float32Array;
  readonly u: Float64Array;
  readonly h: Float32Array;
  readonly velS: Float32Array;
  readonly velU: Float32Array;
  readonly velH: Float32Array;
  readonly yawRad: Float32Array;
  readonly gaitPhase: Float32Array;
  readonly speciesId: Uint16Array;
  readonly behaviorId: Uint8Array;
  readonly herdIndex: Uint16Array;
  readonly seed: Uint32Array;
}

export interface FaunaSpeciesRenderSpec {
  readonly id: number;
  readonly bodyPlan: FaunaBodyPlan;
  readonly bodyLengthM: number;
  readonly shoulderHeightM: number;
  readonly cruiseSpeedMps: number;
  readonly baseRgb: Rgb;
  readonly accentRgb: Rgb;
}

export interface FaunaRenderBatch {
  readonly ringKey: RingKey;
  readonly count: number;
  readonly ts0?: Float64Array | Int32Array;
  readonly s: Float64Array | Float32Array;
  readonly u: Float64Array;
  readonly h: Float32Array;
  readonly yawRad: Float32Array;
  readonly pitchRad?: Float32Array;
  readonly speedMps?: Float32Array;
  readonly velS?: Float32Array;
  readonly velU?: Float32Array;
  readonly phaseOffset?: Float32Array;
  readonly gaitPhase?: Float32Array;
  readonly speciesId: Uint16Array;
  readonly species: readonly FaunaSpeciesRenderSpec[];
}

export const AUDIO_FAUNA_CUE_EVENT = 'arcward:audio-fauna-cue';

export type FaunaCueKind =
  | 'dawn-chorus'
  | 'bird-chorus'
  | 'insect-choir'
  | 'glider-cry'
  | 'herd-nearby';

export interface FaunaCueEvent {
  readonly kind: FaunaCueKind;
  readonly label: string;
  readonly direction: 'front' | 'back' | 'left' | 'right' | 'center';
  readonly pan: number;
  readonly intensity: number;
  readonly tsMs: number;
}

export interface FaunaWorldAudioInput {
  readonly ecologyHealth?: number;
  readonly birdScore?: number;
  readonly insectScore?: number;
  readonly gliderCount?: number;
  readonly grazerCount?: number;
  readonly burrowerCount?: number;
  readonly gliderPan?: number;
  readonly herdPan?: number;
  readonly daylight?: number;
  readonly shelter?: number;
  readonly submerged?: number;
  readonly airDensity?: number;
  readonly airThicknessM?: number;
  readonly heightM?: number;
  readonly faunaGain?: number;
  readonly mono?: boolean;
}

export interface FaunaAudioFrame {
  readonly activeVoices: number;
  readonly birdMix: number;
  readonly insectMix: number;
  readonly gliderMix: number;
  readonly herdMix: number;
  readonly envScale: number;
}

export interface FaunaAudioController {
  readonly ready: Promise<void>;
  readonly disposed: boolean;
  readonly unlocked: boolean;
  readonly underruns: number | null;
  unlock(): void;
  updateWorldState(input: FaunaWorldAudioInput, nowMs?: number): FaunaAudioFrame;
  setVolume(v: number): void;
  dispose(): void;
}

const TWO_PI = Math.PI * 2;
const TILES_PER_CELL = Math.max(1, Math.round(FAUNA_CELL_SIZE_M / TILE_BASE_M));
const YEAR_S = 86_400 * 16;

function wrapAngle(a: number): number {
  let x = a;
  while (x >= Math.PI) x -= TWO_PI;
  while (x < -Math.PI) x += TWO_PI;
  return x;
}

function clamp01(x: number): number {
  return x > 0 ? Math.min(x, 1) : 0;
}

function createCreaturePool(): FaunaCreatureBuffer {
  return {
    capacity: FAUNA_MAX_CREATURES,
    count: 0,
    ts0: new Float64Array(FAUNA_MAX_CREATURES),
    s: new Float32Array(FAUNA_MAX_CREATURES),
    u: new Float64Array(FAUNA_MAX_CREATURES),
    h: new Float32Array(FAUNA_MAX_CREATURES),
    velS: new Float32Array(FAUNA_MAX_CREATURES),
    velU: new Float32Array(FAUNA_MAX_CREATURES),
    velH: new Float32Array(FAUNA_MAX_CREATURES),
    yawRad: new Float32Array(FAUNA_MAX_CREATURES),
    gaitPhase: new Float32Array(FAUNA_MAX_CREATURES),
    speciesId: new Uint16Array(FAUNA_MAX_CREATURES),
    behaviorId: new Uint8Array(FAUNA_MAX_CREATURES),
    herdIndex: new Uint16Array(FAUNA_MAX_CREATURES),
    seed: new Uint32Array(FAUNA_MAX_CREATURES),
  };
}

export interface MirrorFaunaSim {
  readonly ring: RingSpec;
  readonly ctx: RingContext;
  readonly catalog: FaunaCatalog;
  readonly speciesRenderSpecs: readonly FaunaSpeciesRenderSpec[];
  readonly creatures: FaunaCreatureBuffer;
  step(pos: Readonly<RingPos>, timeS: number, dtS: number): void;
  scatter(origin: Readonly<RingPos>, radiusM: number): number;
}

/**
 * Lightweight local simulation mirror backed directly by LIVE `@arcward/worldgen`
 * `generateFaunaCatalog` and `placeFaunaCell`, pending merge of `PR #1316` (`sim-fauna`).
 */
export function createMirrorFaunaSimulation(ring: RingSpec): MirrorFaunaSim {
  const ctx = ringContext(ring);
  const catalog = generateFaunaCatalog(ring);
  const speciesRenderSpecs: FaunaSpeciesRenderSpec[] = catalog.species.map((sp) => ({
    id: sp.id,
    bodyPlan: sp.bodyPlan,
    bodyLengthM: sp.bodyLengthM,
    shoulderHeightM: sp.shoulderHeightM,
    cruiseSpeedMps: sp.cruiseSpeedMps,
    baseRgb: sp.baseRgb,
    accentRgb: sp.accentRgb,
  }));
  const creatures = createCreaturePool();

  const herdAnchorTs0 = new Float64Array(FAUNA_MAX_ACTIVE_HERDS);
  const herdAnchorS = new Float32Array(FAUNA_MAX_ACTIVE_HERDS);
  const herdAnchorU = new Float64Array(FAUNA_MAX_ACTIVE_HERDS);
  const herdBaseH = new Float32Array(FAUNA_MAX_ACTIVE_HERDS);
  const herdHeading = new Float32Array(FAUNA_MAX_ACTIVE_HERDS);
  const herdCountArr = new Uint8Array(FAUNA_MAX_ACTIVE_HERDS);
  const herdSpeciesId = new Uint16Array(FAUNA_MAX_ACTIVE_HERDS);
  const herdSeed = new Uint32Array(FAUNA_MAX_ACTIVE_HERDS);
  const herdMaterialized = new Uint8Array(FAUNA_MAX_ACTIVE_HERDS);
  const herdFleeS = new Float32Array(FAUNA_MAX_ACTIVE_HERDS);
  let activeHerds = 0;

  let loadedCellS = -1;
  let loadedCellU = 0;
  let hasCells = false;
  const anchorPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const cPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

  const loadCells = (centerS: number, centerU: number, seasonPhase: number): void => {
    hasCells = true;
    loadedCellS = centerS;
    loadedCellU = centerU;
    activeHerds = 0;
    creatures.count = 0;
    const cellsAround = Math.max(1, Math.round(ctx.tilesAround0 / TILES_PER_CELL));
    const totalTs0 = tilesAround(0, ring.circumferenceM);

    for (let du = -1; du <= 1; du++) {
      const cu = centerU + du;
      for (let ds = -1; ds <= 1; ds++) {
        if (activeHerds >= FAUNA_MAX_ACTIVE_HERDS) break;
        const cs = floorMod(centerS + ds, cellsAround);
        const tile: HerdTile = placeFaunaCell(ctx, catalog, cs, cu, seasonPhase);
        const baseTs0 = tile.cellS * TILES_PER_CELL;
        for (let i = 0; i < tile.herdCount && activeHerds < FAUNA_MAX_ACTIVE_HERDS; i++) {
          const idx = activeHerds++;
          const localS = tile.s[i] as number;
          herdAnchorTs0[idx] = floorMod(baseTs0 + Math.floor(localS / TILE_BASE_M), totalTs0);
          herdAnchorS[idx] = floorMod(localS, TILE_BASE_M);
          herdAnchorU[idx] = tile.u[i] as number;
          herdBaseH[idx] = tile.h[i] as number;
          herdHeading[idx] = tile.headingRad[i] as number;
          herdCountArr[idx] = tile.count[i] as number;
          herdSpeciesId[idx] = tile.speciesId[i] as number;
          herdSeed[idx] = tile.seed[i] as number;
          herdMaterialized[idx] = 0;
          herdFleeS[idx] = 0;
        }
      }
    }
  };

  return {
    ring,
    ctx,
    catalog,
    speciesRenderSpecs,
    creatures,
    step(pos: Readonly<RingPos>, timeS: number, dtS: number): void {
      if (!Number.isFinite(dtS) || dtS <= 0 || dtS > 1) return;
      const cellS = floorMod(
        Math.floor(pos.ts0 / TILES_PER_CELL),
        Math.max(1, Math.round(ctx.tilesAround0 / TILES_PER_CELL)),
      );
      const cellU = Math.floor(pos.u / FAUNA_CELL_SIZE_M);
      if (!hasCells || cellS !== loadedCellS || cellU !== loadedCellU) {
        const phase = Number.isFinite(timeS) ? floorMod(timeS / YEAR_S, 1) : 0.25;
        loadCells(cellS, cellU, phase);
      }

      const C = ring.circumferenceM;
      const totalTs0 = tilesAround(0, C);
      const activeSq = FAUNA_ACTIVE_RADIUS_M * FAUNA_ACTIVE_RADIUS_M;
      const despawnSq = FAUNA_DESPAWN_RADIUS_M * FAUNA_DESPAWN_RADIUS_M;

      // Cull distant creatures cleanly.
      let write = 0;
      for (let i = 0; i < creatures.count; i++) {
        cPos.ts0 = creatures.ts0[i] as number;
        cPos.s = creatures.s[i] as number;
        cPos.u = creatures.u[i] as number;
        const ds = deltaPosS(pos, cPos, C);
        const du = cPos.u - pos.u;
        if (ds * ds + du * du > despawnSq) continue;
        if (write !== i) {
          creatures.ts0[write] = creatures.ts0[i] as number;
          creatures.s[write] = creatures.s[i] as number;
          creatures.u[write] = creatures.u[i] as number;
          creatures.h[write] = creatures.h[i] as number;
          creatures.velS[write] = creatures.velS[i] as number;
          creatures.velU[write] = creatures.velU[i] as number;
          creatures.yawRad[write] = creatures.yawRad[i] as number;
          creatures.gaitPhase[write] = creatures.gaitPhase[i] as number;
          creatures.speciesId[write] = creatures.speciesId[i] as number;
          creatures.behaviorId[write] = creatures.behaviorId[i] as number;
          creatures.herdIndex[write] = creatures.herdIndex[i] as number;
          creatures.seed[write] = creatures.seed[i] as number;
        }
        write++;
      }
      creatures.count = write;

      // Materialize nearby herds up to capacity.
      for (let hIdx = 0; hIdx < activeHerds && creatures.count < FAUNA_MAX_CREATURES; hIdx++) {
        if (herdMaterialized[hIdx] === 1) continue;
        anchorPos.ts0 = herdAnchorTs0[hIdx] as number;
        anchorPos.s = herdAnchorS[hIdx] as number;
        anchorPos.u = herdAnchorU[hIdx] as number;
        const ds = deltaPosS(pos, anchorPos, C);
        const du = anchorPos.u - pos.u;
        if (ds * ds + du * du > activeSq) continue;
        herdMaterialized[hIdx] = 1;

        const spId = herdSpeciesId[hIdx] as number;
        const sp = catalog.species[spId] as FaunaSpecies | undefined;
        if (!sp) continue;
        const members = herdCountArr[hIdx] as number;
        let rng = (herdSeed[hIdx] as number) ^ 0x9e3779b9;
        for (let m = 0; m < members && creatures.count < FAUNA_MAX_CREATURES; m++) {
          rng = (Math.imul(rng ^ (rng >>> 15), 0x85ebca6b) + 1) >>> 0;
          const ang = ((rng & 0xffff) / 65536) * TWO_PI;
          const dist = 2 + (((rng >>> 16) & 0xff) / 255) * 14;
          const rawS = (herdAnchorS[hIdx] as number) + Math.cos(ang) * dist;
          const tileCarry = Math.floor(rawS / TILE_BASE_M);
          const idx = creatures.count++;
          creatures.ts0[idx] = floorMod((herdAnchorTs0[hIdx] as number) + tileCarry, totalTs0);
          creatures.s[idx] = floorMod(rawS, TILE_BASE_M);
          creatures.u[idx] = (herdAnchorU[hIdx] as number) + Math.sin(ang) * dist;
          creatures.h[idx] = herdBaseH[hIdx] as number;
          const yaw = wrapAngle((herdHeading[hIdx] as number) + (m - members * 0.5) * 0.12);
          const speed = sp.cruiseSpeedMps * 0.7;
          creatures.velS[idx] = Math.cos(yaw) * speed;
          creatures.velU[idx] = Math.sin(yaw) * speed;
          creatures.velH[idx] = 0;
          creatures.yawRad[idx] = yaw;
          creatures.gaitPhase[idx] = (m * 1.1) % TWO_PI;
          creatures.speciesId[idx] = spId;
          creatures.behaviorId[idx] =
            sp.bodyPlan === 'glider'
              ? FAUNA_BEHAVIOR_ID.glide
              : sp.bodyPlan === 'shoaler'
                ? FAUNA_BEHAVIOR_ID.swim
                : sp.bodyPlan === 'construct'
                  ? FAUNA_BEHAVIOR_ID.patrol
                  : FAUNA_BEHAVIOR_ID.roam;
          creatures.herdIndex[idx] = hIdx;
          creatures.seed[idx] = rng;
        }
      }

      // Lightweight smooth integration with seam wrap + scatter cooldown.
      for (let hIdx = 0; hIdx < activeHerds; hIdx++) {
        const f = herdFleeS[hIdx] as number;
        if (f > 0) herdFleeS[hIdx] = Math.max(0, f - dtS);
      }

      for (let i = 0; i < creatures.count; i++) {
        const sp = catalog.species[creatures.speciesId[i] as number];
        if (!sp) continue;
        const hIdx = creatures.herdIndex[i] as number;
        const fleeing = (herdFleeS[hIdx] as number) > 0;
        if (fleeing) creatures.behaviorId[i] = FAUNA_BEHAVIOR_ID.flee;
        const speedMult = fleeing ? 1.8 : 1.0;
        const nextS = (creatures.s[i] as number) + (creatures.velS[i] as number) * speedMult * dtS;
        const carry = Math.floor(nextS / TILE_BASE_M);
        creatures.ts0[i] = floorMod((creatures.ts0[i] as number) + carry, totalTs0);
        creatures.s[i] = floorMod(nextS, TILE_BASE_M);
        creatures.u[i] =
          (creatures.u[i] as number) + (creatures.velU[i] as number) * speedMult * dtS;
        creatures.gaitPhase[i] =
          ((creatures.gaitPhase[i] as number) + dtS * 4.2 * speedMult) % TWO_PI;
      }
    },
    scatter(origin: Readonly<RingPos>, radiusM: number): number {
      const rSq = radiusM * radiusM;
      let n = 0;
      for (let hIdx = 0; hIdx < activeHerds; hIdx++) {
        anchorPos.ts0 = herdAnchorTs0[hIdx] as number;
        anchorPos.s = herdAnchorS[hIdx] as number;
        anchorPos.u = herdAnchorU[hIdx] as number;
        const ds = deltaPosS(origin, anchorPos, ring.circumferenceM);
        const du = anchorPos.u - origin.u;
        if (ds * ds + du * du <= rSq) {
          herdFleeS[hIdx] = 5.0;
          n++;
        }
      }
      return n;
    },
  };
}

/** Lightweight gesture-gated audio mirror matching `audio-fauna` (PR #1313). */
export function createMirrorFaunaAudioController(
  opts: { readonly onCue?: (cue: FaunaCueEvent) => void } = {},
): FaunaAudioController {
  let unlocked = false;
  let disposed = false;
  let lastCueMs = -10_000;

  return {
    ready: Promise.resolve(),
    get disposed() {
      return disposed;
    },
    get unlocked() {
      return unlocked;
    },
    underruns: null,
    unlock(): void {
      if (!disposed) unlocked = true;
    },
    updateWorldState(input: FaunaWorldAudioInput, nowMs = Date.now()): FaunaAudioFrame {
      const airD = input.airDensity ?? 1;
      const submerged = clamp01(input.submerged ?? 0);
      const gain = input.faunaGain ?? 1;
      const envScale = airD > 0.01 ? clamp01(1 - submerged) * Math.min(2, Math.max(0, gain)) : 0;
      const birdMix = clamp01((input.birdScore ?? 0) * 0.8) * envScale;
      const insectMix = clamp01((input.insectScore ?? 0) * 0.7) * envScale;
      const gliderMix = clamp01((input.gliderCount ?? 0) / 6) * envScale;
      const herdMix =
        clamp01(((input.grazerCount ?? 0) + (input.burrowerCount ?? 0)) / 12) * envScale;

      if (!disposed && envScale > 0 && nowMs - lastCueMs >= 3000) {
        const pan = input.mono
          ? 0
          : gliderMix >= herdMix
            ? (input.gliderPan ?? 0)
            : (input.herdPan ?? 0);
        if (gliderMix >= 0.35 || herdMix >= 0.35) {
          lastCueMs = nowMs;
          const isGlider = gliderMix >= herdMix;
          const dir = Math.abs(pan) < 0.2 ? 'front' : pan < 0 ? 'left' : 'right';
          opts.onCue?.({
            kind: isGlider ? 'glider-cry' : 'herd-nearby',
            label: isGlider ? 'Soaring glider call' : 'Herd footsteps & calls nearby',
            direction: dir,
            pan,
            intensity: Math.max(gliderMix, herdMix),
            tsMs: nowMs,
          });
        }
      }

      return {
        activeVoices:
          envScale > 0 ? Math.min(6, Math.ceil((birdMix + gliderMix + herdMix) * 3)) : 0,
        birdMix,
        insectMix,
        gliderMix,
        herdMix,
        envScale,
      };
    },
    setVolume(): void {},
    dispose(): void {
      disposed = true;
    },
  };
}

/** Helper checking water level around a pos safely using `@arcward/worldgen`. */
export function probeFaunaSubmerged(ctx: RingContext, pos: Readonly<RingPos>): boolean {
  return pos.h < ctx.waterLevelM - 0.5;
}

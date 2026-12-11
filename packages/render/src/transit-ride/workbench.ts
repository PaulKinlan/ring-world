// Interactive headless-safe WebGPU workbench controller & mount harness for TransitRidePass
// (`?flags=transit`, #1721): idle zero-draw skip, spinward / anti-spinward / cross-ring trajectories,
// weightless rim-express halo, WCAG <= 2.5 Hz shadow-square flicker clamp, lighting backdrop, and reduced-motion.
import {
  absS,
  emptyViewState,
  LOOK_PITCH_LIMIT_RAD,
  type Quality,
  type RingSpec,
  type TileKey,
  type ViewState,
  wrapTs,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { createAtmospherePass } from '../atmosphere/pass.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { createSkyPass } from '../sky/pass.ts';
import { type SkyPresetId, skyPresetById, withLightKind } from '../sky/presets.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { generateSyntheticTile } from '../terrain/synthetic.ts';
import createTransitRidePass, { type TransitRidePass } from './pass.ts';
import {
  computeTransitRideUniformsInto,
  createTransitRidePackResult,
  TRANSIT_REDUCED_MOTION_HZ,
  TRANSIT_RIDE_FLAG,
  TRANSIT_RIDE_UNIFORM_FLOATS,
  TRANSIT_WCAG_MAX_FLICKER_HZ,
  type TransitRideDirection,
  type TransitRideInput,
  type TransitRidePackResult,
  type TransitRidePhase,
} from './types.ts';

export type TransitRideWorkbenchPresetId =
  | 'idle-dormant'
  | 'surface-spinward'
  | 'surface-antispinward'
  | 'cross-ring-chord'
  | 'rim-express-weightless'
  | 'wcag-flicker-clamp';

export type TransitRideLightKind = 'squares' | 'orbital' | 'artificial';

export interface TransitRideCameraPose {
  ts0: number;
  s: number;
  u: number;
  h: number;
  yaw: number;
  pitch: number;
  fovRad: number;
}

export interface TransitRideWorkbenchPreset {
  readonly id: TransitRideWorkbenchPresetId;
  readonly label: string;
  readonly summary: string;
  readonly telemetry: TransitRideInput;
  readonly ringPreset: SkyPresetId;
  readonly lightKind: TransitRideLightKind;
  readonly timeFrac: number;
  readonly camera: TransitRideCameraPose;
}

export const TRANSIT_RIDE_WORKBENCH_PRESETS: readonly TransitRideWorkbenchPreset[] = [
  {
    id: 'idle-dormant',
    label: 'Idle Station (0 Draw)',
    summary: 'Dormant phase outside transit capsule: pass skips GPU encoding at zero draw cost.',
    telemetry: {
      phase: 'idle',
      direction: 'spinward',
      isRimExpress: false,
      progress: 0,
      visualSpeedMps: 0,
      effectiveG: 1,
      weightless: false,
      altitudeM: 2,
      flicker: {
        sunVisible: 1,
        flickerHz: 0,
        bandPhase: 0,
        safePulseGain: 0,
        epilepsySafeClamped: true,
      },
    },
    ringPreset: 'tuned',
    lightKind: 'squares',
    timeFrac: 0.45,
    camera: { ts0: 0, s: 20, u: 0, h: 12, yaw: 0, pitch: 0.06, fovRad: 1.05 },
  },
  {
    id: 'surface-spinward',
    label: 'Surface Express Spinward',
    summary:
      'Sub-surface spinward magnetic tube (420 km/s visual, 1.0g, steady shadow-plate beat).',
    telemetry: {
      phase: 'riding',
      direction: 'spinward',
      isRimExpress: false,
      progress: 0.32,
      visualSpeedMps: 420_000,
      effectiveG: 1.0,
      weightless: false,
      altitudeM: -35,
      flicker: {
        sunVisible: 0.9,
        flickerHz: 1.8,
        bandPhase: 0.2,
        safePulseGain: 0.85,
        epilepsySafeClamped: true,
      },
    },
    ringPreset: 'great',
    lightKind: 'squares',
    timeFrac: 0.35,
    camera: { ts0: 0, s: 120, u: 0, h: 18, yaw: 0, pitch: 0.14, fovRad: 1.15 },
  },
  {
    id: 'surface-antispinward',
    label: 'Anti-Spinward Counter-Tube',
    summary: 'Reverse spin velocity (680 km/s visual, 0.85g) reversing capsule streak parallax.',
    telemetry: {
      phase: 'riding',
      direction: 'anti-spinward',
      isRimExpress: false,
      progress: 0.56,
      visualSpeedMps: 680_000,
      effectiveG: 0.85,
      weightless: false,
      altitudeM: -120,
      flicker: {
        sunVisible: 0.85,
        flickerHz: 2.2,
        bandPhase: 0.45,
        safePulseGain: 0.9,
        epilepsySafeClamped: true,
      },
    },
    ringPreset: 'great',
    lightKind: 'squares',
    timeFrac: 0.52,
    camera: { ts0: 0, s: 240, u: 0, h: 24, yaw: Math.PI * 0.02, pitch: 0.12, fovRad: 1.15 },
  },
  {
    id: 'cross-ring-chord',
    label: 'Cross-Ring Width Chord',
    summary: 'High-altitude cross-ring span transit (950 km/s, 42 km arch view, 0.35g transition).',
    telemetry: {
      phase: 'riding',
      direction: 'cross-ring',
      isRimExpress: false,
      progress: 0.5,
      visualSpeedMps: 950_000,
      effectiveG: 0.35,
      weightless: false,
      altitudeM: 42_000,
      flicker: {
        sunVisible: 0.95,
        flickerHz: 2.0,
        bandPhase: 0.1,
        safePulseGain: 0.75,
        epilepsySafeClamped: true,
      },
    },
    ringPreset: 'great',
    lightKind: 'squares',
    timeFrac: 0.48,
    camera: { ts0: 0, s: 500, u: 2500, h: 42_000, yaw: Math.PI * 0.5, pitch: -0.08, fovRad: 1.2 },
  },
  {
    id: 'rim-express-weightless',
    label: 'Rim Express (Weightless 0g)',
    summary: 'Weightless wall-top rim vacuum express (1,250 km/s, sky rim-halo shimmer active).',
    telemetry: {
      phase: 'riding',
      direction: 'spinward',
      isRimExpress: true,
      progress: 0.74,
      visualSpeedMps: 1_250_000,
      effectiveG: 0.0,
      weightless: true,
      altitudeM: 920_000,
      flicker: {
        sunVisible: 1.0,
        flickerHz: 2.4,
        bandPhase: 0.65,
        safePulseGain: 1.0,
        epilepsySafeClamped: true,
      },
    },
    ringPreset: 'great',
    lightKind: 'squares',
    timeFrac: 0.25,
    camera: { ts0: 0, s: 1200, u: 0, h: 65_000, yaw: 0.05, pitch: 0.22, fovRad: 1.22 },
  },
  {
    id: 'wcag-flicker-clamp',
    label: 'WCAG Flicker Safety Clamp',
    summary:
      'Stress-tests raw 24 Hz shadow-plate strobe: clamped <= 2.5 Hz normal / <= 1.5 Hz reduced.',
    telemetry: {
      phase: 'riding',
      direction: 'anti-spinward',
      isRimExpress: true,
      progress: 0.45,
      visualSpeedMps: 1_400_000,
      effectiveG: 0.05,
      weightless: true,
      altitudeM: 180_000,
      flicker: {
        sunVisible: 1.0,
        flickerHz: 24.0,
        bandPhase: 0.3,
        safePulseGain: 1.8,
        epilepsySafeClamped: false,
      },
    },
    ringPreset: 'great',
    lightKind: 'squares',
    timeFrac: 0.62,
    camera: { ts0: 0, s: 800, u: 0, h: 36_000, yaw: -0.05, pitch: 0.16, fovRad: 1.18 },
  },
];

const PRESET_MAP: Readonly<Record<TransitRideWorkbenchPresetId, TransitRideWorkbenchPreset>> =
  Object.fromEntries(TRANSIT_RIDE_WORKBENCH_PRESETS.map((p) => [p.id, p])) as Record<
    TransitRideWorkbenchPresetId,
    TransitRideWorkbenchPreset
  >;

export function listTransitRideWorkbenchPresets(): readonly TransitRideWorkbenchPreset[] {
  return TRANSIT_RIDE_WORKBENCH_PRESETS;
}

export function transitRideWorkbenchPresetById(
  id: TransitRideWorkbenchPresetId,
): TransitRideWorkbenchPreset {
  return PRESET_MAP[id];
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function wrapYaw(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  let r = (rad + Math.PI) % (Math.PI * 2);
  if (r < 0) r += Math.PI * 2;
  return r - Math.PI;
}

function cloneRide(input: TransitRideInput): TransitRideInput {
  return {
    ...input,
    flicker: { ...input.flicker },
  };
}

export interface TransitRideTelemetryOverride {
  readonly phase?: TransitRidePhase;
  readonly direction?: TransitRideDirection;
  readonly isRimExpress?: boolean;
  readonly progress?: number;
  readonly visualSpeedMps?: number;
  readonly effectiveG?: number;
  readonly weightless?: boolean;
  readonly altitudeM?: number;
  readonly sunVisible?: number;
  readonly flickerHz?: number;
  readonly bandPhase?: number;
  readonly safePulseGain?: number;
}

export interface TransitRidePassTarget {
  lastActive: boolean;
  lastCoalesced: boolean;
  lastSpeedNorm: number;
  lastClampedFlickerHz: number;
  setRing(ring: RingSpec): void;
  setRideTelemetry(telemetry: TransitRideInput | null): void;
  setReducedMotion(reduced: boolean): void;
}

export interface TransitRideWorkbenchSnapshot {
  readonly preset: TransitRideWorkbenchPresetId;
  readonly quality: Quality;
  readonly reducedMotion: boolean;
  readonly autoAdvanceProgress: boolean;
  readonly lightKind: TransitRideLightKind;
  readonly timeFrac: number;
  readonly telemetry: TransitRideInput;
  readonly packed: TransitRidePackResult;
  readonly wcagMaxHz: number;
  readonly simTimeS: number;
  readonly effectiveTimeS: number;
  readonly camera: TransitRideCameraPose;
}

export interface TransitRideWorkbenchQuery {
  readonly preset?: TransitRideWorkbenchPresetId;
  readonly phase?: TransitRidePhase;
  readonly direction?: TransitRideDirection;
  readonly isRimExpress?: boolean;
  readonly progress?: number;
  readonly visualSpeedMps?: number;
  readonly flickerHz?: number;
  readonly lightKind?: TransitRideLightKind;
  readonly timeFrac?: number;
  readonly reducedMotion?: boolean;
  readonly quality?: Quality;
  readonly ringPreset?: SkyPresetId;
  readonly hud?: boolean;
}

const VALID_RING_PRESETS: readonly SkyPresetId[] = ['great', 'orbital', 'tuned', 'small', 'bishop'];

export function parseTransitRideWorkbenchQuery(search: string): TransitRideWorkbenchQuery {
  const qs = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
  const rawPreset = qs.get('preset');
  const preset =
    rawPreset && rawPreset in PRESET_MAP ? (rawPreset as TransitRideWorkbenchPresetId) : undefined;
  const rawPhase = qs.get('phase');
  const phase: TransitRidePhase | undefined =
    rawPhase === 'idle' || rawPhase === 'riding' ? rawPhase : undefined;
  const rawDir = qs.get('direction');
  const direction: TransitRideDirection | undefined =
    rawDir === 'spinward' || rawDir === 'anti-spinward' || rawDir === 'cross-ring'
      ? rawDir
      : undefined;
  const rawRim = qs.get('rim');
  const isRimExpress =
    rawRim === '1' || rawRim === 'true'
      ? true
      : rawRim === '0' || rawRim === 'false'
        ? false
        : undefined;
  const rawProg = qs.get('progress');
  const progress =
    rawProg !== null && rawProg !== '' && Number.isFinite(Number(rawProg))
      ? clamp(Number(rawProg), 0, 1)
      : undefined;
  const rawSpeed = qs.get('speed');
  const visualSpeedMps =
    rawSpeed !== null && rawSpeed !== '' && Number.isFinite(Number(rawSpeed))
      ? Math.max(0, Number(rawSpeed))
      : undefined;
  const rawFlicker = qs.get('flickerHz');
  const flickerHz =
    rawFlicker !== null && rawFlicker !== '' && Number.isFinite(Number(rawFlicker))
      ? Math.max(0, Number(rawFlicker))
      : undefined;
  const rawLight = qs.get('light');
  const lightKind =
    rawLight === 'squares' || rawLight === 'orbital' || rawLight === 'artificial'
      ? rawLight
      : undefined;
  const rawTimeFrac = qs.get('timeFrac');
  const timeFrac =
    rawTimeFrac !== null && rawTimeFrac !== '' && Number.isFinite(Number(rawTimeFrac))
      ? ((Number(rawTimeFrac) % 1) + 1) % 1
      : undefined;
  const rawReduced = qs.get('reducedMotion');
  const reducedMotion =
    rawReduced === '1' || rawReduced === 'true'
      ? true
      : rawReduced === '0' || rawReduced === 'false'
        ? false
        : undefined;
  const rawTier = qs.get('tier') ?? qs.get('quality');
  const quality: Quality | undefined =
    rawTier === 'high' || rawTier === 'hero'
      ? 'high'
      : rawTier === 'low' || rawTier === 'laptop'
        ? 'low'
        : undefined;
  const rawRing = qs.get('ring');
  const ringPreset = VALID_RING_PRESETS.includes(rawRing as SkyPresetId)
    ? (rawRing as SkyPresetId)
    : undefined;
  const rawHud = qs.get('hud');
  const hud = rawHud === '0' ? false : rawHud === '1' ? true : undefined;

  return {
    preset,
    phase,
    direction,
    isRimExpress,
    progress,
    visualSpeedMps,
    flickerHz,
    lightKind,
    timeFrac,
    reducedMotion,
    quality,
    ringPreset,
    hud,
  };
}

export interface TransitRideWorkbenchControllerOptions {
  readonly ring?: RingSpec;
  readonly preset?: TransitRideWorkbenchPresetId;
  readonly quality?: Quality;
  readonly reducedMotion?: boolean;
  readonly autoAdvanceProgress?: boolean;
  readonly onChange?: (snapshot: TransitRideWorkbenchSnapshot) => void;
}

export interface TransitRideWorkbenchController {
  snapshot(): TransitRideWorkbenchSnapshot;
  applyPreset(id: TransitRideWorkbenchPresetId): TransitRideWorkbenchSnapshot;
  setQuality(quality: Quality): TransitRideWorkbenchSnapshot;
  setRing(ring: RingSpec): TransitRideWorkbenchSnapshot;
  setLighting(opts: {
    readonly kind?: TransitRideLightKind;
    readonly timeFrac?: number;
  }): TransitRideWorkbenchSnapshot;
  setTelemetryOverride(patch: TransitRideTelemetryOverride): TransitRideWorkbenchSnapshot;
  setAutoAdvanceProgress(enabled: boolean): TransitRideWorkbenchSnapshot;
  setReducedMotion(reduced: boolean): TransitRideWorkbenchSnapshot;
  setCamera(partial: Partial<TransitRideCameraPose>): TransitRideWorkbenchSnapshot;
  orbitCamera(deltaYawRad: number, deltaPitchRad: number): TransitRideWorkbenchSnapshot;
  stepView(dtS: number): {
    readonly viewState: ViewState;
    readonly telemetry: TransitRideInput;
    readonly packed: TransitRidePackResult;
  };
  packPreviewUniforms(): {
    readonly uniforms: Float32Array;
    readonly result: TransitRidePackResult;
    readonly effectiveTimeS: number;
  };
  formatStats(extra?: Partial<{ readonly frames: number }>): string;
  dispose(): void;
}

export function createTransitRideWorkbenchController(
  pass: TransitRidePassTarget,
  options: TransitRideWorkbenchControllerOptions = {},
): TransitRideWorkbenchController {
  let baseRing: RingSpec = options.ring ?? skyPresetById('great').spec;
  let activePresetId: TransitRideWorkbenchPresetId = options.preset ?? 'surface-spinward';
  let quality: Quality = options.quality ?? 'low';
  let reducedMotion = Boolean(options.reducedMotion);
  let autoAdvanceProgress = options.autoAdvanceProgress ?? false;
  let lightKind: TransitRideLightKind = PRESET_MAP[activePresetId].lightKind;
  let timeFrac = PRESET_MAP[activePresetId].timeFrac;
  let telemetry: TransitRideInput = cloneRide(PRESET_MAP[activePresetId].telemetry);
  let camera: TransitRideCameraPose = { ...PRESET_MAP[activePresetId].camera };
  let simTimeS = 0;
  let frozenTimeS = 0;
  let disposed = false;

  const uniformBuf = new Float32Array(TRANSIT_RIDE_UNIFORM_FLOATS);
  const packResultScratch = createTransitRidePackResult();
  let activeRing: RingSpec = baseRing;

  const packInto = (): TransitRidePackResult => {
    const t = reducedMotion ? frozenTimeS : simTimeS;
    return computeTransitRideUniformsInto(
      uniformBuf,
      telemetry,
      t,
      reducedMotion,
      packResultScratch,
    );
  };

  const syncPass = (emit = true): TransitRideWorkbenchSnapshot => {
    activeRing = withLightKind(baseRing, lightKind);
    if (!disposed) {
      pass.setRing(activeRing);
      pass.setReducedMotion(reducedMotion);
      pass.setRideTelemetry(cloneRide(telemetry));
    }
    const packed = packInto();
    const snap: TransitRideWorkbenchSnapshot = {
      preset: activePresetId,
      quality,
      reducedMotion,
      autoAdvanceProgress,
      lightKind,
      timeFrac,
      telemetry: cloneRide(telemetry),
      packed: { ...packed },
      wcagMaxHz: reducedMotion ? TRANSIT_REDUCED_MOTION_HZ : TRANSIT_WCAG_MAX_FLICKER_HZ,
      simTimeS,
      effectiveTimeS: reducedMotion ? frozenTimeS : simTimeS,
      camera: { ...camera },
    };
    if (emit && !disposed) {
      options.onChange?.(snap);
    }
    return snap;
  };

  const applyPresetInternal = (
    id: TransitRideWorkbenchPresetId,
    emit: boolean,
  ): TransitRideWorkbenchSnapshot => {
    const p = PRESET_MAP[id] ?? PRESET_MAP['surface-spinward'];
    activePresetId = p.id;
    telemetry = cloneRide(p.telemetry);
    lightKind = p.lightKind;
    timeFrac = p.timeFrac;
    if (!options.ring) {
      baseRing = skyPresetById(p.ringPreset).spec;
    }
    camera = { ...p.camera };
    return syncPass(emit);
  };

  applyPresetInternal(activePresetId, false);

  return {
    snapshot() {
      return syncPass(false);
    },
    applyPreset(id) {
      return applyPresetInternal(id, true);
    },
    setQuality(q) {
      quality = q === 'high' ? 'high' : 'low';
      return syncPass(true);
    },
    setRing(ring) {
      baseRing = ring;
      return syncPass(true);
    },
    setLighting(opts) {
      if (opts.kind) lightKind = opts.kind;
      if (opts.timeFrac !== undefined && Number.isFinite(opts.timeFrac)) {
        timeFrac = ((opts.timeFrac % 1) + 1) % 1;
      }
      return syncPass(true);
    },
    setTelemetryOverride(patch) {
      const nextG =
        patch.effectiveG !== undefined && Number.isFinite(patch.effectiveG)
          ? clamp(patch.effectiveG, 0, 3)
          : telemetry.effectiveG;
      const nextFlickerHz =
        patch.flickerHz !== undefined && Number.isFinite(patch.flickerHz)
          ? Math.max(0, patch.flickerHz)
          : telemetry.flicker.flickerHz;
      telemetry = {
        phase: patch.phase ?? telemetry.phase,
        direction: patch.direction ?? telemetry.direction,
        isRimExpress: patch.isRimExpress ?? telemetry.isRimExpress,
        progress:
          patch.progress !== undefined && Number.isFinite(patch.progress)
            ? clamp(patch.progress, 0, 1)
            : telemetry.progress,
        visualSpeedMps:
          patch.visualSpeedMps !== undefined && Number.isFinite(patch.visualSpeedMps)
            ? Math.max(0, patch.visualSpeedMps)
            : telemetry.visualSpeedMps,
        effectiveG: nextG,
        weightless:
          patch.weightless !== undefined
            ? patch.weightless
            : patch.effectiveG !== undefined
              ? nextG <= 0.05
              : telemetry.weightless,
        altitudeM:
          patch.altitudeM !== undefined && Number.isFinite(patch.altitudeM)
            ? patch.altitudeM
            : telemetry.altitudeM,
        flicker: {
          sunVisible:
            patch.sunVisible !== undefined && Number.isFinite(patch.sunVisible)
              ? clamp(patch.sunVisible, 0, 1)
              : telemetry.flicker.sunVisible,
          flickerHz: nextFlickerHz,
          bandPhase:
            patch.bandPhase !== undefined && Number.isFinite(patch.bandPhase)
              ? ((patch.bandPhase % 1) + 1) % 1
              : telemetry.flicker.bandPhase,
          safePulseGain:
            patch.safePulseGain !== undefined && Number.isFinite(patch.safePulseGain)
              ? clamp(patch.safePulseGain, 0, 2)
              : telemetry.flicker.safePulseGain,
          epilepsySafeClamped: nextFlickerHz <= TRANSIT_WCAG_MAX_FLICKER_HZ,
        },
      };
      return syncPass(true);
    },
    setAutoAdvanceProgress(enabled) {
      autoAdvanceProgress = Boolean(enabled);
      return syncPass(true);
    },
    setReducedMotion(reduced) {
      const next = Boolean(reduced);
      if (next && !reducedMotion) {
        frozenTimeS = simTimeS;
      } else if (!next && reducedMotion) {
        simTimeS = frozenTimeS;
      }
      reducedMotion = next;
      return syncPass(true);
    },
    setCamera(partial) {
      camera = {
        ts0:
          partial.ts0 !== undefined && Number.isFinite(partial.ts0)
            ? Math.trunc(partial.ts0)
            : camera.ts0,
        s: partial.s !== undefined && Number.isFinite(partial.s) ? partial.s : camera.s,
        u: partial.u !== undefined && Number.isFinite(partial.u) ? partial.u : camera.u,
        h: partial.h !== undefined && Number.isFinite(partial.h) ? partial.h : camera.h,
        yaw: partial.yaw !== undefined ? wrapYaw(partial.yaw) : camera.yaw,
        pitch:
          partial.pitch !== undefined && Number.isFinite(partial.pitch)
            ? clamp(partial.pitch, -LOOK_PITCH_LIMIT_RAD, LOOK_PITCH_LIMIT_RAD)
            : camera.pitch,
        fovRad:
          partial.fovRad !== undefined && Number.isFinite(partial.fovRad)
            ? clamp(partial.fovRad, 0.35, 2.2)
            : camera.fovRad,
      };
      return syncPass(true);
    },
    orbitCamera(deltaYawRad, deltaPitchRad) {
      const dy = Number.isFinite(deltaYawRad) ? deltaYawRad : 0;
      const dp = Number.isFinite(deltaPitchRad) ? deltaPitchRad : 0;
      camera = {
        ...camera,
        yaw: wrapYaw(camera.yaw + dy),
        pitch: clamp(camera.pitch + dp, -LOOK_PITCH_LIMIT_RAD, LOOK_PITCH_LIMIT_RAD),
      };
      return syncPass(true);
    },
    stepView(dtS) {
      const dt = Number.isFinite(dtS) && dtS >= 0 ? Math.min(dtS, 1) : 0;
      if (!reducedMotion) {
        simTimeS += dt;
        frozenTimeS = simTimeS;
        if (autoAdvanceProgress && telemetry.phase === 'riding') {
          telemetry = {
            ...telemetry,
            progress: (telemetry.progress + dt * 0.04) % 1,
          };
          if (!disposed) pass.setRideTelemetry(cloneRide(telemetry));
        }
      }
      const packed = { ...packInto() };
      const viewState = emptyViewState();
      viewState.ts0 = camera.ts0;
      viewState.s = camera.s;
      viewState.u = camera.u;
      viewState.h = camera.h;
      viewState.prevTs0 = camera.ts0;
      viewState.prevS = camera.s;
      viewState.prevU = camera.u;
      viewState.prevH = camera.h;
      viewState.yaw = camera.yaw;
      viewState.pitch = camera.pitch;
      viewState.fovRad = camera.fovRad;
      viewState.timeS = timeForDayFraction(
        activeRing,
        absS({ ts0: camera.ts0, s: camera.s, u: camera.u, h: camera.h }),
        timeFrac,
      );
      return { viewState, telemetry: cloneRide(telemetry), packed };
    },
    packPreviewUniforms() {
      const result = { ...packInto() };
      return {
        uniforms: uniformBuf,
        result,
        effectiveTimeS: reducedMotion ? frozenTimeS : simTimeS,
      };
    },
    formatStats(extra = {}) {
      const snap = syncPass(false);
      const t = snap.telemetry;
      const p = snap.packed;
      const framePart = extra.frames !== undefined ? ` frames=${extra.frames}` : '';
      return [
        `transit-ride · ${snap.preset} · ${snap.quality}${snap.reducedMotion ? ' · reduced-motion' : ''}`,
        `phase=${t.phase} dir=${t.direction} rim=${t.isRimExpress} weightless=${t.weightless} g=${t.effectiveG.toFixed(2)} prog=${t.progress.toFixed(2)}`,
        `draw=${p.shouldDraw} speedNorm=${p.speedNorm.toFixed(2)} flicker=${p.clampedFlickerHz.toFixed(2)}Hz (cap=${snap.wcagMaxHz.toFixed(1)}Hz) alpha=${p.clampedPulseAlpha.toFixed(2)} light=${snap.lightKind}@${snap.timeFrac.toFixed(2)}${framePart}`,
      ].join('\n');
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      pass.setRideTelemetry(null);
      pass.setReducedMotion(false);
    },
  };
}

export interface MountTransitRideWorkbenchOptions {
  readonly canvas: HTMLCanvasElement;
  readonly statsEl?: HTMLElement | null;
  readonly controls?: {
    readonly presetSelect?: HTMLSelectElement | null;
    readonly directionSelect?: HTMLSelectElement | null;
    readonly rimExpressCheckbox?: HTMLInputElement | null;
    readonly progressInput?: HTMLInputElement | null;
    readonly speedInput?: HTMLInputElement | null;
    readonly flickerHzInput?: HTMLInputElement | null;
    readonly lightSelect?: HTMLSelectElement | null;
    readonly timeFracInput?: HTMLInputElement | null;
    readonly qualitySelect?: HTMLSelectElement | null;
    readonly reducedMotionBtn?: HTMLButtonElement | null;
  };
  readonly querySearch?: string;
}

export interface MountedTransitRideWorkbench {
  readonly controller: TransitRideWorkbenchController;
  readonly renderer: Renderer;
  readonly pass: TransitRidePass;
  stepFrames(n: number, dtS?: number): void;
  destroy(): void;
}

function preloadSyntheticTerrain(terrainPass: TerrainPass, ring: RingSpec): void {
  const rk = computeRingKey(ring);
  for (const level of [2, 1, 0]) {
    for (let ts = -1; ts <= 1; ts++) {
      const wrappedTs = wrapTs(ts, level, ring.circumferenceM);
      for (let tu = -1; tu <= 1; tu++) {
        const key: TileKey = { level, ts: wrappedTs, tu };
        terrainPass.preloadTile(generateSyntheticTile(ring, rk, key));
      }
    }
  }
}

export async function mountTransitRideWorkbench(
  opts: MountTransitRideWorkbenchOptions,
): Promise<MountedTransitRideWorkbench> {
  const parsed = parseTransitRideWorkbenchQuery(
    opts.querySearch ?? (typeof location !== 'undefined' ? location.search : ''),
  );
  const presetSpec = PRESET_MAP[parsed.preset ?? 'surface-spinward'];
  const baseRing = parsed.ringPreset
    ? skyPresetById(parsed.ringPreset).spec
    : skyPresetById(presetSpec.ringPreset).spec;
  const pass = createTransitRidePass() as TransitRidePass;
  const terrainPass = new TerrainPass({ initialQuality: parsed.quality ?? 'low' });
  const skyPass = createSkyPass();
  const atmoPass = createAtmospherePass();
  const view = new FakeView();

  const controller = createTransitRideWorkbenchController(pass, {
    ring: baseRing,
    preset: presetSpec.id,
    quality: parsed.quality ?? 'low',
    reducedMotion: parsed.reducedMotion ?? false,
    onChange() {
      if (opts.statsEl) opts.statsEl.textContent = controller.formatStats();
    },
  });

  if (parsed.lightKind || parsed.timeFrac !== undefined) {
    controller.setLighting({ kind: parsed.lightKind, timeFrac: parsed.timeFrac });
  }
  if (
    parsed.phase !== undefined ||
    parsed.direction !== undefined ||
    parsed.isRimExpress !== undefined ||
    parsed.progress !== undefined ||
    parsed.visualSpeedMps !== undefined ||
    parsed.flickerHz !== undefined
  ) {
    controller.setTelemetryOverride({
      phase: parsed.phase,
      direction: parsed.direction,
      isRimExpress: parsed.isRimExpress,
      progress: parsed.progress,
      visualSpeedMps: parsed.visualSpeedMps,
      flickerHz: parsed.flickerHz,
    });
  }

  let destroyed = false;
  const initial = controller.snapshot();
  const initialRing = withLightKind(baseRing, initial.lightKind);

  const renderer = new Renderer({
    canvas: opts.canvas,
    view,
    flags: new Set([TRANSIT_RIDE_FLAG]),
    passes: [
      { id: 'terrain', module: { default: () => terrainPass } },
      { id: 'sky', module: { default: () => skyPass } },
      { id: 'atmosphere', module: { default: () => atmoPass } },
      { id: 'transit-ride', module: { default: () => pass, flag: TRANSIT_RIDE_FLAG } },
    ],
    quality: initial.quality,
    readable: true,
  });

  const cleanups: Array<() => void> = [];
  const win = typeof window !== 'undefined' ? window : null;

  const syncSize = (): void => {
    if (!win) return;
    const w = Math.max(1, Math.round(win.innerWidth || 1280));
    const h = Math.max(1, Math.round(win.innerHeight || 720));
    if (opts.canvas.width !== w || opts.canvas.height !== h) {
      opts.canvas.width = w;
      opts.canvas.height = h;
      renderer.resize(w, h, 1);
    }
  };
  syncSize();
  if (win) {
    win.addEventListener('resize', syncSize);
    cleanups.push(() => win.removeEventListener('resize', syncSize));
  }

  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  const onPointerDown = (e: PointerEvent) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    controller.orbitCamera(-dx * 0.005, -dy * 0.005);
  };
  const onPointerUp = () => {
    dragging = false;
  };
  if (typeof opts.canvas.addEventListener === 'function') {
    opts.canvas.addEventListener('pointerdown', onPointerDown);
    opts.canvas.addEventListener('pointermove', onPointerMove);
    opts.canvas.addEventListener('pointerup', onPointerUp);
    opts.canvas.addEventListener('pointercancel', onPointerUp);
    cleanups.push(() => {
      opts.canvas.removeEventListener('pointerdown', onPointerDown);
      opts.canvas.removeEventListener('pointermove', onPointerMove);
      opts.canvas.removeEventListener('pointerup', onPointerUp);
      opts.canvas.removeEventListener('pointercancel', onPointerUp);
    });
  }

  const ctrlDom = opts.controls;
  if (ctrlDom?.presetSelect) {
    ctrlDom.presetSelect.value = initial.preset;
    const onChange = () => {
      const next = controller.applyPreset(
        ctrlDom.presetSelect?.value as TransitRideWorkbenchPresetId,
      );
      if (ctrlDom.directionSelect) ctrlDom.directionSelect.value = next.telemetry.direction;
      if (ctrlDom.rimExpressCheckbox)
        ctrlDom.rimExpressCheckbox.checked = next.telemetry.isRimExpress;
      if (ctrlDom.progressInput) ctrlDom.progressInput.value = String(next.telemetry.progress);
      if (ctrlDom.speedInput) ctrlDom.speedInput.value = String(next.telemetry.visualSpeedMps);
      if (ctrlDom.flickerHzInput)
        ctrlDom.flickerHzInput.value = String(next.telemetry.flicker.flickerHz);
      if (ctrlDom.lightSelect) ctrlDom.lightSelect.value = next.lightKind;
      if (ctrlDom.timeFracInput) ctrlDom.timeFracInput.value = String(next.timeFrac);
    };
    ctrlDom.presetSelect.addEventListener('change', onChange);
    cleanups.push(() => ctrlDom.presetSelect?.removeEventListener('change', onChange));
  }
  if (ctrlDom?.directionSelect) {
    ctrlDom.directionSelect.value = initial.telemetry.direction;
    const onChange = () => {
      controller.setTelemetryOverride({
        direction: ctrlDom.directionSelect?.value as TransitRideDirection,
      });
    };
    ctrlDom.directionSelect.addEventListener('change', onChange);
    cleanups.push(() => ctrlDom.directionSelect?.removeEventListener('change', onChange));
  }
  if (ctrlDom?.rimExpressCheckbox) {
    ctrlDom.rimExpressCheckbox.checked = initial.telemetry.isRimExpress;
    const onChange = () => {
      controller.setTelemetryOverride({ isRimExpress: ctrlDom.rimExpressCheckbox?.checked });
    };
    ctrlDom.rimExpressCheckbox.addEventListener('change', onChange);
    cleanups.push(() => ctrlDom.rimExpressCheckbox?.removeEventListener('change', onChange));
  }
  if (ctrlDom?.progressInput) {
    ctrlDom.progressInput.value = String(initial.telemetry.progress);
    const onInput = () => {
      controller.setTelemetryOverride({ progress: Number(ctrlDom.progressInput?.value) });
    };
    ctrlDom.progressInput.addEventListener('input', onInput);
    cleanups.push(() => ctrlDom.progressInput?.removeEventListener('input', onInput));
  }
  if (ctrlDom?.speedInput) {
    ctrlDom.speedInput.value = String(initial.telemetry.visualSpeedMps);
    const onInput = () => {
      controller.setTelemetryOverride({ visualSpeedMps: Number(ctrlDom.speedInput?.value) });
    };
    ctrlDom.speedInput.addEventListener('input', onInput);
    cleanups.push(() => ctrlDom.speedInput?.removeEventListener('input', onInput));
  }
  if (ctrlDom?.flickerHzInput) {
    ctrlDom.flickerHzInput.value = String(initial.telemetry.flicker.flickerHz);
    const onInput = () => {
      controller.setTelemetryOverride({ flickerHz: Number(ctrlDom.flickerHzInput?.value) });
    };
    ctrlDom.flickerHzInput.addEventListener('input', onInput);
    cleanups.push(() => ctrlDom.flickerHzInput?.removeEventListener('input', onInput));
  }
  if (ctrlDom?.lightSelect) {
    ctrlDom.lightSelect.value = initial.lightKind;
    const onChange = () => {
      controller.setLighting({ kind: ctrlDom.lightSelect?.value as TransitRideLightKind });
    };
    ctrlDom.lightSelect.addEventListener('change', onChange);
    cleanups.push(() => ctrlDom.lightSelect?.removeEventListener('change', onChange));
  }
  if (ctrlDom?.timeFracInput) {
    ctrlDom.timeFracInput.value = String(initial.timeFrac);
    const onInput = () => {
      controller.setLighting({ timeFrac: Number(ctrlDom.timeFracInput?.value) });
    };
    ctrlDom.timeFracInput.addEventListener('input', onInput);
    cleanups.push(() => ctrlDom.timeFracInput?.removeEventListener('input', onInput));
  }
  if (ctrlDom?.qualitySelect) {
    ctrlDom.qualitySelect.value = initial.quality;
    const onChange = () => {
      const q: Quality = ctrlDom.qualitySelect?.value === 'high' ? 'high' : 'low';
      controller.setQuality(q);
      renderer.setQuality(q);
    };
    ctrlDom.qualitySelect.addEventListener('change', onChange);
    cleanups.push(() => ctrlDom.qualitySelect?.removeEventListener('change', onChange));
  }
  if (ctrlDom?.reducedMotionBtn) {
    const syncBtn = (rm: boolean) => {
      if (ctrlDom.reducedMotionBtn) {
        ctrlDom.reducedMotionBtn.textContent = `Reduced motion: ${rm ? 'ON' : 'OFF'}`;
      }
    };
    syncBtn(initial.reducedMotion);
    const onClick = () => {
      const next = controller.setReducedMotion(!controller.snapshot().reducedMotion);
      syncBtn(next.reducedMotion);
    };
    ctrlDom.reducedMotionBtn.addEventListener('click', onClick);
    cleanups.push(() => ctrlDom.reducedMotionBtn?.removeEventListener('click', onClick));
  }

  renderer.setRing(initialRing);
  const stepped = controller.stepView(0);
  view.set(stepped.viewState, true);
  await renderer.start();
  preloadSyntheticTerrain(terrainPass, initialRing);

  let rafId = 0;
  let frameCount = 0;
  const tickFrames = (n: number, dtS = 1 / 60): void => {
    for (let i = 0; i < n; i++) {
      const { viewState } = controller.stepView(dtS);
      view.set(viewState, i === 0);
      renderer.frame();
      frameCount++;
    }
    if (opts.statsEl) {
      opts.statsEl.textContent = controller.formatStats({ frames: frameCount });
    }
  };

  if (typeof requestAnimationFrame === 'function') {
    const loop = () => {
      if (destroyed) return;
      tickFrames(1, 1 / 60);
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
    cleanups.push(() => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
    });
  }

  return {
    controller,
    renderer,
    pass,
    stepFrames: tickFrames,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const fn of cleanups) fn();
      controller.dispose();
      renderer.destroy();
    },
  };
}

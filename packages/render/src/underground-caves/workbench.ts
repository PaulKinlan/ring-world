// Interactive headless-safe WebGPU workbench controller & mount harness for UndergroundCavesPass
// (`?flags=underground-caves`, #1604): shallow mouths, fungal grottos, mineral geodes, thermal
// ember seams, vacuum vs atmospheric rings, lighting/time-of-day backdrop, and reduced-motion pause.
import {
  absS,
  emptyViewState,
  type FrameContext,
  LOOK_PITCH_LIMIT_RAD,
  type Quality,
  type RenderPass,
  type RingSpec,
  type TileKey,
  type ViewState,
  wrapTs,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { createAtmospherePass } from '../atmosphere/pass.ts';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { createSkyPass } from '../sky/pass.ts';
import { type SkyPresetId, skyPresetById, withLightKind } from '../sky/presets.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { generateSyntheticTile } from '../terrain/synthetic.ts';
import {
  CAVE_GLOW_UNIFORM_FLOATS,
  type CaveGlowState,
  type CaveWrap,
  caveGlowCountForQuality,
  caveSeedToU32,
  computeCaveGlowStateInto,
  computeCaveWrapInto,
  createCaveGlowState,
  packCaveGlowUniforms,
  UNDERGROUND_CAVES_FLAG,
} from './config.ts';
import createUndergroundCavesPass, {
  type UndergroundCavesDebugOverride,
  type UndergroundCavesPass,
} from './pass.ts';

export type UndergroundCavesWorkbenchPresetId =
  | 'surface-skip'
  | 'shallow-mouth'
  | 'fungal-grotto'
  | 'mineral-geode'
  | 'ember-foundry'
  | 'vacuum-cavern'
  | 'live-context';

export type UndergroundCavesLightKind = 'squares' | 'orbital' | 'artificial';

export interface UndergroundCavesCameraPose {
  ts0: number;
  s: number;
  u: number;
  h: number;
  yaw: number;
  pitch: number;
  fovRad: number;
}

export interface UndergroundCavesWorkbenchPreset {
  readonly id: UndergroundCavesWorkbenchPresetId;
  readonly label: string;
  readonly summary: string;
  readonly surfaceHeightM: number | null;
  readonly enclosure: number;
  readonly override: UndergroundCavesDebugOverride | null;
  readonly atmosphereDensity: number | null;
  readonly oceanFraction: number | null;
  readonly lightKind: UndergroundCavesLightKind;
  readonly timeFrac: number;
  readonly camera: UndergroundCavesCameraPose;
}

export const UNDERGROUND_CAVES_WORKBENCH_PRESETS: readonly UndergroundCavesWorkbenchPreset[] = [
  {
    id: 'surface-skip',
    label: 'Above Ground Skip',
    summary: 'Open sunlight above terrain (depth < 1.2 m): pass skips GPU work at 0 draws.',
    surfaceHeightM: 12,
    enclosure: 0,
    override: null,
    atmosphereDensity: null,
    oceanFraction: null,
    lightKind: 'squares',
    timeFrac: 0.45,
    camera: { ts0: 0, s: 40, u: 0, h: 14.5, yaw: 0.12, pitch: -0.06, fovRad: 1.05 },
  },
  {
    id: 'shallow-mouth',
    label: 'Shallow Cave Mouth',
    summary:
      'Subterranean threshold (4.5 m deep, 0.45 enclosure) blending dusk mist and spore fade.',
    surfaceHeightM: 12,
    enclosure: 0.45,
    override: { depthBelowM: 4.5, enclosure: 0.45 },
    atmosphereDensity: null,
    oceanFraction: null,
    lightKind: 'squares',
    timeFrac: 0.28,
    camera: { ts0: 0, s: 46, u: -2, h: 7.5, yaw: 0.24, pitch: -0.08, fovRad: 1.08 },
  },
  {
    id: 'fungal-grotto',
    label: 'Moist Fungal Grotto',
    summary:
      'Lush moist cavern (24 m deep, high ocean fraction) highlighting emerald/teal spore haze.',
    surfaceHeightM: 18,
    enclosure: 0.92,
    override: { depthBelowM: 24, enclosure: 0.92 },
    atmosphereDensity: 1.0,
    oceanFraction: 0.85,
    lightKind: 'orbital',
    timeFrac: 0.35,
    camera: { ts0: 0, s: 64, u: 0, h: -6, yaw: 0, pitch: -0.04, fovRad: 1.1 },
  },
  {
    id: 'mineral-geode',
    label: 'Deep Mineral Geode',
    summary:
      'Mid-crust vault (48 m deep, 0.96 enclosure) dominated by crisp cyan/violet crystal veins.',
    surfaceHeightM: 20,
    enclosure: 0.96,
    override: { depthBelowM: 48, enclosure: 0.96 },
    atmosphereDensity: 1.0,
    oceanFraction: 0.3,
    lightKind: 'squares',
    timeFrac: 0.5,
    camera: { ts0: 0, s: 72, u: 4, h: -28, yaw: 0.42, pitch: -0.1, fovRad: 1.06 },
  },
  {
    id: 'ember-foundry',
    label: 'Deep Ember Rift',
    summary: 'Hot bedrock foundation seams (120 m deep, 1.0 enclosure) with thermal amber sparks.',
    surfaceHeightM: 22,
    enclosure: 1.0,
    override: { depthBelowM: 120, enclosure: 1.0 },
    atmosphereDensity: 1.0,
    oceanFraction: 0.15,
    lightKind: 'artificial',
    timeFrac: 0.65,
    camera: { ts0: 0, s: 88, u: -4, h: -98, yaw: -0.36, pitch: 0.08, fovRad: 1.12 },
  },
  {
    id: 'vacuum-cavern',
    label: 'Vacuum Ring Vein',
    summary:
      'Zero-atmosphere cavern (48 m deep, density=0): fungi extinguish while crystals persist.',
    surfaceHeightM: 16,
    enclosure: 0.95,
    override: { depthBelowM: 48, enclosure: 0.95 },
    atmosphereDensity: 0,
    oceanFraction: 0.8,
    lightKind: 'orbital',
    timeFrac: 0.15,
    camera: { ts0: 0, s: 56, u: 0, h: -32, yaw: 0, pitch: -0.06, fovRad: 1.08 },
  },
  {
    id: 'live-context',
    label: 'Live Camera Context',
    summary: 'Derives depth directly from surfaceHeightM - view.h without debug override.',
    surfaceHeightM: 18,
    enclosure: 0.88,
    override: null,
    atmosphereDensity: null,
    oceanFraction: null,
    lightKind: 'squares',
    timeFrac: 0.48,
    camera: { ts0: 0, s: 60, u: 2, h: -14, yaw: 0.18, pitch: -0.05, fovRad: 1.08 },
  },
];

const PRESET_MAP: Readonly<
  Record<UndergroundCavesWorkbenchPresetId, UndergroundCavesWorkbenchPreset>
> = Object.fromEntries(UNDERGROUND_CAVES_WORKBENCH_PRESETS.map((p) => [p.id, p])) as Record<
  UndergroundCavesWorkbenchPresetId,
  UndergroundCavesWorkbenchPreset
>;

export function listUndergroundCavesWorkbenchPresets(): readonly UndergroundCavesWorkbenchPreset[] {
  return UNDERGROUND_CAVES_WORKBENCH_PRESETS;
}

export function undergroundCavesWorkbenchPresetById(
  id: UndergroundCavesWorkbenchPresetId,
): UndergroundCavesWorkbenchPreset {
  return PRESET_MAP[id];
}

export interface UndergroundCavesPassTarget {
  lastInstanceCount: number;
  lastCoalesced: boolean;
  setRing(ring: RingSpec): void;
  setCaveContext(surfaceHeightM: number | null, enclosure?: number): void;
  setDebugOverride(override: UndergroundCavesDebugOverride | null): void;
}

export interface UndergroundCavesWorkbenchSnapshot {
  readonly preset: UndergroundCavesWorkbenchPresetId;
  readonly quality: Quality;
  readonly reducedMotion: boolean;
  readonly surfaceHeightM: number | null;
  readonly enclosure: number;
  readonly override: UndergroundCavesDebugOverride | null;
  readonly resolvedDepthBelowM: number;
  readonly resolvedEnclosure: number;
  readonly shouldDraw: boolean;
  readonly expectedInstanceCount: number;
  readonly glow: CaveGlowState;
  readonly lightKind: UndergroundCavesLightKind;
  readonly timeFrac: number;
  readonly atmosphereDensity: number;
  readonly simTimeS: number;
  readonly effectivePulseTimeS: number;
  readonly camera: UndergroundCavesCameraPose;
}

export interface UndergroundCavesWorkbenchQuery {
  readonly preset?: UndergroundCavesWorkbenchPresetId;
  readonly quality?: Quality;
  readonly depthBelowM?: number;
  readonly enclosure?: number;
  readonly surfaceHeightM?: number;
  readonly atmosphereDensity?: number;
  readonly lightKind?: UndergroundCavesLightKind;
  readonly timeFrac?: number;
  readonly reducedMotion?: boolean;
  readonly ringPreset?: SkyPresetId;
  readonly hud?: boolean;
}

const VALID_RING_PRESETS: readonly SkyPresetId[] = ['great', 'orbital', 'tuned', 'small', 'bishop'];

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

function sanitizeOptionalFinite(
  v: number | null | undefined,
  min = -Infinity,
  max = Infinity,
): number | null {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  return Math.max(min, Math.min(max, v));
}

export function deriveUndergroundCavesRingSpec(
  baseRing: RingSpec,
  opts: {
    readonly lightKind?: UndergroundCavesLightKind;
    readonly artificialCondition?: number;
    readonly atmosphereDensity?: number | null;
    readonly oceanFraction?: number | null;
  } = {},
): RingSpec {
  let next = opts.lightKind
    ? withLightKind(
        baseRing,
        opts.lightKind,
        opts.lightKind === 'artificial' && opts.artificialCondition !== undefined
          ? { condition: opts.artificialCondition }
          : undefined,
      )
    : baseRing;
  if (
    opts.atmosphereDensity !== undefined &&
    opts.atmosphereDensity !== null &&
    Number.isFinite(opts.atmosphereDensity)
  ) {
    next = {
      ...next,
      atmosphere: {
        ...next.atmosphere,
        density: Math.max(0, opts.atmosphereDensity),
      },
    };
  }
  if (
    opts.oceanFraction !== undefined &&
    opts.oceanFraction !== null &&
    Number.isFinite(opts.oceanFraction)
  ) {
    next = {
      ...next,
      oceanFraction: clamp(opts.oceanFraction, 0, 1),
    };
  }
  return next;
}

export function parseUndergroundCavesWorkbenchQuery(
  search: string,
): UndergroundCavesWorkbenchQuery {
  const qs = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
  const rawPreset = qs.get('preset');
  const preset =
    rawPreset && rawPreset in PRESET_MAP
      ? (rawPreset as UndergroundCavesWorkbenchPresetId)
      : undefined;
  const rawTier = qs.get('tier') ?? qs.get('quality');
  const quality: Quality | undefined =
    rawTier === 'high' || rawTier === 'hero'
      ? 'high'
      : rawTier === 'low' || rawTier === 'laptop'
        ? 'low'
        : undefined;
  const rawDepth = qs.get('depth');
  const depthBelowM =
    rawDepth !== null && rawDepth !== '' && Number.isFinite(Number(rawDepth))
      ? Math.max(0, Number(rawDepth))
      : undefined;
  const rawEnc = qs.get('enclosure');
  const enclosure =
    rawEnc !== null && rawEnc !== '' && Number.isFinite(Number(rawEnc))
      ? clamp(Number(rawEnc), 0, 1)
      : undefined;
  const rawSurface = qs.get('surfaceH');
  const surfaceHeightM =
    rawSurface !== null && rawSurface !== '' && Number.isFinite(Number(rawSurface))
      ? Number(rawSurface)
      : undefined;
  const rawAtmos = qs.get('atmos');
  const atmosphereDensity =
    rawAtmos !== null && rawAtmos !== '' && Number.isFinite(Number(rawAtmos))
      ? Math.max(0, Number(rawAtmos))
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
  const rawRing = qs.get('ring');
  const ringPreset = VALID_RING_PRESETS.includes(rawRing as SkyPresetId)
    ? (rawRing as SkyPresetId)
    : undefined;
  const rawHud = qs.get('hud');
  const hud = rawHud === '0' ? false : rawHud === '1' ? true : undefined;

  return {
    preset,
    quality,
    depthBelowM,
    enclosure,
    surfaceHeightM,
    atmosphereDensity,
    lightKind,
    timeFrac,
    reducedMotion,
    ringPreset,
    hud,
  };
}

export interface UndergroundCavesWorkbenchControllerOptions {
  readonly ring?: RingSpec;
  readonly preset?: UndergroundCavesWorkbenchPresetId;
  readonly quality?: Quality;
  readonly reducedMotion?: boolean;
  readonly onChange?: (snapshot: UndergroundCavesWorkbenchSnapshot) => void;
}

export interface UndergroundCavesWorkbenchController {
  snapshot(): UndergroundCavesWorkbenchSnapshot;
  applyPreset(id: UndergroundCavesWorkbenchPresetId): UndergroundCavesWorkbenchSnapshot;
  setQuality(quality: Quality): UndergroundCavesWorkbenchSnapshot;
  setRing(ring: RingSpec): UndergroundCavesWorkbenchSnapshot;
  setLighting(opts: {
    readonly kind?: UndergroundCavesLightKind;
    readonly condition?: number;
    readonly timeFrac?: number;
  }): UndergroundCavesWorkbenchSnapshot;
  setAtmosphereDensity(density: number | null): UndergroundCavesWorkbenchSnapshot;
  setSurfaceContext(opts: {
    readonly surfaceHeightM?: number | null;
    readonly enclosure?: number;
  }): UndergroundCavesWorkbenchSnapshot;
  setOverride(override: UndergroundCavesDebugOverride | null): UndergroundCavesWorkbenchSnapshot;
  nudgeDepth(deltaM: number): UndergroundCavesWorkbenchSnapshot;
  setReducedMotion(reduced: boolean): UndergroundCavesWorkbenchSnapshot;
  setCamera(partial: Partial<UndergroundCavesCameraPose>): UndergroundCavesWorkbenchSnapshot;
  orbitCamera(deltaYawRad: number, deltaPitchRad: number): UndergroundCavesWorkbenchSnapshot;
  stepView(dtS: number): { readonly viewState: ViewState; readonly state: CaveGlowState };
  packPreviewUniforms(): {
    readonly uniforms: Float32Array;
    readonly shouldDraw: boolean;
    readonly depthBelowM: number;
    readonly enclosure: number;
  };
  formatStats(stats?: Partial<{ readonly frames: number; readonly gpuMs: number }>): string;
  dispose(): void;
}

export function createUndergroundCavesWorkbenchController(
  pass: UndergroundCavesPassTarget,
  options: UndergroundCavesWorkbenchControllerOptions = {},
): UndergroundCavesWorkbenchController {
  let baseRing: RingSpec = options.ring ?? skyPresetById('tuned').spec;
  let activePresetId: UndergroundCavesWorkbenchPresetId = options.preset ?? 'fungal-grotto';
  let quality: Quality = options.quality ?? 'low';
  let reducedMotion = Boolean(options.reducedMotion);
  let lightKind: UndergroundCavesLightKind =
    baseRing.light.kind === 'orbital' || baseRing.light.kind === 'artificial'
      ? baseRing.light.kind
      : 'squares';
  let artificialCondition =
    baseRing.light.kind === 'artificial' ? baseRing.light.artificial.condition : 1;
  let atmosphereDensityOverride: number | null = null;
  let oceanFractionOverride: number | null = null;
  let timeFrac = 0.45;
  let surfaceHeightM: number | null = 18;
  let enclosure = 0.92;
  let override: UndergroundCavesDebugOverride | null = null;
  let camera: UndergroundCavesCameraPose = { ...PRESET_MAP[activePresetId].camera };
  let simTimeS = 0;
  let frozenPulseTimeS = 0;
  let disposed = false;

  const glowScratch = createCaveGlowState();
  const wrapScratch: CaveWrap = { sFrac: 0, uFrac: 0, hFrac: 0 };
  const previewUniforms = new Float32Array(CAVE_GLOW_UNIFORM_FLOATS);
  let activeRing: RingSpec = baseRing;

  const cloneGlow = (g: CaveGlowState): CaveGlowState => ({
    fungalGain: g.fungalGain,
    mineralGain: g.mineralGain,
    emberGain: g.emberGain,
    depthFactor: g.depthFactor,
    fungalRgb: [g.fungalRgb[0], g.fungalRgb[1], g.fungalRgb[2]],
    mineralRgb: [g.mineralRgb[0], g.mineralRgb[1], g.mineralRgb[2]],
    emberRgb: [g.emberRgb[0], g.emberRgb[1], g.emberRgb[2]],
  });

  const resolveMetrics = (): {
    depthBelowM: number;
    enclosure: number;
    shouldDraw: boolean;
  } => {
    const camH = Number.isFinite(camera.h) ? camera.h : 0;
    const depthBelowM =
      override?.depthBelowM !== undefined
        ? Math.max(0, override.depthBelowM)
        : surfaceHeightM !== null
          ? Math.max(0, surfaceHeightM - camH)
          : Math.max(0, -camH);
    const enc = clamp(override?.enclosure !== undefined ? override.enclosure : enclosure, 0, 1);
    computeCaveGlowStateInto(activeRing, depthBelowM, enc, glowScratch);
    const shouldDraw =
      glowScratch.fungalGain > 0.002 ||
      glowScratch.mineralGain > 0.002 ||
      glowScratch.emberGain > 0.002;
    return { depthBelowM, enclosure: enc, shouldDraw };
  };

  const syncPass = (emit = true): UndergroundCavesWorkbenchSnapshot => {
    activeRing = deriveUndergroundCavesRingSpec(baseRing, {
      lightKind,
      artificialCondition,
      atmosphereDensity: atmosphereDensityOverride,
      oceanFraction: oceanFractionOverride,
    });
    if (!disposed) {
      pass.setRing(activeRing);
      pass.setCaveContext(surfaceHeightM, enclosure);
      pass.setDebugOverride(override ? { ...override } : null);
    }
    const resolved = resolveMetrics();
    const snap: UndergroundCavesWorkbenchSnapshot = {
      preset: activePresetId,
      quality,
      reducedMotion,
      surfaceHeightM,
      enclosure,
      override: override ? { ...override } : null,
      resolvedDepthBelowM: resolved.depthBelowM,
      resolvedEnclosure: resolved.enclosure,
      shouldDraw: resolved.shouldDraw,
      expectedInstanceCount: resolved.shouldDraw ? caveGlowCountForQuality(quality) : 0,
      glow: cloneGlow(glowScratch),
      lightKind,
      timeFrac,
      atmosphereDensity: activeRing.atmosphere.density,
      simTimeS,
      effectivePulseTimeS: reducedMotion ? frozenPulseTimeS : simTimeS,
      camera: { ...camera },
    };
    if (emit && !disposed) {
      options.onChange?.(snap);
    }
    return snap;
  };

  const applyPresetInternal = (
    id: UndergroundCavesWorkbenchPresetId,
    emit: boolean,
  ): UndergroundCavesWorkbenchSnapshot => {
    const p = PRESET_MAP[id] ?? PRESET_MAP['fungal-grotto'];
    activePresetId = p.id;
    surfaceHeightM = p.surfaceHeightM;
    enclosure = p.enclosure;
    override = p.override ? { ...p.override } : null;
    atmosphereDensityOverride = p.atmosphereDensity;
    oceanFractionOverride = p.oceanFraction;
    lightKind = p.lightKind;
    timeFrac = p.timeFrac;
    camera = { ...p.camera };
    return syncPass(emit);
  };

  applyPresetInternal(activePresetId, false);

  return {
    snapshot(): UndergroundCavesWorkbenchSnapshot {
      return syncPass(false);
    },
    applyPreset(id) {
      return applyPresetInternal(id, true);
    },
    setQuality(nextQuality) {
      quality = nextQuality === 'high' ? 'high' : 'low';
      return syncPass(true);
    },
    setRing(ring) {
      baseRing = ring;
      lightKind =
        ring.light.kind === 'orbital' || ring.light.kind === 'artificial'
          ? ring.light.kind
          : 'squares';
      if (ring.light.kind === 'artificial') {
        artificialCondition = ring.light.artificial.condition;
      }
      return syncPass(true);
    },
    setLighting(opts) {
      if (opts.kind) lightKind = opts.kind;
      if (opts.condition !== undefined && Number.isFinite(opts.condition)) {
        artificialCondition = clamp(opts.condition, 0, 1);
      }
      if (opts.timeFrac !== undefined && Number.isFinite(opts.timeFrac)) {
        timeFrac = ((opts.timeFrac % 1) + 1) % 1;
      }
      return syncPass(true);
    },
    setAtmosphereDensity(density) {
      atmosphereDensityOverride = sanitizeOptionalFinite(density, 0, 4);
      return syncPass(true);
    },
    setSurfaceContext(opts) {
      if (opts.surfaceHeightM !== undefined) {
        surfaceHeightM = sanitizeOptionalFinite(opts.surfaceHeightM, -2000, 50_000);
      }
      if (opts.enclosure !== undefined && Number.isFinite(opts.enclosure)) {
        enclosure = clamp(opts.enclosure, 0, 1);
      }
      return syncPass(true);
    },
    setOverride(nextOverride) {
      if (nextOverride === null) {
        override = null;
      } else {
        const d =
          nextOverride.depthBelowM !== undefined && Number.isFinite(nextOverride.depthBelowM)
            ? Math.max(0, nextOverride.depthBelowM)
            : undefined;
        const e =
          nextOverride.enclosure !== undefined && Number.isFinite(nextOverride.enclosure)
            ? clamp(nextOverride.enclosure, 0, 1)
            : undefined;
        override =
          d === undefined && e === undefined
            ? null
            : {
                ...(d !== undefined ? { depthBelowM: d } : {}),
                ...(e !== undefined ? { enclosure: e } : {}),
              };
      }
      return syncPass(true);
    },
    nudgeDepth(deltaM) {
      if (!Number.isFinite(deltaM)) return syncPass(false);
      const current = override?.depthBelowM ?? Math.max(0, (surfaceHeightM ?? 0) - camera.h);
      const nextDepth = clamp(current + deltaM, 0, 500);
      override = {
        depthBelowM: nextDepth,
        enclosure: override?.enclosure ?? enclosure,
      };
      camera = { ...camera, h: (surfaceHeightM ?? 0) - nextDepth };
      return syncPass(true);
    },
    setReducedMotion(reduced) {
      const next = Boolean(reduced);
      if (next && !reducedMotion) {
        frozenPulseTimeS = simTimeS;
      } else if (!next && reducedMotion) {
        simTimeS = frozenPulseTimeS;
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
        frozenPulseTimeS = simTimeS;
      }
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
      const camAbsS = absS({ ts0: camera.ts0, s: camera.s, u: camera.u, h: camera.h });
      const effectivePulseTimeS = reducedMotion ? frozenPulseTimeS : simTimeS;
      // Keep sun illumination fixed by timeFrac while pulse animates on reduced-motion-aware clock.
      viewState.timeS = timeForDayFraction(activeRing, camAbsS, timeFrac) + effectivePulseTimeS * 0;
      return {
        viewState,
        state: cloneGlow(glowScratch),
      };
    },
    packPreviewUniforms() {
      const resolved = resolveMetrics();
      const camAbsS = absS({ ts0: camera.ts0, s: camera.s, u: camera.u, h: camera.h });
      const pulseTimeS = reducedMotion ? frozenPulseTimeS : simTimeS;
      computeCaveWrapInto(camAbsS, camera.u, camera.h, wrapScratch);
      packCaveGlowUniforms(
        previewUniforms,
        wrapScratch,
        camera.yaw,
        camera.pitch,
        pulseTimeS,
        caveSeedToU32(activeRing.seed),
        glowScratch,
      );
      return {
        uniforms: previewUniforms,
        shouldDraw: resolved.shouldDraw,
        depthBelowM: resolved.depthBelowM,
        enclosure: resolved.enclosure,
      };
    },
    formatStats(extra = {}) {
      const snap = syncPass(false);
      const g = snap.glow;
      const gpuPart =
        extra.gpuMs !== undefined && Number.isFinite(extra.gpuMs)
          ? ` gpu=${extra.gpuMs.toFixed(3)}ms`
          : '';
      const framePart = extra.frames !== undefined ? ` frames=${extra.frames}` : '';
      return [
        `underground-caves · ${snap.preset} · ${snap.quality}${snap.reducedMotion ? ' · reduced-motion' : ''}`,
        `depth=${snap.resolvedDepthBelowM.toFixed(1)}m enc=${snap.resolvedEnclosure.toFixed(2)} atmos=${snap.atmosphereDensity.toFixed(2)} light=${snap.lightKind}@${snap.timeFrac.toFixed(2)}`,
        `gains: fungal=${g.fungalGain.toFixed(2)} mineral=${g.mineralGain.toFixed(2)} ember=${g.emberGain.toFixed(2)} inst=${pass.lastInstanceCount} (exp=${snap.expectedInstanceCount})${framePart}${gpuPart}`,
      ].join('\n');
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      pass.setDebugOverride(null);
      pass.setCaveContext(null, 0);
    },
  };
}

class CaveBackdropPass implements RenderPass {
  readonly name = 'underground-caves-backdrop';
  readonly order = 190;
  readonly prepassKind = 'opaque' as const;
  coalesce = true;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #params: GPUBuffer | null = null;
  #bg: GPUBindGroup | null = null;
  readonly #data = new Float32Array(4);
  enclosure = 0.85;
  depthFactor = 0.4;

  async init(device: GPUDevice): Promise<void> {
    this.#device = device;
    const layout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
    });
    const mod = device.createShaderModule({
      label: 'caves-wb.backdrop',
      code: /* wgsl */ `
        @group(0) @binding(0) var<uniform> p: vec4<f32>;
        @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
          let x = f32((i << 1u) & 2u) * 2.0 - 1.0;
          let y = f32(i & 2u) * 2.0 - 1.0;
          return vec4<f32>(x, y, 0.0, 1.0);
        }
        @fragment fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
          let enc = clamp(p.x, 0.0, 1.0);
          let df = clamp(p.y, 0.0, 1.0);
          let v = clamp(pos.y * 0.0012, 0.0, 1.0);
          let openSky = mix(vec3<f32>(0.10, 0.16, 0.28), vec3<f32>(0.36, 0.54, 0.72), 1.0 - v);
          let cavernStone = mix(vec3<f32>(0.015, 0.018, 0.028), vec3<f32>(0.035, 0.03, 0.045), 1.0 - df);
          return vec4<f32>(mix(openSky, cavernStone, enc), 1.0);
        }
      `,
    });
    this.#pipeline = await device.createRenderPipelineAsync({
      label: 'caves-wb.backdrop',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module: mod, entryPoint: 'vs' },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
    });
    this.#params = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.#bg = device.createBindGroup({
      layout,
      entries: [{ binding: 0, resource: { buffer: this.#params } }],
    });
  }

  setRing(): void {}

  encode(ctx: FrameContext): void {
    if (!this.#device || !this.#pipeline || !this.#params || !this.#bg) return;
    this.#data[0] = this.enclosure;
    this.#data[1] = this.depthFactor;
    this.#device.queue.writeBuffer(this.#params, 0, this.#data);
    const rp = ctx.encoder.beginRenderPass({
      label: 'caves-wb.backdrop',
      colorAttachments: [
        {
          view: ctx.colorView,
          clearValue: { r: 0.01, g: 0.015, b: 0.025, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    rp.setPipeline(this.#pipeline);
    rp.setBindGroup(0, this.#bg);
    rp.draw(3);
    rp.end();
  }

  destroy(): void {
    this.#params?.destroy();
    this.#params = null;
    this.#pipeline = null;
    this.#bg = null;
    this.#device = null;
  }
}

export interface MountUndergroundCavesWorkbenchOptions {
  readonly canvas: HTMLCanvasElement;
  readonly statsEl?: HTMLElement | null;
  readonly controls?: {
    readonly presetSelect?: HTMLSelectElement | null;
    readonly qualitySelect?: HTMLSelectElement | null;
    readonly lightSelect?: HTMLSelectElement | null;
    readonly depthInput?: HTMLInputElement | null;
    readonly enclosureInput?: HTMLInputElement | null;
    readonly atmosInput?: HTMLInputElement | null;
    readonly timeFracInput?: HTMLInputElement | null;
    readonly reducedMotionBtn?: HTMLButtonElement | null;
  };
  readonly querySearch?: string;
}

export interface MountedUndergroundCavesWorkbench {
  readonly controller: UndergroundCavesWorkbenchController;
  readonly renderer: Renderer;
  readonly pass: UndergroundCavesPass;
  stepFrames(n: number, dtS?: number): void;
  destroy(): void;
}

function preloadSyntheticCaveTerrain(terrainPass: TerrainPass, ring: RingSpec): void {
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

export async function mountUndergroundCavesWorkbench(
  opts: MountUndergroundCavesWorkbenchOptions,
): Promise<MountedUndergroundCavesWorkbench> {
  const parsed = parseUndergroundCavesWorkbenchQuery(
    opts.querySearch ?? (typeof location !== 'undefined' ? location.search : ''),
  );
  const baseRing = parsed.ringPreset ? skyPresetById(parsed.ringPreset).spec : debugRing();
  const cavesPass = createUndergroundCavesPass() as UndergroundCavesPass;
  const backdrop = new CaveBackdropPass();
  const terrainPass = new TerrainPass({ initialQuality: parsed.quality ?? 'low' });
  const skyPass = createSkyPass();
  const atmoPass = createAtmospherePass();
  const view = new FakeView();

  const controller = createUndergroundCavesWorkbenchController(cavesPass, {
    ring: baseRing,
    preset: parsed.preset ?? 'fungal-grotto',
    quality: parsed.quality ?? 'low',
    reducedMotion: parsed.reducedMotion ?? false,
    onChange(snap) {
      backdrop.enclosure = snap.resolvedEnclosure;
      backdrop.depthFactor = snap.glow.depthFactor;
      if (opts.statsEl) {
        opts.statsEl.textContent = controller.formatStats();
      }
    },
  });

  if (parsed.lightKind || parsed.timeFrac !== undefined) {
    controller.setLighting({ kind: parsed.lightKind, timeFrac: parsed.timeFrac });
  }
  if (parsed.atmosphereDensity !== undefined) {
    controller.setAtmosphereDensity(parsed.atmosphereDensity);
  }
  if (parsed.surfaceHeightM !== undefined) {
    controller.setSurfaceContext({ surfaceHeightM: parsed.surfaceHeightM });
  }
  if (parsed.depthBelowM !== undefined || parsed.enclosure !== undefined) {
    controller.setOverride({
      ...(parsed.depthBelowM !== undefined ? { depthBelowM: parsed.depthBelowM } : {}),
      ...(parsed.enclosure !== undefined ? { enclosure: parsed.enclosure } : {}),
    });
  }

  let destroyed = false;
  const initial = controller.snapshot();
  const initialRing = deriveUndergroundCavesRingSpec(baseRing, {
    lightKind: initial.lightKind,
    atmosphereDensity: initial.atmosphereDensity,
  });

  const renderer = new Renderer({
    canvas: opts.canvas,
    view,
    flags: new Set([UNDERGROUND_CAVES_FLAG]),
    passes: [
      { id: 'caves-wb-backdrop', module: { default: () => backdrop } },
      { id: 'terrain', module: { default: () => terrainPass } },
      { id: 'sky', module: { default: () => skyPass } },
      { id: 'atmosphere', module: { default: () => atmoPass } },
      {
        id: 'underground-caves',
        module: { default: () => cavesPass, flag: UNDERGROUND_CAVES_FLAG },
      },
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

  // Interactive pointer orbit on canvas.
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
        ctrlDom.presetSelect?.value as UndergroundCavesWorkbenchPresetId,
      );
      if (ctrlDom.depthInput) ctrlDom.depthInput.value = String(next.resolvedDepthBelowM);
      if (ctrlDom.enclosureInput) ctrlDom.enclosureInput.value = String(next.resolvedEnclosure);
      if (ctrlDom.atmosInput) ctrlDom.atmosInput.value = String(next.atmosphereDensity);
      if (ctrlDom.lightSelect) ctrlDom.lightSelect.value = next.lightKind;
      if (ctrlDom.timeFracInput) ctrlDom.timeFracInput.value = String(next.timeFrac);
    };
    ctrlDom.presetSelect.addEventListener('change', onChange);
    cleanups.push(() => ctrlDom.presetSelect?.removeEventListener('change', onChange));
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
  if (ctrlDom?.lightSelect) {
    ctrlDom.lightSelect.value = initial.lightKind;
    const onChange = () => {
      controller.setLighting({
        kind: ctrlDom.lightSelect?.value as UndergroundCavesLightKind,
      });
    };
    ctrlDom.lightSelect.addEventListener('change', onChange);
    cleanups.push(() => ctrlDom.lightSelect?.removeEventListener('change', onChange));
  }
  if (ctrlDom?.depthInput) {
    ctrlDom.depthInput.value = String(initial.resolvedDepthBelowM);
    const onInput = () => {
      controller.setOverride({
        depthBelowM: Number(ctrlDom.depthInput?.value),
        enclosure: controller.snapshot().resolvedEnclosure,
      });
    };
    ctrlDom.depthInput.addEventListener('input', onInput);
    cleanups.push(() => ctrlDom.depthInput?.removeEventListener('input', onInput));
  }
  if (ctrlDom?.enclosureInput) {
    ctrlDom.enclosureInput.value = String(initial.resolvedEnclosure);
    const onInput = () => {
      controller.setOverride({
        depthBelowM: controller.snapshot().resolvedDepthBelowM,
        enclosure: Number(ctrlDom.enclosureInput?.value),
      });
    };
    ctrlDom.enclosureInput.addEventListener('input', onInput);
    cleanups.push(() => ctrlDom.enclosureInput?.removeEventListener('input', onInput));
  }
  if (ctrlDom?.atmosInput) {
    ctrlDom.atmosInput.value = String(initial.atmosphereDensity);
    const onInput = () => {
      controller.setAtmosphereDensity(Number(ctrlDom.atmosInput?.value));
    };
    ctrlDom.atmosInput.addEventListener('input', onInput);
    cleanups.push(() => ctrlDom.atmosInput?.removeEventListener('input', onInput));
  }
  if (ctrlDom?.timeFracInput) {
    ctrlDom.timeFracInput.value = String(initial.timeFrac);
    const onInput = () => {
      controller.setLighting({ timeFrac: Number(ctrlDom.timeFracInput?.value) });
    };
    ctrlDom.timeFracInput.addEventListener('input', onInput);
    cleanups.push(() => ctrlDom.timeFracInput?.removeEventListener('input', onInput));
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
  preloadSyntheticCaveTerrain(terrainPass, initialRing);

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
    pass: cavesPass,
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

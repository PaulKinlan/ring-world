import {
  type AudioDirector,
  DEFAULT_CATEGORY_GAINS,
  habitatProfileFromRing,
  type MusicBloomKind,
} from '@arcward/audio';
import type { LightSample, RingPos, RingSpec } from '@arcward/core';
import type { RingContext } from '@arcward/worldgen';
import type { App } from '../../app.ts';
import { AUDIO_A11Y_STORAGE_KEY, type AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import { createEarnedMomentTracker, type EarnedMomentTracker } from '../../audio/moments.ts';
import type {
  AttachAudioDirectorOptions,
  LightModuleLike,
  WorldgenHeightLike,
} from '../options.ts';
import { createEclipseTracker, type EclipseTracker, ringSpecToHabitatRing } from '../types.ts';
import type { EngineInputs } from './context.ts';

/** Mutable per-attachment session bookkeeping shared across director event bridges and pollers. */
export interface DirectorSessionState {
  lastBloom: MusicBloomKind | null;
  stormDuck: number;
  hasUndergroundCaveAcoustics: boolean;
  maglevWasArrived: boolean;
  maglevWasMoving: boolean;
  soaringWasInThermal: boolean;
  soaringWasInCloud: boolean;
  excavationLastDigMs: number;
  lastDigPanelOpen: boolean | undefined;
  lastAutoThunderMs: number;
  lastBiomeOptionB: boolean;
  lastBiomeSubmerged: boolean;
  prevViewPos: RingPos | null;
  prevViewYawRad: number | null;
  prevViewTimeMs: number | null;
  lastTimeS: number;
  hasSimTime: boolean;
  repairedMask: number;
  momentTracker: EarnedMomentTracker;
  eclipseTracker: EclipseTracker;
  lightMod: LightModuleLike | null;
  lightScratch: LightSample | null;
  worldgenMod: WorldgenHeightLike | null;
  cachedSpec: RingSpec | undefined;
  cachedWorldCtx: RingContext | null;
}

/** Dispatches a synthetic or CustomEvent to `doc`, isolating headless/stub dispatch failures. */
export function dispatchDocEvent(doc: Document | null, type: string, detail: unknown): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    const EvCtor = typeof CustomEvent === 'function' ? CustomEvent : null;
    const ev = EvCtor ? new EvCtor(type, { detail }) : ({ type, detail } as unknown as Event);
    doc.dispatchEvent(ev);
  } catch {
    // Isolate synthetic/headless document dispatch failures.
  }
}

/** Propagates `a11y-settings` mono and category gain multipliers to `AudioDirector`. */
export function syncA11yToDirector(director: AudioDirector, prefs: AudioA11yPreferences): void {
  director.setMono(prefs.monoAudio);
  director.setCategoryGain('ambience', prefs.ambienceGain * DEFAULT_CATEGORY_GAINS.ambience);
  director.setCategoryGain('soundscape', prefs.ambienceGain * DEFAULT_CATEGORY_GAINS.soundscape);
  director.setCategoryGain('weather', prefs.ambienceGain * DEFAULT_CATEGORY_GAINS.weather);
  director.setCategoryGain('stings', prefs.effectsGain * DEFAULT_CATEGORY_GAINS.stings);
  director.setCategoryGain('fauna', prefs.effectsGain * DEFAULT_CATEGORY_GAINS.fauna);
  director.setCategoryGain('craft', prefs.effectsGain * DEFAULT_CATEGORY_GAINS.craft);
  director.setCategoryGain('footsteps', prefs.effectsGain * DEFAULT_CATEGORY_GAINS.footsteps);
  director.setCategoryGain('echoStones', prefs.effectsGain * DEFAULT_CATEGORY_GAINS.echoStones);
  director.setCategoryGain('ui', prefs.uiGain * DEFAULT_CATEGORY_GAINS.ui);
}

function readInitialReducedMotion(
  opts: AttachAudioDirectorOptions,
  win: (Window & Record<string, unknown>) | null,
): boolean {
  try {
    const store = opts.storage !== undefined ? opts.storage : win?.localStorage;
    const raw = store?.getItem?.(AUDIO_A11Y_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (typeof parsed?.reducedMotion === 'boolean') return parsed.reducedMotion;
    }
  } catch {
    // Ignore storage read/parse failures.
  }
  try {
    return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

/** Builds initial `EngineInputs` snapshot from the live view, `app.spec`, and stored reduced-motion pref. */
export function createInitialEngineInputs(
  app: App,
  opts: AttachAudioDirectorOptions,
  win: (Window & Record<string, unknown>) | null,
): EngineInputs {
  const live = app.readLiveView?.();
  return {
    disposed: false,
    unlocked: false,
    windIntensity: 0.2,
    stormIntensity: 0,
    enclosure: 0,
    caveEnclosure: 0,
    caveDepthM: 0,
    caveWetness: 0.4,
    caveThemeOverride: null,
    caveKindOverride: null,
    caveFlooded: false,
    shelterEnclosure: 0,
    shelterHearthLit: false,
    shelterHearthWarmth: 0,
    shelterMaterial: 'timber',
    shelterBeaconLit: false,
    shelterPressurized: false,
    buildersGatePhase: null,
    craftMounted: false,
    craftRegime: null,
    craftSpeedMps: 0,
    craftAirDensity: null,
    craftRcsAuthority: 0,
    craftOrbitalHandoffReady: false,
    buildersGateCabinPressurized: false,
    buildersGateProximity: 0,
    buildersGatePan: 0,
    buildersGateRailCharge: 0,
    buildersGateOrbitalHush: 0,
    maglevLineMode: 'under-floor-tube',
    maglevSpeedMps: 0,
    maglevBraking: 0,
    maglevCabinPressurized: true,
    soaringThermalOverride: null,
    soaringCloudOverride: null,
    soaringBankOverride: null,
    excavationStratum: 'soil',
    excavationDigIntensity: 0,
    excavationDepthM: 0,
    daylight: 0.85,
    eclipse: 0,
    lastAglM: 2,
    lastGroundH: 12,
    lastHeightM: 14,
    reducedMotion: readInitialReducedMotion(opts, win),
    habitatProfile: habitatProfileFromRing(ringSpecToHabitatRing(app.spec)),
    traversalMode: 'walk',
    traversalSurface: 'grass',
    traversalGrounded: true,
    traversalSpeedMps: 0,
    traversalVerticalMps: 0,
    traversalBankRad: 0,
    stormPrecipitation: 'rain',
    stormPrecipIntensity: 0,
    stormWindMps: 0,
    stormCellDistM: 50_000,
    stormAirDensity:
      typeof app.spec?.atmosphere?.density === 'number' &&
      Number.isFinite(app.spec.atmosphere.density)
        ? Math.max(0, Math.min(4, app.spec.atmosphere.density))
        : 1,
    auroraGateApproach01: 0,
    prevAuroraStrength: 0,
    lastAuroraGlintMs: Number.NEGATIVE_INFINITY,
    prevWetlandPresence: 0,
    lastTidalBubbleMs: Number.NEGATIVE_INFINITY,
    prevCanopyDensity: 0,
    lastRedwoodDripMs: Number.NEGATIVE_INFINITY,
    prevSteppePresence: 0,
    lastObsidianShardMs: Number.NEGATIVE_INFINITY,
    prevLagoonPresence: 0,
    lastCoralShrimpMs: Number.NEGATIVE_INFINITY,
    prevSalarPresence: 0,
    lastSalarCrackleMs: Number.NEGATIVE_INFINITY,
    listenerVelS: 0,
    listenerVelU: 0,
    listenerVelH: 0,
    lastPos: live?.pos ?? app.readCurrentView?.()?.pos ?? null,
    listenerYawRad: live && Number.isFinite(live.look[0]) ? live.look[0] : 0,
  };
}

/** Creates mutable per-attachment session bookkeeping initialized from `app` and `opts`. */
export function createDirectorSessionState(
  app: App,
  opts: AttachAudioDirectorOptions,
): DirectorSessionState {
  const cur = app.readCurrentView?.();
  const lightMod = opts.lightMod ?? null;
  return {
    lastBloom: null,
    stormDuck: 0,
    hasUndergroundCaveAcoustics: false,
    maglevWasArrived: false,
    maglevWasMoving: false,
    soaringWasInThermal: false,
    soaringWasInCloud: false,
    excavationLastDigMs: Number.NEGATIVE_INFINITY,
    lastDigPanelOpen: undefined,
    lastAutoThunderMs: Number.NEGATIVE_INFINITY,
    lastBiomeOptionB: false,
    lastBiomeSubmerged: false,
    prevViewPos: null,
    prevViewYawRad: null,
    prevViewTimeMs: null,
    lastTimeS: cur && Number.isFinite(cur.timeS) ? cur.timeS : 0,
    hasSimTime: false,
    repairedMask: 0,
    momentTracker: createEarnedMomentTracker(),
    eclipseTracker: createEclipseTracker(),
    lightMod,
    lightScratch: lightMod ? lightMod.createLightSample() : null,
    worldgenMod: opts.worldgenMod ?? null,
    cachedSpec: undefined,
    cachedWorldCtx: null,
  };
}

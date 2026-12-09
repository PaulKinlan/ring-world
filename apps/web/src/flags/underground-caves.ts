// ?flags=underground-caves (#1111, docs/design/16-caves-and-underground.md, 25-audio.md):
// Couples dug tunnels & subterranean caverns with the auto-discovered bioluminescent mineral/fungal
// render pass (`packages/render/src/underground-caves/pass.ts`) and dynamic `CaveReverb` acoustic
// impulse depth scaling. Strictly OFF by default with zero bundle or runtime cost when inactive.
import type { SoundscapeAudioHandle } from '@arcward/audio';
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { CaveKind, CaveSample, CaveTheme, RingContext } from '@arcward/worldgen';
import { type App, defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { UndergroundCavesSender } from '../underground-caves/render-bridge.ts';
import { computeSlabThicknessM } from './audio-ambience.ts';

export const UNDERGROUND_CAVES_FLAG = 'underground-caves';
export const UNDERGROUND_CAVE_ACOUSTICS_EVENT = 'arcward:underground-cave-acoustics';

const POLL_MS = 100;
const MIN_ATMOS_DENSITY = 0.03;
const DEFAULT_PROBE_DIST_M = 6;

const VALID_CAVE_KINDS: ReadonlySet<string> = new Set<CaveKind>([
  'none',
  'tunnel',
  'cavern',
  'sinkhole',
  'undercroft',
  'starwell',
]);

const VALID_CAVE_THEMES: ReadonlySet<string> = new Set<CaveTheme>([
  'root-hall',
  'ember-tube',
  'ice-hollow',
  'sea-cave',
  'slot-cave',
  'undercroft',
]);

const THEME_MOISTURE_BIAS: Readonly<Record<CaveTheme, number>> = {
  'root-hall': 0.08,
  'ember-tube': -0.18,
  'ice-hollow': 0.12,
  'sea-cave': 0.25,
  'slot-cave': -0.08,
  undercroft: -0.05,
};

function sanitizeCaveKind(kind: unknown): CaveKind {
  return typeof kind === 'string' && VALID_CAVE_KINDS.has(kind) ? (kind as CaveKind) : 'none';
}

function sanitizeCaveTheme(theme: unknown): CaveTheme {
  return typeof theme === 'string' && VALID_CAVE_THEMES.has(theme)
    ? (theme as CaveTheme)
    : 'root-hall';
}

function clamp01(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  return Math.min(x, 1);
}

function clampFinite(x: number | undefined, lo: number, hi: number, fallback: number): number {
  if (x === undefined || !Number.isFinite(x)) return fallback;
  return Math.max(lo, Math.min(hi, x));
}

export type CaveDensitySampler = (ts0: number, s: number, u: number, h: number) => number;

export interface CaveEnclosureProbeResult {
  /** Combined geometric cave enclosure in `[0, 1]`. */
  readonly enclosure: number;
  /** Overhead ceiling / rock roof coverage in `[0, 1]`. */
  readonly ceilingCover: number;
  /** Cardinal horizontal rock wall coverage in `[0, 1]`. */
  readonly wallCover: number;
}

/**
 * Probes local geometric enclosure around `pos` using a positive-solid SDF sampler
 * (`density > 0` is solid terrain/rock, matching `@arcward/worldgen`'s volume SDF convention).
 * Distinguishes open trenches/canyons (low enclosure) from roofed dug tunnels & caverns (high enclosure).
 */
export function probeCaveEnclosure(
  sampleDensity: CaveDensitySampler,
  pos: Readonly<RingPos>,
  probeDistM = DEFAULT_PROBE_DIST_M,
): CaveEnclosureProbeResult {
  if (
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h)
  ) {
    return { enclosure: 0, ceilingCover: 0, wallCover: 0 };
  }
  const d =
    Number.isFinite(probeDistM) && probeDistM > 0.25
      ? Math.min(probeDistM, 64)
      : DEFAULT_PROBE_DIST_M;

  const isSolid = (ds: number, du: number, dh: number): boolean => {
    try {
      const v = sampleDensity(pos.ts0, pos.s + ds, pos.u + du, pos.h + dh);
      return Number.isFinite(v) && v > 0;
    } catch {
      return false;
    }
  };

  const nearRoof = isSolid(0, 0, d);
  const highRoof = isSolid(0, 0, d * 2);
  const ceilingCover = nearRoof ? 1 : highRoof ? 0.65 : 0;

  let walls = 0;
  if (isSolid(d, 0, 0)) walls++;
  if (isSolid(-d, 0, 0)) walls++;
  if (isSolid(0, d, 0)) walls++;
  if (isSolid(0, -d, 0)) walls++;
  const wallCover = walls * 0.25;

  // Without an overhead roof, surrounding walls form a canyon/trench (gentle echo only).
  // Under a rock ceiling, walls amplify acoustic enclosure cleanly toward 1.0.
  const enclosure = clamp01(
    ceilingCover > 0 ? 0.6 * ceilingCover + 0.4 * wallCover : 0.2 * wallCover,
  );
  return { enclosure, ceilingCover, wallCover };
}

export interface CaveAcousticInput {
  readonly spec: RingSpec;
  readonly pos: Readonly<RingPos>;
  /** Local unedited terrain surface height in metres (falls back to `h = 0` datum if omitted). */
  readonly groundH?: number;
  /** Optional geometric probe result from `probeCaveEnclosure`. */
  readonly probe?: CaveEnclosureProbeResult;
  /** Optional count of nearby carved tunnel/cavern edits. */
  readonly editCount?: number;
  /** Optional deterministic 3D natural cave sample at `pos` from `@arcward/worldgen`. */
  readonly cave?: Readonly<CaveSample>;
}

export interface CaveAcousticState {
  /** Subterranean depth below surface in metres (`>= 0`). */
  readonly depthBelowM: number;
  /** Acoustic enclosure in `[0, 1]` fed to `SoundscapeParams.enclosure`. */
  readonly enclosure: number;
  /** Deep-chamber impulse RT60 scaling in `[0, 1]` fed to `CaveReverb` (`SoundscapeParams.caveDepth`). */
  readonly caveDepth: number;
  /** Subterranean moisture drip cadence in `[0, 1]` fed to `SoundscapeParams.dripActivity`. */
  readonly dripActivity: number;
  /** Linear `CaveReverb` wet gain multiplier in `[0, 1.4]` (`0` above ground or in vacuum). */
  readonly caveGain: number;
  /** Estimated `CaveReverb` RT60 decay time in seconds (`0` when inactive). */
  readonly rt60EstS: number;
  /** Active natural cave classification at `pos` (`'none'` outside natural caves). */
  readonly caveKind: CaveKind;
  /** Subterranean biome/structural theme at `pos` (`'root-hall'` default). */
  readonly caveTheme: CaveTheme;
  /** Normalized `[0, 1]` sky/viewport daylight exposure inside shafts, mouths, and starwells. */
  readonly skylightFactor: number;
  /** True when `pos` lies inside a flooded natural cave below `waterLevelM`. */
  readonly flooded: boolean;
}

/** Minimal `@arcward/worldgen` subset used by `probeNaturalCaveAt`. */
export interface NaturalCaveWorldgenApi {
  heightAt(ctx: RingContext, ts0: number, s: number, u: number): number;
  baseFoundationHeightAt(
    ctx: RingContext,
    ts0: number,
    s: number,
    u: number,
    groundH: number,
  ): number;
  caveSampleInto(
    ctx: RingContext,
    ts0: number,
    s: number,
    u: number,
    h: number,
    surfaceH: number,
    foundationH: number,
    out: CaveSample,
  ): void;
  applyCavesToDensity(baseDensityM: number, cave: CaveSample): number;
}

export interface NaturalCaveProbeResult {
  readonly groundH: number | undefined;
  readonly probe: CaveEnclosureProbeResult | undefined;
  readonly cave: CaveSample | undefined;
}

/**
 * Evaluates terrain surface elevation, deterministic 3D natural cave classification (`caveSampleInto`),
 * and 6-point cave-aware geometric enclosure (`applyCavesToDensity`) into caller-provided scratch structs
 * (`0` per-poll heap allocations beyond the small result object). Reuses the center column's `(groundH, foundationH)`
 * across both overhead roof probes to eliminate redundant heightfield queries.
 */
export function probeNaturalCaveAt(
  wg: NaturalCaveWorldgenApi,
  wctx: RingContext,
  pos: Readonly<RingPos>,
  outCave: CaveSample,
  probeCaveScratch: CaveSample,
  probeDistM = DEFAULT_PROBE_DIST_M,
): NaturalCaveProbeResult {
  if (
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h)
  ) {
    return { groundH: undefined, probe: undefined, cave: undefined };
  }

  const halfW = Number.isFinite(wctx.halfWidthM) && wctx.halfWidthM > 0 ? wctx.halfWidthM : 0;
  const clampU = (uVal: number) => (halfW > 0 ? Math.max(-halfW, Math.min(halfW, uVal)) : uVal);

  let groundH: number | undefined;
  let centerFoundationH: number | undefined;
  let sampledCave: CaveSample | undefined;
  try {
    const centerU = clampU(pos.u);
    const gh = wg.heightAt(wctx, pos.ts0, pos.s, centerU);
    if (Number.isFinite(gh)) {
      groundH = gh;
      const fh = wg.baseFoundationHeightAt(wctx, pos.ts0, pos.s, centerU, gh);
      if (Number.isFinite(fh)) {
        centerFoundationH = fh;
        wg.caveSampleInto(wctx, pos.ts0, pos.s, centerU, pos.h, gh, fh, outCave);
        sampledCave = outCave;
      }
    }

    const probe = probeCaveEnclosure(
      (pTs0, pS, pU, pH) => {
        const clampedU = clampU(pU);
        const isCenterCol = pTs0 === pos.ts0 && pS === pos.s && clampedU === centerU;
        const pGh =
          isCenterCol && groundH !== undefined ? groundH : wg.heightAt(wctx, pTs0, pS, clampedU);
        if (!Number.isFinite(pGh)) return -1;
        const baseDensity = pGh - pH;
        const pFh =
          isCenterCol && centerFoundationH !== undefined
            ? centerFoundationH
            : wg.baseFoundationHeightAt(wctx, pTs0, pS, clampedU, pGh);
        if (!Number.isFinite(pFh)) return baseDensity;
        wg.caveSampleInto(wctx, pTs0, pS, clampedU, pH, pGh, pFh, probeCaveScratch);
        return wg.applyCavesToDensity(baseDensity, probeCaveScratch);
      },
      pos,
      probeDistM,
    );

    return { groundH, probe, cave: sampledCave };
  } catch {
    return { groundH: undefined, probe: undefined, cave: undefined };
  }
}

/**
 * Maps player subterranean depth, geometric rock enclosure, nearby dug tunnel edits, natural 3D cave
 * chambers/skylights/flooding, and ring physical atmosphere/moisture into sanitized `CaveReverb`
 * acoustic coupling parameters.
 */
export function computeCaveAcousticCoupling(input: CaveAcousticInput): CaveAcousticState {
  const { spec, pos, groundH, probe, editCount, cave } = input;
  const h = Number.isFinite(pos.h) ? pos.h : 0;
  const depthBelowM =
    groundH !== undefined && Number.isFinite(groundH) ? Math.max(0, groundH - h) : Math.max(0, -h);

  const rawKind = cave ? sanitizeCaveKind(cave.kind) : 'none';
  const inNaturalCave =
    cave !== undefined && Number.isFinite(cave.carveM) && cave.carveM > 0 && rawKind !== 'none';
  const caveKind: CaveKind = inNaturalCave ? rawKind : 'none';
  const caveTheme: CaveTheme = inNaturalCave ? sanitizeCaveTheme(cave.theme) : 'root-hall';
  const skylightFactor = inNaturalCave ? clampFinite(cave.skylightFactor, 0, 1, 0) : 0;
  const flooded = inNaturalCave && Boolean(cave.flooded);

  const probeEnc = clampFinite(probe?.enclosure, 0, 1, 0);
  const depthEnc = depthBelowM > 1.2 ? clamp01((depthBelowM - 1.2) / 14) : 0;
  const safeEdits = Number.isFinite(editCount) && (editCount ?? 0) > 0 ? (editCount as number) : 0;
  const editBoost = depthBelowM > 1.2 || probeEnc > 0.2 ? Math.min(0.15, safeEdits * 0.03) : 0;
  const rawEnclosure = clamp01(Math.max(probeEnc, depthEnc) + editBoost);
  // Open starwells, sinkholes, and sunlit cave mouths vent low-frequency buildup proportionally.
  const enclosure = clamp01(rawEnclosure * (1 - 0.45 * skylightFactor));

  const rawAtmos = spec.atmosphere?.density;
  const atmos = Number.isFinite(rawAtmos) ? Math.max(0, rawAtmos) : 0;
  const activeUnderground =
    depthBelowM > 1.2 || enclosure > 0.25 || (inNaturalCave && enclosure > 0.08);
  if (!activeUnderground || atmos < MIN_ATMOS_DENSITY) {
    return {
      depthBelowM,
      enclosure: activeUnderground ? enclosure : 0,
      caveDepth: 0,
      dripActivity: 0,
      caveGain: 0,
      rt60EstS: 0,
      caveKind,
      caveTheme,
      skylightFactor,
      flooded,
    };
  }

  const airScale = clamp01((atmos - MIN_ATMOS_DENSITY) / (0.35 - MIN_ATMOS_DENSITY));
  const depthNorm = clamp01((depthBelowM - 1.2) / 45);
  let chamberBias = 0;
  if (inNaturalCave) {
    if (caveKind === 'cavern') chamberBias = 0.18;
    else if (caveKind === 'undercroft') chamberBias = 0.14;
    else if (caveKind === 'sinkhole' || caveKind === 'starwell') {
      chamberBias = -0.08 * skylightFactor;
    } else if (caveTheme === 'slot-cave') {
      chamberBias = 0.06;
    }
  }
  const caveDepth = clamp01(depthNorm * (0.45 + 0.55 * enclosure) + enclosure * 0.18 + chamberBias);

  const ocean = clamp01(spec.oceanFraction ?? 0);
  const themeMoisture = inNaturalCave ? (THEME_MOISTURE_BIAS[caveTheme] ?? 0) : 0;
  const floodBoost = flooded ? 0.3 : 0;
  const dripActivity =
    ocean > 0 || depthBelowM > 3.5 || flooded || (inNaturalCave && caveTheme === 'sea-cave')
      ? clamp01(
          ((0.2 + 0.5 * ocean + 0.3 * caveDepth) * enclosure +
            themeMoisture * enclosure +
            floodBoost) *
            airScale,
        )
      : 0;

  const caveGain = clamp01(0.35 + 0.65 * enclosure) * (0.85 + 0.35 * caveDepth) * airScale;
  const rt60EstS = 0.45 + 2.15 * caveDepth;

  return {
    depthBelowM,
    enclosure,
    caveDepth,
    dripActivity,
    caveGain,
    rt60EstS,
    caveKind,
    caveTheme,
    skylightFactor,
    flooded,
  };
}

interface PendingRenderPort {
  readonly port1: MessagePort;
  readonly port2: MessagePort;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingPorts: PendingRenderPort[] = [];

function closePortQuietly(port: MessagePort): void {
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: UNDERGROUND_CAVES_FLAG,
  task: 'underground-caves',
  turnsOn:
    'subterranean bioluminescent mineral/fungal cavern glow pass and dynamic CaveReverb acoustic coupling',
  configure(boot) {
    if (typeof MessageChannel !== 'function') return undefined;
    const baseWorkers = boot.workers ?? defaultWorkers;
    const channel = new MessageChannel();
    const entry: PendingRenderPort = {
      port1: channel.port1,
      port2: channel.port2,
      port2Transferred: false,
      claimed: false,
    };
    pendingPorts.push(entry);

    boot.workers = (kind, index) => {
      const worker = baseWorkers(kind, index);
      if (kind === 'render' && !entry.port2Transferred) {
        entry.port2Transferred = true;
        try {
          worker.postMessage({ __arcwardUndergroundCavesPort: true, port: entry.port2 }, [
            entry.port2,
          ]);
        } catch {
          closePortQuietly(entry.port2);
        }
      }
      return worker;
    };

    return () => {
      const idx = pendingPorts.indexOf(entry);
      if (idx >= 0) pendingPorts.splice(idx, 1);
      if (!entry.claimed) closePortQuietly(entry.port1);
      if (!entry.port2Transferred) closePortQuietly(entry.port2);
    };
  },
  apply(app: App) {
    const pending = pendingPorts.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
    }

    if (typeof window === 'undefined') {
      if (renderPort) closePortQuietly(renderPort);
      return undefined;
    }

    let disposed = false;
    let audioStarted = false;
    let ctx: AudioContext | null = null;
    let handle: SoundscapeAudioHandle | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let audioMod: typeof import('@arcward/audio') | undefined;
    let worldgenMod: typeof import('@arcward/worldgen') | undefined;
    let renderSender: UndergroundCavesSender | null = null;
    let activeSpec: RingSpec | undefined = app.spec;
    let cachedSpec: RingSpec | undefined;
    let cachedCtx: RingContext | null = null;
    let centerCaveScratch: CaveSample | null = null;
    let probeCaveScratch: CaveSample | null = null;
    let lastUnderground: boolean | null = null;

    // If `?flags=audio-soundscape` is already enabled, avoid spinning up a second AudioContext.
    const soundscapeAlreadyActive =
      typeof window.location?.search === 'string' &&
      new URLSearchParams(window.location.search)
        .getAll('flags')
        .some((v) => v.split(',').some((t) => t.trim() === 'audio-soundscape'));

    const removeListeners = () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };

    const releaseAudio = () => {
      const active = handle;
      handle = null;
      active?.stop();
      const closing = ctx;
      ctx = null;
      if (closing) void closing.close().catch(() => {});
    };

    const syncFromPose = () => {
      if (disposed) return;
      const spec = app.spec;
      if (!spec) return;
      activeSpec = spec;
      const live = typeof app.readLiveView === 'function' ? app.readLiveView() : null;
      const current = live ? null : app.readCurrentView?.();
      const pos = live?.pos ?? current?.pos;
      if (
        !pos ||
        !Number.isFinite(pos.ts0) ||
        !Number.isFinite(pos.s) ||
        !Number.isFinite(pos.u) ||
        !Number.isFinite(pos.h)
      ) {
        return;
      }

      let groundH: number | undefined;
      let probe: CaveEnclosureProbeResult | undefined;
      let cave: CaveSample | undefined;
      if (worldgenMod) {
        if (cachedSpec !== spec) {
          cachedSpec = spec;
          try {
            cachedCtx = worldgenMod.ringContext(spec);
          } catch {
            cachedCtx = null;
          }
        }
        if (cachedCtx && centerCaveScratch && probeCaveScratch) {
          const sampled = probeNaturalCaveAt(
            worldgenMod,
            cachedCtx,
            pos,
            centerCaveScratch,
            probeCaveScratch,
          );
          groundH = sampled.groundH;
          probe = sampled.probe;
          cave = sampled.cave;
        }
      }

      const acoustics = computeCaveAcousticCoupling({ spec, pos, groundH, probe, cave });
      const surfaceHeightM = groundH !== undefined && Number.isFinite(groundH) ? groundH : null;

      if (renderSender) {
        renderSender.send(spec, {
          surfaceHeightM,
          enclosure: acoustics.enclosure,
        });
      }

      const underground = acoustics.enclosure > 0 || acoustics.depthBelowM > 1.2;
      if (lastUnderground !== underground) {
        lastUnderground = underground;
        obs.event('underground_caves.context', {
          underground,
          caveKind: acoustics.caveKind,
          enclosure: Math.round(acoustics.enclosure * 100) / 100,
        });
      }

      if (typeof document !== 'undefined') {
        document.dispatchEvent(
          new CustomEvent(UNDERGROUND_CAVE_ACOUSTICS_EVENT, { detail: acoustics }),
        );
      }

      if (handle && audioMod) {
        const airThicknessM = computeSlabThicknessM(spec, audioMod.DEFAULT_AIR_THICKNESS_M);
        const density = Number.isFinite(spec.atmosphere.density)
          ? Math.max(0, spec.atmosphere.density)
          : 0;
        handle.setMotion(pos.h, 0);
        handle.setParams({
          airDensity: density,
          airThicknessM,
          windGain: 0,
          waterGain: 0,
          rimGain: 0,
          enclosure: acoustics.enclosure,
          caveDepth: acoustics.caveDepth,
          dripActivity: acoustics.dripActivity,
          caveGain: acoustics.caveGain,
        });
      }
    };

    const offRing = app.onRingChange?.((next) => {
      if (disposed) return;
      const prevSpec = activeSpec;
      activeSpec = next?.spec ?? app.spec;
      cachedSpec = undefined;
      cachedCtx = null;
      lastUnderground = null;
      if (renderSender) {
        renderSender.clear(prevSpec);
      }
      if (activeSpec) {
        syncFromPose();
      }
    });

    const lazyRender = Promise.all([
      import('@arcward/worldgen').catch(() => undefined),
      import('../underground-caves/render-bridge.ts').catch((err: unknown) => {
        if (!disposed) obs.error(err, { where: 'flag.underground-caves.render-bridge' });
        return undefined;
      }),
    ]).then(([w, rb]) => {
      if (disposed) {
        if (renderPort) {
          closePortQuietly(renderPort);
          renderPort = null;
        }
        return;
      }
      worldgenMod = w;
      if (renderPort && rb) {
        renderSender = rb.createUndergroundCavesSender(renderPort);
        renderPort = null;
      } else if (renderPort) {
        closePortQuietly(renderPort);
        renderPort = null;
      }
      obs.event('underground_caves.render_bridge', { attached: renderSender !== null });
      if (w) {
        centerCaveScratch = w.createCaveSample();
        probeCaveScratch = w.createCaveSample();
      }
      syncFromPose();
      if (timer === undefined) {
        timer = setInterval(syncFromPose, POLL_MS);
      }
    });
    lazyRender.catch((err: unknown) => {
      if (!disposed) obs.error(err, { where: 'flag.underground-caves.init' });
    });

    let audioPromise: Promise<typeof import('@arcward/audio') | undefined> | undefined;
    const ensureAudioMod = () => {
      if (audioPromise) return audioPromise;
      audioPromise = import('@arcward/audio')
        .then((a) => {
          if (!disposed) audioMod = a;
          return a;
        })
        .catch((err: unknown) => {
          if (!disposed) obs.error(err, { where: 'flag.underground-caves.audio' });
          return undefined;
        });
      return audioPromise;
    };

    const onGesture = () => {
      if (
        disposed ||
        audioStarted ||
        soundscapeAlreadyActive ||
        typeof AudioContext === 'undefined'
      ) {
        return;
      }
      audioStarted = true;
      removeListeners();
      let audioCtx: AudioContext;
      try {
        audioCtx = new AudioContext();
      } catch (err: unknown) {
        obs.error(err, { where: 'flag.underground-caves' });
        return;
      }
      ctx = audioCtx;
      const resumePromise = audioCtx.resume().catch(() => {});

      void Promise.all([lazyRender, ensureAudioMod(), resumePromise])
        .then(async () => {
          if (disposed || !audioMod || !app.spec) {
            releaseAudio();
            return;
          }
          const spec = app.spec;
          const airThicknessM = computeSlabThicknessM(spec, audioMod.DEFAULT_AIR_THICKNESS_M);
          const active = audioMod.startSoundscapeAudio(audioCtx, null, {
            seed: spec.seed ?? 0x9e37_79b9,
            initialParams: {
              airDensity: Number.isFinite(spec.atmosphere.density)
                ? Math.max(0, spec.atmosphere.density)
                : 0,
              airThicknessM,
              windGain: 0,
              waterGain: 0,
              rimGain: 0,
              caveGain: 0,
              caveDepth: 0,
              enclosure: 0,
            },
          });
          handle = active;
          try {
            await active.ready;
          } catch {
            releaseAudio();
            return;
          }
          if (disposed) {
            releaseAudio();
            return;
          }
          syncFromPose();
        })
        .catch((err: unknown) => {
          if (!disposed) obs.error(err, { where: 'flag.underground-caves.start' });
          releaseAudio();
        });
    };

    if (!soundscapeAlreadyActive) {
      window.addEventListener('pointerdown', onGesture, { passive: true });
      window.addEventListener('keydown', onGesture, { passive: true });
    }

    return () => {
      if (disposed) return;
      disposed = true;
      removeListeners();
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      offRing?.();
      if (renderSender) {
        renderSender.clear();
        renderSender.close();
        renderSender = null;
      } else if (renderPort) {
        closePortQuietly(renderPort);
        renderPort = null;
      }
      releaseAudio();
    };
  },
};

export default flag;

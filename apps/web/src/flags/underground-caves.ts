// ?flags=underground-caves (#1111, docs/design/16-caves-and-underground.md, 25-audio.md):
// Couples dug tunnels & subterranean caverns with the auto-discovered bioluminescent mineral/fungal
// render pass (`packages/render/src/underground-caves/pass.ts`) and dynamic `CaveReverb` acoustic
// impulse depth scaling. Strictly OFF by default with zero bundle or runtime cost when inactive.
import type { SoundscapeAudioHandle } from '@arcward/audio';
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RingContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { computeSlabThicknessM } from './audio-ambience.ts';

export const UNDERGROUND_CAVES_FLAG = 'underground-caves';
export const UNDERGROUND_CAVE_ACOUSTICS_EVENT = 'arcward:underground-cave-acoustics';

const POLL_MS = 100;
const MIN_ATMOS_DENSITY = 0.03;
const DEFAULT_PROBE_DIST_M = 6;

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
}

/**
 * Maps player subterranean depth, geometric rock enclosure, nearby dug tunnel edits, and ring
 * physical atmosphere/moisture into sanitized `CaveReverb` acoustic coupling parameters.
 */
export function computeCaveAcousticCoupling(input: CaveAcousticInput): CaveAcousticState {
  const { spec, pos, groundH, probe, editCount } = input;
  const h = Number.isFinite(pos.h) ? pos.h : 0;
  const depthBelowM =
    groundH !== undefined && Number.isFinite(groundH) ? Math.max(0, groundH - h) : Math.max(0, -h);

  const probeEnc = clampFinite(probe?.enclosure, 0, 1, 0);
  const depthEnc = depthBelowM > 1.2 ? clamp01((depthBelowM - 1.2) / 14) : 0;
  const safeEdits = Number.isFinite(editCount) && (editCount ?? 0) > 0 ? (editCount as number) : 0;
  const editBoost = depthBelowM > 1.2 || probeEnc > 0.2 ? Math.min(0.15, safeEdits * 0.03) : 0;
  const enclosure = clamp01(Math.max(probeEnc, depthEnc) + editBoost);

  const rawAtmos = spec.atmosphere?.density;
  const atmos = Number.isFinite(rawAtmos) ? Math.max(0, rawAtmos) : 0;
  const activeUnderground = depthBelowM > 1.2 || enclosure > 0.25;
  if (!activeUnderground || atmos < MIN_ATMOS_DENSITY) {
    return {
      depthBelowM,
      enclosure: activeUnderground ? enclosure : 0,
      caveDepth: 0,
      dripActivity: 0,
      caveGain: 0,
      rt60EstS: 0,
    };
  }

  const airScale = clamp01((atmos - MIN_ATMOS_DENSITY) / (0.35 - MIN_ATMOS_DENSITY));
  const depthNorm = clamp01((depthBelowM - 1.2) / 45);
  const caveDepth = clamp01(depthNorm * (0.45 + 0.55 * enclosure) + enclosure * 0.18);

  const ocean = clamp01(spec.oceanFraction ?? 0);
  const dripActivity =
    ocean > 0 || depthBelowM > 3.5
      ? clamp01((0.2 + 0.5 * ocean + 0.3 * caveDepth) * enclosure) * airScale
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
  };
}

const flag: FeatureFlag = {
  name: UNDERGROUND_CAVES_FLAG,
  task: 'underground-caves',
  turnsOn:
    'subterranean bioluminescent mineral/fungal cavern glow pass and dynamic CaveReverb acoustic coupling',
  apply(app: App) {
    if (typeof window === 'undefined') return undefined;

    let disposed = false;
    let audioStarted = false;
    let ctx: AudioContext | null = null;
    let handle: SoundscapeAudioHandle | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let audioMod: typeof import('@arcward/audio') | undefined;
    let worldgenMod: typeof import('@arcward/worldgen') | undefined;
    let cachedSpec: RingSpec | undefined;
    let cachedCtx: RingContext | null = null;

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

    const offRing = app.onRingChange?.(() => {
      if (disposed) return;
      cachedSpec = undefined;
      cachedCtx = null;
    });

    const syncFromPose = () => {
      if (disposed) return;
      const spec = app.spec;
      if (!spec) return;
      const live = app.readLiveView();
      if (
        !live ||
        !Number.isFinite(live.pos.ts0) ||
        !Number.isFinite(live.pos.s) ||
        !Number.isFinite(live.pos.u) ||
        !Number.isFinite(live.pos.h)
      ) {
        return;
      }

      let groundH: number | undefined;
      let probe: CaveEnclosureProbeResult | undefined;
      if (worldgenMod) {
        if (cachedSpec !== spec) {
          cachedSpec = spec;
          try {
            cachedCtx = worldgenMod.ringContext(spec);
          } catch {
            cachedCtx = null;
          }
        }
        if (cachedCtx) {
          const wctx = cachedCtx;
          const wg = worldgenMod;
          try {
            const gh = wg.heightAt(wctx, live.pos.ts0, live.pos.s, live.pos.u);
            if (Number.isFinite(gh)) groundH = gh;
            probe = probeCaveEnclosure(
              (ts0, s, u, h) => wg.heightAt(wctx, ts0, s, u) - h,
              live.pos,
            );
          } catch {
            groundH = undefined;
            probe = undefined;
          }
        }
      }

      const acoustics = computeCaveAcousticCoupling({ spec, pos: live.pos, groundH, probe });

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

    const lazyModules = Promise.all([
      import('@arcward/audio'),
      import('@arcward/worldgen').catch(() => undefined),
    ]).then(([a, w]) => {
      if (disposed) return;
      audioMod = a;
      worldgenMod = w;
      syncFromPose();
      if (timer === undefined) {
        timer = setInterval(syncFromPose, POLL_MS);
      }
    });
    lazyModules.catch((err: unknown) => {
      if (!disposed) obs.error(err, { where: 'flag.underground-caves.init' });
    });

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

      void Promise.all([lazyModules, resumePromise])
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
      releaseAudio();
    };
  },
};

export default flag;

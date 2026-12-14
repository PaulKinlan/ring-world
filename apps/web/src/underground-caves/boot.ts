// Lazy runtime for `?flags=underground-caves` (#1111).
// Split out of `apps/web/src/flags/underground-caves.ts` so the cold-boot `wire` chunk stays lean.
import type { SoundscapeAudioHandle } from '@arcward/audio';
import type { RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { CaveSample, RingContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import {
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
} from '../audio/a11y-bridge.ts';
import { type AudioGestureUnlock, enqueueAudioPostUnlock } from '../audio/gesture-unlock.ts';
import { computeSlabThicknessM } from '../audio/slab.ts';
import {
  type CaveEnclosureProbeResult,
  computeCaveAcousticCoupling,
  probeNaturalCaveAt,
} from './acoustics.ts';
import type { UndergroundCavesSender } from './render-bridge.ts';

const UNDERGROUND_CAVE_ACOUSTICS_EVENT = 'arcward:underground-cave-acoustics';
const POLL_MS = 100;
/** Calmed linear base volume for underground-caves soundscape matching `#5231` (`#5273`). */
export const UNDERGROUND_CAVES_AUDIO_BASE_VOLUME = 0.18;

function closePortQuietly(port: MessagePort): void {
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

export function attachUndergroundCaves(
  app: App,
  initialRenderPort: MessagePort | null,
  gesture: AudioGestureUnlock | null,
): () => void {
  let renderPort: MessagePort | null = initialRenderPort;
  let disposed = false;
  let ctx: AudioContext | null = null;
  let handle: SoundscapeAudioHandle | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let audioMod: typeof import('./audio-shim.ts') | undefined;
  let worldgenMod: typeof import('./worldgen-shim.ts') | undefined;
  let renderSender: UndergroundCavesSender | null = null;
  let activeSpec: RingSpec | undefined = app.spec;
  let cachedSpec: RingSpec | undefined;
  let cachedCtx: RingContext | null = null;
  let centerCaveScratch: CaveSample | null = null;
  let probeCaveScratch: CaveSample | null = null;

  const applyAudioMix = (): void => {
    if (disposed || !handle) return;
    const prefs = a11ySub.get();
    const muteFactor = muteSub.get() ? 0 : 1;
    try {
      handle.setVolume(UNDERGROUND_CAVES_AUDIO_BASE_VOLUME * prefs.ambienceGain * muteFactor);
      handle.setParams({ mono: prefs.monoAudio });
    } catch {
      // Ignore post-teardown audio updates.
    }
  };

  const a11ySub = subscribeAudioA11yPreferences(() => {
    applyAudioMix();
  });
  const muteSub = subscribeAudioMutePreference(() => {
    applyAudioMix();
  });
  let lastUnderground: boolean | null = null;

  const releaseAudio = () => {
    const active = handle;
    handle = null;
    try {
      active?.stop();
    } catch {
      // Ignore audio stop errors during teardown.
    }
    const closing = ctx;
    ctx = null;
    if (closing) {
      try {
        void closing.close().catch(() => {});
      } catch {
        // Ignore already-closed AudioContext errors.
      }
    }
  };

  const syncFromPose = () => {
    if (disposed) return;
    const spec = app.spec;
    if (!spec) return;
    activeSpec = spec;
    let live: ReturnType<App['readLiveView']> = null;
    try {
      live = typeof app.readLiveView === 'function' ? app.readLiveView() : null;
    } catch {
      live = null;
    }
    let current: ReturnType<NonNullable<App['readCurrentView']>> = null;
    if (!live) {
      try {
        current = app.readCurrentView?.() ?? null;
      } catch {
        current = null;
      }
    }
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
          cachedCtx = worldgenMod.sharedMainRingContext(spec);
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
      try {
        renderSender.send(spec, {
          surfaceHeightM,
          enclosure: acoustics.enclosure,
        });
      } catch {
        // Isolate render-sender failures.
      }
    }

    const underground = acoustics.enclosure > 0 || acoustics.depthBelowM > 1.2;
    if (lastUnderground !== underground) {
      lastUnderground = underground;
      try {
        obs.event('underground_caves.context', {
          underground,
          caveKind: acoustics.caveKind,
          enclosure: Math.round(acoustics.enclosure * 100) / 100,
        });
      } catch {
        // Isolate telemetry failures.
      }
    }

    if (typeof document !== 'undefined' && typeof document.dispatchEvent === 'function') {
      try {
        document.dispatchEvent(
          new CustomEvent(UNDERGROUND_CAVE_ACOUSTICS_EVENT, { detail: acoustics }),
        );
      } catch {
        // Isolate DOM CustomEvent dispatch errors.
      }
    }

    if (handle && audioMod) {
      try {
        const airThicknessM = computeSlabThicknessM(spec, audioMod.DEFAULT_AIR_THICKNESS_M);
        const rawDensity = spec.atmosphere?.density;
        const density =
          typeof rawDensity === 'number' && Number.isFinite(rawDensity)
            ? Math.max(0, rawDensity)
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
      } catch {
        // Isolate audio handle update errors.
      }
    }
  };

  const isDocHidden = (): boolean => {
    try {
      return typeof document !== 'undefined' && document.visibilityState === 'hidden';
    } catch {
      return false;
    }
  };

  const pollTick = () => {
    if (disposed || isDocHidden()) return;
    syncFromPose();
  };

  const onVisibilityChange = () => {
    if (disposed || isDocHidden()) return;
    syncFromPose();
  };
  try {
    if (typeof document !== 'undefined') {
      document.addEventListener?.('visibilitychange', onVisibilityChange);
    }
  } catch {
    // Ignore stubbed document errors.
  }

  let offRing: (() => void) | undefined;
  try {
    offRing = app?.onRingChange?.((next) => {
      if (disposed) return;
      const prevSpec = activeSpec;
      activeSpec = next?.spec ?? app.spec;
      cachedSpec = undefined;
      cachedCtx = null;
      lastUnderground = null;
      if (renderSender) {
        try {
          renderSender.clear(prevSpec);
        } catch {
          // Isolate render-sender failures.
        }
      }
      if (activeSpec) {
        syncFromPose();
      }
    });
  } catch {
    offRing = undefined;
  }

  const lazyRender = Promise.all([
    import('./worldgen-shim.ts').catch(() => undefined),
    import('./render-bridge.ts').catch((err: unknown) => {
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
      timer = setInterval(pollTick, POLL_MS);
      (timer as unknown as { unref?: () => void }).unref?.();
    }
  });
  lazyRender.catch((err: unknown) => {
    if (!disposed) obs.error(err, { where: 'flag.underground-caves.init' });
  });

  let audioPromise: Promise<typeof import('./audio-shim.ts') | undefined> | undefined;
  const ensureAudioMod = () => {
    if (audioPromise) return audioPromise;
    audioPromise = import('./audio-shim.ts')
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

  gesture?.onUnlock(({ resumePromise }) => {
    if (disposed) return;
    const audioCtx = gesture.takeContext();
    if (!audioCtx) return;
    ctx = audioCtx;

    void Promise.all([lazyRender, ensureAudioMod(), resumePromise])
      .then(async () => {
        if (disposed || !audioMod || !app.spec) {
          releaseAudio();
          return;
        }
        const spec = app.spec;
        const airThicknessM = computeSlabThicknessM(spec, audioMod.DEFAULT_AIR_THICKNESS_M);
        const startWorklet = async () => {
          const mod = audioMod;
          if (disposed || !mod) {
            releaseAudio();
            return;
          }
          const prefs = a11ySub.get();
          const muteFactor = muteSub.get() ? 0 : 1;
          const active = mod.startSoundscapeAudio(audioCtx, null, {
            volume: UNDERGROUND_CAVES_AUDIO_BASE_VOLUME * prefs.ambienceGain * muteFactor,
            seed: spec.seed ?? 0x9e37_79b9,
            initialParams: {
              airDensity:
                typeof spec.atmosphere?.density === 'number' &&
                Number.isFinite(spec.atmosphere.density)
                  ? Math.max(0, spec.atmosphere.density)
                  : 0,
              airThicknessM,
              windGain: 0,
              waterGain: 0,
              rimGain: 0,
              caveGain: 0,
              caveDepth: 0,
              enclosure: 0,
              mono: prefs.monoAudio,
            },
          });
          handle = active;
          applyAudioMix();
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
        };
        if (typeof AudioWorkletNode === 'function') {
          enqueueAudioPostUnlock(
            () => {
              void startWorklet();
            },
            { isDisposed: () => disposed },
          );
        } else {
          await startWorklet();
        }
      })
      .catch((err: unknown) => {
        if (!disposed) obs.error(err, { where: 'flag.underground-caves.start' });
        releaseAudio();
      });
  });

  return () => {
    if (disposed) return;
    disposed = true;
    activeSpec = undefined;
    cachedSpec = undefined;
    cachedCtx = null;
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    try {
      if (typeof document !== 'undefined') {
        document.removeEventListener?.('visibilitychange', onVisibilityChange);
      }
    } catch {
      // Ignore teardown errors.
    }
    try {
      offRing?.();
    } catch {
      // Ensure full resource teardown even if onRingChange unsubscribe throws.
    }
    if (renderSender) {
      try {
        renderSender.clear();
      } catch {
        // Ignore clear errors during teardown.
      }
      try {
        renderSender.close();
      } catch {
        // Ignore close errors during teardown.
      }
      renderSender = null;
    } else if (renderPort) {
      closePortQuietly(renderPort);
      renderPort = null;
    }
    try {
      a11ySub.stop();
    } catch {
      // Ignore subscription cleanup errors.
    }
    try {
      muteSub.stop();
    } catch {
      // Ignore subscription cleanup errors.
    }
    releaseAudio();
  };
}

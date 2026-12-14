// Dedicated Web Worker running `@arcward/worldgen` acoustic terrain, water, canopy, cliff-echo,
// and Builders' Hall queries off the main thread for default-ON `?flags=audio-soundscape`.
import type { RingPos, RingSpec } from '@arcward/core';
import { bootstrapSeededWorker } from '../integration/detmath-seed.ts';
import {
  type BuildersHallQueries,
  computeBuildersHallResonance,
  createBuildersHallCache,
  createWorldgenBuildersHallQueries,
  type WorldgenBuildersHallModule,
} from './builders-hall.ts';
import {
  type AcousticWorldQueries,
  createWorldgenAcousticQueries,
  probeWorldAcoustics,
  type WorldAcousticProbe,
  type WorldgenAcousticModule,
} from './world-probe.ts';
import {
  type AudioProbeWorkerRequest,
  type AudioProbeWorkerResponse,
  packAcousticProbeResult,
} from './world-probe-protocol.ts';

type WorldgenMod = WorldgenAcousticModule &
  WorldgenBuildersHallModule & {
    readonly needsWorldGeneratorLoad?: (spec: RingSpec) => boolean;
    readonly ensureGeneratorForSpec?: (spec: RingSpec) => Promise<unknown>;
  };

export interface AudioProbeWorkerHost {
  onMessage(msg: AudioProbeWorkerRequest | null | undefined): AudioProbeWorkerResponse | null;
}

/**
 * Pure worker message handler for `audio-world-probe` (also directly unit-testable in Node).
 */
export function createAudioProbeWorkerHost(worldgen: WorldgenMod): AudioProbeWorkerHost {
  let activeRingGen = -1;
  let activeSpec: RingSpec | null = null;
  let acousticQueries: AcousticWorldQueries | null = null;
  let hallQueries: BuildersHallQueries | null = null;
  const hallCache = createBuildersHallCache();
  const posScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

  const rebuildQueries = (spec: RingSpec): void => {
    let sharedCtx: ReturnType<WorldgenMod['ringContext']> | undefined;
    try {
      sharedCtx = worldgen.ringContext(spec);
    } catch {
      sharedCtx = undefined;
    }
    try {
      acousticQueries = createWorldgenAcousticQueries(worldgen, spec, sharedCtx);
    } catch {
      acousticQueries = null;
    }
    try {
      hallQueries = createWorldgenBuildersHallQueries(worldgen, spec, sharedCtx);
    } catch {
      hallQueries = null;
    }
  };

  return {
    onMessage(msg: AudioProbeWorkerRequest | null | undefined): AudioProbeWorkerResponse | null {
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return null;
      if (msg.type === 'ring') {
        activeRingGen =
          typeof msg.ringGen === 'number' && Number.isFinite(msg.ringGen) ? msg.ringGen : -1;
        activeSpec = msg.spec && typeof msg.spec === 'object' ? msg.spec : null;
        acousticQueries = null;
        hallQueries = null;
        hallCache.ringSpec = null;
        hallCache.tileKey = '';
        hallCache.sites.length = 0;
        hallCache.stations.length = 0;
        hallCache.entrances.length = 0;
        if (activeSpec) {
          rebuildQueries(activeSpec);
          if (
            typeof worldgen.needsWorldGeneratorLoad === 'function' &&
            typeof worldgen.ensureGeneratorForSpec === 'function' &&
            worldgen.needsWorldGeneratorLoad(activeSpec)
          ) {
            const genAtRequest = activeRingGen;
            const specAtRequest = activeSpec;
            void worldgen
              .ensureGeneratorForSpec(specAtRequest)
              .then(() => {
                if (activeRingGen === genAtRequest && activeSpec === specAtRequest) {
                  rebuildQueries(specAtRequest);
                }
              })
              .catch(() => {
                // Keep canonical fallback queries if lazy generator chunk fails.
              });
          }
        }
        return null;
      }

      if (msg.type !== 'probe') return null;
      if (!activeSpec || msg.ringGen !== activeRingGen) {
        const empty = packAcousticProbeResult(undefined, 0);
        return {
          type: 'result',
          ringGen: msg.ringGen,
          seq: msg.seq,
          hasProbe: false,
          packed: empty.buffer as ArrayBuffer,
        };
      }

      posScratch.ts0 = msg.ts0;
      posScratch.s = msg.s;
      posScratch.u = msg.u;
      posScratch.h = msg.h;

      let probe: WorldAcousticProbe | undefined;
      if (acousticQueries) {
        try {
          probe = probeWorldAcoustics(activeSpec, posScratch, msg.yawRad, acousticQueries);
        } catch {
          probe = undefined;
        }
      }

      let hallResonance = 0;
      if (hallQueries) {
        try {
          hallResonance = computeBuildersHallResonance({
            spec: activeSpec,
            pos: posScratch,
            airDensity: msg.airDensity,
            airThicknessM: msg.airThicknessM,
            groundH: probe?.groundH,
            queries: hallQueries,
            cache: hallCache,
          });
        } catch {
          hallResonance = 0;
        }
      }

      const packed = packAcousticProbeResult(probe, hallResonance);
      return {
        type: 'result',
        ringGen: msg.ringGen,
        seq: msg.seq,
        hasProbe: probe !== undefined,
        packed: packed.buffer as ArrayBuffer,
      };
    },
  };
}

interface WorkerGlobalScopeLike {
  addEventListener: (type: 'message', listener: (ev: MessageEvent) => void) => void;
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
}

function isDedicatedWorkerContext(): boolean {
  return (
    typeof self !== 'undefined' &&
    typeof (self as { postMessage?: unknown }).postMessage === 'function' &&
    typeof window === 'undefined'
  );
}

if (isDedicatedWorkerContext()) {
  bootstrapSeededWorker(async () => {
    const worldgen = await import('./world-probe-worldgen-boot.ts');
    const host = createAudioProbeWorkerHost(worldgen);
    const scope = self as unknown as WorkerGlobalScopeLike;
    scope.addEventListener('message', (ev: MessageEvent) => {
      const response = host.onMessage(ev?.data as AudioProbeWorkerRequest | null | undefined);
      if (!response) return;
      try {
        scope.postMessage(response, [response.packed]);
      } catch {
        // Ignore postMessage errors during worker shutdown.
      }
    });
  });
}

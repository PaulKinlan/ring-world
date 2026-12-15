// Lazy runtime for `?flags=audio-stings` (#1401).
// Split out of `apps/web/src/flags/audio-stings.ts` so earned-moment tracking and polling stay
// off the cold-boot `wire` chunk.
import type { StingCaptionEvent, StingKind, StingPlayer } from '@arcward/audio';
import type { LightSample, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RingContext } from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import {
  AUDIO_CAPTIONS_CUE_EVENT,
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
} from './a11y-bridge.ts';
import {
  type AudioGestureUnlock,
  enqueueAudioPostUnlock,
  releaseUnlockedAudioContext,
} from './gesture-unlock.ts';
import {
  claimBeaconDeployMoment,
  claimBuilderAlloyDiscoveryMoment,
  claimDeepCavernMoment,
  claimDiscoveryMoment,
  claimOrbitalHandoffMoment,
  claimRelayRepairMoment,
  claimShelterWarmthMoment,
  claimSystemSpaceGateMoment,
  claimWorldExperienceMoment,
  createEarnedMomentTracker,
  evaluateEarnedMoment,
  evaluateHarmonicStingParams,
} from './moments.ts';
import { wrapAudioAbsS } from './slab.ts';

/** DOM event dispatched on `document` whenever an earned sting or waypoint lock fires. */
export const AUDIO_STING_CAPTION_EVENT = 'arcward:audio-sting-caption';

const BUILDING_ENCLOSURE_EVENT_NAME = 'arcward:building-enclosure';
const GEAR_BEACON_DEPLOYED_EVENT_NAME = 'arcward:gear-beacon-deployed';
const TRANSIT_RELAY_REPAIRED_EVENT_NAME = 'arcward:transit-relay-repaired';
const CRAFT_FLIGHT_ENVELOPE_EVENT_NAME = 'arcward:craft-flight-envelope';
const DIG_SALVAGE_YIELD_EVENT_NAME = 'arcward:dig-salvage-yield';
const CAVE_ACOUSTICS_EVENT_NAME = 'arcward:underground-cave-acoustics';
const CAVES_HUD_EVENT_NAME = 'arcward:caves-hud';
const SYSTEM_SPACE_RENDER_EVENT_NAME = 'arcward:system-space-render';
const WORLD_EXPERIENCE_EVENT_NAME = 'arcward:world-experience';
const EXPERIENCE_HARMONIC_EVENT_NAME = 'arcward:experience-harmonic';

const POLL_MS = 500;
/** Calmed linear base gains for UI and earned-moment stings (`#5273`, `Refs #5231`). */
export const STING_UI_BASE_GAIN = 0.3;
export const STING_MUSIC_BASE_GAIN = 0.28;

function clamp01(x: number): number {
  if (!(x > 0)) return 0;
  return Math.min(x, 1);
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function readEventDetail(ev: Event, seen: WeakSet<Event>): Record<string, unknown> | null {
  if (seen.has(ev)) return null;
  seen.add(ev);
  const detail = (ev as CustomEvent<unknown> | undefined)?.detail;
  return detail && typeof detail === 'object' && !Array.isArray(detail)
    ? (detail as Record<string, unknown>)
    : null;
}

function safeObsError(err: unknown, where: string): void {
  try {
    obs.error(err, { where });
  } catch {
    // Telemetry errors must never break sting teardown.
  }
}

export interface StingsBootHandle {
  onViewTime(timeS: number): void;
  onRepairs(repairedMask: number): void;
  onDiscovery(): void;
  onRingChange(next: AppRingUpdate): void;
  dispose(): void;
}

export interface StingsBootInitialState {
  readonly initialTimeS?: number;
  readonly initialRepairedMask?: number;
}

export function attachAudioStings(
  app: App,
  gesture: AudioGestureUnlock,
  initial: StingsBootInitialState | null = {},
): StingsBootHandle {
  const safeInitial: StingsBootInitialState =
    initial && typeof initial === 'object' && !Array.isArray(initial) ? initial : {};
  const initTimeVal = Object.hasOwn(safeInitial, 'initialTimeS')
    ? safeInitial.initialTimeS
    : undefined;
  const initMaskVal = Object.hasOwn(safeInitial, 'initialRepairedMask')
    ? safeInitial.initialRepairedMask
    : undefined;

  let disposed = false;
  let ctx: AudioContext | null = null;
  let player: StingPlayer | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;

  let lastTimeS =
    typeof initTimeVal === 'number' && Number.isFinite(initTimeVal)
      ? initTimeVal
      : (() => {
          try {
            const cur = app.readCurrentView?.();
            return cur && Number.isFinite(cur.timeS) ? cur.timeS : 0;
          } catch {
            return 0;
          }
        })();
  let hasSimTime = typeof initTimeVal === 'number' && Number.isFinite(initTimeVal);
  let repairedMask = (typeof initMaskVal === 'number' ? initMaskVal : 0) >>> 0;

  let audioMod: typeof import('./stings-audio-shim.ts') | undefined;
  let lightMod: typeof import('../shared/light-sample-shim.ts') | undefined;
  let worldgenMod: typeof import('../shared/worldgen-height-shim.ts') | undefined;
  let lightScratch: LightSample | undefined;
  let cachedSpec: RingSpec | undefined;
  let cachedWorldCtx: RingContext | null = null;
  let tracker = createEarnedMomentTracker();
  const seenCrossEvents = new WeakSet<Event>();
  let activeHarmonicStop: (() => void) | null = null;
  const stopActiveHarmonic = () => {
    const fn = activeHarmonicStop;
    activeHarmonicStop = null;
    try {
      fn?.();
    } catch {}
  };

  const applyPlayerGains = () => {
    if (disposed) return;
    const prefs = a11ySub.get();
    const muted = muteSub.get();
    if (muted || prefs.effectsGain <= 0) stopActiveHarmonic();
    if (!player) return;
    const muteFactor = muted ? 0 : 1;
    try {
      player.setUiGain(STING_UI_BASE_GAIN * prefs.uiGain * muteFactor);
      player.setMusicGain(STING_MUSIC_BASE_GAIN * prefs.effectsGain * muteFactor);
      player.setMono(prefs.monoAudio);
    } catch {
      // Ignore post-teardown player errors.
    }
  };

  const a11ySub = subscribeAudioA11yPreferences(() => {
    applyPlayerGains();
  });

  const muteSub = subscribeAudioMutePreference(() => {
    applyPlayerGains();
  });

  const emitCaption = (ev: StingCaptionEvent) => {
    if (disposed || typeof document === 'undefined') return;
    try {
      document.dispatchEvent(
        new CustomEvent<StingCaptionEvent>(AUDIO_STING_CAPTION_EVENT, { detail: ev }),
      );
    } catch {
      // Ignore DOM dispatch errors so cue caption still fires.
    }
    try {
      document.dispatchEvent(
        new CustomEvent(AUDIO_CAPTIONS_CUE_EVENT, {
          detail: {
            kind: `sting-${ev.kind}`,
            label: ev.label,
            direction: 'center',
            pan: 0,
            intensity: ev.category === 'music' ? 0.85 : 0.55,
            tsMs: performance.now(),
          },
        }),
      );
    } catch {
      // Ignore DOM dispatch errors.
    }
  };

  const triggerMoment = (kind: StingKind) => {
    if (disposed) return;
    if (!audioMod) {
      void lazyModules
        .then(() => {
          if (!disposed && audioMod) triggerMoment(kind);
        })
        .catch(() => {});
      return;
    }
    // Keep WCAG captions active regardless of gesture unlock or muted channel gain.
    const caption = audioMod.formatStingCaption(kind);
    if (caption) emitCaption(caption);
    if (typeof document !== 'undefined' && document.hidden) return;
    try {
      player?.play(kind);
    } catch {
      // Ignore audio player errors during teardown.
    }
  };

  const releaseAudio = () => {
    stopActiveHarmonic();
    const active = player;
    player = null;
    try {
      active?.dispose();
    } catch {
      // Ignore player dispose errors.
    }
    const closing = ctx;
    ctx = null;
    releaseUnlockedAudioContext(closing, gesture);
  };

  const onViewTime = (timeS: number) => {
    if (disposed || !Number.isFinite(timeS)) return;
    lastTimeS = timeS;
    hasSimTime = true;
  };

  const onRepairs = (mask: number) => {
    if (disposed) return;
    repairedMask = mask >>> 0;
  };

  const onDiscovery = () => {
    if (disposed) return;
    if (claimDiscoveryMoment(tracker, performance.now())) {
      triggerMoment('discovery');
    }
  };

  const onRingChange = (next: AppRingUpdate) => {
    if (disposed || !next || typeof next !== 'object') return;
    stopActiveHarmonic();
    tracker = createEarnedMomentTracker();
    lastTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
    hasSimTime = true;
    repairedMask = 0;
    cachedSpec = undefined;
    cachedWorldCtx = null;
    if (next.spec) {
      try {
        player?.setSeed(next.spec.seed);
      } catch {
        // Ignore player errors.
      }
    }
  };

  const onBuildingEnclosure = (ev: Event) => {
    const detail = disposed ? null : readEventDetail(ev, seenCrossEvents);
    if (!detail) return;
    const rawEnc = ownProp(detail, 'enclosure');
    const rawWarmth = ownProp(detail, 'hearthWarmth');
    const enc = typeof rawEnc === 'number' ? rawEnc : 0;
    const warmth = typeof rawWarmth === 'number' ? rawWarmth : 0;
    if (claimShelterWarmthMoment(tracker, enc, warmth)) {
      triggerMoment('discovery');
    }
  };

  const onGearBeaconDeployed = (ev: Event) => {
    if (disposed || seenCrossEvents.has(ev)) return;
    seenCrossEvents.add(ev);
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    const rawActive =
      detail && typeof detail === 'object' && !Array.isArray(detail)
        ? ownProp(detail, 'active')
        : undefined;
    if (
      claimBeaconDeployMoment(
        tracker,
        typeof rawActive === 'boolean' ? rawActive : true,
        performance.now(),
      )
    ) {
      triggerMoment('waypoint-lock');
    }
  };

  const onTransitRelayRepaired = (ev: Event) => {
    const detail = disposed ? null : readEventDetail(ev, seenCrossEvents);
    if (!detail) return;
    const rawStationId = ownProp(detail, 'stationId');
    const rawStatus = ownProp(detail, 'status');
    const stationId = typeof rawStationId === 'string' ? rawStationId : undefined;
    const status = typeof rawStatus === 'string' ? rawStatus : 'online';
    if (claimRelayRepairMoment(tracker, stationId, status, performance.now())) {
      triggerMoment('discovery');
    }
  };

  const onCraftFlightEnvelope = (ev: Event) => {
    const detail = disposed ? null : readEventDetail(ev, seenCrossEvents);
    if (!detail) return;
    if (claimOrbitalHandoffMoment(tracker, ownProp(detail, 'orbitalHandoffReady') === true)) {
      triggerMoment('arch-reveal');
    }
  };

  const onDigSalvageYield = (ev: Event) => {
    const detail = disposed ? null : readEventDetail(ev, seenCrossEvents);
    if (!detail) return;
    const rawStratum = ownProp(detail, 'stratum');
    const rawAlloy = ownProp(detail, 'builderAlloy');
    const stratum = typeof rawStratum === 'string' ? rawStratum : undefined;
    const alloy = typeof rawAlloy === 'number' ? rawAlloy : 0;
    if (claimBuilderAlloyDiscoveryMoment(tracker, stratum, alloy, performance.now())) {
      triggerMoment('discovery');
    }
  };

  const onCaveAcoustics = (ev: Event) => {
    const detail = disposed ? null : readEventDetail(ev, seenCrossEvents);
    if (!detail) return;
    const rawEnc = ownProp(detail, 'enclosure');
    const rawDepth = ownProp(detail, 'depthBelowM');
    const rawCaveKind = ownProp(detail, 'caveKind');
    const enc = typeof rawEnc === 'number' ? rawEnc : 0;
    const depth = typeof rawDepth === 'number' ? rawDepth : 0;
    const caveKind = typeof rawCaveKind === 'string' ? rawCaveKind : undefined;
    if (claimDeepCavernMoment(tracker, enc, depth, caveKind)) {
      triggerMoment('discovery');
    }
  };

  const onCavesHud = (ev: Event) => {
    const detail = disposed ? null : readEventDetail(ev, seenCrossEvents);
    if (!detail || ownProp(detail, 'active') === false) return;
    const rawEnc = ownProp(detail, 'enclosure');
    const rawDepth = ownProp(detail, 'depthBelowM');
    const enc = typeof rawEnc === 'number' ? rawEnc : 0;
    const depth = typeof rawDepth === 'number' ? rawDepth : 0;
    if (claimDeepCavernMoment(tracker, enc, depth, undefined)) {
      triggerMoment('discovery');
    }
  };

  const onSystemSpaceRender = (ev: Event) => {
    const detail = disposed ? null : readEventDetail(ev, seenCrossEvents);
    if (!detail) return;
    const active = ownProp(detail, 'active') === true;
    const rawPhase = ownProp(detail, 'plumeClimbPhase');
    const rawApproach = ownProp(detail, 'gateApproach01');
    const phase = typeof rawPhase === 'string' ? rawPhase : undefined;
    const approach = typeof rawApproach === 'number' ? rawApproach : 0;
    const handoff = ownProp(detail, 'orbitalHandoffReady') === true;
    if (claimSystemSpaceGateMoment(tracker, active, phase, approach, handoff)) {
      triggerMoment('arch-reveal');
    }
  };

  const onWorldExperience = (ev: Event) => {
    const detail = disposed ? null : readEventDetail(ev, seenCrossEvents);
    if (!detail) return;
    const rawSiteId = ownProp(detail, 'siteId');
    const siteId = typeof rawSiteId === 'string' ? rawSiteId : undefined;
    if (claimWorldExperienceMoment(tracker, siteId, performance.now())) {
      triggerMoment('discovery');
    }
  };

  const onExperienceHarmonic = (ev: Event) => {
    const mod = disposed ? null : audioMod;
    const detail = mod ? readEventDetail(ev, seenCrossEvents) : null;
    if (!detail || !mod || !ctx || ctx.state !== 'running' || muteSub.get()) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    const prefs = a11ySub.get();
    if (!(prefs.effectsGain > 0)) return;
    const params = evaluateHarmonicStingParams(tracker, detail, performance.now());
    if (!params) return;
    stopActiveHarmonic();
    try {
      activeHarmonicStop = mod.scheduleHarmonicBreath(
        ctx,
        params,
        prefs.effectsGain,
        prefs.monoAudio,
        (fn) => {
          if (activeHarmonicStop === fn) activeHarmonicStop = null;
        },
      );
    } catch {
      stopActiveHarmonic();
    }
  };

  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.hidden) stopActiveHarmonic();
  };

  const crossDoc = typeof document !== 'undefined' ? document : null;
  const crossWin = typeof window !== 'undefined' ? window : null;
  const crossEventPairs: ReadonlyArray<readonly [string, (ev: Event) => void]> = [
    [BUILDING_ENCLOSURE_EVENT_NAME, onBuildingEnclosure],
    [GEAR_BEACON_DEPLOYED_EVENT_NAME, onGearBeaconDeployed],
    [TRANSIT_RELAY_REPAIRED_EVENT_NAME, onTransitRelayRepaired],
    [CRAFT_FLIGHT_ENVELOPE_EVENT_NAME, onCraftFlightEnvelope],
    [DIG_SALVAGE_YIELD_EVENT_NAME, onDigSalvageYield],
    [CAVE_ACOUSTICS_EVENT_NAME, onCaveAcoustics],
    [CAVES_HUD_EVENT_NAME, onCavesHud],
    [SYSTEM_SPACE_RENDER_EVENT_NAME, onSystemSpaceRender],
    [WORLD_EXPERIENCE_EVENT_NAME, onWorldExperience],
    [EXPERIENCE_HARMONIC_EVENT_NAME, onExperienceHarmonic],
  ];
  crossDoc?.addEventListener('visibilitychange', onVisibilityChange, { passive: true });
  const attachCrossListeners = (target: EventTarget | null) => {
    if (!target) return;
    for (const [name, fn] of crossEventPairs) {
      try {
        target.addEventListener(name, fn, { passive: true });
      } catch {
        // Isolate host listener registration errors.
      }
    }
  };
  const detachCrossListeners = (target: EventTarget | null) => {
    if (!target) return;
    for (const [name, fn] of crossEventPairs) {
      try {
        target.removeEventListener(name, fn);
      } catch {
        // Isolate host listener cleanup errors.
      }
    }
  };
  attachCrossListeners(crossWin);
  if ((crossDoc as unknown) !== (crossWin as unknown)) {
    attachCrossListeners(crossDoc);
  }

  const pollMoments = () => {
    if (disposed || !lightMod || !lightScratch) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    const spec = app.spec;
    if (!spec) return;
    let live: ReturnType<App['readLiveView']>;
    try {
      live = app.readLiveView();
    } catch {
      return;
    }
    if (
      !live?.pos ||
      !Number.isFinite(live.pos.ts0) ||
      !Number.isFinite(live.pos.s) ||
      !Number.isFinite(live.pos.u) ||
      !Number.isFinite(live.pos.h)
    ) {
      return;
    }

    let curView: ReturnType<NonNullable<App['readCurrentView']>> | null = null;
    if (!hasSimTime) {
      try {
        curView = app.readCurrentView?.() ?? null;
      } catch {
        curView = null;
      }
    }
    const lightTimeS = curView && Number.isFinite(curView.timeS) ? curView.timeS : lastTimeS;
    const safeAbsS = wrapAudioAbsS(live.pos, spec.circumferenceM);
    lightMod.lightAtInto(spec, safeAbsS, live.pos.u, lightTimeS, lightScratch, repairedMask);
    const sunVis = Number.isFinite(lightScratch.sunVisible) ? clamp01(lightScratch.sunVisible) : 1;
    const skyLit = Number.isFinite(lightScratch.skyLight) ? clamp01(lightScratch.skyLight) : 1;
    const daylight = clamp01(0.75 * sunVis + 0.25 * skyLit);

    let groundH = 0;
    if (worldgenMod) {
      if (cachedSpec !== spec) {
        cachedSpec = spec;
        try {
          cachedWorldCtx = worldgenMod.ringContext(spec);
        } catch {
          cachedWorldCtx = null;
        }
      }
      if (cachedWorldCtx) {
        try {
          const h = worldgenMod.heightAt(cachedWorldCtx, live.pos.ts0, live.pos.s, live.pos.u);
          if (Number.isFinite(h)) groundH = h;
        } catch {
          groundH = 0;
        }
      }
    }

    const rawPitch = live.look?.[1];
    const pitchRad = typeof rawPitch === 'number' && Number.isFinite(rawPitch) ? rawPitch : 0;
    const moment = evaluateEarnedMoment(tracker, {
      daylight,
      aglM: Math.max(0, live.pos.h - groundH),
      groundH,
      pitchRad,
      nowMs: performance.now(),
    });
    if (moment) triggerMoment(moment);
  };

  const lazyModules = Promise.all([
    import('./stings-audio-shim.ts'),
    import('../shared/light-sample-shim.ts'),
    import('../shared/worldgen-height-shim.ts').catch(() => undefined),
  ]).then(([a, l, w]) => {
    if (disposed) return;
    audioMod = a;
    lightMod = l;
    worldgenMod = w;
    lightScratch = l.createLightSample();
    pollMoments();
    if (timer === undefined) {
      timer = setInterval(pollMoments, POLL_MS);
      (timer as unknown as { unref?: () => void }).unref?.();
    }
  });
  lazyModules.catch((err: unknown) => {
    if (!disposed) safeObsError(err, 'flag.audio-stings.init');
  });

  gesture.onUnlock(({ resumePromise }) => {
    if (disposed) return;
    const audioCtx = gesture.takeContext();
    if (!audioCtx) return;
    ctx = audioCtx;

    void Promise.all([lazyModules, resumePromise])
      .then(() => {
        if (disposed || !audioMod) {
          releaseAudio();
          return;
        }
        const startPlayer = () => {
          if (disposed || !audioMod) {
            releaseAudio();
            return;
          }
          const a11y = a11ySub.get();
          const muteFactor = muteSub.get() ? 0 : 1;
          player = audioMod.createStingPlayer(audioCtx, {
            seed: app.spec?.seed ?? 0x9e37_79b9,
            initialParams: {
              uiGain: STING_UI_BASE_GAIN * a11y.uiGain * muteFactor,
              musicGain: STING_MUSIC_BASE_GAIN * a11y.effectsGain * muteFactor,
              mono: a11y.monoAudio,
            },
          });
        };
        if (typeof AudioWorkletNode === 'function') {
          enqueueAudioPostUnlock(startPlayer, { isDisposed: () => disposed });
        } else {
          startPlayer();
        }
      })
      .catch((err: unknown) => {
        safeObsError(err, 'flag.audio-stings');
        releaseAudio();
      });
  });

  return {
    onViewTime,
    onRepairs,
    onDiscovery,
    onRingChange,
    dispose() {
      disposed = true;
      stopActiveHarmonic();
      crossDoc?.removeEventListener('visibilitychange', onVisibilityChange);
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      detachCrossListeners(crossWin);
      if ((crossDoc as unknown) !== (crossWin as unknown)) {
        detachCrossListeners(crossDoc);
      }
      cachedSpec = undefined;
      cachedWorldCtx = null;
      a11ySub.stop();
      muteSub.stop();
      releaseAudio();
    },
  };
}

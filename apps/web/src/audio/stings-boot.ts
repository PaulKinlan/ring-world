// Lazy runtime for `?flags=audio-stings` (#1401).
// Split out of `apps/web/src/flags/audio-stings.ts` so earned-moment tracking and polling stay
// off the cold-boot `wire` chunk.
import type { StingCaptionEvent, StingKind, StingPlayer } from '@arcward/audio';
import { absS, type LightSample, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RingContext } from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { AUDIO_CAPTIONS_CUE_EVENT, subscribeAudioA11yPreferences } from './a11y-bridge.ts';
import type { AudioGestureUnlock } from './gesture-unlock.ts';
import {
  claimBeaconDeployMoment,
  claimBuilderAlloyDiscoveryMoment,
  claimDeepCavernMoment,
  claimDiscoveryMoment,
  claimOrbitalHandoffMoment,
  claimRelayRepairMoment,
  claimShelterWarmthMoment,
  claimSystemSpaceGateMoment,
  createEarnedMomentTracker,
  evaluateEarnedMoment,
} from './moments.ts';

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

const POLL_MS = 500;
const STING_UI_BASE_GAIN = 0.7;
const STING_MUSIC_BASE_GAIN = 0.65;

function clamp01(x: number): number {
  if (!(x > 0)) return 0;
  return Math.min(x, 1);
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
  initial: StingsBootInitialState = {},
): StingsBootHandle {
  let disposed = false;
  let ctx: AudioContext | null = null;
  let player: StingPlayer | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;

  let lastTimeS =
    initial.initialTimeS !== undefined && Number.isFinite(initial.initialTimeS)
      ? initial.initialTimeS
      : (() => {
          const cur = app.readCurrentView?.();
          return cur && Number.isFinite(cur.timeS) ? cur.timeS : 0;
        })();
  let hasSimTime = initial.initialTimeS !== undefined;
  let repairedMask = (initial.initialRepairedMask ?? 0) >>> 0;

  let audioMod: typeof import('@arcward/audio') | undefined;
  let lightMod: typeof import('@arcward/light') | undefined;
  let worldgenMod: typeof import('@arcward/worldgen') | undefined;
  let lightScratch: LightSample | undefined;
  let cachedSpec: RingSpec | undefined;
  let cachedWorldCtx: RingContext | null = null;
  let cachedCustomGen: {
    heightAt(ctx: RingContext, ts0: number, s: number, u: number): number;
  } | null = null;
  let tracker = createEarnedMomentTracker();
  const seenCrossEvents = new WeakSet<Event>();

  const a11ySub = subscribeAudioA11yPreferences((prefs) => {
    if (disposed || !player) return;
    player.setUiGain(STING_UI_BASE_GAIN * prefs.uiGain);
    player.setMusicGain(STING_MUSIC_BASE_GAIN * prefs.effectsGain);
    player.setMono(prefs.monoAudio);
  });

  const emitCaption = (ev: StingCaptionEvent) => {
    if (disposed || typeof document === 'undefined') return;
    document.dispatchEvent(
      new CustomEvent<StingCaptionEvent>(AUDIO_STING_CAPTION_EVENT, { detail: ev }),
    );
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
    player?.play(kind);
  };

  const releaseAudio = () => {
    const active = player;
    player = null;
    active?.dispose();
    const closing = ctx;
    ctx = null;
    if (closing) void closing.close().catch(() => {});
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
    if (disposed) return;
    tracker = createEarnedMomentTracker();
    lastTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
    hasSimTime = true;
    repairedMask = 0;
    cachedSpec = undefined;
    cachedWorldCtx = null;
    cachedCustomGen = null;
    if (next.spec) player?.setSeed(next.spec.seed);
  };

  const onBuildingEnclosure = (ev: Event) => {
    if (disposed || seenCrossEvents.has(ev)) return;
    seenCrossEvents.add(ev);
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const enc = typeof detail.enclosure === 'number' ? detail.enclosure : 0;
    const warmth = typeof detail.hearthWarmth === 'number' ? detail.hearthWarmth : 0;
    if (claimShelterWarmthMoment(tracker, enc, warmth)) {
      triggerMoment('discovery');
    }
  };

  const onGearBeaconDeployed = (ev: Event) => {
    if (disposed || seenCrossEvents.has(ev)) return;
    seenCrossEvents.add(ev);
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    const active =
      detail && typeof detail === 'object' && typeof detail.active === 'boolean'
        ? detail.active
        : true;
    if (claimBeaconDeployMoment(tracker, active, performance.now())) {
      triggerMoment('waypoint-lock');
    }
  };

  const onTransitRelayRepaired = (ev: Event) => {
    if (disposed || seenCrossEvents.has(ev)) return;
    seenCrossEvents.add(ev);
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const stationId = typeof detail.stationId === 'string' ? detail.stationId : undefined;
    const status = typeof detail.status === 'string' ? detail.status : 'online';
    if (claimRelayRepairMoment(tracker, stationId, status, performance.now())) {
      triggerMoment('discovery');
    }
  };

  const onCraftFlightEnvelope = (ev: Event) => {
    if (disposed || seenCrossEvents.has(ev)) return;
    seenCrossEvents.add(ev);
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (claimOrbitalHandoffMoment(tracker, detail.orbitalHandoffReady === true)) {
      triggerMoment('arch-reveal');
    }
  };

  const onDigSalvageYield = (ev: Event) => {
    if (disposed || seenCrossEvents.has(ev)) return;
    seenCrossEvents.add(ev);
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const stratum = typeof detail.stratum === 'string' ? detail.stratum : undefined;
    const alloy = typeof detail.builderAlloy === 'number' ? detail.builderAlloy : 0;
    if (claimBuilderAlloyDiscoveryMoment(tracker, stratum, alloy, performance.now())) {
      triggerMoment('discovery');
    }
  };

  const onCaveAcoustics = (ev: Event) => {
    if (disposed || seenCrossEvents.has(ev)) return;
    seenCrossEvents.add(ev);
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const enc = typeof detail.enclosure === 'number' ? detail.enclosure : 0;
    const depth = typeof detail.depthBelowM === 'number' ? detail.depthBelowM : 0;
    const caveKind = typeof detail.caveKind === 'string' ? detail.caveKind : undefined;
    if (claimDeepCavernMoment(tracker, enc, depth, caveKind)) {
      triggerMoment('discovery');
    }
  };

  const onCavesHud = (ev: Event) => {
    if (disposed || seenCrossEvents.has(ev)) return;
    seenCrossEvents.add(ev);
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (detail.active === false) return;
    const enc = typeof detail.enclosure === 'number' ? detail.enclosure : 0;
    const depth = typeof detail.depthBelowM === 'number' ? detail.depthBelowM : 0;
    if (claimDeepCavernMoment(tracker, enc, depth, undefined)) {
      triggerMoment('discovery');
    }
  };

  const onSystemSpaceRender = (ev: Event) => {
    if (disposed || seenCrossEvents.has(ev)) return;
    seenCrossEvents.add(ev);
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const active = detail.active === true;
    const phase = typeof detail.plumeClimbPhase === 'string' ? detail.plumeClimbPhase : undefined;
    const approach = typeof detail.gateApproach01 === 'number' ? detail.gateApproach01 : 0;
    const handoff = detail.orbitalHandoffReady === true;
    if (claimSystemSpaceGateMoment(tracker, active, phase, approach, handoff)) {
      triggerMoment('arch-reveal');
    }
  };

  const crossDoc = typeof document !== 'undefined' ? document : null;
  const crossWin = typeof window !== 'undefined' ? window : null;
  const attachCrossListeners = (target: EventTarget | null) => {
    if (!target) return;
    target.addEventListener(BUILDING_ENCLOSURE_EVENT_NAME, onBuildingEnclosure, { passive: true });
    target.addEventListener(GEAR_BEACON_DEPLOYED_EVENT_NAME, onGearBeaconDeployed, {
      passive: true,
    });
    target.addEventListener(TRANSIT_RELAY_REPAIRED_EVENT_NAME, onTransitRelayRepaired, {
      passive: true,
    });
    target.addEventListener(CRAFT_FLIGHT_ENVELOPE_EVENT_NAME, onCraftFlightEnvelope, {
      passive: true,
    });
    target.addEventListener(DIG_SALVAGE_YIELD_EVENT_NAME, onDigSalvageYield, { passive: true });
    target.addEventListener(CAVE_ACOUSTICS_EVENT_NAME, onCaveAcoustics, { passive: true });
    target.addEventListener(CAVES_HUD_EVENT_NAME, onCavesHud, { passive: true });
    target.addEventListener(SYSTEM_SPACE_RENDER_EVENT_NAME, onSystemSpaceRender, { passive: true });
  };
  const detachCrossListeners = (target: EventTarget | null) => {
    if (!target) return;
    target.removeEventListener(BUILDING_ENCLOSURE_EVENT_NAME, onBuildingEnclosure);
    target.removeEventListener(GEAR_BEACON_DEPLOYED_EVENT_NAME, onGearBeaconDeployed);
    target.removeEventListener(TRANSIT_RELAY_REPAIRED_EVENT_NAME, onTransitRelayRepaired);
    target.removeEventListener(CRAFT_FLIGHT_ENVELOPE_EVENT_NAME, onCraftFlightEnvelope);
    target.removeEventListener(DIG_SALVAGE_YIELD_EVENT_NAME, onDigSalvageYield);
    target.removeEventListener(CAVE_ACOUSTICS_EVENT_NAME, onCaveAcoustics);
    target.removeEventListener(CAVES_HUD_EVENT_NAME, onCavesHud);
    target.removeEventListener(SYSTEM_SPACE_RENDER_EVENT_NAME, onSystemSpaceRender);
  };
  attachCrossListeners(crossWin);
  if ((crossDoc as unknown) !== (crossWin as unknown)) {
    attachCrossListeners(crossDoc);
  }

  const pollMoments = () => {
    if (disposed || !lightMod || !lightScratch) return;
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

    const curView = hasSimTime ? null : app.readCurrentView?.();
    const lightTimeS = curView && Number.isFinite(curView.timeS) ? curView.timeS : lastTimeS;
    lightMod.lightAtInto(spec, absS(live.pos), live.pos.u, lightTimeS, lightScratch, repairedMask);
    const sunVis = Number.isFinite(lightScratch.sunVisible) ? clamp01(lightScratch.sunVisible) : 1;
    const skyLit = Number.isFinite(lightScratch.skyLight) ? clamp01(lightScratch.skyLight) : 1;
    const daylight = clamp01(0.75 * sunVis + 0.25 * skyLit);

    let groundH = 0;
    if (worldgenMod) {
      if (cachedSpec !== spec) {
        cachedSpec = spec;
        cachedCustomGen = null;
        try {
          cachedWorldCtx = worldgenMod.ringContext(spec);
        } catch {
          cachedWorldCtx = null;
        }
        const genId = spec.generator;
        if (genId && genId !== 'ring-v1' && typeof worldgenMod.getWorldGenerator === 'function') {
          try {
            cachedCustomGen = worldgenMod.getWorldGenerator(genId) ?? null;
          } catch {
            cachedCustomGen = null;
          }
        }
      }
      if (cachedWorldCtx) {
        try {
          const h = cachedCustomGen
            ? cachedCustomGen.heightAt(cachedWorldCtx, live.pos.ts0, live.pos.s, live.pos.u)
            : worldgenMod.heightAt(cachedWorldCtx, live.pos.ts0, live.pos.s, live.pos.u);
          if (Number.isFinite(h)) groundH = h;
        } catch {
          groundH = 0;
        }
      }
    }

    const pitchRad = Number.isFinite(live.look[1]) ? live.look[1] : 0;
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
    import('@arcward/audio'),
    import('@arcward/light'),
    import('@arcward/worldgen').catch(() => undefined),
  ]).then(([a, l, w]) => {
    if (disposed) return;
    audioMod = a;
    lightMod = l;
    worldgenMod = w;
    lightScratch = l.createLightSample();
    pollMoments();
    if (timer === undefined) {
      timer = setInterval(pollMoments, POLL_MS);
    }
  });
  lazyModules.catch((err: unknown) => {
    if (!disposed) obs.error(err, { where: 'flag.audio-stings.init' });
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
        const a11y = a11ySub.get();
        player = audioMod.createStingPlayer(audioCtx, {
          seed: app.spec?.seed ?? 0x9e37_79b9,
          initialParams: {
            uiGain: STING_UI_BASE_GAIN * a11y.uiGain,
            musicGain: STING_MUSIC_BASE_GAIN * a11y.effectsGain,
            mono: a11y.monoAudio,
          },
        });
      })
      .catch((err: unknown) => {
        obs.error(err, { where: 'flag.audio-stings' });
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
      cachedCustomGen = null;
      a11ySub.stop();
      releaseAudio();
    },
  };
}

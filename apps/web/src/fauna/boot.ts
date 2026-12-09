// Lazy-loaded `?flags=fauna` end-to-end web coordinator (`docs/tasks/web-fauna-flag.md`, #1356).
// Bridges live `@arcward/worldgen` fauna catalogs & placements, `@arcward/light` solar phase,
// `sim-fauna` local steering, `render-fauna` transferable `FaunaRenderBatch` MessagePort frames,
// and gesture-gated `audio-fauna` stereo soundscapes + WCAG 2.2 AA directional accessibility cues.
import {
  absS,
  deltaPosS,
  floorMod,
  type RingKey,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App, AppRingUpdate } from '../app.ts';
import {
  AUDIO_FAUNA_CUE_EVENT,
  createMirrorFaunaAudioController,
  createMirrorFaunaSimulation,
  FAUNA_MAX_CREATURES,
  type FaunaAudioController,
  type FaunaAudioFrame,
  type FaunaCueEvent,
  type FaunaWorldAudioInput,
  type MirrorFaunaSim,
  probeFaunaSubmerged,
} from './mirror.ts';
import {
  createFaunaBatchPacker,
  createFaunaRenderSender,
  type FaunaRenderSender,
} from './render-bridge.ts';

/** CustomEvent name dispatched on `window` whenever `?flags=fauna` steps a frame. */
export const FAUNA_STATE_EVENT = 'arcward:fauna';

/** Default steady-state cadence (20 Hz = 50 ms) matching worker telemetry smoothness. */
export const FAUNA_DEFAULT_INTERVAL_MS = 50;

const AIR_THICKNESS_FALLBACK_M = 8_000;

export interface FaunaStatusSnapshot {
  readonly active: boolean;
  readonly ringKey: RingKey;
  readonly speciesCount: number;
  readonly creatureCount: number;
  readonly gliderCount: number;
  readonly grazerCount: number;
  readonly burrowerCount: number;
  readonly daylight: number;
  readonly submerged: boolean;
  readonly unlockedAudio: boolean;
  readonly audioFrame: FaunaAudioFrame;
}

export interface FaunaController {
  readonly snapshot: FaunaStatusSnapshot | null;
  stepNow(): FaunaStatusSnapshot | null;
  triggerScatter(radiusM?: number): number;
  unlockAudio(): void;
  stop(): void;
}

export interface AttachFaunaOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly renderPort?: MessagePort | null;
  readonly intervalMs?: number;
  readonly nowMs?: () => number;
  readonly createAudioController?: (opts: {
    readonly onCue?: (cue: FaunaCueEvent) => void;
  }) => FaunaAudioController;
}

interface MutableWorldAudioInput {
  ecologyHealth: number;
  birdScore: number;
  insectScore: number;
  gliderCount: number;
  grazerCount: number;
  burrowerCount: number;
  gliderPan: number;
  herdPan: number;
  daylight: number;
  shelter: number;
  submerged: number;
  airDensity: number;
  airThicknessM: number;
  heightM: number;
  faunaGain: number;
  mono: boolean;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function clamp01(x: number): number {
  return x > 0 ? Math.min(x, 1) : 0;
}

/**
 * Attaches the lazy `?flags=fauna` end-to-end simulation, render MessagePort bridge, and
 * gesture-gated audio + accessibility cue loop to `app`.
 */
export function attachFaunaExperience(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachFaunaOptions = {},
): FaunaController {
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const nowMs = opts.nowMs ?? (() => Date.now());
  const intervalMs = opts.intervalMs ?? FAUNA_DEFAULT_INTERVAL_MS;
  const dtS = Math.max(0.01, Math.min(0.25, intervalMs / 1000));

  let stopped = false;
  let sim: MirrorFaunaSim | null = null;
  let currentRingKey: RingKey | null = null;
  let lastSnapshot: FaunaStatusSnapshot | null = null;

  const packer = createFaunaBatchPacker(FAUNA_MAX_CREATURES);
  const sender: FaunaRenderSender | null = opts.renderPort
    ? createFaunaRenderSender(opts.renderPort)
    : null;

  const emitCue = (cue: FaunaCueEvent): void => {
    if (stopped || !win || typeof CustomEvent !== 'function') return;
    win.dispatchEvent(new CustomEvent(AUDIO_FAUNA_CUE_EVENT, { detail: cue }));
  };

  const audio: FaunaAudioController = (
    opts.createAudioController ?? ((audioOpts) => createMirrorFaunaAudioController(audioOpts))
  )({
    onCue: emitCue,
  });

  // Reusable zero-allocation scratch state for steady-state 20 Hz stepping.
  const lightSample = createLightSample();
  const creaturePos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const audioInput: MutableWorldAudioInput = {
    ecologyHealth: 0.7,
    birdScore: 0.5,
    insectScore: 0.4,
    gliderCount: 0,
    grazerCount: 0,
    burrowerCount: 0,
    gliderPan: 0,
    herdPan: 0,
    daylight: 0.75,
    shelter: 0,
    submerged: 0,
    airDensity: 1,
    airThicknessM: AIR_THICKNESS_FALLBACK_M,
    heightM: 0,
    faunaGain: 1,
    mono: false,
  };

  const initRing = (spec: RingSpec): void => {
    sim = createMirrorFaunaSimulation(spec);
    currentRingKey = ringKey(spec);
    sender?.clear(currentRingKey);
    obs.event('web.fauna.ring', {
      ring: spec.name,
      speciesCount: sim.catalog.species.length,
    });
  };

  const handleUnlock = (): void => {
    if (stopped) return;
    audio.unlock();
    removeUnlockListeners();
  };

  const removeUnlockListeners = (): void => {
    if (!doc) return;
    doc.removeEventListener('pointerdown', handleUnlock, true);
    doc.removeEventListener('keydown', handleUnlock, true);
  };

  if (doc) {
    doc.addEventListener('pointerdown', handleUnlock, { capture: true, passive: true });
    doc.addEventListener('keydown', handleUnlock, { capture: true, passive: true });
  }

  if (app.spec) {
    initRing(app.spec);
    obs.event('web.fauna.start', { ring: app.spec.name });
  }

  const unsubRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped || !next?.spec) return;
    initRing(next.spec);
  });

  const stepNow = (): FaunaStatusSnapshot | null => {
    if (stopped) return null;
    const spec = app.spec;
    if (!spec) return null;
    if (!sim || currentRingKey !== ringKey(spec)) {
      initRing(spec);
    }
    const activeSim = sim;
    const rk = currentRingKey;
    if (!activeSim || !rk) return null;

    const currentView = app.readCurrentView?.() ?? null;
    const liveView = app.readLiveView?.() ?? null;
    const pos = currentView?.pos ?? liveView?.pos;
    if (!isFinitePos(pos)) return lastSnapshot;

    const lookYaw = Number.isFinite(currentView?.look?.[0])
      ? (currentView?.look?.[0] as number)
      : Number.isFinite(liveView?.look?.[0])
        ? (liveView?.look?.[0] as number)
        : 0;
    const timeS = currentView && Number.isFinite(currentView.timeS) ? currentView.timeS : 43_200;

    activeSim.step(pos, timeS, dtS);

    const sAbs = floorMod(absS(pos), spec.circumferenceM);
    lightAtInto(spec, sAbs, pos.u, timeS, lightSample);
    const daylight = clamp01(
      Number.isFinite(lightSample.sunDirLocal[2])
        ? lightSample.sunDirLocal[2] * lightSample.sunVisible
        : 0.75,
    );
    const submerged = probeFaunaSubmerged(activeSim.ctx, pos);

    const creatures = activeSim.creatures;
    const species = activeSim.catalog.species;
    let gliderCount = 0;
    let grazerCount = 0;
    let burrowerCount = 0;
    let gliderPanSum = 0;
    let herdPanSum = 0;
    const C = spec.circumferenceM;

    for (let i = 0; i < creatures.count; i++) {
      const sp = species[creatures.speciesId[i] as number];
      if (!sp) continue;
      creaturePos.ts0 = creatures.ts0[i] as number;
      creaturePos.s = creatures.s[i] as number;
      creaturePos.u = creatures.u[i] as number;
      const ds = deltaPosS(pos, creaturePos, C);
      const du = creaturePos.u - pos.u;
      const angle = Math.atan2(du, ds);
      const pan = Math.sin(angle - lookYaw);

      if (sp.bodyPlan === 'glider') {
        gliderCount++;
        gliderPanSum += pan;
      } else if (sp.bodyPlan === 'burrower') {
        burrowerCount++;
        herdPanSum += pan;
      } else if (sp.bodyPlan === 'grazer') {
        grazerCount++;
        herdPanSum += pan;
      }
    }

    const herdTotal = grazerCount + burrowerCount;
    audioInput.ecologyHealth = 0.72;
    audioInput.birdScore = clamp01(daylight * 0.8 + (gliderCount > 0 ? 0.25 : 0));
    audioInput.insectScore = clamp01((1 - daylight * 0.4) * 0.65);
    audioInput.gliderCount = gliderCount;
    audioInput.grazerCount = grazerCount;
    audioInput.burrowerCount = burrowerCount;
    audioInput.gliderPan =
      gliderCount > 0 ? Math.max(-1, Math.min(1, gliderPanSum / gliderCount)) : 0;
    audioInput.herdPan = herdTotal > 0 ? Math.max(-1, Math.min(1, herdPanSum / herdTotal)) : 0;
    audioInput.daylight = daylight;
    audioInput.submerged = submerged ? 1 : 0;
    audioInput.airDensity = spec.atmosphere?.density ?? 1;
    audioInput.airThicknessM =
      (spec.atmosphere as { scaleHeightM?: number } | undefined)?.scaleHeightM ??
      AIR_THICKNESS_FALLBACK_M;
    audioInput.heightM = pos.h;

    const audioFrame = audio.updateWorldState(audioInput as FaunaWorldAudioInput, nowMs());

    if (sender) {
      const batch = packer.pack(rk, creatures.count, creatures, activeSim.speciesRenderSpecs);
      sender.send(batch);
    }

    const snapshot: FaunaStatusSnapshot = {
      active: true,
      ringKey: rk,
      speciesCount: species.length,
      creatureCount: creatures.count,
      gliderCount,
      grazerCount,
      burrowerCount,
      daylight,
      submerged,
      unlockedAudio: audio.unlocked,
      audioFrame,
    };
    lastSnapshot = snapshot;

    if (win && typeof CustomEvent === 'function') {
      win.dispatchEvent(new CustomEvent(FAUNA_STATE_EVENT, { detail: snapshot }));
    }

    return snapshot;
  };

  // Run first tick cleanly so `?flags=fauna` populates immediately, then tick at steady cadence.
  stepNow();
  const timerId = win ? win.setInterval(stepNow, intervalMs) : setInterval(stepNow, intervalMs);

  return {
    get snapshot() {
      return lastSnapshot;
    },
    stepNow,
    triggerScatter(radiusM = 80): number {
      if (stopped || !sim) return 0;
      const pos = app.readCurrentView?.()?.pos ?? app.readLiveView?.()?.pos;
      if (!isFinitePos(pos)) return 0;
      return sim.scatter(pos, radiusM);
    },
    unlockAudio(): void {
      if (!stopped) handleUnlock();
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      if (win) {
        win.clearInterval(timerId as number);
      } else {
        clearInterval(timerId);
      }
      removeUnlockListeners();
      unsubRing?.();
      sender?.clear();
      sender?.close();
      audio.dispose();
      lastSnapshot = null;
      obs.event('web.fauna.stop', { ring: currentRingKey ?? 'none' });
    },
  };
}

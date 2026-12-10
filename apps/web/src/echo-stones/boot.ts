import {
  createEchoStonePlayer,
  cueDirectionFromPan,
  ECHO_AUDIBLE_RANGE_M,
  ECHO_PLAYBACK_DURATION_S,
  ECHO_PROXIMITY_HUM_RANGE_M,
  type EchoStonePlayer,
  ringSeedToAudioSeed,
} from '@arcward/audio';
import {
  deltaPosS,
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  computeEchoPatina,
  ECHO_STONE_AUTHOR_LOCAL,
  type EchoStoneRecord,
  type EchoStoneRejectReason,
  formatCairnPhrase,
  MAX_ECHO_STONES_PER_RING,
  RingEchoStoneLog,
  TICK_HZ,
  validateEchoStonePlacement,
} from '@arcward/sim';
import {
  AUDIO_SOUNDSCAPE_CUE_EVENT,
  type AudioCaptionCue,
  ECHO_STONES_ACTION_EVENT,
  ECHO_STONES_DATASET_KEY,
  ECHO_STONES_EVENT,
  ECHO_STONES_READY_EVENT,
  type EchoStonesActionDetail,
  type EchoStonesPanelDetail,
  type EchoStonesPlaybackState,
  type EchoStonesStatusMessage,
  MAX_VISIBLE_ECHO_MARKERS,
  type UiEchoPlaybackPolicy,
  type UiEchoStoneItem,
} from '@arcward/ui';
import type { App } from '../app.ts';
import { subscribeAudioA11yPreferences } from '../audio/a11y-bridge.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  createEchoStoneStore,
  type EchoStoneStore,
  type EchoStoneStoreOptions,
  loadEchoPlaybackPolicy,
  type StorageLike,
  saveEchoPlaybackPolicy,
} from './store.ts';

export interface EchoStonesController {
  readonly ready: Promise<void>;
  readonly store: EchoStoneStore;
  readonly player: EchoStonePlayer;
  /** Opens the Echo-Stone composer modal (same path as pressing `KeyN`). */
  openComposer(): void;
  /** Current playback policy (`'manual'` default vs opt-in `'auto'`). */
  getPolicy(): UiEchoPlaybackPolicy;
  /** Sets the playback policy (`'manual'` or `'auto'`) and persists it non-throwingly. */
  setPolicy(policy: UiEchoPlaybackPolicy): void;
  /** Explicitly starts playing an Echo-Stone by ID. */
  playStone(id: string): boolean;
  /** Stops any active Echo-Stone playback immediately. */
  stopPlayback(): void;
  /** Flushes any queued private persistence writes immediately. */
  flush(): Promise<void>;
  /** Stops listeners, hides the UI panel, stops audio, flushes, and disposes resources. */
  stop(): void;
}

export interface AttachEchoStonesOptions extends EchoStoneStoreOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly store?: EchoStoneStore;
  readonly player?: EchoStonePlayer;
  readonly policyStorage?: StorageLike | null;
  readonly initialSpawnAnchor?: RingPos | null;
  readonly mono?: boolean;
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

function monotonicNowMs(): number {
  return typeof globalThis.performance?.now === 'function'
    ? globalThis.performance.now()
    : Date.now();
}

/** Conservative seam margin (fraction of one Option B pair) around glass skylight bays. */
export const WEB_ECHO_STONE_OPTION_B_SEAM_MARGIN = 0.04;

/** Atmosphere density at or below which acoustic Echo-Stone propagation is silent (vacuum). */
export const WEB_ECHO_STONE_VACUUM_DENSITY_THRESHOLD = 0.005;

/**
 * Resolves O'Neill Option B land/window pair count (`3` for `bands: 6`, odd `bands: 3`, or
 * omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1`),
 * returning `0` on open rings (`ends !== 'caps'`) and explicit Option A (`bands < 2`).
 */
export function resolveWebEchoStoneOptionBPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/** Overflow-safe multi-tile wrap of `pos` into `[0, circumferenceM)`. */
export function wrapWebEchoStoneAbsS(
  pos: Pick<RingPos, 'ts0' | 's'>,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const w = floorMod(raw, circumferenceM);
    return w === 0 ? 0 : w;
  }
  const tilesAround = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tilesAround) || tilesAround <= 0) return 0;
  const wrappedTs0 = floorMod(ts0, tilesAround);
  const wrappedS = floorMod(s, circumferenceM);
  const w = floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circumferenceM);
  return w === 0 ? 0 : w;
}

/** True when `pos` lies on an O'Neill Option B recessed glass window bay or seam margin. */
export function isWebEchoStonePosOnOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'>,
  margin = WEB_ECHO_STONE_OPTION_B_SEAM_MARGIN,
): boolean {
  const pairs = resolveWebEchoStoneOptionBPairs(spec);
  if (pairs <= 0 || !spec || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
    return false;
  }
  const safeMargin = Number.isFinite(margin) ? Math.max(0, Math.min(0.2, margin)) : 0;
  const sAbs = wrapWebEchoStoneAbsS(pos, spec.circumferenceM);
  const phase = floorMod((sAbs / spec.circumferenceM) * pairs, 1);
  return phase >= 0.5 - safeMargin || phase < safeMargin;
}

/**
 * True when acoustic Echo-Stones cannot propagate on this ring: airless vacuum
 * (`atmosphere.density <= 0.005`) or `'wrecked'` hulk condition.
 */
export function isEchoStoneRingSilent(
  spec: Pick<RingSpec, 'atmosphere' | 'condition'> | null | undefined,
): boolean {
  if (!spec) return false;
  if (spec.condition === 'wrecked') return true;
  const rawDensity = spec.atmosphere?.density;
  if (typeof rawDensity === 'number' && Number.isFinite(rawDensity)) {
    return rawDensity <= WEB_ECHO_STONE_VACUUM_DENSITY_THRESHOLD;
  }
  return false;
}

/**
 * Returns true when `KeyN` must be ignored because a modal dialog is open, an editable input
 * has focus, modifier/repeat keys are held, or clean-view mode (`.aw-clean`) is active.
 */
export function shouldIgnoreEchoStoneHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return true;
  let pathTarget: EventTarget | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      pathTarget = e.composedPath()[0] ?? undefined;
    } catch {
      pathTarget = undefined;
    }
  }
  if (isEditableKeyTarget(pathTarget ?? e.target) || isEditableKeyTarget(doc?.activeElement)) {
    return true;
  }
  if (hasOpenModalDialog(doc)) return true;
  if (doc?.documentElement?.classList?.contains('aw-clean')) return true;
  if (doc?.body?.classList?.contains('aw-clean')) return true;
  if (typeof doc?.querySelector === 'function') {
    try {
      if (
        doc.querySelector('[aria-modal="true"]:not([hidden])') !== null ||
        doc.querySelector('.aw-ui.aw-clean') !== null
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

const ECHO_STONE_BASE_VOLUME = 0.85;

const REJECT_MESSAGES: Readonly<Record<EchoStoneRejectReason, string>> = {
  disabled: 'Echo-Stones are not enabled on this ring.',
  'no-ring': 'Ring is still loading; try again in a moment.',
  'invalid-timbre': 'Choose one of the 4 resonator timbres.',
  'invalid-cadence': 'Choose one of the 6 harmonic cadences.',
  'invalid-phrase': 'Choose valid Tier 1 phrase options before placing.',
  'invalid-pos': 'Current position is unavailable; wait for terrain to settle.',
  'out-of-bounds': 'Cannot place an Echo-Stone past the ring rim walls.',
  'out-of-reach': 'Move closer to place an Echo-Stone at this spot (within 12 m).',
  'protected-zone': 'Cannot place within 35 m of a landmark or spawn overlook.',
  'in-water': 'Ground is submerged too deeply (max 0.4 m water depth).',
  cooldown: 'Placement cooling down — wait 10 seconds before placing another.',
  capacity: 'Maximum Echo-Stones (24) reached on this ring; remove one first.',
};

function computeSpatialPan(
  spec: RingSpec,
  listenerPos: RingPos,
  listenerYaw: number,
  targetPos: RingPos,
  mono: boolean,
): number {
  if (mono) return 0;
  if (
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    !isFinitePos(listenerPos) ||
    !isFinitePos(targetPos)
  ) {
    return 0;
  }
  const ds = deltaPosS(listenerPos, targetPos, spec.circumferenceM);
  const du = targetPos.u - listenerPos.u;
  const horiz = Math.hypot(ds, du);
  if (!(horiz > 1e-4) || !Number.isFinite(listenerYaw)) return 0;
  // Camera frame: yaw = 0 faces +s, +u is right, increasing yaw turns right toward +u.
  const rightProj = -ds * Math.sin(listenerYaw) + du * Math.cos(listenerYaw);
  const pan = rightProj / horiz;
  return Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
}

function stoneAudioSeed(spec: RingSpec, stone: EchoStoneRecord): number {
  const base = ringSeedToAudioSeed(spec.seed);
  return (base ^ Math.imul(stone.seq, 0x9e37_79b1)) >>> 0 || 1;
}

/**
 * Main-thread coordinator for `?flags=echo-stones` (task `audio-echo-stones`, #193):
 * bridges `RingEchoStoneLog`, private per-`RingKey` OPFS/IDB `EchoStoneStore`, spatial
 * `EchoStonePlayer` (strict press-to-play default `'manual'`, opt-in `'auto'`), synchronized
 * `AUDIO_SOUNDSCAPE_CUE_EVENT` directional captions, guarded `KeyN` composer hotkey, and
 * `ECHO_STONES_READY_EVENT` handshake with `@arcward/ui`.
 */
export function attachEchoStones(
  app: Pick<
    App,
    | 'spec'
    | 'sim'
    | 'address'
    | 'readLiveView'
    | 'readCurrentView'
    | 'onRingChange'
    | 'exitPointerLock'
  >,
  opts: AttachEchoStonesOptions = {},
): EchoStonesController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const ownsStore = opts.store === undefined;
  const store = opts.store ?? createEchoStoneStore(opts);
  const ownsPlayer = opts.player === undefined;
  const player = opts.player ?? createEchoStonePlayer();
  const forcedMono = Boolean(opts.mono);

  let stopped = false;
  const a11ySub = subscribeAudioA11yPreferences(
    (prefs) => {
      if (stopped) return;
      mono = forcedMono || prefs.monoAudio;
      player.setVolume(ECHO_STONE_BASE_VOLUME * prefs.effectsGain);
      player.updateSpatial({ mono });
    },
    { doc: doc ?? null },
  );
  const initialA11y = a11ySub.get();
  let mono = forcedMono || initialA11y.monoAudio;
  if (initialA11y.effectsGain !== 1) {
    player.setVolume(ECHO_STONE_BASE_VOLUME * initialA11y.effectsGain);
  }
  if (mono) {
    player.updateSpatial({ mono: true });
  }
  let loadGen = 0;
  let openComposerNonce = 0;
  let statusNonce = 0;
  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = activeSpec ? ringKey(activeSpec) : '';
  let log: RingEchoStoneLog | null = activeSpec ? new RingEchoStoneLog(activeRingKey) : null;
  let spawnAnchor: RingPos | null = isFinitePos(opts.initialSpawnAnchor)
    ? { ...opts.initialSpawnAnchor }
    : null;
  let lastViewPos: RingPos | null = null;
  let lastViewYaw = 0;
  let lastSimTimeS = 0;
  let lastSimTick = 0;
  let lastPlaceTick = -100_000;
  let lastStatus: EchoStonesStatusMessage | null = null;
  let policy: UiEchoPlaybackPolicy = loadEchoPlaybackPolicy(opts.policyStorage);

  let playingStoneId: string | null = null;
  let playingStartedMs = 0;
  let lastAutoPlayedId: string | null = null;
  let playbackTimer: ReturnType<typeof setInterval> | undefined;

  if (doc?.documentElement?.dataset) {
    doc.documentElement.dataset[ECHO_STONES_DATASET_KEY] = '1';
  }

  const currentPose = (): { pos: RingPos; yaw: number } | null => {
    const live = app.readLiveView();
    if (live && isFinitePos(live.pos)) {
      return { pos: live.pos, yaw: Number.isFinite(live.look[0]) ? live.look[0] : 0 };
    }
    const snap = app.readCurrentView?.();
    if (snap && isFinitePos(snap.pos)) {
      return { pos: snap.pos, yaw: Number.isFinite(snap.look[0]) ? snap.look[0] : 0 };
    }
    if (isFinitePos(lastViewPos)) {
      return { pos: lastViewPos, yaw: Number.isFinite(lastViewYaw) ? lastViewYaw : 0 };
    }
    return null;
  };

  const readViewInto = (out: ViewState): boolean => {
    const live = app.readLiveView();
    if (live && isFinitePos(live.pos)) {
      out.ts0 = live.pos.ts0;
      out.s = live.pos.s;
      out.u = live.pos.u;
      out.h = live.pos.h;
      out.yaw = Number.isFinite(live.look[0]) ? live.look[0] : 0;
      out.pitch = Number.isFinite(live.look[1]) ? live.look[1] : 0;
      out.fovRad = 1.2;
      out.tick = Number.isFinite(live.tick) ? live.tick : lastSimTick;
      out.timeS = lastSimTimeS;
      return true;
    }
    const snap = app.readCurrentView?.();
    if (snap && isFinitePos(snap.pos)) {
      out.ts0 = snap.pos.ts0;
      out.s = snap.pos.s;
      out.u = snap.pos.u;
      out.h = snap.pos.h;
      out.yaw = Number.isFinite(snap.look[0]) ? snap.look[0] : 0;
      out.pitch = Number.isFinite(snap.look[1]) ? snap.look[1] : 0;
      out.fovRad = 1.2;
      out.tick = 0;
      out.timeS = Number.isFinite(snap.timeS) ? snap.timeS : lastSimTimeS;
      return true;
    }
    return false;
  };

  const emitCaptionCue = (label: string, pan: number, intensity: number): void => {
    if (!doc) return;
    const cue: AudioCaptionCue = {
      kind: 'echo-stone',
      label: `Echo-Stone: ${label}`,
      direction: cueDirectionFromPan(mono ? 0 : pan),
      pan: mono ? 0 : pan,
      intensity: Math.min(1, Math.max(0.1, intensity)),
      tsMs: Date.now(),
    };
    doc.dispatchEvent(
      new CustomEvent<AudioCaptionCue>(AUDIO_SOUNDSCAPE_CUE_EVENT, { detail: cue }),
    );
  };

  const clearPlaybackTimer = (): void => {
    if (playbackTimer !== undefined) {
      clearInterval(playbackTimer);
      playbackTimer = undefined;
    }
  };

  const buildPlaybackState = (): EchoStonesPlaybackState | null => {
    if (!playingStoneId || !activeSpec || !log) return null;
    const stone = log.get(playingStoneId);
    if (!stone) return null;
    const pose = currentPose();
    const pan = pose ? computeSpatialPan(activeSpec, pose.pos, pose.yaw, stone.pos, mono) : 0;
    const elapsedS = (monotonicNowMs() - playingStartedMs) / 1000;
    const progress = Math.min(1, Math.max(0, elapsedS / ECHO_PLAYBACK_DURATION_S));
    return {
      stoneId: stone.id,
      active: true,
      progress,
      timbre: stone.timbre,
      cadence: stone.cadence,
      label: formatCairnPhrase(stone.phrase),
      direction: cueDirectionFromPan(mono ? 0 : pan),
      patina: computeEchoPatina(stone, lastSimTimeS),
    };
  };

  const publish = (extra?: { readonly openComposerNonce?: number }): void => {
    if (stopped || !doc) return;
    const spec = activeSpec;
    const currentLog = log;
    if (!spec || !currentLog) {
      doc.dispatchEvent(
        new CustomEvent<EchoStonesPanelDetail>(ECHO_STONES_EVENT, {
          detail: { active: false },
        }),
      );
      return;
    }

    const pose = currentPose() ?? { pos: { ts0: 0, s: 0, u: 0, h: 0 }, yaw: 0 };
    const nearby = currentLog
      .queryNearby(spec, pose.pos, ECHO_AUDIBLE_RANGE_M, MAX_VISIBLE_ECHO_MARKERS, lastSimTimeS)
      .filter((hit) => !isWebEchoStonePosOnOptionBWindow(spec, hit.stone.pos));

    const items: UiEchoStoneItem[] = nearby.map((hit) => {
      const pan = computeSpatialPan(spec, pose.pos, pose.yaw, hit.stone.pos, mono);
      return {
        id: hit.stone.id,
        pos: hit.stone.pos,
        timbre: hit.stone.timbre,
        cadence: hit.stone.cadence,
        phrase: hit.stone.phrase,
        label: formatCairnPhrase(hit.stone.phrase),
        patina: hit.patina,
        distanceM: hit.distanceM,
        direction: cueDirectionFromPan(mono ? 0 : pan),
        author: hit.stone.author,
      };
    });

    const nearestHit =
      items[0] && items[0].distanceM <= ECHO_PROXIMITY_HUM_RANGE_M ? items[0] : null;
    const silentRing = isEchoStoneRingSilent(spec);
    const rawDensity = spec.atmosphere?.density;
    const airDensity = silentRing
      ? 0
      : typeof rawDensity === 'number' && Number.isFinite(rawDensity)
        ? rawDensity
        : 1;

    // Update spatial player with either active playing stone or nearest proximity hum stone.
    const activeStone = playingStoneId ? currentLog.get(playingStoneId) : undefined;
    if (silentRing) {
      if (playingStoneId) {
        player.stop();
        playingStoneId = null;
        clearPlaybackTimer();
      }
      player.updateSpatial({
        active: false,
        distanceM: ECHO_AUDIBLE_RANGE_M + 1,
        pan: 0,
        airDensity: 0,
        mono,
      });
    } else if (
      activeStone &&
      !isWebEchoStonePosOnOptionBWindow(spec, activeStone.pos) &&
      Number.isFinite(spec.circumferenceM) &&
      spec.circumferenceM > 0
    ) {
      const ds = deltaPosS(pose.pos, activeStone.pos, spec.circumferenceM);
      const distM = Math.hypot(ds, activeStone.pos.u - pose.pos.u, activeStone.pos.h - pose.pos.h);
      const pan = computeSpatialPan(spec, pose.pos, pose.yaw, activeStone.pos, mono);
      const elapsedS = (monotonicNowMs() - playingStartedMs) / 1000;
      if (
        !Number.isFinite(distM) ||
        distM > ECHO_AUDIBLE_RANGE_M ||
        elapsedS >= ECHO_PLAYBACK_DURATION_S
      ) {
        player.stop();
        playingStoneId = null;
        clearPlaybackTimer();
      } else {
        player.updateSpatial({
          active: true,
          timbre: activeStone.timbre,
          cadence: activeStone.cadence,
          seed: stoneAudioSeed(spec, activeStone),
          patina: computeEchoPatina(activeStone, lastSimTimeS),
          distanceM: distM,
          pan,
          airDensity,
          mono,
          gain: 1,
        });
      }
    } else if (nearestHit) {
      const nearestRecord = currentLog.get(nearestHit.id);
      const pan = computeSpatialPan(spec, pose.pos, pose.yaw, nearestHit.pos, mono);
      player.updateSpatial({
        active: true,
        timbre: nearestHit.timbre,
        cadence: nearestHit.cadence,
        ...(nearestRecord ? { seed: stoneAudioSeed(spec, nearestRecord) } : {}),
        patina: nearestHit.patina,
        distanceM: nearestHit.distanceM,
        pan,
        airDensity,
        mono,
      });
    } else {
      player.updateSpatial({
        active: false,
        distanceM: ECHO_AUDIBLE_RANGE_M + 1,
        pan: 0,
        airDensity,
        mono,
      });
    }

    const detail: EchoStonesPanelDetail = {
      active: true,
      stones: items,
      nearest: nearestHit,
      totalCount: currentLog.count,
      maxCount: MAX_ECHO_STONES_PER_RING,
      playbackPolicy: policy,
      playback: buildPlaybackState(),
      statusMessage: lastStatus,
      readView: readViewInto,
      ...(extra?.openComposerNonce !== undefined
        ? { openComposerNonce: extra.openComposerNonce }
        : {}),
    };
    doc.dispatchEvent(new CustomEvent<EchoStonesPanelDetail>(ECHO_STONES_EVENT, { detail }));
  };

  const stopPlayback = (): void => {
    clearPlaybackTimer();
    playingStoneId = null;
    player.stop();
    publish();
  };

  const playStone = (id: string): boolean => {
    if (stopped || !activeSpec || !log || typeof id !== 'string' || !id) return false;
    if (isEchoStoneRingSilent(activeSpec)) return false;
    if (!Number.isFinite(activeSpec.circumferenceM) || activeSpec.circumferenceM <= 0) return false;
    const stone = log.get(id);
    if (!stone) return false;
    if (isWebEchoStonePosOnOptionBWindow(activeSpec, stone.pos)) return false;
    const pose = currentPose() ?? { pos: { ts0: 0, s: 0, u: 0, h: 0 }, yaw: 0 };
    const ds = deltaPosS(pose.pos, stone.pos, activeSpec.circumferenceM);
    const distM = Math.hypot(ds, stone.pos.u - pose.pos.u, stone.pos.h - pose.pos.h);
    if (!Number.isFinite(distM) || distM > ECHO_AUDIBLE_RANGE_M) return false;

    const pan = computeSpatialPan(activeSpec, pose.pos, pose.yaw, stone.pos, mono);
    const patina = computeEchoPatina(stone, lastSimTimeS);
    const rawDensity = activeSpec.atmosphere?.density;
    const airDensity =
      typeof rawDensity === 'number' && Number.isFinite(rawDensity) ? rawDensity : 1;

    playingStoneId = stone.id;
    playingStartedMs = monotonicNowMs();
    player.play({
      timbre: stone.timbre,
      cadence: stone.cadence,
      seed: stoneAudioSeed(activeSpec, stone),
      patina,
      distanceM: distM,
      pan,
      airDensity,
      mono,
      gain: 1,
    });

    const label = formatCairnPhrase(stone.phrase);
    const intensity = Math.max(0.2, 1 - distM / ECHO_AUDIBLE_RANGE_M);
    emitCaptionCue(label, pan, intensity);
    obs.count('echo_stones.play', 1);
    obs.event('echo_stones.play', { timbre: stone.timbre, cadence: stone.cadence });

    clearPlaybackTimer();
    playbackTimer = setInterval(() => {
      if (stopped || !playingStoneId) {
        clearPlaybackTimer();
        return;
      }
      if ((monotonicNowMs() - playingStartedMs) / 1000 >= ECHO_PLAYBACK_DURATION_S) {
        playingStoneId = null;
        player.stop();
        clearPlaybackTimer();
      }
      publish();
    }, 150);

    publish();
    return true;
  };

  const maybeAutoPlayNearby = (pos: RingPos): void => {
    if (!activeSpec || !log || log.count === 0 || isEchoStoneRingSilent(activeSpec)) {
      lastAutoPlayedId = null;
      return;
    }
    const hits = log.queryNearby(activeSpec, pos, ECHO_PROXIMITY_HUM_RANGE_M, 1, lastSimTimeS);
    const closest = hits[0];
    if (!closest || isWebEchoStonePosOnOptionBWindow(activeSpec, closest.stone.pos)) {
      lastAutoPlayedId = null;
      return;
    }
    if (policy !== 'auto') return;
    if (playingStoneId === null && closest.stone.id !== lastAutoPlayedId) {
      lastAutoPlayedId = closest.stone.id;
      playStone(closest.stone.id);
    }
  };

  const loadRing = async (spec: RingSpec): Promise<void> => {
    const gen = ++loadGen;
    clearPlaybackTimer();
    playingStoneId = null;
    lastAutoPlayedId = null;
    player.stop();

    activeSpec = spec;
    activeRingKey = ringKey(spec);
    log = new RingEchoStoneLog(activeRingKey);
    lastPlaceTick = -100_000;
    lastStatus = null;
    publish();

    let snap: ReturnType<RingEchoStoneLog['exportSnapshot']> | null = null;
    try {
      snap = await store.load(activeRingKey, spec.circumferenceM);
    } catch (err) {
      obs.error(err, { kind: 'echo_stones.load', ringKey: activeRingKey });
      snap = null;
    }
    if (stopped || gen !== loadGen || !log) return;
    if (snap) {
      log.importSnapshot(snap, spec.circumferenceM);
    }
    publish();
  };

  const offView = app.sim?.on('view', (m) => {
    if (stopped) return;
    if (!isFinitePos(m.pos)) {
      return;
    }
    lastViewPos = m.pos;
    lastViewYaw = Number.isFinite(m.look[0]) ? m.look[0] : 0;
    if (spawnAnchor === null) {
      spawnAnchor = { ...m.pos };
    }
    if (Number.isFinite(m.timeS)) {
      lastSimTimeS = m.timeS;
      lastSimTick = Math.max(lastSimTick, Math.floor(m.timeS * TICK_HZ));
    }
    maybeAutoPlayNearby(m.pos);
    publish();
  });

  const offRingChange = app.onRingChange?.((next) => {
    if (stopped) return;
    void store.flush().catch(() => {});
    if (isFinitePos(next.spawn)) {
      spawnAnchor = { ...next.spawn };
      lastViewPos = { ...next.spawn };
    } else {
      spawnAnchor = null;
      lastViewPos = null;
    }
    lastViewYaw = Number.isFinite(next.look?.[0]) ? next.look[0] : 0;
    lastSimTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
    lastSimTick = Math.floor(lastSimTimeS * TICK_HZ);
    void loadRing(next.spec);
  });

  const setPolicy = (next: UiEchoPlaybackPolicy): void => {
    if (stopped) return;
    const normalized: UiEchoPlaybackPolicy = next === 'auto' ? 'auto' : 'manual';
    policy = normalized;
    saveEchoPlaybackPolicy(normalized, opts.policyStorage);
    obs.event('echo_stones.policy', { policy: normalized });
    if (normalized === 'manual') {
      lastAutoPlayedId = null;
    }
    publish();
  };

  const onAction = (evt: Event): void => {
    if (stopped || !activeSpec || !log) return;
    const detail = (evt as CustomEvent<EchoStonesActionDetail | undefined>).detail;
    if (
      !detail ||
      typeof detail !== 'object' ||
      Array.isArray(detail) ||
      !Object.hasOwn(detail, 'type')
    ) {
      return;
    }

    switch (detail.type) {
      case 'play':
        if (Object.hasOwn(detail, 'id')) playStone(detail.id);
        return;
      case 'stop':
        stopPlayback();
        return;
      case 'preview':
        if (Object.hasOwn(detail, 'timbre') && Object.hasOwn(detail, 'cadence')) {
          player.preview(detail.timbre, detail.cadence, ringSeedToAudioSeed(activeSpec.seed));
        }
        return;
      case 'setPolicy':
        if (Object.hasOwn(detail, 'policy')) setPolicy(detail.policy);
        return;
      case 'place': {
        const pose = currentPose();
        const live = app.readLiveView();
        const tick =
          live && Number.isFinite(live.tick) ? Math.max(live.tick, lastSimTick) : lastSimTick;
        if (!pose) {
          lastStatus = {
            kind: 'error',
            text: REJECT_MESSAGES['invalid-pos'],
            nonce: ++statusNonce,
          };
          publish();
          return;
        }
        if (isWebEchoStonePosOnOptionBWindow(activeSpec, pose.pos)) {
          obs.count('echo_stones.rejected', 1);
          obs.event('echo_stones.rejected', { reason: 'out-of-bounds' });
          lastStatus = {
            kind: 'error',
            text: "Cannot place an Echo-Stone on an O'Neill glass window strip.",
            nonce: ++statusNonce,
          };
          publish();
          return;
        }
        const reason = validateEchoStonePlacement(
          log,
          {
            pos: pose.pos,
            timbre: detail.timbre,
            cadence: detail.cadence,
            phrase: detail.phrase,
          },
          {
            spec: activeSpec,
            playerPos: pose.pos,
            tick,
            lastPlaceTick,
            spawnAnchor,
          },
        );
        if (reason !== null) {
          obs.count('echo_stones.rejected', 1);
          obs.event('echo_stones.rejected', { reason });
          lastStatus = {
            kind: 'error',
            text: REJECT_MESSAGES[reason],
            nonce: ++statusNonce,
          };
          publish();
          return;
        }
        const { stone } = log.applyPlace(
          pose.pos,
          detail.timbre,
          detail.cadence,
          detail.phrase,
          lastSimTimeS,
          activeSpec.circumferenceM,
          ECHO_STONE_AUTHOR_LOCAL,
        );
        if (Number.isFinite(tick)) {
          lastPlaceTick = tick;
        }
        // Mark placed stone as already auto-played so standing next to your own freshly
        // placed stone doesn't immediately ambush you even if auto-play is enabled.
        lastAutoPlayedId = stone.id;
        store.save(log.exportSnapshot());
        lastStatus = {
          kind: 'info',
          text: 'Echo-Stone placed',
          nonce: ++statusNonce,
        };
        publish();
        return;
      }
      case 'remove': {
        if (typeof detail.id !== 'string' || !detail.id) return;
        const removed = log.applyRemove(detail.id, lastSimTimeS, ECHO_STONE_AUTHOR_LOCAL);
        if (!removed) return;
        if (playingStoneId === detail.id) {
          stopPlayback();
        }
        if (lastAutoPlayedId === detail.id) {
          lastAutoPlayedId = null;
        }
        store.save(log.exportSnapshot());
        lastStatus = {
          kind: 'info',
          text: 'Echo-Stone removed',
          nonce: ++statusNonce,
        };
        publish();
        return;
      }
    }
  };

  const openComposer = (): void => {
    if (stopped) return;
    app.exitPointerLock();
    openComposerNonce++;
    publish({ openComposerNonce });
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || e.code !== 'KeyN') return;
    if (shouldIgnoreEchoStoneHotkey(e, doc)) return;
    e.preventDefault();
    openComposer();
  };

  const onReady = (): void => {
    if (stopped) return;
    publish();
  };

  doc?.addEventListener(ECHO_STONES_ACTION_EVENT, onAction);
  doc?.addEventListener(ECHO_STONES_READY_EVENT, onReady);
  win?.addEventListener('keydown', onKeyDown);

  const initialView = app.readCurrentView?.();
  if (initialView && isFinitePos(initialView.pos)) {
    lastViewPos = initialView.pos;
    lastViewYaw = Number.isFinite(initialView.look[0]) ? initialView.look[0] : 0;
    if (spawnAnchor === null) spawnAnchor = { ...initialView.pos };
    if (Number.isFinite(initialView.timeS)) {
      lastSimTimeS = initialView.timeS;
      lastSimTick = Math.floor(initialView.timeS * TICK_HZ);
    }
  } else {
    const live = app.readLiveView();
    if (live && isFinitePos(live.pos)) {
      lastViewPos = live.pos;
      lastViewYaw = Number.isFinite(live.look[0]) ? live.look[0] : 0;
      if (spawnAnchor === null) spawnAnchor = { ...live.pos };
      lastSimTick = Number.isFinite(live.tick) ? live.tick : 0;
    }
  }

  const ready = activeSpec ? loadRing(activeSpec) : Promise.resolve();

  return {
    ready,
    store,
    player,
    openComposer,
    getPolicy: () => policy,
    setPolicy,
    playStone,
    stopPlayback,
    flush: () => store.flush(),
    stop() {
      if (stopped) return;
      stopped = true;
      loadGen++;
      clearPlaybackTimer();
      a11ySub.stop();
      playingStoneId = null;
      offView?.();
      offRingChange?.();
      doc?.removeEventListener(ECHO_STONES_ACTION_EVENT, onAction);
      doc?.removeEventListener(ECHO_STONES_READY_EVENT, onReady);
      win?.removeEventListener('keydown', onKeyDown);
      if (doc) {
        if (doc.documentElement?.dataset) {
          delete doc.documentElement.dataset[ECHO_STONES_DATASET_KEY];
        }
        doc.dispatchEvent(
          new CustomEvent<EchoStonesPanelDetail>(ECHO_STONES_EVENT, {
            detail: { active: false },
          }),
        );
      }
      player.stop();
      if (ownsPlayer) {
        player.dispose();
      }
      if (ownsStore) {
        void store
          .flush()
          .catch(() => {})
          .finally(() => {
            try {
              store.dispose();
            } catch {
              // Isolate dispose errors during teardown.
            }
          });
      } else {
        void store.flush().catch(() => {});
      }
    },
  };
}

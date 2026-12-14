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
  tileEdgeM,
  tilesAround,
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
import { MODEL_SITE_TILE_LEVEL, type RingContext, ringContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import {
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
} from '../audio/a11y-bridge.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  DEFAULT_ANCIENT_ECHO_STONE_COUNT,
  ECHO_STONE_AUTHOR_ANCIENT,
  isAncientEchoStone,
  seedAncientEchoStones,
} from './ancient-seed.ts';
import {
  createSharedEchoStonesClient,
  detectSharedEchoWorld,
  type ReportRemoteEchoStoneResult,
  type SharedEchoStonesClient,
} from './remote.ts';
import {
  isEchoStoneRingSilent,
  isWebEchoStonePosOnOptionBWindow,
  resolveWebEchoStoneOptionBPairs,
  WEB_ECHO_STONE_OPTION_B_SEAM_MARGIN,
  WEB_ECHO_STONE_VACUUM_DENSITY_THRESHOLD,
  wrapWebEchoStoneAbsS,
} from './ring-guards.ts';
import {
  createEchoStoneStore,
  type EchoStoneStore,
  type EchoStoneStoreOptions,
  loadEchoPlaybackPolicy,
  type StorageLike,
  saveEchoPlaybackPolicy,
} from './store.ts';

export {
  ECHO_STONE_AUTHOR_ANCIENT,
  isAncientEchoStone,
  isEchoStoneRingSilent,
  isWebEchoStonePosOnOptionBWindow,
  resolveWebEchoStoneOptionBPairs,
  WEB_ECHO_STONE_OPTION_B_SEAM_MARGIN,
  WEB_ECHO_STONE_VACUUM_DENSITY_THRESHOLD,
  wrapWebEchoStoneAbsS,
};

export interface EchoStonesController {
  readonly ready: Promise<void>;
  readonly store: EchoStoneStore;
  readonly player: EchoStonePlayer;
  /** M4 shared-world HTTP sync client (strictly silent / zero network on `/r/` & bare `/`). */
  readonly remote: SharedEchoStonesClient;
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
  /**
   * Immediately hides an Echo-Stone locally, stops it if playing, and submits an idempotent
   * moderation report on `/w/` shared worlds (zero network on `/r/`). Never throws.
   */
  reportStone(objectId: string, reason?: string): Promise<ReportRemoteEchoStoneResult>;
  /** Immediately mutes all Echo-Stones by `authorId` from audible playback & visible list. */
  muteAuthor(authorId: string): boolean;
  /** Unmutes a previously muted `authorId` and refreshes the visible Echo-Stones list. */
  unmuteAuthor(authorId: string): boolean;
  /** Toggles hiding AI-agent Echo-Stones on `/w/` shared worlds and refreshes visible stones. */
  setHideAgents(hide: boolean): void;
  /** Flushes any queued private persistence writes immediately. */
  flush(): Promise<void>;
  /** Stops listeners, hides the UI panel, stops audio, cancels remote requests, flushes, and disposes resources. */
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
  /** Override pathname for `/w/` vs `/r/` shared-world detection (tests). */
  readonly pathname?: string;
  /** Override collector origin for `/w/` shared-world Echo-Stones sync (tests). */
  readonly remoteOrigin?: string;
  /** Local-only `/w/` Echo-Stones author id (default `'explorer-local'`); never sent (#5902). */
  readonly authorId?: string;
  /** Hide AI-agent Echo-Stones in `/w/` region sync & visible list. */
  readonly hideAgents?: boolean;
  /** Polling interval in ms for `/w/` region sync (default `10_000`, `0` disables timer). */
  readonly remotePollIntervalMs?: number;
  /** Override `fetch` implementation for `/w/` shared Echo-Stones sync (tests). */
  readonly fetchFn?: typeof fetch;
  readonly showTrigger?: boolean;
  /** Inject a custom `SharedEchoStonesClient` (tests). */
  readonly remote?: SharedEchoStonesClient;
  /** Override or disable deterministic ancient Builder Echo-Stone seeding (tests). */
  readonly seedAncient?: ((spec: RingSpec, pos: RingPos) => readonly EchoStoneRecord[]) | false;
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

const REMOTE_DEFAULT_PHRASE: EchoStoneRecord['phrase'] = Object.freeze({
  direction: 'here',
  subject: 'overlook',
  distance: 'near',
  glyph: 'compass',
});

interface ResolvedEchoStone {
  readonly id: string;
  readonly pos: RingPos;
  readonly timbre: EchoStoneRecord['timbre'];
  readonly cadence: EchoStoneRecord['cadence'];
  readonly phrase: EchoStoneRecord['phrase'];
  readonly label: string;
  readonly author: string;
  readonly authorKind: 'human' | 'agent';
  readonly createdSimS: number;
  readonly seq: number;
}

interface VisibleEchoStoneHit {
  readonly stone: ResolvedEchoStone;
  readonly distanceM: number;
  readonly patina: number;
}

function stoneAudioSeed(spec: RingSpec, stone: Pick<EchoStoneRecord, 'seq'>): number {
  const base = ringSeedToAudioSeed(spec.seed);
  return (base ^ Math.imul(stone.seq, 0x9e37_79b1)) >>> 0 || 1;
}

function buildSharedEchoObjectId(authorId: string, seq: number): string {
  const safeAuthor = authorId.replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 42) || 'explorer';
  const suffix = `:${Math.max(1, Math.floor(seq))}`;
  return `es:${safeAuthor}${suffix}`.slice(0, 64);
}

/**
 * Main-thread coordinator for `?flags=echo-stones` (task `audio-echo-stones`, #193):
 * bridges `RingEchoStoneLog`, private per-`RingKey` OPFS/IDB `EchoStoneStore`, optional M4
 * `/w/` shared-world HTTP sync (`SharedEchoStonesClient`, strictly zero-network on `/r/`),
 * spatial `EchoStonePlayer` (strict press-to-play default `'manual'`, opt-in `'auto'`),
 * synchronized `AUDIO_SOUNDSCAPE_CUE_EVENT` directional captions, guarded `KeyN` composer
 * hotkey, and `ECHO_STONES_READY_EVENT` handshake with `@arcward/ui`.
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
  > & { readonly route?: { readonly kind?: string } | null },
  opts: AttachEchoStonesOptions = {},
): EchoStonesController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const ownsStore = opts.store === undefined;
  const store = opts.store ?? createEchoStoneStore(opts);
  const ownsPlayer = opts.player === undefined;
  const player = opts.player ?? createEchoStonePlayer();
  const ownsRemote = opts.remote === undefined;
  const forcedMono = Boolean(opts.mono);
  const showTrigger = opts.showTrigger !== false;
  const initialSharedMode = detectSharedEchoWorld(app, opts.pathname, win);

  let stopped = false;
  const applyEchoVolume = () => {
    if (stopped) return;
    const prefs = a11ySub.get();
    const muteFactor = muteSub.get() ? 0 : 1;
    player.setVolume(ECHO_STONE_BASE_VOLUME * prefs.effectsGain * muteFactor);
  };

  const a11ySub = subscribeAudioA11yPreferences(
    (prefs) => {
      if (stopped) return;
      mono = forcedMono || prefs.monoAudio;
      applyEchoVolume();
      player.updateSpatial({ mono });
    },
    { doc: doc ?? null },
  );
  const muteSub = subscribeAudioMutePreference(
    () => {
      applyEchoVolume();
    },
    { doc: doc ?? null },
  );
  const initialA11y = a11ySub.get();
  let mono = forcedMono || initialA11y.monoAudio;
  if (initialA11y.effectsGain !== 1 || muteSub.get()) {
    applyEchoVolume();
  }
  if (mono) {
    player.updateSpatial({ mono: true });
  }
  let loadGen = 0;
  let openComposerNonce = 0;
  let pendingOpenNonce = 0;
  let seenReady = false;
  let statusNonce = 0;
  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = activeSpec ? ringKey(activeSpec) : '';
  let activeCtx: RingContext | null = null;
  let ancientSectorKey = '';
  let ancientStones: readonly EchoStoneRecord[] = [];
  let ancientStonesById = new Map<string, EchoStoneRecord>();
  const hiddenAncientIds = new Set<string>();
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

  const remote: SharedEchoStonesClient =
    opts.remote ??
    createSharedEchoStonesClient({
      origin: opts.remoteOrigin,
      ringKey: activeRingKey,
      circumferenceM: activeSpec?.circumferenceM ?? 0,
      authorId: opts.authorId,
      sharedMode: initialSharedMode,
      hideAgents: opts.hideAgents,
      pollIntervalMs: opts.remotePollIntervalMs,
      fetchFn: opts.fetchFn,
      doc: doc ?? null,
      win: win ?? null,
      onStonesChange: () => {
        if (stopped) return;
        dropModeratedPlacements();
        if (playingStoneId && !resolveVisibleStone(playingStoneId)) {
          clearPlaybackTimer();
          playingStoneId = null;
          player.stop();
        }
        publish();
      },
    });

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

  const isStoneHidden = (id: string, author: string, authorKind: 'human' | 'agent'): boolean => {
    if (hiddenAncientIds.has(id) || remote.isStoneReported(id)) return true;
    if (remote.isAuthorMuted(author)) return true;
    if (remote.getHideAgents() && (authorKind === 'agent' || author.startsWith('agent:'))) {
      return true;
    }
    return false;
  };

  const ensureAncientForPose = (spec: RingSpec, pos: RingPos): void => {
    if (
      opts.seedAncient === false ||
      isEchoStoneRingSilent(spec) ||
      !Number.isFinite(spec.circumferenceM) ||
      spec.circumferenceM <= 0 ||
      !isFinitePos(pos)
    ) {
      if (ancientStones.length > 0) {
        ancientStones = [];
        ancientStonesById = new Map();
      }
      ancientSectorKey = activeRingKey;
      return;
    }
    const edgeM = tileEdgeM(MODEL_SITE_TILE_LEVEL);
    const around = tilesAround(MODEL_SITE_TILE_LEVEL, spec.circumferenceM);
    if (!Number.isFinite(edgeM) || edgeM <= 0 || !Number.isFinite(around) || around <= 0) return;
    const ts = floorMod(Math.floor(wrapWebEchoStoneAbsS(pos, spec.circumferenceM) / edgeM), around);
    const tu = Math.floor(pos.u / edgeM);
    const sectorKey = `${activeRingKey}|${ts}|${tu}`;
    if (sectorKey === ancientSectorKey) return;
    ancientSectorKey = sectorKey;

    let next: readonly EchoStoneRecord[];
    if (typeof opts.seedAncient === 'function') {
      next = opts.seedAncient(spec, pos);
    } else {
      if (!activeCtx || activeCtx.spec !== spec) {
        activeCtx = ringContext(spec);
      }
      next = seedAncientEchoStones(activeCtx, pos, DEFAULT_ANCIENT_ECHO_STONE_COUNT);
    }
    const filtered: EchoStoneRecord[] = [];
    const byId = new Map<string, EchoStoneRecord>();
    for (const stone of next) {
      if (!stone || !isFinitePos(stone.pos) || isWebEchoStonePosOnOptionBWindow(spec, stone.pos)) {
        continue;
      }
      if (byId.has(stone.id)) continue;
      filtered.push(stone);
      byId.set(stone.id, stone);
    }
    ancientStones = filtered;
    ancientStonesById = byId;
  };

  const toResolvedLocal = (stone: EchoStoneRecord): ResolvedEchoStone => ({
    id: stone.id,
    pos: stone.pos,
    timbre: stone.timbre,
    cadence: stone.cadence,
    phrase: stone.phrase,
    label: formatCairnPhrase(stone.phrase),
    author: stone.author,
    authorKind: stone.author.startsWith('agent:') ? 'agent' : 'human',
    createdSimS: stone.createdSimS,
    seq: stone.seq,
  });

  const resolveVisibleStone = (id: string): ResolvedEchoStone | null => {
    if (!id) return null;
    const local = log?.get(id);
    if (local) {
      const resolved = toResolvedLocal(local);
      return isStoneHidden(resolved.id, resolved.author, resolved.authorKind) ? null : resolved;
    }
    const rem = remote.getStone(id);
    if (rem) {
      return {
        id: rem.objectId,
        pos: rem.pos,
        timbre: rem.timbre,
        cadence: rem.cadence,
        phrase: REMOTE_DEFAULT_PHRASE,
        label: rem.transcript,
        author: rem.authorId,
        authorKind: rem.authorKind,
        createdSimS: rem.createdSimS,
        seq: rem.seq,
      };
    }
    if (activeSpec && !isEchoStoneRingSilent(activeSpec)) {
      const ancient = ancientStonesById.get(id);
      if (ancient && !isWebEchoStonePosOnOptionBWindow(activeSpec, ancient.pos)) {
        const resolved = toResolvedLocal(ancient);
        return isStoneHidden(resolved.id, resolved.author, resolved.authorKind) ? null : resolved;
      }
    }
    return null;
  };

  const queryVisibleNearby = (
    spec: RingSpec,
    currentLog: RingEchoStoneLog,
    posePos: RingPos,
    maxRangeM: number,
    limit: number,
    simTimeS: number,
  ): VisibleEchoStoneHit[] => {
    const out: VisibleEchoStoneHit[] = [];
    const seenIds = new Set<string>();

    const localHits = currentLog.queryNearby(
      spec,
      posePos,
      maxRangeM,
      MAX_ECHO_STONES_PER_RING,
      simTimeS,
    );
    for (const hit of localHits) {
      seenIds.add(hit.stone.id);
      const resolved = toResolvedLocal(hit.stone);
      if (isStoneHidden(resolved.id, resolved.author, resolved.authorKind)) continue;
      if (isWebEchoStonePosOnOptionBWindow(spec, resolved.pos)) continue;
      out.push({ stone: resolved, distanceM: hit.distanceM, patina: hit.patina });
    }

    if (Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0) {
      for (const rem of remote.getVisibleStones()) {
        if (seenIds.has(rem.objectId)) continue;
        if (!isFinitePos(rem.pos) || isWebEchoStonePosOnOptionBWindow(spec, rem.pos)) continue;
        const ds = deltaPosS(posePos, rem.pos, spec.circumferenceM);
        const distM = Math.hypot(ds, rem.pos.u - posePos.u, rem.pos.h - posePos.h);
        if (!Number.isFinite(distM) || distM > maxRangeM) continue;
        seenIds.add(rem.objectId);
        out.push({
          stone: {
            id: rem.objectId,
            pos: rem.pos,
            timbre: rem.timbre,
            cadence: rem.cadence,
            phrase: REMOTE_DEFAULT_PHRASE,
            label: rem.transcript,
            author: rem.authorId,
            authorKind: rem.authorKind,
            createdSimS: rem.createdSimS,
            seq: rem.seq,
          },
          distanceM: distM,
          patina: computeEchoPatina(rem, simTimeS),
        });
      }

      if (!isEchoStoneRingSilent(spec)) {
        for (const ancient of ancientStones) {
          if (seenIds.has(ancient.id)) continue;
          if (!isFinitePos(ancient.pos) || isWebEchoStonePosOnOptionBWindow(spec, ancient.pos)) {
            continue;
          }
          const resolved = toResolvedLocal(ancient);
          if (isStoneHidden(resolved.id, resolved.author, resolved.authorKind)) continue;
          const ds = deltaPosS(posePos, ancient.pos, spec.circumferenceM);
          const distM = Math.hypot(ds, ancient.pos.u - posePos.u, ancient.pos.h - posePos.h);
          if (!Number.isFinite(distM) || distM > maxRangeM) continue;
          seenIds.add(ancient.id);
          out.push({
            stone: resolved,
            distanceM: distM,
            patina: computeEchoPatina(ancient, simTimeS),
          });
        }
      }
    }

    out.sort(
      (a, b) =>
        a.distanceM - b.distanceM ||
        (a.stone.id < b.stone.id ? -1 : a.stone.id > b.stone.id ? 1 : 0),
    );
    return out.length > limit ? out.slice(0, limit) : out;
  };

  const countTotalVisible = (currentLog: RingEchoStoneLog): number => {
    const seen = new Set<string>();
    let total = 0;
    for (const stone of currentLog.list()) {
      seen.add(stone.id);
      if (isAncientEchoStone(stone)) continue;
      const kind = stone.author.startsWith('agent:') ? 'agent' : 'human';
      if (!isStoneHidden(stone.id, stone.author, kind)) {
        total += 1;
      }
    }
    for (const rem of remote.getVisibleStones()) {
      if (!seen.has(rem.objectId)) {
        total += 1;
      }
    }
    return total;
  };

  const buildPlaybackState = (): EchoStonesPlaybackState | null => {
    if (!playingStoneId || !activeSpec || !log) return null;
    const stone = resolveVisibleStone(playingStoneId);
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
      label: stone.label,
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
    ensureAncientForPose(spec, pose.pos);
    const nearby = queryVisibleNearby(
      spec,
      currentLog,
      pose.pos,
      ECHO_AUDIBLE_RANGE_M,
      MAX_VISIBLE_ECHO_MARKERS,
      lastSimTimeS,
    );

    const items: UiEchoStoneItem[] = nearby.map((hit) => {
      const pan = computeSpatialPan(spec, pose.pos, pose.yaw, hit.stone.pos, mono);
      return {
        id: hit.stone.id,
        pos: hit.stone.pos,
        timbre: hit.stone.timbre,
        cadence: hit.stone.cadence,
        phrase: hit.stone.phrase,
        label: hit.stone.label,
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
    const activeStone = playingStoneId ? resolveVisibleStone(playingStoneId) : null;
    if (playingStoneId && !activeStone) {
      player.stop();
      playingStoneId = null;
      clearPlaybackTimer();
    }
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
      const nearestRecord = resolveVisibleStone(nearestHit.id);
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
      showTrigger,
      stones: items,
      nearest: nearestHit,
      totalCount: countTotalVisible(currentLog),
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
    const stone = resolveVisibleStone(id);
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

    const intensity = Math.max(0.2, 1 - distM / ECHO_AUDIBLE_RANGE_M);
    emitCaptionCue(stone.label, pan, intensity);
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
    if (!activeSpec || !log || isEchoStoneRingSilent(activeSpec)) {
      lastAutoPlayedId = null;
      return;
    }
    ensureAncientForPose(activeSpec, pos);
    const hits = queryVisibleNearby(
      activeSpec,
      log,
      pos,
      ECHO_PROXIMITY_HUM_RANGE_M,
      1,
      lastSimTimeS,
    );
    const closest = hits[0];
    if (!closest) {
      lastAutoPlayedId = null;
      return;
    }
    if (policy !== 'auto') return;
    if (playingStoneId === null && closest.stone.id !== lastAutoPlayedId) {
      lastAutoPlayedId = closest.stone.id;
      playStone(closest.stone.id);
    }
  };

  // Shared placements also live in the author's optimistic log. Match only the
  // shared ID format, never private `es:<seq>` or generated ancient stones.
  function dropModeratedPlacements(): void {
    if (!log || !remote.sharedMode || remote.ringKey !== activeRingKey) return;
    let changed = false;
    for (const stone of log.list()) {
      if (
        stone.id !== buildSharedEchoObjectId(stone.author, stone.seq) ||
        !remote.isStoneRemoved(stone.id)
      )
        continue;
      log.applyRemove(stone.id, lastSimTimeS, 'moderation', undefined, false);
      changed = true;
    }
    if (changed) store.save(log.exportSnapshot());
  }

  const loadRing = async (spec: RingSpec): Promise<void> => {
    const gen = ++loadGen;
    clearPlaybackTimer();
    playingStoneId = null;
    lastAutoPlayedId = null;
    player.stop();

    activeSpec = spec;
    activeRingKey = ringKey(spec);
    activeCtx = null;
    ancientSectorKey = '';
    ancientStones = [];
    ancientStonesById = new Map();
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
      dropModeratedPlacements();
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
    remote.setPosition(m.pos);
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
    const nextShared = detectSharedEchoWorld(app, opts.pathname, win);
    remote.setRing(ringKey(next.spec), next.spec.circumferenceM, nextShared);
    if (isFinitePos(next.spawn)) {
      remote.setPosition(next.spawn);
    }
    void loadRing(next.spec);
  });

  const reportStone = async (
    objectId: string,
    reason?: string,
  ): Promise<ReportRemoteEchoStoneResult> => {
    if (playingStoneId === objectId) {
      clearPlaybackTimer();
      playingStoneId = null;
      player.stop();
    }
    if (lastAutoPlayedId === objectId) {
      lastAutoPlayedId = null;
    }
    if (objectId.startsWith('ancient:') || isAncientEchoStone(ancientStonesById.get(objectId))) {
      hiddenAncientIds.add(objectId);
      publish();
      return {
        ok: true,
        status: 0,
        localOnly: true,
        reported: true,
        duplicate: false,
        reportCount: 0,
        hiddenForReporter: true,
        hiddenGlobally: false,
      };
    }
    const resultPromise = remote.reportStone(objectId, reason);
    publish();
    return resultPromise;
  };

  const muteAuthor = (authorId: string): boolean => {
    const ok = remote.muteAuthor(authorId);
    if (!ok) return false;
    if (playingStoneId && !resolveVisibleStone(playingStoneId)) {
      clearPlaybackTimer();
      playingStoneId = null;
      player.stop();
    }
    if (lastAutoPlayedId && !resolveVisibleStone(lastAutoPlayedId)) {
      lastAutoPlayedId = null;
    }
    publish();
    return true;
  };

  const unmuteAuthor = (authorId: string): boolean => {
    const changed = remote.unmuteAuthor(authorId);
    if (changed) publish();
    return changed;
  };

  const setHideAgents = (hide: boolean): void => {
    remote.setHideAgents(hide);
    if (playingStoneId && !resolveVisibleStone(playingStoneId)) {
      clearPlaybackTimer();
      playingStoneId = null;
      player.stop();
    }
    publish();
  };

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
        const isShared = remote.sharedMode;
        const explicitId = isShared
          ? buildSharedEchoObjectId(remote.authorId, log.nextSeq)
          : undefined;
        const placeAuthor = isShared ? remote.authorId : ECHO_STONE_AUTHOR_LOCAL;
        const { stone } = log.applyPlace(
          pose.pos,
          detail.timbre,
          detail.cadence,
          detail.phrase,
          lastSimTimeS,
          activeSpec.circumferenceM,
          placeAuthor,
          explicitId,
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
        if (isShared) {
          const genAtPlace = loadGen;
          const activeLog = log;
          void remote
            .placeStone({
              objectId: stone.id,
              authorId: remote.authorId,
              timbre: stone.timbre,
              cadence: stone.cadence,
              pos: stone.pos,
              normal: [0, 0, 1],
              transcript: formatCairnPhrase(stone.phrase),
              createdSimS: stone.createdSimS,
            })
            .then((res) => {
              if (stopped || genAtPlace !== loadGen || log !== activeLog || res.ok) return;
              if (res.status === 403 && res.code === 'protected_zone') {
                activeLog.applyRemove(stone.id, lastSimTimeS, placeAuthor, undefined, false);
                store.save(activeLog.exportSnapshot());
                lastStatus = {
                  kind: 'error',
                  text: REJECT_MESSAGES['protected-zone'],
                  nonce: ++statusNonce,
                };
                publish();
              } else if (res.status === 409) {
                lastStatus = {
                  kind: 'error',
                  text: 'Echo-Stone ID conflicted on shared world.',
                  nonce: ++statusNonce,
                };
                publish();
              } else if (res.status === 429) {
                lastStatus = {
                  kind: 'error',
                  text: 'Shared Echo-Stone hourly quota reached; kept locally.',
                  nonce: ++statusNonce,
                };
                publish();
              }
            });
        }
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
    if (!seenReady) pendingOpenNonce = openComposerNonce;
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
    seenReady = true;
    const nonce = pendingOpenNonce > 0 ? pendingOpenNonce : undefined;
    pendingOpenNonce = 0;
    publish(nonce !== undefined ? { openComposerNonce: nonce } : undefined);
  };

  const onOpenEchoStones = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault?.();
    openComposer();
  };

  doc?.addEventListener(ECHO_STONES_ACTION_EVENT, onAction);
  doc?.addEventListener(ECHO_STONES_READY_EVENT, onReady);
  doc?.addEventListener('arcward:open-echo-stones', onOpenEchoStones);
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

  if (lastViewPos) {
    remote.setPosition(lastViewPos);
  }
  if (activeSpec) {
    remote.start();
  }

  const ready = activeSpec ? loadRing(activeSpec) : Promise.resolve();

  return {
    ready,
    store,
    player,
    remote,
    openComposer,
    getPolicy: () => policy,
    setPolicy,
    playStone,
    stopPlayback,
    reportStone,
    muteAuthor,
    unmuteAuthor,
    setHideAgents,
    flush: () => store.flush(),
    stop() {
      if (stopped) return;
      stopped = true;
      loadGen++;
      clearPlaybackTimer();
      a11ySub.stop();
      muteSub.stop();
      playingStoneId = null;
      offView?.();
      offRingChange?.();
      if (ownsRemote) {
        remote.stop();
      }
      doc?.removeEventListener(ECHO_STONES_ACTION_EVENT, onAction);
      doc?.removeEventListener(ECHO_STONES_READY_EVENT, onReady);
      doc?.removeEventListener('arcward:open-echo-stones', onOpenEchoStones);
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

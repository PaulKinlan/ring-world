import {
  type ChimeAudioHandle,
  resolveChimeMaterialId,
  resolveChimeScaleId,
  startChimeAudio,
  windStrength,
} from '@arcward/audio';
import {
  deltaPosS,
  type Feature,
  PROTOCOL_VERSION,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type ViewState,
  type Water,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  ARTIFACT_AUTHOR_LOCAL,
  type ArtifactRejectReason,
  type ArtifactSnapshot,
  type AudibleChime,
  BOTTLE_CATCHUP_MAX_S,
  computeArtifactPatina,
  formatCairnPhrase,
  isValidCairnPhrase,
  isValidChimeMaterial,
  isValidChimeScale,
  MAX_BOTTLES_PER_RING,
  MAX_CHIMES_PER_RING,
  RingArtifactLog,
  TICK_HZ,
  validateBottlePlacement,
  validateChimePlacement,
} from '@arcward/sim';
import {
  AUDIO_SOUNDSCAPE_CUE_EVENT,
  MAX_VISIBLE_ARTIFACT_MARKERS,
  PHYSICAL_ARTIFACTS_ACTION_EVENT,
  PHYSICAL_ARTIFACTS_EVENT,
  PHYSICAL_ARTIFACTS_READY_EVENT,
  type PhysicalArtifactsPanelDetail,
  type UiArtifactItem,
} from '@arcward/ui';
import { createWater, featuresNear, type RingContext, ringContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import {
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
} from '../audio/a11y-bridge.ts';
import {
  type AudioGestureRetryHandle,
  type AudioGestureUnlock,
  createAudioGestureUnlock,
  getAudioContextCtor,
  isAudioContextSettled,
  releaseUnlockedAudioContext,
  unlockAudioContextOnGesture,
} from '../audio/gesture-unlock.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sectorOf } from '../world.ts';
import {
  buildArtifactPermalink,
  formatChimeLabel,
  parseArtifactPermalinkParam,
} from './permalink.ts';
import { type ArtifactStore, createArtifactStore } from './store.ts';

export interface ArtifactFeatureSource {
  featuresNear(spec: RingSpec, pos: RingPos, radiusM: number): readonly Feature[];
}

export interface AttachPhysicalArtifactsOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly store?: ArtifactStore;
  readonly origin?: string;
  readonly search?: string;
  readonly initialSpawnAnchor?: RingPos | null;
  readonly waterFactory?: (spec: RingSpec) => Water | null;
  readonly featureSourceFactory?: (spec: RingSpec) => ArtifactFeatureSource | null;
  readonly startChimeAudioFn?: (ctx: AudioContext) => ChimeAudioHandle;
  readonly storage?: Pick<Storage, 'getItem'> | null;
  readonly showTrigger?: boolean;
}

export interface PhysicalArtifactsController {
  stop(): void;
}

/**
 * Guards `KeyY` so typing in fields (including Shadow DOM targets), IME composition,
 * open modal `<dialog>`s / `[aria-modal="true"]`, modified shortcuts, key-repeat,
 * already-prevented events, and `.aw-clean` view never trigger the composer.
 */
export function shouldIgnoreArtifactHotkey(
  e: Pick<
    KeyboardEvent,
    'defaultPrevented' | 'repeat' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'target'
  > & {
    readonly isComposing?: boolean;
    readonly keyCode?: number;
    readonly composedPath?: () => unknown[];
  },
  doc: Pick<Document, 'querySelector'> | undefined,
): boolean {
  if (
    e.defaultPrevented ||
    e.repeat ||
    e.isComposing ||
    e.keyCode === 229 ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.shiftKey
  ) {
    return true;
  }
  let pathTarget: EventTarget | null | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      pathTarget = e.composedPath()[0] as EventTarget | undefined;
    } catch {
      pathTarget = undefined;
    }
  }
  if (
    isEditableKeyTarget(pathTarget ?? e.target) ||
    isEditableKeyTarget((doc as Document | undefined)?.activeElement ?? null)
  ) {
    return true;
  }
  if (hasOpenModalDialog(doc)) return true;
  if ((doc as Document | undefined)?.documentElement?.classList?.contains('aw-clean')) {
    return true;
  }
  if ((doc as Document | undefined)?.body?.classList?.contains?.('aw-clean')) {
    return true;
  }
  if (typeof doc?.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return true;
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    } catch {
      return false;
    }
  }
  return false;
}

const REJECT_MESSAGES: Readonly<Record<ArtifactRejectReason, string>> = {
  disabled: 'Physical artifacts are disabled here.',
  'no-ring': 'Wait for the ring to load before placing an artifact.',
  'invalid-kind': 'Invalid artifact kind.',
  'invalid-phrase': 'Choose a valid Tier 1 phrase.',
  'invalid-scale': 'Choose a valid chime scale.',
  'invalid-material': 'Choose a valid chime material.',
  'invalid-pos': 'Waiting for live player coordinates.',
  'out-of-bounds': 'Move inside the ring band before placing.',
  'out-of-reach': 'Move closer to your target spot.',
  cooldown: 'Wait a few seconds before placing another artifact.',
  capacity: 'Reached the 32-item limit for this artifact type on this ring.',
  'not-in-water': 'Step into a river or stream (>= 0.15 m deep) to launch a river bottle.',
  'shallow-water': 'Water here is too shallow (< 0.15 m) to launch a bottle.',
  'in-water': 'Step onto dry ground or shallow edge to hang a wind chime.',
  'protected-zone': 'Move at least 35 m clear of landmarks and spawn overlooks.',
};

const CHIME_BASE_VOLUME = 0.7;

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function samePos(a: RingPos, b: RingPos): boolean {
  return a.ts0 === b.ts0 && a.s === b.s && a.u === b.u && a.h === b.h;
}

function horizontalDistSq(a: RingPos, b: RingPos, circumferenceM: number): number {
  if (!isFinitePos(a) || !isFinitePos(b)) return 0;
  const ds =
    Number.isFinite(circumferenceM) && circumferenceM > 0 ? deltaPosS(a, b, circumferenceM) : 0;
  const du = b.u - a.u;
  const d2 = ds * ds + du * du;
  return Number.isFinite(d2) ? d2 : 0;
}

function defaultFeatureSourceForSpec(spec: RingSpec): ArtifactFeatureSource {
  let ctx: RingContext | null = null;
  try {
    ctx = ringContext(spec);
  } catch {
    ctx = null;
  }
  return {
    featuresNear(targetSpec, pos, radiusM) {
      if (!ctx || targetSpec.name !== spec.name) return [];
      try {
        return featuresNear(ctx, pos, radiusM);
      } catch {
        return [];
      }
    },
  };
}

/**
 * Runtime controller for `?flags=physical-artifacts` (`#194`):
 * owns deterministic `RingArtifactLog`, lazy `createWater()` only when bottles are active,
 * private OPFS/IDB `ArtifactStore`, procedural `startChimeAudio()` bridge, `KeyY` hotkey,
 * waypoint tracking, and `PHYSICAL_ARTIFACTS_EVENT` hydration.
 */
export function attachPhysicalArtifacts(
  app: App,
  opts: AttachPhysicalArtifactsOptions = {},
): PhysicalArtifactsController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const ownsStore = opts.store === undefined;
  const store = opts.store ?? createArtifactStore();
  const showTrigger = opts.showTrigger !== false;
  const origin = opts.origin ?? win?.location?.origin ?? 'https://arcward.app';
  const search =
    opts.search ?? (typeof globalThis.location !== 'undefined' ? globalThis.location.search : '');

  let arrivalPreview = parseArtifactPermalinkParam(search);
  let stopped = false;
  let loadGen = 0;
  let openComposerNonce = 0;
  let statusNonce = 0;
  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = activeSpec ? ringKey(activeSpec) : '';
  let log = new RingArtifactLog(activeRingKey);
  let water: Water | null = null;
  let waterAttempted = false;
  const createFeatureSource = (spec: RingSpec): ArtifactFeatureSource | null => {
    try {
      return (opts.featureSourceFactory ?? defaultFeatureSourceForSpec)(spec);
    } catch {
      return null;
    }
  };
  let featureSource: ArtifactFeatureSource | null = activeSpec
    ? createFeatureSource(activeSpec)
    : null;
  let spawnAnchor: RingPos | null = isFinitePos(opts.initialSpawnAnchor)
    ? { ...opts.initialSpawnAnchor }
    : null;
  let lastViewPos: RingPos | null = null;
  let lastViewLook: readonly [number, number] = [0, 0];
  let lastViewTimeMs = 0;
  let lastSpeedMps = 0;
  let lastSimTimeS = 0;
  let lastSimTick = 0;
  let lastPlaceTick = -10_000;
  let lastAudibleId: string | null = null;
  let lastStatus: PhysicalArtifactsPanelDetail['status'] = null;
  let chimeAudio: ChimeAudioHandle | null = null;
  let ownedAudioCtx: AudioContext | null = null;
  let audioStarted = false;

  const applyAudioA11y = (prefs: {
    readonly monoAudio: boolean;
    readonly ambienceGain: number;
  }): void => {
    if (stopped || !chimeAudio) return;
    chimeAudio.setVolume(muteSub.get() ? 0 : CHIME_BASE_VOLUME * prefs.ambienceGain);
    chimeAudio.setParams({ mono: prefs.monoAudio });
  };
  const a11y = subscribeAudioA11yPreferences(
    (prefs) => {
      applyAudioA11y(prefs);
    },
    { doc: doc ?? null, storage: opts.storage },
  );
  const muteSub = subscribeAudioMutePreference(
    () => {
      applyAudioA11y(a11y.get());
    },
    { doc: doc ?? null, storage: opts.storage },
  );

  const ensureWater = (): Water | null => {
    if (!activeSpec) return null;
    if (water !== null) return water;
    if (waterAttempted) return null;
    waterAttempted = true;
    try {
      water = opts.waterFactory
        ? opts.waterFactory(activeSpec)
        : createWater(ringContext(activeSpec));
    } catch {
      water = null;
    }
    return water;
  };

  const DEFAULT_FOV_RAD = 1.2;

  const pickValidView = (): { pos: RingPos; look: readonly [number, number] } | null => {
    const live = app.readLiveView();
    if (live && isFinitePos(live.pos)) {
      const yaw = Array.isArray(live.look) && Number.isFinite(live.look[0]) ? live.look[0] : 0;
      const pitch = Array.isArray(live.look) && Number.isFinite(live.look[1]) ? live.look[1] : 0;
      return { pos: live.pos, look: [yaw, pitch] };
    }
    const cur = app.readCurrentView?.();
    if (cur && isFinitePos(cur.pos)) {
      const yaw = Array.isArray(cur.look) && Number.isFinite(cur.look[0]) ? cur.look[0] : 0;
      const pitch = Array.isArray(cur.look) && Number.isFinite(cur.look[1]) ? cur.look[1] : 0;
      return { pos: cur.pos, look: [yaw, pitch] };
    }
    if (lastViewPos && isFinitePos(lastViewPos)) {
      return { pos: lastViewPos, look: lastViewLook };
    }
    return null;
  };

  const readView = (out: ViewState): boolean => {
    if (stopped) return false;
    const picked = pickValidView();
    if (!picked) return false;
    out.ts0 = picked.pos.ts0;
    out.s = picked.pos.s;
    out.u = picked.pos.u;
    out.h = picked.pos.h;
    out.yaw = picked.look[0];
    out.pitch = picked.look[1];
    out.fovRad = DEFAULT_FOV_RAD;
    return true;
  };

  const currentPose = (): { pos: RingPos; yaw: number } | null => {
    const picked = pickValidView();
    return picked ? { pos: picked.pos, yaw: picked.look[0] } : null;
  };

  const syncChimeAudio = (audible: readonly AudibleChime[]): string | null => {
    const top = audible[0] ?? null;
    const id = top?.chime.id ?? null;
    const safePan = top && Number.isFinite(top.pan) ? Math.max(-1, Math.min(1, top.pan)) : 0;
    const safeGain = top && Number.isFinite(top.gain) ? Math.max(0, Math.min(1, top.gain)) : 0;

    if (top && id !== lastAudibleId && doc) {
      lastAudibleId = id;
      const direction = safePan < -0.2 ? 'left' : safePan > 0.2 ? 'right' : 'center';
      doc.dispatchEvent(
        new CustomEvent(AUDIO_SOUNDSCAPE_CUE_EVENT, {
          detail: {
            kind: 'chime',
            label: formatChimeLabel(top.chime.scale, top.chime.material),
            direction,
            pan: safePan,
            intensity: safeGain,
          },
        }),
      );
    } else if (!top) {
      lastAudibleId = null;
    }

    if (!chimeAudio) return id;
    if (!top) {
      chimeAudio.setParams({ gain: 0 });
      return null;
    }
    const pose = currentPose();
    const h = pose ? pose.pos.h : 0;
    const w = windStrength(h, lastSpeedMps);
    const safeWind = Number.isFinite(w) ? Math.min(1, Math.max(0.08, w)) : 0.2;
    chimeAudio.setParams({
      scaleId: resolveChimeScaleId(top.chime.scale),
      materialId: resolveChimeMaterialId(top.chime.material),
      gain: safeGain,
      pan: safePan,
      windStrength: safeWind,
      gustStrength: Math.min(1, safeWind * 0.45),
      seed: top.seed,
      mono: a11y.get().monoAudio,
    });
    return id;
  };

  const publish = (extra: { open?: boolean } = {}): void => {
    if (stopped || !doc) return;
    if (extra.open) openComposerNonce++;
    const spec = activeSpec;
    const pose = currentPose();
    const originPos = pose?.pos ?? spawnAnchor ?? { ts0: 0, s: 0, u: 0, h: 0 };
    const isVacuum =
      spec !== undefined &&
      Number.isFinite(spec.atmosphere?.density) &&
      (spec.atmosphere?.density ?? 1) <= 0.005;
    const audible =
      spec && pose && !isVacuum ? log.queryAudibleChimes(spec, pose.pos, pose.yaw) : [];
    const audibleId = syncChimeAudio(audible);
    const muted = ownedAudioCtx?.state !== 'running';

    const items: UiArtifactItem[] = spec
      ? log.queryVisible(spec, originPos, lastSimTimeS, MAX_VISIBLE_ARTIFACT_MARKERS).map((v) => {
          const rec = v.artifact;
          if (rec.kind === 'bottle') {
            const originSec = sectorOf(spec, rec.originPos);
            return {
              id: rec.id,
              kind: 'bottle',
              pos: rec.pos,
              label: formatCairnPhrase(rec.phrase),
              bottleState: rec.state,
              traveledM: rec.traveledM,
              originLabel: originSec.sector,
              distanceM: v.distanceM,
              patina: computeArtifactPatina(rec, lastSimTimeS),
              author: rec.author,
            };
          }
          return {
            id: rec.id,
            kind: 'chime',
            pos: rec.pos,
            label: formatChimeLabel(rec.scale, rec.material),
            distanceM: v.distanceM,
            patina: computeArtifactPatina(rec, lastSimTimeS),
            author: rec.author,
            audible: rec.id === audibleId,
          };
        })
      : [];

    const detail: PhysicalArtifactsPanelDetail = {
      active: spec !== undefined,
      showTrigger,
      artifacts: items,
      counts: {
        bottle: log.bottleCount,
        maxBottle: MAX_BOTTLES_PER_RING,
        chime: log.chimeCount,
        maxChime: MAX_CHIMES_PER_RING,
      },
      arrivalPreview: arrivalPreview
        ? { kind: arrivalPreview.kind, label: arrivalPreview.label }
        : null,
      openComposerNonce,
      status: lastStatus,
      audibleChimeId: audibleId,
      muted,
      readView,
    };
    doc.dispatchEvent(new CustomEvent(PHYSICAL_ARTIFACTS_EVENT, { detail }));
  };

  const setStatus = (kind: 'info' | 'error', text: string): void => {
    lastStatus = { nonce: ++statusNonce, kind, text };
  };

  const persistIfDirty = (): void => {
    if (!log.dirty) return;
    const snap = log.exportSnapshot();
    log.clearDirty();
    store.save(snap);
  };

  const loadRing = async (spec: RingSpec, initialPos: RingPos | null): Promise<void> => {
    const gen = ++loadGen;
    activeSpec = spec;
    activeRingKey = ringKey(spec);
    log = new RingArtifactLog(activeRingKey);
    water = null;
    waterAttempted = false;
    featureSource = createFeatureSource(spec);
    if (isFinitePos(initialPos) && spawnAnchor === null) spawnAnchor = { ...initialPos };
    publish();

    let snap: ArtifactSnapshot | null = null;
    try {
      snap = await store.load(activeRingKey, spec.circumferenceM);
    } catch {
      snap = null;
    }
    if (stopped || gen !== loadGen) return;
    if (snap) {
      // Preserve any placements made by the user while async OPFS/IDB load was in flight.
      const earlyOps = log.count > 0 ? log.exportSnapshot().ops : null;
      if (log.importSnapshot(snap, spec.circumferenceM)) {
        log.clearDirty();
        if (earlyOps && earlyOps.length > 0) {
          for (const op of earlyOps) {
            const alreadyInSnap = snap.ops.some((s) => {
              if (s.kind !== op.kind || s.seq !== op.seq || s.simTimeS !== op.simTimeS) {
                return false;
              }
              if (op.kind === 'place-bottle' && s.kind === 'place-bottle') {
                return (
                  samePos(s.pos, op.pos) &&
                  s.phrase.direction === op.phrase.direction &&
                  s.phrase.subject === op.phrase.subject &&
                  s.phrase.distance === op.phrase.distance &&
                  s.phrase.glyph === op.phrase.glyph
                );
              }
              if (op.kind === 'place-chime' && s.kind === 'place-chime') {
                return samePos(s.pos, op.pos) && s.scale === op.scale && s.material === op.material;
              }
              return s.id === op.id;
            });
            if (alreadyInSnap) continue;
            if (op.kind === 'place-bottle' && log.bottleCount < MAX_BOTTLES_PER_RING) {
              log.applyPlaceBottle(op.pos, op.phrase, op.simTimeS, spec.circumferenceM, op.author);
            } else if (op.kind === 'place-chime' && log.chimeCount < MAX_CHIMES_PER_RING) {
              log.applyPlaceChime(
                op.pos,
                op.scale,
                op.material,
                op.simTimeS,
                spec.circumferenceM,
                op.author,
              );
            }
          }
          persistIfDirty();
        }
        if (log.driftingCount > 0) {
          const w = ensureWater();
          if (w) {
            log.stepDrifting(spec, w, 1 / TICK_HZ);
            persistIfDirty();
          }
        }
      }
    }
    publish();
  };

  let sharedGesture: AudioGestureUnlock | null = null;
  let gestureUnlock: AudioGestureRetryHandle | null = null;
  const startChimeOnContext = (targetCtx: AudioContext): void => {
    if (stopped || ownedAudioCtx !== targetCtx || chimeAudio) return;
    try {
      chimeAudio = opts.startChimeAudioFn
        ? opts.startChimeAudioFn(targetCtx)
        : startChimeAudio(targetCtx);
      applyAudioA11y(a11y.get());
      publish();
    } catch (err) {
      if (ownedAudioCtx === targetCtx) {
        releaseUnlockedAudioContext(targetCtx, sharedGesture);
        ownedAudioCtx = null;
      }
      obs.error(err, { where: 'artifacts.audio.start' });
    }
  };
  const publishOnResume = (ctx: AudioContext, p: Promise<void>): Promise<void> =>
    p
      .then(() => {
        if (!stopped && ownedAudioCtx === ctx) publish();
      })
      .catch(() => {});
  if (opts.startChimeAudioFn) {
    gestureUnlock = unlockAudioContextOnGesture(
      () => {
        if (stopped) return true;
        if (audioStarted) {
          return ownedAudioCtx && !isAudioContextSettled(ownedAudioCtx)
            ? publishOnResume(ownedAudioCtx, ownedAudioCtx.resume())
            : true;
        }
        const AudioCtxCtor = getAudioContextCtor();
        if (typeof AudioCtxCtor !== 'function') return false;
        audioStarted = true;
        try {
          const ctx = new AudioCtxCtor();
          ownedAudioCtx = ctx;
          const resumePromise = publishOnResume(ctx, Promise.resolve(ctx.resume()));
          startChimeOnContext(ctx);
          return resumePromise;
        } catch (err) {
          obs.error(err, { where: 'artifacts.audio.start' });
          return true;
        }
      },
      { target: win, getContext: () => ownedAudioCtx },
    );
  } else {
    const shared = createAudioGestureUnlock('feature.artifacts', true, { target: win });
    sharedGesture = shared;
    shared.onUnlock((unlocked) => {
      if (stopped || audioStarted) return;
      const ctx = shared.takeContext();
      if (!ctx) return;
      audioStarted = true;
      ownedAudioCtx = ctx;
      startChimeOnContext(ctx);
      void publishOnResume(ctx, unlocked.resumePromise);
    });
  }

  const offView = app.sim?.on('view', (m) => {
    if (stopped || !m || !isFinitePos(m.pos)) return;
    const spec = activeSpec;
    if (spawnAnchor === null) spawnAnchor = { ...m.pos };

    const nowMs = typeof performance !== 'undefined' ? performance.now() : 0;
    if (
      lastViewPos &&
      nowMs > lastViewTimeMs &&
      spec &&
      Number.isFinite(spec.circumferenceM) &&
      spec.circumferenceM > 0
    ) {
      const dtWallS = (nowMs - lastViewTimeMs) / 1000;
      const dist = Math.hypot(
        deltaPosS(lastViewPos, m.pos, spec.circumferenceM),
        m.pos.u - lastViewPos.u,
        m.pos.h - lastViewPos.h,
      );
      if (Number.isFinite(dist) && dtWallS > 0.005) {
        lastSpeedMps = Math.min(200, dist / dtWallS);
      }
    } else if (lastViewPos === null) {
      lastSpeedMps = 0;
    }
    lastViewTimeMs = nowMs;
    const prevPos = lastViewPos;
    lastViewPos = { ...m.pos };
    if (Array.isArray(m.look) && m.look.length >= 2) {
      lastViewLook = [
        Number.isFinite(m.look[0]) ? m.look[0] : lastViewLook[0],
        Number.isFinite(m.look[1]) ? m.look[1] : lastViewLook[1],
      ];
    }

    const prevSimTimeS = lastSimTimeS;
    if (Number.isFinite(m.timeS)) {
      lastSimTimeS = m.timeS;
      lastSimTick = Math.round(m.timeS * TICK_HZ);
    }

    let changed = false;
    if (spec && log.driftingCount > 0 && lastSimTimeS > prevSimTimeS) {
      const w = ensureWater();
      if (w) {
        const dtS = Math.min(BOTTLE_CATCHUP_MAX_S, lastSimTimeS - prevSimTimeS);
        const settled = log.stepDrifting(spec, w, dtS);
        if (settled > 0 || log.dirty) {
          persistIfDirty();
          changed = true;
        }
      }
    }

    const movedEnough =
      !prevPos ||
      !spec ||
      horizontalDistSq(prevPos, m.pos, spec.circumferenceM) >= 4 ||
      Math.abs(prevPos.h - m.pos.h) >= 1;
    if (changed || movedEnough || log.chimeCount > 0) {
      publish();
    }
  });

  const offRingChange = app.onRingChange?.((next) => {
    if (stopped || !next?.spec) return;
    void store.flush();
    arrivalPreview = null;
    const validSpawn = isFinitePos(next.spawn) ? { ...next.spawn } : null;
    spawnAnchor = validSpawn;
    lastViewPos = validSpawn ? { ...validSpawn } : null;
    lastViewLook =
      Array.isArray(next.look) &&
      next.look.length >= 2 &&
      Number.isFinite(next.look[0]) &&
      Number.isFinite(next.look[1])
        ? [next.look[0], next.look[1]]
        : [0, 0];
    lastViewTimeMs = 0;
    lastSpeedMps = 0;
    lastSimTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
    lastSimTick = Math.round(lastSimTimeS * TICK_HZ);
    lastPlaceTick = -10_000;
    lastAudibleId = null;
    lastStatus = null;
    chimeAudio?.setParams({ gain: 0 });
    void loadRing(next.spec, validSpawn);
  });

  const onAction = (ev: Event): void => {
    if (stopped) return;
    const rawDetail = (ev as CustomEvent<unknown>).detail;
    if (!rawDetail || typeof rawDetail !== 'object' || Array.isArray(rawDetail)) return;
    const d = rawDetail as Record<string, unknown>;
    const type = Object.hasOwn(d, 'type') ? d.type : undefined;

    if (type === 'dismiss-arrival') {
      arrivalPreview = null;
      publish();
      return;
    }

    const spec = activeSpec;
    if (!spec) {
      setStatus('error', REJECT_MESSAGES['no-ring']);
      publish();
      return;
    }

    if (type === 'place-bottle') {
      const phrase = Object.hasOwn(d, 'phrase') ? d.phrase : undefined;
      if (!isValidCairnPhrase(phrase)) {
        setStatus('error', REJECT_MESSAGES['invalid-phrase']);
        publish();
        return;
      }
      const pose = currentPose();
      if (!pose) {
        setStatus('error', REJECT_MESSAGES['invalid-pos']);
        publish();
        return;
      }
      const tick = lastSimTick;
      const w = ensureWater();
      const reject = validateBottlePlacement(
        log,
        { pos: pose.pos, phrase, author: ARTIFACT_AUTHOR_LOCAL },
        { spec, playerPos: pose.pos, tick, lastPlaceTick, water: w, featureSource, spawnAnchor },
      );
      if (reject) {
        obs.event('artifacts.rejected', { kind: 'bottle', reason: reject });
        setStatus('error', REJECT_MESSAGES[reject] ?? 'Cannot drop bottle here.');
        publish();
        return;
      }
      log.applyPlaceBottle(
        pose.pos,
        phrase,
        lastSimTimeS,
        spec.circumferenceM,
        ARTIFACT_AUTHOR_LOCAL,
      );
      lastPlaceTick = tick;
      persistIfDirty();
      setStatus('info', 'River bottle launched.');
      publish();
      return;
    }

    if (type === 'place-chime') {
      const scale = Object.hasOwn(d, 'scale') ? d.scale : undefined;
      const material = Object.hasOwn(d, 'material') ? d.material : undefined;
      if (!isValidChimeScale(scale)) {
        setStatus('error', REJECT_MESSAGES['invalid-scale']);
        publish();
        return;
      }
      if (!isValidChimeMaterial(material)) {
        setStatus('error', REJECT_MESSAGES['invalid-material']);
        publish();
        return;
      }
      const pose = currentPose();
      if (!pose) {
        setStatus('error', REJECT_MESSAGES['invalid-pos']);
        publish();
        return;
      }
      const tick = lastSimTick;
      const reject = validateChimePlacement(
        log,
        {
          pos: pose.pos,
          scale,
          material,
          author: ARTIFACT_AUTHOR_LOCAL,
        },
        { spec, playerPos: pose.pos, tick, lastPlaceTick, water, featureSource, spawnAnchor },
      );
      if (reject) {
        obs.event('artifacts.rejected', { kind: 'chime', reason: reject });
        setStatus('error', REJECT_MESSAGES[reject] ?? 'Cannot hang wind chime here.');
        publish();
        return;
      }
      log.applyPlaceChime(
        pose.pos,
        scale,
        material,
        lastSimTimeS,
        spec.circumferenceM,
        ARTIFACT_AUTHOR_LOCAL,
      );
      lastPlaceTick = tick;
      persistIfDirty();
      setStatus('info', 'Wind chime hung.');
      publish();
      return;
    }

    const id = Object.hasOwn(d, 'id') ? d.id : undefined;
    if (typeof id !== 'string' || id.length === 0) return;

    if (type === 'remove') {
      const removed = log.applyRemove(id, lastSimTimeS, ARTIFACT_AUTHOR_LOCAL);
      if (removed) {
        persistIfDirty();
        setStatus('info', 'Artifact removed.');
        publish();
      }
      return;
    }

    const target = log.get(id);
    if (!target) return;

    if (type === 'track-waypoint') {
      const label =
        target.kind === 'bottle'
          ? `Bottle · ${formatCairnPhrase(target.phrase)}`
          : formatChimeLabel(target.scale, target.material);
      app.sim?.send({
        v: PROTOCOL_VERSION,
        type: 'setWaypoint',
        pos: target.pos,
        label,
      });
      setStatus('info', 'Waypoint set to artifact.');
      publish();
      return;
    }

    if (type === 'copy-permalink') {
      const permalinkOpts = {
        origin,
        overrides: app.address?.overrides,
        shared: app.address?.shared,
      };
      const url =
        target.kind === 'bottle'
          ? buildArtifactPermalink(
              spec,
              { kind: 'bottle', pos: target.pos, phrase: target.phrase },
              permalinkOpts,
            )
          : buildArtifactPermalink(
              spec,
              { kind: 'chime', pos: target.pos, scale: target.scale, material: target.material },
              permalinkOpts,
            );
      void (
        typeof navigator !== 'undefined' && navigator.clipboard?.writeText
          ? navigator.clipboard.writeText(url)
          : Promise.reject(new Error('no clipboard'))
      ).then(
        () => {
          if (stopped) return;
          setStatus('info', 'Artifact permalink copied.');
          publish();
        },
        () => {
          if (stopped) return;
          setStatus('error', 'Clipboard unavailable for permalink.');
          publish();
        },
      );
    }
  };

  const onReady = (): void => {
    if (!stopped) publish();
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || e.code !== 'KeyY') return;
    if (shouldIgnoreArtifactHotkey(e, doc)) return;
    e.preventDefault();
    app.exitPointerLock?.();
    publish({ open: true });
  };

  const onOpenArtifacts = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault?.();
    app.exitPointerLock?.();
    publish({ open: true });
  };

  doc?.addEventListener(PHYSICAL_ARTIFACTS_ACTION_EVENT, onAction);
  doc?.addEventListener(PHYSICAL_ARTIFACTS_READY_EVENT, onReady);
  doc?.addEventListener('arcward:open-artifacts', onOpenArtifacts);
  win?.addEventListener('keydown', onKeyDown);

  if (activeSpec) {
    const initialView = app.readLiveView();
    const initialPos = initialView && isFinitePos(initialView.pos) ? initialView.pos : null;
    if (initialPos && spawnAnchor === null) spawnAnchor = { ...initialPos };
    void loadRing(activeSpec, initialPos);
  }

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      loadGen++;
      a11y.stop();
      muteSub.stop();
      gestureUnlock?.dispose();
      doc?.removeEventListener(PHYSICAL_ARTIFACTS_ACTION_EVENT, onAction);
      doc?.removeEventListener(PHYSICAL_ARTIFACTS_READY_EVENT, onReady);
      doc?.removeEventListener('arcward:open-artifacts', onOpenArtifacts);
      win?.removeEventListener('keydown', onKeyDown);
      offView?.();
      offRingChange?.();
      try {
        chimeAudio?.stop();
      } catch {
        // Ignore teardown errors from already-closed audio handles.
      }
      chimeAudio = null;
      if (ownedAudioCtx) {
        releaseUnlockedAudioContext(ownedAudioCtx, sharedGesture);
        ownedAudioCtx = null;
      }
      sharedGesture?.dispose();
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
      if (doc) {
        doc.dispatchEvent(
          new CustomEvent<PhysicalArtifactsPanelDetail>(PHYSICAL_ARTIFACTS_EVENT, {
            detail: { active: false, readView: null },
          }),
        );
      }
    },
  };
}

export { formatCairnPhrase as formatUiCairnPhrase, TILE_BASE_M };

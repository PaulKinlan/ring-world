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
  type PhysicalArtifactsActionDetail,
  type PhysicalArtifactsPanelDetail,
  type UiArtifactItem,
} from '@arcward/ui';
import { createWater, featuresNear, type RingContext, ringContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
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
}

export interface PhysicalArtifactsController {
  stop(): void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el?.tagName) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName !== 'INPUT') return false;
  const type = (el as HTMLInputElement).type;
  return type !== 'range' && type !== 'button' && type !== 'checkbox' && type !== 'radio';
}

/**
 * Guards `KeyY` so typing in fields, open modal `<dialog>`s, modified shortcuts,
 * key-repeat, already-prevented events, and `.aw-clean` view never trigger the composer.
 */
export function shouldIgnoreArtifactHotkey(
  e: Pick<
    KeyboardEvent,
    'defaultPrevented' | 'repeat' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'target'
  >,
  doc: Pick<Document, 'querySelector'> | undefined,
): boolean {
  if (e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) {
    return true;
  }
  const activeEl = (doc as Document | undefined)?.activeElement ?? null;
  if (isEditableTarget(e.target) || isEditableTarget(activeEl)) return true;
  if (doc?.querySelector('dialog[open]')) return true;
  if (
    doc?.querySelector('.aw-ui.aw-clean') ||
    (doc as Document | undefined)?.documentElement?.classList?.contains('aw-clean')
  ) {
    return true;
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

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos !== null &&
    pos !== undefined &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function horizontalDistSq(a: RingPos, b: RingPos, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return Number.POSITIVE_INFINITY;
  const ds = deltaPosS(a, b, circumferenceM);
  const du = b.u - a.u;
  const d2 = ds * ds + du * du;
  return Number.isFinite(d2) ? d2 : Number.POSITIVE_INFINITY;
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
  let featureSource: ArtifactFeatureSource | null = activeSpec
    ? (opts.featureSourceFactory ?? defaultFeatureSourceForSpec)(activeSpec)
    : null;
  let spawnAnchor: RingPos | null = opts.initialSpawnAnchor ?? null;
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

  const readView = (out: ViewState): boolean => {
    if (stopped) return false;
    const live = app.readLiveView();
    const cur = live ?? app.readCurrentView?.() ?? null;
    const pos = cur?.pos ?? lastViewPos;
    if (
      !pos ||
      !Number.isFinite(pos.ts0) ||
      !Number.isFinite(pos.s) ||
      !Number.isFinite(pos.u) ||
      !Number.isFinite(pos.h)
    ) {
      return false;
    }
    const look = cur?.look ?? lastViewLook;
    out.ts0 = pos.ts0;
    out.s = pos.s;
    out.u = pos.u;
    out.h = pos.h;
    out.yaw = Number.isFinite(look[0]) ? look[0] : 0;
    out.pitch = Number.isFinite(look[1]) ? look[1] : 0;
    out.fovRad = DEFAULT_FOV_RAD;
    return true;
  };

  const currentPose = (): { pos: RingPos; yaw: number } | null => {
    const live = app.readLiveView();
    if (live) return { pos: live.pos, yaw: live.look[0] };
    const cur = app.readCurrentView?.();
    if (cur) return { pos: cur.pos, yaw: cur.look[0] };
    if (lastViewPos) return { pos: lastViewPos, yaw: lastViewLook[0] };
    return null;
  };

  const syncChimeAudio = (audible: readonly AudibleChime[]): string | null => {
    const top = audible[0] ?? null;
    const id = top?.chime.id ?? null;

    if (top && id !== lastAudibleId && doc) {
      lastAudibleId = id;
      const direction = top.pan < -0.2 ? 'left' : top.pan > 0.2 ? 'right' : 'center';
      doc.dispatchEvent(
        new CustomEvent(AUDIO_SOUNDSCAPE_CUE_EVENT, {
          detail: {
            kind: 'chime',
            label: formatChimeLabel(top.chime.scale, top.chime.material),
            direction,
            pan: top.pan,
            intensity: top.gain,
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
      gain: top.gain,
      pan: top.pan,
      windStrength: safeWind,
      gustStrength: Math.min(1, safeWind * 0.45),
      seed: top.seed,
      mono: false,
    });
    return id;
  };

  const publish = (extra: { open?: boolean } = {}): void => {
    if (stopped || !doc) return;
    if (extra.open) openComposerNonce++;
    const spec = activeSpec;
    const pose = currentPose();
    const originPos = pose?.pos ?? spawnAnchor ?? { ts0: 0, s: 0, u: 0, h: 0 };
    const audible = spec && pose ? log.queryAudibleChimes(spec, pose.pos, pose.yaw) : [];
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
    featureSource = (opts.featureSourceFactory ?? defaultFeatureSourceForSpec)(spec);
    if (initialPos && spawnAnchor === null) spawnAnchor = { ...initialPos };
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
            const alreadyInSnap = snap.ops.some(
              (s) =>
                s.kind === op.kind &&
                s.id === op.id &&
                s.seq === op.seq &&
                s.simTimeS === op.simTimeS,
            );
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

  const startAudioOnce = (): void => {
    if (stopped || audioStarted || typeof AudioContext === 'undefined') return;
    audioStarted = true;
    removeGestureListeners();
    let ctx: AudioContext | null = null;
    try {
      ctx = new AudioContext();
      ownedAudioCtx = ctx;
      void ctx
        .resume()
        .then(() => {
          if (!stopped && ownedAudioCtx === ctx) publish();
        })
        .catch(() => {});
      chimeAudio = opts.startChimeAudioFn ? opts.startChimeAudioFn(ctx) : startChimeAudio(ctx);
      publish();
    } catch (err) {
      if (ctx) {
        void ctx.close().catch(() => {});
        if (ownedAudioCtx === ctx) ownedAudioCtx = null;
      }
      obs.error(err, { where: 'artifacts.audio.start' });
    }
  };

  const removeGestureListeners = (): void => {
    win?.removeEventListener('pointerdown', startAudioOnce);
    win?.removeEventListener('keydown', startAudioOnce);
  };
  win?.addEventListener('pointerdown', startAudioOnce, { passive: true });
  win?.addEventListener('keydown', startAudioOnce, { passive: true });

  const offView = app.sim?.on('view', (m) => {
    if (stopped || !isFinitePos(m.pos)) return;
    const spec = activeSpec;
    if (spawnAnchor === null) spawnAnchor = { ...m.pos };

    const nowMs = typeof performance !== 'undefined' ? performance.now() : 0;
    if (lastViewPos && nowMs > lastViewTimeMs && spec) {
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
    if (
      Array.isArray(m.look) &&
      m.look.length >= 2 &&
      Number.isFinite(m.look[0]) &&
      Number.isFinite(m.look[1])
    ) {
      lastViewLook = [m.look[0], m.look[1]];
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
    if (stopped) return;
    void store.flush();
    arrivalPreview = null;
    spawnAnchor = isFinitePos(next.spawn) ? { ...next.spawn } : null;
    lastViewPos = isFinitePos(next.spawn) ? { ...next.spawn } : null;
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
    if (!next.spec) {
      loadGen++;
      activeSpec = undefined;
      activeRingKey = '';
      log = new RingArtifactLog('');
      water = null;
      waterAttempted = false;
      featureSource = null;
      publish();
      return;
    }
    void loadRing(next.spec, isFinitePos(next.spawn) ? next.spawn : null);
  });

  const onAction = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<PhysicalArtifactsActionDetail | undefined>).detail;
    if (!detail || typeof detail !== 'object') return;

    if (detail.type === 'dismiss-arrival') {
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

    if (detail.type === 'place-bottle') {
      if (!isValidCairnPhrase(detail.phrase)) {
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
        { pos: pose.pos, phrase: detail.phrase, author: ARTIFACT_AUTHOR_LOCAL },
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
        detail.phrase,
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

    if (detail.type === 'place-chime') {
      if (!isValidChimeScale(detail.scale) || !isValidChimeMaterial(detail.material)) {
        setStatus('error', REJECT_MESSAGES['invalid-scale']);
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
          scale: detail.scale,
          material: detail.material,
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
        detail.scale,
        detail.material,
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

    if (detail.type === 'remove') {
      const removed = log.applyRemove(detail.id, lastSimTimeS, ARTIFACT_AUTHOR_LOCAL);
      if (removed) {
        persistIfDirty();
        setStatus('info', 'Artifact removed.');
        publish();
      }
      return;
    }

    const target = log.get(detail.id);
    if (!target) return;

    if (detail.type === 'track-waypoint') {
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

    if (detail.type === 'copy-permalink') {
      const url =
        target.kind === 'bottle'
          ? buildArtifactPermalink(
              spec,
              { kind: 'bottle', pos: target.pos, phrase: target.phrase },
              { origin },
            )
          : buildArtifactPermalink(
              spec,
              { kind: 'chime', pos: target.pos, scale: target.scale, material: target.material },
              { origin },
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

  doc?.addEventListener(PHYSICAL_ARTIFACTS_ACTION_EVENT, onAction);
  doc?.addEventListener(PHYSICAL_ARTIFACTS_READY_EVENT, onReady);
  win?.addEventListener('keydown', onKeyDown);

  if (activeSpec) {
    const initialView = app.readLiveView();
    if (initialView && isFinitePos(initialView.pos) && spawnAnchor === null) {
      spawnAnchor = { ...initialView.pos };
    }
    void loadRing(activeSpec, initialView && isFinitePos(initialView.pos) ? initialView.pos : null);
  }

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      loadGen++;
      removeGestureListeners();
      doc?.removeEventListener(PHYSICAL_ARTIFACTS_ACTION_EVENT, onAction);
      doc?.removeEventListener(PHYSICAL_ARTIFACTS_READY_EVENT, onReady);
      win?.removeEventListener('keydown', onKeyDown);
      offView?.();
      offRingChange?.();
      try {
        chimeAudio?.stop();
      } catch {
        // Ignore teardown errors from detached audio worklets.
      }
      chimeAudio = null;
      if (ownedAudioCtx) {
        void ownedAudioCtx.close().catch(() => {});
        ownedAudioCtx = null;
      }
      if (ownsStore) {
        void store.flush().finally(() => store.dispose());
      } else {
        void store.flush();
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

// Main-thread lazy coordinator for `?flags=horizon-cues` (Wave 40 Pillar 4B, #5375).
// Lazily generates regional `WorldExperienceDeck`s (`@arcward/worldgen`) around the player's
// macro-region cell, streams `HorizonCueSiteInput[]`, `LifeDensityMode`, and `prefers-reduced-motion`
// over the transferred render-worker `MessagePort` (`HorizonCuesPass`), and steps
// `WorldExperienceController` at `2 Hz` on `sim.on('view')` to emit passive Field Guide discoveries.
import { absS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  A11Y_SETTINGS_CHANGE_EVENT,
  A11Y_SETTINGS_STORAGE_KEY,
  loadA11yPreferences,
} from '@arcward/ui';
import {
  generateWorldExperienceDeck,
  type RingContext,
  WORLD_EXPERIENCE_REGION_CELL_M,
  type WorldExperienceDeck,
} from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { type LifeDensityMode, subscribeLifeDensity } from '../options-drawer/life-density.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { createWorldExperienceController, type WorldExperienceController } from './controller.ts';
import { createHorizonCuesSender, type HorizonCuesSender } from './render-bridge.ts';
import type {
  EventTargetLike,
  HorizonCuesSink,
  StorageLike,
  WorldExperienceControllerOptions,
} from './types.ts';

export interface ExperiencesController {
  getActiveDeck(): WorldExperienceDeck | null;
  stepNow(pos?: RingPos, nowMs?: number): void;
  stop(): void;
}

interface AttachExperiencesOptions {
  readonly renderPort?: MessagePort | null;
  readonly sink?: HorizonCuesSink | null;
  readonly storage?: StorageLike | null;
  readonly target?: EventTargetLike | null;
  readonly doc?: Pick<
    EventTarget,
    'addEventListener' | 'removeEventListener' | 'dispatchEvent'
  > | null;
  readonly win?:
    | (Pick<Window, 'matchMedia' | 'location'> & {
        readonly localStorage?: Storage | null;
      })
    | null;
  readonly getRingContext?: (spec: RingSpec) => RingContext;
  readonly generateDeck?: (ctx: RingContext, anchorPos?: RingPos) => WorldExperienceDeck;
  readonly lifeDensity?: LifeDensityMode;
  readonly lowStart?: boolean;
  readonly search?: string;
  readonly nowMs?: () => number;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function safeAbsS(pos: RingPos): number {
  const raw = absS(pos);
  if (Number.isFinite(raw)) return raw;
  return (
    (Number.isFinite(pos.ts0) ? pos.ts0 : 0) * TILE_BASE_M + (Number.isFinite(pos.s) ? pos.s : 0)
  );
}

function regionKeyFor(spec: RingSpec, pos: RingPos | null | undefined): string {
  const c = spec.circumferenceM;
  if (!Number.isFinite(c) || c <= 0) return '0:0';
  const regionCellM = Math.min(
    WORLD_EXPERIENCE_REGION_CELL_M,
    Math.max(4_000, Math.floor(c * 0.5)),
  );
  const countS = Math.max(1, Math.floor(c / regionCellM));
  const rawS = isFinitePos(pos) ? floorMod(safeAbsS(pos), c) : 0;
  const rawU = isFinitePos(pos) ? pos.u : 0;
  const rS = floorMod(Math.floor(rawS / regionCellM), countS);
  const rU = Math.round(rawU / regionCellM);
  return `${rS}:${rU}`;
}

function resolveReducedMotion(
  win: AttachExperiencesOptions['win'],
  storageOpt: AttachExperiencesOptions['storage'],
): boolean {
  let storage: Pick<Storage, 'getItem'> | null | undefined = storageOpt;
  if (storage === undefined) {
    try {
      storage = win?.localStorage ?? null;
    } catch {
      storage = null;
    }
  }
  try {
    if (storage?.getItem(A11Y_SETTINGS_STORAGE_KEY)) {
      return Boolean(loadA11yPreferences(storage).reducedMotion);
    }
  } catch {
    // Isolate storage failures.
  }
  try {
    return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

/**
 * Attaches the lazy Wave 40 Signature World Experiences + Horizon Pull coordinator onto `App`.
 */
export function attachExperiences(
  app: Pick<
    App,
    'address' | 'spec' | 'sim' | 'quality' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
  > & { readonly started?: Promise<boolean> },
  opts: AttachExperiencesOptions = {},
): ExperiencesController {
  const win = opts.win !== undefined ? opts.win : typeof window !== 'undefined' ? window : null;
  const doc = opts.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  const target: EventTargetLike | null = opts.target !== undefined ? opts.target : doc;
  const nowMs = opts.nowMs ?? (() => Date.now());
  const getCtx = opts.getRingContext ?? sharedMainRingContext;
  const buildDeck = opts.generateDeck ?? generateWorldExperienceDeck;

  let storage: StorageLike | null = opts.storage ?? null;
  if (opts.storage === undefined) {
    try {
      storage = win?.localStorage ?? null;
    } catch {
      storage = null;
    }
  }

  const port = opts.renderPort ?? null;
  const sender: HorizonCuesSender | null = port ? createHorizonCuesSender(port) : null;
  const sink: HorizonCuesSink | null = opts.sink ?? sender;

  let stopped = false;
  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = '';
  let activeRegionKey = '';
  let activeDeck: WorldExperienceDeck | null = null;
  let controller: WorldExperienceController | null = null;
  let lifeDensity: LifeDensityMode = opts.lifeDensity ?? 'serene';
  let offView: (() => void) | undefined;
  let offRing: (() => void) | undefined;
  let offLifeDensity: (() => void) | undefined;
  let offMotionMedia: (() => void) | undefined;

  const syncReducedMotion = (): void => {
    if (stopped || !sender) return;
    sender.setReducedMotion(resolveReducedMotion(win, storage));
  };

  const refreshDeckAt = (pos: RingPos | null | undefined): void => {
    if (stopped || !activeSpec || !controller) return;
    const nextRegion = regionKeyFor(activeSpec, pos);
    if (activeDeck !== null && nextRegion === activeRegionKey) return;
    activeRegionKey = nextRegion;
    try {
      const ctx = getCtx(activeSpec);
      const deck = buildDeck(ctx, isFinitePos(pos) ? pos : undefined);
      activeDeck = deck;
      if (sender && activeRingKey) {
        sender.setRingKey(activeRingKey);
      }
      controller.setDeck(deck);
    } catch (err) {
      try {
        obs.error(err, { kind: 'experiences.deck' });
      } catch {
        // Non-fatal optional atmospheric layer.
      }
    }
  };

  const configureRing = (spec: RingSpec | undefined, posHint?: RingPos | null): void => {
    if (stopped || !spec) return;
    activeSpec = spec;
    let nextRk = '';
    try {
      nextRk = ringKey(spec);
    } catch {
      nextRk = `${spec.name}:${spec.seed.toString(16)}`;
    }
    if (nextRk === activeRingKey && controller) {
      refreshDeckAt(posHint);
      return;
    }

    controller?.stop();
    activeRingKey = nextRk;
    activeRegionKey = '';
    activeDeck = null;
    if (sender) {
      sender.setRingKey(nextRk);
      syncReducedMotion();
    }

    const ctrlOpts: WorldExperienceControllerOptions = {
      ringName: app.address?.ring ?? spec.name,
      circumferenceM: spec.circumferenceM,
      sink,
      storage,
      target,
      lifeDensity,
    };
    controller = createWorldExperienceController(ctrlOpts);
    refreshDeckAt(posHint);
  };

  const currentPosHint = (): RingPos | null => {
    try {
      const live = app.readLiveView?.();
      if (isFinitePos(live?.pos)) return live.pos;
      const cur = app.readCurrentView?.();
      if (isFinitePos(cur?.pos)) return cur.pos;
    } catch {
      // Ignore view read failures during boot.
    }
    return null;
  };

  const attachSimView = (): void => {
    if (stopped || offView || !app.sim) return;
    offView = app.sim.on('view', (msg) => {
      if (stopped || !msg || !isFinitePos(msg.pos)) return;
      refreshDeckAt(msg.pos);
      controller?.step(msg.pos, nowMs());
    });
  };

  if (opts.lifeDensity === undefined) {
    const search = opts.search ?? win?.location?.search ?? '';
    const low = opts.lowStart ?? app.quality === 'low';
    offLifeDensity = subscribeLifeDensity(
      (mode) => {
        lifeDensity = mode;
        controller?.setLifeDensity(mode);
      },
      search,
      low,
    );
  }

  const onA11yChange = (): void => {
    syncReducedMotion();
  };
  doc?.addEventListener(A11Y_SETTINGS_CHANGE_EVENT, onA11yChange);

  try {
    const mq = win?.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (mq && typeof mq.addEventListener === 'function') {
      const onMqChange = (): void => syncReducedMotion();
      mq.addEventListener('change', onMqChange);
      offMotionMedia = () => mq.removeEventListener('change', onMqChange);
    }
  } catch {
    // Ignore missing matchMedia in unit environments.
  }

  offRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped || !next?.spec) return;
    configureRing(next.spec, next.spawn);
  });

  if (app.sim || !app.started) {
    attachSimView();
    configureRing(app.spec, currentPosHint());
  } else {
    void app.started.then(
      (ok) => {
        if (!ok || stopped) return;
        attachSimView();
        configureRing(app.spec, currentPosHint());
      },
      () => {},
    );
  }

  return {
    getActiveDeck: () => activeDeck,
    stepNow(pos?: RingPos, atMs?: number): void {
      if (stopped || !controller) return;
      const usePos = isFinitePos(pos) ? pos : currentPosHint();
      if (!usePos) return;
      refreshDeckAt(usePos);
      controller.step(usePos, atMs ?? nowMs());
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      try {
        offView?.();
      } catch {}
      try {
        offRing?.();
      } catch {}
      try {
        offLifeDensity?.();
      } catch {}
      try {
        offMotionMedia?.();
      } catch {}
      try {
        doc?.removeEventListener(A11Y_SETTINGS_CHANGE_EVENT, onA11yChange);
      } catch {}
      controller?.stop();
      controller = null;
      activeDeck = null;
      sender?.close();
    },
  };
}

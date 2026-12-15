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
  deriveFloraGrammar,
  deriveRingProvinceMutations,
  type FaunaCatalog,
  type FloraGrammar,
  generateFaunaCatalog,
  generateTreeOfLife,
  generateWorldExperienceDeck,
  type RingContext,
  type RingProvinceMutation,
  WORLD_EXPERIENCE_REGION_CELL_M,
  type WorldExperienceDeck,
} from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { type LifeDensityMode, subscribeLifeDensity } from '../options-drawer/life-density.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { createWorldExperienceController, type WorldExperienceController } from './controller.ts';
import {
  buildWorldExperienceSharePath,
  dispatchExperienceTargets,
  formatSpecimenSlug,
} from './field-guide-bridge.ts';
import { createHorizonCuesSender, type HorizonCuesSender } from './render-bridge.ts';
import type {
  EventTargetLike,
  HorizonCuesSink,
  RingSpecimenDiscoveryDetail,
  StorageLike,
  WorldExperienceControllerOptions,
  WorldExperienceDiscoveryDetail,
} from './types.ts';
import { createExperienceWhisper, type ExperienceWhisperHandle } from './whisper.ts';

const FAUNA_GUIDE_EVENT_NAME = 'arcward:fauna-guide';
const WORLD_EXPERIENCE_TARGETS_EVENT = 'arcward:experience-targets';
const WORLD_EXPERIENCE_TARGETS_READY_EVENT = 'arcward:experience-targets-ready';
const SPECIMEN_SIGHTING_COOLDOWN_MS = 10_000;
const ACTIVE_DECK_HYSTERESIS_M = 13_500;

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
  readonly showWhisper?: boolean;
  readonly whisperFadeMs?: number;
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
  let cachedFaunaCatalog: FaunaCatalog | null | undefined;
  let cachedFloraGrammars: readonly FloraGrammar[] | null | undefined;
  let cachedProvinceMutations: Readonly<Record<string, RingProvinceMutation>> | null | undefined;
  let lastSpecimenSightingMs = Number.NEGATIVE_INFINITY;
  const seenFaunaEvents = new WeakSet<Event>();
  const whisper: ExperienceWhisperHandle | null =
    opts.showWhisper === false
      ? null
      : createExperienceWhisper(doc as Document | null | undefined, {
          fadeMs: opts.whisperFadeMs,
        });

  const syncReducedMotion = (): void => {
    if (stopped || !sender) return;
    sender.setReducedMotion(resolveReducedMotion(win, storage));
  };

  const broadcastCompassTargets = (active: boolean): void => {
    dispatchExperienceTargets(
      doc,
      WORLD_EXPERIENCE_TARGETS_EVENT,
      activeRingKey,
      active && activeDeck ? activeDeck.sites : [],
      (site) => !controller || controller.isDiscovered(site.ringKey, site.id),
    );
  };

  const refreshDeckAt = (pos: RingPos | null | undefined): void => {
    if (stopped || !activeSpec || !controller) return;
    if (activeDeck !== null && isFinitePos(pos)) {
      const c = activeSpec.circumferenceM;
      let ds = floorMod(safeAbsS(pos) - safeAbsS(activeDeck.anchorPos), c);
      if (ds > c * 0.5) ds -= c;
      const du = pos.u - (Number.isFinite(activeDeck.anchorPos.u) ? activeDeck.anchorPos.u : 0);
      if (Math.hypot(ds, du) <= ACTIVE_DECK_HYSTERESIS_M) return;
    } else {
      const nextRegion = regionKeyFor(activeSpec, pos);
      if (activeDeck !== null && nextRegion === activeRegionKey) return;
      activeRegionKey = nextRegion;
    }
    try {
      const ctx = getCtx(activeSpec);
      const deck = buildDeck(ctx, isFinitePos(pos) ? pos : undefined);
      activeDeck = deck;
      if (sender && activeRingKey) {
        sender.setRingKey(activeRingKey);
      }
      controller.setDeck(deck);
      broadcastCompassTargets(true);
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
    cachedFaunaCatalog = undefined;
    cachedFloraGrammars = undefined;
    cachedProvinceMutations = undefined;
    whisper?.hide();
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

  const canEmitSpecimen = (atMs: number): boolean =>
    !Number.isFinite(lastSpecimenSightingMs) ||
    atMs < lastSpecimenSightingMs ||
    atMs - lastSpecimenSightingMs >= SPECIMEN_SIGHTING_COOLDOWN_MS;

  const ensureFloraGrammars = (spec: RingSpec): readonly FloraGrammar[] => {
    if (cachedFloraGrammars !== undefined) return cachedFloraGrammars ?? [];
    try {
      const tol = generateTreeOfLife(spec);
      const landFlora = tol.lineages.filter(
        (l) => l.kingdom === 'flora' && (l.habitat === 'land' || l.habitat === 'wall'),
      );
      const lineages =
        landFlora.length > 0 ? landFlora : tol.lineages.filter((l) => l.kingdom === 'flora');
      cachedFloraGrammars = lineages.map((l) => deriveFloraGrammar(tol.biosphere, l, spec));
    } catch {
      cachedFloraGrammars = null;
    }
    return cachedFloraGrammars ?? [];
  };

  const ensureFaunaCatalog = (spec: RingSpec): FaunaCatalog | null => {
    if (cachedFaunaCatalog !== undefined) return cachedFaunaCatalog;
    try {
      cachedFaunaCatalog = generateFaunaCatalog(spec);
    } catch {
      cachedFaunaCatalog = null;
    }
    return cachedFaunaCatalog;
  };

  const ensureProvinceMutations = (
    spec: RingSpec,
  ): Readonly<Record<string, RingProvinceMutation>> | null => {
    if (cachedProvinceMutations !== undefined) return cachedProvinceMutations;
    try {
      const tol = generateTreeOfLife(spec);
      cachedProvinceMutations = deriveRingProvinceMutations(spec, tol.biosphere);
    } catch {
      cachedProvinceMutations = null;
    }
    return cachedProvinceMutations;
  };

  const recordExperienceSpecimen = (
    discovery: WorldExperienceDiscoveryDetail,
    atMs: number,
  ): void => {
    if (!controller || !activeSpec || !activeRingKey || !canEmitSpecimen(atMs)) return;
    let detail: RingSpecimenDiscoveryDetail | null = null;
    if (discovery.kind === 'biolum-bloom-valley' || discovery.kind === 'migration-corridor') {
      const grammars = ensureFloraGrammars(activeSpec);
      const picked = grammars[0];
      if (picked) {
        const glowNote =
          picked.duskGlowStrength && picked.duskGlowStrength > 0.1
            ? ' with dusk-glowing fruiting nodes'
            : '';
        detail = {
          category: 'flora-lineage',
          ringKey: activeRingKey,
          specimenId: `flora:${picked.archetype}:${picked.frondCardId}`,
          name: formatSpecimenSlug(picked.archetype),
          archetype: picked.archetype,
          traitsSummary: `${picked.tierCount}-tier ${formatSpecimenSlug(picked.frondCardId)} canopy${glowNote}`,
          gravityG: activeSpec.gravityG,
          starClass: activeSpec.star?.starClass,
          sharePath: discovery.sharePath,
        };
      }
    }
    if (!detail) {
      const mutations = ensureProvinceMutations(activeSpec);
      const match = mutations
        ? Object.hasOwn(mutations, discovery.provinceStyleId)
          ? mutations[discovery.provinceStyleId]
          : mutations[Object.keys(mutations)[0] ?? '']
        : undefined;
      if (match) {
        detail = {
          category: 'province-anomaly',
          ringKey: activeRingKey,
          specimenId: `province:${match.styleId}`,
          name: formatSpecimenSlug(match.styleId),
          archetype: match.styleId,
          traitsSummary: `Surface layers [${match.layerIndices.join('/')}] · strata ×${match.strataStepMul.toFixed(2)}`,
          gravityG: activeSpec.gravityG,
          starClass: activeSpec.star?.starClass,
          sharePath: discovery.sharePath,
        };
      }
    }
    if (detail && controller.recordSpecimenSighting(detail, atMs)) {
      lastSpecimenSightingMs = atMs;
    }
  };

  const handleStepOutcome = (
    newlyDiscovered: readonly WorldExperienceDiscoveryDetail[],
    atMs: number,
  ): void => {
    if (newlyDiscovered.length === 0) return;
    const primary = newlyDiscovered[0];
    if (!primary) return;
    whisper?.show(primary);
    recordExperienceSpecimen(primary, atMs);
    broadcastCompassTargets(true);
  };

  const onFaunaGuideEvent = (ev: Event): void => {
    if (stopped || !controller || !activeSpec || !activeRingKey || seenFaunaEvents.has(ev)) return;
    seenFaunaEvents.add(ev);
    const atMs = nowMs();
    if (!canEmitSpecimen(atMs)) return;
    const raw = (ev as CustomEvent<unknown> | undefined)?.detail;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const rec = raw as Record<string, unknown>;
    if (rec.active !== true || !Array.isArray(rec.species)) return;
    let picked: { id: number; name?: string } | null = null;
    for (let i = 0; i < rec.species.length; i++) {
      const item = rec.species[i] as Record<string, unknown> | undefined;
      if (!item || typeof item !== 'object') continue;
      const id = item.id;
      const count = item.creatureCount;
      if (
        typeof id !== 'number' ||
        !Number.isFinite(id) ||
        typeof count !== 'number' ||
        count <= 0
      ) {
        continue;
      }
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : undefined;
      if (!picked || item.discovered === true) {
        picked = { id, ...(name ? { name } : {}) };
        if (item.discovered === true) break;
      }
    }
    if (!picked) return;
    const catalog = ensureFaunaCatalog(activeSpec);
    const sp = catalog?.species.find((s) => s.id === picked.id);
    if (!sp) return;
    const morph = sp.morphology;
    const traits: string[] = [
      `${morph.limbTopology.limbPairs * 2}-limbed ${morph.limbTopology.legStance}`,
    ];
    if (morph.wingOrFin.kind !== 'none') traits.push(formatSpecimenSlug(morph.wingOrFin.kind));
    if (morph.headProfile.crestKind !== 'none') {
      traits.push(formatSpecimenSlug(morph.headProfile.crestKind));
    }
    if (morph.surfaceMaterial.biolumIntensity > 0.15) traits.push('bioluminescent nodes');
    const pos = currentPosHint();
    const specimenName = picked.name ?? formatSpecimenSlug(sp.speciesKey);
    const sharePath = pos
      ? buildWorldExperienceSharePath(app.address?.ring ?? activeSpec.name, pos)
      : undefined;
    if (
      controller.recordSpecimenSighting(
        {
          category: 'fauna-morphology',
          ringKey: activeRingKey,
          specimenId: `fauna:${sp.speciesKey}`,
          name: specimenName,
          archetype: sp.bodyPlan,
          traitsSummary: traits.join(', '),
          gravityG: activeSpec.gravityG,
          starClass: activeSpec.star?.starClass,
          ...(sharePath ? { sharePath } : {}),
        },
        atMs,
      )
    ) {
      lastSpecimenSightingMs = atMs;
      whisper?.show({
        siteId: `fauna:${sp.speciesKey}`,
        label: `${specimenName} · ${formatSpecimenSlug(sp.bodyPlan)}`,
      });
    }
  };

  const onExperienceTargetsReady = (): void => {
    if (!stopped && activeDeck && controller) broadcastCompassTargets(true);
  };

  doc?.addEventListener(FAUNA_GUIDE_EVENT_NAME, onFaunaGuideEvent, { passive: true });
  doc?.addEventListener(WORLD_EXPERIENCE_TARGETS_READY_EVENT, onExperienceTargetsReady, {
    passive: true,
  });
  if ((win as unknown) !== (doc as unknown)) {
    (win as EventTarget | null | undefined)?.addEventListener?.(
      FAUNA_GUIDE_EVENT_NAME,
      onFaunaGuideEvent,
      { passive: true },
    );
  }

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
      if (stopped || !msg || !isFinitePos(msg.pos) || !controller) return;
      refreshDeckAt(msg.pos);
      const atMs = nowMs();
      const res = controller.step(msg.pos, atMs);
      handleStepOutcome(res.newlyDiscovered, atMs);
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
      const stepTimeMs = atMs ?? nowMs();
      const res = controller.step(usePos, stepTimeMs);
      handleStepOutcome(res.newlyDiscovered, stepTimeMs);
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      try {
        doc?.removeEventListener(FAUNA_GUIDE_EVENT_NAME, onFaunaGuideEvent);
        doc?.removeEventListener(WORLD_EXPERIENCE_TARGETS_READY_EVENT, onExperienceTargetsReady);
        if ((win as unknown) !== (doc as unknown)) {
          (win as EventTarget | null | undefined)?.removeEventListener?.(
            FAUNA_GUIDE_EVENT_NAME,
            onFaunaGuideEvent,
          );
        }
      } catch {}
      broadcastCompassTargets(false);
      whisper?.remove();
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

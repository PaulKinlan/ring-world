// Lazy-loaded `?flags=survival` M5 Survival & Inventory HUD bridge
// (`docs/tasks/web-survival-flag.md`, `#1379`, `27-survival.md`).
// Keeps Explore mode (`?flags=survival` off) at zero runtime cost and zero bundle overhead.
import type { RingPos, RingSpec } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  computeAlertLevel,
  consumePackItem,
  countPackItem,
  craftPackRecipe,
  createInventoryPack,
  createSurvivalState,
  DEFAULT_SURVIVAL_TUNING,
  dropPackSlot,
  exportInventorySnapshot,
  grantPackItem,
  INVENTORY_ACTION_EVENT,
  INVENTORY_HUD_EVENT,
  INVENTORY_READY_EVENT,
  type InventoryHudDetail,
  type InventoryPack,
  type InventoryRecipeStatus,
  importInventorySnapshot,
  removePackItem,
  SURVIVAL_ACTION_EVENT,
  SURVIVAL_HUD_EVENT,
  SURVIVAL_READY_EVENT,
  type SurvivalHudDetail,
  type SurvivalState,
  type SurvivalStepInputs,
  stepSurvivalState,
  syncRecipeStatusList,
} from '@arcward/sim';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  type CreateSurvivalAudioBridgeOptions,
  createSurvivalAudioBridge,
  type SurvivalAudioBridge,
} from './audio.ts';
import { mountSurvivalFieldHud, type SurvivalFieldHudController } from './field-hud.ts';
import {
  computeInsulatedCloakBonusC,
  computeRelaySectorId,
  computeShelterDistanceM,
  createSurvivalProgressState,
  deployShelterBeacon,
  evaluateSurvivalMilestones,
  exceedsSurvivalStorageLimit,
  formatSurvivalHabitatLabel,
  isSurvivalOnOptionBWindow,
  loadSurvivalProgressState,
  parseSurvivalBuildingEnclosure,
  parseSurvivalCraftEnvelope,
  parseSurvivalEcologyEvent,
  performFieldHarvest,
  repairTransitRelay,
  resolveSafeAbsS,
  resolveSafeDeltaS,
  resolveSurvivalBiomeProfile,
  SURVIVAL_BUILDING_ENCLOSURE_EVENT,
  SURVIVAL_CRAFT_ENVELOPE_EVENT,
  SURVIVAL_ECOLOGY_EVENT,
  SURVIVAL_FIELD_ACTION_EVENT,
  SURVIVAL_PROGRESSION_EVENT,
  type SurvivalBuildingEnclosureState,
  type SurvivalCraftEnvelopeState,
  type SurvivalEcologySeasonState,
  type SurvivalFieldActionKind,
  type SurvivalFieldOutcome,
  type SurvivalProgressionSnapshot,
  type SurvivalProgressState,
  saveSurvivalProgressState,
} from './progression.ts';

/** Default HUD & survival poll cadence (2 Hz — calm pacing, < 0.1 ms/poll). */
export const SURVIVAL_POLL_MS = 500;
/** Collision-free hotkey toggling both survival vitals and pack HUDs without pausing sim. */
export const SURVIVAL_TOGGLE_KEY = 'KeyB';

const SHELTER_RADIUS_M = DEFAULT_SURVIVAL_TUNING.defaultShelterRadiusM;
const STORAGE_PREFIX = 'arcward.survival.v1.';

export interface SurvivalBridgeSnapshot {
  readonly survival: SurvivalHudDetail;
  readonly inventory: InventoryHudDetail;
  readonly progression: SurvivalProgressionSnapshot;
}

export interface SurvivalBridgeController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  performFieldAction(action: SurvivalFieldActionKind, label?: string): SurvivalFieldOutcome;
  sampleNow(): SurvivalBridgeSnapshot;
  getSnapshot(): SurvivalBridgeSnapshot;
  stop(): void;
}

export interface AttachSurvivalBridgeOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly intervalMs?: number;
  /** Test seam overriding terrain surface height lookup cleanly without full worldgen context. */
  readonly getGroundHeightM?: (spec: RingSpec, pos: RingPos) => number;
  /** Test seam overriding datum sea level. */
  readonly waterLevelM?: number;
  /** Optional injected audio bridge for deterministic tests (`null` disables audio creation). */
  readonly audio?: SurvivalAudioBridge | null;
  /** Options forwarded to `createSurvivalAudioBridge` when `audio` is omitted. */
  readonly audioOptions?: CreateSurvivalAudioBridgeOptions;
  /** Set false to disable mounting the M5 Field Craft & Progression HUD drawer. */
  readonly mountFieldHud?: boolean;
  /** Optional injected storage for deterministic progression persistence tests. */
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  /** Optional deterministic clock in milliseconds. */
  readonly now?: () => number;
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

function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate teardown / event-seam errors so remaining cleanup continues.
  }
}

function safeRingKey(spec: RingSpec | undefined): string {
  if (!spec) return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** Guards `KeyB` against editable controls, modifiers, IME, open modals, and Clean View. */
export function shouldIgnoreSurvivalHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || typeof e !== 'object') return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc?.activeElement)) return true;
  if (hasOpenModalDialog(doc)) return true;
  if (doc?.documentElement?.classList?.contains?.('aw-clean')) return true;
  if (doc?.body?.classList?.contains?.('aw-clean')) return true;
  if (typeof doc?.querySelector === 'function') {
    try {
      if (
        doc.querySelector('.aw-ui.aw-clean') != null ||
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null
      ) {
        return true;
      }
    } catch {
      // Ignore querySelector failures on stub documents.
    }
  }
  return false;
}

function airDensityApprox(spec: RingSpec, hM: number): number {
  const rawDensity = spec?.atmosphere?.density;
  const base =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(1.5, rawDensity))
      : 0;
  if (base <= 0) return 0;
  const rawG = spec.gravityG;
  const g = typeof rawG === 'number' && Number.isFinite(rawG) ? rawG : 1;
  const scaleH = 8500 / Math.max(0.25, g);
  const alt = Number.isFinite(hM) ? Math.max(0, hM) : 0;
  const density = base * Math.exp(-alt / scaleH);
  return Number.isFinite(density) ? Math.max(0, Math.min(1, density)) : 0;
}

function seedStarterInventory(pack: InventoryPack): void {
  if (pack.slots.length > 0) return;
  grantPackItem(pack, 'freshwater-flask', 1, true);
  grantPackItem(pack, 'trail-ration', 1, true);
  grantPackItem(pack, 'native-fruit', 3, true);
  grantPackItem(pack, 'moss-kelp', 1, true);
  grantPackItem(pack, 'reed-fibre', 3, true);
  grantPackItem(pack, 'clay', 2, true);
  grantPackItem(pack, 'resin-wood', 2, true);
}

function loadPackFromStorage(
  specKey: string,
  pack: InventoryPack,
  store: Pick<Storage, 'getItem'> | null | undefined,
): void {
  if (!specKey || !store) {
    seedStarterInventory(pack);
    return;
  }
  try {
    const raw = store.getItem(`${STORAGE_PREFIX}${specKey}`);
    if (typeof raw !== 'string' || !raw || exceedsSurvivalStorageLimit(raw)) {
      seedStarterInventory(pack);
      return;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!importInventorySnapshot(pack, parsed)) {
      seedStarterInventory(pack);
    }
  } catch {
    seedStarterInventory(pack);
  }
}

function savePackToStorage(
  specKey: string,
  pack: Readonly<InventoryPack>,
  store: Pick<Storage, 'setItem'> | null | undefined,
): void {
  if (!specKey || !store) return;
  try {
    store.setItem(`${STORAGE_PREFIX}${specKey}`, JSON.stringify(exportInventorySnapshot(pack)));
  } catch {
    // Ignore storage quota or private-mode restrictions cleanly.
  }
}

function syncSurvivalHudDetail(
  target: {
    active: boolean;
    visible?: boolean;
    hydration: number;
    nutrition: number;
    warmth: number;
    air: number;
    health: number;
    ambientTempC: number;
    airDensity: number;
    wetness: number;
    sheltered: boolean;
    pressurized: boolean;
    alert: SurvivalHudDetail['alert'];
    hazards: SurvivalHudDetail['hazards'];
    needsRespawn: boolean;
    lastFallSpeedMps: number;
    lastFallDamage: number;
    respawnCount: number;
  },
  src: Readonly<SurvivalState>,
  active: boolean,
  visible: boolean,
): void {
  target.active = active;
  target.visible = visible;
  target.hydration = src.hydration;
  target.nutrition = src.nutrition;
  target.warmth = src.warmth;
  target.air = src.air;
  target.health = src.health;
  target.ambientTempC = src.ambientTempC;
  target.airDensity = src.airDensity;
  target.wetness = src.wetness;
  target.sheltered = src.sheltered;
  target.pressurized = src.pressurized;
  target.alert = src.alert;
  target.hazards = src.hazards;
  target.needsRespawn = src.needsRespawn;
  target.lastFallSpeedMps = src.lastFallSpeedMps;
  target.lastFallDamage = src.lastFallDamage;
  target.respawnCount = src.respawnCount;
}

/** Attaches the lazy `?flags=survival` simulation & HUD bridge onto `app`. */
export function attachSurvivalBridge(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachSurvivalBridgeOptions = {},
): SurvivalBridgeController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const rawInterval = opts.intervalMs ?? SURVIVAL_POLL_MS;
  const intervalMs =
    rawInterval === 0
      ? 0
      : Number.isFinite(rawInterval) && rawInterval > 0
        ? Math.min(2_147_483_647, Math.max(50, rawInterval))
        : SURVIVAL_POLL_MS;
  const waterLevelM =
    typeof opts.waterLevelM === 'number' && Number.isFinite(opts.waterLevelM)
      ? opts.waterLevelM
      : 0;

  let active = true;
  let visible = true;
  let stopped = false;

  const lightScratch = createLightSample();
  const recipeStatuses: InventoryRecipeStatus[] = [];
  const survival: SurvivalState = createSurvivalState(true);
  let pack: InventoryPack = createInventoryPack();
  let progress: SurvivalProgressState = createSurvivalProgressState();

  let curSpec = app.spec;
  let curKey = safeRingKey(curSpec);
  let shelterPos: RingPos | null = null;
  let prevPos: RingPos | null = null;
  let craftPressurized = false;
  let lastClockS: number | null = null;
  let liveWeatherPrecipCooling = 0;
  let liveWeatherWindMps = 0;
  let liveBuildingEnclosure: SurvivalBuildingEnclosureState | null = null;
  let liveEcologySeason: SurvivalEcologySeasonState | null = null;
  let liveCraftEnvelope: SurvivalCraftEnvelopeState | null = null;
  const seenLiveEvents = new WeakSet<Event>();
  let lastNotice = '';
  const nowFn = opts.now ?? (() => Date.now());
  const storage = opts.storage === undefined ? globalThis.localStorage : opts.storage;

  const audioBridge =
    opts.audio !== undefined
      ? opts.audio
      : createSurvivalAudioBridge({ spec: curSpec, doc, win, ...opts.audioOptions });

  let fieldHud: SurvivalFieldHudController | null = null;
  if (opts.mountFieldHud !== false && doc && typeof doc.createElement === 'function') {
    fieldHud = mountSurvivalFieldHud(doc, win, () => {
      safeCall(() => (app as { exitPointerLock?: () => void }).exitPointerLock?.());
    });
  }

  const resetForRing = (spec: RingSpec | undefined): void => {
    curSpec = spec;
    curKey = safeRingKey(spec);
    const base = createSurvivalState(true);
    Object.assign(survival, base);
    Object.assign(survival.hazards, base.hazards);
    survival.sheltered = true;
    survival.hazards.sheltered = true;
    pack = createInventoryPack();
    if (spec) loadPackFromStorage(curKey, pack, storage);
    progress = spec ? loadSurvivalProgressState(curKey, storage) : createSurvivalProgressState();
    const curView = app.readCurrentView?.();
    const latestCamp = progress.camps[progress.camps.length - 1];
    shelterPos = latestCamp
      ? { ...latestCamp.pos }
      : curView && isFinitePos(curView.pos)
        ? { ...curView.pos }
        : { ts0: 0, s: 0, u: 0, h: 0 };
    prevPos = curView && isFinitePos(curView.pos) ? { ...curView.pos } : null;
    craftPressurized = false;
    liveWeatherPrecipCooling = 0;
    liveWeatherWindMps = 0;
    liveBuildingEnclosure = null;
    liveEcologySeason = null;
    liveCraftEnvelope = null;
    lastNotice = latestCamp ? `Active camp restored: ${latestCamp.label}.` : '';
    lastClockS = curView && Number.isFinite(curView.timeS) ? curView.timeS : 0;
  };

  resetForRing(curSpec);

  const survHud = {
    active: true,
    visible: true,
    hydration: survival.hydration,
    nutrition: survival.nutrition,
    warmth: survival.warmth,
    air: survival.air,
    health: survival.health,
    ambientTempC: survival.ambientTempC,
    airDensity: survival.airDensity,
    wetness: survival.wetness,
    sheltered: survival.sheltered,
    pressurized: survival.pressurized,
    alert: survival.alert,
    hazards: survival.hazards,
    needsRespawn: survival.needsRespawn,
    lastFallSpeedMps: survival.lastFallSpeedMps,
    lastFallDamage: survival.lastFallDamage,
    respawnCount: survival.respawnCount,
  };

  const invHud: {
    active: boolean;
    visible?: boolean;
    maxSlots: number;
    usedSlots: number;
    weightKg: number;
    maxWeightKg: number;
    overloaded: boolean;
    sheltered: boolean;
    slots: InventoryHudDetail['slots'];
    recipes: InventoryHudDetail['recipes'];
    harvestedCount: number;
    craftedCount: number;
    salvagedCount: number;
    dropOnDeathPolicy: 'drop-shelter';
  } = {
    active: true,
    visible: true,
    maxSlots: pack.maxSlots,
    usedSlots: pack.slots.length,
    weightKg: pack.weightKg,
    maxWeightKg: pack.maxWeightKg,
    overloaded: pack.weightKg > pack.maxWeightKg,
    sheltered: survival.sheltered,
    slots: pack.slots,
    recipes: recipeStatuses,
    harvestedCount: pack.harvestedCount,
    craftedCount: pack.craftedCount,
    salvagedCount: pack.salvagedCount,
    dropOnDeathPolicy: 'drop-shelter',
  };

  const envScratch: SurvivalStepInputs = {
    altitudeM: 0,
    exerting: false,
    inWater: false,
    inFreshwater: false,
    sheltered: true,
    pressurized: false,
    airDensity: 1,
    sunVisible: 1,
    biomeHeatC: 0,
    precipCooling: 0,
    windMps: 3,
    stalledPlate: false,
    breachProximity: 0,
    landingSpeedMps: 0,
    fallDampingFactor: 1,
    crouchDrink: false,
  };

  const buildProgressionSnapshot = (): SurvivalProgressionSnapshot => {
    const view = app.readCurrentView?.();
    const pos =
      view && isFinitePos(view.pos) ? view.pos : (prevPos ?? { ts0: 0, s: 0, u: 0, h: 0 });
    const spec = curSpec;
    const circ =
      spec && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
        ? spec.circumferenceM
        : 262_144;
    const sAbs = resolveSafeAbsS(pos, circ);
    const profile = resolveSurvivalBiomeProfile(spec);
    const onOptionBWindow = isSurvivalOnOptionBWindow(spec, sAbs);
    const currentSectorId = spec ? computeRelaySectorId(spec, pos) : 'S0:U0';
    const currentSectorRepaired = progress.repairedRelays.some(
      (r) => r.sectorId === currentSectorId,
    );
    const milestones = evaluateSurvivalMilestones(pack, progress);
    let completedMilestones = 0;
    for (let i = 0; i < milestones.length; i++) {
      if (milestones[i]?.done) completedMilestones += 1;
    }
    const latestCamp = progress.camps[progress.camps.length - 1];
    return {
      active,
      visible,
      ringKey: curKey,
      biomeId: profile.id,
      biomeLabel: profile.label,
      biomeHeatC: profile.biomeHeatC,
      climateHint: profile.climateHint,
      habitatLabel: formatSurvivalHabitatLabel(spec, sAbs),
      onOptionBWindow,
      sheltered: survival.sheltered,
      shelterDistanceM: computeShelterDistanceM(spec, pos, shelterPos),
      campCount: progress.camps.length,
      activeCampLabel: latestCamp?.label ?? 'Landing Shelter',
      repairedRelayCount: progress.repairedRelays.length,
      currentSectorId,
      currentSectorRepaired,
      hasInsulatedCloak: countPackItem(pack, 'insulated-wrap') > 0,
      torchCount: countPackItem(pack, 'camp-torch'),
      beaconCount: countPackItem(pack, 'shelter-beacon'),
      relayKitCount: countPackItem(pack, 'transit-relay-kit'),
      harvestedCount: pack.harvestedCount,
      craftedCount: pack.craftedCount,
      salvagedCount: pack.salvagedCount,
      milestones,
      completedMilestones,
      totalMilestones: milestones.length,
      recipes: [...recipeStatuses],
      notice: lastNotice,
      ...(liveBuildingEnclosure?.sheltered
        ? {
            buildingSheltered: true,
            hearthWarmth: liveBuildingEnclosure.hearthWarmth,
          }
        : {}),
      ...(liveEcologySeason &&
      (liveEcologySeason.seasonKind !== 'none' ||
        liveEcologySeason.seasonQuarter !== null ||
        Math.abs(liveEcologySeason.tempDeltaC) >= 0.5)
        ? {
            seasonTempDeltaC: liveEcologySeason.tempDeltaC,
            seasonLabel: liveEcologySeason.seasonLabel,
          }
        : {}),
      ...(liveCraftEnvelope
        ? {
            craftEnvelopeRegime: liveCraftEnvelope.regime,
            craftEnvelopeShielded: liveCraftEnvelope.shielded,
          }
        : {}),
    };
  };

  const emitHud = (): void => {
    if (!doc) return;
    survival.active = active;
    syncSurvivalHudDetail(survHud, survival, active, visible);
    syncRecipeStatusList(pack, survival.sheltered, recipeStatuses);
    invHud.active = active;
    invHud.visible = visible;
    invHud.maxSlots = pack.maxSlots;
    invHud.usedSlots = pack.slots.length;
    invHud.weightKg = pack.weightKg;
    invHud.maxWeightKg = pack.maxWeightKg;
    invHud.overloaded = pack.weightKg > pack.maxWeightKg;
    invHud.sheltered = survival.sheltered;
    invHud.slots = pack.slots;
    invHud.recipes = recipeStatuses;
    invHud.harvestedCount = pack.harvestedCount;
    invHud.craftedCount = pack.craftedCount;
    invHud.salvagedCount = pack.salvagedCount;

    const progSnap = buildProgressionSnapshot();
    safeCall(() => fieldHud?.update(progSnap));

    const dispatchHud = (type: string, detail: unknown): void => {
      safeCall(() => {
        if (typeof CustomEvent === 'function') {
          doc.dispatchEvent(new CustomEvent(type, { detail }));
        } else {
          doc.dispatchEvent({ type, detail } as unknown as Event);
        }
      });
    };
    dispatchHud(SURVIVAL_HUD_EVENT, survHud);
    dispatchHud(INVENTORY_HUD_EVENT, invHud);
    dispatchHud(SURVIVAL_PROGRESSION_EVENT, progSnap);
  };

  const snapshot = (): SurvivalBridgeSnapshot => {
    syncSurvivalHudDetail(survHud, survival, active, visible);
    syncRecipeStatusList(pack, survival.sheltered, recipeStatuses);
    return {
      survival: { ...survHud, hazards: { ...survival.hazards } },
      inventory: { ...invHud, slots: [...invHud.slots], recipes: [...invHud.recipes] },
      progression: buildProgressionSnapshot(),
    };
  };

  const sampleNow = (): SurvivalBridgeSnapshot => {
    const spec = curSpec;
    if (spec && active && !stopped) {
      const view = app.readCurrentView?.();
      if (!view) {
        emitHud();
        return snapshot();
      }
      const pos = view.pos;
      if (!isFinitePos(pos) || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
        emitHud();
        return snapshot();
      }
      const nowTimeS = Number.isFinite(view.timeS) ? view.timeS : (lastClockS ?? 0);
      const dtS = lastClockS !== null ? Math.max(0, nowTimeS - lastClockS) : 0;
      lastClockS = nowTimeS;

      const alongM = resolveSafeAbsS(pos, spec.circumferenceM);
      safeCall(() => {
        lightAtInto(spec, alongM, pos.u, nowTimeS, lightScratch);
      });

      let campSheltered = false;
      if (shelterPos) {
        const ds = resolveSafeDeltaS(pos, shelterPos, spec.circumferenceM);
        const du = pos.u - shelterPos.u;
        const shelterDist = Math.hypot(ds, du);
        campSheltered = Number.isFinite(shelterDist) && shelterDist <= SHELTER_RADIUS_M;
      }
      const buildingSheltered = liveBuildingEnclosure?.sheltered === true;
      const sheltered = campSheltered || buildingSheltered;
      const hearthBonusC = buildingSheltered
        ? Math.round((liveBuildingEnclosure?.hearthWarmth ?? 0) * 12)
        : 0;
      const seasonTempC = liveEcologySeason?.tempDeltaC ?? 0;
      const seasonWetScale = liveEcologySeason?.wetnessScale ?? 1;
      const envelopeShielded = liveCraftEnvelope?.shielded === true;
      const effectivePressurized = craftPressurized || envelopeShielded;

      let rawGroundH = pos.h;
      if (opts.getGroundHeightM) {
        try {
          rawGroundH = opts.getGroundHeightM(spec, pos);
        } catch {
          rawGroundH = pos.h;
        }
      }
      const groundH = Number.isFinite(rawGroundH) ? rawGroundH : pos.h;
      const inWater = pos.h <= waterLevelM + 0.15;
      const inFresh = inWater && groundH > waterLevelM - 4;

      let speedMps = 0;
      if (prevPos && dtS > 0.001) {
        const moveDs = resolveSafeDeltaS(pos, prevPos, spec.circumferenceM);
        const moveDu = pos.u - prevPos.u;
        const distM = Math.hypot(moveDs, moveDu);
        if (Number.isFinite(distM)) {
          speedMps = distM / dtS;
        }
      }
      prevPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
      const exerting = speedMps > 5.5 || inWater;
      const exertionNorm = Math.min(1, Math.max(0, (speedMps - 2) / 14 + (inWater ? 0.35 : 0)));

      const biomeProfile = resolveSurvivalBiomeProfile(spec);
      const cloakBonusC = computeInsulatedCloakBonusC(pack, biomeProfile.biomeHeatC);
      const rawWind = Math.max(liveWeatherWindMps, Math.max(0, pos.h * 0.01));
      const windDamp = buildingSheltered ? 1 - 0.75 * (liveBuildingEnclosure?.enclosure ?? 0.5) : 1;
      envScratch.altitudeM = pos.h;
      envScratch.airDensity = airDensityApprox(spec, pos.h);
      envScratch.sunVisible = lightScratch.sunVisible;
      envScratch.biomeHeatC = biomeProfile.biomeHeatC + cloakBonusC + hearthBonusC + seasonTempC;
      envScratch.precipCooling = effectivePressurized
        ? 0
        : Math.min(1, liveWeatherPrecipCooling * seasonWetScale);
      envScratch.inWater = inWater;
      envScratch.inFreshwater = inFresh;
      envScratch.sheltered = sheltered;
      envScratch.pressurized = effectivePressurized;
      envScratch.windMps = effectivePressurized ? 0 : rawWind * windDamp;
      envScratch.exerting = exerting;

      stepSurvivalState(survival, envScratch, dtS, DEFAULT_SURVIVAL_TUNING);

      safeCall(() => {
        audioBridge?.sync({
          airDensity: survival.airDensity,
          pressurized: survival.pressurized,
          sheltered: survival.sheltered,
          warmth: survival.warmth,
          oxygen: survival.air,
          exertion: Math.max(exertionNorm, survival.hazards.hypoxia ? 0.65 : 0),
          chilled: survival.hazards.chilled,
          hypoxic: survival.hazards.hypoxia,
          active,
        });
      });
    }
    emitHud();
    return snapshot();
  };

  const applyConsumable = (dH: number, dN: number, dW: number): void => {
    survival.hydration = Math.min(100, survival.hydration + dH);
    survival.nutrition = Math.min(100, survival.nutrition + dN);
    survival.warmth = Math.min(100, survival.warmth + dW);
    survival.hazards.dehydrated = survival.hydration <= DEFAULT_SURVIVAL_TUNING.warningThreshold;
    survival.hazards.hungry = survival.nutrition <= DEFAULT_SURVIVAL_TUNING.warningThreshold;
    survival.hazards.chilled =
      survival.warmth <= DEFAULT_SURVIVAL_TUNING.warningThreshold ||
      survival.ambientTempC < DEFAULT_SURVIVAL_TUNING.coldThresholdC;
    survival.alert = computeAlertLevel(survival, DEFAULT_SURVIVAL_TUNING);
  };

  const onSurvivalAction = (ev: Event): void => {
    if (stopped || !active) return;
    const rawDetail = (ev as CustomEvent<unknown>).detail;
    if (!isPlainRecord(rawDetail)) return;
    const action = ownProp(rawDetail, 'action');
    if (typeof action !== 'string') return;
    if (action === 'drink') {
      const flaskIdx = pack.slots.findIndex(
        (s) => s.itemId === 'freshwater-flask' || s.itemId === 'filter-canteen',
      );
      if (flaskIdx >= 0) {
        const res = consumePackItem(pack, flaskIdx, true);
        if (res.consumed) applyConsumable(res.hydrationGain, res.nutritionGain, res.warmthGain);
      } else {
        applyConsumable(survival.sheltered ? 35 : 20, 0, 0);
      }
    } else if (action === 'eat') {
      const foodIdx = pack.slots.findIndex(
        (s) =>
          s.itemId === 'trail-ration' || s.itemId === 'native-fruit' || s.itemId === 'moss-kelp',
      );
      if (foodIdx >= 0) {
        const res = consumePackItem(pack, foodIdx, true);
        if (res.consumed) applyConsumable(res.hydrationGain, res.nutritionGain, res.warmthGain);
      } else if (survival.sheltered) {
        applyConsumable(5, 30, 0);
      }
    } else if (action === 'rest-warm') {
      if (survival.sheltered) {
        const hasWarmHearth =
          liveBuildingEnclosure?.sheltered === true &&
          (liveBuildingEnclosure.hearthWarmth ?? 0) >= 0.25;
        const warmthGain = hasWarmHearth ? 45 : 35;
        const healthGain = hasWarmHearth ? 15 : 10;
        survival.warmth = Math.min(100, survival.warmth + warmthGain);
        survival.health = Math.min(100, survival.health + healthGain);
        survival.hazards.chilled = survival.warmth <= DEFAULT_SURVIVAL_TUNING.warningThreshold;
        survival.alert = computeAlertLevel(survival, DEFAULT_SURVIVAL_TUNING);
        if (hasWarmHearth) {
          lastNotice = 'Warmed by Modular Hearth Shelter (+45 warmth, +15 health).';
        }
        audioBridge?.triggerActionCue('shelter-warmth');
      } else if (removePackItem(pack, 'camp-torch', 1) >= 1) {
        progress.torchesLit += 1;
        survival.warmth = Math.min(100, survival.warmth + 28);
        survival.hazards.chilled = survival.warmth <= DEFAULT_SURVIVAL_TUNING.warningThreshold;
        survival.alert = computeAlertLevel(survival, DEFAULT_SURVIVAL_TUNING);
        lastNotice = 'Lit Resin Ember Torch (+28 warmth away from shelter).';
        audioBridge?.triggerActionCue('shelter-warmth');
        if (curSpec) saveSurvivalProgressState(curKey, progress, storage);
      }
    } else if (action === 'respawn') {
      survival.hydration = DEFAULT_SURVIVAL_TUNING.respawnHydration;
      survival.nutrition = DEFAULT_SURVIVAL_TUNING.respawnNutrition;
      survival.warmth = DEFAULT_SURVIVAL_TUNING.respawnWarmth;
      survival.air = 100;
      survival.health = DEFAULT_SURVIVAL_TUNING.respawnHealth;
      survival.needsRespawn = false;
      survival.respawnCount += 1;
      survival.sheltered = true;
      survival.hazards.sheltered = true;
      survival.hazards.dehydrated = false;
      survival.hazards.hungry = false;
      survival.hazards.chilled = false;
      survival.hazards.hypoxia = false;
      survival.hazards.overheated = false;
      survival.hazards.fallImpact = false;
      survival.hazards.incapacitated = false;
      survival.alert = computeAlertLevel(survival, DEFAULT_SURVIVAL_TUNING);
      audioBridge?.triggerActionCue(survival.pressurized ? 'visor-seal' : 'stamina-recover');
    } else {
      return;
    }
    if (curSpec) savePackToStorage(curKey, pack, storage);
    emitHud();
  };

  const performFieldAction = (
    action: SurvivalFieldActionKind,
    customLabel?: string,
  ): SurvivalFieldOutcome => {
    if (stopped || !active || !curSpec) {
      return { ok: false, action, message: 'Survival mode is inactive.' };
    }
    const view = app.readCurrentView?.();
    const pos =
      view && isFinitePos(view.pos) ? view.pos : (prevPos ?? { ts0: 0, s: 0, u: 0, h: 0 });
    let rawGroundH = pos.h;
    if (opts.getGroundHeightM) {
      try {
        rawGroundH = opts.getGroundHeightM(curSpec, pos);
      } catch {
        rawGroundH = pos.h;
      }
    }
    const groundH = Number.isFinite(rawGroundH) ? rawGroundH : pos.h;

    let outcome: SurvivalFieldOutcome;
    if (action === 'forage' || action === 'gather' || action === 'salvage') {
      outcome = performFieldHarvest(action, curSpec, pos, groundH, waterLevelM, pack, progress);
    } else if (action === 'light-torch') {
      if (removePackItem(pack, 'camp-torch', 1) >= 1) {
        progress.torchesLit += 1;
        survival.warmth = Math.min(100, survival.warmth + 28);
        survival.hazards.chilled = survival.warmth <= DEFAULT_SURVIVAL_TUNING.warningThreshold;
        survival.alert = computeAlertLevel(survival, DEFAULT_SURVIVAL_TUNING);
        audioBridge?.triggerActionCue('shelter-warmth');
        outcome = {
          ok: true,
          action,
          itemId: 'camp-torch',
          count: 1,
          message: 'Lit Resin Ember Torch (+28 warmth).',
        };
      } else {
        outcome = {
          ok: false,
          action,
          message: 'No Resin Ember Torch in pack — craft one from 1 Resin Wood + 2 Reed Fibre.',
        };
      }
    } else if (action === 'deploy-beacon') {
      const res = deployShelterBeacon(
        curSpec,
        pos,
        groundH,
        waterLevelM,
        pack,
        progress,
        nowFn(),
        customLabel,
      );
      outcome = res.outcome;
      if (res.camp) {
        shelterPos = { ...res.camp.pos };
        survival.sheltered = true;
        survival.hazards.sheltered = true;
        audioBridge?.triggerActionCue('shelter-warmth');
      }
    } else if (action === 'repair-relay') {
      outcome = repairTransitRelay(curSpec, pos, pack, progress, nowFn());
      if (outcome.ok) {
        audioBridge?.triggerActionCue('visor-seal');
      }
    } else {
      return { ok: false, action, message: 'Unknown survival field action.' };
    }

    lastNotice = outcome.message;
    savePackToStorage(curKey, pack, storage);
    saveSurvivalProgressState(curKey, progress, storage);
    emitHud();
    return outcome;
  };

  const onFieldAction = (ev: Event): void => {
    if (stopped || !active) return;
    const rawDetail = (ev as CustomEvent<unknown>).detail;
    if (!isPlainRecord(rawDetail)) return;
    const action = ownProp(rawDetail, 'action');
    if (
      action !== 'forage' &&
      action !== 'gather' &&
      action !== 'salvage' &&
      action !== 'deploy-beacon' &&
      action !== 'repair-relay' &&
      action !== 'light-torch'
    ) {
      return;
    }
    const rawLabel = ownProp(rawDetail, 'label');
    performFieldAction(action, typeof rawLabel === 'string' ? rawLabel : undefined);
  };

  const onWeatherUpdate = (ev: Event): void => {
    if (stopped || !active) return;
    const d = (ev as CustomEvent<unknown>).detail;
    if (!isPlainRecord(d)) return;
    const rawRain = ownProp(d, 'rain');
    const rawPrecip = ownProp(d, 'precip');
    const rawSnow = ownProp(d, 'snow');
    const rawWind = ownProp(d, 'windMps');
    const rain =
      typeof rawRain === 'number' && Number.isFinite(rawRain)
        ? Math.max(0, Math.min(1, rawRain))
        : typeof rawPrecip === 'number' && Number.isFinite(rawPrecip)
          ? Math.max(0, Math.min(1, rawPrecip))
          : null;
    const snow =
      typeof rawSnow === 'number' && Number.isFinite(rawSnow)
        ? Math.max(0, Math.min(1, rawSnow))
        : 0;
    if (rain !== null) {
      liveWeatherPrecipCooling = Math.max(0, Math.min(1, rain * 0.7 + snow));
    }
    if (typeof rawWind === 'number' && Number.isFinite(rawWind)) {
      liveWeatherWindMps = Math.max(0, Math.min(60, rawWind));
    }
  };

  const onInventoryAction = (ev: Event): void => {
    if (stopped || !active) return;
    const rawDetail = (ev as CustomEvent<unknown>).detail;
    if (!isPlainRecord(rawDetail)) return;
    const action = ownProp(rawDetail, 'action');
    const recipeId = ownProp(rawDetail, 'recipeId');
    const slotIndex = ownProp(rawDetail, 'slotIndex');
    const quantity = ownProp(rawDetail, 'quantity');
    if (action === 'craft' && typeof recipeId === 'string' && recipeId) {
      const res = craftPackRecipe(pack, recipeId, survival.sheltered, true);
      lastNotice = res.crafted
        ? `Crafted ${res.outputCount ?? 1}× ${res.outputItemId ?? recipeId}.`
        : res.reason === 'requires-shelter'
          ? 'Return to a Shelter Beacon camp to craft shelter recipes.'
          : 'Missing ingredients or pack space to craft recipe.';
    } else if (action === 'consume' && typeof slotIndex === 'number') {
      const res = consumePackItem(pack, slotIndex, true);
      if (res.consumed) applyConsumable(res.hydrationGain, res.nutritionGain, res.warmthGain);
    } else if (action === 'drop-slot' && typeof slotIndex === 'number') {
      dropPackSlot(pack, slotIndex, typeof quantity === 'number' ? quantity : 1);
    } else if (action === 'clear-overflow') {
      let steps = 0;
      while (pack.weightKg > pack.maxWeightKg && pack.slots.length > 0 && steps++ < 4096) {
        if (!dropPackSlot(pack, pack.slots.length - 1, 1)) break;
      }
    } else {
      return;
    }
    if (curSpec) savePackToStorage(curKey, pack, storage);
    emitHud();
  };

  const onReady = (): void => {
    if (!stopped) emitHud();
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.code !== SURVIVAL_TOGGLE_KEY || !doc) return;
    if (shouldIgnoreSurvivalHotkey(e, doc)) return;
    e.preventDefault();
    visible = !visible;
    emitHud();
  };

  const isNearCampShelter = (): boolean => {
    if (
      !shelterPos ||
      !curSpec ||
      !Number.isFinite(curSpec.circumferenceM) ||
      curSpec.circumferenceM <= 0
    ) {
      return false;
    }
    const view = app.readCurrentView?.();
    const pos = view && isFinitePos(view.pos) ? view.pos : prevPos;
    if (!pos) return false;
    const ds = resolveSafeDeltaS(pos, shelterPos, curSpec.circumferenceM);
    const du = pos.u - shelterPos.u;
    const dist = Math.hypot(ds, du);
    return Number.isFinite(dist) && dist <= SHELTER_RADIUS_M;
  };

  const onBuildingEnclosure = (ev: Event): void => {
    if (stopped || !active || !ev || seenLiveEvents.has(ev)) return;
    seenLiveEvents.add(ev);
    const parsed = parseSurvivalBuildingEnclosure((ev as CustomEvent<unknown>).detail);
    if (!parsed) return;
    liveBuildingEnclosure = parsed.active ? parsed : null;
    const nextSheltered = isNearCampShelter() || liveBuildingEnclosure?.sheltered === true;
    survival.sheltered = nextSheltered;
    survival.hazards.sheltered = nextSheltered;
    emitHud();
  };

  const onEcologyUpdate = (ev: Event): void => {
    if (stopped || !active || !ev || seenLiveEvents.has(ev)) return;
    seenLiveEvents.add(ev);
    const parsed = parseSurvivalEcologyEvent((ev as CustomEvent<unknown>).detail);
    if (!parsed) return;
    liveEcologySeason = parsed;
    emitHud();
  };

  const onCraftEnvelopeUpdate = (ev: Event): void => {
    if (stopped || !active || !ev || seenLiveEvents.has(ev)) return;
    seenLiveEvents.add(ev);
    const parsed = parseSurvivalCraftEnvelope((ev as CustomEvent<unknown>).detail);
    if (!parsed) return;
    liveCraftEnvelope = parsed;
    const nextPressurized = craftPressurized || parsed.shielded;
    if (nextPressurized !== survival.pressurized) {
      survival.pressurized = nextPressurized;
      safeCall(() => {
        audioBridge?.sync({
          airDensity: survival.airDensity,
          pressurized: nextPressurized,
          sheltered: survival.sheltered,
          warmth: survival.warmth,
          oxygen: survival.air,
          exertion: 0,
          chilled: survival.hazards.chilled,
          hypoxic: survival.hazards.hypoxia,
          active,
        });
      });
    }
    emitHud();
  };

  const passiveOpts: AddEventListenerOptions = { passive: true };
  doc?.addEventListener(SURVIVAL_READY_EVENT, onReady);
  doc?.addEventListener(INVENTORY_READY_EVENT, onReady);
  doc?.addEventListener(SURVIVAL_ACTION_EVENT, onSurvivalAction);
  doc?.addEventListener(INVENTORY_ACTION_EVENT, onInventoryAction);
  doc?.addEventListener(SURVIVAL_FIELD_ACTION_EVENT, onFieldAction);
  doc?.addEventListener('arcward:weather', onWeatherUpdate);
  doc?.addEventListener('arcward:weather-coupled', onWeatherUpdate);
  doc?.addEventListener(SURVIVAL_BUILDING_ENCLOSURE_EVENT, onBuildingEnclosure, passiveOpts);
  doc?.addEventListener(SURVIVAL_ECOLOGY_EVENT, onEcologyUpdate, passiveOpts);
  doc?.addEventListener(SURVIVAL_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeUpdate, passiveOpts);
  if (win && (win as unknown) !== (doc as unknown)) {
    win.addEventListener(SURVIVAL_BUILDING_ENCLOSURE_EVENT, onBuildingEnclosure, passiveOpts);
    win.addEventListener(SURVIVAL_ECOLOGY_EVENT, onEcologyUpdate, passiveOpts);
    win.addEventListener(SURVIVAL_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeUpdate, passiveOpts);
  }
  win?.addEventListener('keydown', onKeyDown as EventListener);

  const simChannel = (
    app as {
      sim?: {
        on?: (
          fn: (msg: { type?: string; telemetry?: { mounted?: boolean; tier?: string } }) => void,
        ) => () => void;
      };
    }
  ).sim;
  const offSim = simChannel?.on?.((msg) => {
    if (stopped || !active || !isPlainRecord(msg)) return;
    const telemetry = ownProp(msg, 'telemetry');
    if (ownProp(msg, 'type') === 'craft' && isPlainRecord(telemetry)) {
      const nextPress =
        ownProp(telemetry, 'mounted') === true && ownProp(telemetry, 'tier') === 'ship';
      if (nextPress !== craftPressurized) {
        craftPressurized = nextPress;
        const effectivePress = craftPressurized || liveCraftEnvelope?.shielded === true;
        survival.pressurized = effectivePress;
        audioBridge?.sync({
          airDensity: survival.airDensity,
          pressurized: effectivePress,
          sheltered: survival.sheltered,
          warmth: survival.warmth,
          oxygen: survival.air,
          exertion: 0,
          chilled: survival.hazards.chilled,
          hypoxic: survival.hazards.hypoxia,
          active,
        });
      }
    }
  });

  const unsubRing = app.onRingChange?.((next) => {
    if (stopped || !next || typeof next !== 'object') return;
    if (curSpec) {
      savePackToStorage(curKey, pack, storage);
      saveSurvivalProgressState(curKey, progress, storage);
    }
    resetForRing(next.spec);
    safeCall(() => audioBridge?.onRingSwap(next.spec));
    emitHud();
  });

  const timer =
    intervalMs > 0
      ? globalThis.setInterval(() => {
          if (!stopped) sampleNow();
        }, intervalMs)
      : undefined;

  sampleNow();
  obs.event('survival.boot', { ringKey: curKey });

  return {
    get visible() {
      return visible;
    },
    setVisible(next: boolean) {
      visible = Boolean(next);
      if (!stopped) emitHud();
    },
    toggleVisible() {
      visible = !visible;
      if (!stopped) emitHud();
    },
    performFieldAction,
    sampleNow,
    getSnapshot: snapshot,
    stop() {
      if (stopped) return;
      stopped = true;
      active = false;
      visible = false;
      if (timer !== undefined) safeCall(() => globalThis.clearInterval(timer));
      safeCall(offSim);
      safeCall(unsubRing);
      safeCall(() => audioBridge?.stop());
      safeCall(() => fieldHud?.stop());
      fieldHud = null;
      safeCall(() => doc?.removeEventListener(SURVIVAL_READY_EVENT, onReady));
      safeCall(() => doc?.removeEventListener(INVENTORY_READY_EVENT, onReady));
      safeCall(() => doc?.removeEventListener(SURVIVAL_ACTION_EVENT, onSurvivalAction));
      safeCall(() => doc?.removeEventListener(INVENTORY_ACTION_EVENT, onInventoryAction));
      safeCall(() => doc?.removeEventListener(SURVIVAL_FIELD_ACTION_EVENT, onFieldAction));
      safeCall(() => doc?.removeEventListener('arcward:weather', onWeatherUpdate));
      safeCall(() => doc?.removeEventListener('arcward:weather-coupled', onWeatherUpdate));
      safeCall(() =>
        doc?.removeEventListener(
          SURVIVAL_BUILDING_ENCLOSURE_EVENT,
          onBuildingEnclosure,
          passiveOpts,
        ),
      );
      safeCall(() =>
        doc?.removeEventListener(SURVIVAL_ECOLOGY_EVENT, onEcologyUpdate, passiveOpts),
      );
      safeCall(() =>
        doc?.removeEventListener(SURVIVAL_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeUpdate, passiveOpts),
      );
      if (win && (win as unknown) !== (doc as unknown)) {
        safeCall(() =>
          win.removeEventListener(
            SURVIVAL_BUILDING_ENCLOSURE_EVENT,
            onBuildingEnclosure,
            passiveOpts,
          ),
        );
        safeCall(() =>
          win.removeEventListener(SURVIVAL_ECOLOGY_EVENT, onEcologyUpdate, passiveOpts),
        );
        safeCall(() =>
          win.removeEventListener(
            SURVIVAL_CRAFT_ENVELOPE_EVENT,
            onCraftEnvelopeUpdate,
            passiveOpts,
          ),
        );
      }
      safeCall(() => win?.removeEventListener('keydown', onKeyDown as EventListener));
      if (curSpec) {
        savePackToStorage(curKey, pack, storage);
        saveSurvivalProgressState(curKey, progress, storage);
      }
      emitHud();
      safeCall(() => obs.event('survival.stop', {}));
    },
  };
}

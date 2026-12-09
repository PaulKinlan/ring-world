// Lazy-loaded `?flags=survival` M5 Survival & Inventory HUD bridge
// (`docs/tasks/web-survival-flag.md`, `#1379`, `27-survival.md`).
// Keeps Explore mode (`?flags=survival` off) at zero runtime cost and zero bundle overhead.
import { absS, deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  computeAlertLevel,
  consumePackItem,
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
  type InventoryActionDetail,
  type InventoryHudDetail,
  type InventoryPack,
  type InventoryRecipeStatus,
  importInventorySnapshot,
  SURVIVAL_ACTION_EVENT,
  SURVIVAL_HUD_EVENT,
  SURVIVAL_READY_EVENT,
  type SurvivalActionDetail,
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

/** Default HUD & survival poll cadence (2 Hz — calm pacing, < 0.1 ms/poll). */
export const SURVIVAL_POLL_MS = 500;
/** Collision-free hotkey toggling both survival vitals and pack HUDs without pausing sim. */
export const SURVIVAL_TOGGLE_KEY = 'KeyB';

const SHELTER_RADIUS_M = DEFAULT_SURVIVAL_TUNING.defaultShelterRadiusM;
const STORAGE_PREFIX = 'arcward.survival.v1.';

export interface SurvivalBridgeSnapshot {
  readonly survival: SurvivalHudDetail;
  readonly inventory: InventoryHudDetail;
}

export interface SurvivalBridgeController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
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

function safeAbsS(pos: RingPos, circumferenceM: number): number {
  const raw = absS(pos);
  if (Number.isFinite(raw)) return raw;
  const tiles = circumferenceM / TILE_BASE_M;
  if (!(tiles > 0) || !Number.isFinite(tiles)) return 0;
  const wrapped = floorMod(
    floorMod(pos.ts0, tiles) * TILE_BASE_M + floorMod(pos.s, circumferenceM),
    circumferenceM,
  );
  return Number.isFinite(wrapped) ? wrapped : 0;
}

/** Guards `KeyB` against editable controls, modifiers, open modals, and Clean View. */
export function shouldIgnoreSurvivalHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || typeof e !== 'object') return true;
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
  if (doc?.documentElement?.classList?.contains?.('aw-clean')) return true;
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

function loadPackFromStorage(specKey: string, pack: InventoryPack): void {
  try {
    const raw = globalThis.localStorage?.getItem(`${STORAGE_PREFIX}${specKey}`);
    if (!raw) {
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

function savePackToStorage(specKey: string, pack: Readonly<InventoryPack>): void {
  try {
    globalThis.localStorage?.setItem(
      `${STORAGE_PREFIX}${specKey}`,
      JSON.stringify(exportInventorySnapshot(pack)),
    );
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

  let curSpec = app.spec;
  let curKey = safeRingKey(curSpec);
  let shelterPos: RingPos | null = null;
  let prevPos: RingPos | null = null;
  let craftPressurized = false;
  let lastClockS: number | null = null;

  const audioBridge =
    opts.audio !== undefined
      ? opts.audio
      : createSurvivalAudioBridge({ spec: curSpec, doc, win, ...opts.audioOptions });

  const resetForRing = (spec: RingSpec | undefined): void => {
    curSpec = spec;
    curKey = safeRingKey(spec);
    const base = createSurvivalState(true);
    Object.assign(survival, base);
    Object.assign(survival.hazards, base.hazards);
    survival.sheltered = true;
    survival.hazards.sheltered = true;
    pack = createInventoryPack();
    if (spec) loadPackFromStorage(curKey, pack);
    const curView = app.readCurrentView?.();
    shelterPos =
      curView && isFinitePos(curView.pos) ? { ...curView.pos } : { ts0: 0, s: 0, u: 0, h: 0 };
    prevPos = curView && isFinitePos(curView.pos) ? { ...curView.pos } : null;
    craftPressurized = false;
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
  };

  const snapshot = (): SurvivalBridgeSnapshot => {
    syncSurvivalHudDetail(survHud, survival, active, visible);
    return {
      survival: { ...survHud, hazards: { ...survival.hazards } },
      inventory: { ...invHud, slots: [...invHud.slots], recipes: [...invHud.recipes] },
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

      const alongM = safeAbsS(pos, spec.circumferenceM);
      safeCall(() => {
        lightAtInto(spec, alongM, pos.u, nowTimeS, lightScratch);
      });

      let sheltered = false;
      if (shelterPos) {
        const ds = deltaPosS(pos, shelterPos, spec.circumferenceM);
        const du = pos.u - shelterPos.u;
        const shelterDist = Math.hypot(ds, du);
        sheltered = Number.isFinite(shelterDist) && shelterDist <= SHELTER_RADIUS_M;
      }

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
        const moveDs = deltaPosS(pos, prevPos, spec.circumferenceM);
        const moveDu = pos.u - prevPos.u;
        const distM = Math.hypot(moveDs, moveDu);
        if (Number.isFinite(distM)) {
          speedMps = distM / dtS;
        }
      }
      prevPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
      const exerting = speedMps > 5.5 || inWater;
      const exertionNorm = Math.min(1, Math.max(0, (speedMps - 2) / 14 + (inWater ? 0.35 : 0)));

      envScratch.altitudeM = pos.h;
      envScratch.airDensity = airDensityApprox(spec, pos.h);
      envScratch.sunVisible = lightScratch.sunVisible;
      envScratch.inWater = inWater;
      envScratch.inFreshwater = inFresh;
      envScratch.sheltered = sheltered;
      envScratch.pressurized = craftPressurized;
      envScratch.windMps = Math.max(0, pos.h * 0.01);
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
    const detail = (ev as CustomEvent<SurvivalActionDetail>).detail;
    if (!detail) return;
    if (detail.action === 'drink') {
      const flaskIdx = pack.slots.findIndex(
        (s) => s.itemId === 'freshwater-flask' || s.itemId === 'filter-canteen',
      );
      if (flaskIdx >= 0) {
        const res = consumePackItem(pack, flaskIdx, true);
        if (res.consumed) applyConsumable(res.hydrationGain, res.nutritionGain, res.warmthGain);
      } else {
        applyConsumable(survival.sheltered ? 35 : 20, 0, 0);
      }
    } else if (detail.action === 'eat') {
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
    } else if (detail.action === 'rest-warm') {
      if (survival.sheltered) {
        survival.warmth = Math.min(100, survival.warmth + 35);
        survival.health = Math.min(100, survival.health + 10);
        survival.hazards.chilled = survival.warmth <= DEFAULT_SURVIVAL_TUNING.warningThreshold;
        survival.alert = computeAlertLevel(survival, DEFAULT_SURVIVAL_TUNING);
        audioBridge?.triggerActionCue('shelter-warmth');
      }
    } else if (detail.action === 'respawn') {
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
    }
    if (curSpec) savePackToStorage(curKey, pack);
    emitHud();
  };

  const onInventoryAction = (ev: Event): void => {
    if (stopped || !active) return;
    const detail = (ev as CustomEvent<InventoryActionDetail>).detail;
    if (!detail) return;
    if (detail.action === 'craft' && detail.recipeId) {
      craftPackRecipe(pack, detail.recipeId, survival.sheltered, true);
    } else if (detail.action === 'consume' && typeof detail.slotIndex === 'number') {
      const res = consumePackItem(pack, detail.slotIndex, true);
      if (res.consumed) applyConsumable(res.hydrationGain, res.nutritionGain, res.warmthGain);
    } else if (detail.action === 'drop-slot' && typeof detail.slotIndex === 'number') {
      dropPackSlot(pack, detail.slotIndex, detail.quantity ?? 1);
    } else if (detail.action === 'clear-overflow') {
      let steps = 0;
      while (pack.weightKg > pack.maxWeightKg && pack.slots.length > 0 && steps++ < 4096) {
        if (!dropPackSlot(pack, pack.slots.length - 1, 1)) break;
      }
    }
    if (curSpec) savePackToStorage(curKey, pack);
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

  doc?.addEventListener(SURVIVAL_READY_EVENT, onReady);
  doc?.addEventListener(INVENTORY_READY_EVENT, onReady);
  doc?.addEventListener(SURVIVAL_ACTION_EVENT, onSurvivalAction);
  doc?.addEventListener(INVENTORY_ACTION_EVENT, onInventoryAction);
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
    if (stopped || !active || !msg || typeof msg !== 'object') return;
    if (msg.type === 'craft' && msg.telemetry && typeof msg.telemetry === 'object') {
      const nextPress = msg.telemetry.mounted === true && msg.telemetry.tier === 'ship';
      if (nextPress !== craftPressurized) {
        craftPressurized = nextPress;
        survival.pressurized = nextPress;
        audioBridge?.sync({
          airDensity: survival.airDensity,
          pressurized: craftPressurized,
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
    if (curSpec) savePackToStorage(curKey, pack);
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
      safeCall(() => doc?.removeEventListener(SURVIVAL_READY_EVENT, onReady));
      safeCall(() => doc?.removeEventListener(INVENTORY_READY_EVENT, onReady));
      safeCall(() => doc?.removeEventListener(SURVIVAL_ACTION_EVENT, onSurvivalAction));
      safeCall(() => doc?.removeEventListener(INVENTORY_ACTION_EVENT, onInventoryAction));
      safeCall(() => win?.removeEventListener('keydown', onKeyDown as EventListener));
      if (curSpec) savePackToStorage(curKey, pack);
      emitHud();
      safeCall(() => obs.event('survival.stop', {}));
    },
  };
}

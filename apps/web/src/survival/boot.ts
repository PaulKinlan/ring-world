// Lazy-loaded `?flags=survival` M5 Survival & Inventory HUD bridge
// (`docs/tasks/web-survival-flag.md`, `#1379`, `27-survival.md`).
// Keeps Explore mode (`?flags=survival` off) at zero runtime cost and zero bundle overhead.
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  computeMirrorAlertLevel,
  consumeMirrorSlot,
  craftMirrorRecipe,
  createInventoryMirrorPack,
  createSurvivalMirrorState,
  dropMirrorSlot,
  INVENTORY_ACTION_EVENT,
  INVENTORY_HUD_EVENT,
  INVENTORY_READY_EVENT,
  type InventoryActionDetail,
  type InventoryHudDetail,
  type InventoryRecipeStatus,
  type MirrorInventoryState,
  SURVIVAL_ACTION_EVENT,
  SURVIVAL_HUD_EVENT,
  SURVIVAL_READY_EVENT,
  type SurvivalActionDetail,
  type SurvivalHudDetail,
  type SurvivalPollEnv,
  seedStarterInventoryMirror,
  stepSurvivalMirror,
  syncMirrorRecipeStatuses,
} from './mirror.ts';

/** Default HUD & survival poll cadence (2 Hz — calm pacing, < 0.1 ms/poll). */
export const SURVIVAL_POLL_MS = 500;
/** Collision-free hotkey toggling both survival vitals and pack HUDs without pausing sim. */
export const SURVIVAL_TOGGLE_KEY = 'KeyB';

const SHELTER_RADIUS_M = 14;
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

/** Guards `KeyB` against editable controls, modifiers, open modals, and Clean View. */
export function shouldIgnoreSurvivalHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return true;
  if (hasOpenModalDialog(doc)) return true;
  if (
    doc.documentElement?.classList?.contains('aw-clean') ||
    doc.querySelector?.('.aw-ui.aw-clean') !== null
  ) {
    return true;
  }
  return false;
}

function airDensityApprox(spec: RingSpec, hM: number): number {
  const base = Math.max(0, Math.min(1.5, spec.atmosphere.density));
  if (base <= 0) return 0;
  const scaleH = 8500 / Math.max(0.25, spec.gravityG);
  const alt = Math.max(0, hM);
  return Math.max(0, Math.min(1, base * Math.exp(-alt / scaleH)));
}

function loadPackFromStorage(specKey: string, pack: MirrorInventoryState): void {
  try {
    const raw = globalThis.localStorage?.getItem(`${STORAGE_PREFIX}${specKey}`);
    if (!raw) {
      seedStarterInventoryMirror(pack);
      return;
    }
    const parsed = JSON.parse(raw) as Partial<MirrorInventoryState>;
    if (!parsed || !Array.isArray(parsed.slots)) {
      seedStarterInventoryMirror(pack);
      return;
    }
    pack.slots.length = 0;
    for (const s of parsed.slots) {
      if (s && typeof s.itemId === 'string' && Number.isFinite(s.count) && s.count > 0) {
        pack.slots.push({
          itemId: s.itemId,
          label: typeof s.label === 'string' ? s.label : s.itemId,
          kind: s.kind ?? 'terrain',
          count: Math.trunc(s.count),
          maxStack: Number.isFinite(s.maxStack) ? Math.trunc(s.maxStack) : 16,
          unitWeightKg: Number.isFinite(s.unitWeightKg) ? s.unitWeightKg : 0.5,
          totalWeightKg: Number.isFinite(s.totalWeightKg) ? s.totalWeightKg : 0.5,
        });
      }
    }
    pack.weightKg = Number.isFinite(parsed.weightKg) ? (parsed.weightKg as number) : 0;
    pack.harvestedCount = Number.isFinite(parsed.harvestedCount)
      ? Math.trunc(parsed.harvestedCount as number)
      : 0;
    pack.craftedCount = Number.isFinite(parsed.craftedCount)
      ? Math.trunc(parsed.craftedCount as number)
      : 0;
    pack.salvagedCount = Number.isFinite(parsed.salvagedCount)
      ? Math.trunc(parsed.salvagedCount as number)
      : 0;
  } catch {
    seedStarterInventoryMirror(pack);
  }
}

function savePackToStorage(specKey: string, pack: Readonly<MirrorInventoryState>): void {
  try {
    globalThis.localStorage?.setItem(
      `${STORAGE_PREFIX}${specKey}`,
      JSON.stringify({
        slots: pack.slots,
        weightKg: pack.weightKg,
        harvestedCount: pack.harvestedCount,
        craftedCount: pack.craftedCount,
        salvagedCount: pack.salvagedCount,
      }),
    );
  } catch {
    // Ignore storage quota or private-mode restrictions cleanly.
  }
}

/** Attaches the lazy `?flags=survival` simulation & HUD bridge onto `app`. */
export function attachSurvivalBridge(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachSurvivalBridgeOptions = {},
): SurvivalBridgeController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const intervalMs = opts.intervalMs ?? SURVIVAL_POLL_MS;
  const waterLevelM = opts.waterLevelM ?? 0;

  let active = true;
  let visible = true;
  let stopped = false;

  const lightScratch = createLightSample();
  const recipeStatuses: InventoryRecipeStatus[] = [];
  const survival = createSurvivalMirrorState(true);
  let pack = createInventoryMirrorPack();

  let curSpec = app.spec;
  let curKey = curSpec ? ringKey(curSpec) : '';
  let shelterPos: RingPos | null = null;
  let lastClockS: number | null = null;

  const resetForRing = (spec: RingSpec | undefined): void => {
    curSpec = spec;
    curKey = spec ? ringKey(spec) : '';
    const base = createSurvivalMirrorState(true);
    Object.assign(survival, base);
    survival.hazards = { ...base.hazards };
    pack = createInventoryMirrorPack();
    if (spec) loadPackFromStorage(curKey, pack);
    const curView = app.readCurrentView?.();
    shelterPos =
      curView && isFinitePos(curView.pos) ? { ...curView.pos } : { ts0: 0, s: 0, u: 0, h: 0 };
    lastClockS = curView && Number.isFinite(curView.timeS) ? curView.timeS : 0;
  };

  resetForRing(curSpec);

  const invHud: InventoryHudDetail = {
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

  const envScratch: SurvivalPollEnv = {
    altitudeM: 0,
    airDensity: 1,
    sunVisible: 1,
    inWater: false,
    inFreshwater: false,
    sheltered: true,
    pressurized: false,
    windMps: 3,
    exerting: false,
  };

  const emitHud = (): void => {
    if (!doc) return;
    survival.active = active;
    survival.visible = visible;
    syncMirrorRecipeStatuses(pack, survival.sheltered, recipeStatuses);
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

    doc.dispatchEvent(new CustomEvent(SURVIVAL_HUD_EVENT, { detail: survival }));
    doc.dispatchEvent(new CustomEvent(INVENTORY_HUD_EVENT, { detail: invHud }));
  };

  const sampleNow = (): SurvivalBridgeSnapshot => {
    const spec = curSpec;
    if (spec && active && !stopped) {
      const view = app.readCurrentView?.();
      if (!view) {
        emitHud();
        return { survival, inventory: invHud };
      }
      const pos = view.pos;
      const nowTimeS = Number.isFinite(view.timeS) ? view.timeS : (lastClockS ?? 0);
      const dtS = lastClockS !== null ? Math.max(0, nowTimeS - lastClockS) : 0;
      lastClockS = nowTimeS;

      const sNorm =
        floorMod(pos.ts0 * TILE_BASE_M + pos.s, spec.circumferenceM) / spec.circumferenceM;
      lightAtInto(spec, sNorm, pos.u, nowTimeS, lightScratch);

      let sheltered = false;
      if (shelterPos && isFinitePos(pos)) {
        const ds = deltaPosS(pos, shelterPos, spec.circumferenceM);
        const du = pos.u - shelterPos.u;
        sheltered = ds * ds + du * du <= SHELTER_RADIUS_M * SHELTER_RADIUS_M;
      }

      const groundH = opts.getGroundHeightM ? opts.getGroundHeightM(spec, pos) : pos.h;
      const inWater = pos.h <= waterLevelM + 0.15;
      const inFresh = inWater && groundH > waterLevelM - 4;

      const env = envScratch as {
        altitudeM: number;
        airDensity: number;
        sunVisible: number;
        inWater: boolean;
        inFreshwater: boolean;
        sheltered: boolean;
        pressurized: boolean;
        windMps: number;
        exerting: boolean;
      };
      env.altitudeM = pos.h;
      env.airDensity = airDensityApprox(spec, pos.h);
      env.sunVisible = lightScratch.sunVisible;
      env.inWater = inWater;
      env.inFreshwater = inFresh;
      env.sheltered = sheltered;
      env.pressurized = false;
      env.windMps = Math.max(0, pos.h * 0.01);
      env.exerting = false;

      stepSurvivalMirror(survival, env, dtS);
    }
    emitHud();
    return { survival, inventory: invHud };
  };

  const applyConsumable = (dH: number, dN: number, dW: number): void => {
    survival.hydration = Math.min(100, survival.hydration + dH);
    survival.nutrition = Math.min(100, survival.nutrition + dN);
    survival.warmth = Math.min(100, survival.warmth + dW);
    survival.hazards.dehydrated = survival.hydration < 30;
    survival.hazards.hungry = survival.nutrition < 25;
    survival.hazards.chilled = survival.warmth < 30;
    survival.alert = computeMirrorAlertLevel(survival);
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
        const res = consumeMirrorSlot(pack, flaskIdx);
        if (res) applyConsumable(res.hydration, res.nutrition, res.warmth);
      } else {
        applyConsumable(survival.sheltered ? 35 : 20, 0, 0);
      }
    } else if (detail.action === 'eat') {
      const foodIdx = pack.slots.findIndex(
        (s) =>
          s.itemId === 'trail-ration' || s.itemId === 'native-fruit' || s.itemId === 'moss-kelp',
      );
      if (foodIdx >= 0) {
        const res = consumeMirrorSlot(pack, foodIdx);
        if (res) applyConsumable(res.hydration, res.nutrition, res.warmth);
      } else if (survival.sheltered) {
        applyConsumable(5, 30, 0);
      }
    } else if (detail.action === 'rest-warm') {
      if (survival.sheltered) {
        survival.warmth = Math.min(100, survival.warmth + 35);
        survival.health = Math.min(100, survival.health + 10);
        survival.hazards.chilled = survival.warmth < 30;
        survival.alert = computeMirrorAlertLevel(survival);
      }
    } else if (detail.action === 'respawn') {
      survival.hydration = 70;
      survival.nutrition = 70;
      survival.warmth = 80;
      survival.air = 100;
      survival.health = 85;
      survival.needsRespawn = false;
      survival.respawnCount += 1;
      survival.sheltered = true;
      survival.hazards.incapacitated = false;
      survival.alert = computeMirrorAlertLevel(survival);
    }
    if (curSpec) savePackToStorage(curKey, pack);
    emitHud();
  };

  const onInventoryAction = (ev: Event): void => {
    if (stopped || !active) return;
    const detail = (ev as CustomEvent<InventoryActionDetail>).detail;
    if (!detail) return;
    if (detail.action === 'craft' && detail.recipeId) {
      craftMirrorRecipe(pack, detail.recipeId, survival.sheltered);
    } else if (detail.action === 'consume' && typeof detail.slotIndex === 'number') {
      const res = consumeMirrorSlot(pack, detail.slotIndex);
      if (res) applyConsumable(res.hydration, res.nutrition, res.warmth);
    } else if (detail.action === 'drop-slot' && typeof detail.slotIndex === 'number') {
      dropMirrorSlot(pack, detail.slotIndex, detail.quantity ?? 1);
    } else if (detail.action === 'clear-overflow') {
      while (pack.weightKg > pack.maxWeightKg && pack.slots.length > 0) {
        dropMirrorSlot(pack, pack.slots.length - 1, 1);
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

  const unsubRing = app.onRingChange?.((next) => {
    if (stopped) return;
    if (curSpec) savePackToStorage(curKey, pack);
    resetForRing(next.spec);
    emitHud();
  });

  const timer =
    intervalMs > 0
      ? globalThis.setInterval(() => {
          if (!stopped) sampleNow();
        }, intervalMs)
      : undefined;

  emitHud();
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
    getSnapshot() {
      return { survival, inventory: invHud };
    },
    stop() {
      if (stopped) return;
      stopped = true;
      active = false;
      visible = false;
      if (timer !== undefined) globalThis.clearInterval(timer);
      unsubRing?.();
      doc?.removeEventListener(SURVIVAL_READY_EVENT, onReady);
      doc?.removeEventListener(INVENTORY_READY_EVENT, onReady);
      doc?.removeEventListener(SURVIVAL_ACTION_EVENT, onSurvivalAction);
      doc?.removeEventListener(INVENTORY_ACTION_EVENT, onInventoryAction);
      win?.removeEventListener('keydown', onKeyDown as EventListener);
      if (curSpec) savePackToStorage(curKey, pack);
      emitHud();
      obs.event('survival.stop', {});
    },
  };
}

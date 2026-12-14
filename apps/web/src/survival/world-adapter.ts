// Authoritative browser-side adapter over `@arcward/sim` (`survival`, `survival-camps`,
// `survival-death`, `survival-ladder`) and `@arcward/worldgen` (`survival-profile`, `edibility`).
import type { RingPos, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import {
  createCampBonusSample,
  createWorld,
  DEFAULT_CAMP_RADIUS_M,
  evaluateCampBonusInto,
  getSurvivalState,
  grantArrivalKit,
  type InventoryRecipeStatus,
  listCamps,
  recordBuildingEnclosure,
  setArrivalPoint,
  setDeathArrivalPoint,
  setDeathItemCatalog,
  setDeathOwner,
  setInventoryEnabled,
  setInventorySheltered,
  setRing,
  setSurvivalEnabled,
  setSurvivalItemCatalog,
  setSurvivalStartTime,
  setTime,
  type World,
  wakePointOf,
} from '@arcward/sim';
import { createEdibleHits, type SurvivalProfile } from '@arcward/worldgen';
import { isSharedWorldPath } from '../shared-world/pathname.ts';
import {
  clearOverflowAction,
  consumeSlotAction,
  craftRecipeAction,
  drinkHereAction,
  dropSlotAction,
  eatNearestAction,
  fetchDroppedPackAction,
  forageNearestAction,
  gatherMaterialAction,
  makeCampAction,
  repairStationAction,
  restAtCampAction,
  type SurvivalActionContext,
  salvageRuinAction,
  storeSlotAction,
  syncSurvivalCues,
  takeCampItemAction,
  wakeNowAction,
} from './actions.ts';
import { ensureSurvivalContentCatalog, SURVIVAL_CONTENT_CATALOG } from './content-catalog.ts';
import type {
  BuildingEnclosureDetail,
  CraftEnvelopeDetail,
  EcologySeasonDetail,
} from './events.ts';
import {
  isFinitePos,
  safeDeltaS,
  safeRingKey,
  safeSurvivalProfileOf,
  toSurvivalFootPos,
} from './helpers.ts';
import {
  formatInventoryHudDetail,
  formatSurvivalHudDetail,
  readAdapterSnapshot,
  restoreWorldFromSave,
  type SurvivalAdapterSnapshot,
  saveWorldSnapshot,
  stepSurvivalTick,
} from './hud-payload.ts';
import {
  buildSurvivalScopeKey,
  loadSurvivalSave,
  resolveSurvivalPlayerId,
  type SurvivalStorageLike,
} from './save-store.ts';
import type { SurvivalSurfaceSampler } from './surface-sampler.ts';
import type { SurvivalActionOutcome, SurvivalAppLike, SurvivalPlayMode } from './types.ts';

const DEFAULT_FALLBACK_POS: RingPos = { ts0: 0, s: 0, u: 0, h: 12 };

interface SurvivalAdapterOptions {
  readonly storage: SurvivalStorageLike | null;
  readonly nowMs: () => number;
  readonly pathname: string;
  readonly playerId: string;
  readonly defaultNewRingMode: SurvivalPlayMode;
  readonly getGroundHeightM?: (spec: RingSpec, pos: RingPos) => number;
  readonly sampleSurface?: SurvivalSurfaceSampler;
  readonly waterLevelM: number;
  readonly hasExplicitWaterLevel?: boolean;
}

export class SurvivalWorldAdapter {
  private readonly world: World;
  private readonly playerId: string;
  private readonly storage: SurvivalStorageLike | null;
  private readonly nowMs: () => number;
  private readonly getGroundHeightM?: (spec: RingSpec, pos: RingPos) => number;
  private readonly sampleSurface?: SurvivalSurfaceSampler;
  private readonly waterLevelM: number;
  private readonly hasExplicitWaterLevel: boolean;
  private pathname: string;
  private curSpec: RingSpec | undefined;
  private curRingKey = '';
  private scopeKey = '';
  private shared = false;
  private activeMode: SurvivalPlayMode = 'survival';
  private pendingMode: SurvivalPlayMode | null = null;
  private curProfile: SurvivalProfile | null = null;
  private arrivalPos: RingPos = { ...DEFAULT_FALLBACK_POS };
  private prevPos: RingPos | null = null;
  private lastClockS: number | null = null;
  private elapsedPlayS = 0;
  private lastSaveAtMs = 0;
  private tabHidden = false;
  private craftPressurized = false;
  private precipCooling = 0;
  private windMps = 0;
  private buildingState: BuildingEnclosureDetail | null = null;
  private ecologyState: EcologySeasonDetail | null = null;
  private craftEnvelope: CraftEnvelopeDetail | null = null;
  private repairedStations = new Set<string>();
  private lastWakeLabel = 'Arrival point';
  private lastSunVisible = 1;
  private lastExertionNorm = 0;
  private gatherCursor = 0;
  private readonly recipeStatuses: InventoryRecipeStatus[] = [];
  private readonly campBonus = createCampBonusSample();
  private readonly edibleHits = createEdibleHits(8);
  private readonly stepInputs = {
    altitudeM: 0,
    exerting: false,
    inWater: false,
    inFreshwater: false,
    sheltered: false,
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

  constructor(opts: SurvivalAdapterOptions) {
    ensureSurvivalContentCatalog();
    this.world = createWorld(['survival', 'inventory']);
    this.playerId = resolveSurvivalPlayerId(opts.playerId);
    this.storage = opts.storage;
    this.nowMs = opts.nowMs;
    this.pathname = opts.pathname || '/';
    this.shared = isSharedWorldPath(this.pathname);
    this.getGroundHeightM = opts.getGroundHeightM;
    this.sampleSurface = opts.sampleSurface;
    this.waterLevelM = Number.isFinite(opts.waterLevelM) ? opts.waterLevelM : 0;
    this.hasExplicitWaterLevel = opts.hasExplicitWaterLevel === true;
    this.activeMode = opts.defaultNewRingMode;
    setDeathOwner(this.world, this.playerId);
    setSurvivalItemCatalog(this.world, SURVIVAL_CONTENT_CATALOG);
    setDeathItemCatalog(this.world, SURVIVAL_CONTENT_CATALOG);
  }

  getWorld = () => this.world;

  setPathname(pathname: string): void {
    this.pathname = pathname || '/';
    this.shared = isSharedWorldPath(this.pathname);
  }

  setTabHidden(hidden: boolean, curTimeS?: number): void {
    if (this.tabHidden === hidden) return;
    this.tabHidden = hidden;
    if (hidden) this.saveNow();
    else
      this.lastClockS = typeof curTimeS === 'number' && Number.isFinite(curTimeS) ? curTimeS : null;
  }

  resetForRing(
    spec: RingSpec | undefined,
    spawnPos: RingPos | null | undefined,
    look: readonly [number, number] = [0, 0],
    timeS = 0,
    preferredMode: SurvivalPlayMode = 'survival',
  ): void {
    this.curSpec = spec;
    this.curRingKey = safeRingKey(ringKey, spec);
    this.scopeKey = buildSurvivalScopeKey(
      this.curRingKey || 'default',
      this.pathname,
      this.playerId,
    );
    this.curProfile = safeSurvivalProfileOf(spec);
    const safePos: RingPos = isFinitePos(spawnPos) ? { ...spawnPos } : { ...DEFAULT_FALLBACK_POS };
    const safeLook: [number, number] = [
      Number.isFinite(look[0]) ? look[0] : 0,
      Number.isFinite(look[1]) ? look[1] : 0,
    ];
    if (spec) setRing(this.world, spec, safePos, safeLook);
    else {
      this.world.ring = null;
      this.world.view.pos = { ...safePos };
      this.world.view.yaw = safeLook[0];
      this.world.view.pitch = safeLook[1];
    }
    setTime(this.world.clock, Number.isFinite(timeS) ? timeS : 0);

    this.craftPressurized = false;
    this.precipCooling = 0;
    this.windMps = 0;
    this.buildingState = null;
    this.ecologyState = null;
    this.craftEnvelope = null;
    this.repairedStations.clear();
    this.prevPos = { ...safePos };
    this.lastClockS = Number.isFinite(timeS) ? timeS : 0;

    setSurvivalEnabled(this.world, true);
    setInventoryEnabled(this.world, true);
    setDeathOwner(this.world, this.playerId);
    setSurvivalItemCatalog(this.world, SURVIVAL_CONTENT_CATALOG);
    setDeathItemCatalog(this.world, SURVIVAL_CONTENT_CATALOG);

    const footArrivalPos = toSurvivalFootPos(safePos);
    const saved = spec ? loadSurvivalSave(this.scopeKey, this.storage) : null;
    if (saved) {
      const rest = restoreWorldFromSave(
        this.world,
        saved,
        footArrivalPos,
        timeS,
        this.repairedStations,
      );
      this.arrivalPos = rest.arrivalPos;
      this.activeMode = rest.activeMode;
      this.pendingMode = rest.pendingMode;
      this.elapsedPlayS = rest.elapsedPlayS;
    } else {
      this.activeMode = preferredMode;
      this.pendingMode = null;
      this.elapsedPlayS = 0;
      this.arrivalPos = footArrivalPos;
      setArrivalPoint(this.world, this.arrivalPos);
      setDeathArrivalPoint(this.world, this.arrivalPos);
      setSurvivalStartTime(this.world, Number.isFinite(timeS) ? timeS : 0);
      grantArrivalKit(this.world);
      if (this.activeMode !== 'survival') {
        setSurvivalEnabled(this.world, false);
        setInventoryEnabled(this.world, false);
      }
    }
    syncSurvivalCues(getSurvivalState(this.world));
    this.updateWakeLabel();
    this.saveNow();
  }

  private updateWakeLabel(): void {
    const camps = listCamps(this.world);
    if (camps.length === 0) {
      this.lastWakeLabel = 'Arrival point';
      return;
    }
    const wakePos = wakePointOf(this.world, this.arrivalPos);
    const circ = this.curSpec?.circumferenceM ?? 0;
    let best = camps[camps.length - 1];
    let bestDist = Infinity;
    for (const c of camps) {
      const ds = circ > 0 ? safeDeltaS(wakePos, c.pos, circ) : 0;
      const d = Math.hypot(ds, wakePos.u - c.pos.u);
      if (d < bestDist) {
        bestDist = d;
        best = c;
      }
    }
    this.lastWakeLabel = best ? `Camp (${best.id})` : 'Last Camp';
  }

  private nearArrivalPoint(pos: Readonly<RingPos>): boolean {
    if (!this.curSpec || !isFinitePos(this.arrivalPos)) return true;
    const ds = safeDeltaS(pos, this.arrivalPos, this.curSpec.circumferenceM);
    return Math.hypot(ds, pos.u - this.arrivalPos.u) <= DEFAULT_CAMP_RADIUS_M;
  }

  private applyPendingModeIfSafe(pos: Readonly<RingPos>, insideCamp: boolean): boolean {
    if (!this.pendingMode || (!insideCamp && !this.nearArrivalPoint(pos))) return false;
    const next = this.pendingMode;
    this.pendingMode = null;
    this.activeMode = next;
    setSurvivalEnabled(this.world, next === 'survival');
    setInventoryEnabled(this.world, next === 'survival');
    if (next === 'survival' && listCamps(this.world).length === 0) grantArrivalKit(this.world);
    this.saveNow();
    return true;
  }

  requestModeSwitch(mode: SurvivalPlayMode): SurvivalActionOutcome {
    const pos = this.world.view.pos;
    evaluateCampBonusInto(this.world, pos, this.campBonus);
    if (!this.shared || this.campBonus.inside || this.nearArrivalPoint(pos)) {
      this.pendingMode = null;
      this.activeMode = mode;
      setSurvivalEnabled(this.world, mode === 'survival');
      setInventoryEnabled(this.world, mode === 'survival');
      if (mode === 'survival') grantArrivalKit(this.world);
      this.saveNow();
      return {
        ok: true,
        kind: 'mode-switch',
        message:
          mode === 'survival' ? 'Survival mode active.' : 'Explore mode active (vitals paused).',
      };
    }
    this.pendingMode = mode;
    this.saveNow();
    return {
      ok: true,
      kind: 'mode-switch-pending',
      message: `${mode === 'survival' ? 'Survival' : 'Explore'} will start at your next camp or arrival.`,
    };
  }

  syncView(app: SurvivalAppLike): { pos: RingPos; timeS: number } {
    const view = app.readCurrentView?.();
    const pos: RingPos =
      view && isFinitePos(view.pos) ? { ...view.pos } : { ...this.world.view.pos };
    if (view && Array.isArray(view.look)) {
      this.world.view.yaw = Number.isFinite(view.look[0]) ? view.look[0] : this.world.view.yaw;
      this.world.view.pitch = Number.isFinite(view.look[1]) ? view.look[1] : this.world.view.pitch;
    }
    this.world.view.pos = { ...pos };
    const timeS = view && Number.isFinite(view.timeS) ? view.timeS : (this.lastClockS ?? 0);
    setTime(this.world.clock, timeS);
    return { pos, timeS };
  }

  step(app: SurvivalAppLike): { blackedOutNow: boolean; snapshot: SurvivalAdapterSnapshot } {
    const spec = this.curSpec;
    const { pos, timeS } = this.syncView(app);
    let dtS = 0;
    if (!this.tabHidden && this.activeMode === 'survival') {
      dtS = this.lastClockS !== null ? Math.max(0, Math.min(120, timeS - this.lastClockS)) : 0;
      this.elapsedPlayS += dtS;
    }
    this.lastClockS = timeS;

    evaluateCampBonusInto(this.world, pos, this.campBonus);
    this.applyPendingModeIfSafe(pos, this.campBonus.inside);
    let blackedOutNow = false;

    if (spec && this.activeMode === 'survival' && isFinitePos(pos)) {
      const tickRes = stepSurvivalTick({
        world: this.world,
        spec,
        profile: this.curProfile,
        pos,
        prevPos: this.prevPos,
        timeS,
        dtS,
        playerId: this.playerId,
        waterLevelM: this.waterLevelM,
        hasExplicitWaterLevel: this.hasExplicitWaterLevel,
        insideCamp: this.campBonus.inside,
        craftPressurized: this.craftPressurized,
        precipCooling: this.precipCooling,
        windMps: this.windMps,
        buildingState: this.buildingState,
        ecologyState: this.ecologyState,
        craftEnvelope: this.craftEnvelope,
        getGroundHeightM: this.getGroundHeightM,
        sampleSurface: this.sampleSurface,
        stepInputs: this.stepInputs,
      });
      this.prevPos = { ...pos };
      this.lastSunVisible = tickRes.sunVisible;
      this.lastExertionNorm = tickRes.exertionNorm;
      blackedOutNow = tickRes.blackedOutNow;
    } else if (spec) {
      setSurvivalEnabled(this.world, false);
      setInventorySheltered(this.world, false);
    }

    this.updateWakeLabel();
    const now = this.nowMs();
    if (now - this.lastSaveAtMs >= 4_000) {
      this.saveNow();
      this.lastSaveAtMs = now;
    }
    return { blackedOutNow, snapshot: this.getSnapshot() };
  }

  getSnapshot = (): SurvivalAdapterSnapshot =>
    readAdapterSnapshot({
      world: this.world,
      spec: this.curSpec,
      ringKey: this.curRingKey,
      scopeKey: this.scopeKey,
      activeMode: this.activeMode,
      pendingMode: this.pendingMode,
      shared: this.shared,
      profile: this.curProfile,
      wakeLabel: this.lastWakeLabel,
      sunVisible: this.lastSunVisible,
      exertionNorm: this.lastExertionNorm,
      recipeStatuses: this.recipeStatuses,
      campBonus: this.campBonus,
      edibleHits: this.edibleHits,
    });

  private actionCtx(): SurvivalActionContext {
    return {
      world: this.world,
      playerId: this.playerId,
      spec: this.curSpec,
      activeMode: this.activeMode,
      elapsedPlayS: this.elapsedPlayS,
      arrivalPos: this.arrivalPos,
      waterSafety: this.getSnapshot().waterSafety,
      buildingState: this.buildingState,
      edibleHits: this.edibleHits,
      repairedStations: this.repairedStations,
      nextGatherIndex: () => this.gatherCursor++,
      onCampMade: (pos) => void this.applyPendingModeIfSafe(pos, true),
      onWoken: (dest) => {
        this.prevPos = { ...dest };
        this.applyPendingModeIfSafe(dest, true);
        this.updateWakeLabel();
        return this.lastWakeLabel;
      },
      syncAndSave: () => {
        this.updateWakeLabel();
        this.saveNow();
      },
    };
  }

  makeCamp = (opts?: { builtHearth?: boolean }) => makeCampAction(this.actionCtx(), opts);
  wakeNow = (app: SurvivalAppLike) => wakeNowAction(this.actionCtx(), app);
  fetchDroppedPack = () => fetchDroppedPackAction(this.actionCtx());
  forageNearest = () => forageNearestAction(this.actionCtx());
  eatNearest = () => eatNearestAction(this.actionCtx());
  drinkHere = () => drinkHereAction(this.actionCtx());
  gatherMaterial = () => gatherMaterialAction(this.actionCtx());
  salvageRuin = () => salvageRuinAction(this.actionCtx());
  repairStation = (explicitId?: string) => repairStationAction(this.actionCtx(), explicitId);
  craftRecipe = (recipeId: string) => craftRecipeAction(this.actionCtx(), recipeId);
  consumeSlot = (slotIndex: number) => consumeSlotAction(this.actionCtx(), slotIndex);
  dropSlot = (slotIndex: number, quantity = 1) =>
    dropSlotAction(this.actionCtx(), slotIndex, quantity);
  clearOverflow = () => clearOverflowAction(this.actionCtx());
  restAtCamp = () => restAtCampAction(this.actionCtx());
  storeSlotInCamp = (slotIndex: number, count = 1) =>
    storeSlotAction(this.actionCtx(), slotIndex, count);
  takeItemFromCamp = (itemId: string, count = 1) =>
    takeCampItemAction(this.actionCtx(), itemId, count);

  applyBuildingEnclosure(detail: BuildingEnclosureDetail): void {
    this.buildingState = detail.active ? detail : null;
    recordBuildingEnclosure(
      this.world,
      detail.active ? detail : { active: false, sheltered: false },
    );
    const surv = getSurvivalState(this.world);
    evaluateCampBonusInto(this.world, this.world.view.pos, this.campBonus);
    surv.sheltered = this.campBonus.inside || this.buildingState?.sheltered === true;
    surv.hazards.sheltered = surv.sheltered;
  }

  applyEcology = (detail: EcologySeasonDetail) => {
    this.ecologyState = detail;
  };

  applyCraftTelemetry(mounted: boolean, tier: string): void {
    this.craftPressurized = mounted && tier === 'ship';
    getSurvivalState(this.world).pressurized =
      this.craftPressurized || this.craftEnvelope?.shielded === true;
  }

  applyCraftEnvelope(detail: CraftEnvelopeDetail): void {
    this.craftEnvelope = detail;
    getSurvivalState(this.world).pressurized = this.craftPressurized || detail.shielded;
  }

  applyWeather(precipCooling: number | null, windMps: number | null): void {
    if (precipCooling !== null) this.precipCooling = Math.max(0, Math.min(1, precipCooling));
    if (windMps !== null) this.windMps = Math.max(0, Math.min(60, windMps));
  }

  saveNow = () =>
    saveWorldSnapshot({
      world: this.world,
      scopeKey: this.scopeKey,
      ringKey: this.curRingKey,
      shared: this.shared,
      playerId: this.playerId,
      activeMode: this.activeMode,
      pendingMode: this.pendingMode,
      nowMs: this.nowMs(),
      elapsedPlayS: this.elapsedPlayS,
      arrivalPos: this.arrivalPos,
      repairedStations: this.repairedStations,
      storage: this.storage,
    });

  buildSurvivalHudDetail = (visible: boolean, screenCues: boolean, reducedMotion: boolean) =>
    formatSurvivalHudDetail(this.world, visible, screenCues, reducedMotion, this.lastWakeLabel);

  buildInventoryHudDetail = (visible: boolean) =>
    formatInventoryHudDetail(this.world, visible, this.recipeStatuses);
}

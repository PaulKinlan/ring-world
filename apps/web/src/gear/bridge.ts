// Bridge between App lifecycle, `@arcward/sim` gear progression, storage, and `ui-gear`.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  activateShelterBeacon,
  createWorld,
  deployShelterBeacon,
  exportGearSnapshot,
  GEAR_ACTION_EVENT,
  GEAR_FLAG,
  GEAR_HUD_EVENT,
  GEAR_READY_EVENT,
  type GearActionDetail,
  type GearHudDetail,
  type GearOperationResult,
  type GearSnapshot,
  getGearHudDetail,
  getInventoryPack,
  grantPackItem,
  importGearSnapshot,
  repairArtificialLightRelay,
  repairTransitRelayWithGear,
  selectSurveyLens,
  setEquippedSuitGear,
  setGearEnabled,
  setRing,
  unlockAndEquipSuitGear,
  unlockSurveyLens,
  type World,
} from '@arcward/sim';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { createBrowserGearStorage, type GearStorageBackend, gearRingKey } from './storage.ts';

const STARTER_MATERIALS: readonly [string, number][] = [
  ['builder-alloy', 3],
  ['resonator-shard', 4],
  ['conduit-cell', 6],
  ['rope-coil', 1],
  ['insulated-wrap', 2],
  ['shelter-beacon', 4],
  ['transit-relay-kit', 2],
];

const FALLBACK_RING: RingSpec = {
  ringClass: 'standard',
  seed: 1n,
  radiusM: 1_500_000,
  widthM: 2_000,
  circumferenceM: 2 * Math.PI * 1_500_000,
  gravityMps2: 9.81,
  periodS: 86_400,
  rimWallHeightM: 4_000,
  bandCount: 1,
  bandThicknessM: 20,
  starClass: 'G2',
  starLuminositySun: 1,
  condition: 1,
} as unknown as RingSpec;

function readPose(app: App): RingPos {
  const live = app.readLiveView?.();
  if (live) return live.pos;
  const current = app.readCurrentView?.();
  if (current) return current.pos;
  return { ts0: 0, s: 0, u: 0, h: 2 };
}

export interface GearBridgeOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: GearStorageBackend;
  readonly initialOpen?: boolean;
  readonly seedStarterKit?: boolean;
}

export interface GearBridgeController {
  readonly open: boolean;
  setOpen(open: boolean): void;
  toggle(): boolean;
  refresh(): GearHudDetail;
  handleAction(detail: GearActionDetail): GearOperationResult;
  getDetail(): GearHudDetail;
  getSnapshot(): GearSnapshot;
  stop(): void;
}

/** Guards `Shift+G` against unshifted gameplay keys, modifiers, text inputs, dialogs, and `.aw-clean`. */
export function shouldIgnoreGearHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== 'KeyG') return true;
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

function seedStarterPack(world: World): void {
  const pack = getInventoryPack(world);
  for (const [itemId, count] of STARTER_MATERIALS) {
    grantPackItem(pack, itemId, count, true);
  }
}

function emitHudEvent(doc: Pick<Document, 'dispatchEvent'>, detail: GearHudDetail): void {
  if (typeof CustomEvent === 'function') {
    doc.dispatchEvent(new CustomEvent<GearHudDetail>(GEAR_HUD_EVENT, { detail }));
  } else {
    doc.dispatchEvent({ type: GEAR_HUD_EVENT, detail } as unknown as Event);
  }
}

export function createGearBridge(app: App, opts: GearBridgeOptions = {}): GearBridgeController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const storage = opts.storage ?? createBrowserGearStorage();
  const seedStarter = opts.seedStarterKit ?? true;

  let activeSpec: RingSpec = app.spec ?? FALLBACK_RING;
  let ringKey = gearRingKey(activeSpec);
  const world = createWorld([GEAR_FLAG]);
  setRing(world, activeSpec, { ts0: 0, s: 0, u: 0, h: 2 }, [0, 0]);
  setGearEnabled(world, true);

  let stopped = false;
  let open = opts.initialOpen ?? false;

  function hydrateForRing(spec: RingSpec): void {
    ringKey = gearRingKey(spec);
    const saved = storage.read(ringKey);
    if (saved) {
      importGearSnapshot(world, saved);
    } else if (seedStarter) {
      seedStarterPack(world);
    }
  }

  hydrateForRing(activeSpec);

  if (storage.readAsync && !storage.read(ringKey)) {
    const requestedRing = ringKey;
    void storage.readAsync(requestedRing).then(
      (asyncSaved) => {
        if (stopped || requestedRing !== ringKey || !asyncSaved) return;
        importGearSnapshot(world, asyncSaved);
        refresh();
      },
      () => {
        // Ignore OPFS hydration errors cleanly.
      },
    );
  }

  function persistNow(): void {
    storage.write(ringKey, exportGearSnapshot(world));
  }

  function buildDetail(): GearHudDetail {
    return {
      ...getGearHudDetail(world),
      active: !stopped,
      visible: !stopped && open,
    };
  }

  function refresh(): GearHudDetail {
    const detail = buildDetail();
    if (doc) emitHudEvent(doc, detail);
    return detail;
  }

  function handleAction(actionDetail: GearActionDetail): GearOperationResult {
    if (stopped) return { ok: false, reason: 'inactive' };
    let res: GearOperationResult = { ok: false, reason: 'unknown-id' };

    switch (actionDetail.action) {
      case 'unlock-lens':
        if (actionDetail.lensId) res = unlockSurveyLens(world, actionDetail.lensId);
        break;
      case 'select-lens':
        if (actionDetail.lensId) res = selectSurveyLens(world, actionDetail.lensId);
        break;
      case 'unlock-suit':
        if (actionDetail.suitTier) res = unlockAndEquipSuitGear(world, actionDetail.suitTier);
        break;
      case 'equip-suit':
        if (actionDetail.suitTier) res = setEquippedSuitGear(world, actionDetail.suitTier);
        break;
      case 'deploy-beacon':
        res = deployShelterBeacon(world, { pos: readPose(app), label: actionDetail.label });
        break;
      case 'activate-beacon':
        if (actionDetail.beaconId) res = activateShelterBeacon(world, actionDetail.beaconId);
        break;
      case 'repair-station':
        if (actionDetail.fromStationId && actionDetail.toStationId) {
          res = repairTransitRelayWithGear(
            world,
            actionDetail.fromStationId,
            actionDetail.toStationId,
          );
        }
        break;
      case 'repair-light-relay':
        if (typeof actionDetail.lightRelayIndex === 'number') {
          res = repairArtificialLightRelay(world, actionDetail.lightRelayIndex);
        }
        break;
    }

    obs.event('web.gear.action', { action: actionDetail.action, ok: res.ok, reason: res.reason });
    if (res.ok) {
      persistNow();
      refresh();
    }
    return res;
  }

  const onReady = (): void => {
    if (!stopped) refresh();
  };

  const onAction = (ev: Event): void => {
    if (stopped) return;
    const custom = ev as CustomEvent<GearActionDetail>;
    if (!custom.detail || typeof custom.detail.action !== 'string') return;
    handleAction(custom.detail);
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc || shouldIgnoreGearHotkey(ev, doc)) return;
    ev.preventDefault();
    open = !open;
    refresh();
  };

  doc?.addEventListener(GEAR_READY_EVENT, onReady as EventListener);
  doc?.addEventListener(GEAR_ACTION_EVENT, onAction as EventListener);
  win?.addEventListener('keydown', onKeyDown as EventListener);

  const offRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    persistNow();
    activeSpec = next.spec;
    setRing(world, next.spec, next.spawn, next.look);
    setGearEnabled(world, true);
    hydrateForRing(next.spec);
    refresh();
  });

  refresh();

  return {
    get open() {
      return open;
    },
    setOpen(next: boolean) {
      if (stopped) return;
      open = next;
      refresh();
    },
    toggle() {
      if (stopped) return false;
      open = !open;
      refresh();
      return open;
    },
    refresh,
    handleAction,
    getDetail: buildDetail,
    getSnapshot: () => exportGearSnapshot(world),
    stop() {
      if (stopped) return;
      persistNow();
      stopped = true;
      setGearEnabled(world, false);
      offRing?.();
      doc?.removeEventListener(GEAR_READY_EVENT, onReady as EventListener);
      doc?.removeEventListener(GEAR_ACTION_EVENT, onAction as EventListener);
      win?.removeEventListener('keydown', onKeyDown as EventListener);
      if (doc) emitHudEvent(doc, buildDetail());
    },
  };
}

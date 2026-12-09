// Bridge between App lifecycle, `@arcward/sim` gear progression, storage, and `ui-gear`.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey as formatCanonicalRingKey } from '@arcward/ringspec';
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
import {
  createGearRenderSender,
  type GearRenderSender,
  type SurveyLensRenderState,
  type SurveyRuinRenderMarker,
} from './render-bridge.ts';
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
  readonly renderPort?: MessagePort | null;
  readonly initialOpen?: boolean;
  readonly visorOpen?: boolean;
  readonly reducedMotion?: boolean;
  readonly seedStarterKit?: boolean;
}

export interface GearBridgeController {
  readonly open: boolean;
  readonly visorOpen: boolean;
  setOpen(open: boolean): void;
  setVisorOpen(open: boolean): void;
  toggle(): boolean;
  toggleVisor(): boolean;
  refresh(): GearHudDetail;
  handleAction(detail: GearActionDetail): GearOperationResult;
  getDetail(): GearHudDetail;
  getSnapshot(): GearSnapshot;
  stop(): void;
}

function shouldIgnoreShiftHotkey(e: KeyboardEvent, doc: Document, code: 'KeyG' | 'KeyV'): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== code) return true;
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

/** Guards `Shift+G` against unshifted gameplay keys, modifiers, text inputs, dialogs, and `.aw-clean`. */
export function shouldIgnoreGearHotkey(e: KeyboardEvent, doc: Document): boolean {
  return shouldIgnoreShiftHotkey(e, doc, 'KeyG');
}

/** Guards `Shift+V` visor toggle against unshifted `KeyV` (scale guide), modifiers, text inputs, dialogs, and `.aw-clean`. */
export function shouldIgnoreVisorHotkey(e: KeyboardEvent, doc: Document): boolean {
  return shouldIgnoreShiftHotkey(e, doc, 'KeyV');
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
  const renderSender: GearRenderSender | null = opts.renderPort
    ? createGearRenderSender(opts.renderPort)
    : null;
  const reducedQuery =
    opts.reducedMotion === undefined && typeof win?.matchMedia === 'function'
      ? win.matchMedia('(prefers-reduced-motion: reduce)')
      : null;

  let activeSpec: RingSpec = app.spec ?? FALLBACK_RING;
  let ringKey = gearRingKey(activeSpec);
  let canonicalRingKey = formatCanonicalRingKey(activeSpec);
  const world = createWorld([GEAR_FLAG]);
  setRing(world, activeSpec, { ts0: 0, s: 0, u: 0, h: 2 }, [0, 0]);
  setGearEnabled(world, true);

  let stopped = false;
  let open = opts.initialOpen ?? false;
  let visorOpen = opts.visorOpen ?? false;

  const isReducedMotion = (): boolean => opts.reducedMotion ?? reducedQuery?.matches ?? false;

  function pushRenderLens(): void {
    if (!renderSender) return;
    if (stopped || !visorOpen) {
      renderSender.clear(canonicalRingKey);
      return;
    }
    const detail = getGearHudDetail(world);
    const ruinMarkers: SurveyRuinRenderMarker[] = [];
    for (let i = 0; i < detail.beacons.length && ruinMarkers.length < 4; i++) {
      const b = detail.beacons[i];
      if (!b) continue;
      const radiusM = Number.isFinite(b.radiusM) ? Math.max(4, Math.min(2_500, b.radiusM)) : 28;
      ruinMarkers.push({
        ringPos: b.pos,
        radiusM,
        strength: b.id === detail.activeBeaconId ? 1 : 0.65,
      });
    }
    const lensState: SurveyLensRenderState = {
      active: true,
      mode: detail.activeLens,
      ...(ruinMarkers.length > 0 ? { ruinMarkers } : {}),
    };
    renderSender.send(canonicalRingKey, lensState, isReducedMotion());
  }

  function hydrateForRing(spec: RingSpec): void {
    ringKey = gearRingKey(spec);
    canonicalRingKey = formatCanonicalRingKey(spec);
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
        pushRenderLens();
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
        if (actionDetail.lensId) {
          res = selectSurveyLens(world, actionDetail.lensId);
          if (res.ok && actionDetail.lensId !== 'standard') {
            visorOpen = true;
          }
        }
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
      pushRenderLens();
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
    if (stopped || !doc) return;
    if (!shouldIgnoreGearHotkey(ev, doc)) {
      ev.preventDefault();
      open = !open;
      refresh();
      return;
    }
    if (!shouldIgnoreVisorHotkey(ev, doc)) {
      ev.preventDefault();
      visorOpen = !visorOpen;
      obs.event('web.gear.visor', { open: visorOpen });
      pushRenderLens();
    }
  };

  const onReducedMotionChange = (): void => {
    if (!stopped && visorOpen) pushRenderLens();
  };

  doc?.addEventListener(GEAR_READY_EVENT, onReady as EventListener);
  doc?.addEventListener(GEAR_ACTION_EVENT, onAction as EventListener);
  win?.addEventListener('keydown', onKeyDown as EventListener);
  reducedQuery?.addEventListener?.('change', onReducedMotionChange);

  const offRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    persistNow();
    renderSender?.clear(canonicalRingKey);
    activeSpec = next.spec;
    setRing(world, next.spec, next.spawn, next.look);
    setGearEnabled(world, true);
    hydrateForRing(next.spec);
    refresh();
    pushRenderLens();
  });

  refresh();
  pushRenderLens();

  return {
    get open() {
      return open;
    },
    get visorOpen() {
      return visorOpen;
    },
    setOpen(next: boolean) {
      if (stopped) return;
      open = next;
      refresh();
    },
    setVisorOpen(next: boolean) {
      if (stopped) return;
      visorOpen = next;
      pushRenderLens();
    },
    toggle() {
      if (stopped) return false;
      open = !open;
      refresh();
      return open;
    },
    toggleVisor() {
      if (stopped) return false;
      visorOpen = !visorOpen;
      pushRenderLens();
      return visorOpen;
    },
    refresh,
    handleAction,
    getDetail: buildDetail,
    getSnapshot: () => exportGearSnapshot(world),
    stop() {
      if (stopped) return;
      persistNow();
      stopped = true;
      open = false;
      visorOpen = false;
      setGearEnabled(world, false);
      renderSender?.clear();
      renderSender?.close();
      offRing?.();
      reducedQuery?.removeEventListener?.('change', onReducedMotionChange);
      doc?.removeEventListener(GEAR_READY_EVENT, onReady as EventListener);
      doc?.removeEventListener(GEAR_ACTION_EVENT, onAction as EventListener);
      win?.removeEventListener('keydown', onKeyDown as EventListener);
      if (doc) emitHudEvent(doc, buildDetail());
    },
  };
}

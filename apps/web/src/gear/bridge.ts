// Bridge between App lifecycle, `@arcward/sim` gear progression, storage, and `ui-gear`.
import { absS, floorMod, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey as formatCanonicalRingKey } from '@arcward/ringspec';
import {
  activateShelterBeacon,
  countPackItem,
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
  INVENTORY_HUD_EVENT,
  type InventoryHudDetail,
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

/** CustomEvent emitted when `?flags=gear` anchors a new Shelter Respawn Beacon on solid land. */
export const GEAR_BEACON_DEPLOYED_EVENT = 'arcward:gear-beacon-deployed';

const GEAR_SYNC_MATERIAL_IDS = new Set<string>([
  'builder-alloy',
  'resonator-shard',
  'conduit-cell',
  'rope-coil',
  'insulated-wrap',
  'shelter-beacon',
  'transit-relay-kit',
]);

/** True when `pos` falls over an O'Neill Option B glass window strip (handles even `6` & odd `3` bands). */
export function isGearPosOnOptionBWindow(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
): boolean {
  if (!spec || !pos || spec.ends !== 'caps') return false;
  const rawBands =
    typeof spec.bands === 'number' && Number.isFinite(spec.bands) ? Math.floor(spec.bands) : 1;
  if (rawBands < 2) return false;
  const stripCount = rawBands % 2 === 0 ? rawBands : rawBands * 2;
  const circ =
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  if (circ <= 0) return false;
  const sAbs = absS(pos);
  if (!Number.isFinite(sAbs)) return false;
  const frac = floorMod(sAbs, circ) / circ;
  const stripIdx = Math.floor(frac * stripCount) % stripCount;
  return stripIdx % 2 === 1;
}

const DEFAULT_POS: RingPos = { ts0: 0, s: 0, u: 0, h: 2 };

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function sanitizePos(pos: RingPos | null | undefined): RingPos {
  return isFinitePos(pos) ? pos : DEFAULT_POS;
}

function sanitizeLook(look: readonly [number, number] | null | undefined): [number, number] {
  if (Array.isArray(look) && Number.isFinite(look[0]) && Number.isFinite(look[1])) {
    return [look[0], look[1]];
  }
  return [0, 0];
}

function readPose(app: App): RingPos {
  const live = app.readLiveView?.();
  if (isFinitePos(live?.pos)) return live.pos;
  const current = app.readCurrentView?.();
  if (isFinitePos(current?.pos)) return current.pos;
  return DEFAULT_POS;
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
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== code) return true;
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
  if (doc?.documentElement?.classList?.contains('aw-clean')) return true;
  if (typeof doc?.querySelector === 'function') {
    try {
      if (
        doc.querySelector('[aria-modal="true"]:not([hidden])') !== null ||
        doc.querySelector('.aw-ui.aw-clean') !== null
      ) {
        return true;
      }
    } catch {
      return false;
    }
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
  let ringDirty = false;
  let hydrateGen = 0;
  let visorOpen = opts.visorOpen ?? false;

  const isReducedMotion = (): boolean => opts.reducedMotion ?? reducedQuery?.matches ?? false;

  function readSyncSaved(key: string): GearSnapshot | null {
    try {
      return storage.read(key);
    } catch {
      return null;
    }
  }

  function pushRenderLens(): void {
    if (!renderSender) return;
    if (stopped || !visorOpen) {
      try {
        renderSender.clear(canonicalRingKey);
      } catch {
        // Ignore render port errors so gameplay stays intact.
      }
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
    try {
      renderSender.send(canonicalRingKey, lensState, isReducedMotion());
    } catch {
      // Ignore render port errors so gameplay stays intact.
    }
  }

  function hydrateForRing(spec: RingSpec): void {
    ringKey = gearRingKey(spec);
    canonicalRingKey = formatCanonicalRingKey(spec);
    ringDirty = false;
    const gen = ++hydrateGen;
    const saved = readSyncSaved(ringKey);
    if (saved) {
      importGearSnapshot(world, saved);
      return;
    }
    if (seedStarter) {
      seedStarterPack(world);
    }
    if (storage.readAsync) {
      const requestedRing = ringKey;
      let req: Promise<GearSnapshot | null>;
      try {
        req = storage.readAsync(requestedRing);
      } catch {
        return;
      }
      void req.then(
        (asyncSaved) => {
          if (
            stopped ||
            gen !== hydrateGen ||
            requestedRing !== ringKey ||
            ringDirty ||
            !asyncSaved
          ) {
            return;
          }
          importGearSnapshot(world, asyncSaved);
          refresh();
          pushRenderLens();
        },
        () => {
          // Ignore OPFS hydration errors cleanly.
        },
      );
    }
  }

  hydrateForRing(activeSpec);
  function persistNow(): void {
    try {
      storage.write(ringKey, exportGearSnapshot(world));
    } catch {
      // Ignore storage persistence errors so gameplay and teardown stay intact.
    }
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
    if (!actionDetail || typeof actionDetail !== 'object') {
      return { ok: false, reason: 'unknown-id' };
    }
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
      case 'deploy-beacon': {
        const pose = readPose(app);
        if (isGearPosOnOptionBWindow(activeSpec, pose)) {
          res = { ok: false, reason: 'invalid-target' };
          break;
        }
        res = deployShelterBeacon(world, { pos: pose, label: actionDetail.label });
        if (res.ok && doc) {
          try {
            const detail = {
              ringKey: canonicalRingKey,
              pos: pose,
              label: actionDetail.label ?? 'Shelter Beacon',
            };
            if (typeof CustomEvent === 'function') {
              doc.dispatchEvent(new CustomEvent(GEAR_BEACON_DEPLOYED_EVENT, { detail }));
            } else {
              doc.dispatchEvent({ type: GEAR_BEACON_DEPLOYED_EVENT, detail } as unknown as Event);
            }
          } catch {
            // Isolate synthetic dispatch failures.
          }
        }
        break;
      }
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
        if (
          typeof actionDetail.lightRelayIndex === 'number' &&
          Number.isInteger(actionDetail.lightRelayIndex) &&
          actionDetail.lightRelayIndex >= 0
        ) {
          res = repairArtificialLightRelay(world, actionDetail.lightRelayIndex);
        }
        break;
    }

    obs.event('web.gear.action', { action: actionDetail.action, ok: res.ok, reason: res.reason });
    if (res.ok) {
      ringDirty = true;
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

  const onInventoryHud = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<InventoryHudDetail>).detail;
    if (!detail?.active || !Array.isArray(detail.slots)) return;
    const pack = getInventoryPack(world);
    const byId = new Map<string, number>();
    for (let i = 0; i < detail.slots.length; i++) {
      const slot = detail.slots[i];
      if (!slot || !GEAR_SYNC_MATERIAL_IDS.has(slot.itemId) || slot.count <= 0) continue;
      byId.set(slot.itemId, (byId.get(slot.itemId) ?? 0) + Math.floor(slot.count));
    }
    let changed = false;
    for (const [itemId, targetCount] of byId) {
      const have = countPackItem(pack, itemId);
      if (targetCount > have) {
        const granted = grantPackItem(pack, itemId, targetCount - have, true);
        if (granted.granted > 0) changed = true;
      }
    }
    if (changed) {
      ringDirty = true;
      persistNow();
      refresh();
    }
  };

  doc?.addEventListener(GEAR_READY_EVENT, onReady as EventListener);
  doc?.addEventListener(GEAR_ACTION_EVENT, onAction as EventListener);
  doc?.addEventListener(INVENTORY_HUD_EVENT, onInventoryHud as EventListener);
  win?.addEventListener('keydown', onKeyDown as EventListener);
  reducedQuery?.addEventListener?.('change', onReducedMotionChange);

  const offRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped || !next?.spec) return;
    persistNow();
    try {
      renderSender?.clear(canonicalRingKey);
    } catch {
      // Ignore render port errors during ring swap.
    }
    activeSpec = next.spec;
    setRing(world, next.spec, sanitizePos(next.spawn), sanitizeLook(next.look));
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
      hydrateGen++;
      try {
        setGearEnabled(world, false);
      } catch {
        // Ignore teardown errors so listeners are still detached.
      }
      try {
        renderSender?.clear();
      } catch {
        // Ignore render port clear errors during teardown.
      }
      try {
        renderSender?.close();
      } catch {
        // Ignore render port close errors during teardown.
      }
      try {
        offRing?.();
      } catch {
        // Ignore teardown errors so listeners are still detached.
      }
      try {
        reducedQuery?.removeEventListener?.('change', onReducedMotionChange);
      } catch {
        // Ignore teardown errors.
      }
      try {
        doc?.removeEventListener(GEAR_READY_EVENT, onReady as EventListener);
        doc?.removeEventListener(GEAR_ACTION_EVENT, onAction as EventListener);
        doc?.removeEventListener(INVENTORY_HUD_EVENT, onInventoryHud as EventListener);
      } catch {
        // Ignore teardown errors.
      }
      try {
        win?.removeEventListener('keydown', onKeyDown as EventListener);
      } catch {
        // Ignore teardown errors.
      }
      if (doc) {
        try {
          emitHudEvent(doc, buildDetail());
        } catch {
          // Ignore teardown dispatch errors.
        }
      }
    },
  };
}

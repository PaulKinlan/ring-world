// Boot controller for `?flags=waypoints` (#2282):
// - Top-edge azimuth compass strip + collapsible drawer (`Alt+Shift+,`)
// - `Shift+M` pin drop at player pose (cap-32 `try/catch` localStorage)
// - 6 curated ring landmarks, adaptive Foot/Flycycle/Ship ETA, shareable Ring-Address URLs
// - #5106 modal/IME/editable/Clean-View guards & full idempotent `stop()` teardown
import type { RingSpec, WorldAddress } from '@arcward/core';
import { floorMod } from '@arcward/detmath';
import { ringSpecFromName } from '@arcward/ringspec';
import type { App, AppViewSnapshot } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  computeWaypointBearing,
  type EtaInput,
  resolveCuratedLandmarks,
  type WaypointBearing,
  type WaypointRecord,
  type WaypointTravelMode,
} from './model.ts';
import {
  appendCustomWaypoint,
  loadCustomWaypoints,
  type StorageLike,
  sanitizeWaypointLabel,
  saveCustomWaypoints,
} from './storage.ts';
import { createWaypointsUi, type WaypointsUiHandle } from './ui.ts';

const RAD_TO_DEG = 180 / Math.PI;

let cachedFallbackSpec: RingSpec | undefined;
function fallbackSpec(): RingSpec {
  cachedFallbackSpec ??= ringSpecFromName('amber-hollow').spec;
  return cachedFallbackSpec;
}

export interface WaypointKeyboardEvent {
  readonly defaultPrevented?: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly code?: string;
  readonly target?: EventTarget | null;
  composedPath?(): readonly EventTarget[];
  preventDefault?(): void;
}

export interface AttachWaypointsOptions {
  readonly doc?: Document;
  readonly win?: Window & typeof globalThis;
  readonly storage?: StorageLike | null;
  readonly initialOpen?: boolean;
  readonly getTravelEta?: () => EtaInput;
  readonly copyText?: (text: string) => Promise<boolean>;
}

export interface WaypointsHandle {
  readonly ui: WaypointsUiHandle;
  dropPin(label?: string): WaypointRecord | null;
  removePin(id: string): boolean;
  selectTarget(id: string): void;
  toggleDrawer(open?: boolean): void;
  getBearings(): readonly WaypointBearing[];
  refresh(): void;
  stop(): void;
}

function hasCleanModeActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
      if (doc.querySelector('.aw-clean') != null) return true;
    } catch {
      // Ignore invalid selector engine errors on mocks.
    }
  }
  return false;
}

function isModalBlocked(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (hasOpenModalDialog(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      return doc.querySelector('[aria-modal="true"]:not([hidden])') != null;
    } catch {
      return false;
    }
  }
  return false;
}

function hasEditableTarget(e: WaypointKeyboardEvent, doc: Document | null | undefined): boolean {
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i += 1) {
          if (isEditableKeyTarget(path[i])) return true;
        }
      }
    } catch {
      // Ignore synthetic composedPath failures.
    }
  }
  if (isEditableKeyTarget(e.target)) return true;
  if (doc && isEditableKeyTarget((doc as { activeElement?: EventTarget | null }).activeElement)) {
    return true;
  }
  return false;
}

/** Guards `Shift+M` (drop personal pin) against modifiers, IME, inputs, modals, and Clean View. */
export function shouldIgnorePinDropHotkey(
  e: WaypointKeyboardEvent,
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (e.isComposing || e.keyCode === 229) return true;
  if (!e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.code !== 'KeyM') return true;
  if (hasCleanModeActive(doc) || isModalBlocked(doc)) return true;
  return hasEditableTarget(e, doc);
}

/** Guards `Alt+Shift+,` (toggle Waypoints drawer) against modifiers, IME, inputs, modals, and Clean View. */
export function shouldIgnoreWaypointsDrawerHotkey(
  e: WaypointKeyboardEvent,
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== 'Comma') return true;
  if (hasCleanModeActive(doc) || isModalBlocked(doc)) return true;
  return hasEditableTarget(e, doc);
}

async function defaultCopyText(text: string, doc: Document): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand('copy') below.
  }
  try {
    if (typeof doc.createElement === 'function' && doc.body) {
      const ta = doc.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      doc.body.appendChild(ta);
      ta.select();
      const ok = Boolean(
        (doc as unknown as { execCommand?: (c: string) => boolean }).execCommand?.('copy'),
      );
      ta.remove();
      return ok;
    }
  } catch {
    return false;
  }
  return false;
}

/** Attaches the Waypoints compass & landmark/pin HUD to `app`. */
export function attachWaypoints(app: App, opts: AttachWaypointsOptions = {}): WaypointsHandle {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  let stopped = false;
  let open = opts.initialOpen === true;
  let nextPinSeq = 1;
  let statusMessage = '';

  const readSpec = (): RingSpec => app.spec ?? fallbackSpec();
  const readAddress = (): WorldAddress =>
    app.address ?? { ring: readSpec().name, overrides: {}, flags: [...(app.flags ?? [])] };

  let landmarks: WaypointRecord[] = resolveCuratedLandmarks(readSpec());
  let pins: WaypointRecord[] = loadCustomWaypoints(
    readSpec().name,
    readSpec().ringClass,
    opts.storage,
  );
  let lockedId: string | null = landmarks[0]?.id ?? null;
  let lastBearings: WaypointBearing[] = [];

  const copyText = opts.copyText ?? ((text: string) => defaultCopyText(text, doc));

  const readViewer = (): AppViewSnapshot => {
    const cur = app.readCurrentView?.();
    if (cur) return cur;
    const live = app.readLiveView?.();
    if (live) {
      return {
        pos: live.pos,
        look: live.look,
        timeS: 0,
        mode: app.flags?.includes('fly') ? 'fly' : 'walk',
      };
    }
    return {
      pos: { ts0: 0, s: 0, u: 0, h: 1.65 },
      look: [0, 0],
      timeS: 0,
      mode: 'walk',
    };
  };

  const resolveEtaInput = (view: AppViewSnapshot): EtaInput => {
    if (opts.getTravelEta) return opts.getTravelEta();
    const mode: WaypointTravelMode = view.mode === 'fly' ? 'fly' : 'walk';
    return { mode };
  };

  const refresh = () => {
    if (stopped) return;
    const spec = readSpec();
    const addr = readAddress();
    const view = readViewer();
    const eta = resolveEtaInput(view);
    const all: WaypointRecord[] = [...pins, ...landmarks];
    lastBearings = all.map((wp) =>
      computeWaypointBearing(spec, addr, view.pos, view.look, wp, eta),
    );
    const headingDeg = floorMod((view.look?.[0] ?? 0) * RAD_TO_DEG, 360);
    ui.update({
      open,
      headingDeg,
      lockedId,
      bearings: lastBearings,
      pinCount: pins.length,
      statusMessage,
    });
  };

  const dropPin = (rawLabel?: string): WaypointRecord | null => {
    if (stopped) return null;
    const spec = readSpec();
    const view = readViewer();
    const n = pins.length + nextPinSeq;
    nextPinSeq += 1;
    const label = sanitizeWaypointLabel(rawLabel, `Pin #${n}`);
    const pin: WaypointRecord = {
      id: `pin:${Date.now()}:${nextPinSeq}`,
      kind: 'pin',
      name: label,
      category: 'pin',
      summary: 'Personal Ring-Address pin',
      pos: { ...view.pos },
      createdAtMs: Date.now(),
    };
    pins = appendCustomWaypoint(pins, pin);
    saveCustomWaypoints(spec.name, spec.ringClass, pins, opts.storage);
    lockedId = pin.id;
    statusMessage = `Pinned "${pin.name}" (${pins.length}/32).`;
    ui.clearDraftLabel();
    refresh();
    return pin;
  };

  const removePin = (id: string): boolean => {
    if (stopped) return false;
    const before = pins.length;
    pins = pins.filter((p) => p.id !== id);
    if (pins.length === before) return false;
    const spec = readSpec();
    saveCustomWaypoints(spec.name, spec.ringClass, pins, opts.storage);
    if (lockedId === id) {
      lockedId = pins.at(-1)?.id ?? landmarks[0]?.id ?? null;
    }
    statusMessage = `Removed pin (${pins.length}/32 remaining).`;
    refresh();
    return true;
  };

  const selectTarget = (id: string): void => {
    if (stopped) return;
    lockedId = id;
    const target = [...pins, ...landmarks].find((w) => w.id === id);
    if (target) {
      statusMessage = `Locked compass onto ${target.name}.`;
    }
    refresh();
  };

  const toggleDrawer = (next?: boolean): void => {
    if (stopped) return;
    open = typeof next === 'boolean' ? next : !open;
    if (open) app.exitPointerLock?.();
    refresh();
  };

  const ui = createWaypointsUi(doc, {
    onToggleDrawer: () => toggleDrawer(),
    onDropPin: (label) => {
      dropPin(label);
    },
    onSelectTarget: (id) => selectTarget(id),
    onRemovePin: (id) => {
      removePin(id);
    },
    onCopyUrl: (shareUrl, label) => {
      void copyText(shareUrl).then((ok) => {
        if (stopped) return;
        statusMessage = ok
          ? `Copied Ring-Address link for ${label}: ${shareUrl}`
          : `Share link for ${label}: ${shareUrl}`;
        ui.announce(statusMessage);
      });
    },
  });

  const cleanups: Array<() => void> = [];

  if (app.sim) {
    const offView = app.sim.on('view', () => refresh());
    cleanups.push(offView);
  }
  if (typeof app.onRingChange === 'function') {
    const offRing = app.onRingChange((next) => {
      landmarks = resolveCuratedLandmarks(next.spec);
      pins = loadCustomWaypoints(next.spec.name, next.spec.ringClass, opts.storage);
      if (
        !lockedId ||
        (!landmarks.some((l) => l.id === lockedId) && !pins.some((p) => p.id === lockedId))
      ) {
        lockedId = landmarks[0]?.id ?? null;
      }
      refresh();
    });
    cleanups.push(offRing);
  }

  const onKeyDown = (ev: Event) => {
    if (stopped) return;
    const ke = ev as unknown as WaypointKeyboardEvent;
    if (ke.code === 'Escape' && open) {
      if (ke.defaultPrevented || ke.isComposing || ke.keyCode === 229) return;
      if (hasCleanModeActive(doc) || isModalBlocked(doc)) return;
      ke.preventDefault?.();
      toggleDrawer(false);
      return;
    }
    if (!shouldIgnoreWaypointsDrawerHotkey(ke, doc)) {
      ke.preventDefault?.();
      toggleDrawer();
      return;
    }
    if (!shouldIgnorePinDropHotkey(ke, doc)) {
      ke.preventDefault?.();
      dropPin(ui.readDraftLabel());
    }
  };

  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('keydown', onKeyDown, true);
    cleanups.push(() => win.removeEventListener('keydown', onKeyDown, true));
  }

  refresh();

  return {
    ui,
    dropPin,
    removePin,
    selectTarget,
    toggleDrawer,
    getBearings: () => lastBearings,
    refresh,
    stop() {
      if (stopped) return;
      stopped = true;
      for (const off of cleanups.splice(0)) {
        try {
          off();
        } catch {
          // Ignore teardown listener errors.
        }
      }
      ui.destroy();
    },
  };
}

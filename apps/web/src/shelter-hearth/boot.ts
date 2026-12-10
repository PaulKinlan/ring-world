// Lazy-loaded main-thread controller for `?flags=shelter-hearth` (M5).
// Passively couples live M5 modular shelter enclosures (`arcward:building-enclosure`),
// deployed shelter respawn beacons (`arcward:gear-beacon-deployed`), `prefers-reduced-motion`,
// and optional `arcward:shelter-hearth-state` overrides into `ShelterHearthPass` via MessagePort.
import { absS, type RingKey, type RingPos, type RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import type { BuildingEnclosureDetail } from '../building/enclosure.ts';
import {
  type BridgedShelterHearthSource,
  createShelterHearthSender,
  MAX_BRIDGED_HEARTHS,
  type ShelterHearthConfigInput,
  type ShelterHearthSender,
  sanitizeShelterHearthConfig,
} from './render-bridge.ts';

export const SHELTER_HEARTH_STATE_EVENT = 'arcward:shelter-hearth-state';
export const SHELTER_HEARTH_ENCLOSURE_EVENT = 'arcward:building-enclosure';
export const SHELTER_HEARTH_BEACON_EVENT = 'arcward:gear-beacon-deployed';

export interface GearBeaconDeployedEventDetail {
  readonly ringKey?: string;
  readonly pos?: RingPos;
  readonly label?: string;
  readonly active?: boolean;
}

export interface ShelterHearthController {
  refreshNow(): void;
  setHearthState(patch: Partial<ShelterHearthConfigInput>): void;
  stop(): void;
}

export interface AttachShelterHearthOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: ShelterHearthSender | null;
  readonly win?: Pick<Window, 'matchMedia' | 'addEventListener' | 'removeEventListener'>;
  readonly doc?: Pick<Document, 'addEventListener' | 'removeEventListener'>;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey {
  if (!spec || typeof spec !== 'object') return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function isFiniteRingPos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const p = pos as Partial<RingPos>;
  return (
    typeof p.ts0 === 'number' &&
    Number.isFinite(p.ts0) &&
    typeof p.s === 'number' &&
    Number.isFinite(p.s) &&
    typeof p.u === 'number' &&
    Number.isFinite(p.u) &&
    typeof p.h === 'number' &&
    Number.isFinite(p.h)
  );
}

/** Converts a live `BuildingEnclosureDetail` + anchor pose into a `ShelterHearthSource` (or `null`). */
export function buildHearthFromEnclosureDetail(
  detail: Partial<BuildingEnclosureDetail> | null | undefined,
  anchorPos: RingPos | null | undefined,
): BridgedShelterHearthSource | null {
  if (detail?.active !== true || detail.onOptionBWindow === true) return null;
  const warmth =
    typeof detail.hearthWarmth === 'number' && Number.isFinite(detail.hearthWarmth)
      ? clamp(detail.hearthWarmth, 0, 1)
      : 0;
  const enclosure =
    typeof detail.enclosure === 'number' && Number.isFinite(detail.enclosure)
      ? clamp(detail.enclosure, 0, 1)
      : 0;
  const hasBeacon = detail.hasBeacon === true;
  const sheltered = detail.sheltered === true;
  if (!sheltered && warmth <= 0.02 && !hasBeacon) return null;
  if (!isFiniteRingPos(anchorPos)) return null;
  const sAbs = absS(anchorPos);
  if (!Number.isFinite(sAbs)) return null;
  return {
    s: sAbs,
    u: anchorPos.u,
    h: anchorPos.h,
    warmth: clamp(Math.max(warmth, sheltered ? 0.55 + 0.35 * enclosure : 0.35), 0.1, 1),
    beaconLit: hasBeacon || sheltered,
    beaconIntensity: hasBeacon ? 1.0 : sheltered ? 0.72 : 0.45,
    smokeDensity: clamp(0.35 + 0.55 * Math.max(warmth, enclosure), 0, 1),
    radiusM: 5.5 + 2.5 * enclosure,
    plumeHeightM: 22 + 12 * Math.max(warmth, enclosure),
  };
}

/** Converts a live `arcward:gear-beacon-deployed` payload into a `ShelterHearthSource` (or `null`). */
export function buildHearthFromGearBeaconDetail(
  detail: GearBeaconDeployedEventDetail | null | undefined,
): BridgedShelterHearthSource | null {
  if (!detail || typeof detail !== 'object' || detail.active === false) return null;
  if (!isFiniteRingPos(detail.pos)) return null;
  const sAbs = absS(detail.pos);
  if (!Number.isFinite(sAbs)) return null;
  return {
    s: sAbs,
    u: detail.pos.u,
    h: detail.pos.h,
    warmth: 0.72,
    beaconLit: true,
    beaconIntensity: 1.0,
    smokeDensity: 0.55,
    radiusM: 5.5,
    plumeHeightM: 26,
  };
}

export function attachShelterHearth(
  app: App,
  opts: AttachShelterHearthOptions = {},
): ShelterHearthController {
  const win =
    opts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Pick<
          Window,
          'matchMedia' | 'addEventListener' | 'removeEventListener'
        >)
      : undefined);
  const doc =
    opts.doc ??
    (typeof globalThis.document !== 'undefined'
      ? (globalThis.document as Pick<Document, 'addEventListener' | 'removeEventListener'>)
      : undefined);
  const sender: ShelterHearthSender | null =
    opts.renderSender ?? (opts.renderPort ? createShelterHearthSender(opts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let reducedMotion = false;
  let baseConfig: ShelterHearthConfigInput = { active: true };
  let explicitHearths: readonly BridgedShelterHearthSource[] | null | undefined;
  let enclosureHearth: BridgedShelterHearthSource | null = null;
  const beaconHearths: BridgedShelterHearthSource[] = [];
  const seenEvents = new WeakSet<Event>();

  let mql: MediaQueryList | null = null;
  const onMqlChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev.matches);
    sender?.setReducedMotion(reducedMotion);
  };

  if (typeof win?.matchMedia === 'function') {
    try {
      mql = win.matchMedia('(prefers-reduced-motion: reduce)');
      reducedMotion = Boolean(mql.matches);
      mql.addEventListener?.('change', onMqlChange);
    } catch {
      mql = null;
    }
  }

  const resolveHearths = (): readonly BridgedShelterHearthSource[] | null => {
    if (explicitHearths !== undefined) return explicitHearths;
    if (!enclosureHearth && beaconHearths.length === 0) return null;
    const merged: BridgedShelterHearthSource[] = [];
    if (enclosureHearth) merged.push(enclosureHearth);
    for (let i = 0; i < beaconHearths.length && merged.length < MAX_BRIDGED_HEARTHS; i++) {
      const b = beaconHearths[i];
      if (b) merged.push(b);
    }
    return merged;
  };

  const pushState = (): void => {
    if (stopped || !sender) return;
    if (!activeKey && app?.spec) {
      activeKey = safeRingKey(app.spec);
    }
    if (!activeKey) return;
    sender.send(activeKey, {
      ...baseConfig,
      hearths: resolveHearths(),
      reducedMotion,
    });
  };

  const onStateEvent = (ev: Event): void => {
    if (stopped || seenEvents.has(ev)) return;
    seenEvents.add(ev);
    const detail = (ev as CustomEvent<Partial<ShelterHearthConfigInput>>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const clean = sanitizeShelterHearthConfig({ ...baseConfig, ...detail });
    baseConfig = clean;
    if ('hearths' in detail) {
      explicitHearths = clean.hearths ?? null;
    }
    if (typeof detail.reducedMotion === 'boolean') {
      reducedMotion = detail.reducedMotion;
    }
    pushState();
  };

  const onEnclosureEvent = (ev: Event): void => {
    if (stopped || seenEvents.has(ev)) return;
    seenEvents.add(ev);
    const detail = (ev as CustomEvent<Partial<BuildingEnclosureDetail>>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (
      typeof detail.ringKey === 'string' &&
      detail.ringKey &&
      activeKey &&
      detail.ringKey !== activeKey
    ) {
      return;
    }
    const view = app?.readLiveView?.();
    const next = buildHearthFromEnclosureDetail(detail, view?.pos ?? null);
    enclosureHearth = next;
    pushState();
  };

  const onBeaconEvent = (ev: Event): void => {
    if (stopped || seenEvents.has(ev)) return;
    seenEvents.add(ev);
    const detail = (ev as CustomEvent<GearBeaconDeployedEventDetail>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (
      typeof detail.ringKey === 'string' &&
      detail.ringKey &&
      activeKey &&
      detail.ringKey !== activeKey
    ) {
      return;
    }
    const next = buildHearthFromGearBeaconDetail(detail);
    if (!next) return;
    // Deduplicate near-identical beacon coords (< 1 m) before pushing.
    const dupIdx = beaconHearths.findIndex(
      (b) => Math.abs(b.s - next.s) < 1 && Math.abs(b.u - next.u) < 1,
    );
    if (dupIdx >= 0) {
      beaconHearths[dupIdx] = next;
    } else {
      if (beaconHearths.length >= MAX_BRIDGED_HEARTHS - 1) {
        beaconHearths.shift();
      }
      beaconHearths.push(next);
    }
    pushState();
  };

  doc?.addEventListener(SHELTER_HEARTH_STATE_EVENT, onStateEvent, { passive: true });
  win?.addEventListener(SHELTER_HEARTH_STATE_EVENT, onStateEvent, { passive: true });
  doc?.addEventListener(SHELTER_HEARTH_ENCLOSURE_EVENT, onEnclosureEvent, { passive: true });
  win?.addEventListener(SHELTER_HEARTH_ENCLOSURE_EVENT, onEnclosureEvent, { passive: true });
  doc?.addEventListener(SHELTER_HEARTH_BEACON_EVENT, onBeaconEvent, { passive: true });
  win?.addEventListener(SHELTER_HEARTH_BEACON_EVENT, onBeaconEvent, { passive: true });

  const unsubRing = app?.onRingChange?.((next) => {
    if (stopped) return;
    activeKey = safeRingKey(next.spec);
    enclosureHearth = null;
    beaconHearths.length = 0;
    explicitHearths = undefined;
    pushState();
  });

  if (!activeKey && app?.started) {
    void app.started.then((ok) => {
      if (stopped || !ok || !app.spec) return;
      activeKey = safeRingKey(app.spec);
      pushState();
    });
  }

  pushState();

  return {
    refreshNow: pushState,
    setHearthState(patch) {
      if (stopped || !patch || typeof patch !== 'object') return;
      const clean = sanitizeShelterHearthConfig({ ...baseConfig, ...patch });
      baseConfig = clean;
      if ('hearths' in patch) {
        explicitHearths = clean.hearths ?? null;
      }
      if (typeof patch.reducedMotion === 'boolean') {
        reducedMotion = patch.reducedMotion;
      }
      pushState();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      unsubRing?.();
      mql?.removeEventListener?.('change', onMqlChange);
      doc?.removeEventListener(SHELTER_HEARTH_STATE_EVENT, onStateEvent);
      win?.removeEventListener(SHELTER_HEARTH_STATE_EVENT, onStateEvent);
      doc?.removeEventListener(SHELTER_HEARTH_ENCLOSURE_EVENT, onEnclosureEvent);
      win?.removeEventListener(SHELTER_HEARTH_ENCLOSURE_EVENT, onEnclosureEvent);
      doc?.removeEventListener(SHELTER_HEARTH_BEACON_EVENT, onBeaconEvent);
      win?.removeEventListener(SHELTER_HEARTH_BEACON_EVENT, onBeaconEvent);
      enclosureHearth = null;
      beaconHearths.length = 0;
      sender?.clear(activeKey || undefined);
      sender?.close();
    },
  };
}

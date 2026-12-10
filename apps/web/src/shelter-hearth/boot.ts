// Lazy-loaded main-thread controller for `?flags=shelter-hearth` (M5).
// Passively couples live M5 modular shelter enclosures (`arcward:building-enclosure`),
// deployed shelter respawn beacons (`arcward:gear-beacon-deployed`), `prefers-reduced-motion`,
// and optional `arcward:shelter-hearth-state` overrides into `ShelterHearthPass` via MessagePort.
import {
  absS,
  floorMod,
  type RingKey,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownProp(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

function normalizeZero(v: number): number {
  return v === 0 ? 0 : v;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return '';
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
  if (!isPlainRecord(pos)) return false;
  const ts0 = ownProp(pos, 'ts0');
  const s = ownProp(pos, 's');
  const u = ownProp(pos, 'u');
  const h = ownProp(pos, 'h');
  return (
    typeof ts0 === 'number' &&
    Number.isFinite(ts0) &&
    typeof s === 'number' &&
    Number.isFinite(s) &&
    typeof u === 'number' &&
    Number.isFinite(u) &&
    typeof h === 'number' &&
    Number.isFinite(h)
  );
}

/**
 * Overflow-safe longitudinal `s` resolver for shelter hearths.
 * Uses `absS(pos)` when finite; wraps via `TILE_BASE_M` modular arithmetic when `ts0 * TILE_BASE_M`
 * would overflow IEEE-754 float64 (`ts0 = 1e305`) and a positive `circumferenceM` is supplied.
 */
export function wrapShelterHearthAbsS(pos: RingPos, circumferenceM?: number | null): number | null {
  if (!isFiniteRingPos(pos)) return null;
  const hasCirc =
    typeof circumferenceM === 'number' && Number.isFinite(circumferenceM) && circumferenceM > 0;
  const raw = absS(pos);
  if (Number.isFinite(raw)) {
    return normalizeZero(hasCirc ? floorMod(raw, circumferenceM) : raw);
  }
  if (!hasCirc) return null;
  const tileRem = floorMod(TILE_BASE_M, circumferenceM);
  const ts0Mod = floorMod(pos.ts0, circumferenceM);
  const prod = ts0Mod * tileRem;
  if (!Number.isFinite(prod)) return null;
  const wrapped = floorMod(
    floorMod(prod, circumferenceM) + floorMod(pos.s, circumferenceM),
    circumferenceM,
  );
  return Number.isFinite(wrapped) ? normalizeZero(wrapped) : null;
}

/** Converts a live `BuildingEnclosureDetail` + anchor pose into a `ShelterHearthSource` (or `null`). */
export function buildHearthFromEnclosureDetail(
  detail: Partial<BuildingEnclosureDetail> | null | undefined,
  anchorPos: RingPos | null | undefined,
  circumferenceM?: number | null,
): BridgedShelterHearthSource | null {
  if (!isPlainRecord(detail)) return null;
  if (ownProp(detail, 'active') !== true || ownProp(detail, 'onOptionBWindow') === true) {
    return null;
  }
  const rawWarmth = ownProp(detail, 'hearthWarmth');
  const warmth =
    typeof rawWarmth === 'number' && Number.isFinite(rawWarmth) ? clamp(rawWarmth, 0, 1) : 0;
  const rawEnclosure = ownProp(detail, 'enclosure');
  const enclosure =
    typeof rawEnclosure === 'number' && Number.isFinite(rawEnclosure)
      ? clamp(rawEnclosure, 0, 1)
      : 0;
  const hasBeacon = ownProp(detail, 'hasBeacon') === true;
  const sheltered = ownProp(detail, 'sheltered') === true;
  if (!sheltered && warmth <= 0.02 && !hasBeacon) return null;
  if (!isFiniteRingPos(anchorPos)) return null;
  const sAbs = wrapShelterHearthAbsS(anchorPos, circumferenceM);
  if (sAbs === null) return null;
  return {
    s: sAbs,
    u: normalizeZero(anchorPos.u),
    h: normalizeZero(anchorPos.h),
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
  circumferenceM?: number | null,
): BridgedShelterHearthSource | null {
  if (!isPlainRecord(detail) || ownProp(detail, 'active') === false) return null;
  const rawPos = ownProp(detail, 'pos');
  if (!isFiniteRingPos(rawPos)) return null;
  const sAbs = wrapShelterHearthAbsS(rawPos, circumferenceM);
  if (sAbs === null) return null;
  return {
    s: sAbs,
    u: normalizeZero(rawPos.u),
    h: normalizeZero(rawPos.h),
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
  const safeOpts: AttachShelterHearthOptions = isPlainRecord(opts)
    ? (opts as AttachShelterHearthOptions)
    : {};
  const win =
    safeOpts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Pick<
          Window,
          'matchMedia' | 'addEventListener' | 'removeEventListener'
        >)
      : undefined);
  const doc =
    safeOpts.doc ??
    (typeof globalThis.document !== 'undefined'
      ? (globalThis.document as Pick<Document, 'addEventListener' | 'removeEventListener'>)
      : undefined);
  const sender: ShelterHearthSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createShelterHearthSender(safeOpts.renderPort) : null);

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
    if (!isPlainRecord(detail)) return;
    const clean = sanitizeShelterHearthConfig({ ...baseConfig, ...detail });
    baseConfig = clean;
    if (Object.hasOwn(detail, 'hearths')) {
      explicitHearths = clean.hearths ?? null;
    }
    const rawReduced = ownProp(detail, 'reducedMotion');
    if (typeof rawReduced === 'boolean') {
      reducedMotion = rawReduced;
    }
    pushState();
  };

  const onEnclosureEvent = (ev: Event): void => {
    if (stopped || seenEvents.has(ev)) return;
    seenEvents.add(ev);
    const detail = (ev as CustomEvent<Partial<BuildingEnclosureDetail>>)?.detail;
    if (!isPlainRecord(detail)) return;
    const detailRingKey = ownProp(detail, 'ringKey');
    if (
      typeof detailRingKey === 'string' &&
      detailRingKey &&
      activeKey &&
      detailRingKey !== activeKey
    ) {
      return;
    }
    let view: ReturnType<App['readLiveView']> | null = null;
    try {
      view = app?.readLiveView?.() ?? null;
    } catch {
      view = null;
    }
    const next = buildHearthFromEnclosureDetail(
      detail as Partial<BuildingEnclosureDetail>,
      view?.pos ?? null,
      app?.spec?.circumferenceM,
    );
    enclosureHearth = next;
    pushState();
  };

  const onBeaconEvent = (ev: Event): void => {
    if (stopped || seenEvents.has(ev)) return;
    seenEvents.add(ev);
    const detail = (ev as CustomEvent<GearBeaconDeployedEventDetail>)?.detail;
    if (!isPlainRecord(detail)) return;
    const detailRingKey = ownProp(detail, 'ringKey');
    if (
      typeof detailRingKey === 'string' &&
      detailRingKey &&
      activeKey &&
      detailRingKey !== activeKey
    ) {
      return;
    }
    const next = buildHearthFromGearBeaconDetail(
      detail as GearBeaconDeployedEventDetail,
      app?.spec?.circumferenceM,
    );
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

  try {
    doc?.addEventListener(SHELTER_HEARTH_STATE_EVENT, onStateEvent, { passive: true });
    win?.addEventListener(SHELTER_HEARTH_STATE_EVENT, onStateEvent, { passive: true });
    doc?.addEventListener(SHELTER_HEARTH_ENCLOSURE_EVENT, onEnclosureEvent, { passive: true });
    win?.addEventListener(SHELTER_HEARTH_ENCLOSURE_EVENT, onEnclosureEvent, { passive: true });
    doc?.addEventListener(SHELTER_HEARTH_BEACON_EVENT, onBeaconEvent, { passive: true });
    win?.addEventListener(SHELTER_HEARTH_BEACON_EVENT, onBeaconEvent, { passive: true });
  } catch {
    // Ignore listener attachment errors on stubbed targets.
  }

  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app?.onRingChange?.((next) => {
      if (stopped || !next) return;
      activeKey = safeRingKey(next.spec);
      enclosureHearth = null;
      beaconHearths.length = 0;
      explicitHearths = undefined;
      pushState();
    });
  } catch {
    unsubRing = undefined;
  }

  if (!activeKey && app?.started) {
    void Promise.resolve(app.started)
      .then((ok) => {
        if (stopped || !ok || !app.spec) return;
        activeKey = safeRingKey(app.spec);
        pushState();
      })
      .catch(() => {
        // Ignore app startup rejections cleanly.
      });
  }

  pushState();

  return {
    refreshNow: pushState,
    setHearthState(patch) {
      if (stopped || !isPlainRecord(patch)) return;
      const clean = sanitizeShelterHearthConfig({ ...baseConfig, ...patch });
      baseConfig = clean;
      if (Object.hasOwn(patch, 'hearths')) {
        explicitHearths = clean.hearths ?? null;
      }
      const rawReduced = ownProp(patch, 'reducedMotion');
      if (typeof rawReduced === 'boolean') {
        reducedMotion = rawReduced;
      }
      pushState();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        unsubRing?.();
      } catch {
        // Ignore ring listener cleanup errors.
      }
      try {
        mql?.removeEventListener?.('change', onMqlChange);
      } catch {
        // Ignore media-query teardown errors.
      }
      try {
        doc?.removeEventListener(SHELTER_HEARTH_STATE_EVENT, onStateEvent);
        win?.removeEventListener(SHELTER_HEARTH_STATE_EVENT, onStateEvent);
        doc?.removeEventListener(SHELTER_HEARTH_ENCLOSURE_EVENT, onEnclosureEvent);
        win?.removeEventListener(SHELTER_HEARTH_ENCLOSURE_EVENT, onEnclosureEvent);
        doc?.removeEventListener(SHELTER_HEARTH_BEACON_EVENT, onBeaconEvent);
        win?.removeEventListener(SHELTER_HEARTH_BEACON_EVENT, onBeaconEvent);
      } catch {
        // Ignore DOM listener teardown errors.
      }
      enclosureHearth = null;
      beaconHearths.length = 0;
      try {
        sender?.clear(activeKey || undefined);
      } catch {
        // Ignore sender teardown errors.
      }
      try {
        sender?.close();
      } catch {
        // Ignore sender close errors.
      }
    },
  };
}

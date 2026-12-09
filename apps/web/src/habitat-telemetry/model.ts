// Pure physics & habitat telemetry model for `?flags=habitat-telemetry`:
// - O'Neill Cylinder (`ends === 'caps'`): live effective gravity `g(h, v_s)`, axial microgravity
//   zone (`surface` / `low-g` / `micro-g` / `zero-g`), end-cap distance, and exact `#3109` Option B
//   Land vs. Window strip classification (`bands: 6` -> 3 land + 3 window strips).
// - Open Ringworld (`ends !== 'caps'`): AGL altitude, ground/air speed, wrap-safe Level-5 `2,048 m`
//   multiplayer region `(rs, ru)`, and rim-wall distance.
import { absS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

/** Canonical query flag enabling Live Habitat & Microgravity Flight Telemetry. */
export const HABITAT_TELEMETRY_FLAG = 'habitat-telemetry';

/** Collision-free keyboard shortcut (`Alt+Shift+Y`) toggling the expanded telemetry strip. */
export const HABITAT_TELEMETRY_TOGGLE_KEY = 'KeyY';

/** CustomEvent dispatched on `document` whenever telemetry updates or expands/collapses. */
export const HABITAT_TELEMETRY_EVENT = 'arcward:habitat-telemetry';

/** Level-5 multiplayer region tile edge in metres (`2,048 m`). */
export const LEVEL5_REGION_EDGE_M = 2_048;

const STANDARD_G_MPS2 = 9.80665;

export type MicrogravityZone = 'surface' | 'low-g' | 'micro-g' | 'zero-g';

export interface StripBadge {
  readonly kind: 'continuous' | 'land' | 'window';
  readonly index: number;
  readonly total: number;
  readonly label: string;
}

export interface HabitatTelemetrySnapshot {
  readonly isCylinder: boolean;
  readonly ringName: string;
  readonly altitudeM: number;
  readonly aglM: number;
  readonly speedMps: number;
  readonly spinwardSpeedMps: number;
  /** Distance to nearest end-cap (`ends === 'caps'`) or rim wall (`ends !== 'caps'`), metres. */
  readonly boundaryDistM: number;
  readonly effectiveGravityG: number;
  readonly zeroGFactor: number;
  readonly microgravityZone: MicrogravityZone;
  readonly stripBadge: StripBadge;
  readonly region: { readonly rs: number; readonly ru: number };
}

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(v, 1);
}

/** True iff `spec` describes a closed O'Neill cylinder (`ends === 'caps'`). */
export function isCylinderSpec(spec: Pick<RingSpec, 'ends'> | null | undefined): boolean {
  return spec?.ends === 'caps';
}

/**
 * Resolves the alternating Land/Window pair count using `#3109`/`#3112` convention:
 * - `bands <= 1` or open ring -> `0` (Option A continuous land)
 * - even `bands >= 2` (e.g. `bands = 6`) -> `bands / 2` (`3` land + `3` window strips)
 * - defensive odd `bands >= 3` -> `bands`
 */
export function cylinderBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 1) return 0;
  const n = Math.floor(raw);
  if (n % 2 === 0) return Math.min(12, n / 2);
  return Math.min(12, n);
}

/** Classifies the current circumferential position `absSM` into Land Strip / Window Strip `k/N`. */
export function resolveStripBadge(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM'> | null | undefined,
  absSM: number,
): StripBadge {
  const pairs = cylinderBandPairs(spec);
  if (pairs <= 0 || !spec || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
    return { kind: 'continuous', index: 0, total: 0, label: 'Continuous Land' };
  }
  const f = floorMod(Number.isFinite(absSM) ? absSM : 0, spec.circumferenceM) / spec.circumferenceM;
  const scaled = f * pairs;
  const pairIdx = Math.min(pairs - 1, Math.max(0, Math.floor(scaled)));
  const phase = scaled - Math.floor(scaled);
  const k = pairIdx + 1;
  if (phase < 0.5) {
    return { kind: 'land', index: k, total: pairs, label: `Land Strip ${k}/${pairs}` };
  }
  return { kind: 'window', index: k, total: pairs, label: `Window Strip ${k}/${pairs}` };
}

/**
 * Computes effective centrifugal gravity in standard `g`:
 * `g(h, v_s) = g_0 * clamp(1 - h / R, 0, 1) * max(0, 1 + v_s / v_rim)^2` on cylinders,
 * and constant `g_0` on open rings.
 */
export function computeEffectiveGravityG(
  spec: Pick<RingSpec, 'ends' | 'gravityG' | 'radiusM' | 'spinMps'> | null | undefined,
  altitudeM: number,
  spinwardSpeedMps = 0,
): { readonly effectiveGravityG: number; readonly zeroGFactor: number } {
  const g0 =
    spec &&
    typeof spec.gravityG === 'number' &&
    Number.isFinite(spec.gravityG) &&
    spec.gravityG >= 0
      ? spec.gravityG
      : 1;
  if (!isCylinderSpec(spec) || !spec) {
    return { effectiveGravityG: g0, zeroGFactor: 0 };
  }
  const R = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 3_200;
  const h = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;
  const radialFrac = clamp01(1 - h / R);
  const zeroGFactor = clamp01(1 - radialFrac);
  const vRim =
    typeof spec.spinMps === 'number' && Number.isFinite(spec.spinMps) && spec.spinMps > 0
      ? spec.spinMps
      : Math.sqrt(Math.max(1e-6, g0 * STANDARD_G_MPS2 * R));
  const vs = Number.isFinite(spinwardSpeedMps) ? spinwardSpeedMps : 0;
  const spinFactor = Math.max(0, 1 + vs / vRim);
  const effG = g0 * radialFrac * spinFactor * spinFactor;
  return {
    effectiveGravityG: Math.round(effG * 1_000) / 1_000,
    zeroGFactor: Math.round(zeroGFactor * 1_000) / 1_000,
  };
}

/** Classifies normalized `zeroGFactor` (`0` ground -> `1` axis) into readable microgravity zones. */
export function classifyMicrogravityZone(zeroGFactor: number): MicrogravityZone {
  const z = clamp01(zeroGFactor);
  if (z >= 0.96) return 'zero-g';
  if (z >= 0.75) return 'micro-g';
  if (z >= 0.25) return 'low-g';
  return 'surface';
}

/** Computes exact wrap-safe Level-5 (`2,048 m`) multiplayer region coordinates `(rs, ru)`. */
export function computeLevel5Region(
  pos: Readonly<RingPos>,
  circumferenceM: number,
): { readonly rs: number; readonly ru: number } {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return { rs: 0, ru: 0 };
  }
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(pos.ts0, tilesPerRing) : 0;
  const rawS = wrappedTs0 * TILE_BASE_M + (Number.isFinite(pos.s) ? pos.s : 0);
  const wrappedS = Number.isFinite(rawS) ? floorMod(rawS, circumferenceM) : 0;
  const regionsAround = Math.max(1, Math.round(circumferenceM / LEVEL5_REGION_EDGE_M));
  const rs = floorMod(Math.floor(wrappedS / LEVEL5_REGION_EDGE_M), regionsAround);
  const ru = Math.floor((Number.isFinite(pos.u) ? pos.u : 0) / LEVEL5_REGION_EDGE_M);
  return { rs: rs === 0 ? 0 : rs, ru: ru === 0 ? 0 : ru };
}

/** Computes a complete habitat & flight telemetry snapshot for the current ring and pose. */
export function computeHabitatTelemetry(
  spec: RingSpec | null | undefined,
  pos: Readonly<RingPos>,
  velocity: { readonly vs: number; readonly vu: number; readonly vh: number },
  groundH?: number,
): HabitatTelemetrySnapshot {
  const isCyl = isCylinderSpec(spec);
  const h = Number.isFinite(pos.h) ? pos.h : 0;
  const aglM =
    typeof groundH === 'number' && Number.isFinite(groundH)
      ? Math.max(0, h - groundH)
      : Math.max(0, h);
  const vs = Number.isFinite(velocity.vs) ? velocity.vs : 0;
  const vu = Number.isFinite(velocity.vu) ? velocity.vu : 0;
  const vh = Number.isFinite(velocity.vh) ? velocity.vh : 0;
  const speedMps = Math.round(Math.hypot(vs, vu, vh) * 10) / 10;

  const halfW = spec && Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM * 0.5 : 0;
  const uAbs = Number.isFinite(pos.u) ? Math.abs(pos.u) : 0;
  const boundaryDistM = Math.max(0, Math.round(halfW - uAbs));

  const { effectiveGravityG, zeroGFactor } = computeEffectiveGravityG(spec, h, vs);
  const microgravityZone = classifyMicrogravityZone(zeroGFactor);
  const circ = spec && Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 262_144;
  const stripBadge = resolveStripBadge(spec, absS(pos));
  const region = computeLevel5Region(pos, circ);

  return {
    isCylinder: isCyl,
    ringName: spec?.name ?? 'ring',
    altitudeM: Math.round(h * 10) / 10,
    aglM: Math.round(aglM * 10) / 10,
    speedMps,
    spinwardSpeedMps: Math.round(vs * 10) / 10,
    boundaryDistM,
    effectiveGravityG,
    zeroGFactor,
    microgravityZone,
    stripBadge,
    region,
  };
}

/** Formats distances compactly (`850 m` / `14.2 km`). */
export function formatDistanceM(metres: number): string {
  if (!Number.isFinite(metres) || metres < 0) return '0 m';
  if (metres >= 10_000) return `${(metres / 1_000).toFixed(1)} km`;
  if (metres >= 1_000) return `${(metres / 1_000).toFixed(2)} km`;
  return `${Math.round(metres)} m`;
}

interface KeyLikeEvent {
  readonly code?: string;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
  composedPath?: () => unknown[];
}

function isEditableNode(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.getAttribute === 'function') {
    const role = el.getAttribute('role');
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
    const ce = el.getAttribute('contenteditable');
    if (ce !== null && ce !== 'false') return true;
  }
  return false;
}

/**
 * Guards collision-free `Alt+Shift+Y` toggle against bare `KeyY` (`artifacts`), `Shift+Y`
 * (`sky-patrol`), Ctrl/Meta combos, IME composition, repeat, editable controls (including Shadow DOM),
 * open modal dialogs, and Clean View (`.aw-ui.aw-clean`).
 */
export function shouldToggleHabitatTelemetry(
  ev: KeyLikeEvent,
  doc?: Pick<Document, 'querySelector'> | null,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) {
    return false;
  }
  if (ev.code !== HABITAT_TELEMETRY_TOGGLE_KEY) return false;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;

  if (isEditableNode(ev.target)) return false;
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      for (let i = 0; i < path.length; i++) {
        if (isEditableNode(path[i])) return false;
      }
    } catch {
      // Ignore synthetic path errors.
    }
  }

  if (doc && typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') !== null) return false;
      if (doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') !== null) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

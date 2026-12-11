// Ring faults and repair sets (task `contract-ring-faults`, design 55 / idea G5).
// Pure contracts: types, constants, validation guards and compact set helpers. No behaviour.
import type { RingPos } from './coords.ts';

/** Stable, URL-safe identifier of one fault within a ring (`1..64` chars). */
export type RingFaultId = string;

const RING_FAULT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

/** Kinds of structural or lighting fault a ring may carry (design 55). */
export type RingFaultKind = 'light-segment' | 'shadow-plate' | 'transit-line';

/** Ordered list of all `RingFaultKind` values. */
export const RING_FAULT_KINDS = [
  'light-segment',
  'shadow-plate',
  'transit-line',
] as const satisfies readonly RingFaultKind[];

/** Stable numeric id for each fault kind. Never renumber; only add. */
export const RING_FAULT_KIND_IDS = {
  'light-segment': 0,
  'shadow-plate': 1,
  'transit-line': 2,
} as const satisfies Record<RingFaultKind, number>;

/** Steady lighting condition imposed by a stalled shadow plate on its affected province. */
export type RingFaultPlateState = 'permanent-day' | 'permanent-night';

/** Ordered list of all `RingFaultPlateState` values. */
export const RING_FAULT_PLATE_STATES = [
  'permanent-day',
  'permanent-night',
] as const satisfies readonly RingFaultPlateState[];

/**
 * Stretch of the ring affected by a fault, expressed in normalised circumference units
 * (`s / C`) so spans wrap across `0` without ambiguity and stay independent of ring scale.
 */
export interface RingFaultSpan {
  /** Starting fraction along the ring circumference, in `[0, 1)`. */
  readonly startNorm: number;
  /** Affected fraction of the ring circumference, in `(0, 1]`. Wraps modulo 1. */
  readonly lengthNorm: number;
  /** Optional 0-based segment index for Scheme C artificial-light faults. */
  readonly segmentIndex?: number;
  /** Optional 0-based plate index for Scheme A shadow-plate faults. */
  readonly plateIndex?: number;
  /** Optional stalled-plate lighting outcome (`permanent-day` or `permanent-night`). */
  readonly plateState?: RingFaultPlateState;
}

/** How a player reaches a fault's repair site in the world (design 55). */
export type RingFaultAccess = 'foundation' | 'rim' | 'cave' | 'transit' | 'surface';

/** Ordered list of all `RingFaultAccess` values. */
export const RING_FAULT_ACCESS_KINDS = [
  'foundation',
  'rim',
  'cave',
  'transit',
  'surface',
] as const satisfies readonly RingFaultAccess[];

/** World location and access path where repair work on a fault is performed. */
export interface RingFaultSite {
  readonly pos: RingPos;
  readonly access: RingFaultAccess;
  /** Optional work-zone arrival radius in metres (positive finite number). */
  readonly radiusM?: number;
}

/** One deterministic fault on a ring, with its affected span, work cost, and repair site. */
export interface RingFault {
  readonly id: RingFaultId;
  readonly kind: RingFaultKind;
  readonly span: RingFaultSpan;
  /** Total repair work units required to clear this fault (positive finite number). */
  readonly workNeeded: number;
  readonly site: RingFaultSite;
}

/**
 * Compact set of repaired fault ids for a ring.
 *
 * Absent (`undefined`) and an empty `RepairSet` (`size === 0`) are equivalent: no faults
 * have been repaired. Survives `structuredClone` natively; use `repairSetToArray` /
 * `parseRepairSet` for JSON saves and network payloads.
 */
export type RepairSet = ReadonlySet<RingFaultId>;

/** Shared empty `RepairSet` sentinel; equivalent to omitting `repairs`. */
export const EMPTY_REPAIR_SET: RepairSet = new Set<RingFaultId>();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteRingPos(value: unknown): value is RingPos {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.ts0 === 'number' &&
    Number.isFinite(value.ts0) &&
    typeof value.s === 'number' &&
    Number.isFinite(value.s) &&
    typeof value.u === 'number' &&
    Number.isFinite(value.u) &&
    typeof value.h === 'number' &&
    Number.isFinite(value.h)
  );
}

/** True when `value` is a valid non-empty, URL-safe `RingFaultId`. */
export function isRingFaultId(value: unknown): value is RingFaultId {
  return typeof value === 'string' && RING_FAULT_ID_RE.test(value);
}

/** True when `value` is one of the known `RingFaultKind` literals. */
export function isRingFaultKind(value: unknown): value is RingFaultKind {
  return value === 'light-segment' || value === 'shadow-plate' || value === 'transit-line';
}

/** True when `value` is a well-formed `RingFaultSpan` with finite, in-range fields. */
export function isRingFaultSpan(value: unknown): value is RingFaultSpan {
  if (!isPlainObject(value)) return false;
  const { startNorm, lengthNorm, segmentIndex, plateIndex, plateState } = value;
  if (typeof startNorm !== 'number' || !Number.isFinite(startNorm)) return false;
  if (startNorm < 0 || startNorm >= 1) return false;
  if (typeof lengthNorm !== 'number' || !Number.isFinite(lengthNorm)) return false;
  if (lengthNorm <= 0 || lengthNorm > 1) return false;
  if (segmentIndex !== undefined) {
    if (typeof segmentIndex !== 'number' || !Number.isSafeInteger(segmentIndex) || segmentIndex < 0)
      return false;
  }
  if (plateIndex !== undefined) {
    if (typeof plateIndex !== 'number' || !Number.isSafeInteger(plateIndex) || plateIndex < 0)
      return false;
  }
  if (plateState !== undefined) {
    if (plateState !== 'permanent-day' && plateState !== 'permanent-night') return false;
  }
  return true;
}

/** True when `value` is a well-formed `RingFaultSite` with finite coordinates and known access. */
export function isRingFaultSite(value: unknown): value is RingFaultSite {
  if (!isPlainObject(value)) return false;
  if (!isFiniteRingPos(value.pos)) return false;
  const { access, radiusM } = value;
  if (
    access !== 'foundation' &&
    access !== 'rim' &&
    access !== 'cave' &&
    access !== 'transit' &&
    access !== 'surface'
  ) {
    return false;
  }
  if (radiusM !== undefined) {
    if (typeof radiusM !== 'number' || !Number.isFinite(radiusM) || radiusM <= 0) return false;
  }
  return true;
}

/** True when `value` is a well-formed `RingFault`. */
export function isRingFault(value: unknown): value is RingFault {
  if (!isPlainObject(value)) return false;
  return (
    isRingFaultId(value.id) &&
    isRingFaultKind(value.kind) &&
    isRingFaultSpan(value.span) &&
    typeof value.workNeeded === 'number' &&
    Number.isFinite(value.workNeeded) &&
    value.workNeeded > 0 &&
    isRingFaultSite(value.site)
  );
}

/** True when `value` is a `Set` whose entries are all valid `RingFaultId` strings. */
export function isRepairSet(value: unknown): value is RepairSet {
  if (!(value instanceof Set)) return false;
  for (const id of value) {
    if (!isRingFaultId(id)) return false;
  }
  return true;
}

/** Builds a validated, deduplicated `RepairSet` from an iterable of fault ids. Throws `RangeError` on invalid ids. */
export function createRepairSet(ids?: Iterable<RingFaultId>): RepairSet {
  const out = new Set<RingFaultId>();
  if (ids === undefined) return out;
  for (const id of ids) {
    if (!isRingFaultId(id)) {
      throw new RangeError(`Invalid RingFaultId: ${String(id)}`);
    }
    out.add(id);
  }
  return out;
}

/** Parses a JSON-compatible array of fault ids into a `RepairSet`, or returns `null` if malformed. */
export function parseRepairSet(value: unknown): RepairSet | null {
  if (!Array.isArray(value)) return null;
  const out = new Set<RingFaultId>();
  for (let i = 0; i < value.length; i++) {
    const id = value[i];
    if (!isRingFaultId(id)) return null;
    out.add(id);
  }
  return out;
}

/** Serialises a `RepairSet` (or `undefined`) into a canonical lexicographically sorted array. */
export function repairSetToArray(repairs?: RepairSet): RingFaultId[] {
  if (!repairs || repairs.size === 0) return [];
  return Array.from(repairs).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** True when `repairs` is absent (`undefined`) or empty (`size === 0`). */
export function isRepairSetEmpty(repairs?: RepairSet): boolean {
  return repairs === undefined || repairs.size === 0;
}

/** True when `faultId` is present in `repairs` (`false` when absent or empty). */
export function isFaultRepaired(repairs: RepairSet | undefined, faultId: RingFaultId): boolean {
  return repairs?.has(faultId) ?? false;
}

/** Set equality on `RepairSet`, treating absent (`undefined`) and empty sets as equal. */
export function repairSetEquals(a?: RepairSet, b?: RepairSet): boolean {
  const aSize = a?.size ?? 0;
  const bSize = b?.size ?? 0;
  if (aSize !== bSize) return false;
  if (aSize === 0) return true;
  for (const id of a as RepairSet) {
    if (!(b as RepairSet).has(id)) return false;
  }
  return true;
}

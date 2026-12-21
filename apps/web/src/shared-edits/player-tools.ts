// Shared-world bridge helpers connecting local `?flags=building` and `?flags=digging`
// controls with `?flags=shared-edits` on `/w/<ring>` (never uploading private `/r/` saves
// or re-exporting remote deltas, #6195).
import { parseFlags, type RingPos } from '@arcward/core';
import type { BuildingPartKind } from '@arcward/sim';
import type { VolumeBrushOp } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { isSharedWorldPath, resolveWindowPathname } from '../shared-world/pathname.ts';
import {
  type BuildMaterial,
  type BuildPartKind,
  chunkAndRegionForPos,
  type DigEditPayload,
  SHARED_EDIT_MAX_DIG_RADIUS_M,
  SHARED_EDIT_MIN_DIG_RADIUS_M,
  SHARED_EDITS_DELTA_EVENT,
  SHARED_EDITS_OP_EVENT,
  type SharedEditDeltaEventDetail,
  type SharedEditOpInput,
  type SharedEditOverlayEntry,
} from './types.ts';

type DigFillMaterial = Extract<VolumeBrushOp, { readonly kind: 'fill' }>['material'];

const SHARED_TOOL_OP_PREFIX_MAX = 64;
const MAX_PREMOUNT_OPS = 64;

interface SharedEditsHostAdapter {
  readonly ringKey: () => string;
  readonly authorId: () => string;
  readonly verifiedAuthorId: () => string | null;
  readonly activeOps: () => readonly SharedEditOverlayEntry[];
  readonly submitEdit: (input: SharedEditOpInput) => void;
}

interface SharedEditsDocHub {
  host: SharedEditsHostAdapter | null;
  readonly preMountOps: Array<{ readonly ringKey: string; readonly op: SharedEditOpInput }>;
}

const docHubs = new WeakMap<object, SharedEditsDocHub>();
let idCounter = 1;

function getDocHub(doc: object): SharedEditsDocHub {
  let hub = docHubs.get(doc);
  if (!hub) {
    hub = { host: null, preMountOps: [] };
    docHubs.set(doc, hub);
  }
  return hub;
}

function resolveWindowSearch(): string {
  try {
    if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
      return window.location.search;
    }
    if (typeof globalThis.location?.search === 'string') {
      return globalThis.location.search;
    }
  } catch {
    // Ignore inaccessible location in headless/restricted environments.
  }
  return '';
}

function isOptedOut(tokens: ReadonlySet<string>, name: string): boolean {
  return tokens.has(`no-${name}`) || tokens.has(`-${name}`);
}

/**
 * True when `/w/<ring>` shared-world mode is active and `shared-edits` / `shared-worlds`
 * have not been opted out via flags.
 */
export function isSharedEditsBridgeActive(
  app: { readonly address?: Partial<App['address']> | null } | null | undefined,
  opts: {
    readonly pathname?: string;
    readonly search?: string;
    readonly sharedMode?: boolean;
  } = {},
): boolean {
  if (opts.sharedMode !== undefined) return Boolean(opts.sharedMode);
  const pathname = opts.pathname ?? resolveWindowPathname();
  const isShared = app?.address?.shared === true || isSharedWorldPath(pathname);
  if (!isShared) return false;

  const requested = new Set<string>(parseFlags(opts.search ?? resolveWindowSearch()));
  if (Array.isArray(app?.address?.flags)) {
    for (const token of app.address.flags) {
      if (typeof token === 'string' && token.length > 0) requested.add(token);
    }
  }
  return !isOptedOut(requested, 'shared-edits') && !isOptedOut(requested, 'shared-worlds');
}

function randomShortSuffix(): string {
  try {
    const c = globalThis.crypto;
    if (c && typeof c.getRandomValues === 'function') {
      const buf = new Uint32Array(2);
      c.getRandomValues(buf);
      return `${((buf[0] ?? 0) >>> 0).toString(36)}${((buf[1] ?? 0) >>> 0).toString(36)}`.slice(
        0,
        8,
      );
    }
  } catch {
    // Fall back to counter + timestamp below.
  }
  return Math.abs(Date.now()).toString(36).slice(-6);
}

/** Generates a collector-valid `entityId` (`<= 64` chars matching `ID_RE`) for shared build/dig ops. */
export function createSharedToolEntityId(prefix: 'bld' | 'dig'): string {
  const seq = (idCounter++).toString(36);
  return `${prefix}-${randomShortSuffix()}-${seq}`.slice(0, SHARED_TOOL_OP_PREFIX_MAX);
}

/** Generates a unique `clientOpId` (`<= 64` chars matching `ID_RE`) for idempotent submission & rollback matching. */
export function createSharedClientOpId(prefix: 'bld' | 'dig'): string {
  const seq = (idCounter++).toString(36);
  return `op-${prefix}-${randomShortSuffix()}-${seq}`.slice(0, SHARED_TOOL_OP_PREFIX_MAX);
}

/** Registers the active `shared-edits` controller on `doc`, flushing any pre-mount ops & notifying tool listeners. */
export function registerSharedEditsHost(
  doc: Pick<Document, 'dispatchEvent'> | null | undefined,
  host: SharedEditsHostAdapter,
): () => void {
  if (!doc || typeof doc !== 'object') return () => {};
  const hub = getDocHub(doc);
  hub.host = host;

  const currentRingKey = host.ringKey();
  const buffered = hub.preMountOps.splice(0);
  for (const item of buffered) {
    if (!item.ringKey || !currentRingKey || item.ringKey === currentRingKey) {
      try {
        host.submitEdit(item.op);
      } catch {
        // Isolate pre-mount flush failures.
      }
    }
  }

  // Notify any tool bridges that mounted before `shared-edits` finished lazy loading.
  dispatchDeltaSyncHint(doc, currentRingKey, host.activeOps().length);

  return () => {
    if (hub.host === host) {
      hub.host = null;
      dispatchDeltaSyncHint(doc, host.ringKey(), 0);
    }
  };
}

function dispatchDeltaSyncHint(
  doc: Pick<Document, 'dispatchEvent'>,
  ringKey: string,
  activeCount: number,
): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  const detail: SharedEditDeltaEventDetail = {
    reason: 'filter',
    ringKey,
    activeCount,
  };
  try {
    const Ev = typeof CustomEvent === 'function' ? CustomEvent : null;
    doc.dispatchEvent(
      Ev
        ? new Ev(SHARED_EDITS_DELTA_EVENT, { detail })
        : ({ type: SHARED_EDITS_DELTA_EVENT, detail } as unknown as Event),
    );
  } catch {
    // Isolate synthetic document dispatch errors.
  }
}

/** Returns true when `entry` belongs to the active local author on `doc` (including after reload). */
export function isLocalSharedAuthor(
  doc: object | null | undefined,
  entry: Pick<SharedEditOverlayEntry, 'authorId' | 'state'>,
): boolean {
  if (entry.state === 'pending') return true;
  if (!doc || typeof doc !== 'object') return false;
  const hub = docHubs.get(doc);
  if (!hub?.host) return false;
  try {
    const selfId = hub.host.authorId();
    return Boolean(selfId && entry.authorId === selfId);
  } catch {
    return false;
  }
}

/** Capture ownership never trusts a configured or optimistic author placeholder. */
export function verifiedSharedAuthor(
  doc: object | null | undefined,
  ringKey: string,
): string | null {
  const host = doc && docHubs.get(doc)?.host;
  if (!host || !ringKey || host.ringKey() !== ringKey) return null;
  return host.verifiedAuthorId();
}

/** Returns the current shared-edits active ops snapshot for `ringKey` when a host is registered on `doc`. */
export function readActiveSharedEdits(
  doc: object | null | undefined,
  ringKey: string,
):
  | { readonly available: true; readonly ops: readonly SharedEditOverlayEntry[] }
  | { readonly available: false } {
  if (!doc || typeof doc !== 'object') return { available: false };
  const hub = docHubs.get(doc);
  if (!hub?.host) return { available: false };
  if (ringKey && hub.host.ringKey() !== ringKey) return { available: false };
  try {
    return { available: true, ops: hub.host.activeOps() };
  } catch {
    return { available: false };
  }
}

/**
 * Dispatches `arcward:shared-edits-op` on `doc` and buffers pre-mount ops if `shared-edits`
 * is still dynamically importing on `/w/`. Never called for incoming remote deltas.
 */
export function dispatchSharedToolOp(
  doc: Pick<Document, 'dispatchEvent'> | null | undefined,
  op: SharedEditOpInput,
  ringKey = '',
): void {
  if (!doc || typeof doc !== 'object') return;
  const hub = getDocHub(doc);
  if (!hub.host) {
    if (hub.preMountOps.length >= MAX_PREMOUNT_OPS) hub.preMountOps.shift();
    hub.preMountOps.push({ ringKey, op });
  }
  if (typeof doc.dispatchEvent !== 'function') return;
  try {
    const Ev = typeof CustomEvent === 'function' ? CustomEvent : null;
    doc.dispatchEvent(
      Ev
        ? new Ev(SHARED_EDITS_OP_EVENT, { detail: op })
        : ({ type: SHARED_EDITS_OP_EVENT, detail: op } as unknown as Event),
    );
  } catch {
    // Isolate synthetic document dispatch errors.
  }
}

const LOCAL_TO_SHARED_BUILD: Readonly<
  Partial<
    Record<BuildingPartKind, { readonly partKind: BuildPartKind; readonly material: BuildMaterial }>
  >
> = {
  'stone-wall': { partKind: 'wall', material: 'stone' },
  'timber-beam': { partKind: 'floor', material: 'timber' },
  'roof-slate': { partKind: 'roof', material: 'basalt' },
  'alloy-strut': { partKind: 'pillar', material: 'alloy' },
  'shelter-beacon': { partKind: 'beacon-mount', material: 'alloy' },
};

/** Maps a collector closed-vocabulary `(partKind, material)` to a renderable modular `BuildingPartKind`. */
function sharedToLocalBuildKind(
  partKind: BuildPartKind,
  material?: BuildMaterial,
): BuildingPartKind {
  switch (partKind) {
    case 'beacon-mount':
      return 'shelter-beacon';
    case 'roof':
      return 'roof-slate';
    case 'pillar':
      return 'alloy-strut';
    case 'floor':
    case 'ramp':
    case 'stair':
    case 'foundation':
      return 'timber-beam';
    case 'wall':
    case 'doorway':
    case 'window':
      return material === 'timber' ? 'timber-beam' : 'stone-wall';
  }
}

function normalizeYawDeg(rawDeg: number): number {
  if (!Number.isFinite(rawDeg)) return 0;
  const snapped = Math.round(rawDeg * 10) / 10;
  const wrapped = ((snapped % 360) + 360) % 360;
  return wrapped === 0 ? 0 : wrapped;
}

export function buildingPlaceToSharedOp(opts: {
  readonly kind: BuildingPartKind;
  readonly pos: RingPos;
  readonly yawDeg: number;
  readonly entityId: string;
  readonly clientOpId: string;
  readonly mat?: number;
}): SharedEditOpInput | null {
  if (!Object.hasOwn(LOCAL_TO_SHARED_BUILD, opts.kind) || (opts.mat ?? 0) !== 0) return null;
  const mapped = LOCAL_TO_SHARED_BUILD[opts.kind];
  if (!mapped) return null;
  return {
    kind: 'build',
    action: 'place',
    entityId: opts.entityId,
    clientOpId: opts.clientOpId,
    payload: {
      pos: opts.pos,
      partKind: mapped.partKind,
      material: mapped.material,
      yawDeg: normalizeYawDeg(opts.yawDeg),
    },
  };
}

export function buildingRemoveToSharedOp(opts: {
  readonly pos: RingPos;
  readonly entityId: string;
  readonly circumferenceM: number;
  readonly clientOpId: string;
}): SharedEditOpInput {
  const { chunk, rs, ru } = chunkAndRegionForPos(opts.pos, opts.circumferenceM);
  return {
    kind: 'build',
    action: 'remove',
    entityId: opts.entityId,
    clientOpId: opts.clientOpId,
    chunk,
    rs,
    ru,
    payload: {},
  };
}

interface ParsedSharedBuildPlace {
  readonly entityId: string;
  readonly clientOpId: string;
  readonly authorId: string;
  readonly kind: BuildingPartKind;
  readonly pos: RingPos;
  readonly yawDeg: number;
}

function isFiniteRingPos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const r = pos as Record<string, unknown>;
  return (
    typeof r.ts0 === 'number' &&
    Number.isFinite(r.ts0) &&
    typeof r.s === 'number' &&
    Number.isFinite(r.s) &&
    typeof r.u === 'number' &&
    Number.isFinite(r.u) &&
    typeof r.h === 'number' &&
    Number.isFinite(r.h)
  );
}

export function sharedOpToBuildingPlace(
  entry: SharedEditOverlayEntry,
): ParsedSharedBuildPlace | null {
  if (entry.kind !== 'build' || entry.action !== 'place') return null;
  const p = entry.payload as Record<string, unknown> | undefined;
  if (!p || typeof p !== 'object') return null;
  if (!isFiniteRingPos(p.pos)) return null;
  const partKind = p.partKind;
  if (typeof partKind !== 'string') return null;
  const material = typeof p.material === 'string' ? (p.material as BuildMaterial) : undefined;
  const yawDeg = typeof p.yawDeg === 'number' && Number.isFinite(p.yawDeg) ? p.yawDeg : 0;
  return {
    entityId: entry.entityId,
    clientOpId: entry.clientOpId,
    authorId: entry.authorId,
    kind: sharedToLocalBuildKind(partKind as BuildPartKind, material),
    pos: p.pos,
    yawDeg: normalizeYawDeg(yawDeg),
  };
}

function compareOverlayOrder(a: SharedEditOverlayEntry, b: SharedEditOverlayEntry): number {
  const aSeq = a.seq;
  const bSeq = b.seq;
  if (aSeq !== null && bSeq !== null) {
    if (aSeq !== bSeq) return aSeq - bSeq;
  } else if (aSeq !== null) {
    return -1;
  } else if (bSeq !== null) {
    return 1;
  }
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return a.clientOpId.localeCompare(b.clientOpId);
}

/**
 * Reduces a flat list of `SharedEditOverlayEntry` ops into currently active placed builds
 * keyed by `entityId` in deterministic chronological order.
 */
export function reconcileActiveBuildOps(
  ops: readonly SharedEditOverlayEntry[],
): SharedEditOverlayEntry[] {
  const sorted = ops.filter((op) => op && op.kind === 'build').sort(compareOverlayOrder);
  const byEntity = new Map<string, SharedEditOverlayEntry>();
  for (const op of sorted) {
    if (op.action === 'place') {
      byEntity.set(op.entityId, op);
    } else if (op.action === 'remove') {
      byEntity.delete(op.entityId);
    }
  }
  return Array.from(byEntity.values());
}

/** Orders active `dig` ops chronologically (confirmed `seq` first, then pending `createdAt`). */
export function reconcileActiveDigOps(
  ops: readonly SharedEditOverlayEntry[],
): SharedEditOverlayEntry[] {
  return ops.filter((op) => op && op.kind === 'dig').sort(compareOverlayOrder);
}

function clampDigRadius(radiusM: number): number {
  if (!Number.isFinite(radiusM)) return SHARED_EDIT_MIN_DIG_RADIUS_M;
  return Math.max(SHARED_EDIT_MIN_DIG_RADIUS_M, Math.min(SHARED_EDIT_MAX_DIG_RADIUS_M, radiusM));
}

function clampDigStrength(strength: number | undefined): number {
  if (strength === undefined || !Number.isFinite(strength)) return 1.0;
  return Math.max(0.05, Math.min(1.0, strength));
}

export function volumeBrushOpToSharedOp(opts: {
  readonly op: VolumeBrushOp;
  readonly entityId: string;
  readonly clientOpId: string;
}): SharedEditOpInput {
  const { op } = opts;
  const action =
    op.kind === 'dig'
      ? 'carve'
      : op.kind === 'fill'
        ? 'fill'
        : op.kind === 'flatten'
          ? 'flatten'
          : 'smooth';
  const payload: Record<string, unknown> = {
    pos: op.centre,
    radiusM: clampDigRadius(op.radiusM),
    strength: clampDigStrength(op.strength),
  };
  if (op.kind === 'flatten') {
    payload.targetHM = op.targetHM;
  } else if (op.kind === 'smooth') {
    payload.targetHM = op.centre.h;
  }
  return {
    kind: 'dig',
    action,
    entityId: opts.entityId,
    clientOpId: opts.clientOpId,
    payload,
  };
}

export function sharedOpToVolumeBrushOp(
  entry: SharedEditOverlayEntry,
  fillMaterial: DigFillMaterial,
): VolumeBrushOp | null {
  if (entry.kind !== 'dig') return null;
  const p = entry.payload as Partial<DigEditPayload> | undefined;
  if (!p || typeof p !== 'object' || !isFiniteRingPos(p.pos)) return null;
  const radiusM = clampDigRadius(typeof p.radiusM === 'number' ? p.radiusM : 1.0);
  const strength = clampDigStrength(typeof p.strength === 'number' ? p.strength : 1.0);
  if (entry.action === 'carve') {
    return { kind: 'dig', centre: p.pos, radiusM, strength };
  }
  if (entry.action === 'fill') {
    return { kind: 'fill', centre: p.pos, radiusM, material: fillMaterial, strength };
  }
  if (entry.action === 'flatten') {
    const targetHM =
      typeof p.targetHM === 'number' && Number.isFinite(p.targetHM) ? p.targetHM : p.pos.h;
    return { kind: 'flatten', centre: p.pos, radiusM, targetHM, strength };
  }
  if ((entry.action as string) === 'smooth') {
    return { kind: 'smooth', centre: p.pos, radiusM, strength };
  }
  return null;
}

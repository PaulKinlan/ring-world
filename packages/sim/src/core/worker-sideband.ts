// Private worker-scope sideband message definitions and validators for `startSimWorker`
// (digging port handoff, camera FOV, and trusted private sidekick session / place memory).
import type { RingPos, SidekickId, WorkerScope } from '@arcward/core';
import type { PortLike } from '@arcward/transport';
import type { VolumeBrushOp } from '@arcward/worldgen';

export interface DiggingSimPortMessage {
  readonly __arcwardDiggingSimPort: true;
  readonly port: MessagePort;
}

/** Private sideband message setting the camera's resting field of view without altering `@arcward/core`. */
export interface CameraFovSimMessage {
  readonly __arcwardCameraFov: true;
  /** 16:9 horizontal FOV in degrees (`50..110`, default `80`). */
  readonly fovDeg?: number;
  /** Optional vertical FOV in radians (used if `fovDeg` is omitted). */
  readonly fovRad?: number;
}

export interface TrustedSidekickSession {
  readonly ownerId: string;
  readonly sidekick: SidekickId;
}

/**
 * Private sideband message binding or revoking the trusted local sidekick session (#5761, #5762).
 * Main sends this from the authenticated private session — worker NEVER takes identity from
 * `sidekickSpawn` / `sidekickTask` / `resolveRefs`. Pass `ownerId: null` to revoke.
 */
export interface SidekickSessionSimMessage {
  readonly __arcwardSidekickSession: true;
  readonly ownerId: string | null;
  readonly sidekick?: SidekickId;
}

/** The page requests a reticle pick, never a particular part or build ID. */
export interface SidekickSelectSimMessage extends TrustedSidekickSession {
  readonly __arcwardSidekickSelect: true;
  readonly ringKey: string;
  readonly op: 'select' | 'clear';
}

/** Private sideband message managing world-local named places for the trusted sidekick (#5762). */
export type SidekickPlaceSimMessage =
  | {
      readonly __arcwardSidekickPlace: true;
      readonly op: 'name';
      readonly name: string;
      readonly pos: RingPos;
    }
  | {
      readonly __arcwardSidekickPlace: true;
      readonly op: 'forget';
      readonly name: string;
    }
  | {
      readonly __arcwardSidekickPlace: true;
      readonly op: 'list';
      readonly id?: number;
    };

export type DiggingSimPortPayload = { readonly command?: number; readonly revision?: number } & (
  | { readonly type: 'applyOp'; readonly ringKey?: string; readonly op: VolumeBrushOp }
  | { readonly type: 'undo'; readonly ringKey?: string }
  | { readonly type: 'clear'; readonly ringKey?: string }
  | {
      readonly type: 'restore';
      readonly prepend?: boolean;
      readonly ringKey?: string;
      readonly ops: readonly VolumeBrushOp[];
    }
);

const MAX_SIM_RING_KEY_CHARS = 256;
const MAX_SIDEKICK_ID_CHARS = 128;

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidRingKey(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_SIM_RING_KEY_CHARS;
}

function isValidOwnerId(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_SIDEKICK_ID_CHARS;
}

function isValidSidekickForOwner(ownerId: string, raw: unknown): raw is SidekickId {
  return (
    typeof raw === 'string' &&
    raw.length > ownerId.length + 1 &&
    raw.length <= MAX_SIDEKICK_ID_CHARS &&
    raw.startsWith(`${ownerId}:`) &&
    /^\d+$/.test(raw.slice(ownerId.length + 1))
  );
}

/** Validates and normalizes an authenticated private sidekick session (`null` when revoking/invalid). */
export function normalizeTrustedSidekickSession(
  raw: { readonly ownerId: string | null; readonly sidekick?: SidekickId } | null | undefined,
): TrustedSidekickSession | null {
  if (!raw || raw.ownerId === null || !isValidOwnerId(raw.ownerId)) return null;
  const sidekick = raw.sidekick ?? `${raw.ownerId}:1`;
  if (!isValidSidekickForOwner(raw.ownerId, sidekick)) return null;
  return { ownerId: raw.ownerId, sidekick };
}

/** Type guard identifying private `__arcwardDiggingSimPort` handoff messages. */
export function isDiggingSimPortMessage(value: unknown): value is DiggingSimPortMessage {
  if (!isPlainRecord(value)) return false;
  if (ownProp(value, '__arcwardDiggingSimPort') !== true) return false;
  const port = ownProp(value, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

export function isServerOffsetMessage(
  value: unknown,
): value is { __arcwardServerOffsetMs: number } {
  return isPlainRecord(value) && Number.isFinite(ownProp(value, '__arcwardServerOffsetMs'));
}

/** Type guard identifying private `__arcwardCameraFov` sideband messages. */
export function isCameraFovSimMessage(value: unknown): value is CameraFovSimMessage {
  if (!isPlainRecord(value)) return false;
  if (ownProp(value, '__arcwardCameraFov') !== true) return false;
  const fovDeg = ownProp(value, 'fovDeg');
  const fovRad = ownProp(value, 'fovRad');
  return (
    (typeof fovDeg === 'number' && Number.isFinite(fovDeg)) ||
    (typeof fovRad === 'number' && Number.isFinite(fovRad))
  );
}

/** Type guard identifying private `__arcwardSidekickSession` trusted session messages (#5761). */
export function isSidekickSessionSimMessage(value: unknown): value is SidekickSessionSimMessage {
  if (!isPlainRecord(value)) return false;
  if (ownProp(value, '__arcwardSidekickSession') !== true) return false;
  const ownerId = ownProp(value, 'ownerId');
  if (ownerId === null) return true;
  if (!isValidOwnerId(ownerId)) return false;
  const sidekick = ownProp(value, 'sidekick');
  return sidekick === undefined || isValidSidekickForOwner(ownerId, sidekick);
}

export function isSidekickSelectSimMessage(value: unknown): value is SidekickSelectSimMessage {
  if (!isPlainRecord(value) || ownProp(value, '__arcwardSidekickSelect') !== true) return false;
  const owner = ownProp(value, 'ownerId');
  const op = ownProp(value, 'op');
  return (
    (op === 'select' || op === 'clear') &&
    isValidOwnerId(owner) &&
    isValidSidekickForOwner(owner, ownProp(value, 'sidekick')) &&
    isValidRingKey(ownProp(value, 'ringKey'))
  );
}

/** Type guard identifying private `__arcwardSidekickPlace` place-memory messages (#5762). */
export function isSidekickPlaceSimMessage(value: unknown): value is SidekickPlaceSimMessage {
  if (!isPlainRecord(value)) return false;
  if (ownProp(value, '__arcwardSidekickPlace') !== true) return false;
  const op = ownProp(value, 'op');
  if (op === 'list') {
    const id = ownProp(value, 'id');
    return id === undefined || (typeof id === 'number' && Number.isSafeInteger(id));
  }
  const name = ownProp(value, 'name');
  if (typeof name !== 'string' || name.length === 0 || name.length > 48) return false;
  if (op === 'forget') return true;
  if (op !== 'name') return false;
  const pos = ownProp(value, 'pos');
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

export function sanitizeDigSimPayload(raw: unknown): DiggingSimPortPayload | null {
  if (!isPlainRecord(raw)) return null;
  const type = ownProp(raw, 'type');
  const rk = ownProp(raw, 'ringKey');
  if (rk !== undefined && !isValidRingKey(rk)) return null;
  const command = ownProp(raw, 'command');
  const revision = ownProp(raw, 'revision');
  const ringKeyOpt = {
    ...(rk !== undefined ? { ringKey: rk } : {}),
    ...(typeof command === 'number' &&
    Number.isSafeInteger(command) &&
    typeof revision === 'number' &&
    Number.isSafeInteger(revision)
      ? { command, revision }
      : {}),
  };
  if (type === 'undo' || type === 'clear') {
    return { type, ...ringKeyOpt };
  }
  if (type === 'applyOp') {
    const op = ownProp(raw, 'op');
    if (!isPlainRecord(op)) return null;
    return { type: 'applyOp', ...ringKeyOpt, op: op as unknown as VolumeBrushOp };
  }
  if (type === 'restore') {
    const ops = ownProp(raw, 'ops');
    if (!Array.isArray(ops)) return null;
    return {
      type: 'restore',
      ...ringKeyOpt,
      ops: ops as VolumeBrushOp[],
      ...(ownProp(raw, 'prepend') === true ? { prepend: true } : {}),
    };
  }
  return null;
}

/** Wraps a `WorkerScope` as a `PortLike` that filters out private worker sideband messages. */
export function createChannelPortSkippingSideband(scope: WorkerScope): PortLike {
  const rawScope = scope as unknown as PortLike;
  const wrappedMap = new Map<(ev: MessageEvent) => void, (ev: MessageEvent) => void>();
  return {
    postMessage(msg: unknown, transfer?: Transferable[]) {
      if (transfer) rawScope.postMessage(msg, transfer);
      else rawScope.postMessage(msg);
    },
    addEventListener(type: 'message', listener: (ev: MessageEvent) => void) {
      const wrapped = (ev: MessageEvent) => {
        if (
          isDiggingSimPortMessage(ev?.data) ||
          isCameraFovSimMessage(ev?.data) ||
          isServerOffsetMessage(ev?.data) ||
          isSidekickSessionSimMessage(ev?.data) ||
          isSidekickSelectSimMessage(ev?.data) ||
          isSidekickPlaceSimMessage(ev?.data)
        ) {
          return;
        }
        listener(ev);
      };
      wrappedMap.set(listener, wrapped);
      rawScope.addEventListener?.(type, wrapped);
    },
    removeEventListener(type: 'message', listener: (ev: MessageEvent) => void) {
      const wrapped = wrappedMap.get(listener);
      if (wrapped) {
        wrappedMap.delete(listener);
        rawScope.removeEventListener?.(type, wrapped);
      } else {
        rawScope.removeEventListener?.(type, listener);
      }
    },
    start: typeof rawScope.start === 'function' ? () => rawScope.start?.() : undefined,
  };
}

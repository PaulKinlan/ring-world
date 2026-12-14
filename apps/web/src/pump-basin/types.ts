// Zero-`@arcward/core` MessagePort and persistence types for `?flags=pump-basin` (#5988).
import type { RingKey, TileData } from '@arcward/core';
import {
  PUMP_BASIN_STORAGE_PREFIX,
  type PumpBasinSnapshot,
  type PumpBasinView,
} from '@arcward/sim';

export interface PumpBasinRenderPortMessage {
  readonly __arcwardPumpBasinPort: true;
  readonly port: MessagePort;
}

export interface PumpBasinSimPortMessage {
  readonly __arcwardPumpBasinSimPort: true;
  readonly port: MessagePort;
}

export type PumpBasinRenderPortPayload =
  | {
      readonly type: 'syncTiles';
      readonly ringKey: RingKey;
      readonly tiles: readonly TileData[];
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export type PumpBasinSimPortPayload =
  | {
      readonly type: 'importSnapshot';
      readonly ringKey: RingKey;
      readonly snapshot: unknown;
    }
  | {
      readonly type: 'performStep';
    }
  | {
      readonly type: 'pollState';
    };

export interface PumpBasinSimStateMessage {
  readonly type: 'stateSync';
  readonly ringKey: RingKey;
  readonly view: PumpBasinView | null;
  readonly snapshot: PumpBasinSnapshot | null;
}

/** Local storage key for one ring's compact pump basin repair & hydraulic fill snapshot. */
export function storageKeyForPumpBasin(key: RingKey | string): string {
  return `${PUMP_BASIN_STORAGE_PREFIX}${key}`;
}

export interface PumpBasinStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function isPumpBasinRenderPortMessage(value: unknown): value is PumpBasinRenderPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (!Object.hasOwn(rec, '__arcwardPumpBasinPort') || rec.__arcwardPumpBasinPort !== true) {
    return false;
  }
  const port = Object.hasOwn(rec, 'port') ? rec.port : undefined;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

export function isPumpBasinSimPortMessage(value: unknown): value is PumpBasinSimPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (!Object.hasOwn(rec, '__arcwardPumpBasinSimPort') || rec.__arcwardPumpBasinSimPort !== true) {
    return false;
  }
  const port = Object.hasOwn(rec, 'port') ? rec.port : undefined;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

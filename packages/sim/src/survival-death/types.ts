// Shared types and constants for opt-in M5 Survival Death (`?flags=survival`, #5965).
import type { RingPos } from '@arcward/core';
import type { World } from '../core/types.ts';
import type { InventoryPack } from '../inventory/public.ts';

/** Per-tick CPU budget ceiling for steady-state `survival-death` system ticks (ms). */
export const BUDGET_DEATH_TICK_MS = 0.02;

export const SURVIVAL_DEATH_EVENT = 'survival.death';
export const DROPPED_PACK_SNAPSHOT_VERSION = 1;
export const DEFAULT_DEATH_OWNER = 'local';
export const MAX_DROPPED_PACK_ITEMS = 64;

/** Cause recorded on `obs.event('survival.death', { cause, address })`. */
export type DeathCause = 'thirst' | 'hunger' | 'cold' | 'air' | 'fall' | 'hazard';

/** Structural catalog item entry compatible with `@arcward/content` `SurvivalItemDef` (`worn?: boolean`). */
export interface DeathCatalogItemInput {
  readonly id: string;
  readonly label?: string;
  readonly kind?: string;
  readonly unitWeightKg?: number;
  readonly weightKg?: number;
  readonly maxStack?: number;
  readonly worn?: boolean;
}

/** Structural catalog accepted by death/pickup calls (matches `loadSurvivalItems()` output). */
export type DeathCatalogLike =
  | readonly DeathCatalogItemInput[]
  | { readonly items: readonly DeathCatalogItemInput[] }
  | ReadonlyMap<string, DeathCatalogItemInput>
  | Readonly<Record<string, DeathCatalogItemInput>>;

export interface DroppedPackItem {
  readonly itemId: string;
  readonly count: number;
}

export interface DroppedPack {
  readonly id: string;
  readonly owner: string;
  readonly pos: RingPos;
  readonly items: readonly DroppedPackItem[];
  readonly createdS: number;
}

/** View message marker shape mirrored with `@arcward/core`'s `SimToMain` `'view'` message. */
export interface DroppedPackMarker {
  readonly pos: RingPos;
}

export interface DroppedPackWorldSnapshot {
  readonly v: number;
  readonly ringKey: string;
  readonly nextDeathSeq: number;
  readonly ownerId: string;
  readonly pack: DroppedPack | null;
  readonly lastCause: DeathCause | null;
}

export interface DropPackOnDeathOptions {
  readonly owner?: string;
  readonly cause?: DeathCause;
  readonly catalog?: DeathCatalogLike;
  readonly wornItemIds?: ReadonlySet<string> | readonly string[];
  readonly pack?: InventoryPack;
  readonly nowS?: number;
  readonly address?: string;
}

export interface WakeFromBlackoutOptions {
  readonly wakePoint?: Readonly<RingPos>;
  readonly resolveWakePoint?: (world: World) => RingPos;
}

export interface BlackoutOptions extends DropPackOnDeathOptions, WakeFromBlackoutOptions {}

export interface BlackoutResult {
  readonly died: boolean;
  readonly cause: DeathCause | null;
  readonly droppedPack: DroppedPack | null;
  readonly wakePos: RingPos | null;
  readonly keptWornCount: number;
  readonly droppedItemCount: number;
  readonly address: string;
}

export interface PickUpDroppedPackOptions {
  readonly pack?: InventoryPack;
  readonly catalog?: DeathCatalogLike;
}

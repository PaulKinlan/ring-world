// Public lazy-loaded entrypoint for `?flags=gear` (Wave M5-C Gear Progression & Station Repair).
import type { App } from '../app.ts';
import {
  createGearBridge,
  type GearBridgeController,
  type GearBridgeOptions,
  shouldIgnoreGearHotkey,
  shouldIgnoreVisorHotkey,
} from './bridge.ts';
import {
  createBrowserGearStorage,
  GEAR_STORAGE_PREFIX,
  type GearStorageBackend,
  gearRingKey,
  gearStorageKey,
  normalizeGearSnapshot,
} from './storage.ts';

export {
  createBrowserGearStorage,
  createGearBridge,
  GEAR_STORAGE_PREFIX,
  type GearBridgeController,
  type GearBridgeOptions,
  type GearStorageBackend,
  gearRingKey,
  gearStorageKey,
  normalizeGearSnapshot,
  shouldIgnoreGearHotkey,
  shouldIgnoreVisorHotkey,
};

export function startGearBridge(app: App, opts?: GearBridgeOptions): GearBridgeController {
  return createGearBridge(app, opts);
}

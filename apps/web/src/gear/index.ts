// Public lazy-loaded entrypoint for `?flags=gear` (Wave M5-C Gear Progression & Station Repair).
import type { App } from '../app.ts';
import {
  classifyGearBeaconAnchor,
  createGearBridge,
  GEAR_BIOME_TUNINGS,
  GEAR_TUNING_GENERATORS,
  GEAR_V3_CSS,
  GEAR_V3_STYLE_ID,
  type GearBiomeTuning,
  type GearBridgeController,
  type GearBridgeOptions,
  type GearOptionBBeaconAnchorInfo,
  type GearThermalCloakTier,
  type GearTorchOutputMode,
  isGearPosOnOptionBWindow,
  resolveGearBiomeTuning,
  resolveGearOptionBPairCount,
  resolveGearOptionBStripCount,
  shouldCloseGearOnEscape,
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
  classifyGearBeaconAnchor,
  createBrowserGearStorage,
  createGearBridge,
  GEAR_BIOME_TUNINGS,
  GEAR_STORAGE_PREFIX,
  GEAR_TUNING_GENERATORS,
  GEAR_V3_CSS,
  GEAR_V3_STYLE_ID,
  type GearBiomeTuning,
  type GearBridgeController,
  type GearBridgeOptions,
  type GearOptionBBeaconAnchorInfo,
  type GearStorageBackend,
  type GearThermalCloakTier,
  type GearTorchOutputMode,
  gearRingKey,
  gearStorageKey,
  isGearPosOnOptionBWindow,
  normalizeGearSnapshot,
  resolveGearBiomeTuning,
  resolveGearOptionBPairCount,
  resolveGearOptionBStripCount,
  shouldCloseGearOnEscape,
  shouldIgnoreGearHotkey,
  shouldIgnoreVisorHotkey,
};

export function startGearBridge(app: App, opts?: GearBridgeOptions): GearBridgeController {
  return createGearBridge(app, opts);
}

// Public exports for packages/audio/src/cave-drip (28th procedural AudioWorklet, M3 Karst & Undercroft).
export { CaveDripEngine } from './engine.ts';
export { type CaveDripHandle, type StartCaveDripOptions, startCaveDrip } from './start.ts';
export {
  CAVE_ACOUSTIC_THEMES,
  CAVE_DRIP_MAX_VOICES,
  CAVE_DRIP_MIN_ENCLOSURE,
  CAVE_DRIP_PROCESSOR_NAME,
  CAVE_DRIP_VACUUM_DENSITY,
  CAVE_THEME_PROFILES,
  type CaveAcousticTheme,
  type CaveDripSample,
  type CaveDripSampleInput,
  type CaveDripStats,
  type CaveDripTargets,
  type CaveThemeProfile,
  computeCaveDripTargets,
  DEFAULT_CAVE_DRIP_SAMPLE,
  emptyCaveDripSample,
  isCaveAcousticTheme,
  mergeCaveDripSample,
  normalizeCaveDripSeed,
  sanitizeCaveDripSample,
} from './types.ts';
export {
  isCaveDripWasmAvailable,
  isCaveDripWasmEnabled,
  setCaveDripWasmEnabled,
} from './wasm/index.ts';
export type { CaveDripWorkletMessage } from './worklet.ts';

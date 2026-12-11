// Public surface of the save registry (task app-save-registry, #4912).
export { createSaveRegistry, locationMatches, type SaveRegistry } from './registry.ts';
export {
  approxBytes,
  DEFAULT_MAX_RECORD_BYTES,
  DEFAULT_MAX_RECORDS,
  defineStorageSave,
  MAX_SAVE_NAME_CHARS,
  observeBrowserStorage,
  recordBytes,
  recordId,
  type StorageSaveSpec,
} from './storage.ts';
export {
  createGameSaveRegistry,
  listSaves,
  registerSave,
  SAVE_SPECS,
  saveOwnerOf,
} from './stores.ts';
export {
  type IdbStoreSchema,
  isExportedKind,
  type ObservedStore,
  type RestoreMode,
  type RestoreReport,
  type SaveArea,
  type SaveDefinition,
  type SaveEnv,
  type SaveKind,
  type SaveLocation,
  type SaveRecord,
  type ValidationResult,
} from './types.ts';

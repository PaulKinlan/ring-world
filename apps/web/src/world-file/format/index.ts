// Public surface of the .arcward file format (task app-world-file-format, #4913).
export { WorldFileError, type WorldFileErrorCode } from './errors.ts';
export { type ExportProgress, type ExportWorldOptions, exportWorld, recordRing } from './export.ts';
export type { WorldFileHeader } from './frames.ts';
export {
  type ImportProgress,
  type ImportReport,
  type ImportSectionReport,
  type ImportWorldOptions,
  importWorld,
  type ReadWorldFileOptions,
  readWorldFile,
  WORLD_FILE_UPGRADERS,
  type WorldFileContents,
  type WorldFileSection,
  type WorldFileUpgrader,
  WorldRecoveryError,
} from './import.ts';
export {
  MAX_FRAME_BYTES,
  MAX_SECTION_BYTES,
  MAX_SECTIONS,
  MAX_WORLD_FILE_BYTES,
  MAX_WORLD_UNPACKED_BYTES,
  WORLD_FILE_EXTENSION,
  WORLD_FILE_FORMAT_VERSION,
  WORLD_FILE_MAGIC,
  WORLD_FILE_MIME,
} from './limits.ts';
export { decodeValue, encodeValue } from './value-codec.ts';

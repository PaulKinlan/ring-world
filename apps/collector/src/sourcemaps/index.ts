// Source map v3 stack trace resolution for the collector Worker (task sourcemaps, #37).
export {
  formatResolvedFrame,
  framePathname,
  type ParsedFrame,
  parseStackFrame,
} from './frames.ts';
export {
  lookupPosition,
  normaliseSourcePath,
  type OriginalPosition,
  type ParsedSourceMap,
  parseSourceMap,
} from './map.ts';
export {
  type CompositeMapStoreOptions,
  createCompositeMapStore,
  createR2MapStore,
  r2MapKey,
} from './r2-store.ts';
export {
  DEFAULT_MAX_RESOLVED_FRAMES,
  type ResolvedFrame,
  type ResolvedStackResult,
  type ResolveStackOptions,
  resolveStack,
} from './resolve.ts';
export {
  type AssetsStoreOptions,
  createAssetsMapStore,
  DEFAULT_MAX_CACHED_MAPS,
  DEFAULT_MAX_MAP_BYTES,
  isBlockedSourceMapPath,
  privateMapPath,
  SOURCEMAP_PREFIX,
  type SourceMapStore,
} from './store.ts';
export { decodeMappings, decodeVlqValue, type MappingSegment } from './vlq.ts';

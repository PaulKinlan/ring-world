// @arcward/tool-trace: `pnpm trace`, a full Chrome trace for DevTools and Perfetto.
export {
  ArgError,
  DEFAULT_BASE,
  parseArgs,
  slugFor,
  type TraceArgs,
  targetUrl,
  USAGE,
} from './args.ts';
export { isPreset, PRESETS, type Preset, type PresetName, withCategories } from './presets.ts';
export {
  HEADED_GPU_ARGS,
  HEADLESS_GPU_ARGS,
  howToOpen,
  launchOptions,
  recordTrace,
  type TraceResult,
  tracingParams,
} from './record.ts';

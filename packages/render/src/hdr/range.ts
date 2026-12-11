// Which range the canvas should be asked for (docs/design/42-hdr-sky.md, "What stays
// standard"): what the page says the screen can show, unless the quality level is Low,
// which is never HDR.
import {
  type OutputRange,
  QUALITY_PRESET_ALLOWS_HDR,
  type Quality,
  type QualityPreset,
  resolveOutputRange,
  resolveQualityPreset,
} from '@arcward/core';

export function outputRangeFor(
  requested: OutputRange | undefined,
  quality: Quality,
  preset?: QualityPreset,
): OutputRange {
  if (resolveOutputRange(requested) !== 'extended') return 'standard';
  return QUALITY_PRESET_ALLOWS_HDR[resolveQualityPreset(quality, preset)] ? 'extended' : 'standard';
}

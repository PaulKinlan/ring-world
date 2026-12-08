// Temporary Draft mirror matching PR #604 (`@arcward/core` `SurveyArtificialSegment`).
// Deleted once PR #604 merges onto main.
import type { SurveyResult } from '@arcward/core';
import type { ArtificialSegmentFault } from '@arcward/light';

export interface SurveyArtificialSegment {
  readonly segmentIndex: number;
  readonly segmentNumber: number;
  readonly fault: ArtificialSegmentFault;
  readonly conditionPct: number;
  readonly health: number;
  readonly offAxisM: number;
  readonly repaired: boolean;
}

export type SurveyResultWithArtificial = SurveyResult & {
  artificial?: SurveyArtificialSegment;
};

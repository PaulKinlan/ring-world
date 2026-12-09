// Public contract types and DOM event constants for `?flags=ui-survey-callouts`
// (task `ui-survey-callouts`, #166 Part 2). Re-exported from `@arcward/ui` `src/index.ts`.
import type { RingPos, ViewState } from '@arcward/core';

/** Feature flag name activating diegetic projected world-space survey callouts. */
export const SURVEY_CALLOUTS_FLAG = 'ui-survey-callouts';

/** CustomEvent dispatched on `document` from `apps/web` to the dormant `survey-callouts` panel. */
export const SURVEY_CALLOUTS_EVENT = 'arcward:ui-survey-callouts';

/** CustomEvent dispatched on `document` by `survey-callouts` on mount to prevent startup races. */
export const SURVEY_CALLOUTS_READY_EVENT = 'arcward:ui-survey-callouts-ready';

/** Root `document.documentElement.dataset` key seeding activation before lazy UI mount completes. */
export const SURVEY_CALLOUTS_DATASET_KEY = 'awSurveyCalloutsEnabled';

/** Maximum simultaneously rendered projected survey callout pins (matching `MAX_SURVEY_PINS`). */
export const MAX_SURVEY_CALLOUTS = 3;

/** Active presentation mode selected by the isolated HTML-in-canvas mount adapter. */
export type CalloutRenderMode = 'overlay' | 'html-in-canvas';

/** Projected world-space survey callout pin payload. */
export interface SurveyCalloutPin {
  readonly id: string;
  readonly title: string;
  readonly kindLabel: string;
  readonly material: string | null;
  readonly scaleHint: string | null;
  readonly pos: RingPos;
  readonly isPrimary: boolean;
  readonly isNew: boolean;
  readonly isArch: boolean;
}

/** Snapshot/toggle payload carried by `SURVEY_CALLOUTS_EVENT`. */
export interface SurveyCalloutsDetail {
  readonly enabled: boolean;
  readonly visible: boolean;
  readonly pins?: readonly SurveyCalloutPin[];
  /** Optional fallback view snapshot reader when `api.readViewSnapshot` is omitted on the host. */
  readonly readView?: ((out: ViewState) => boolean) | null;
  /** Optional canvas surface for isolated HTML-in-canvas rendering when browser support exists. */
  readonly canvas?: HTMLCanvasElement | null;
}

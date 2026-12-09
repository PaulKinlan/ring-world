// Shared event names, dataset key, and payload shapes for `?flags=ui-survey-callouts`
// (`docs/tasks/ui-survey-callouts.md`, #166 Part 2). Kept zero-dependency on `@arcward/sim`
// and `@arcward/render` so the UI panel remains strictly isolated in layer 6.
import type { RingPos } from '@arcward/core';
import { MAX_SURVEY_PINS } from '../survey-readout/theodolite.ts';

/** URL query flag activating diegetic world-space survey callouts (`?flags=ui-survey-callouts`). */
export const SURVEY_CALLOUTS_FLAG = 'ui-survey-callouts';
/** DOM event dispatched on `document` by web boot to toggle or update projected survey callout pins. */
export const SURVEY_CALLOUTS_EVENT = 'arcward:ui-survey-callouts';
/** DOM event dispatched on `document` by the panel on mount so early boot replays active pins. */
export const SURVEY_CALLOUTS_READY_EVENT = 'arcward:ui-survey-callouts-ready';
/** Root `document.documentElement.dataset` key seeding activation before lazy UI mount finishes. */
export const SURVEY_CALLOUTS_DATASET_KEY = 'awSurveyCalloutsEnabled';
/** Maximum simultaneously projected survey callout pins (matches `MAX_SURVEY_PINS`). */
export const MAX_SURVEY_CALLOUTS = MAX_SURVEY_PINS;

/** Active presentation path for the survey callouts layer (`2026-12-07-ui-html-in-canvas.md`). */
export type CalloutRenderMode = 'overlay' | 'html-in-canvas';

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

export interface SurveyCalloutsDetail {
  readonly enabled: boolean;
  readonly visible: boolean;
  readonly pins?: readonly SurveyCalloutPin[];
}

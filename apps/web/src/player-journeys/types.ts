// Types for the Complete Player Journey regression suite (`#5992`).

export type JourneyScenarioId =
  | 'first-lap-resume'
  | 'two-tabs'
  | 'add-a-world'
  | 'failed-import'
  | 'discovery'
  | 'ring-switch'
  | 'arrival'
  | 'live-options'
  | 'reconnect'
  | 'journal';

export type JourneyStatus = 'pass' | 'fail' | 'blocked' | 'unsupported';

export type JourneyLayer = 'node' | 'browser';

export type JourneyMatrixSubset = 'smoke' | 'full' | 'fault-repro';

export interface JourneyScenarioMeta {
  readonly id: JourneyScenarioId;
  readonly title: string;
  readonly issueRef: string;
  readonly smoke: boolean;
  readonly reproducedFailure: boolean;
  readonly flags: readonly string[];
  readonly fixtureRings: readonly string[];
  readonly collectorDependency: 'none' | 'optional-local';
  readonly slowTier: 'fast' | 'medium';
}

export interface JourneyStepTrace {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface JourneyFailureDetail {
  readonly scenario: JourneyScenarioId;
  readonly lastCompletedStep: string;
  readonly seed: string;
  readonly expected: string;
  readonly observed: string;
}

export interface JourneyResult {
  readonly id: JourneyScenarioId;
  readonly issueRef: string;
  readonly status: JourneyStatus;
  readonly layer: JourneyLayer;
  readonly seed: string;
  readonly durationMs: number;
  readonly freshReaderVerified: boolean;
  readonly steps: readonly JourneyStepTrace[];
  readonly notes: string;
  readonly failure?: JourneyFailureDetail;
}

export interface JourneyMatrixReport {
  readonly runLabel: string;
  readonly subset: JourneyMatrixSubset;
  readonly order: 'forward' | 'reverse';
  readonly totalMs: number;
  readonly counts: {
    readonly pass: number;
    readonly fail: number;
    readonly blocked: number;
    readonly unsupported: number;
  };
  readonly rows: readonly JourneyResult[];
}

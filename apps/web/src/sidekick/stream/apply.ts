// Incremental NDJSON build-step validator, applier, and job metrics recorder (Design 77 §2; #7195).
// Applies valid steps immediately on arrival, skips and counts malformed/invalid/rejected steps,
// updates live job cards, and emits `sidekick.job.*` telemetry.

import {
  type BuildJob,
  type BuildJobPhase,
  type BuildStep,
  isBuildStep,
  type RingKey,
  type SidekickPlacementReceipt,
} from '@arcward/core';
import { obs as defaultObs } from '@arcward/obs';
import { type NdjsonSource, readNdjsonLines } from './ndjson.ts';
import { type CaptureFor, type JobIdentity, trackPlacements } from './placements.ts';

/** Job progress update emitted to job cards (`mountSidekickJobs().update`, #7192). */
export type BuildJobUpdate = Omit<BuildJob, 'request'>;

/** Structural sink matching `mountSidekickJobs` in `../jobs/index.ts`. */
export interface SidekickJobCardSink {
  update(job: BuildJobUpdate): void;
}

/** Design 77 §2: latency from job start to the first non-empty NDJSON reply line (hist, ms). */
export const SIDEKICK_JOB_FIRST_REPLY_MS = 'sidekick.job.first_reply_ms';
/** Design 77 §2: latency from job start to the first applied world change (hist, ms). */
export const SIDEKICK_JOB_FIRST_CHANGE_MS = 'sidekick.job.first_change_ms';
/** Design 77 §2: total wall-clock duration of the streamed job (hist, ms). */
export const SIDEKICK_JOB_MS = 'sidekick.job.ms';
/** Design 77 §2: count of valid steps applied during the job (count). */
export const SIDEKICK_JOB_STEPS = 'sidekick.job.steps';
/** Design 77 §2: count of malformed, invalid, or rejected steps skipped during the job (count). */
export const SIDEKICK_JOB_SKIPPED = 'sidekick.job.skipped';

/** Design 77 §6: hard UTF-8 byte ceiling for streamed `layout_script` source payloads (24 KiB). */
export const LAYOUT_SCRIPT_MAX_BYTES = 24 * 1024;

const ALLOWED_STEP_KEYS: Readonly<
  Record<Exclude<BuildStep['kind'], 'modify'>, ReadonlySet<string>>
> = {
  place: new Set(['kind', 'blueprint', 'at']),
  layout_script: new Set(['kind', 'source', 'at']),
  save: new Set(['kind', 'tags']),
};

const ALLOWED_MODIFY_KEYS: Readonly<
  Record<Extract<BuildStep, { kind: 'modify' }>['op'], ReadonlySet<string>>
> = {
  taller: new Set(['kind', 'target', 'op', 'cells']),
  shorter: new Set(['kind', 'target', 'op', 'cells']),
  wider: new Set(['kind', 'target', 'op', 'cells']),
  rotate: new Set(['kind', 'target', 'op', 'turns']),
  swap_material: new Set(['kind', 'target', 'op', 'mat']),
  remove_group: new Set(['kind', 'target', 'op', 'group']),
};

const utf8Encoder = new TextEncoder();

export interface StreamObsRecorder {
  hist(name: string): { add(ms: number): void };
  count(name: string, v: number): void;
}

export type StepValidationResult =
  | { readonly ok: true; readonly step: BuildStep }
  | { readonly ok: false; readonly reason: string };

export type StepValidator = (raw: unknown) => StepValidationResult;

export interface StepApplyOutcome {
  readonly ok: boolean;
  /** Building parts placed by this step (non-negative safe integer, defaults to 0). */
  readonly partsPlaced?: number;
  /** Actual job-scoped placements, in ring metres, for solo refinement. */
  readonly committed?: SidekickPlacementReceipt;
  /** Whether this step made a visible change (defaults to `step.kind !== 'save'` when `ok`). */
  readonly changed?: boolean;
  /** Reason string recorded when `ok` is false. */
  readonly reason?: string;
  /** Marks an unrecoverable failure that stops processing the remaining stream. */
  readonly fatal?: boolean;
}

export type StepApplier = (
  step: BuildStep,
  context: {
    readonly job: Readonly<BuildJobUpdate>;
    readonly stepIndex: number;
    readonly lineNumber: number;
    readonly signal?: AbortSignal;
  },
) => StepApplyOutcome | Promise<StepApplyOutcome>;

export type SkipReasonKind =
  | 'line_too_long'
  | 'malformed_json'
  | 'invalid_step'
  | 'apply_rejected'
  | 'apply_threw';

export interface SkippedStepInfo {
  readonly lineNumber: number;
  readonly kind: SkipReasonKind;
  readonly reason: string;
}

export interface StreamApplyMetrics {
  readonly firstReplyMs: number | null;
  readonly firstChangeMs: number | null;
  readonly totalMs: number;
  readonly steps: number;
  readonly skipped: number;
}

/** Skips kept in `StreamApplyResult.skipped`; `skippedSteps` counts all of them. */
const MAX_SKIPPED_KEPT = 64;

function cancelSource(source: NdjsonSource): void {
  try {
    if (source instanceof ReadableStream) {
      if (!source.locked) void source.cancel().catch(() => {});
    } else {
      const iterator = source[Symbol.asyncIterator]();
      void iterator.return?.()?.catch?.(() => {});
    }
  } catch {
    // Cancelling is best effort; nothing was read or applied.
  }
}

export interface StreamApplyResult {
  readonly job: BuildJobUpdate;
  /** Resolve immediately before requesting capture with the active job and ring. */
  readonly captureFor: CaptureFor;
  readonly appliedSteps: number;
  readonly skippedSteps: number;
  readonly skipped: readonly SkippedStepInfo[];
  readonly aborted: boolean;
  readonly metrics: StreamApplyMetrics;
}

export interface ApplyBuildStepStreamOptions {
  /** Job identity bound to the owner's local session task. */
  readonly job: JobIdentity;
  /** Page ring at job start. Omission disables refinement. */
  readonly ringKey?: RingKey;
  /**
   * Activation guard, wired to `?flags=sidekick-build` by #7205. Fails closed: anything but
   * `true` applies nothing and cancels the incoming stream.
   */
  readonly enabled?: boolean;
  /** Incremental applier invoked immediately for each validated step. */
  readonly applyStep: StepApplier;
  /** Optional custom step validator (defaults to `validateBuildStep`). */
  readonly validateStep?: StepValidator;
  /** Optional job card sink (compatible with `mountSidekickJobs` from #7192). */
  readonly jobSink?: SidekickJobCardSink;
  /** Optional callback fired on every job state transition. */
  readonly onProgress?: (state: BuildJobUpdate) => void;
  /** Optional callback fired whenever a line or step is skipped. */
  readonly onSkip?: (info: SkippedStepInfo) => void;
  /** AbortSignal to stop reading and applying mid-stream. */
  readonly signal?: AbortSignal;
  /** Maximum characters per NDJSON line (defaults to `DEFAULT_MAX_LINE_CHARS`). */
  readonly maxLineChars?: number;
  /** Optional telemetry recorder (defaults to `@arcward/obs` `obs`). */
  readonly obs?: StreamObsRecorder;
  /** Optional monotonic clock in ms (defaults to `() => performance.now()`). */
  readonly nowMs?: () => number;
  /** Optional job start timestamp in ms (defaults to `nowMs()` at call entry). */
  readonly startedAtMs?: number;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Strict default per-step validator run before applying any streamed step. */
export function validateBuildStep(raw: unknown): StepValidationResult {
  if (!isPlainRecord(raw)) {
    return { ok: false, reason: 'step_not_object' };
  }
  if (!isBuildStep(raw)) {
    return { ok: false, reason: 'invalid_step_shape' };
  }
  const allowedKeys =
    raw.kind === 'modify' ? ALLOWED_MODIFY_KEYS[raw.op] : ALLOWED_STEP_KEYS[raw.kind];
  if (Object.keys(raw).some((key) => !allowedKeys.has(key))) {
    return { ok: false, reason: 'unexpected_step_field' };
  }
  if (
    raw.kind === 'layout_script' &&
    utf8Encoder.encode(raw.source).byteLength > LAYOUT_SCRIPT_MAX_BYTES
  ) {
    return { ok: false, reason: 'layout_script_too_large' };
  }
  return { ok: true, step: raw };
}

function recordHist(recorder: StreamObsRecorder, name: string, ms: number): void {
  try {
    recorder.hist(name).add(ms);
  } catch {
    // Telemetry sinks must never disrupt job application.
  }
}

function recordCount(recorder: StreamObsRecorder, name: string, value: number): void {
  try {
    recorder.count(name, value);
  } catch {
    // Telemetry sinks must never disrupt job application.
  }
}

function describeError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err.length > 0) return err;
  return 'unknown_error';
}

function elapsedSince(nowMs: () => number, startedAt: number): number {
  const delta = nowMs() - startedAt;
  return Number.isFinite(delta) && delta > 0 ? delta : 0;
}

/**
 * Streams NDJSON build steps, validates each step on arrival, applies valid steps incrementally
 * before EOF, skips and counts malformed/invalid/failed steps, updates job cards, and records
 * `sidekick.job.*` metrics.
 */
export async function applyBuildStepStream(
  source: NdjsonSource,
  options: ApplyBuildStepStreamOptions,
): Promise<StreamApplyResult> {
  const nowMs = options.nowMs ?? (() => performance.now());
  const startedAt = options.startedAtMs ?? nowMs();
  const recorder: StreamObsRecorder = options.obs ?? defaultObs;
  const validateStep = options.validateStep ?? validateBuildStep;
  const signal = options.signal;
  const placements = trackPlacements(options.job, options.ringKey, signal);

  let phase: BuildJobPhase = 'thinking';
  let partsPlaced = 0;
  let appliedSteps = 0;
  let stepsSkipped = 0;
  let reason: string | undefined;
  let firstReplyMs: number | null = null;
  let firstChangeMs: number | null = null;
  let fatalError: string | undefined;
  const skipped: SkippedStepInfo[] = [];

  function snapshot(): BuildJobUpdate {
    return {
      ownerId: options.job.ownerId,
      sidekick: options.job.sidekick,
      id: options.job.id,
      taskId: options.job.taskId,
      phase,
      partsPlaced,
      stepsSkipped,
      ...(reason !== undefined ? { reason } : {}),
    };
  }

  function emitJobState(): BuildJobUpdate {
    const state = snapshot();
    options.jobSink?.update(state);
    options.onProgress?.(state);
    return state;
  }

  function recordSkip(lineNumber: number, kind: SkipReasonKind, skipReason: string): void {
    stepsSkipped += 1;
    const info: SkippedStepInfo = { lineNumber, kind, reason: skipReason };
    // Keep the first few for the caller; the count still covers every skip.
    if (skipped.length < MAX_SKIPPED_KEPT) skipped.push(info);
    options.onSkip?.(info);
    emitJobState();
  }

  if (options.enabled !== true) {
    cancelSource(source);
    phase = 'failed';
    reason = 'disabled';
    return {
      job: snapshot(),
      captureFor: () => null,
      appliedSteps: 0,
      skippedSteps: 0,
      skipped,
      aborted: false,
      metrics: {
        firstReplyMs: null,
        firstChangeMs: null,
        totalMs: 0,
        steps: 0,
        skipped: 0,
      },
    };
  }

  if (signal?.aborted) {
    phase = 'stopped';
    const finalJob = emitJobState();
    const totalMs = elapsedSince(nowMs, startedAt);
    recordHist(recorder, SIDEKICK_JOB_MS, totalMs);
    recordCount(recorder, SIDEKICK_JOB_STEPS, 0);
    recordCount(recorder, SIDEKICK_JOB_SKIPPED, 0);
    return {
      job: finalJob,
      captureFor: () => null,
      appliedSteps: 0,
      skippedSteps: 0,
      skipped,
      aborted: true,
      metrics: {
        firstReplyMs: null,
        firstChangeMs: null,
        totalMs,
        steps: 0,
        skipped: 0,
      },
    };
  }

  emitJobState();

  try {
    for await (const item of readNdjsonLines(source, {
      signal,
      maxLineChars: options.maxLineChars,
    })) {
      if (signal?.aborted) break;

      if (firstReplyMs === null) {
        firstReplyMs = elapsedSince(nowMs, startedAt);
        recordHist(recorder, SIDEKICK_JOB_FIRST_REPLY_MS, firstReplyMs);
      }

      if (!item.ok) {
        recordSkip(item.lineNumber, 'line_too_long', item.reason);
        continue;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(item.line);
      } catch {
        recordSkip(item.lineNumber, 'malformed_json', 'malformed_json');
        continue;
      }

      const checked = validateStep(parsed);
      if (!checked.ok) {
        recordSkip(item.lineNumber, 'invalid_step', checked.reason);
        continue;
      }

      if (signal?.aborted) break;

      if (phase === 'thinking') {
        phase = 'building';
        emitJobState();
      }

      let outcome: StepApplyOutcome;
      try {
        outcome = await options.applyStep(checked.step, {
          job: snapshot(),
          stepIndex: appliedSteps,
          lineNumber: item.lineNumber,
          signal,
        });
      } catch (err) {
        if (signal?.aborted) break;
        recordSkip(item.lineNumber, 'apply_threw', describeError(err));
        continue;
      }

      if (!outcome.ok) {
        if (signal?.aborted) break;
        if (outcome.fatal) {
          fatalError = outcome.reason ?? 'apply_failed';
          break;
        }
        recordSkip(item.lineNumber, 'apply_rejected', outcome.reason ?? 'apply_rejected');
        continue;
      }

      // Count what the step placed even if Stop landed meanwhile, so the stopped card shows
      // the parts and offers Undo.
      appliedSteps += 1;
      const addedParts = outcome.partsPlaced;
      if (typeof addedParts === 'number' && Number.isSafeInteger(addedParts) && addedParts > 0) {
        partsPlaced += addedParts;
        placements.add(addedParts, outcome.committed);
      } else if (outcome.committed) {
        placements.add(0, outcome.committed);
      }
      if (signal?.aborted) break;

      const changed = outcome.changed ?? checked.step.kind !== 'save';
      if (changed && firstChangeMs === null) {
        firstChangeMs = elapsedSince(nowMs, startedAt);
        recordHist(recorder, SIDEKICK_JOB_FIRST_CHANGE_MS, firstChangeMs);
      }

      emitJobState();
    }
  } catch (err) {
    if (!signal?.aborted) {
      fatalError = describeError(err);
    }
  }

  const aborted = Boolean(signal?.aborted);
  if (aborted) {
    phase = 'stopped';
  } else if (fatalError !== undefined) {
    phase = appliedSteps > 0 ? 'partial' : 'failed';
    reason = fatalError;
  } else if (appliedSteps > 0) {
    phase = stepsSkipped > 0 ? 'partial' : 'done';
  } else if (stepsSkipped > 0) {
    phase = 'failed';
    reason = 'all_steps_skipped';
  } else {
    phase = 'done';
  }

  const finalJob = emitJobState();
  const totalMs = elapsedSince(nowMs, startedAt);
  recordHist(recorder, SIDEKICK_JOB_MS, totalMs);
  recordCount(recorder, SIDEKICK_JOB_STEPS, appliedSteps);
  recordCount(recorder, SIDEKICK_JOB_SKIPPED, stepsSkipped);

  return {
    job: finalJob,
    captureFor: aborted || fatalError !== undefined ? () => null : placements.captureFor,
    appliedSteps,
    skippedSteps: stepsSkipped,
    skipped,
    aborted,
    metrics: {
      firstReplyMs,
      firstChangeMs,
      totalMs,
      steps: appliedSteps,
      skipped: stepsSkipped,
    },
  };
}

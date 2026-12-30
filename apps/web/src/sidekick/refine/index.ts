import {
  type BuildStep,
  type MainToRender,
  PROTOCOL_VERSION,
  type RenderToMain,
  type RingKey,
} from '@arcward/core';
import {
  type BuildJobUpdate,
  type StepApplyOutcome,
  type StreamApplyResult,
  validateBuildStep,
} from '../stream/index.ts';

type Request = Extract<MainToRender, { type: 'captureSidekickBuild' }>;
type Reply = Extract<RenderToMain, { type: 'sidekickBuildCapture' }>;
type Modify = Extract<BuildStep, { kind: 'modify' }>;
// Match the sidekick brain's per-plan tool-call ceiling for any vision provider.
const MAX_STEPS = 8;
const tools = Object.freeze(['build.modify'] as const);
let nextCaptureId = 1;

export interface RefineOptions {
  result: Pick<StreamApplyResult, 'job' | 'captureFor'>;
  /** Owner-command allowlist established before any picture. */
  tools: ReadonlySet<string>;
  /** Same lifetime as the stream: abort on stop, selection loss, session or world change. */
  signal: AbortSignal;
  current(): {
    job: BuildJobUpdate;
    ringKey: RingKey;
    solo: boolean;
    pathname: string;
    flags: readonly string[];
  } | null;
  capture(request: Request, signal: AbortSignal): Promise<Reply>;
  ask(
    views: NonNullable<Reply['webps']>,
    allowed: typeof tools,
    signal: AbortSignal,
  ): Promise<readonly unknown[]>;
  /** Bound to this job's instance, not the live reticle. Return the updated placement ledger to recapture. */
  apply(
    step: Modify,
    signal: AbortSignal,
  ): Promise<StepApplyOutcome & { captureFor?: StreamApplyResult['captureFor'] }>;
  /** Publish synchronously to the current job and its card. */
  update(card: BuildJobUpdate & { refinement?: string }): void;
}

/** Optional post-build stage. No owner text, placement coordinates or tool registry go to the vision callback. */
export async function refineBuild(options: RefineOptions): Promise<void> {
  const { signal, result } = options;
  const job = { ...result.job };
  if (job.phase !== 'done' || !options.tools.has('build.modify')) return;
  const initial = options.current();
  if (initial?.job.phase !== 'done' || initial.job.partsPlaced !== job.partsPlaced) return;
  const { ringKey } = initial;
  function active() {
    const page = options.current();
    if (
      !page ||
      signal.aborted ||
      page.solo !== true ||
      page.ringKey !== ringKey ||
      !page.pathname.startsWith('/') ||
      /^\/w(?:\/|$)/.test(page.pathname) ||
      !page.flags.includes('sidekick') ||
      !page.flags.includes('sidekick-build')
    )
      return false;
    const live = page.job;
    return (
      live.id === job.id &&
      live.taskId === job.taskId &&
      live.sidekick === job.sidekick &&
      live.ownerId === job.ownerId &&
      live.partsPlaced === job.partsPlaced &&
      live.phase === job.phase
    );
  }
  let captureFor: StreamApplyResult['captureFor'] | undefined = result.captureFor;
  if (!active() || !captureFor(initial.job, ringKey)) return;
  let fixed = 0;
  job.phase = 'checking';
  options.update({ ...job });
  try {
    for (let pass = 0; pass < 2 && captureFor && active(); pass++) {
      const frame = captureFor(job, ringKey);
      if (!frame) break;
      const id = nextCaptureId++;
      const reply = await options.capture(
        { ...frame, v: PROTOCOL_VERSION, type: 'captureSidekickBuild', id },
        signal,
      );
      if (!active() || reply.id !== id || !reply.webps) break;
      const steps = await options.ask(reply.webps, tools, signal);
      const before = fixed;
      job.stepsSkipped += Math.max(0, steps.length - MAX_STEPS);
      for (const raw of steps.slice(0, MAX_STEPS)) {
        if (!active()) return;
        const checked = validateBuildStep(raw);
        if (!checked.ok || checked.step.kind !== 'modify') {
          job.stepsSkipped++;
          continue;
        }
        const outcome = await options.apply(checked.step, signal);
        if (!active()) return;
        if (!outcome.ok) {
          job.stepsSkipped++;
          if (outcome.fatal) return;
        } else if (outcome.changed !== false) {
          fixed++;
          job.partsPlaced += outcome.partsPlaced ?? 0;
          captureFor = outcome.captureFor;
          options.update({ ...job });
        }
      }
      if (fixed === before) break;
    }
  } catch {
    // A failed optional check does not undo the committed build or earlier fixes.
  } finally {
    if (active())
      options.update({
        ...job,
        phase: 'done',
        refinement: `Fixed ${fixed} ${fixed === 1 ? 'thing' : 'things'}`,
      });
  }
}

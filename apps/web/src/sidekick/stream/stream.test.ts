import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  type ApplyBuildStepStreamOptions,
  applyBuildStepStream,
  BLUEPRINT_GRID_M,
  BLUEPRINT_MAX_FOOTPRINT_M,
  BLUEPRINT_MAX_HEIGHT_M,
  BLUEPRINT_MAX_PARTS,
  BLUEPRINT_STEP_H_M,
  type Blueprint,
  type BlueprintPart,
  type BuildingPartKind,
  type BuildJob,
  type BuildJobPhase,
  type BuildJobUpdate,
  type BuildStep,
  DEFAULT_MAX_LINE_CHARS,
  isBlueprint,
  isBuildStep,
  LAYOUT_SCRIPT_MAX_BYTES,
  type NdjsonLine,
  type NdjsonReadOptions,
  type NdjsonSource,
  readNdjsonLines,
  SIDEKICK_JOB_FIRST_CHANGE_MS,
  SIDEKICK_JOB_FIRST_REPLY_MS,
  SIDEKICK_JOB_MS,
  SIDEKICK_JOB_SKIPPED,
  SIDEKICK_JOB_STEPS,
  type SidekickJobCardSink,
  type SkippedStepInfo,
  type SkipReasonKind,
  type StepApplier,
  type StepApplyOutcome,
  type StepValidationResult,
  type StepValidator,
  type StreamApplyMetrics,
  type StreamApplyResult,
  type StreamObsRecorder,
  validateBuildStep,
} from './index.ts';

const encoder = new TextEncoder();

const SAMPLE_PART: BlueprintPart = {
  kind: 'stone-wall',
  s: 0,
  u: 0,
  h: 0,
  rot: 0,
  mat: 0,
};

const SAMPLE_BLUEPRINT: Blueprint = {
  v: 1,
  parts: [SAMPLE_PART, { kind: 'roof-slate', s: 0, u: 0, h: 1, rot: 2 }],
  footprintM: [2, 2],
  tags: ['tower'],
};

const PLACE_STEP: BuildStep = {
  kind: 'place',
  blueprint: SAMPLE_BLUEPRINT,
  at: '@target',
};

const MODIFY_STEP: BuildStep = {
  kind: 'modify',
  target: '@selected',
  op: 'taller',
  cells: 2,
};

const SAVE_STEP: BuildStep = {
  kind: 'save',
  tags: ['lookout'],
};

const BASE_JOB: Pick<BuildJob, 'ownerId' | 'sidekick' | 'id' | 'taskId'> = {
  ownerId: 'owner-1',
  sidekick: 'owner-1:1',
  id: 'job-1',
  taskId: 'task-1',
};

function createFakeObs() {
  const hists = new Map<string, number[]>();
  const counts = new Map<string, number[]>();
  const recorder: StreamObsRecorder = {
    hist(name: string) {
      return {
        add(ms: number) {
          const list = hists.get(name) ?? [];
          list.push(ms);
          hists.set(name, list);
        },
      };
    },
    count(name: string, v: number) {
      const list = counts.get(name) ?? [];
      list.push(v);
      counts.set(name, list);
    },
  };
  return { recorder, hists, counts };
}

function bytesStream(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = chunks[index++];
      if (next !== undefined) {
        controller.enqueue(next);
      } else {
        controller.close();
      }
    },
  });
}

async function* stringIterable(chunks: readonly string[]): AsyncGenerator<string, void, void> {
  for (const chunk of chunks) {
    yield chunk;
  }
}

describe('sidekick stream contract mirror and guards', () => {
  it('matches design 77 blueprint caps and step guards', () => {
    expect([BLUEPRINT_GRID_M, BLUEPRINT_STEP_H_M]).toEqual([2, 1.5]);
    expect([BLUEPRINT_MAX_PARTS, BLUEPRINT_MAX_FOOTPRINT_M, BLUEPRINT_MAX_HEIGHT_M]).toEqual([
      512, 64, 32,
    ]);
    expect(DEFAULT_MAX_LINE_CHARS).toBe(256 * 1024);
    expect(LAYOUT_SCRIPT_MAX_BYTES).toBe(24 * 1024);
    expect(isBlueprint(SAMPLE_BLUEPRINT)).toBe(true);
    expect(isBlueprint({ ...SAMPLE_BLUEPRINT, parts: [] })).toBe(false);
    expect(isBuildStep(PLACE_STEP)).toBe(true);
    expect(isBuildStep(MODIFY_STEP)).toBe(true);
    expect(isBuildStep(SAVE_STEP)).toBe(true);
    expect(isBuildStep({ kind: 'layout_script', source: 'return [];', at: '@place:ridge' })).toBe(
      true,
    );
    expect(isBuildStep({ kind: 'place', blueprint: SAMPLE_BLUEPRINT, at: 'free text' })).toBe(
      false,
    );

    // Core's full 20-kind catalogue (#7300), not the five kinds the old mirror carried.
    expectTypeOf<
      'timber-beam' | 'stone-wall' | 'roof-slate' | 'alloy-strut' | 'shelter-beacon' | 'canopy'
    >().toExtend<BuildingPartKind>();
    expectTypeOf<BuildJobPhase>().toEqualTypeOf<
      'waiting' | 'thinking' | 'building' | 'checking' | 'done' | 'partial' | 'failed' | 'stopped'
    >();
    expectTypeOf<NdjsonReadOptions['maxLineChars']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<NdjsonSource>().toEqualTypeOf<
      ReadableStream<Uint8Array> | AsyncIterable<Uint8Array | string>
    >();
    expectTypeOf<ApplyBuildStepStreamOptions['applyStep']>().toEqualTypeOf<StepApplier>();
    expectTypeOf<StepValidator>().returns.toEqualTypeOf<StepValidationResult>();
    expectTypeOf<StreamApplyResult['metrics']>().toEqualTypeOf<StreamApplyMetrics>();
    expectTypeOf<SkippedStepInfo['kind']>().toEqualTypeOf<SkipReasonKind>();
  });

  it('rejects unexpected step fields and oversize layout scripts in validateBuildStep', () => {
    expect(validateBuildStep(null)).toEqual({ ok: false, reason: 'step_not_object' });
    expect(validateBuildStep({ kind: 'unknown' })).toEqual({
      ok: false,
      reason: 'invalid_step_shape',
    });
    expect(validateBuildStep({ ...MODIFY_STEP, turns: 1 })).toEqual({
      ok: false,
      reason: 'unexpected_step_field',
    });
    expect(validateBuildStep({ ...PLACE_STEP, extra: true })).toEqual({
      ok: false,
      reason: 'unexpected_step_field',
    });
    const oversizedScript = {
      kind: 'layout_script',
      at: '@target',
      source: 'x'.repeat(LAYOUT_SCRIPT_MAX_BYTES + 1),
    };
    expect(validateBuildStep(oversizedScript)).toEqual({
      ok: false,
      reason: 'layout_script_too_large',
    });
    const validScript = {
      kind: 'layout_script',
      at: '@target',
      source: 'x'.repeat(LAYOUT_SCRIPT_MAX_BYTES),
    };
    expect(validateBuildStep(validScript).ok).toBe(true);
  });

  it('fails closed without reading the stream when disabled', async () => {
    let readAttempted = false;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          readAttempted = true;
          controller.enqueue(encoder.encode(`${JSON.stringify(PLACE_STEP)}\n`));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const getReaderSpy = vi.spyOn(stream, 'getReader');
    const applyStep = vi.fn<StepApplier>(() => ({ ok: true, partsPlaced: 2 }));
    const { recorder, hists, counts } = createFakeObs();

    const result = await applyBuildStepStream(stream, {
      job: BASE_JOB,
      enabled: false,
      applyStep,
      obs: recorder,
    });

    expect(getReaderSpy).not.toHaveBeenCalled();
    expect(readAttempted).toBe(false);
    expect(applyStep).not.toHaveBeenCalled();
    expect(result.job.phase).toBe('failed');
    expect(result.job.reason).toBe('disabled');
    expect(hists.size).toBe(0);
    expect(counts.size).toBe(0);
  });
});

describe('readNdjsonLines', () => {
  it('handles mid-JSON splits, split UTF-8 multi-byte sequences, split CRLF, empty lines, and EOF without newline', async () => {
    const unicodeBlueprint: Blueprint = {
      ...SAMPLE_BLUEPRINT,
      tags: ['観測塔-🗼', 'café'],
    };
    const payload = [
      '',
      '   ',
      JSON.stringify({ kind: 'place', blueprint: unicodeBlueprint, at: '@target' }),
      '',
      JSON.stringify(MODIFY_STEP),
      JSON.stringify(SAVE_STEP),
    ].join('\r\n');
    const bytes = encoder.encode(payload);

    // Split into tiny 1- and 2-byte chunks so multi-byte UTF-8 glyphs and \r\n are cut across chunks.
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; ) {
      const size = i % 3 === 0 ? 1 : 2;
      chunks.push(bytes.subarray(i, Math.min(bytes.length, i + size)));
      i += size;
    }

    const lines: NdjsonLine[] = [];
    for await (const line of readNdjsonLines(bytesStream(chunks))) {
      lines.push(line);
    }

    expect(lines).toHaveLength(3);
    expect(lines[0]).toEqual({
      ok: true,
      line: JSON.stringify({ kind: 'place', blueprint: unicodeBlueprint, at: '@target' }),
      lineNumber: 3,
    });
    expect(lines[1]).toEqual({
      ok: true,
      line: JSON.stringify(MODIFY_STEP),
      lineNumber: 5,
    });
    expect(lines[2]).toEqual({
      ok: true,
      line: JSON.stringify(SAVE_STEP),
      lineNumber: 6,
    });
  });

  it('caps line length to prevent unbounded buffering and resumes on following lines', async () => {
    const exactOk = '{"a":"12"}'; // 10 chars
    const overlong = `{"huge":"${'z'.repeat(40)}"}`;
    const tailOverlong = `{"eof":"${'q'.repeat(20)}"}`;
    const chunks = [
      exactOk,
      '\r',
      '\n',
      overlong.slice(0, 8),
      overlong.slice(8, 25),
      `${overlong.slice(25)}\n`,
      `${exactOk}\n`,
      tailOverlong,
    ];

    const lines: NdjsonLine[] = [];
    for await (const item of readNdjsonLines(stringIterable(chunks), { maxLineChars: 10 })) {
      lines.push(item);
    }

    expect(lines).toEqual([
      { ok: true, line: exactOk, lineNumber: 1 },
      { ok: false, reason: 'line_too_long', lineNumber: 2, length: overlong.length },
      { ok: true, line: exactOk, lineNumber: 3 },
      { ok: false, reason: 'line_too_long', lineNumber: 4, length: tailOverlong.length },
    ]);
  });
});

describe('applyBuildStepStream', () => {
  const sphere = { ts0: 5, s: 10, u: 11, h: 12, radius: 2 };
  const receipt = {
    ...BASE_JOB,
    ringKey: 'ring',
    parts: [{ partId: 7, ...sphere }],
    removedPartIds: [],
  };
  const lines = (n: number) => stringIterable([`${JSON.stringify(PLACE_STEP)}\n`.repeat(n)]);

  it('frames only the committed step, not skipped steps, unrelated jobs or late requests', async () => {
    const result = await applyBuildStepStream(lines(2), {
      enabled: true,
      job: BASE_JOB,
      ringKey: 'ring',
      applyStep: (_, { lineNumber }) => ({
        ok: lineNumber === 1,
        partsPlaced: 1,
        committed: receipt,
      }),
    });
    const checking = { ...result.job, phase: 'checking' as const };
    expect(result.skippedSteps).toBe(1);
    expect(result.captureFor(checking, 'ring')).toEqual({
      ringKey: 'ring',
      job: { id: BASE_JOB.id, partsPlaced: 1, phase: 'checking' },
      parts: [sphere],
    });
    expect(result.captureFor(checking, 'other')).toBeNull();
    expect(result.captureFor({ ...checking, taskId: 'new' }, 'ring')).toBeNull();
    expect(result.captureFor({ ...checking, phase: 'stopped' }, 'ring')).toBeNull();
  });

  it('drops removed parts without rewriting cumulative progress', async () => {
    const result = await applyBuildStepStream(lines(3), {
      enabled: true,
      job: BASE_JOB,
      ringKey: 'ring',
      applyStep: (_, { lineNumber }) =>
        lineNumber === 3
          ? { ok: true, committed: { ...receipt, parts: [], removedPartIds: [7] } }
          : {
              ok: true,
              partsPlaced: 1,
              committed: {
                ...receipt,
                parts: [{ ...sphere, partId: lineNumber + 6, s: lineNumber }],
              },
            },
    });
    expect(result.job.partsPlaced).toBe(2);
    expect(result.captureFor(result.job, 'ring')).toMatchObject({
      job: { partsPlaced: 1 },
      parts: [{ ...sphere, s: 2 }],
    });
  });

  it('denies stale, incomplete, duplicate and cancelled receipts', async () => {
    for (const committed of [
      undefined,
      { ...receipt, id: 'old' },
      { ...receipt, ownerId: 'other' },
      { ...receipt, ringKey: 'old' },
      { ...receipt, parts: [] },
      { ...receipt, parts: [{ ...sphere, radius: 0, partId: 7 }] },
      receipt,
    ]) {
      const result = await applyBuildStepStream(lines(committed === receipt ? 2 : 1), {
        enabled: true,
        job: BASE_JOB,
        ringKey: 'ring',
        applyStep: () => ({ ok: true, partsPlaced: 1, committed }),
      });
      expect(result.captureFor(result.job, 'ring')).toBeNull();
    }
    const controller = new AbortController();
    const result = await applyBuildStepStream(lines(1), {
      enabled: true,
      job: BASE_JOB,
      ringKey: 'ring',
      signal: controller.signal,
      applyStep: () => ({ ok: true, partsPlaced: 1, committed: receipt }),
    });
    expect(result.captureFor(result.job, 'ring')?.parts).toEqual([sphere]);
    controller.abort();
    expect(result.captureFor(result.job, 'ring')).toBeNull();
  });

  it('applies each valid step immediately on arrival before EOF and records exact latency and count metrics', async () => {
    let now = 1000;
    const nowMs = () => now;
    const { recorder, hists, counts } = createFakeObs();

    const holder: { controller?: ReadableStreamDefaultController<Uint8Array> } = {};
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        holder.controller = controller;
      },
    });

    const updates: BuildJobUpdate[] = [];
    const jobSink: SidekickJobCardSink = {
      update(job) {
        updates.push(job);
      },
    };
    const progressCalls: BuildJobUpdate[] = [];
    const appliedOrder: string[] = [];

    let resolveFirstApplied: (() => void) | null = null;
    const firstApplied = new Promise<void>((resolve) => {
      resolveFirstApplied = resolve;
    });

    const runPromise = applyBuildStepStream(stream, {
      job: BASE_JOB,
      enabled: true,
      jobSink,
      onProgress: (state) => progressCalls.push(state),
      obs: recorder,
      nowMs,
      applyStep: async (step) => {
        appliedOrder.push(step.kind);
        if (step.kind === 'place') {
          now += 35; // apply work takes 35ms
          queueMicrotask(() => resolveFirstApplied?.());
          return { ok: true, partsPlaced: step.blueprint.parts.length };
        }
        if (step.kind === 'modify') {
          now += 20;
          return { ok: true, partsPlaced: 1 };
        }
        now += 5;
        return { ok: true };
      },
    });

    // Initial phase should already be thinking before any byte arrives.
    expect(updates).toHaveLength(1);
    expect(updates[0]?.phase).toBe('thinking');

    // Enqueue only step 1 at t=+120ms (stream remains open!).
    now = 1120;
    holder.controller?.enqueue(encoder.encode(`${JSON.stringify(PLACE_STEP)}\n`));
    await firstApplied;
    // Wait a tick for post-apply state emission.
    await Promise.resolve();

    // First step is ALREADY applied and first_reply_ms / first_change_ms recorded BEFORE step 2 or EOF!
    expect(appliedOrder).toEqual(['place']);
    expect(hists.get(SIDEKICK_JOB_FIRST_REPLY_MS)).toEqual([120]);
    expect(hists.get(SIDEKICK_JOB_FIRST_CHANGE_MS)).toEqual([155]);
    expect(hists.get(SIDEKICK_JOB_MS)).toBeUndefined();
    expect(updates.at(-1)).toMatchObject({
      id: 'job-1',
      phase: 'building',
      partsPlaced: 2,
      stepsSkipped: 0,
    });

    // Enqueue step 2 (modify) and step 3 (save) later, then close stream.
    now = 1400;
    holder.controller?.enqueue(
      encoder.encode(`${JSON.stringify(MODIFY_STEP)}\n${JSON.stringify(SAVE_STEP)}\n`),
    );
    holder.controller?.close();

    const result = await runPromise;

    expect(appliedOrder).toEqual(['place', 'modify', 'save']);
    expect(result.aborted).toBe(false);
    expect(result.appliedSteps).toBe(3);
    expect(result.skippedSteps).toBe(0);
    expect(result.skipped).toEqual([]);
    expect(result.job).toEqual({
      ...BASE_JOB,
      phase: 'done',
      partsPlaced: 3,
      stepsSkipped: 0,
    });
    expect(progressCalls).toEqual(updates);
    expect(result.metrics).toEqual({
      firstReplyMs: 120,
      firstChangeMs: 155,
      totalMs: 425,
      steps: 3,
      skipped: 0,
    });
    expect(hists.get(SIDEKICK_JOB_FIRST_REPLY_MS)).toEqual([120]);
    expect(hists.get(SIDEKICK_JOB_FIRST_CHANGE_MS)).toEqual([155]);
    expect(hists.get(SIDEKICK_JOB_MS)).toEqual([425]);
    expect(counts.get(SIDEKICK_JOB_STEPS)).toEqual([3]);
    expect(counts.get(SIDEKICK_JOB_SKIPPED)).toEqual([0]);
  });

  it('skips and counts bad JSON, invalid steps, oversize lines, rejected steps, and throwing appliers while applying valid steps', async () => {
    let now = 500;
    const { recorder, hists, counts } = createFakeObs();
    const skippedEvents: SkippedStepInfo[] = [];
    const updates: BuildJobUpdate[] = [];

    const badJson = '{"kind":"place", broken';
    const badSchema = JSON.stringify({ kind: 'place', at: '@target', blueprint: { v: 2 } });
    const rejectedStep: BuildStep = {
      kind: 'modify',
      target: '@selected',
      op: 'rotate',
      turns: 1,
    };
    const throwingStep: BuildStep = {
      kind: 'modify',
      target: '@selected',
      op: 'swap_material',
      mat: 1,
    };
    const overlongLine = `{"kind":"save","tags":["${'a'.repeat(500)}"]}`;

    const lines = [
      badJson,
      badSchema,
      JSON.stringify(PLACE_STEP),
      overlongLine,
      JSON.stringify(rejectedStep),
      JSON.stringify(throwingStep),
      JSON.stringify(MODIFY_STEP),
    ];

    async function* timedStream() {
      for (const line of lines) {
        now += 10;
        yield `${line}\n`;
      }
    }

    const applied: BuildStep[] = [];
    const result = await applyBuildStepStream(timedStream(), {
      job: BASE_JOB,
      enabled: true,
      maxLineChars: 240,
      obs: recorder,
      nowMs: () => now,
      jobSink: { update: (u) => updates.push(u) },
      onSkip: (info) => skippedEvents.push(info),
      applyStep: (step): StepApplyOutcome => {
        if (step.kind === 'modify' && step.op === 'rotate') {
          return { ok: false, reason: 'nothing_selected' };
        }
        if (step.kind === 'modify' && step.op === 'swap_material') {
          throw new Error('sim_busy');
        }
        applied.push(step);
        return { ok: true, partsPlaced: step.kind === 'place' ? 2 : 1 };
      },
    });

    expect(applied).toEqual([PLACE_STEP, MODIFY_STEP]);
    expect(result.appliedSteps).toBe(2);
    expect(result.skippedSteps).toBe(5);
    expect(result.job.phase).toBe('partial');
    expect(result.job.partsPlaced).toBe(3);
    expect(result.job.stepsSkipped).toBe(5);
    expect(skippedEvents).toEqual([
      { lineNumber: 1, kind: 'malformed_json', reason: 'malformed_json' },
      { lineNumber: 2, kind: 'invalid_step', reason: 'invalid_step_shape' },
      { lineNumber: 4, kind: 'line_too_long', reason: 'line_too_long' },
      { lineNumber: 5, kind: 'apply_rejected', reason: 'nothing_selected' },
      { lineNumber: 6, kind: 'apply_threw', reason: 'sim_busy' },
    ]);
    expect(result.skipped).toEqual(skippedEvents);
    // First reply was line 1 (+10ms); first change was line 3 (+30ms); total was 7 lines (+70ms).
    expect(result.metrics).toEqual({
      firstReplyMs: 10,
      firstChangeMs: 30,
      totalMs: 70,
      steps: 2,
      skipped: 5,
    });
    expect(hists.get(SIDEKICK_JOB_FIRST_REPLY_MS)).toEqual([10]);
    expect(hists.get(SIDEKICK_JOB_FIRST_CHANGE_MS)).toEqual([30]);
    expect(hists.get(SIDEKICK_JOB_MS)).toEqual([70]);
    expect(counts.get(SIDEKICK_JOB_STEPS)).toEqual([2]);
    expect(counts.get(SIDEKICK_JOB_SKIPPED)).toEqual([5]);
    expect(updates.at(-1)?.stepsSkipped).toBe(5);
  });

  it('marks job failed without recording first_change_ms when every step is invalid', async () => {
    let now = 0;
    const { recorder, hists, counts } = createFakeObs();
    const applyStep = vi.fn<StepApplier>(() => ({ ok: true }));

    const result = await applyBuildStepStream(stringIterable(['{bad\n', '{"kind":"nope"}\n']), {
      job: BASE_JOB,
      enabled: true,
      obs: recorder,
      nowMs: () => {
        now += 15;
        return now;
      },
      startedAtMs: 0,
      applyStep,
    });

    expect(applyStep).not.toHaveBeenCalled();
    expect(result.job.phase).toBe('failed');
    expect(result.job.reason).toBe('all_steps_skipped');
    expect(result.metrics.firstReplyMs).toBe(15);
    expect(result.metrics.firstChangeMs).toBeNull();
    expect(hists.get(SIDEKICK_JOB_FIRST_REPLY_MS)).toEqual([15]);
    expect(hists.get(SIDEKICK_JOB_FIRST_CHANGE_MS)).toBeUndefined();
    expect(counts.get(SIDEKICK_JOB_STEPS)).toEqual([0]);
    expect(counts.get(SIDEKICK_JOB_SKIPPED)).toEqual([2]);
  });

  it('cancels stalled ReadableStream and AsyncIterable immediately on AbortSignal while keeping placed parts', async () => {
    const abortController = new AbortController();
    let streamCancelled = false;
    const holder: { controller?: ReadableStreamDefaultController<Uint8Array> } = {};
    const stalledStream = new ReadableStream<Uint8Array>({
      start(controller) {
        holder.controller = controller;
      },
      cancel() {
        streamCancelled = true;
      },
    });

    let now = 200;
    const { recorder, counts } = createFakeObs();
    const applyStep = vi.fn<StepApplier>(() => {
      now += 25;
      return { ok: true, partsPlaced: 2 };
    });

    let firstPlaced = false;
    const runPromise = applyBuildStepStream(stalledStream, {
      job: BASE_JOB,
      enabled: true,
      signal: abortController.signal,
      obs: recorder,
      nowMs: () => now,
      onProgress: (state) => {
        if (state.partsPlaced === 2) firstPlaced = true;
      },
      applyStep,
    });

    now = 240;
    holder.controller?.enqueue(encoder.encode(`${JSON.stringify(PLACE_STEP)}\n`));
    await vi.waitFor(() => expect(firstPlaced).toBe(true));

    // Abort while waiting indefinitely for chunk 2.
    now = 300;
    abortController.abort('user_stopped');
    const result = await runPromise;

    expect(streamCancelled).toBe(true);
    expect(result.aborted).toBe(true);
    expect(result.job.phase).toBe('stopped');
    expect(result.job.partsPlaced).toBe(2);
    expect(result.appliedSteps).toBe(1);
    expect(counts.get(SIDEKICK_JOB_STEPS)).toEqual([1]);
    expect(counts.get(SIDEKICK_JOB_SKIPPED)).toEqual([0]);

    // Mid-stream abort on a stalled AsyncIterable closes iterator immediately.
    const iterAbort = new AbortController();
    let iterReturned = false;
    let iterSecondPullStarted = false;
    const stalledIterable: AsyncIterable<string> = {
      [Symbol.asyncIterator]() {
        let count = 0;
        return {
          next() {
            count += 1;
            if (count === 1) {
              return Promise.resolve({ value: `${JSON.stringify(PLACE_STEP)}\n`, done: false });
            }
            iterSecondPullStarted = true;
            return new Promise<IteratorResult<string>>(() => {});
          },
          return() {
            iterReturned = true;
            return Promise.resolve({ value: undefined, done: true });
          },
        };
      },
    };
    const iterApply = vi.fn<StepApplier>(() => ({ ok: true, partsPlaced: 2 }));
    const iterPromise = applyBuildStepStream(stalledIterable, {
      job: BASE_JOB,
      enabled: true,
      signal: iterAbort.signal,
      obs: recorder,
      applyStep: iterApply,
    });
    await vi.waitFor(() => expect(iterSecondPullStarted).toBe(true));
    iterAbort.abort('stop_iter');
    const iterResult = await iterPromise;
    expect(iterReturned).toBe(true);
    expect(iterResult.aborted).toBe(true);
    expect(iterResult.job.phase).toBe('stopped');
    expect(iterResult.job.partsPlaced).toBe(2);

    // Pre-aborted signal returns stopped immediately without reading an async iterable.
    let pulled = false;
    const neverStream: AsyncIterable<string> = {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            pulled = true;
            return new Promise(() => {});
          },
        };
      },
    };
    const preAborted = await applyBuildStepStream(neverStream, {
      job: BASE_JOB,
      enabled: true,
      signal: AbortSignal.abort(),
      obs: recorder,
      applyStep,
    });
    expect(pulled).toBe(false);
    expect(preAborted.aborted).toBe(true);
    expect(preAborted.job.phase).toBe('stopped');
  });

  it('handles transport stream errors mid-stream (partial vs failed) and abort during async applyStep', async () => {
    const { recorder } = createFakeObs();

    // Error after 1 valid step preserves partial progress.
    async function* failAfterOne(): AsyncGenerator<string> {
      yield `${JSON.stringify(PLACE_STEP)}\n`;
      throw new Error('stream_reset');
    }
    const partialRes = await applyBuildStepStream(failAfterOne(), {
      job: BASE_JOB,
      enabled: true,
      obs: recorder,
      applyStep: () => ({ ok: true, partsPlaced: 2 }),
    });
    expect(partialRes.job).toEqual({
      ...BASE_JOB,
      phase: 'partial',
      partsPlaced: 2,
      stepsSkipped: 0,
      reason: 'stream_reset',
    });

    // Error before any valid step fails the job.
    const failImmediately: AsyncIterable<string> = {
      [Symbol.asyncIterator]() {
        return {
          next() {
            return Promise.reject(new Error('connection_lost'));
          },
        };
      },
    };
    const failedRes = await applyBuildStepStream(failImmediately, {
      job: BASE_JOB,
      enabled: true,
      obs: recorder,
      applyStep: () => ({ ok: true }),
    });
    expect(failedRes.job).toEqual({
      ...BASE_JOB,
      phase: 'failed',
      partsPlaced: 0,
      stepsSkipped: 0,
      reason: 'connection_lost',
    });

    // Abort while async applyStep is in flight stops cleanly without counting a skip.
    const inFlightAbort = new AbortController();
    const inFlightRes = await applyBuildStepStream(
      stringIterable([`${JSON.stringify(PLACE_STEP)}\n`, `${JSON.stringify(MODIFY_STEP)}\n`]),
      {
        job: BASE_JOB,
        enabled: true,
        signal: inFlightAbort.signal,
        obs: recorder,
        applyStep: async () => {
          inFlightAbort.abort('cancelled_mid_apply');
          throw new Error('aborted');
        },
      },
    );
    expect(inFlightRes.aborted).toBe(true);
    expect(inFlightRes.job.phase).toBe('stopped');
    expect(inFlightRes.skippedSteps).toBe(0);

    // Stop landing while a step finishes still counts what that step placed (Undo needs it).
    const stopMidStep = new AbortController();
    const stoppedRes = await applyBuildStepStream(
      stringIterable([`${JSON.stringify(PLACE_STEP)}\n`, `${JSON.stringify(MODIFY_STEP)}\n`]),
      {
        job: BASE_JOB,
        enabled: true,
        signal: stopMidStep.signal,
        obs: recorder,
        applyStep: async () => {
          stopMidStep.abort('stop_pressed');
          return { ok: true, partsPlaced: 5 };
        },
      },
    );
    expect(stoppedRes.job.phase).toBe('stopped');
    expect(stoppedRes.job.partsPlaced).toBe(5);
    expect(stoppedRes.appliedSteps).toBe(1);

    // Without an explicit `enabled: true` nothing applies (fails closed).
    const closedApply = vi.fn<StepApplier>(() => ({ ok: true, partsPlaced: 1 }));
    const closedRes = await applyBuildStepStream(
      stringIterable([`${JSON.stringify(PLACE_STEP)}\n`]),
      {
        job: BASE_JOB,
        obs: recorder,
        applyStep: closedApply,
      },
    );
    expect(closedRes.job.reason).toBe('disabled');
    expect(closedApply).not.toHaveBeenCalled();
  });

  it('supports custom validators, fatal apply stops, save-only steps, and throwing obs sinks', async () => {
    let streamCancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(`${JSON.stringify(SAVE_STEP)}\n${JSON.stringify(PLACE_STEP)}\n`),
        );
      },
      cancel() {
        streamCancelled = true;
      },
    });

    const customValidator = vi.fn<StepValidator>((raw) => validateBuildStep(raw));
    const throwingObs: StreamObsRecorder = {
      hist() {
        throw new Error('obs_hist_down');
      },
      count() {
        throw new Error('obs_count_down');
      },
    };

    const result = await applyBuildStepStream(stream, {
      job: BASE_JOB,
      enabled: true,
      validateStep: customValidator,
      obs: throwingObs,
      applyStep: (step) => {
        if (step.kind === 'save') return { ok: true };
        return { ok: false, fatal: true, reason: 'protected_zone' };
      },
    });

    expect(customValidator).toHaveBeenCalledTimes(2);
    expect(streamCancelled).toBe(true);
    expect(result.job.phase).toBe('partial');
    expect(result.job.reason).toBe('protected_zone');
    expect(result.appliedSteps).toBe(1);
    expect(result.metrics.firstChangeMs).toBeNull();
  });
});

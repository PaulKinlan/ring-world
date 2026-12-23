// Run explicitly from the Vite game page after first frame; never imported by game boot.
import { BLUEPRINT_GRID_M, BLUEPRINT_STEP_H_M, type Blueprint, parseFlags } from '@arcward/core';
import { obs } from '@arcward/obs';
import { mountSidekickJobs } from '../jobs/index.ts';
import { type RunLayoutScriptOptions, runLayoutScript } from '../sandbox/index.ts';
import { applyBuildStepStream } from '../stream/index.ts';
import { assess, build, layout, p95 } from './build.ts';
import type { FrameSeries } from './host-timing.ts';

const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));

// Include the frame following the last mutation, even if the producer finishes between paints.
async function sample(work: (frames: () => number) => Promise<void>) {
  const intervals: number[] = [];
  const startMs = await frame();
  let last = startMs;
  let handle = 0;
  function record(now: number) {
    intervals.push(now - last);
    last = now;
    handle = requestAnimationFrame(record);
  }
  handle = requestAnimationFrame(record);
  try {
    await work(() => intervals.length);
    await frame();
    return { startMs, intervals };
  } finally {
    cancelAnimationFrame(handle);
  }
}

async function stream(bp: Blueprint, flags: string[]) {
  const panel = document.createElement('dialog');
  panel.className = 'aw-sidekick';
  document.body.append(panel);
  const job = { ownerId: 'pilot', sidekick: 'pilot:1', id: 'bench', taskId: 'bench' };
  const controller = new AbortController();
  const cards = mountSidekickJobs({
    panel,
    flags,
    ...job,
    onStop: () => controller.abort(),
    onUndo: () => controller.abort(),
  });
  try {
    panel.show();
    cards.enqueue({
      ...job,
      request: 'Build a tower',
      phase: 'waiting',
      partsPlaced: 0,
      stepsSkipped: 0,
    });
    // Replay a hosted response at one NDJSON chunk/frame without network or inference variance.
    const chunks = Array.from({ length: 64 }, (_, i) =>
      new TextEncoder().encode(
        `${JSON.stringify({
          kind: 'place',
          at: '@target',
          blueprint: { ...bp, parts: bp.parts.slice(i * 8, i * 8 + 8) },
        })}\n`,
      ),
    );
    async function* replay() {
      for (const chunk of chunks) {
        await frame();
        yield chunk;
      }
    }
    const result = await applyBuildStepStream(replay(), {
      enabled: true,
      job,
      jobSink: cards,
      signal: controller.signal,
      applyStep: (step) => ({
        ok: step.kind === 'place',
        partsPlaced: step.kind === 'place' ? step.blueprint.parts.length : 0,
      }),
    });
    if (result.job.phase !== 'done' || result.job.partsPlaced !== 512)
      throw new Error('Incomplete stream');
    await frame();
  } finally {
    cards.dispose();
    panel.remove();
  }
}

export async function runBuildBench(
  options: Pick<RunLayoutScriptOptions, 'createWorker'> = {},
  trace?: (phases: Record<'idle' | 'stream' | 'sandbox', FrameSeries>) => void,
) {
  const flags = parseFlags(location.search);
  if (
    !['sidekick', 'sidekick-build'].every(
      (name) => flags.has(name) && !flags.has(`no-${name}`) && !flags.has(`-${name}`),
    )
  ) {
    throw new Error('Open ?flags=sidekick,sidekick-build');
  }
  const bp = layout();
  build(bp);
  const sim = build(bp);
  const idle = await sample(async () => {
    for (let i = 0; i < 65; i++) await frame();
  });
  const streamed = await sample(() => stream(bp, [...flags]));
  // The worker's coldStartMs covers adapter creation. End-to-end timing also
  // includes worker boot, deferred Wasm initialization, transfers and validation.
  const total: number[] = [];
  const cold: number[] = [];
  const runs: number[] = [];
  const sandbox = await sample(async (frames) => {
    const source = `function layout() { const parts = []; for (let i=0; i<512; i++) {
      parts.push({kind:'stone-wall', s:i%8, u:Math.floor(i/8)%8, h:Math.floor(i/64), rot:0});
    } return {v:1, footprintM:[16,16], parts}; }`;
    do {
      const result = await runLayoutScript(
        {
          source,
          input: {
            site: {
              footprintM: [16, 16],
              gridM: BLUEPRINT_GRID_M,
              stepHM: BLUEPRINT_STEP_H_M,
              colsS: 8,
              colsU: 8,
              groundH: Array<number>(64).fill(0),
              waterCells: Array<boolean>(64).fill(false),
              seed: 7,
            },
            catalog: [{ kind: 'stone-wall', materials: 1 }],
            numbers: {},
          },
        },
        options,
      );
      if (!result.ok) throw new Error(`${result.code}: ${result.detail}`);
      if (result.blueprint.parts.length !== 512) throw new Error('Incomplete layout');
      total.push(result.timing.totalMs);
      cold.push(result.timing.coldStartMs);
      runs.push(result.timing.runMs);
      if (document.hidden) throw new Error('Keep the benchmark tab visible');
    } while (frames() < 65);
  });
  const samples = {
    tick: sim.ticks,
    validation: [sim.validation],
    idle: idle.intervals,
    stream: streamed.intervals,
    sandbox: sandbox.intervals,
    cold,
    total,
    run: runs,
  };
  for (const [name, values] of Object.entries(samples)) {
    const hist = obs.hist(`sidekick.build.bench.${name}_ms`);
    for (const value of values) hist.add(value);
  }
  const ms = {
    tick: Math.max(...sim.ticks),
    tickP95: p95(sim.ticks),
    validation: sim.validation,
    idle: p95(idle.intervals),
    stream: p95(streamed.intervals),
    sandbox: p95(sandbox.intervals),
    firstTotal: total[0],
    total: p95(total),
    firstCold: cold[0],
    cold: p95(cold),
    run: p95(runs),
  };
  const failures = assess(ms);
  trace?.({ idle, stream: streamed, sandbox });
  if (failures.length)
    throw new Error(`Over budget: ${failures.join(', ')}; ms: ${JSON.stringify(ms)}`);
  return ms;
}

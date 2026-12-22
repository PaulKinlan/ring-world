import type { Frame, Renderer } from './gpu.ts';
import { quantiles } from './patch.ts';

export async function benchmark(paths: Renderer[], progress: (frame: number) => void) {
  const runs = paths.map(({ path }) => ({
    path,
    cpuBytes: 0,
    gpuBytes: 0,
    build: [] as number[],
    submit: [] as number[],
    frame: [] as number[],
    editToFence: [] as number[],
    editToPaintOpportunity: [] as number[],
    shadow: [] as number[],
    prepass: [] as number[],
    colour: [] as number[],
    gpuFrame: [] as number[],
  }));
  // Warm both representations, then replay 30 changes. Swap which goes first
  // on alternate pairs of edits so neither always pays the first edit cost.
  for (let i = -20; i < 300; i++) {
    const view = i < 100 ? 'near' : i < 200 ? 'grazing' : 'far';
    const frame: Frame = {
      view,
      mode: 0,
      step: view === 'far' ? 2 : 1,
      cut: Math.floor(i / 10) % 2 === 0,
      pan: 3 * Math.sin((i * Math.PI) / 50),
    };
    for (const index of Math.floor(i / 20) % 2 === 0 ? [0, 1] : [1, 0]) {
      const renderer = paths[index],
        run = runs[index];
      if (!renderer || !run) continue;
      const start = performance.now();
      const sample = await renderer.draw(frame);
      if (i < 0) continue;
      run.cpuBytes = Math.max(run.cpuBytes, sample.cpuBytes);
      run.gpuBytes = sample.gpuBytes;
      if (i % 10 === 0) {
        run.build.push(sample.buildMs);
        run.editToFence.push(sample.frameMs);
        // Permit a compositor paint after the fence; this is not a display scanout timestamp.
        await new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
        run.editToPaintOpportunity.push(performance.now() - start);
      }
      run.submit.push(sample.submitMs);
      run.frame.push(sample.frameMs);
      for (const [j, t] of sample.gpu.entries())
        [run.shadow, run.prepass, run.colour, run.gpuFrame][j]?.push(t);
    }
    if (i % 10 === 0) progress(i);
  }
  return runs.map((run) =>
    Object.fromEntries(
      Object.entries(run).map(([k, v]) => [k, Array.isArray(v) ? quantiles(v) : v]),
    ),
  );
}

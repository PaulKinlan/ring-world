import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { measureBudget } from '../../packages/perfkit/src/index.ts';
import type { IsolatedTsExecution, IsolatedTsRunner } from './benchmarks.ts';

class StubNode {
  readonly nodeName: string;
  className = '';
  disabled = false;
  textContent = '';
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly children: StubNode[] = [];
  readonly listeners = new Map<string, Array<(ev?: unknown) => void>>();

  constructor(tag: string) {
    this.nodeName = tag.toUpperCase();
  }

  get tagName(): string {
    return this.nodeName;
  }

  setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }

  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  append(...nodes: StubNode[]): void {
    this.children.push(...nodes);
  }

  appendChild(node: StubNode): StubNode {
    this.children.push(node);
    return node;
  }

  replaceChildren(...nodes: StubNode[]): void {
    this.children.length = 0;
    this.children.push(...nodes);
  }

  addEventListener(type: string, cb: (ev?: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(cb);
    this.listeners.set(type, arr);
  }

  click(): void {
    for (const cb of this.listeners.get('click') ?? []) cb();
  }
}

function findNodes(root: StubNode, pred: (n: StubNode) => boolean, out: StubNode[] = []): StubNode[] {
  if (pred(root)) out.push(root);
  for (const child of root.children) findNodes(child, pred, out);
  return out;
}

function createStubDoc(): Document {
  return {
    createElement(tag: string) {
      return new StubNode(tag) as unknown as HTMLElement;
    },
    createElementNS(_ns: string, tag: string) {
      return new StubNode(tag) as unknown as SVGElement;
    },
  } as unknown as Document;
}

/** Creates an isolated Pure-TS fallback runner in Node via fresh module graph (`vi.resetModules()`). */
async function createNodeIsolatedTsRunner(): Promise<IsolatedTsRunner> {
  vi.resetModules();
  const det = await import('../../packages/detmath/src/index.ts');
  det.dsin(0);
  det.dcos(0);
  det.dtan(0);
  det.dexp(0);
  det.dlog(1);
  det.dhypot(3, 4);
  det.datan(0);
  det.datan2(1, 1);
  det.dpow(2, 3);

  const origDesc = Object.getOwnPropertyDescriptor(WebAssembly, 'Module');
  Object.defineProperty(WebAssembly, 'Module', {
    configurable: true,
    writable: true,
    value: function DisabledWasmModule(): never {
      throw new Error('Node Pure-TS isolation: WebAssembly.Module disabled');
    },
  });

  const tsBench = await import('./benchmarks.ts');
  const { presets, ringSpecFromName } = await import('../../packages/ringspec/src/index.ts');
  const tsWorldgen = await import('../../packages/worldgen/src/index.ts');
  const tsSim = await import('../../packages/sim/src/index.ts');
  const tsAudio = await import('../../packages/audio/src/index.ts');

  const inputs = tsBench.getSharedWorkloadInputs();
  const ring = ringSpecFromName('bench-ring-small', presets.small ?? { ringClass: 'small' }).spec;

  // Latch Pure-TS fallback mode inside the isolated module instances while WebAssembly.Module throws.
  try {
    const ctx = tsWorldgen.ringContext(ring);
    tsWorldgen.generateOverview(ctx, 32, 8);
    tsWorldgen.generateTile(ctx, { level: 0, ts: 42, tu: 0 });
    const c0 = inputs.craftInitControls[0];
    if (c0) {
      const s0 = tsSim.createCraftState(
        tsSim.ringPosFromNorm(ring, 0.1, 0, 8),
        ring.circumferenceM,
        'flycycle',
      );
      tsSim.stepCraft(s0, ring, null, null, c0, 1 / 60);
    }
    tsSim.clusterPresenceBeacons(
      ring,
      tsSim.ringPosFromNorm(ring, 0.25, 0, 120),
      inputs.presenceHeartbeats.slice(0, 8),
      { simTimeS: 1000 },
    );
    const prof = tsAudio.musicProfileFromRing(ring);
    tsAudio.renderMusicBloomToBuffers(prof, 'overlook', 48_000, 0.05);
  } finally {
    if (origDesc) Object.defineProperty(WebAssembly, 'Module', origDesc);
  }

  vi.resetModules();

  return {
    async runBenchmark(id: string, _scale, iters: number): Promise<IsolatedTsExecution> {
      let values: Float64Array = new Float64Array(0);
      let measuredMs = 0;

      if (id === 'worldgen-overview') {
        const ctx = tsWorldgen.ringContext(ring);
        let lastOv = tsWorldgen.generateOverview(ctx, 256, 32);
        const budget = await measureBudget(
          () => {
            lastOv = tsWorldgen.generateOverview(ctx, 256, 32);
          },
          { rounds: iters, warmups: 1, pauseMs: 0 },
        );
        measuredMs = Math.max(0.0001, budget.normalisedMs);
        values = tsBench.extractOverviewValues(lastOv.heights, lastOv.albedo);
      } else if (id === 'worldgen-terrain') {
        const ctx = tsWorldgen.ringContext(ring);
        const key = { level: 0, ts: 42, tu: 0 } as const;
        let lastTile = tsWorldgen.generateTile(ctx, key);
        const budget = await measureBudget(
          () => {
            lastTile = tsWorldgen.generateTile(ctx, key);
          },
          { rounds: iters, warmups: 1, pauseMs: 0 },
        );
        measuredMs = Math.max(0.0001, budget.normalisedMs);
        values = tsBench.extractTileValues(lastTile);
      } else if (id === 'sim-craft') {
        const startPos = tsSim.ringPosFromNorm(ring, 0.125, 0.05, 8);
        const c0 = inputs.craftInitControls[0]!;
        const c1 = inputs.craftInitControls[1]!;
        const runCraft = (): Float64Array => {
          let state = tsSim.createCraftState(startPos, ring.circumferenceM, 'flycycle');
          for (let t = 0; t < 600; t++) {
            state = tsSim.stepCraft(state, ring, null, null, t === 0 ? c0 : c1, 1 / 60);
          }
          return new Float64Array([
            state.pos.ts0,
            state.pos.s,
            state.pos.u,
            state.pos.h,
            state.velS,
            state.velU,
            state.velH,
            state.energy,
            state.effectiveG,
          ]);
        };
        const budget = await measureBudget(
          () => {
            values = runCraft();
          },
          { rounds: iters, warmups: 1, pauseMs: 0 },
        );
        measuredMs = Math.max(0.0001, budget.normalisedMs);
      } else if (id === 'sim-presence') {
        const viewer = tsSim.ringPosFromNorm(ring, 0.25, 0, 120);
        const runPresence = (): Float64Array => {
          const clusters = tsSim.clusterPresenceBeacons(ring, viewer, inputs.presenceHeartbeats, {
            simTimeS: 1000,
          });
          const out = new Float64Array(clusters.length * 4);
          for (let i = 0; i < clusters.length; i++) {
            const cl = clusters[i];
            if (!cl) continue;
            out[i * 4] = cl.phiRad;
            out[i * 4 + 1] = cl.uNorm;
            out[i * 4 + 2] = cl.chordDistanceM;
            out[i * 4 + 3] = cl.count;
          }
          return out;
        };
        const budget = await measureBudget(
          () => {
            values = runPresence();
          },
          { rounds: iters, warmups: 1, pauseMs: 0 },
        );
        measuredMs = Math.max(0.0001, budget.normalisedMs);
      } else if (id === 'audio-music') {
        const profile = tsAudio.musicProfileFromRing(ring);
        const runAudio = (): Float64Array => {
          const res = tsAudio.renderMusicBloomToBuffers(profile, 'overlook', 48_000, 0.5);
          const stride = 64;
          const n = Math.floor(res.left.length / stride);
          const out = new Float64Array(n * 2);
          for (let i = 0; i < n; i++) {
            out[i * 2] = res.left[i * stride] ?? 0;
            out[i * 2 + 1] = res.right[i * stride] ?? 0;
          }
          return out;
        };
        const budget = await measureBudget(
          () => {
            values = runAudio();
          },
          { rounds: iters, warmups: 1, pauseMs: 0 },
        );
        measuredMs = Math.max(0.0001, budget.normalisedMs);
      } else {
        throw new RangeError(`Unexpected TS fallback benchmark id: ${id}`);
      }

      return { tsMs: measuredMs, values };
    },
  };
}

describe('wasm-kernel-bench-lab', () => {
  it('audits live WebAssembly.Module budgets (<= 4,096 B) and zero-import contracts', async () => {
    const { auditLiveWasmModules, MAX_SYNC_WASM_BYTES } = await import('./benchmarks.ts');
    const entries = auditLiveWasmModules();
    expect(entries.length).toBeGreaterThanOrEqual(11);

    for (const e of entries) {
      expect(e.withinBudget).toBe(true);
      expect(e.byteLength).toBeGreaterThan(0);
      expect(e.byteLength).toBeLessThanOrEqual(MAX_SYNC_WASM_BYTES);
    }

    const byName = new Map(entries.map((e) => [e.binaryName, e]));
    expect(byName.get('detmath-elem.wasm')?.importsCount).toBe(0);
    expect(byName.get('detmath-pow.wasm')?.importsCount).toBe(0);
    expect(byName.get('detmath-rempio2.wasm')?.importsCount).toBe(0);
    expect(byName.get('noise-fractal.wasm')?.importsCount).toBe(0);
    expect(byName.get('overview-kernel.wasm')?.importsCount).toBe(0);
    expect(byName.get('craft-kernel.wasm')?.importsCount).toBe(0);
    expect(byName.get('presence-kernel.wasm')?.importsCount).toBe(0);
    expect(byName.get('music-kernel.wasm')?.importsCount).toBe(0);
  });

  it('executes all 10 WASM vs Pure-TS benchmarks across 5 packages with verified parity', async () => {
    const tsRunner = await createNodeIsolatedTsRunner();
    const { BENCHMARK_SPECS, geometricMeanSpeedup, runAllBenchmarks } = await import(
      './benchmarks.ts'
    );

    const results = await runAllBenchmarks({
      scale: 'fast',
      isolatedTsRunner: tsRunner,
    });

    // Real Rule-9 10x CI check on geometric benchmark suite overhead (< 200 ms normal -> < 2,000 ms cap).
    const timedCheck = await measureBudget(
      async () => {
        await runAllBenchmarks({
          domain: 'detmath',
          scale: 'fast',
          isolatedTsRunner: tsRunner,
        });
      },
      { rounds: 3, warmups: 1, pauseMs: 0 },
    );
    expect(timedCheck.normalisedMs).toBeLessThan(2000);

    expect(results).toHaveLength(BENCHMARK_SPECS.length);
    for (const r of results) {
      expect(r.parityPass).toBe(true);
      expect(r.samplesCompared).toBeGreaterThan(0);
      expect(r.wasmMs).toBeGreaterThan(0);
      expect(r.tsMs).toBeGreaterThan(0);
      console.log(
        `[wasm-kernel-bench] ${r.id}: wasm=${r.wasmMs.toFixed(4)}ms ts=${r.tsMs.toFixed(4)}ms speedup=${r.speedup.toFixed(2)}x maxDiff=${r.maxAbsDiff.toExponential(1)} maxULP=${r.maxUlpDiff}`,
      );
    }
    const geo = geometricMeanSpeedup(results);
    expect(geo).toBeGreaterThan(0);
    console.log(
      `[wasm-kernel-bench] geoMean=${geo.toFixed(2)}x detmathSuite=${timedCheck.normalisedMs.toFixed(3)}ms (budget 200ms, 10x CI cap 2000ms, factor=${timedCheck.runnerFactor.toFixed(2)})`,
    );
  });

  it('mounts zero-innerHTML UI with SVG chart, domain filters, and interactive Run controls', async () => {
    const { BENCHMARK_SPECS } = await import('./benchmarks.ts');
    const { mountWasmKernelBenchLab } = await import('./main.ts');
    const tsRunner = await createNodeIsolatedTsRunner();

    const doc = createStubDoc();
    const root = new StubNode('main');
    const unmount = mountWasmKernelBenchLab(root as unknown as HTMLElement, doc, {
      isolatedTsRunner: tsRunner,
      now: () => Date.now(),
    });

    const cards = findNodes(root, (n) => n.tagName === 'ARTICLE');
    expect(cards).toHaveLength(BENCHMARK_SPECS.length);

    const svgs = findNodes(root, (n) => n.tagName === 'SVG');
    expect(svgs).toHaveLength(1);

    const domainBtn = findNodes(
      root,
      (n) => n.tagName === 'BUTTON' && n.textContent === 'worldgen',
    )[0];
    expect(domainBtn).toBeDefined();
    domainBtn?.click();

    const worldgenCards = findNodes(root, (n) => n.tagName === 'ARTICLE');
    expect(worldgenCards).toHaveLength(2);

    const runOneBtn = findNodes(
      root,
      (n) => n.tagName === 'BUTTON' && n.getAttribute('data-run-bench') === 'worldgen-overview',
    )[0];
    expect(runOneBtn).toBeDefined();
    runOneBtn?.click();
    await new Promise((resolve) => setTimeout(resolve, 40));

    const status = findNodes(root, (n) => n.getAttribute('role') === 'status')[0];
    expect(status?.textContent).toContain('generateOverview');

    unmount();
    expect(root.children).toHaveLength(0);

    // Enforce zero unsafe DOM HTML writes across all demo TypeScript sources.
    const here = dirname(fileURLToPath(import.meta.url));
    for (const file of ['benchmarks.ts', 'ts-fallback.worker.ts', 'main.ts']) {
      const src = readFileSync(join(here, file), 'utf8');
      expect(src).not.toMatch(/\.\s*(?:innerHTML|outerHTML)\b\s*=|\.\s*insertAdjacentHTML\s*\(/);
    }
    const html = readFileSync(join(here, 'index.html'), 'utf8');
    expect(html).not.toContain('!important');
  });
});

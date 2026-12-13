import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { measureBudget } from '../../packages/perfkit/src/index.ts';
import { mountTerminatorWeatherLab, renderTerminatorChartSvg } from './main.ts';
import {
  type LabRingId,
  type TerminatorLabInput,
  type TerminatorLabResult,
  normZero,
  runTerminatorWeather,
} from './physics.ts';
import {
  TERMINATOR_WASM_B64,
  TERMINATOR_WASM_BYTES,
  decodeBase64Bytes,
  isTerminatorWasmAvailable,
  setForceTsTerminator,
  stepTerminatorFieldTs,
  stepTerminatorFieldWasm,
} from './wasm.ts';

describe('terminator-weather-lab WAT/WASM & physics', () => {
  it('verifies <= 4,096 B WAT/WASM binary parity against terminator.wasm on disk', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const wasmDisk = readFileSync(join(dir, 'terminator.wasm'));
    const decoded = decodeBase64Bytes(TERMINATOR_WASM_B64);
    expect(wasmDisk.length).toBeLessThanOrEqual(4096);
    expect(wasmDisk.length).toBe(TERMINATOR_WASM_BYTES);
    expect(Buffer.compare(Buffer.from(decoded), wasmDisk)).toBe(0);
    expect(isTerminatorWasmAvailable()).toBe(true);

    const inst = new WebAssembly.Instance(new WebAssembly.Module(decoded));
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(2 * 65_536);
    expect(() => mem.grow(1023)).toThrow(RangeError);
  });

  it('maintains < 1e-5 parity between WASM and TypeScript across presets & inertia', () => {
    for (const ringId of ['great', 'small', 'bishop'] as const) {
      const wasmRes = runTerminatorWeather({
        ringId,
        squareCount: 20,
        thermalInertia: 0.35,
        dayFrac: 0.25,
        sampleCount: 512,
        engine: 'wasm',
      });
      const tsRes = runTerminatorWeather({
        ringId,
        squareCount: 20,
        thermalInertia: 0.35,
        dayFrac: 0.25,
        sampleCount: 512,
        engine: 'ts',
      });
      expect(wasmRes.engineUsed).toBe('wasm');
      expect(tsRes.engineUsed).toBe('ts');
      let maxDiff = 0;
      for (let i = 0; i < 512; i += 1) {
        const dt = Math.abs((wasmRes.tempsC[i] ?? 0) - (tsRes.tempsC[i] ?? 0));
        const ds = Math.abs((wasmRes.shearsMps[i] ?? 0) - (tsRes.shearsMps[i] ?? 0));
        if (dt > maxDiff) maxDiff = dt;
        if (ds > maxDiff) maxDiff = ds;
      }
      expect(maxDiff).toBeLessThan(1e-5);
      expect(wasmRes.thermalDropC).toBeGreaterThan(15);
      expect(wasmRes.peakShearMps).toBeGreaterThan(20);
      console.info(
        `[terminator-lab] ${ringId}: spin=${(wasmRes.spinVelocityMps / 1000).toFixed(2)}km/s drop=${wasmRes.thermalDropC.toFixed(2)}C shear=${wasmRes.peakShearMps.toFixed(2)}m/s maxDiff=${maxDiff.toExponential(2)}`,
      );
    }
  });

  it('falls back cleanly to pure TS when WASM is forced off and guards NaN/-0', () => {
    expect(Object.is(normZero(-0), 0)).toBe(true);
    expect(normZero(Number.NaN)).toBe(0);

    try {
      setForceTsTerminator(true);
      const fallback = runTerminatorWeather({
        ringId: 'bishop',
        squareCount: Number.NaN,
        thermalInertia: -0,
        dayFrac: Number.POSITIVE_INFINITY,
        sampleCount: 64,
        engine: 'wasm',
      });
      expect(fallback.engineUsed).toBe('ts');
      expect(Number.isFinite(fallback.thermalDropC)).toBe(true);
      expect(Number.isFinite(fallback.peakShearMps)).toBe(true);
    } finally {
      setForceTsTerminator(false);
    }
  });

  it('benchmarks 4096-cell WASM vs TS throughput under Rule-9 10x ceiling', async () => {
    const N = 4096;
    const wasmStats = await measureBudget(
      () => {
        runTerminatorWeather({
          ringId: 'great',
          squareCount: 20,
          thermalInertia: 0.35,
          sampleCount: N,
          engine: 'wasm',
        });
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );
    const tsStats = await measureBudget(
      () => {
        runTerminatorWeather({
          ringId: 'great',
          squareCount: 20,
          thermalInertia: 0.35,
          sampleCount: N,
          engine: 'ts',
        });
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );
    console.info(
      `[terminator-lab] 4096-cell wasm=${wasmStats.normalisedMs.toFixed(4)}ms ts=${tsStats.normalisedMs.toFixed(4)}ms speedup=${(tsStats.normalisedMs / Math.max(1e-6, wasmStats.normalisedMs)).toFixed(2)}x (factor=${wasmStats.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 0.50 ms; Rule-9 10x CI cap <= 5.00 ms
    expect(wasmStats.normalisedMs).toBeLessThan(5.0);
  });

  it('mounts interactive SVG UI safely without innerHTML', () => {
    const nodes: Array<{ tag: string; ns: string | null }> = [];
    const makeStub = (tag: string, ns: string | null = null) => {
      nodes.push({ tag, ns });
      return {
        tagName: tag.toUpperCase(),
        namespaceURI: ns,
        className: '',
        children: [] as unknown[],
        attributes: {} as Record<string, string>,
        textContent: '',
        append(...c: unknown[]) {
          this.children.push(...c);
        },
        appendChild(c: unknown) {
          this.children.push(c);
          return c;
        },
        replaceChildren(...c: unknown[]) {
          this.children = [...c];
        },
        setAttribute(k: string, v: string) {
          this.attributes[k] = v;
        },
        addEventListener() {},
      };
    };
    const fakeDoc = {
      createElement: (tag: string) => makeStub(tag, null),
      createElementNS: (ns: string, tag: string) => makeStub(tag, ns),
    };
    const host = makeStub('main');
    const dispose = mountTerminatorWeatherLab(
      host as unknown as HTMLElement,
      fakeDoc as unknown as Document,
    );
    expect(host.children.length).toBe(3);
    expect(nodes.some((n) => n.ns === 'http://www.w3.org/2000/svg')).toBe(true);
    dispose();
    dispose();
    expect(host.children.length).toBe(0);

    const noop = mountTerminatorWeatherLab(
      null as unknown as HTMLElement,
      null as unknown as Document,
    );
    expect(() => noop()).not.toThrow();
  });

  it('guards prototype-polluted ringId, nullish/non-finite kernel inputs, and non-finite SVG paths', () => {
    const protoRes = runTerminatorWeather({
      ringId: 'toString' as LabRingId,
      squareCount: 10,
      thermalInertia: 0.35,
      sampleCount: 32,
    });
    expect(protoRes.ringId).toBe('great');
    expect(protoRes.ringLabel).toBe('Great Ring');

    const nullRes = runTerminatorWeather(null as unknown as TerminatorLabInput);
    expect(nullRes.ringId).toBe('great');

    expect(decodeBase64Bytes(null as unknown as string).length).toBe(0);
    expect(
      stepTerminatorFieldWasm(
        Number.NaN,
        0,
        2,
        0.5,
        0.35,
        10,
        new Float64Array(4),
        new Float64Array(4),
      ),
    ).toBe('ts');
    expect(
      stepTerminatorFieldWasm(
        4,
        0,
        2,
        0.5,
        0.35,
        10,
        null as unknown as Float64Array,
        new Float64Array(4),
      ),
    ).toBe('ts');
    const outT = new Float64Array(4);
    const outS = new Float64Array(4);
    stepTerminatorFieldTs(4, Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN, outT, outS);
    for (let i = 0; i < 4; i += 1) {
      expect(Number.isFinite(outT[i])).toBe(true);
      expect(Number.isFinite(outS[i])).toBe(true);
    }

    const pathD: string[] = [];
    const fakeDoc = {
      createElementNS: (_ns: string, tag: string) => ({
        tagName: tag.toUpperCase(),
        children: [] as unknown[],
        setAttribute(k: string, v: string) {
          if (tag === 'path' && k === 'd') pathD.push(v);
        },
        appendChild(c: unknown) {
          this.children.push(c);
          return c;
        },
      }),
    };
    const badRes = {
      ...protoRes,
      peakShearMps: Number.NaN,
      tempsC: new Float64Array([Number.NaN, Number.POSITIVE_INFINITY]),
      shearsMps: new Float64Array([Number.NaN, Number.NEGATIVE_INFINITY]),
    } as unknown as TerminatorLabResult;
    renderTerminatorChartSvg(fakeDoc as unknown as Document, badRes);
    expect(pathD.length).toBe(2);
    for (const d of pathD) {
      expect(d).not.toContain('NaN');
      expect(d).not.toContain('Infinity');
    }
  });
});

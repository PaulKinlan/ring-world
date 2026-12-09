// Pure Node completeness & functional verification tests for packages/light/workbench/
// (0 raw performance.now(), 0 innerHTML).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIGHT_BLOCK_FLOATS } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  buildWorkbenchSpec,
  computeIrradianceBreakdown,
  countArtificialSegments,
  evaluateArtificialRingDiagnostics,
  jumpFractionForSpectacle,
  RING_PRESET_ORDER,
  safeTimings,
  wrapUnit,
} from '../workbench/model.ts';
import {
  ARTIFICIAL_SEGMENTS,
  createLightSample,
  lightAtInto,
  lightUniforms,
  sampleLightMirror,
} from './index.ts';

const WORKBENCH_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../workbench');

function readWorkbenchFile(name: string): string {
  return readFileSync(resolve(WORKBENCH_DIR, name), 'utf8');
}

function collectMatches(source: string, re: RegExp): string[] {
  const out = new Set<string>();
  for (const m of source.matchAll(re)) {
    const val = m[1];
    if (val) out.add(val);
  }
  return [...out].sort();
}

describe('packages/light/workbench completeness & DOM bindings', () => {
  it('wires every byId, getElementById, form namedItem, option value, and button attribute to index.html with zero innerHTML', () => {
    const html = readWorkbenchFile('index.html');
    const mainTs = readWorkbenchFile('main.ts');
    const modelTs = readWorkbenchFile('model.ts');

    // Guard against unsafe HTML sink regressions (assignment / insertAdjacentHTML, ignoring comments).
    for (const fileText of [html, mainTs, modelTs]) {
      expect(fileText).not.toMatch(/\.\s*(?:innerHTML|outerHTML)\s*=|\.insertAdjacentHTML\s*\(/);
    }

    const htmlIds = new Set(collectMatches(html, /\bid="([^"]+)"/g));
    const htmlNames = new Set(collectMatches(html, /\bname="([^"]+)"/g));
    const htmlLampChoices = collectMatches(html, /\bdata-lamp="([^"]+)"/g);
    const htmlJumpTargets = collectMatches(html, /\bdata-jump="([^"]+)"/g);

    const byIdRefs = collectMatches(mainTs, /\bbyId(?:<[^>]+>)?\('([^']+)'\)/g);
    const getByIdRefs = collectMatches(mainTs, /\bgetElementById\('([^']+)'\)/g);
    const namedRefs = collectMatches(mainTs, /\.elements\.namedItem\('([^']+)'\)/g);

    expect(byIdRefs.length).toBeGreaterThanOrEqual(20);
    for (const id of [...byIdRefs, ...getByIdRefs]) {
      expect(htmlIds.has(id)).toBe(true);
    }

    expect(namedRefs.length).toBeGreaterThanOrEqual(15);
    for (const name of namedRefs) {
      expect(htmlNames.has(name)).toBe(true);
    }

    // Artificial lamp & spectacle jump buttons match model choices cleanly.
    expect(htmlLampChoices).toEqual(['axis-line', 'preset', 'track-sun']);
    expect(htmlJumpTargets).toEqual(['dawn', 'dusk', 'eclipse', 'noon']);
    expect(html).toContain('value="preset"');
    expect(html).toContain('value="artificial"');
    expect(html).toContain('value="axis-line"');
    expect(html).toContain('value="track-sun"');
    expect(mainTs).toContain('./model.ts');
  });

  it('covers all 5 ring classes from @arcward/ringspec, shadow-square scrub, WGSL mirror parity, and arch bounce', () => {
    const allPresetKeys = Object.keys(presets).sort();
    expect([...RING_PRESET_ORDER].sort()).toEqual(allPresetKeys);

    const cpuOut = createLightSample();
    const mirrorOut = createLightSample();
    const uniforms = new Float32Array(LIGHT_BLOCK_FLOATS);

    for (const presetId of RING_PRESET_ORDER) {
      const { spec, supportsArtificial } = buildWorkbenchSpec({
        presetId,
        ringName: 'amber-hollow',
        lightChoice: 'preset',
        artCondition: 1,
        squaresPhaseDeg: 0,
        sFrac: 0.25,
        uNorm: 0.1,
        repairedMask: 0,
      });
      expect(spec.ringClass).toBe(presetId);
      expect(supportsArtificial).toBe(presetId !== 'great');

      const timings = safeTimings(spec);
      expect(timings.dayS).toBeGreaterThan(0);
      expect(timings.duskS).toBeGreaterThanOrEqual(0);

      for (const jump of ['dawn', 'noon', 'dusk', 'eclipse'] as const) {
        const frac = jumpFractionForSpectacle(spec, jump, 0.25, 0);
        expect(frac).toBeGreaterThanOrEqual(0);
        expect(frac).toBeLessThan(1);

        const timeS = wrapUnit(frac) * timings.dayS;
        const s = 0.25 * spec.circumferenceM;
        const u = 0.1 * spec.widthM * 0.5;
        lightAtInto(spec, s, u, timeS, cpuOut);
        lightUniforms(spec, timeS, uniforms);
        sampleLightMirror(uniforms, 0.25, 0.1, mirrorOut);

        expect(mirrorOut.sunVisible).toBeCloseTo(cpuOut.sunVisible, 4);
        expect(mirrorOut.skyLight).toBeCloseTo(cpuOut.skyLight, 4);

        const irr = computeIrradianceBreakdown(spec, cpuOut, 0.25, u, timeS);
        expect(Number.isFinite(irr.totalWm2)).toBe(true);
        expect(irr.totalWm2).toBeGreaterThanOrEqual(irr.directWm2);
        expect(irr.archBounceWm2).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('exercises shadow-square phase shifting and artificial 24-segment fault diagnostics & repair mask', () => {
    const a = buildWorkbenchSpec({
      presetId: 'great',
      ringName: 'eclipse-lab',
      lightChoice: 'preset',
      artCondition: 1,
      squaresPhaseDeg: -90,
      sFrac: 0,
      uNorm: 0,
      repairedMask: 0,
    }).spec;
    const b = buildWorkbenchSpec({
      presetId: 'great',
      ringName: 'eclipse-lab',
      lightChoice: 'preset',
      artCondition: 1,
      squaresPhaseDeg: 90,
      sFrac: 0,
      uNorm: 0,
      repairedMask: 0,
    }).spec;
    expect(a.light.kind).toBe('squares');
    expect(b.light.kind).toBe('squares');
    if (a.light.kind === 'squares' && b.light.kind === 'squares') {
      expect(b.light.plates.phase - a.light.plates.phase).toBeCloseTo(Math.PI, 6);
    }

    const { spec: damaged } = buildWorkbenchSpec({
      presetId: 'tuned',
      ringName: 'spine-lab',
      lightChoice: 'axis-line',
      artCondition: 0.25,
      squaresPhaseDeg: 0,
      sFrac: 0,
      uNorm: 0,
      repairedMask: 0,
    });
    const before = countArtificialSegments(damaged, 0);
    expect(before.dead + before.dim + before.healthy).toBe(ARTIFICIAL_SEGMENTS);
    expect(before.dead + before.dim).toBeGreaterThan(0);

    const allRepairedMask = (1 << ARTIFICIAL_SEGMENTS) - 1;
    const after = countArtificialSegments(damaged, allRepairedMask);
    expect(after.dead).toBe(0);
    expect(after.dim).toBe(0);
    expect(after.healthy).toBe(ARTIFICIAL_SEGMENTS);

    const diags = evaluateArtificialRingDiagnostics(damaged, 100, allRepairedMask);
    expect(diags).toHaveLength(ARTIFICIAL_SEGMENTS);
    expect(diags.every((d) => d.fault === 'nominal')).toBe(true);
  });

  it('evaluates full-ring irradiance breakdown sweep within CPU budget', async () => {
    const { spec } = buildWorkbenchSpec({
      presetId: 'great',
      ringName: 'amber-hollow',
      lightChoice: 'preset',
      artCondition: 1,
      squaresPhaseDeg: 0,
      sFrac: 0,
      uNorm: 0,
      repairedMask: 0,
    });
    const out = createLightSample();
    const { dayS } = safeTimings(spec);
    // Real sweep budget (64 samples + opposite-arch bounce) < 0.2 ms; 10x CI limit = 2.0 ms.
    const m = await measureBudget(
      () => {
        for (let i = 0; i < 64; i++) {
          const t = (i / 64) * dayS;
          lightAtInto(spec, 0, 0, t, out);
          computeIrradianceBreakdown(spec, out, 0, 0, t);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    expect(m.normalisedMs).toBeLessThan(2.0);
  });
});

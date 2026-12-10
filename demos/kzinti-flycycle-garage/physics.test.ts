import { describe, expect, it } from 'vitest';
import { measureBudget } from '../../packages/perfkit/src/index.ts';
import { mountKzintiGarage, renderEnvelopeSvg } from './main.ts';
import {
  GARAGE_CRAFTS,
  GARAGE_RINGS,
  type GarageCraftId,
  type GarageEvaluation,
  type GarageInput,
  type GarageRingId,
  computeEffectiveGravity,
  evaluateCraftEnvelope,
  normZero,
} from './physics.ts';

describe('kzinti-flycycle-garage physics & demo', () => {
  it('derives Rule-7 v_spin = sqrt(g0*R) and exact antispinward zero-g crossover', () => {
    const great = computeEffectiveGravity(GARAGE_RINGS.great.radiusM, 1, 0);
    expect(great.spinVelocityMps).toBeCloseTo(1_224_915, -2); // ~1,225 km/s
    expect(great.effectiveG).toBeCloseTo(1, 6);

    const bishop = computeEffectiveGravity(GARAGE_RINGS.bishop.radiusM, 1, 0);
    expect(bishop.spinVelocityMps).toBeCloseTo(3_131.55, 1); // ~3.13 km/s

    // Exact antispinward zero-g crossover: v_ground = -v_spin -> g_eff = 0
    const zeroG = computeEffectiveGravity(
      GARAGE_RINGS.bishop.radiusM,
      1,
      -bishop.spinVelocityMps,
    );
    expect(zeroG.effectiveG).toBeCloseTo(0, 8);
  });

  it('computes thermal clamping, orbital float warning on Bishop skiff, and deterministic repeatability', () => {
    const flyGreat = evaluateCraftEnvelope({
      ringId: 'great',
      craftId: 'flycycle',
      direction: 'spinward',
      throttlePct: 100,
      boostGainPct: 100,
    });
    expect(flyGreat.orbitalFloatWarning).toBe(false);
    expect(flyGreat.boostPeakMach).toBeGreaterThan(0.6);
    expect(flyGreat.curve.length).toBe(24);
    for (const pt of flyGreat.curve) {
      expect(pt.heatPct).toBeGreaterThanOrEqual(0);
      expect(pt.heatPct).toBeLessThanOrEqual(100);
    }

    // Print deterministic summary across craft/rings for documentation accuracy
    for (const rid of ['great', 'small', 'bishop'] as const) {
      for (const cid of ['flycycle', 'shuttle', 'skiff'] as const) {
        const res = evaluateCraftEnvelope({
          ringId: rid,
          craftId: cid,
          direction: 'antispinward',
          throttlePct: 100,
          boostGainPct: 100,
        });
        console.info(
          `[garage] ${rid}/${cid} peak=${res.boostPeakSpeedMps.toFixed(0)}m/s (M${res.boostPeakMach.toFixed(2)}) antiG=${res.effectiveGAtPeak.toFixed(4)}g loss=${res.antispinwardLossPct.toFixed(1)}% pulse=${res.recommendedPulseS.toFixed(1)}s/${res.recommendedRestS.toFixed(1)}s floatWarn=${res.orbitalFloatWarning}`,
        );
      }
    }

    // Skiff boosting antispinward on Bishop ring loses significant gravity (> 80%!)
    const skiffBishopAnti = evaluateCraftEnvelope({
      ringId: 'bishop',
      craftId: 'skiff',
      direction: 'antispinward',
      throttlePct: 100,
      boostGainPct: 100,
    });
    expect(skiffBishopAnti.orbitalFloatWarning).toBe(true);
    expect(skiffBishopAnti.antispinwardLossPct).toBeGreaterThan(80);

    // Deterministic repeatability & NaN/-0 guards
    expect(Object.is(normZero(-0), 0)).toBe(true);
    expect(normZero(Number.NaN)).toBe(0);
    const repeatA = evaluateCraftEnvelope({
      ringId: 'small',
      craftId: 'shuttle',
      direction: 'spinward',
      throttlePct: Number.NaN,
      boostGainPct: -0,
    });
    const repeatB = evaluateCraftEnvelope({
      ringId: 'small',
      craftId: 'shuttle',
      direction: 'spinward',
      throttlePct: Number.NaN,
      boostGainPct: -0,
    });
    expect(repeatA).toEqual(repeatB);
    expect(GARAGE_CRAFTS.flycycle.cruiseMps).toBe(90);
  });

  it('meets <= 0.05 ms/call CPU budget (Rule-9 10x CI cap 0.50 ms)', async () => {
    const N = 200;
    const stats = await measureBudget(
      () => {
        for (let i = 0; i < N; i += 1) {
          evaluateCraftEnvelope({
            ringId: 'bishop',
            craftId: 'skiff',
            direction: 'antispinward',
            throttlePct: 100,
            boostGainPct: 120,
          });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = stats.normalisedMs / N;
    console.info(
      `[garage] evaluateCraftEnvelope=${perCallMs.toFixed(5)} ms/call (budget 0.050 ms, factor=${stats.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 0.05 ms/call; Rule-9 10x CI cap <= 0.50 ms/call
    expect(perCallMs).toBeLessThan(0.5);
  });

  it('mounts safely with zero innerHTML and renders SVG + live status', () => {
    const nodes: Array<{ tag: string; ns: string | null }> = [];
    const makeStub = (tag: string, ns: string | null = null) => {
      nodes.push({ tag, ns });
      const el = {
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
      return el;
    };
    const fakeDoc = {
      createElement: (tag: string) => makeStub(tag, null),
      createElementNS: (ns: string, tag: string) => makeStub(tag, ns),
    };
    const host = makeStub('main');
    const dispose = mountKzintiGarage(host as unknown as HTMLElement, fakeDoc as unknown as Document);
    expect(host.children.length).toBe(4);
    expect(nodes.some((n) => n.ns === 'http://www.w3.org/2000/svg')).toBe(true);
    dispose();
    dispose();
    expect(host.children.length).toBe(0);

    // Nullish mount inputs return safe no-op disposer.
    const noop = mountKzintiGarage(
      null as unknown as HTMLElement,
      null as unknown as Document,
    );
    expect(() => noop()).not.toThrow();
  });

  it('guards prototype-polluted IDs, nullish inputs, and non-finite SVG curve points', () => {
    const protoRes = evaluateCraftEnvelope({
      ringId: 'toString' as GarageRingId,
      craftId: 'constructor' as GarageCraftId,
      direction: 'spinward',
      throttlePct: 100,
      boostGainPct: 100,
    });
    expect(protoRes.ringId).toBe('great');
    expect(protoRes.craftId).toBe('flycycle');

    const nullRes = evaluateCraftEnvelope(null as unknown as GarageInput);
    expect(nullRes.ringId).toBe('great');
    expect(nullRes.craftId).toBe('flycycle');

    const pathDValues: string[] = [];
    const makeNode = (tag: string, ns: string | null = null) => ({
      tagName: tag.toUpperCase(),
      namespaceURI: ns,
      children: [] as unknown[],
      setAttribute(k: string, v: string) {
        if (tag === 'path' && k === 'd') pathDValues.push(v);
      },
      appendChild(c: unknown) {
        this.children.push(c);
        return c;
      },
    });
    const fakeDoc = {
      createElementNS: (ns: string, tag: string) => makeNode(tag, ns),
    };
    const badEv = {
      ...protoRes,
      boostPeakSpeedMps: Number.NaN,
      curve: [
        { timeS: 0, speedMps: Number.NaN, heatPct: Number.POSITIVE_INFINITY, effectiveG: 1 },
        { timeS: 1, speedMps: -50, heatPct: Number.NaN, effectiveG: 1 },
      ],
    } as unknown as GarageEvaluation;
    renderEnvelopeSvg(fakeDoc as unknown as Document, badEv);
    expect(pathDValues.length).toBe(2);
    for (const d of pathDValues) {
      expect(d).not.toContain('NaN');
      expect(d).not.toContain('Infinity');
    }
  });
});

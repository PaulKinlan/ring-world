import { describe, expect, it } from 'vitest';
import { measureBudget } from '../../packages/perfkit/src/index.ts';
import {
  computeAtmosphereAt,
  computeCoriolisGravity,
  evaluateFlightLab,
  FLIGHT_LAB_PROFILES,
  FLIGHT_LAB_RINGS,
  type FlightLabEvaluation,
  type FlightLabInput,
  type LabProfileId,
  type LabRingId,
  normZero,
} from './flight-lab.ts';
import { mountFlightAndBoostLab, renderFlightLabSvg } from './main.ts';

describe('flight-and-boost-lab physics & demo (#2329)', () => {
  it('computes scale height H = 8500 / g, troposphere-stratosphere Mach speed, and Coriolis acceleration', () => {
    const sea = computeAtmosphereAt(0, 1);
    expect(sea.scaleHeightM).toBe(8500);
    expect(sea.soundSpeedMps).toBeCloseTo(340.3, 4);
    expect(sea.airDensity01).toBeCloseTo(1, 6);

    const strato = computeAtmosphereAt(11_000, 1);
    expect(strato.soundSpeedMps).toBeCloseTo(295.0, 4);
    expect(strato.airDensity01).toBeLessThan(0.3);

    const bishopAnti = computeCoriolisGravity(FLIGHT_LAB_RINGS.bishop.radiusM, 1, -1120);
    expect(bishopAnti.spinVelocityMps).toBeCloseTo(3131.55, 1);
    expect(bishopAnti.effectiveG).toBeCloseTo(0.4126, 3);
    expect(bishopAnti.coriolisSpinwardMps2).toBeLessThan(0);
  });

  it('activates Mach shock rings, grades trial splits, and detects stall/overspeed envelopes', () => {
    const shipBishop = evaluateFlightLab({
      profileId: 'ship',
      ringId: 'bishop',
      direction: 'antispinward',
      boosting: true,
      throttlePct: 100,
      altitudeM: 1200,
    });
    expect(shipBishop.mach).toBeGreaterThan(3.2);
    expect(shipBishop.machShockActive).toBe(true);
    expect(shipBishop.wingtipIntensity01).toBeGreaterThan(0.8);
    expect(shipBishop.status).toBe('boost');
    expect(shipBishop.projectedMedal).toBe('silver');

    const shipCruiseBishop = evaluateFlightLab({
      profileId: 'ship',
      ringId: 'bishop',
      direction: 'spinward',
      boosting: false,
      throttlePct: 100,
      altitudeM: 1200,
    });
    expect(shipCruiseBishop.projectedMedal).toBe('none');

    const stallFlycycle = evaluateFlightLab({
      profileId: 'flycycle',
      ringId: 'great',
      direction: 'spinward',
      boosting: false,
      throttlePct: 10,
      altitudeM: 500,
    });
    expect(stallFlycycle.speedMps).toBeLessThan(FLIGHT_LAB_PROFILES.flycycle.stallMps);
    expect(stallFlycycle.status).toBe('stall');

    const overspeedShip = evaluateFlightLab({
      profileId: 'ship',
      ringId: 'small',
      direction: 'spinward',
      boosting: true,
      throttlePct: 125,
      altitudeM: 500,
    });
    expect(overspeedShip.speedMps).toBeGreaterThanOrEqual(FLIGHT_LAB_PROFILES.ship.overspeedMps);
    expect(overspeedShip.status).toBe('overspeed');

    for (const rid of ['great', 'small', 'bishop'] as const) {
      for (const pid of ['walk', 'flycycle', 'ship'] as const) {
        const res = evaluateFlightLab({
          profileId: pid,
          ringId: rid,
          direction: 'antispinward',
          boosting: true,
          throttlePct: 100,
          altitudeM: 1200,
        });
        console.info(
          `[flight-lab] ${rid}/${pid} speed=${res.speedMps.toFixed(0)}m/s M=${res.mach.toFixed(2)} antiG=${res.effectiveG.toFixed(4)}g coriolis=${res.coriolisSpinwardMps2.toFixed(4)}m/s2 split=${res.projectedSplitS.toFixed(1)}s(${res.projectedMedal}) shock=${res.machShockActive}`,
        );
      }
    }
  });

  it('meets <= 0.05 ms/call CPU budget (Rule-9 10x CI cap 0.50 ms)', async () => {
    const N = 200;
    const stats = await measureBudget(
      () => {
        for (let i = 0; i < N; i += 1) {
          evaluateFlightLab({
            profileId: 'ship',
            ringId: 'bishop',
            direction: 'antispinward',
            boosting: true,
            throttlePct: 100,
            altitudeM: 1200,
          });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = stats.normalisedMs / N;
    console.info(
      `[flight-lab] evaluateFlightLab=${perCallMs.toFixed(5)} ms/call (budget 0.050 ms, factor=${stats.runnerFactor.toFixed(2)})`,
    );
    expect(perCallMs).toBeLessThan(0.5);
  });

  it('guards NaN/-0/prototype-polluted IDs and renders safe SVG + DOM lifecycle', () => {
    expect(Object.is(normZero(-0), 0)).toBe(true);
    expect(normZero(Number.NaN)).toBe(0);

    const protoRes = evaluateFlightLab({
      profileId: 'toString' as LabProfileId,
      ringId: 'constructor' as LabRingId,
      direction: 'spinward',
      boosting: false,
      throttlePct: Number.NaN,
      altitudeM: -0,
    });
    expect(protoRes.profileId).toBe('flycycle');
    expect(protoRes.ringId).toBe('bishop');

    const nullRes = evaluateFlightLab(null as unknown as FlightLabInput);
    expect(nullRes.profileId).toBe('flycycle');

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
        removeEventListener() {},
      };
    };
    const fakeDoc = {
      createElement: (tag: string) => makeStub(tag, null),
      createElementNS: (ns: string, tag: string) => makeStub(tag, ns),
    };
    const host = makeStub('main');
    const dispose = mountFlightAndBoostLab(
      host as unknown as HTMLElement,
      fakeDoc as unknown as Document,
    );
    expect(host.children.length).toBe(4);
    expect(nodes.some((n) => n.ns === 'http://www.w3.org/2000/svg')).toBe(true);
    dispose();
    dispose();
    expect(host.children.length).toBe(0);

    const pathDValues: string[] = [];
    const svgDoc = {
      createElementNS: (ns: string, tag: string) => ({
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
      }),
    };
    renderFlightLabSvg(svgDoc as unknown as Document, {
      ...protoRes,
      speedMps: Number.NaN,
      altitudeM: Number.POSITIVE_INFINITY,
      trace: [
        { altitudeM: 0, soundSpeedMps: Number.NaN, airDensity01: Number.NaN, effectiveG: 1 },
        { altitudeM: 18_000, soundSpeedMps: 295, airDensity01: 0.12, effectiveG: 1 },
      ],
    } as unknown as FlightLabEvaluation);
    expect(pathDValues.length).toBe(2);
    for (const d of pathDValues) {
      expect(d).not.toContain('NaN');
      expect(d).not.toContain('Infinity');
    }
  });
});

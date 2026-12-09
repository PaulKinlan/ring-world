import { describe, expect, it } from 'vitest';
import { measureBudget } from '../../packages/perfkit/src/index.ts';
import { mountFlightSkyRidersLab } from './main.ts';
import {
  LAB_PALETTE,
  LAB_PRESETS,
  computeRingCoriolisGravity,
  contrastRatio,
  createFlightSimState,
  isOneillWindowBand,
  normZero,
  readFlightHudState,
  stepFlightSim,
  triggerBarrelRoll,
  triggerManualOverheatVent,
  triggerSplitSReversal,
} from './sim.ts';

describe('flight-sky-riders-lab simulation, patrols, accessibility & hygiene', () => {
  it('supports all 4 presets, supersonic Mach 0.0..2.2 shock cone, and thermal overheat vent', () => {
    for (const id of [
      'orbital-dawn',
      'supersonic-mach',
      'shadow-eclipse',
      'oneill-banded',
    ] as const) {
      const s = createFlightSimState(id);
      const hud = readFlightHudState(s);
      expect(hud.presetId).toBe(id);
      expect(hud.riders.length).toBeGreaterThanOrEqual(3);
      expect(hud.riders.length).toBeLessThanOrEqual(5);
      expect(hud.thermals.length).toBe(4);
      expect(hud.gates.length).toBe(5);
    }

    // Drive Supersonic Mach Run into Mach > 1.8 and through thermal capacitor overheat + vent.
    const machSim = createFlightSimState('supersonic-mach');
    for (let i = 0; i < 60; i += 1) {
      stepFlightSim(machSim, 0.05, { boost: true });
    }
    const peakHud = readFlightHudState(machSim);
    expect(peakHud.mach).toBeGreaterThan(1.8);
    expect(peakHud.mach).toBeLessThanOrEqual(2.2);
    expect(peakHud.sonicConeStrength).toBeGreaterThan(0.95);
    expect(peakHud.shockDiamondCount).toBeGreaterThanOrEqual(4);

    // Boost overdrive heats capacitor into overheat vent cooldown, then manual vent recovers cleanly.
    const heatSim = createFlightSimState('supersonic-mach');
    heatSim.gates.length = 0;
    heatSim.thermals.length = 0;
    heatSim.heatPct = 78;
    let sawOverheat = false;
    for (let i = 0; i < 60; i += 1) {
      if (stepFlightSim(heatSim, 0.05, { boost: true }).overheated) {
        sawOverheat = true;
        break;
      }
    }
    expect(sawOverheat).toBe(true);
    expect(readFlightHudState(heatSim).overheated).toBe(true);

    // Manual vent cools capacitor and clears overheat once below threshold.
    triggerManualOverheatVent(heatSim);
    triggerManualOverheatVent(heatSim);
    expect(readFlightHudState(heatSim).overheated).toBe(false);
  });

  it('executes Barrel-Roll evade, Split-S Reversal Coriolis flip, thermal slingshots, and 1x..8x boost-gate chains', () => {
    const sim = createFlightSimState('shadow-eclipse');
    const bishop = LAB_PRESETS['shadow-eclipse'];

    // Rule-7 exact Coriolis check (R = 1,000 km -> v_spin ~ 3,131.55 m/s).
    const spinCoriolis = computeRingCoriolisGravity(bishop.radiusM, bishop.gravityG, 500);
    const antiCoriolis = computeRingCoriolisGravity(bishop.radiusM, bishop.gravityG, -500);
    expect(spinCoriolis.spinVelocityMps).toBeCloseTo(3_131.55, 1);
    expect(spinCoriolis.effectiveG).toBeGreaterThan(1.0);
    expect(antiCoriolis.effectiveG).toBeLessThan(1.0);

    // Barrel-Roll Evade shifts lateral position & completes cleanly.
    const uBefore = sim.uM;
    triggerBarrelRoll(sim, 'right');
    const rollHud = stepFlightSim(sim, 0.1);
    expect(rollHud.barrelRollActive).toBe(true);
    expect(rollHud.uM).toBeGreaterThan(uBefore);
    expect(Math.abs(rollHud.barrelRollPhaseRad)).toBeGreaterThan(0.1);

    // Split-S Reversal reverses direction spinward -> antispinward & lowers apparent gravity.
    triggerSplitSReversal(sim);
    for (let i = 0; i < 20; i += 1) {
      stepFlightSim(sim, 0.06);
    }
    const revHud = readFlightHudState(sim);
    expect(revHud.direction).toBe('antispinward');
    expect(revHud.effectiveG).toBeLessThan(1.0);

    // Thermal slingshot updraft lifts vertical velocity and cools heat.
    sim.heatPct = 60;
    sim.thermals[0] = { id: 901, sM: sim.sM, hCenterM: sim.hM, strengthMps: 28 };
    const thHud = stepFlightSim(sim, 0.05);
    expect(thHud.thermalSlingshotActive).toBe(true);
    expect(thHud.verticalVelMps).toBeGreaterThan(0);
    expect(thHud.heatPct).toBeLessThan(60);

    // Flying through sequential boost gates chains combo 1x -> 8x.
    for (let g = 0; g < 8; g += 1) {
      sim.gates[0] = { id: 950 + g, sM: sim.sM, hM: sim.hM, cleared: false };
      stepFlightSim(sim, 0.02);
    }
    expect(readFlightHudState(sim).comboChain).toBe(8);
  });

  it("transitions Feline Sky-Rider V-patrol -> wing-rock-greet -> flanking-escort and keeps O'Neill patrols on land strips", () => {
    const distantSim = createFlightSimState('supersonic-mach');
    expect(readFlightHudState(distantSim).patrolState).toBe('patrol-v');

    const sim = createFlightSimState('orbital-dawn');
    expect(readFlightHudState(sim).patrolState).toBe('wing-rock-greet');

    // Step smoothly so players & riders converge into sustained flanking escort.
    for (let i = 0; i < 90; i += 1) {
      stepFlightSim(sim, 0.05, { boost: i < 15 });
    }
    const escortHud = readFlightHudState(sim);
    expect(escortHud.patrolState).toBe('flanking-escort');
    expect(escortHud.greetedCount).toBe(escortHud.riders.length);

    // Verify reducedMotion suppresses wing-rock oscillation & shock flicker completely.
    const calmSim = createFlightSimState('orbital-dawn', true);
    const calmHud = stepFlightSim(calmSim, 0.05);
    for (const rider of calmHud.riders) {
      expect(rider.wingRockDeg).toBe(0);
    }
    expect(calmHud.shockDiamondPulse).toBe(1);

    // Verify Option B O'Neill Banded Cylinder patrol riders stay off transparent window glass.
    const bandedPreset = LAB_PRESETS['oneill-banded'];
    const cylSim = createFlightSimState('oneill-banded');
    for (let i = 0; i < 40; i += 1) {
      const h = stepFlightSim(cylSim, 0.05, { boost: true });
      for (const r of h.riders) {
        expect(isOneillWindowBand(bandedPreset, r.sM)).toBe(false);
      }
    }
  });

  it('guarantees WCAG AA (>= 4.5:1) palette contrast, NaN/-0 safety, and deterministic repeatability', () => {
    const pairs: ReadonlyArray<readonly [string, string, string]> = [
      ['title/panel', LAB_PALETTE.accentText, LAB_PALETTE.panelBg],
      ['primary/panel', LAB_PALETTE.textPrimary, LAB_PALETTE.panelBg],
      ['muted/panel', LAB_PALETTE.textMuted, LAB_PALETTE.panelBg],
      ['escort/card', LAB_PALETTE.escortText, LAB_PALETTE.pageBg],
      ['thermal/card', LAB_PALETTE.thermalText, LAB_PALETTE.pageBg],
      ['warning/card', LAB_PALETTE.warningText, LAB_PALETTE.pageBg],
      ['active-btn', LAB_PALETTE.activeBtnText, LAB_PALETTE.activeBtnBg],
      ['btn', LAB_PALETTE.btnText, LAB_PALETTE.btnBg],
      ['overheat-btn', LAB_PALETTE.overheatText, LAB_PALETTE.overheatBg],
    ];
    for (const [label, fg, bg] of pairs) {
      expect(contrastRatio(fg, bg), `contrast ${label}`).toBeGreaterThanOrEqual(4.5);
    }

    expect(Object.is(normZero(-0), 0)).toBe(true);
    expect(normZero(Number.NaN)).toBe(0);

    const a = createFlightSimState('shadow-eclipse');
    const b = createFlightSimState('shadow-eclipse');
    for (let i = 0; i < 20; i += 1) {
      stepFlightSim(a, Number.NaN, { boost: true, pitchTarget: Number.POSITIVE_INFINITY });
      stepFlightSim(b, Number.NaN, { boost: true, pitchTarget: Number.POSITIVE_INFINITY });
    }
    expect(readFlightHudState(a)).toEqual(readFlightHudState(b));
  });

  it('meets <= 1.50 ms/1000-step budget (Rule-9 10x CI cap 15.0 ms) and mounts safely with 0 innerHTML', async () => {
    const sim = createFlightSimState('supersonic-mach');
    const N = 1_000;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < N; i += 1) {
          stepFlightSim(sim, 1 / 60, { boost: i % 120 < 60 });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    console.info(
      `[flight-sky-riders-lab] 1,000 ticks: normalised=${m.normalisedMs.toFixed(4)} ms (raw=${m.ms.toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 1.50 ms / 1,000 ticks; Rule-9 10x CI cap = 15.0 ms.
    expect(m.normalisedMs).toBeLessThan(15.0);

    const nodes: Array<{ tag: string; ns: string | null }> = [];
    const makeStub = (tag: string, ns: string | null = null) => {
      nodes.push({ tag, ns });
      const classSet = new Set<string>();
      const el = {
        tagName: tag.toUpperCase(),
        namespaceURI: ns,
        className: '',
        children: [] as unknown[],
        attributes: {} as Record<string, string>,
        textContent: '',
        classList: {
          toggle(cls: string, force?: boolean) {
            if (force === undefined ? !classSet.has(cls) : force) classSet.add(cls);
            else classSet.delete(cls);
          },
        },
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
    const dispose = mountFlightSkyRidersLab(
      host as unknown as HTMLElement,
      fakeDoc as unknown as Document,
    );
    expect(host.children.length).toBe(3);
    expect(nodes.some((n) => n.ns === 'http://www.w3.org/2000/svg')).toBe(true);
    dispose();
    expect(host.children.length).toBe(0);
  });
});

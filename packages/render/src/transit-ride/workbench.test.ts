// Pure Node Vitest tests for TransitRidePass workbench presets, WCAG flicker safety clamping,
// direction parallax sign, weightless rim-express halo, camera orbit, and reducedMotion freeze.
import { LOOK_PITCH_LIMIT_RAD, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { TransitRidePass } from './pass.ts';
import {
  TRANSIT_REDUCED_MOTION_HZ,
  TRANSIT_WCAG_MAX_FLICKER_HZ,
  type TransitRideInput,
} from './types.ts';
import {
  createTransitRideWorkbenchController,
  listTransitRideWorkbenchPresets,
  mountTransitRideWorkbench,
  parseTransitRideWorkbenchQuery,
  TRANSIT_RIDE_WORKBENCH_PRESETS,
  type TransitRidePassTarget,
  transitRideWorkbenchPresetById,
} from './workbench.ts';

function makeMockTransitPass(): TransitRidePassTarget & {
  rings: RingSpec[];
  telemetries: Array<TransitRideInput | null>;
  reducedCalls: boolean[];
} {
  const rings: RingSpec[] = [];
  const telemetries: Array<TransitRideInput | null> = [];
  const reducedCalls: boolean[] = [];
  return {
    rings,
    telemetries,
    reducedCalls,
    lastActive: false,
    lastCoalesced: false,
    lastSpeedNorm: 0,
    lastClampedFlickerHz: 0,
    setRing(ring) {
      rings.push(ring);
    },
    setRideTelemetry(telemetry) {
      telemetries.push(telemetry);
    },
    setReducedMotion(reduced) {
      reducedCalls.push(reduced);
    },
  };
}

describe('packages/render/transit-ride/workbench', () => {
  it('exposes complete idle, spinward, anti-spinward, cross-ring, rim-express, and WCAG presets', () => {
    const all = listTransitRideWorkbenchPresets();
    expect(all).toBe(TRANSIT_RIDE_WORKBENCH_PRESETS);
    expect(all.map((p) => p.id)).toEqual([
      'idle-dormant',
      'surface-spinward',
      'surface-antispinward',
      'cross-ring-chord',
      'rim-express-weightless',
      'wcag-flicker-clamp',
    ]);
    expect(transitRideWorkbenchPresetById('idle-dormant').telemetry.phase).toBe('idle');
    expect(transitRideWorkbenchPresetById('rim-express-weightless').telemetry.weightless).toBe(
      true,
    );
  });

  it('enforces idle zero-draw skip and WCAG <= 2.5 Hz / <= 1.5 Hz flicker caps across presets', () => {
    const pass = makeMockTransitPass();
    const ctrl = createTransitRideWorkbenchController(pass, {
      preset: 'idle-dormant',
    });

    // Idle ride skips drawing at 0 GPU work.
    const idlePack = ctrl.packPreviewUniforms();
    expect(idlePack.result.shouldDraw).toBe(false);

    // Spinward sets positive direction sign +1.
    ctrl.applyPreset('surface-spinward');
    const spin = ctrl.packPreviewUniforms();
    expect(spin.result.shouldDraw).toBe(true);
    expect(spin.uniforms[4]).toBe(1);

    // Anti-spinward sets negative direction sign -1.
    ctrl.applyPreset('surface-antispinward');
    const anti = ctrl.packPreviewUniforms();
    expect(anti.uniforms[4]).toBe(-1);

    // Cross-ring chord sets cross sign 0.
    ctrl.applyPreset('cross-ring-chord');
    expect(ctrl.packPreviewUniforms().uniforms[4]).toBe(0);

    // Raw 24 Hz stress preset is strictly clamped <= 2.5 Hz normal & <= 0.22 pulse alpha.
    const wcag = ctrl.applyPreset('wcag-flicker-clamp');
    expect(wcag.packed.clampedFlickerHz).toBeLessThanOrEqual(TRANSIT_WCAG_MAX_FLICKER_HZ);
    expect(wcag.packed.clampedPulseAlpha).toBeLessThanOrEqual(0.2201);

    // Enabling reducedMotion further caps <= 1.5 Hz & <= 0.08 pulse alpha and freezes time clock.
    ctrl.stepView(0.5);
    const tBefore = ctrl.packPreviewUniforms().effectiveTimeS;
    const rm = ctrl.setReducedMotion(true);
    expect(rm.wcagMaxHz).toBe(TRANSIT_REDUCED_MOTION_HZ);
    expect(rm.packed.clampedFlickerHz).toBeLessThanOrEqual(TRANSIT_REDUCED_MOTION_HZ);
    expect(rm.packed.clampedPulseAlpha).toBeLessThanOrEqual(0.0801);
    expect(pass.reducedCalls[pass.reducedCalls.length - 1]).toBe(true);

    ctrl.stepView(0.5);
    expect(ctrl.packPreviewUniforms().effectiveTimeS).toBeCloseTo(tBefore, 6);
  });

  it('sanitizes telemetry overrides, auto-scrubs progress when active, orbits camera, and disposes cleanly', () => {
    const pass = makeMockTransitPass();
    const ctrl = createTransitRideWorkbenchController(pass, {
      ring: ringSpecFromName('transit-lab', presets.great).spec,
      preset: 'surface-spinward',
      autoAdvanceProgress: true,
    });

    // Clamping telemetry overrides cleanly.
    const patched = ctrl.setTelemetryOverride({
      progress: 4.5,
      effectiveG: 0.02,
      sunVisible: -2,
      visualSpeedMps: -999,
      flickerHz: 50,
    });
    expect(patched.telemetry.progress).toBe(1);
    expect(patched.telemetry.weightless).toBe(true); // effectiveG <= 0.05
    expect(patched.telemetry.flicker.sunVisible).toBe(0);
    expect(patched.telemetry.visualSpeedMps).toBe(0);
    expect(patched.telemetry.flicker.epilepsySafeClamped).toBe(false);

    // Progress advances monotonically via stepView when enabled & motion not reduced.
    ctrl.setTelemetryOverride({ progress: 0.2, flickerHz: 1.5 });
    const step = ctrl.stepView(0.5);
    expect(step.telemetry.progress).toBeGreaterThan(0.2);

    // Camera clamp & orbit + lighting switch + stats text.
    ctrl.setCamera({ pitch: -99, fovRad: 0.1 });
    expect(ctrl.snapshot().camera.pitch).toBeCloseTo(-LOOK_PITCH_LIMIT_RAD, 6);
    ctrl.orbitCamera(0.3, Number.NaN);
    expect(Number.isFinite(ctrl.snapshot().camera.pitch)).toBe(true);
    ctrl.setLighting({ kind: 'orbital', timeFrac: 0.3 });
    expect(ctrl.snapshot().lightKind).toBe('orbital');
    expect(ctrl.formatStats({ frames: 88 })).toContain('transit-ride');

    const realPass = new TransitRidePass();
    const realCtrl = createTransitRideWorkbenchController(realPass, {
      preset: 'wcag-flicker-clamp',
    });
    expect(realCtrl.snapshot().packed.clampedFlickerHz).toBeLessThanOrEqual(
      TRANSIT_WCAG_MAX_FLICKER_HZ,
    );
    realCtrl.dispose();
    expect(typeof mountTransitRideWorkbench).toBe('function');

    ctrl.dispose();
    expect(pass.telemetries[pass.telemetries.length - 1]).toBeNull();
    expect(pass.reducedCalls[pass.reducedCalls.length - 1]).toBe(false);
  });

  it('parses workbench query strings safely', () => {
    const q = parseTransitRideWorkbenchQuery(
      '?preset=rim-express-weightless&phase=riding&direction=cross-ring&rim=1&progress=0.8&speed=900000&flickerHz=12&light=squares&timeFrac=0.25&reducedMotion=1&tier=hero&ring=great&hud=0',
    );
    expect(q).toEqual({
      preset: 'rim-express-weightless',
      phase: 'riding',
      direction: 'cross-ring',
      isRimExpress: true,
      progress: 0.8,
      visualSpeedMps: 900_000,
      flickerHz: 12,
      lightKind: 'squares',
      timeFrac: 0.25,
      reducedMotion: true,
      quality: 'high',
      ringPreset: 'great',
      hud: false,
    });

    const bad = parseTransitRideWorkbenchQuery('?preset=nope&direction=sideways&progress=NaN');
    expect(bad.preset).toBeUndefined();
    expect(bad.direction).toBeUndefined();
    expect(bad.progress).toBeUndefined();
  });

  it('keeps packPreviewUniforms well under CPU budget', async () => {
    const pass = makeMockTransitPass();
    const ctrl = createTransitRideWorkbenchController(pass, {
      preset: 'wcag-flicker-clamp',
    });
    // Real packing budget < 0.05 ms/call (5 ms / 100 calls); 10x CI limit = 50 ms.
    const measurement = await measureBudget(
      () => {
        for (let i = 0; i < 100; i++) ctrl.packPreviewUniforms();
      },
      { rounds: 5, warmups: 1 },
    );
    expect(measurement.normalisedMs).toBeLessThan(50);
  });
});

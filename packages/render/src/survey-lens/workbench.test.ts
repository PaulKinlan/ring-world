// Pure Node Vitest tests for SurveyLensPass interactive workbench presets, mode/range/weights,
// toroidal seam ruin markers, reduced-motion sweep freeze, and disposal (0 raw performance.now()).
import { emptyViewState, LOOK_PITCH_LIMIT_RAD } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_SURVEY_RUIN_MARKERS,
  SURVEY_LENS_UNIFORM_FLOATS,
  type SurveyLensPassStats,
  type SurveyLensState,
} from './types.ts';
import {
  buildSurveyLensMarkersForPreset,
  createSurveyLensWorkbenchController,
  listSurveyLensWorkbenchPresets,
  SURVEY_LENS_WORKBENCH_PRESETS,
  type SurveyLensPassTarget,
  surveyLensWorkbenchPresetById,
} from './workbench.ts';

function makeMockSurveyLensPass(): SurveyLensPassTarget & {
  states: Array<SurveyLensState | null>;
  reducedCalls: boolean[];
} {
  const states: Array<SurveyLensState | null> = [];
  const reducedCalls: boolean[] = [];
  const stats: SurveyLensPassStats = {
    lastDrawn: true,
    lastCoalesced: true,
    lastMode: 'standard',
    lastRangeM: 450,
    lastMarkerCount: 0,
  };
  return {
    states,
    reducedCalls,
    stats,
    setLensState(state) {
      states.push(state);
    },
    setReducedMotion(reduced) {
      reducedCalls.push(reduced);
    },
  };
}

describe('packages/render/survey-lens/workbench', () => {
  it('exposes complete visor mode, seam-wrap, and dormant presets', () => {
    const all = listSurveyLensWorkbenchPresets();
    expect(all).toBe(SURVEY_LENS_WORKBENCH_PRESETS);
    expect(all.map((p) => p.id)).toEqual([
      'standard-survey',
      'long-range-recon',
      'script-decoder',
      'thermal-scanner',
      'seam-wrap-test',
      'visor-off',
    ]);
    expect(surveyLensWorkbenchPresetById('script-decoder').state.mode).toBe('script-decoder');
    expect(surveyLensWorkbenchPresetById('visor-off').state.active).toBe(false);
  });

  it('switches visor modes, clamps scan parameters, packs seam-wrapped markers, and freezes sweep under reducedMotion', () => {
    const ring = ringSpecFromName('amber-hollow', presets.small).spec;
    const pass = makeMockSurveyLensPass();
    const ctrl = createSurveyLensWorkbenchController(pass, {
      ring,
      preset: 'standard-survey',
    });

    const uniformBuf = new Float32Array(SURVEY_LENS_UNIFORM_FLOATS);
    const initialPacked = ctrl.packPreviewUniforms(uniformBuf);
    expect(initialPacked.active).toBe(true);
    expect(initialPacked.mode).toBe('standard');
    expect(initialPacked.rangeM).toBe(450);
    expect(initialPacked.markerCount).toBe(2);

    // Switch mode updates optical profile defaults cleanly.
    const decoder = ctrl.setMode('script-decoder');
    expect(decoder.state.mode).toBe('script-decoder');
    expect(decoder.state.rangeM).toBe(720);
    expect(decoder.state.ruinWeight).toBe(1.0);

    // Clamps extreme / NaN scan range, contour steps, intensity, and weights.
    ctrl.setScanRangeM(999_999);
    ctrl.setContourStepM(0.5);
    ctrl.setIntensity(Number.NaN);
    ctrl.setWeights({ contour: 5, hydro: -1, ruin: 1.5, vignette: 2 });
    const clamped = ctrl.snapshot();
    expect(clamped.state.rangeM).toBe(50_000);
    expect(clamped.state.contourStepM).toBe(2);
    expect(clamped.state.intensity).toBeGreaterThan(0);
    expect(clamped.state.contourWeight).toBe(2);
    expect(clamped.state.hydroWeight).toBe(0);
    expect(clamped.state.ruinWeight).toBe(1.5);
    expect(clamped.state.vignetteWeight).toBe(1);

    // Toroidal seam preset wraps markers cleanly across s = 0 around end-of-ring camera.
    ctrl.applyPreset('seam-wrap-test');
    const seamEndTs0 = Math.round(ring.circumferenceM / 64) - 1;
    ctrl.setCamera({ ts0: seamEndTs0, s: 56, u: 0, h: 14 });
    const seamPacked = ctrl.packPreviewUniforms(uniformBuf);
    expect(seamPacked.active).toBe(true);
    expect(seamPacked.markerCount).toBe(2);
    // Marker at ts0=0, s=18 should wrap to positive forward ~+26 m rather than -circumferenceM!
    expect(Math.abs(uniformBuf[16] ?? 99999)).toBeLessThan(100);
    expect(Math.abs(uniformBuf[20] ?? 99999)).toBeLessThan(100);

    // Reduced motion freezes scanPhase and pulseAmp strictly at 0.
    ctrl.pulseScanSweep(1.25);
    ctrl.packPreviewUniforms(uniformBuf);
    expect(uniformBuf[3]).toBeGreaterThan(0);
    expect(uniformBuf[8]).toBe(1);

    ctrl.setReducedMotion(true);
    ctrl.packPreviewUniforms(uniformBuf);
    expect(uniformBuf[3]).toBe(0);
    expect(uniformBuf[8]).toBe(0);

    // Dormant preset produces active=false (0 GPU work).
    ctrl.applyPreset('visor-off');
    expect(ctrl.packPreviewUniforms(uniformBuf).active).toBe(false);
    expect(ctrl.formatStats()).toContain('survey-lens · visor-off');

    const spy = vi.spyOn(pass, 'setLensState');
    ctrl.dispose();
    expect(spy).toHaveBeenCalledWith(null);
  });

  it('sanitizes corrupt ruin markers, caps at MAX_SURVEY_RUIN_MARKERS, and steps ViewState', () => {
    const ring = ringSpecFromName('amber-hollow', presets.small).spec;
    const pass = makeMockSurveyLensPass();
    const ctrl = createSurveyLensWorkbenchController(pass, { ring });

    expect(buildSurveyLensMarkersForPreset('script-decoder', ring)).toHaveLength(
      MAX_SURVEY_RUIN_MARKERS,
    );

    ctrl.setRuinMarkers([
      { camRelPosM: [Number.NaN, 0, 0], radiusM: 20 },
      { camRelPosM: [10, 0, 0], radiusM: 0 }, // rejected non-positive radius (clamped 4) or strength<=0
      { camRelPosM: [20, 5, 1], radiusM: 30, strength: 0 }, // rejected zero strength
      { camRelPosM: [30, -5, 2], radiusM: 40, strength: 0.8 },
    ]);
    expect(ctrl.snapshot().state.ruinMarkers).toHaveLength(2);

    // Adding past MAX_SURVEY_RUIN_MARKERS keeps rolling cap <= 4.
    for (let i = 0; i < 6; i++) {
      ctrl.addRuinMarker({ camRelPosM: [50 + i * 20, 0, 0], radiusM: 25, strength: 0.9 });
    }
    expect(ctrl.snapshot().state.ruinMarkers).toHaveLength(MAX_SURVEY_RUIN_MARKERS);

    ctrl.clearRuinMarkers();
    expect(ctrl.snapshot().state.ruinMarkers).toHaveLength(0);

    const orbited = ctrl.orbitCamera(Math.PI * 3, -10);
    expect(orbited.pitch).toBeCloseTo(-LOOK_PITCH_LIMIT_RAD, 6);
    expect(orbited.yaw).toBeGreaterThanOrEqual(0);
    expect(orbited.yaw).toBeLessThan(Math.PI * 2);

    const view = emptyViewState();
    ctrl.stepView(0.25, view);
    expect(view.timeS).toBeGreaterThan(0);
  });
});

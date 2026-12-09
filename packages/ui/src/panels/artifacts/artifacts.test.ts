import { describe, expect, it } from 'vitest';
import {
  artifactMarkerOpacityForPatina,
  DEFAULT_UI_CAIRN_PHRASE,
  formatBottleTravel,
  formatPatinaState,
  formatUiChimeLabel,
  isValidUiCairnPhrase,
  isValidUiChimeMaterial,
  isValidUiChimeScale,
  MAX_VISIBLE_ARTIFACT_MARKERS,
  PHYSICAL_ARTIFACTS_ACTION_EVENT,
  PHYSICAL_ARTIFACTS_EVENT,
  PHYSICAL_ARTIFACTS_READY_EVENT,
  UI_CHIME_MATERIALS,
  UI_CHIME_SCALES,
} from './types.ts';

describe('ui/panels/artifacts helpers (#194)', () => {
  it('exports stable event names and marker cap', () => {
    expect(PHYSICAL_ARTIFACTS_EVENT).toBe('arcward:physical-artifacts');
    expect(PHYSICAL_ARTIFACTS_ACTION_EVENT).toBe('arcward:physical-artifacts-action');
    expect(PHYSICAL_ARTIFACTS_READY_EVENT).toBe('arcward:physical-artifacts-ready');
    expect(MAX_VISIBLE_ARTIFACT_MARKERS).toBe(12);
  });

  it('validates closed chime scales/materials and Tier 1 bottle phrases without prototype keys', () => {
    expect(UI_CHIME_SCALES).toHaveLength(4);
    expect(UI_CHIME_MATERIALS).toHaveLength(4);

    for (const s of UI_CHIME_SCALES) expect(isValidUiChimeScale(s.id)).toBe(true);
    for (const m of UI_CHIME_MATERIALS) expect(isValidUiChimeMaterial(m.id)).toBe(true);

    expect(isValidUiChimeScale('toString')).toBe(false);
    expect(isValidUiChimeScale('__proto__')).toBe(false);
    expect(isValidUiChimeScale(123)).toBe(false);
    expect(isValidUiChimeMaterial('constructor')).toBe(false);
    expect(isValidUiChimeMaterial('<script>')).toBe(false);

    expect(isValidUiCairnPhrase(DEFAULT_UI_CAIRN_PHRASE)).toBe(true);
    expect(formatUiChimeLabel('pentatonic', 'brass')).toBe('Pentatonic · Brass Chime');
    expect(formatUiChimeLabel('lydian', 'glass')).toBe('Lydian · Glass Chime');
  });

  it('formats bottle drift distance and clamps weathered marker opacity above WCAG floor', () => {
    expect(formatBottleTravel(0)).toBe('0 m drifted');
    expect(formatBottleTravel(-12)).toBe('0 m drifted');
    expect(formatBottleTravel(Number.NaN)).toBe('0 m drifted');
    expect(formatBottleTravel(412.6)).toBe('413 m drifted');
    expect(formatBottleTravel(1_850)).toBe('1.85 km drifted');

    expect(formatPatinaState(0)).toBe('Fresh');
    expect(formatPatinaState(0.5)).toBe('Settled');
    expect(formatPatinaState(0.95)).toBe('Weathered');

    expect(artifactMarkerOpacityForPatina(0, 'bottle')).toBe(1);
    expect(artifactMarkerOpacityForPatina(1, 'bottle')).toBe(0.68);
    expect(artifactMarkerOpacityForPatina(0, 'chime')).toBe(1);
    expect(artifactMarkerOpacityForPatina(1, 'chime')).toBe(0.72);
    expect(artifactMarkerOpacityForPatina(Number.NaN, 'chime')).toBe(1);
  });
});

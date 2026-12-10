import { describe, expect, it } from 'vitest';
import { ARTIFACTS_CSS } from './panel.ts';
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
  normalizePhysicalArtifactsPanelDetail,
  normalizeUiArtifactItem,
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

  it('passes valid finite artifact payloads through unchanged', () => {
    const bottle = {
      id: 'b1',
      kind: 'bottle',
      pos: { ts0: 1, s: 40, u: -3, h: 0.5 },
      label: 'Spinward · Fresh water',
      stateLabel: 'Drifting',
      originLabel: 'Amber falls',
      traveledM: 412.6,
      bottleState: 'drifting',
      distanceM: 22,
      patina: 0.3,
      author: 'local',
      audible: false,
      waypointActive: true,
    } as const;
    const chime = {
      id: 'c1',
      kind: 'chime',
      pos: { ts0: 0, s: 1, u: 2, h: 3 },
      label: 'Lydian · Glass Chime',
      distanceM: 5,
      patina: 1,
      author: 'friend',
      audible: true,
    } as const;
    expect(normalizeUiArtifactItem(bottle)).toEqual(bottle);
    expect(normalizeUiArtifactItem(chime)).toEqual(chime);
    const readView = () => true;
    const detail = {
      active: true,
      artifacts: [bottle, chime],
      counts: { bottle: 1, maxBottle: 32, chime: 1, maxChime: 32 },
      arrivalPreview: { kind: 'bottle', label: 'Hello' },
      openComposerNonce: 2,
      status: { nonce: 5, kind: 'error', text: 'Too steep' },
      audibleChimeId: 'c1',
      muted: true,
      readView,
    } as const;
    expect(normalizePhysicalArtifactsPanelDetail(detail)).toEqual(detail);
    expect(normalizePhysicalArtifactsPanelDetail({ active: true })).toEqual({ active: true });
    expect(
      normalizePhysicalArtifactsPanelDetail({
        active: false,
        readView: null,
        arrivalPreview: null,
        status: null,
        audibleChimeId: null,
      }),
    ).toEqual({
      active: false,
      readView: null,
      arrivalPreview: null,
      status: null,
      audibleChimeId: null,
    });
  });

  it('rejects arrays, prototype keys, NaN/Infinity, and -0 in artifact payloads and formatters', () => {
    expect(normalizePhysicalArtifactsPanelDetail(null)).toBeNull();
    expect(normalizePhysicalArtifactsPanelDetail([])).toBeNull();
    expect(normalizePhysicalArtifactsPanelDetail(42)).toBeNull();
    expect(normalizePhysicalArtifactsPanelDetail(Object.create({ active: true }))).toEqual({
      active: false,
    });
    expect(normalizeUiArtifactItem([])).toBeNull();
    expect(
      normalizeUiArtifactItem({ id: 'x', kind: '__proto__', pos: { ts0: 0, s: 0, u: 0, h: 0 } }),
    ).toBeNull();
    expect(
      normalizeUiArtifactItem({ id: 'x', kind: 'chime', pos: { ts0: 0, s: 0, u: Infinity, h: 0 } }),
    ).toBeNull();

    const weird = normalizePhysicalArtifactsPanelDetail({
      active: true,
      artifacts: [
        [],
        null,
        { kind: 'bottle', pos: { ts0: 0, s: 0, u: 0, h: 0 } },
        {
          id: 'b',
          kind: 'bottle',
          pos: { ts0: -0, s: 0, u: 0, h: 0 },
          label: 7,
          traveledM: Number.NaN,
          bottleState: 'toString',
          distanceM: Number.NEGATIVE_INFINITY,
          patina: -0,
          author: null,
          audible: 'yes',
        },
      ],
      counts: { bottle: Number.NaN, maxBottle: -0, chime: Infinity, maxChime: 'x' },
      arrivalPreview: { kind: 'constructor', label: 'x' },
      openComposerNonce: Number.POSITIVE_INFINITY,
      status: { nonce: Number.NaN, kind: 'info', text: 'loop' },
      audibleChimeId: 9,
      muted: 'true',
      readView: {},
    });
    expect(weird).not.toBeNull();
    expect(weird?.artifacts).toHaveLength(1);
    const b = weird?.artifacts?.[0];
    expect(b?.label).toBe('River Bottle');
    expect(b?.traveledM).toBeUndefined();
    expect(b?.bottleState).toBeUndefined();
    expect(Number.isNaN(b?.distanceM)).toBe(true);
    expect(Object.is(b?.patina, 0)).toBe(true);
    expect(Object.is(b?.pos.ts0, 0)).toBe(true);
    expect(b?.author).toBe('');
    expect(b?.audible).toBeUndefined();
    expect(weird?.counts).toEqual({ bottle: 0, maxBottle: 0, chime: 0, maxChime: 32 });
    expect(Object.is(weird?.counts?.maxBottle, 0)).toBe(true);
    expect(weird?.arrivalPreview).toBeNull();
    expect(weird?.openComposerNonce).toBeUndefined();
    expect(weird?.status).toBeUndefined();
    expect(weird?.audibleChimeId).toBeUndefined();
    expect(weird?.muted).toBeUndefined();
    expect(weird?.readView).toBeUndefined();

    // Direct formatters survive null / NaN / prototype keys without rendering "NaN" or "-0".
    expect(formatBottleTravel(null as unknown as number)).toBe('0 m drifted');
    expect(formatBottleTravel(-0)).toBe('0 m drifted');
    expect(formatBottleTravel(999.6)).toBe('1.00 km drifted');
    expect(formatBottleTravel(1e308)).toBe('1000000.00 km drifted');
    expect(formatBottleTravel(Number.POSITIVE_INFINITY)).toBe('0 m drifted');
    expect(formatUiChimeLabel('toString' as never, 'constructor' as never)).toBe(
      'Pentatonic · Brass Chime',
    );
    expect(formatUiChimeLabel(null as never, undefined as never)).toBe('Pentatonic · Brass Chime');
    expect(artifactMarkerOpacityForPatina(null as unknown as number, 'bottle')).toBe(1);
    expect(artifactMarkerOpacityForPatina(-0, 'chime')).toBe(1);
  });

  it('ships zero-!important Clean View, #3053/#3088 HUD-yield & complete forced-colors ButtonFace CSS', () => {
    expect(ARTIFACTS_CSS).not.toContain('!important');
    expect(ARTIFACTS_CSS).toContain('body.aw-clean .aw-panel.aw-p-artifacts');
    expect(ARTIFACTS_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-artifact-markers-layer');
    expect(ARTIFACTS_CSS).toContain('.aw-clean .aw-panel.aw-p-artifacts');
    expect(ARTIFACTS_CSS).toContain('.aw-clean .aw-artifact-markers-layer');
    expect(ARTIFACTS_CSS).toContain('.aw-panel.aw-p-artifacts[hidden]');
    expect(ARTIFACTS_CSS).toContain(
      ':where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-artifact-dialog',
    );
    const fcBlock = ARTIFACTS_CSS.slice(ARTIFACTS_CSS.indexOf('@media (forced-colors: active)'));
    expect(fcBlock).toContain('.aw-ui button.aw-artifact-marker:hover:not(:disabled)');
    expect(fcBlock).toContain('.aw-ui button.aw-artifact-marker[data-kind="chime"]');
    expect(fcBlock).toContain('background: ButtonFace;');
    expect(fcBlock).toContain('.aw-artifact-field select');
    expect(fcBlock).toContain('background: Field;');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });

  it('caps oversized artifact arrays and strips C0/DEL/C1 control characters from text fields', () => {
    const ctrl = `${String.fromCharCode(0x00)}Bottle${String.fromCharCode(0x7f, 0x85)}One\n`;
    const detail = normalizePhysicalArtifactsPanelDetail({
      active: true,
      artifacts: Array.from({ length: 270 }, (_, i) => ({
        id: `${String.fromCharCode(0x07)}a-${i}`,
        kind: 'bottle',
        pos: { ts0: 0, s: i, u: 0, h: 0 },
        label: ctrl,
        author: ctrl,
        stateLabel: ctrl,
        originLabel: ctrl,
      })),
      arrivalPreview: { kind: 'chime', label: ctrl },
      status: { nonce: 1, kind: 'info', text: ctrl },
      audibleChimeId: ctrl,
    });
    expect(detail?.artifacts).toHaveLength(256);
    expect(detail?.artifacts?.[0]?.id).toBe('a-0');
    expect(detail?.artifacts?.[0]?.label).toBe('BottleOne');
    expect(detail?.artifacts?.[0]?.stateLabel).toBe('BottleOne');
    expect(detail?.arrivalPreview?.label).toBe('BottleOne');
    expect(detail?.status?.text).toBe('BottleOne');
    expect(detail?.audibleChimeId).toBe('BottleOne');
  });
});

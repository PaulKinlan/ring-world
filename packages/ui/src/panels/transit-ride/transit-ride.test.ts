import { describe, expect, it } from 'vitest';
import { TRANSIT_RIDE_CSS } from './panel.ts';
import { renderTransitRouteSvg } from './svg.ts';
import {
  clampShadowFlickerHz,
  formatTransitDistanceKm,
  formatTransitDurationS,
  MAX_TRANSIT_LINE_IDS,
  MAX_TRANSIT_SEGMENT_STATES,
  MAX_TRANSIT_STATIONS,
  MAX_TRANSIT_TEXT_LEN,
  normalizeTransitRideDetail,
  WCAG_MAX_SHADOW_FLICKER_HZ,
} from './types.ts';

describe('ui/panels/transit-ride pure helpers (#1322)', () => {
  it('clamps shadow-square flicker frequency strictly below the 3 Hz WCAG flash limit and zeros it on reduced motion', () => {
    expect(WCAG_MAX_SHADOW_FLICKER_HZ).toBeLessThan(3);
    expect(clampShadowFlickerHz(1.2, false)).toBeCloseTo(1.2, 5);
    expect(clampShadowFlickerHz(12.5, false)).toBe(WCAG_MAX_SHADOW_FLICKER_HZ);
    expect(clampShadowFlickerHz(-2, false)).toBe(0);
    expect(clampShadowFlickerHz(Number.NaN, false)).toBe(0);
    expect(clampShadowFlickerHz(2.4, true)).toBe(0);
  });

  it('normalizes untrusted event payloads, filters invalid stations, and formats units safely', () => {
    expect(normalizeTransitRideDetail(null)).toBeNull();
    expect(normalizeTransitRideDetail('bad')).toBeNull();

    const detail = normalizeTransitRideDetail({
      active: true,
      openDialog: true,
      reducedMotion: false,
      currentStationId: 'hub-0',
      currentStationName: 'Datum Hub',
      stations: [
        {
          id: 'hub-1',
          name: 'Rim North Terminal',
          kind: 'rim-terminal',
          lineIds: [0, 3],
          unlocked: true,
          accessibleFromSurface: true,
          distanceKm: 18420.5,
          direction: 'antispin',
          segmentState: 'intact',
          estimatedRideS: 14.2,
          brokenHops: 0,
        },
        {
          id: 'bad-station',
          kind: 'orbital-teleport',
          distanceKm: -10,
        },
      ],
      routePreview: {
        fromId: 'hub-0',
        toId: 'hub-1',
        direction: 'antispin',
        distanceKm: 18420.5,
        compressedRideS: 14.2,
        brokenHops: 0,
        rimTerminal: true,
        segmentStates: ['intact', 'degraded', 'broken', 'invalid'],
      },
      ride: {
        phase: 'rim-cruise',
        fromName: 'Datum Hub',
        toName: 'Rim North Terminal',
        direction: 'antispin',
        progress: 1.4,
        remainingS: -5,
        totalDurationS: 14.2,
        speedKms: 1297.2,
        effectiveG: 0.002,
        rimWeightless: true,
        shadowBandCount: 7,
        shadowFlickerPhase: 0.5,
        shadowFlickerHz: 9.0,
      },
    });

    expect(detail).not.toBeNull();
    expect(detail?.stations).toHaveLength(1);
    expect(detail?.stations?.[0]?.kind).toBe('rim-terminal');
    expect(detail?.routePreview?.segmentStates).toEqual(['intact', 'degraded', 'broken']);
    expect(detail?.ride?.progress).toBe(1);
    expect(detail?.ride?.remainingS).toBe(0);
    expect(detail?.ride?.shadowFlickerHz).toBe(WCAG_MAX_SHADOW_FLICKER_HZ);

    expect(formatTransitDistanceKm(0.45)).toBe('450 m');
    expect(formatTransitDistanceKm(0.9996)).toBe('1 km');
    expect(formatTransitDistanceKm(18420.5)).toBe('18,421 km');
    expect(formatTransitDurationS(14.2)).toBe('14 s');
  });

  it('caps oversized station/segment/line arrays and strips C0/DEL/C1 control characters', () => {
    const ctrl = `${String.fromCharCode(0x00)}Hub${String.fromCharCode(0x7f, 0x85)}Alpha\n`;
    const big = normalizeTransitRideDetail({
      active: true,
      currentStationId: ctrl,
      currentStationName: `${ctrl}${'x'.repeat(200)}`,
      statusMessage: ctrl,
      stations: Array.from({ length: MAX_TRANSIT_STATIONS + 10 }, (_, i) => ({
        id: `s-${i}`,
        name: `Station ${String.fromCharCode(0x07)}${i}`,
        kind: 'surface-hub',
        lineIds: Array.from({ length: MAX_TRANSIT_LINE_IDS + 5 }, (__, j) => j),
      })),
      routePreview: {
        fromId: 's-0',
        toId: 's-1',
        segmentStates: Array.from({ length: MAX_TRANSIT_SEGMENT_STATES + 10 }, () => 'intact'),
      },
    });
    expect(big?.currentStationId).toBe('HubAlpha');
    expect(big?.currentStationName?.length).toBeLessThanOrEqual(MAX_TRANSIT_TEXT_LEN);
    expect(big?.statusMessage).toBe('HubAlpha');
    expect(big?.stations).toHaveLength(MAX_TRANSIT_STATIONS);
    expect(big?.stations?.[0]?.name).toBe('Station 0');
    expect(big?.stations?.[0]?.lineIds).toHaveLength(MAX_TRANSIT_LINE_IDS);
    expect(big?.routePreview?.segmentStates).toHaveLength(MAX_TRANSIT_SEGMENT_STATES);
  });

  it('rejects arrays, prototype keys, NaN/Infinity, and -0 in transit payloads and formatters', () => {
    expect(normalizeTransitRideDetail([])).toBeNull();
    expect(formatTransitDistanceKm(-0)).toBe('0 km');
    expect(formatTransitDistanceKm(Number.NaN)).toBe('0 km');
    expect(formatTransitDistanceKm(null as never)).toBe('0 km');
    expect(formatTransitDurationS(Number.POSITIVE_INFINITY)).toBe('0 s');
    expect(formatTransitDurationS(null as never)).toBe('0 s');
    expect(clampShadowFlickerHz(null as never, false)).toBe(0);
    expect(Object.is(clampShadowFlickerHz(-0, false), 0)).toBe(true);

    // Prototype-only keys are ignored.
    const proto = normalizeTransitRideDetail(
      Object.create({ active: true, stations: [{ id: 'x', kind: 'surface-hub' }] }),
    );
    expect(proto?.active).toBe(false);
    expect(proto?.stations).toEqual([]);

    const weird = normalizeTransitRideDetail({
      active: true,
      stations: [
        [],
        Object.create({ id: 'inherited', kind: 'surface-hub' }),
        {
          id: 'hub-2',
          kind: 'surface-hub',
          lineIds: [-0, Number.NaN, 2],
          distanceKm: -0,
          estimatedRideS: Number.POSITIVE_INFINITY,
          brokenHops: -0.2,
          segmentState: 'toString',
        },
      ],
      routePreview: [],
      ride: {
        phase: 'tube-cruise',
        progress: -0,
        remainingS: Number.NaN,
        totalDurationS: Number.NaN,
        speedKms: -0,
        effectiveG: Number.NaN,
        shadowBandCount: Number.NEGATIVE_INFINITY,
        shadowFlickerPhase: -0,
        shadowFlickerHz: Number.NaN,
      },
    });
    expect(weird?.stations).toHaveLength(1);
    const st = weird?.stations?.[0];
    expect(st?.lineIds).toEqual([0, 2]);
    expect(Object.is(st?.lineIds[0], 0)).toBe(true);
    expect(Object.is(st?.distanceKm, 0)).toBe(true);
    expect(st?.estimatedRideS).toBe(0);
    expect(Object.is(st?.brokenHops, 0)).toBe(true);
    expect(st?.segmentState).toBe('intact');
    expect(weird?.routePreview).toBeNull();
    const ride = weird?.ride;
    expect(Object.is(ride?.progress, 0)).toBe(true);
    expect(ride?.remainingS).toBe(0);
    expect(ride?.totalDurationS).toBe(8);
    expect(Object.is(ride?.speedKms, 0)).toBe(true);
    expect(ride?.effectiveG).toBe(1);
    expect(ride?.shadowBandCount).toBe(0);
    expect(Object.is(ride?.shadowFlickerPhase, 0)).toBe(true);
    expect(ride?.shadowFlickerHz).toBe(0);
    expect(formatTransitDistanceKm(st?.distanceKm ?? Number.NaN)).toBe('0 km');

    // Normalizer is idempotent (applySnapshot re-normalizes already-clean details).
    expect(normalizeTransitRideDetail(weird)).toEqual(weird);
  });

  it('keeps valid finite transit payloads and formatter output unchanged', () => {
    const station = {
      id: 'hub-1',
      name: 'Rim North Terminal',
      kind: 'rim-terminal' as const,
      lineIds: [0, 3],
      unlocked: true,
      accessibleFromSurface: true,
      distanceKm: 18420.5,
      direction: 'antispin' as const,
      segmentState: 'degraded' as const,
      estimatedRideS: 14.2,
      brokenHops: 1,
    };
    const detail = normalizeTransitRideDetail({ active: true, stations: [station] });
    expect(detail?.stations?.[0]).toEqual(station);
    expect(formatTransitDistanceKm(0)).toBe('0 km');
    expect(formatTransitDistanceKm(0.45)).toBe('450 m');
    expect(formatTransitDurationS(0.2)).toBe('1 s');
    expect(clampShadowFlickerHz(2.4, false)).toBeCloseTo(2.4, 5);
  });

  it('renders the SVG schematic safely from null or invalid segment states', () => {
    const calls: Array<[string, string]> = [];
    const makeEl = () => ({
      setAttribute(k: string, v: string) {
        calls.push([k, v]);
      },
    });
    let appended = 0;
    const svg = {
      replaceChildren() {},
      appendChild() {
        appended++;
      },
    } as unknown as SVGSVGElement;
    const doc = { createElementNS: () => makeEl() } as unknown as Document;
    renderTransitRouteSvg(doc, svg, null as never, 'spinward', false);
    // One intact segment + two node pins + one arrow.
    expect(appended).toBe(4);
    calls.length = 0;
    appended = 0;
    renderTransitRouteSvg(doc, svg, ['broken', 'bogus' as never], 'antispin', true);
    expect(appended).toBe(4);
    const strokes = calls.filter(([k]) => k === 'stroke').map(([, v]) => v);
    expect(strokes).not.toContain('undefined');
    expect(calls.some(([, v]) => v.includes('NaN'))).toBe(false);
  });

  it('ships complete forced-colors hover/pressed/disabled specificity, Clean View & #3053/#3088 HUD-yield CSS', () => {
    expect(TRANSIT_RIDE_CSS).not.toContain('!important');
    expect(TRANSIT_RIDE_CSS).toContain('body.aw-clean .aw-panel.aw-p-transit-ride');
    expect(TRANSIT_RIDE_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-transit-ride');
    expect(TRANSIT_RIDE_CSS).toContain('.aw-clean .aw-panel.aw-p-transit-ride');
    expect(TRANSIT_RIDE_CSS).toContain('100dvw');
    expect(TRANSIT_RIDE_CSS).toContain(
      ':where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-transit-dialog',
    );
    expect(TRANSIT_RIDE_CSS).toContain(
      ':where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-transit-dialog',
    );
    const fcBlock = TRANSIT_RIDE_CSS.slice(
      TRANSIT_RIDE_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('.aw-ui button.aw-transit-open:hover:not(:disabled)');
    expect(fcBlock).toContain('.aw-ui button.aw-transit-board:hover:not(:disabled)');
    expect(fcBlock).toContain('.aw-ui button.aw-transit-repair:hover:not(:disabled)');
    expect(fcBlock).toContain(
      '.aw-ui button.aw-transit-tab[aria-pressed="true"]:hover:not(:disabled)',
    );
    expect(fcBlock).toContain('.aw-transit-gbadge[data-weightless="true"]');
    expect(fcBlock).toContain('button.aw-transit-board:disabled');
    expect(fcBlock).toContain('button.aw-transit-open:focus-visible');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });
});

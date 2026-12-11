import { describe, expect, it } from 'vitest';
import { UNIVERSE_CHART_CSS } from './panel.ts';
import {
  formatDistanceLy,
  formatStarRangeAu,
  MAX_UNIVERSE_SYSTEMS,
  MAX_UNIVERSE_TEXT_LEN,
  normalizeUniverseChartDetail,
  SYSTEM_SPACE_FLAG,
  UNIVERSE_CHART_ACTION_EVENT,
  UNIVERSE_CHART_EVENT,
  UNIVERSE_CHART_READY_EVENT,
} from './types.ts';

describe('ui/panels/universe-chart pure helpers (#1393)', () => {
  it('exposes system-space flag and event contract constants and formats astronomical scales', () => {
    expect(SYSTEM_SPACE_FLAG).toBe('system-space');
    expect(UNIVERSE_CHART_EVENT).toBe('arcward:universe-chart');
    expect(UNIVERSE_CHART_READY_EVENT).toBe('arcward:universe-chart-ready');
    expect(UNIVERSE_CHART_ACTION_EVENT).toBe('arcward:universe-chart-action');

    expect(formatStarRangeAu(1.04)).toBe('1.04 AU');
    expect(formatStarRangeAu(-1)).toBe('0.00 AU');
    expect(formatDistanceLy(0)).toBe('Local System');
    expect(formatDistanceLy(42.36)).toBe('42.4 ly');
  });

  it('normalizes untrusted universe star chart payloads and filters invalid nodes cleanly', () => {
    expect(normalizeUniverseChartDetail(null)).toBeNull();
    const clean = normalizeUniverseChartDetail({
      active: true,
      openDialog: true,
      mode: 'whole-ring-reveal',
      speedKms: 1225,
      starRangeAu: 1.12,
      rimSpinKms: 1225,
      currentSystemId: 'sys-0',
      currentSystemName: 'Vespera Crown',
      hasJumpDrive: false,
      gateNearby: true,
      systems: [
        {
          id: 'sys-0',
          name: 'Vespera Crown',
          starClass: 'G2V',
          ringClass: 'great',
          xNorm: 0.25,
          yNorm: 0.4,
          distanceLy: 0,
          gateLinked: true,
          discovered: true,
          address: '/r/vespera-crown',
        },
        {
          id: 'sys-1',
          name: 'Cinder Lattice',
          starClass: 'K4V',
          ringClass: 'ringlet',
          xNorm: 1.5,
          yNorm: -0.2,
          distanceLy: 18.7,
          gateLinked: true,
          discovered: true,
          address: '/r/cinder-lattice',
        },
        { id: '', name: 'bad' },
      ],
    });
    expect(clean).not.toBeNull();
    expect(clean?.mode).toBe('whole-ring-reveal');
    expect(clean?.systems).toHaveLength(2);
    expect(clean?.systems[1]?.xNorm).toBe(1);
    expect(clean?.systems[1]?.yNorm).toBe(0);
  });

  it('rejects arrays and inherited keys, dedupes and caps systems, folds -0, and avoids exponent text (batch 3 guards)', () => {
    expect(normalizeUniverseChartDetail([])).toBeNull();
    expect(normalizeUniverseChartDetail([{ active: true }])).toBeNull();

    const polluted = Object.create({
      active: true,
      mode: 'system-space',
      hasJumpDrive: true,
      systems: [{ id: 'evil', discovered: true }],
    }) as Record<string, unknown>;
    expect(normalizeUniverseChartDetail(polluted)).toMatchObject({
      active: false,
      mode: 'on-ring',
      hasJumpDrive: false,
      systems: [],
    });

    const sysProto = Object.create({ id: 'proto-id', name: 'Proto' }) as Record<string, unknown>;
    const mixed = normalizeUniverseChartDetail({
      active: true,
      speedKms: -0,
      starRangeAu: 1e300,
      systems: [
        sysProto,
        ['sys-array'],
        { id: 'sys-a', xNorm: -0, yNorm: -0, distanceLy: -0 },
        { id: 'sys-a', name: 'Duplicate' },
        { id: 'sys-b', distanceLy: 1e300 },
      ],
      statusMessage: 'x'.repeat(2_000),
    });
    expect(mixed?.systems.map((s) => s.id)).toEqual(['sys-a', 'sys-b']);
    expect(mixed?.systems[0]?.name).toBe('sys-a');
    expect(Object.is(mixed?.systems[0]?.xNorm, -0)).toBe(false);
    expect(Object.is(mixed?.systems[0]?.yNorm, -0)).toBe(false);
    expect(Object.is(mixed?.systems[0]?.distanceLy, -0)).toBe(false);
    expect(Object.is(mixed?.speedKms, -0)).toBe(false);
    expect(formatStarRangeAu(mixed?.starRangeAu ?? 0)).not.toMatch(/e\+/);
    expect(formatDistanceLy(mixed?.systems[1]?.distanceLy ?? 0)).not.toMatch(/e\+/);
    expect(mixed?.statusMessage).toHaveLength(500);

    const many = normalizeUniverseChartDetail({
      active: true,
      systems: Array.from({ length: 700 }, (_, i) => ({ id: `sys-${i}` })),
    });
    expect(many?.systems).toHaveLength(MAX_UNIVERSE_SYSTEMS);

    // Valid finite input is unchanged, and normalizing twice is a no-op.
    const valid = normalizeUniverseChartDetail({
      active: true,
      openDialog: true,
      mode: 'system-space',
      speedKms: 42.5,
      starRangeAu: 1.04,
      rimSpinKms: 7.2,
      currentSystemId: 'sys-0',
      currentSystemName: 'Amber Hollow',
      hasJumpDrive: true,
      gateNearby: false,
      systems: [
        {
          id: 'sys-0',
          name: 'Amber Hollow',
          starClass: 'K1V',
          ringClass: 'ringworld',
          xNorm: 0.25,
          yNorm: 0.75,
          distanceLy: 0,
          gateLinked: true,
          discovered: true,
          address: '/r/amber-hollow',
        },
      ],
      statusMessage: 'Gate charged',
    });
    expect(valid).toMatchObject({
      speedKms: 42.5,
      starRangeAu: 1.04,
      rimSpinKms: 7.2,
      statusMessage: 'Gate charged',
      systems: [{ id: 'sys-0', xNorm: 0.25, yNorm: 0.75, address: '/r/amber-hollow' }],
    });
    expect(normalizeUniverseChartDetail(valid)).toEqual(valid);
  });

  it('guards direct formatters against null and non-number input', () => {
    expect(formatStarRangeAu(null as unknown as number)).toBe('0.00 AU');
    expect(formatStarRangeAu('2' as unknown as number)).toBe('0.00 AU');
    expect(formatDistanceLy(undefined as unknown as number)).toBe('Local System');
    expect(formatDistanceLy(Number.NaN)).toBe('Local System');
    expect(formatDistanceLy(4.24)).toBe('4.2 ly');
  });

  it('ships complete forced-colors hover/pressed/disabled specificity, Clean View & #3053/#3088 HUD-yield CSS', () => {
    expect(UNIVERSE_CHART_CSS).not.toContain('!important');
    expect(UNIVERSE_CHART_CSS).toContain('body.aw-clean .aw-panel.aw-p-universe-chart');
    expect(UNIVERSE_CHART_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-universe-chart');
    expect(UNIVERSE_CHART_CSS).toContain(
      ':where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-uchart-dialog',
    );
    expect(UNIVERSE_CHART_CSS).toContain(
      ':where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-uchart-dialog',
    );
    const fcBlock = UNIVERSE_CHART_CSS.slice(
      UNIVERSE_CHART_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('.aw-ui button.aw-uchart-open:hover:not(:disabled)');
    expect(fcBlock).toContain('.aw-ui button.aw-uchart-sys-btn:hover:not(:disabled)');
    expect(fcBlock).toContain('.aw-ui button.aw-uchart-jump:hover:not(:disabled)');
    expect(fcBlock).toContain(
      '.aw-ui button.aw-uchart-sys-btn[aria-pressed="true"]:hover:not(:disabled)',
    );
    expect(fcBlock).toContain('button.aw-uchart-jump:disabled');
    expect(fcBlock).toContain('button.aw-uchart-open:focus-visible');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });

  it('strips control chars & caps system/status text and ships 5th Clean View + 100dvw dialog clamp', () => {
    const cleaned = normalizeUniverseChartDetail({
      active: true,
      currentSystemId: 'sys\u0007-0',
      currentSystemName: `Amber\u001b ${'N'.repeat(MAX_UNIVERSE_TEXT_LEN + 20)}`,
      statusMessage: 'Gate\u0000\u009b Ready',
      systems: [
        { id: '\u0000\u001b', name: 'Control-only id dropped' },
        {
          id: 'sys\u0008-1',
          name: `Vespera\u0000 ${'S'.repeat(MAX_UNIVERSE_TEXT_LEN + 20)}`,
          starClass: 'G2V\u007f',
          ringClass: 'great\u001b',
          address: '/r/vespera\u0000',
          discovered: true,
        },
      ],
    });
    expect(cleaned?.currentSystemId).toBe('sys-0');
    expect(cleaned?.currentSystemName.length).toBe(MAX_UNIVERSE_TEXT_LEN);
    expect(cleaned?.currentSystemName).not.toContain('\u001b');
    expect(cleaned?.statusMessage).toBe('Gate Ready');
    expect(cleaned?.systems).toHaveLength(1);
    expect(cleaned?.systems[0]?.id).toBe('sys-1');
    expect(cleaned?.systems[0]?.name.length).toBe(MAX_UNIVERSE_TEXT_LEN);
    expect(cleaned?.systems[0]?.starClass).toBe('G2V');
    expect(cleaned?.systems[0]?.ringClass).toBe('great');
    expect(cleaned?.systems[0]?.address).toBe('/r/vespera');

    expect(UNIVERSE_CHART_CSS).toContain('.aw-clean .aw-panel.aw-p-universe-chart');
    expect(UNIVERSE_CHART_CSS).toContain('width: min(44rem, calc(100dvw - 2rem));');
    expect(UNIVERSE_CHART_CSS).toContain('@supports (content-visibility: auto)');
    expect(UNIVERSE_CHART_CSS).toContain('@supports (reading-flow: grid-rows)');
    expect(UNIVERSE_CHART_CSS).toContain('@supports (text-box: trim-both cap alphabetic)');
    expect(UNIVERSE_CHART_CSS).toContain('@supports (color: contrast-color(red))');
    expect(UNIVERSE_CHART_CSS).toContain('@starting-style');
    expect(UNIVERSE_CHART_CSS.indexOf('@media (forced-colors: active)')).toBeGreaterThan(
      UNIVERSE_CHART_CSS.indexOf('contrast-color(#f0b65a)'),
    );
  });
});

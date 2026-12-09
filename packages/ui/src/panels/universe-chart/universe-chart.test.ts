import { describe, expect, it } from 'vitest';
import {
  formatDistanceLy,
  formatStarRangeAu,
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
});

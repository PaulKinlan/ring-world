import { CIRC_QUANTUM_M, TILE_BASE_M, type Waypoint } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { mountFake } from '../../test-mount.ts';
import { MAX_WAYPOINTS } from './project.ts';

const C = CIRC_QUANTUM_M * 4;
const R = C / (Math.PI * 2);
const TILES = C / TILE_BASE_M;

describe('waypoints panel', () => {
  it('stays empty when the explore flag is off', () => {
    const { panel } = mountFake({
      initial: {
        ring: {
          name: 'r',
          ringClass: 'c',
          radiusM: R,
          circumferenceM: C,
          widthM: 50_000,
          dayLengthS: 86_400,
          gravityG: 1,
        },
        address: { ring: 'r', overrides: {}, flags: [] },
        dayFraction: 0.25,
        timeScale: 1,
        mode: 'walk',
        survey: null,
        atlas: {
          ringKey: '1-dev:c:1',
          entries: [],
          waypoints: [{ id: 1, pos: { ts0: 2, s: 0, u: 0, h: 0 }, label: 'Peak' }],
          sectorsVisited: 0,
        },
      },
    });
    expect(panel('waypoints').childElementCount).toBe(0);
  });

  it('projects on-screen seam-crossing markers, clamps behind-camera markers with arrow, and caps at 16', () => {
    const waypoints: Waypoint[] = [
      { id: 1, pos: { ts0: 0, s: 10, u: 0, h: 0 }, label: 'Across Seam' },
      { id: 2, pos: { ts0: TILES - 4, s: 0, u: 120, h: 0 }, label: 'Behind Right' },
    ];
    const { ui, panel } = mountFake({
      explore: true,
      readViewSnapshot: (out) => {
        out.ts0 = TILES - 1;
        out.s = 54;
        out.u = 0;
        out.h = 0;
        out.yaw = 0;
        out.pitch = 0;
        out.fovRad = Math.PI / 2;
        return true;
      },
      initial: {
        ring: {
          name: 'r',
          ringClass: 'c',
          radiusM: R,
          circumferenceM: C,
          widthM: 50_000,
          dayLengthS: 86_400,
          gravityG: 1,
        },
        address: { ring: 'r', overrides: {}, flags: [] },
        dayFraction: 0.25,
        timeScale: 1,
        mode: 'walk',
        survey: null,
        atlas: { ringKey: '1-dev:c:1', entries: [], waypoints, sectorsVisited: 0 },
      },
    });
    const el = panel('waypoints');
    const visible = () =>
      [...el.querySelectorAll<HTMLElement>('.aw-wp-marker')].filter((m) => !m.hidden);
    expect(visible()).toHaveLength(2);

    const ahead = el.querySelector<HTMLElement>('[data-waypoint-id="1"]');
    expect(ahead?.dataset.offscreen).toBe('false');
    expect(ahead?.querySelector('.aw-wp-dist')?.textContent).toBe('20 m');
    expect(ahead?.querySelector('.aw-wp-arrow')?.hasAttribute('hidden')).toBe(true);
    expect(ahead?.querySelector('.aw-wp-pin')?.hasAttribute('hidden')).toBe(false);

    const behind = el.querySelector<HTMLElement>('[data-waypoint-id="2"]');
    expect(behind?.dataset.offscreen).toBe('true');
    expect(behind?.querySelector('.aw-wp-arrow')?.hasAttribute('hidden')).toBe(false);
    expect(behind?.querySelector('.aw-wp-pin')?.hasAttribute('hidden')).toBe(true);
    expect(Number(behind?.dataset.x)).toBeGreaterThan(Number(ahead?.dataset.x));
    const behindRect = behind?.getBoundingClientRect();
    const hostRect = el.getBoundingClientRect();
    if (behindRect && hostRect.width > 200) {
      expect(behindRect.right).toBeLessThanOrEqual(hostRect.right + 1);
      expect(behindRect.left).toBeGreaterThanOrEqual(hostRect.left - 1);
    }

    // At most 16 markers are displayed even if a snapshot carries more.
    const twenty: Waypoint[] = Array.from({ length: 20 }, (_, i) => ({
      id: i + 1,
      pos: { ts0: i + 1, s: 0, u: 0, h: 0 },
      label: `Mark ${i + 1}`,
    }));
    ui.update({
      atlas: { ringKey: '1-dev:c:1', entries: [], waypoints: twenty, sectorsVisited: 0 },
    });
    ui.flush();
    expect(visible()).toHaveLength(MAX_WAYPOINTS);
  });
});

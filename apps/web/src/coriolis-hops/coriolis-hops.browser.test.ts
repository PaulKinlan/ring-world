import { presets, ringSpecFromName } from '@arcward/ringspec';
import { mountCoriolisHopsPanel } from '@arcward/ui';
import { describe, expect, it } from 'vitest';
import {
  attachCoriolisHops,
  CORIOLIS_HOPS_PREVIEW_CODE,
  CORIOLIS_HOPS_TOGGLE_CODE,
} from './boot.ts';

describe('?flags=coriolis-hops browser bridge -> @arcward/ui gauge integration (#173)', () => {
  it('activates the dormant UI gauge panel, toggles via Alt+Shift+\\, previews hop via Alt+Shift+-, and returns to dormant on stop()', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const panelHandle = mountCoriolisHopsPanel(host);
    const spec = ringSpecFromName('bishop', presets.bishop).spec;
    let tMs = 1000;
    let s = 1200;

    const ctrl = attachCoriolisHops(
      {
        spec,
        readLiveView: () => ({
          tick: 1,
          pos: { ts0: 0, s, u: 0, h: 0 },
          look: [0, 0] as const,
        }),
        readCurrentView: () => null,
      },
      { nowMs: () => tMs, intervalMs: 100 },
    );

    try {
      expect(host.hidden).toBe(false);
      expect(host.querySelector('.aw-ch-gravity')?.textContent).toContain('g');
      expect(host.querySelector('.aw-ch-arc-anti')?.getAttribute('d')?.startsWith('M ')).toBe(true);

      // Alt+Shift+\ hides and re-shows the live gauge.
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: CORIOLIS_HOPS_TOGGLE_CODE,
          altKey: true,
          shiftKey: true,
          cancelable: true,
        }),
      );
      expect(host.hidden).toBe(true);

      // Alt+Shift+- triggers an anti-spin ballistic hop preview and reveals the airborne marker.
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: CORIOLIS_HOPS_PREVIEW_CODE,
          altKey: true,
          shiftKey: true,
          cancelable: true,
        }),
      );
      expect(host.hidden).toBe(false);
      tMs += 100;
      s -= 30;
      ctrl.sampleNow(tMs);
      expect(host.querySelector('.aw-ch-marker')?.getAttribute('visibility')).toBe('visible');

      ctrl.stop();
      expect(host.hidden).toBe(true);
    } finally {
      ctrl.stop();
      panelHandle.destroy();
      host.remove();
    }
  });
});

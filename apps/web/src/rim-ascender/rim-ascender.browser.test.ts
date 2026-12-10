import { presets, ringSpecFromName } from '@arcward/ringspec';
import { mountRimAscenderPanel } from '@arcward/ui';
import { describe, expect, it } from 'vitest';
import { attachRimAscender, RIM_ASCENDER_PREVIEW_CODE, RIM_ASCENDER_TOGGLE_CODE } from './boot.ts';

describe('?flags=rim-ascender browser bridge -> @arcward/ui panel integration (#173)', () => {
  it("activates the dormant UI panel, toggles via Alt+Shift+', previews 3-phase climb/cruise/reentry via Alt+Shift+`, and returns to dormant on stop()", () => {
    const host = document.createElement('div');
    document.body.append(host);
    const panelHandle = mountRimAscenderPanel(host);
    const spec = ringSpecFromName('amber-hollow', presets.great).spec;
    let tMs = 1_000;

    const ctrl = attachRimAscender(
      {
        spec,
        readLiveView: () => ({
          tick: 1,
          pos: { ts0: 0, s: 1_200, u: 8_000, h: 12_000 },
          look: [0, 0] as const,
        }),
        readCurrentView: () => null,
      },
      { nowMs: () => tMs, intervalMs: 100 },
    );

    try {
      expect(host.hidden).toBe(false);
      expect(host.querySelector('[role="meter"]')).not.toBeNull();
      expect(host.querySelector('svg path')?.getAttribute('d')?.startsWith('M ')).toBe(true);

      // Alt+Shift+' hides the live panel.
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: RIM_ASCENDER_TOGGLE_CODE,
          altKey: true,
          shiftKey: true,
          cancelable: true,
        }),
      );
      expect(host.hidden).toBe(true);

      // Alt+Shift+` launches the 3-phase climb -> vacuum-cruise -> reentry preview and reveals panel.
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: RIM_ASCENDER_PREVIEW_CODE,
          altKey: true,
          shiftKey: true,
          cancelable: true,
        }),
      );
      expect(host.hidden).toBe(false);
      expect(ctrl.previewActive).toBe(true);

      // Advance into vacuum-cruise and verify barometric gauge updates cleanly.
      for (let i = 0; i < 30; i++) {
        tMs += 100;
        ctrl.sampleNow(tMs);
      }
      expect(ctrl.previewPhase).toBe('vacuum-cruise');
      expect(host.textContent).toContain('Vacuum');

      ctrl.stop();
      expect(host.hidden).toBe(true);
    } finally {
      ctrl.stop();
      panelHandle.destroy();
      host.remove();
    }
  });
});

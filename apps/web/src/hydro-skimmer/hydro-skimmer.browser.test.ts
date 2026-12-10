import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { mountHydroSkimmerPanel } from '@arcward/ui';
import { describe, expect, it } from 'vitest';
import {
  attachHydroSkimmer,
  HYDRO_SKIMMER_PREVIEW_CODE,
  HYDRO_SKIMMER_TOGGLE_CODE,
} from './boot.ts';

describe('?flags=hydro-skimmer browser bridge -> @arcward/ui panel integration (#173)', () => {
  it('activates the dormant UI panel, toggles via Alt+Shift+Home, previews river-skim + cascade launch via Alt+Shift+/, resets >500m teleports, meets Rule-9 budget, and returns to dormant on stop()', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const panelHandle = mountHydroSkimmerPanel(host);
    const spec = ringSpecFromName('bishop', presets.bishop).spec;
    let tMs = 1000;
    let s = 2400;

    const ctrl = attachHydroSkimmer(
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
      expect(host.querySelector('.aw-hs-regime')?.textContent).toContain('Displacement');
      expect(host.querySelector('.aw-hs-wave')?.getAttribute('d')?.startsWith('M ')).toBe(true);

      // > 500 m teleport jump resets live velocity cleanly to 0 without spiking regime/speed.
      tMs += 100;
      s += 900;
      const teleportDetail = ctrl.sampleNow(tMs);
      expect(teleportDetail?.groundSpeedMps).toBe(0);
      expect(host.querySelector('.aw-hs-regime')?.textContent).toContain('Displacement');

      // Alt+Shift+Home hides the live panel cleanly.
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: HYDRO_SKIMMER_TOGGLE_CODE,
          altKey: true,
          shiftKey: true,
          cancelable: true,
        }),
      );
      expect(host.hidden).toBe(true);

      // Alt+Shift+/ launches the river-skim + rim-cascade launch preview and reveals the panel.
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: HYDRO_SKIMMER_PREVIEW_CODE,
          altKey: true,
          shiftKey: true,
          cancelable: true,
        }),
      );
      expect(host.hidden).toBe(false);

      // Step the live preview smoothly until foil-borne and cascade glider handoff ready.
      for (let i = 0; i < 40; i++) {
        tMs += 200;
        ctrl.sampleNow(tMs);
      }
      expect(host.querySelector('.aw-hs-regime')?.textContent).toContain('Foil-Borne');
      expect(host.querySelector('.aw-hs-handoff')?.textContent).toContain('Handoff Ready');

      // Steady-state DOM + physics bridge update stays well inside Rule-9 0.05 ms real / 0.50 ms 10x cap.
      const N = 120;
      const m = await measureBudget(() => {
        for (let i = 0; i < N; i++) {
          tMs += 100;
          s -= 2;
          ctrl.sampleNow(tMs);
        }
      });
      const perCallRawMs = m.ms / N;
      const perCallNormMs = m.normalisedMs / N;
      console.info(
        `[hydro-skimmer-web browser] sampleNow+DOM raw=${perCallRawMs.toFixed(4)}ms norm=${perCallNormMs.toFixed(4)}ms (runner ${m.runnerFactor.toFixed(2)}x, real budget <= 0.05ms, 10x cap 0.50ms)`,
      );
      expect(perCallNormMs).toBeLessThan(0.5);

      // stop() returns the panel cleanly back to dormant hidden state.
      ctrl.stop();
      expect(host.hidden).toBe(true);
    } finally {
      ctrl.stop();
      panelHandle.destroy();
      host.remove();
    }
  });
});

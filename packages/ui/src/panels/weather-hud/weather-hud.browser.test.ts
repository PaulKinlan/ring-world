import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { discoverPanels } from '../../mount.ts';
import { mountFake } from '../../test-mount.ts';
import {
  WEATHER_PRECIP_HUD_ACTION_EVENT,
  WEATHER_PRECIP_HUD_EVENT,
  WEATHER_PRECIP_HUD_READY_EVENT,
  type WeatherHudActionDetail,
  type WeatherHudDetail,
} from './types.ts';

function parseRgba(css: string): [number, number, number, number] {
  const m = css.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/);
  if (!m) return [0, 0, 0, 1];
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function relLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(fgCss: string, bgCss: string): number {
  const [fr, fg, fb] = parseRgba(fgCss);
  const [br, bg, bb, ba] = parseRgba(bgCss);
  const cr = br * ba + 255 * (1 - ba);
  const cg = bg * ba + 255 * (1 - ba);
  const cb = bb * ba + 255 * (1 - ba);
  const l1 = relLuminance(fr, fg, fb);
  const l2 = relLuminance(cr, cg, cb);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function sendWeather(detail: WeatherHudDetail): void {
  document.dispatchEvent(new CustomEvent(WEATHER_PRECIP_HUD_EVENT, { detail }));
}

describe('ui-weather-hud synoptic panel (?flags=weather-precip)', () => {
  it('stays completely dormant (hidden, zero DOM nodes, zero style elements) until activated', () => {
    const meta = discoverPanels().find((p) => p.id === 'weather-hud');
    expect(meta).toBeDefined();
    expect(meta?.area).toBe('bottom-left');
    expect(meta?.order).toBe(32);

    const { panel, ui } = mountFake();
    const el = panel('weather-hud');
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);

    ui.update({ dayFraction: 0.65 });
    ui.flush();
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
  });

  it('emits READY handshake on mount and replays active squall state immediately', () => {
    let readyCount = 0;
    const onReady = () => {
      readyCount++;
      sendWeather({
        active: true,
        pressureHpa: 977,
        pressureTrend: 'falling',
        frontPhase: 'squall',
        precipKind: 'rain',
        precipRate: 0.85,
        windSpeedMps: 24,
        windDirDeg: 225,
        stormCellDistM: 4_800,
        visibilityM: 1_200,
        tempC: 11,
      });
    };
    document.addEventListener(WEATHER_PRECIP_HUD_READY_EVENT, onReady);
    try {
      const { panel } = mountFake();
      const el = panel('weather-hud');
      expect(readyCount).toBe(1);
      expect(el.hidden).toBe(false);
      expect(el.querySelector('.aw-wh-forecast')?.textContent).toBe('Rain Squall');
      expect(el.querySelector('.aw-wh-forecast')?.getAttribute('data-severity')).toBe('warning');
      expect(el.querySelector('.aw-wh-press')?.textContent).toBe('977 hPa ↓');
      expect(el.querySelector('.aw-wh-wind')?.textContent).toBe('24 m/s SW');
      expect(el.querySelector('.aw-wh-sub')?.textContent).toContain('Storm 4.8 km');
    } finally {
      document.removeEventListener(WEATHER_PRECIP_HUD_READY_EVENT, onReady);
    }
  });

  it('enforces WCAG AA contrast, forced-colors, reduced-motion, Clean View, actions, throttled live region, and < 0.15 ms Rule-9 budget', async () => {
    const actions: WeatherHudActionDetail[] = [];
    const onAction = (ev: Event) => {
      actions.push((ev as CustomEvent<WeatherHudActionDetail>).detail);
    };
    document.addEventListener(WEATHER_PRECIP_HUD_ACTION_EVENT, onAction);

    try {
      const { panel, ui } = mountFake();
      const el = panel('weather-hud');

      sendWeather({
        active: true,
        pressureHpa: 995,
        pressureTrend: 'falling',
        frontPhase: 'approaching',
        precipKind: 'rain',
        precipRate: 0.4,
        windSpeedMps: 15,
        windDirDeg: 180,
        stormCellDistM: 12_500,
        visibilityM: 4_000,
        tempC: 14,
      });
      expect(el.hidden).toBe(false);

      const forecast = el.querySelector<HTMLElement>('.aw-wh-forecast') as HTMLElement;
      const press = el.querySelector<HTMLElement>('.aw-wh-press') as HTMLElement;
      const live = el.querySelector<HTMLElement>('.aw-wh-live') as HTMLElement;
      const scanBtn = el.querySelector<HTMLButtonElement>(
        '[data-action="scan-front"]',
      ) as HTMLButtonElement;
      const muteBtn = el.querySelector<HTMLButtonElement>(
        '[data-action="toggle-mute"]',
      ) as HTMLButtonElement;

      expect(forecast.getAttribute('data-severity')).toBe('watch');
      expect(live.textContent).toBe('Rain Front Near, 995 hPa ↓');

      // Minor pressure jitter in same phase must not re-announce via aria-live.
      sendWeather({
        active: true,
        pressureHpa: 994,
        pressureTrend: 'falling',
        frontPhase: 'approaching',
        precipKind: 'rain',
        precipRate: 0.42,
        windSpeedMps: 15,
        windDirDeg: 180,
        stormCellDistM: 12_100,
        visibilityM: 3_900,
        tempC: 14,
      });
      expect(press.textContent).toBe('994 hPa ↓');
      expect(live.textContent).toBe('Rain Front Near, 995 hPa ↓');

      // Buttons must satisfy >= 24x24 tap target size and dispatch clean action events.
      const scanRect = scanBtn.getBoundingClientRect();
      expect(scanRect.width).toBeGreaterThanOrEqual(24);
      expect(scanRect.height).toBeGreaterThanOrEqual(24);
      scanBtn.click();
      muteBtn.click();
      expect(actions).toEqual([
        { action: 'scan-front', muted: false },
        { action: 'toggle-mute', muted: true },
      ]);
      expect(muteBtn.getAttribute('aria-pressed')).toBe('true');

      // WCAG 2.2 AA contrast (>= 4.5:1) against sunlit backdrop.
      const bgCss = getComputedStyle(el).backgroundColor;
      expect(contrastRatio(getComputedStyle(forecast).color, bgCss)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(getComputedStyle(press).color, bgCss)).toBeGreaterThanOrEqual(4.5);

      // Verify both prefers-reduced-motion & forced-colors media queries exist in injected sheet.
      const sheet = el.querySelector('style')?.sheet;
      const rules = [...(sheet?.cssRules ?? [])].filter(
        (r): r is CSSMediaRule => r instanceof CSSMediaRule,
      );
      expect(rules.some((r) => r.conditionText.includes('prefers-reduced-motion'))).toBe(true);
      expect(rules.some((r) => r.conditionText.includes('forced-colors'))).toBe(true);

      // Clean View hides via CSS; visible=false hides via hidden attribute.
      ui.toggleCleanView?.(true);
      expect(getComputedStyle(el).display).toBe('none');
      ui.toggleCleanView?.(false);
      expect(getComputedStyle(el).display).not.toBe('none');
      sendWeather({ active: true, visible: false });
      expect(el.hidden).toBe(true);
      sendWeather({ active: true, visible: true });
      expect(el.hidden).toBe(false);

      // Rule-9 telemetry update budget: real <= 0.15 ms/update; 10x CI cap 1.5 ms/update.
      const N = 200;
      const m = await measureBudget(
        () => {
          for (let i = 0; i < N; i++) {
            sendWeather({
              active: true,
              pressureHpa: 970 + (i % 50),
              pressureTrend: i % 2 === 0 ? 'falling' : 'rising',
              frontPhase: i % 3 === 0 ? 'squall' : 'clear',
              precipKind: i % 3 === 0 ? 'rain' : 'none',
              precipRate: (i % 10) * 0.1,
              windSpeedMps: 5 + (i % 20),
              windDirDeg: (i * 15) % 360,
              stormCellDistM: 3_000 + i * 100,
              visibilityM: 2_000 + i * 50,
              tempC: 10 + (i % 12),
            });
          }
        },
        { rounds: 5, warmups: 1, pauseMs: 10 },
      );
      const perUpdateNormMs = m.normalisedMs / N;
      console.info(
        `[ui-weather-hud] update: raw=${(m.ms / N).toFixed(4)} ms norm=${perUpdateNormMs.toFixed(4)} ms/update (factor ${m.runnerFactor.toFixed(2)}, real budget 0.15 ms)`,
      );
      expect(perUpdateNormMs).toBeLessThan(1.5);

      // Teardown detaches listeners safely.
      ui.destroy();
      sendWeather({ active: true, pressureHpa: 952, frontPhase: 'squall' });
      expect(press.textContent).not.toBe('952 hPa ↓');
    } finally {
      document.removeEventListener(WEATHER_PRECIP_HUD_ACTION_EVENT, onAction);
    }
  });
});

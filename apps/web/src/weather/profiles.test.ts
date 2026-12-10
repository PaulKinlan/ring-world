import type { RingPos, RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { createWeatherSample, listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachWeatherHud, shouldIgnoreWeatherHotkey } from './boot.ts';
import { attachSynopticWeatherHud, buildSynopticWeatherDetail } from './hud.ts';
import {
  hasCuratedWeatherGenerator,
  isWeatherCleanViewActive,
  NO_ACTIVE_DOC,
  resolveWeatherHabitatContext,
  shouldDismissWeatherHudOnEscape,
  WEATHER_HUD_CSS,
} from './profiles.ts';

function makeSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
  return {
    ...base,
    ...overrides,
  } as unknown as RingSpec;
}

class TrackedWin extends EventTarget {
  readonly counts = new Map<string, number>();
  override addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const key = `${type}:${capture}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    super.addEventListener(type, listener, options);
  }
  override removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const key = `${type}:${capture}`;
    this.counts.set(key, Math.max(0, (this.counts.get(key) ?? 0) - 1));
    super.removeEventListener(type, listener, options);
  }
}

describe('apps/web/src/weather/profiles (M3/M5 Weather HUD Bridge v3)', () => {
  it('resolves #3555 meteorological profiles across all 24+ live generators, bioluminescent-fjords-v1, redwood-calderas-v1, and future slugs', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(24);
    const pos: RingPos = { ts0: 0, s: 100, u: 0, h: 12 };
    for (const g of live) {
      const ctx = resolveWeatherHabitatContext(makeSpec({ generator: g.id }), pos);
      expect(ctx.flavor.length).toBeGreaterThan(4);
      expect(Number.isFinite(ctx.windScale)).toBe(true);
      expect(Number.isFinite(ctx.precipScale)).toBe(true);
      expect(Number.isFinite(ctx.mistScale)).toBe(true);
    }

    const fjords = resolveWeatherHabitatContext(
      makeSpec({ generator: 'bioluminescent-fjords-v1' }),
      pos,
    );
    expect(fjords.flavor).toContain('Fjord');
    const redwoods = resolveWeatherHabitatContext(
      makeSpec({ generator: 'redwood-calderas-v1' }),
      pos,
    );
    expect(redwoods.flavor).toContain('Caldera');

    const future = resolveWeatherHabitatContext(
      makeSpec({ generator: 'synthetic-future-storm-v9' }),
      pos,
    );
    expect(future.flavor.length).toBeGreaterThan(4);
  });

  it('aligns with #3555 Option B 3L+3W skylight clarity across even (6), odd (3), and defaulted oneill-banded-v1 specs', () => {
    const openRing = makeSpec({ ends: 'rim', bands: 6, circumferenceM: 12_000 });
    const solidOneill = makeSpec({
      ends: 'caps',
      bands: 1,
      generator: 'oneill-habitat-v1',
      circumferenceM: 12_000,
    });
    const evenSix = makeSpec({ ends: 'caps', bands: 6, circumferenceM: 12_000 });
    const oddThree = makeSpec({ ends: 'caps', bands: 3, circumferenceM: 12_000 });
    const defaulted = makeSpec({
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-banded-v1',
      circumferenceM: 12_000,
    });

    const landPos: RingPos = { ts0: 0, s: 1_000, u: 0, h: 8 };
    const glassPos: RingPos = { ts0: 0, s: 3_000, u: 0, h: 8 };

    expect(resolveWeatherHabitatContext(openRing, glassPos).onOneillWindow).toBe(false);
    expect(resolveWeatherHabitatContext(solidOneill, glassPos).habitatLabel).toBe("O'Neill Solid");

    for (const spec of [evenSix, oddThree, defaulted]) {
      const landCtx = resolveWeatherHabitatContext(spec, landPos);
      const glassCtx = resolveWeatherHabitatContext(spec, glassPos);
      expect(landCtx.oneillPairCount).toBe(3);
      expect(landCtx.onOneillWindow).toBe(false);
      expect(landCtx.habitatLabel).toBe("O'Neill 3+3 · Land Strip");
      expect(glassCtx.oneillPairCount).toBe(3);
      expect(glassCtx.onOneillWindow).toBe(true);
      expect(glassCtx.habitatLabel).toBe("O'Neill 3+3 · Glass Skylight");
    }

    // Synoptic weather detail surfaces Glass Skylight clarity over Option B window bay
    const clearSample = createWeatherSample();
    clearSample.airDensity = 1.15;
    clearSample.precipKind = 'none';
    clearSample.precipRate = 0;
    clearSample.cloudCover = 0.08;
    clearSample.stormCellDistM = 60_000;
    clearSample.visibilityM = 40_000;
    clearSample.tempC = 20;
    const detail = buildSynopticWeatherDetail(evenSix, glassPos, clearSample, clearSample);
    expect(detail.forecastSummary).toBe('Glass Skylight · Clear');
  });

  it('guards 4-selector Clean View (incl. body.aw-clean), NO_ACTIVE_DOC Escape isolation, and zero-!important forced-colors CSS', () => {
    let bodyClean = false;
    let hasModal = false;
    const pill = {
      hidden: false,
      contains: (node: unknown) => node === pill || node === focusedBtn,
    } as unknown as HTMLElement;
    const focusedBtn = { tagName: 'BUTTON' } as unknown as Element;
    const doc = {
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' && bodyClean } },
      activeElement: focusedBtn,
      querySelector: (sel: string) => {
        if (sel.includes('dialog[open]') && hasModal) return {} as Element;
        return null;
      },
    } as unknown as Document;

    const shiftW = {
      code: 'KeyW',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 87,
      defaultPrevented: false,
      target: { tagName: 'DIV' },
    } as unknown as KeyboardEvent;

    expect(shouldIgnoreWeatherHotkey(shiftW, doc)).toBe(false);
    bodyClean = true;
    expect(isWeatherCleanViewActive(doc)).toBe(true);
    expect(shouldIgnoreWeatherHotkey(shiftW, doc)).toBe(true);
    bodyClean = false;

    const esc = {
      code: 'Escape',
      key: 'Escape',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 27,
      defaultPrevented: false,
    } as unknown as KeyboardEvent;

    expect(shouldDismissWeatherHudOnEscape(esc, doc, pill, NO_ACTIVE_DOC)).toBe(false);
    expect(shouldDismissWeatherHudOnEscape(esc, doc, pill, {})).toBe(false);
    expect(shouldDismissWeatherHudOnEscape(esc, doc, pill, doc)).toBe(true);

    hasModal = true;
    expect(shouldDismissWeatherHudOnEscape(esc, doc, pill, doc)).toBe(false);
    hasModal = false;

    bodyClean = true;
    expect(shouldDismissWeatherHudOnEscape(esc, doc, pill, doc)).toBe(false);
    bodyClean = false;

    expect(WEATHER_HUD_CSS).not.toContain('!important');
    expect(WEATHER_HUD_CSS).not.toContain('.aw-ui[hidden]');
    expect(WEATHER_HUD_CSS).toContain('html.aw-clean .aw-weather-pill');
    expect(WEATHER_HUD_CSS).toContain('body.aw-clean .aw-weather-pill');
    expect(WEATHER_HUD_CSS).toContain('.aw-clean .aw-weather-pill');
    expect(WEATHER_HUD_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-weather-pill');
    expect(WEATHER_HUD_CSS).toContain('body.aw-clean .aw-weather-flash');
    expect(WEATHER_HUD_CSS).toContain('@media (forced-colors: active)');
    expect(WEATHER_HUD_CSS).toContain('background: ButtonFace;');
    expect(WEATHER_HUD_CSS).toContain('color: GrayText;');
  });

  it('exposes live Option B & biome weather context on attachWeatherHud & attachSynopticWeatherHud and detaches capture Escape on stop()', () => {
    const win = new TrackedWin();
    const spec = makeSpec({
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      circumferenceM: 24_576,
    });
    const pos: RingPos = { ts0: 0, s: 6_000, u: 0, h: 8 };
    const app = {
      spec,
      flags: ['weather'],
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 45, mode: 'walk' as const }),
      onRingChange: () => () => {},
    } as unknown as App;

    const hudCtrl = attachWeatherHud(app, {
      win: win as unknown as Window,
      intervalMs: 0,
      enableAudio: false,
      renderSender: null,
    });
    const snap = hudCtrl.sampleNow();
    expect(snap?.onOneillWindow).toBe(true);
    expect(snap?.oneillPairCount).toBe(3);
    expect(snap?.habitatLabel).toBe("O'Neill 3+3 · Glass Skylight");
    expect(snap?.biomeGeneratorId).toBe('oneill-banded-v1');
    expect((snap?.biomeWeatherFlavor ?? '').length).toBeGreaterThan(4);

    hudCtrl.stop();
    expect(win.counts.get('keydown:false') ?? 0).toBe(0);
    expect(win.counts.get('keydown:true') ?? 0).toBe(0);

    const synCtrl = attachSynopticWeatherHud(app, {
      intervalMs: 0,
      dedupeWithWeatherFlag: false,
    });
    const prof = synCtrl.getProfileContext();
    expect(prof.onOneillWindow).toBe(true);
    expect(prof.habitatLabel).toBe("O'Neill 3+3 · Glass Skylight");
    synCtrl.stop();
  });

  it('v4: verifies 26/26 live generators (Object.hasOwn-safe + 27+ fallback), NaN/explicit-Option-A bands, wide-Share/Help/Options/Tools yields, and mobile clamp CSS', () => {
    const liveIds = listWorldGenerators().map((g) => g.id);
    expect(liveIds.length).toBeGreaterThanOrEqual(26);
    for (const id of liveIds) {
      expect(hasCuratedWeatherGenerator(id), `missing curated weather generator ${id}`).toBe(true);
    }
    expect(hasCuratedWeatherGenerator('toString')).toBe(false);
    expect(hasCuratedWeatherGenerator('constructor')).toBe(false);
    expect(hasCuratedWeatherGenerator('__proto__')).toBe(false);
    expect(hasCuratedWeatherGenerator('future-storm-27-v1')).toBe(false);
    expect(hasCuratedWeatherGenerator('  Bioluminescent-Fjords-V1  ')).toBe(true);

    const glassPos: RingPos = { ts0: 0, s: 3_000, u: 0, h: 8 };
    // Non-finite bands (`NaN`) on `oneill-banded-v1` defaults cleanly to 3 pairs; explicit Option A (`bands: 1`) stays 0.
    const nanBanded = resolveWeatherHabitatContext(
      makeSpec({
        ends: 'caps',
        bands: Number.NaN,
        generator: 'oneill-banded-v1',
        circumferenceM: 12_000,
      }),
      glassPos,
    );
    expect(nanBanded.oneillPairCount).toBe(3);
    expect(nanBanded.onOneillWindow).toBe(true);

    const explicitOptA = resolveWeatherHabitatContext(
      makeSpec({
        ends: 'caps',
        bands: 1,
        generator: 'oneill-banded-v1',
        circumferenceM: 12_000,
      }),
      glassPos,
    );
    expect(explicitOptA.oneillPairCount).toBe(0);
    expect(explicitOptA.onOneillWindow).toBe(false);
    expect(explicitOptA.habitatLabel).toBe("O'Neill Solid");

    // Wide bare-/ top-right stack yields + post-base mobile clamp CSS, zero !important.
    expect(WEATHER_HUD_CSS).toContain('.aw-p-help:not([hidden])');
    expect(WEATHER_HUD_CSS).toContain('.aw-p-options:not([hidden])');
    expect(WEATHER_HUD_CSS).toContain('.aw-p-tool-dock:not([hidden])');
    expect(WEATHER_HUD_CSS).toContain('@media (max-width: 600px)');
    expect(WEATHER_HUD_CSS).toContain('width: calc(100dvw - 24px)');
    expect(WEATHER_HUD_CSS).not.toContain('!important');

    // Control-char stripping, extreme bands cap <= 12 pairs, and NaN pos safety.
    expect(hasCuratedWeatherGenerator(' \x07Bioluminescent-Fjords-V1\x1b ')).toBe(true);
    const hugeBands = resolveWeatherHabitatContext(
      makeSpec({ ends: 'caps', bands: 1e6, generator: 'oneill-banded-v1', circumferenceM: 12_000 }),
      { ts0: Number.NaN, s: 0, u: 0, h: 2 },
    );
    expect(hugeBands.oneillPairCount).toBeLessThanOrEqual(12);
    expect(hugeBands.onOneillWindow).toBe(false);
    expect(resolveWeatherHabitatContext([] as unknown as RingSpec, glassPos).oneillPairCount).toBe(
      0,
    );
  });
});

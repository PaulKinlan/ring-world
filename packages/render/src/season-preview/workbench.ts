// Workbench for the season preview (#4949): one view, a year dial, and a contact sheet.
// Entry: packages/render/workbench/season-preview.ts. The year here is made up (a sine of
// growth, spring rain, winter snow) so the fade has something to show; in the game the web
// app supplies each day's state from worldgen.
import {
  absS,
  emptyViewState,
  type Quality,
  type RenderPass,
  type TileKey,
  wrapTs,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { createAtmospherePass } from '../atmosphere/pass.ts';
import createEcologyPass, { type EcologyPass } from '../ecology/pass.ts';
import { ECOLOGY_FLAG, type EcologyFieldState } from '../ecology/types.ts';
import type { PassEntry } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { createSkyPass } from '../sky/pass.ts';
import { skyPresetById } from '../sky/presets.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { generateSyntheticTile, syntheticHeightAt } from '../terrain/synthetic.ts';
import createWeatherPass, { type WeatherPass } from '../weather/pass.ts';
import { WEATHER_PRECIP_FLAG, type WeatherRenderSample } from '../weather/types.ts';
import { ecologySeasonChannel, weatherSeasonChannel } from './channel.ts';
import { SeasonPreview } from './preview.ts';
import { SEASON_PREPARE_BUDGET_MS } from './types.ts';
import { bracketSeasonDayInto, seasonKeyframeCountForQuality, seasonKeyframeDay } from './year.ts';

export const WORKBENCH_DAYS_PER_YEAR = 360;
/** Day 0 is the first day of spring. */
export const WORKBENCH_SEASON_NAMES = ['Spring', 'Summer', 'Autumn', 'Winter'] as const;

export function workbenchSeasonName(dayOfYear: number): string {
  const q = Math.floor((((dayOfYear % 360) + 360) % 360) / 90);
  return WORKBENCH_SEASON_NAMES[q] ?? 'Spring';
}

/** The made-up ecology state of a workbench day. */
export function workbenchEcologyAt(dayOfYear: number): EcologyFieldState {
  const phase = (dayOfYear / WORKBENCH_DAYS_PER_YEAR) * 2 * Math.PI;
  const warm = Math.sin(phase);
  return {
    totalProducer: 0.55 + 0.4 * Math.max(0, Math.sin(phase + 0.4)),
    totalConsumer: 0.35 + 0.3 * Math.max(0, warm),
    damage: 0.05 + 0.5 * Math.max(0, -warm) ** 2,
    growthScale: 0.25 + 1.25 * Math.max(0, Math.sin(phase + 0.6)),
    wetnessScale: 1 + 0.6 * Math.cos(phase),
    seasonPhaseDeg: (dayOfYear / WORKBENCH_DAYS_PER_YEAR) * 360,
  };
}

/** The made-up weather of a workbench day: spring rain, dry summer, autumn rain, winter snow. */
export function workbenchWeatherAt(dayOfYear: number): WeatherRenderSample {
  const year = dayOfYear / WORKBENCH_DAYS_PER_YEAR;
  const phase = year * 2 * Math.PI;
  const tempC = 11 + 14 * Math.sin(phase);
  const springRain = Math.max(0, Math.sin(phase * 2)) * (year < 0.25 ? 0.5 : 0);
  const autumnRain =
    year >= 0.5 && year < 0.68 ? 0.55 * Math.sin(((year - 0.5) / 0.18) * Math.PI) : 0;
  const snow = year >= 0.7 ? 0.85 * Math.sin(((year - 0.7) / 0.3) * Math.PI) : 0;
  const rate = snow > 0 ? snow : Math.max(springRain, autumnRain);
  return {
    precipKind: snow > 0 ? 'snow' : rate > 0 ? 'rain' : 'none',
    precipRate: rate,
    windS_mps: 3 + 4 * Math.max(0, -Math.sin(phase)),
    windU_mps: 1.5,
    cloudCover: 0.25 + 0.6 * rate,
    visibilityM: 24_000 - 16_000 * rate,
    stormCellDistM: 80_000,
    seasonPhase: year,
    tempC,
    airDensity: 1.2,
  };
}

export interface SeasonPreviewWorkbenchOptions {
  readonly canvas: HTMLCanvasElement;
  readonly statsEl?: HTMLElement | null;
  readonly dial?: HTMLInputElement | null;
  readonly dateEl?: HTMLElement | null;
  readonly playBtn?: HTMLButtonElement | null;
  readonly reducedBtn?: HTMLButtonElement | null;
  readonly leaveBtn?: HTMLButtonElement | null;
  readonly quality?: Quality;
  /** The workbench's "today". Default day 40. */
  readonly today?: number;
  readonly autoPlay?: boolean;
}

export interface SeasonPreviewWorkbenchHandle {
  readonly renderer: Renderer;
  readonly preview: SeasonPreview;
  readonly ecology: EcologyPass;
  readonly weather: WeatherPass;
  readonly ready: boolean;
  readonly fatal: string;
  readonly day: number;
  /** Turns the dial to `dayOfYear` and shows it (preparing its keyframes first if needed). */
  setDay(dayOfYear: number): void;
  /** Back to the normal frame for today. */
  leave(): void;
  stepFrames(count: number, dtS?: number): void;
  /** Awaits any in-flight async pipeline compilations across workbench passes (#5253). */
  waitForPendingPipelines(): Promise<void>;
  /** Draws `count` days spread over the year into a grid on `sheet` (a 2D canvas). */
  contactSheet(sheet: HTMLCanvasElement, count?: number, columns?: number): void;
  destroy(): void;
}

export async function mountSeasonPreviewWorkbench(
  opts: SeasonPreviewWorkbenchOptions,
): Promise<SeasonPreviewWorkbenchHandle> {
  const ring = skyPresetById('tuned').spec;
  const rk = computeRingKey(ring);
  const quality: Quality = opts.quality ?? 'low';
  const today = Number.isFinite(opts.today) ? (opts.today as number) : 40;
  const ecology = createEcologyPass() as EcologyPass;
  const weather = createWeatherPass() as WeatherPass;
  const terrainPass = new TerrainPass();
  const view = new FakeView();

  const passes: PassEntry[] = [
    { id: 'sky', module: { default: createSkyPass } },
    { id: 'terrain', module: { default: () => terrainPass } },
    { id: 'atmosphere', module: { default: createAtmospherePass } },
    { id: 'ecology', module: { default: () => ecology, flag: ECOLOGY_FLAG } },
    { id: 'weather', module: { default: () => weather, flag: WEATHER_PRECIP_FLAG } },
  ];

  // The channels wrap the setters before anything is pushed, as the web bridge will.
  const preview = new SeasonPreview({
    daysPerYear: WORKBENCH_DAYS_PER_YEAR,
    channels: [
      ecologySeasonChannel(ecology, workbenchEcologyAt),
      weatherSeasonChannel(weather, workbenchWeatherAt),
    ],
  });
  ecology.setActive(true);
  // The workbench hills stand above the 140 m line where pollen motes stop; say it is a meadow.
  ecology.setDebugOverride({ altitudeM: 20 });
  // The normal frame: today's state, pushed the way the bridges push it.
  ecology.setEcologyState(workbenchEcologyAt(today));
  weather.setWeatherSample(workbenchWeatherAt(today));

  let fatal = '';
  let ready = false;
  let activePasses: readonly RenderPass[] = [];
  const renderer = new Renderer({
    canvas: opts.canvas,
    view,
    flags: new Set([ECOLOGY_FLAG, WEATHER_PRECIP_FLAG]),
    passes,
    quality,
    readable: true,
    onPasses: (installed) => {
      activePasses = installed;
    },
    onFatal: (reason) => {
      fatal = reason;
    },
  });
  renderer.setRing(ring);

  const camera = { ts0: 0, s: 32, u: 0, h: 12, yaw: 0.25, pitch: -0.05, fovRad: 1.1 };
  try {
    camera.h = syntheticHeightAt(ring, 0, camera.s, camera.u, 1) + 3;
    await renderer.start();
    // Tiles go in after the device exists: before that `preloadTile` refuses them.
    for (const level of [4, 3, 2, 1, 0]) {
      for (let ts = -1; ts <= 1; ts++) {
        const wTs = wrapTs(ts, level, ring.circumferenceM);
        for (let tu = -1; tu <= 1; tu++) {
          const key: TileKey = { level, ts: wTs, tu };
          terrainPass.preloadTile(generateSyntheticTile(ring, rk, key));
        }
      }
    }
    ready = true;
  } catch (err) {
    fatal = err instanceof Error ? err.message : String(err);
  }

  const count = seasonKeyframeCountForQuality(quality);
  const bracket = { dayA: 0, dayB: 0, mix: 0 };
  const viewScratch = emptyViewState();
  let simTimeS = 0;
  let day = today;
  let wanted: number | null = null;
  let playing = false;
  let reduced = false;
  let disposed = false;
  let rafId: number | null = null;

  const showWanted = (): void => {
    if (wanted === null) return;
    bracketSeasonDayInto(wanted, count, WORKBENCH_DAYS_PER_YEAR, bracket);
    preview.prepare(bracket.dayA);
    preview.prepare(bracket.dayB);
    // Keyframes one step ahead, so a turning dial does not wait.
    preview.prepare(bracket.dayB + WORKBENCH_DAYS_PER_YEAR / count);
    preview.pump();
    if (preview.show(bracket.dayA, bracket.dayB, bracket.mix)) day = wanted;
  };

  const stepFrames = (n: number, dtS = 1 / 60): void => {
    for (let i = 0; i < n; i++) {
      if (playing && !reduced && wanted !== null) {
        // A gentle fixed speed: the year in 36 seconds.
        wanted = (wanted + (WORKBENCH_DAYS_PER_YEAR / 36) * dtS) % WORKBENCH_DAYS_PER_YEAR;
      }
      showWanted();
      simTimeS += dtS;
      Object.assign(viewScratch, camera);
      const a = absS(viewScratch);
      viewScratch.timeS = timeForDayFraction(ring, Number.isFinite(a) ? a : 0, 0.42) + simTimeS;
      view.set(viewScratch, true);
      if (ready) renderer.frame();
    }
    updateHud();
  };

  const updateHud = (): void => {
    const shown = preview.active ? day : today;
    if (opts.dateEl) {
      opts.dateEl.textContent = `Day ${Math.round(shown) + 1} of ${WORKBENCH_DAYS_PER_YEAR}, ${workbenchSeasonName(shown)}${preview.active ? '' : ' (today)'}`;
    }
    if (opts.dial && document.activeElement !== opts.dial) opts.dial.value = String(shown);
    if (opts.statsEl) {
      const s = preview.stats;
      opts.statsEl.textContent =
        `season preview · ${quality} · ${count} keyframes · ${preview.active ? 'previewing' : 'normal'}\n` +
        `held ${s.held} · pending ${s.pending} · made ${s.prepared}\n` +
        `keyframe ${s.maxPrepareMs.toFixed(2)} ms worst (budget ${SEASON_PREPARE_BUDGET_MS}) · slice ${s.maxSliceMs.toFixed(2)} ms worst\n` +
        `ecology ${ecology.lastActive ? 'on' : 'off'} · motes ${ecology.lastInstanceCount}`;
    }
  };

  const setDay = (d: number): void => {
    wanted = ((d % WORKBENCH_DAYS_PER_YEAR) + WORKBENCH_DAYS_PER_YEAR) % WORKBENCH_DAYS_PER_YEAR;
  };
  const leave = (): void => {
    wanted = null;
    playing = false;
    preview.leave();
    day = today;
    if (opts.playBtn) opts.playBtn.textContent = 'Play the year';
  };

  const cleanups: Array<() => void> = [];
  const bind = (el: HTMLElement | null | undefined, type: string, fn: () => void): void => {
    if (!el) return;
    el.addEventListener(type, fn);
    cleanups.push(() => el.removeEventListener(type, fn));
  };
  if (opts.dial) {
    const dial = opts.dial;
    dial.min = '0';
    dial.max = String(WORKBENCH_DAYS_PER_YEAR - 1);
    dial.step = '1';
    dial.value = String(today);
    bind(dial, 'input', () => setDay(Number(dial.value)));
  }
  bind(opts.playBtn, 'click', () => {
    if (reduced) return;
    playing = !playing;
    if (playing && wanted === null) setDay(day);
    if (opts.playBtn) opts.playBtn.textContent = playing ? 'Pause' : 'Play the year';
  });
  bind(opts.reducedBtn, 'click', () => {
    reduced = !reduced;
    preview.setReducedMotion(reduced);
    if (reduced) playing = false;
    if (opts.reducedBtn) opts.reducedBtn.textContent = `Reduced motion: ${reduced ? 'on' : 'off'}`;
    if (opts.playBtn) {
      opts.playBtn.disabled = reduced;
      opts.playBtn.textContent = 'Play the year';
    }
  });
  bind(opts.leaveBtn, 'click', leave);

  if (opts.autoPlay !== false && typeof requestAnimationFrame === 'function') {
    const tick = (): void => {
      if (disposed) return;
      stepFrames(1, 1 / 60);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  return {
    renderer,
    preview,
    ecology,
    weather,
    get ready() {
      return ready;
    },
    get fatal() {
      return fatal;
    },
    get day() {
      return day;
    },
    setDay,
    leave,
    stepFrames,
    async waitForPendingPipelines(): Promise<void> {
      const pending: Array<Promise<void>> = [];
      for (const pass of activePasses) {
        const waiter = (pass as { waitForPendingPipelines?: () => Promise<void> })
          .waitForPendingPipelines;
        if (typeof waiter === 'function') pending.push(waiter.call(pass));
      }
      await Promise.all(pending);
    },
    contactSheet(sheet: HTMLCanvasElement, n = 12, columns = 4): void {
      const cw = Math.max(1, Math.round(opts.canvas.width / 2));
      const ch = Math.max(1, Math.round(opts.canvas.height / 2));
      const rows = Math.ceil(n / columns);
      sheet.width = cw * columns;
      sheet.height = ch * rows;
      const g = sheet.getContext('2d');
      if (!g) return;
      for (let i = 0; i < n; i++) {
        const d = seasonKeyframeDay(i, n, WORKBENCH_DAYS_PER_YEAR);
        setDay(d);
        // A few frames so every keyframe is ready and the picture has settled.
        stepFrames(6, 1 / 60);
        const x = (i % columns) * cw;
        const y = Math.floor(i / columns) * ch;
        g.drawImage(opts.canvas, x, y, cw, ch);
        g.font = '600 15px system-ui, sans-serif';
        g.fillStyle = 'rgb(0 0 0 / 0.55)';
        g.fillRect(x, y, 190, 26);
        g.fillStyle = '#fff';
        g.fillText(`Day ${Math.round(d) + 1} · ${workbenchSeasonName(d)}`, x + 8, y + 18);
      }
    },
    destroy(): void {
      if (disposed) return;
      disposed = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      for (const off of cleanups) off();
      preview.destroy();
      renderer.destroy();
    },
  };
}

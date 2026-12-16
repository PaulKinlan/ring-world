import type { AmbientMusicController, AudioDirector } from '@arcward/audio';
import { AUDIO_A11Y_CHANGE_EVENT, AUDIO_A11Y_SETTINGS_EVENT } from '../../audio/a11y-bridge.ts';
import {
  AUDIO_DIRECTOR_THUNDER_COOLDOWN_MS,
  clamp01,
  extractStormWeatherSample,
  weatherDetailToStormIntensity,
  windSpeedToIntensity,
} from '../types.ts';
import { type EngineInputs, safeCall } from './context.ts';
import type { DirectorEngines } from './engine-registry.ts';
import type { DirectorSessionState } from './session-state.ts';

/** Matches `WEATHER_HUD_EVENT` in `apps/web/src/weather/boot.ts` (avoiding cross-feature import). */
const WEATHER_EVENT_NAME = 'arcward:weather';

/** Matches `WEATHER_COUPLED_EVENT` in `apps/web/src/weather-coupled/boot.ts`. */
const WEATHER_COUPLED_EVENT_NAME = 'arcward:weather-coupled';

/** Matches `WEATHER_FLASH_EVENT` in `apps/web/src/weather/boot.ts`. */
const WEATHER_FLASH_EVENT_NAME = 'arcward:weather-flash';

/** Matches `UNDERGROUND_CAVE_ACOUSTICS_EVENT` in `apps/web/src/flags/underground-caves.ts`. */
const CAVE_ACOUSTICS_EVENT_NAME = 'arcward:underground-cave-acoustics';

/** Matches `CAVES_HUD_EVENT` in `@arcward/ui` / `apps/web/src/caves-lighting/boot.ts`. */
const CAVES_HUD_EVENT_NAME = 'arcward:caves-hud';

interface WeatherCaveEventsDeps {
  readonly win: (Window & Record<string, unknown>) | null;
  readonly doc: Document | null;
  readonly inputs: EngineInputs;
  readonly session: DirectorSessionState;
  readonly director: AudioDirector;
  readonly music: AmbientMusicController;
  readonly engines: DirectorEngines;
  readonly allEngines: readonly { sync(): void }[];
  readonly nowMs: () => number;
  readonly emitStatus: () => void;
}

/** Wires weather, lightning-flash, reduced-motion, and cave-acoustics event listeners. */
export function attachWeatherCaveEvents(deps: WeatherCaveEventsDeps): { detach(): void } {
  const { win, doc, inputs, session, director, music, engines, allEngines, nowMs, emitStatus } =
    deps;

  let lastHandledWeatherEv: Event | null = null;
  let lastHandledFlashEv: Event | null = null;
  let lastHandledCaveAcousticsEv: Event | null = null;
  let lastHandledCavesHudEv: Event | null = null;

  const syncCaveEnclosure = (): void => {
    const nextEnc = Math.max(inputs.caveEnclosure, inputs.shelterEnclosure);
    if (Math.abs(nextEnc - inputs.enclosure) >= 0.005) {
      inputs.enclosure = nextEnc;
      music.setParams({ enclosure: inputs.enclosure });
      engines.storm.sync();
    }
  };

  const syncCaveReactiveEngines = (): void => {
    engines.caveDrip.sync();
    engines.auroraChoir.sync();
    engines.tidalEstuary.sync();
    engines.redwoodCanopy.sync();
    engines.obsidianSteppe.sync();
    engines.coralLagoon.sync();
    engines.salarSaltflats.sync();
  };

  const maybeTriggerFloodDrip = (prevFlooded: boolean): void => {
    if (
      !prevFlooded &&
      inputs.caveFlooded &&
      engines.caveDrip.handle &&
      !director.getMixState().muted
    ) {
      try {
        engines.caveDrip.handle.triggerCaveDrip(inputs.reducedMotion ? 0.5 : 0.85, 0, 0.9);
      } catch {
        // Isolate drip port errors.
      }
    }
  };

  const onWeather = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledWeatherEv) return;
    lastHandledWeatherEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;

    const snap = extractStormWeatherSample(detail, engines.storm.getSpecAirDensity());
    let changed = false;
    const nextWind = windSpeedToIntensity(snap.windSpeedMps);
    if (snap.windSpeedMps > 0 || typeof detail.windSpeedMps === 'number') {
      if (Math.abs(nextWind - inputs.windIntensity) >= 0.005) {
        inputs.windIntensity = nextWind;
        changed = true;
      }
    }
    if (typeof detail.severity === 'string') {
      const nextDuck =
        detail.severity === 'warning' || detail.severity === 'storm'
          ? 0.35
          : detail.severity === 'watch' || detail.severity === 'gale'
            ? 0.2
            : 0;
      if (nextDuck !== session.stormDuck) {
        session.stormDuck = nextDuck;
        changed = true;
      }
    } else if (snap.stormCellDistM < 8_000 && snap.intensity >= 0.35) {
      const nextDuck = snap.stormCellDistM < 4_000 ? 0.35 : 0.2;
      if (nextDuck !== session.stormDuck) {
        session.stormDuck = nextDuck;
        changed = true;
      }
    } else if (snap.intensity <= 0.01 && session.stormDuck !== 0) {
      session.stormDuck = 0;
      changed = true;
    }

    const nextStorm = weatherDetailToStormIntensity(detail) ?? snap.intensity;
    if (Math.abs(nextStorm - inputs.stormIntensity) >= 0.005) {
      inputs.stormIntensity = nextStorm;
      changed = true;
    }

    const stormChanged =
      snap.precipitation !== inputs.stormPrecipitation ||
      Math.abs(snap.intensity - inputs.stormPrecipIntensity) >= 0.005 ||
      Math.abs(snap.windSpeedMps - inputs.stormWindMps) >= 0.1 ||
      Math.abs(snap.stormCellDistM - inputs.stormCellDistM) >= 50 ||
      Math.abs(snap.airDensity - inputs.stormAirDensity) >= 0.005;
    if (stormChanged) {
      inputs.stormPrecipitation = snap.precipitation;
      inputs.stormPrecipIntensity = snap.intensity;
      inputs.stormWindMps = snap.windSpeedMps;
      inputs.stormCellDistM = snap.stormCellDistM;
      inputs.stormAirDensity = snap.airDensity;
      engines.storm.sync();
    }

    // Coupled storm cells (< 8 km) trigger periodic distance-delayed rolling thunder when active.
    if (
      engines.storm.handle &&
      !director.getMixState().muted &&
      snap.airDensity > 0.01 &&
      snap.stormCellDistM < 8_000 &&
      snap.intensity >= 0.35
    ) {
      const now = nowMs();
      const cooldownMs = inputs.reducedMotion
        ? AUDIO_DIRECTOR_THUNDER_COOLDOWN_MS * 2
        : AUDIO_DIRECTOR_THUNDER_COOLDOWN_MS;
      if (now < session.lastAutoThunderMs || now - session.lastAutoThunderMs >= cooldownMs) {
        session.lastAutoThunderMs = now;
        const relAz = snap.stormAzRad !== null ? snap.stormAzRad - inputs.listenerYawRad : 0;
        const thunderStrength = clamp01(
          (0.45 + 0.55 * snap.intensity) * (inputs.reducedMotion ? 0.55 : 1),
        );
        try {
          engines.storm.handle.triggerThunder(snap.stormCellDistM, relAz, thunderStrength);
        } catch {
          // Isolate thunder port errors.
        }
      }
    }

    if (changed) {
      music.setParams({ windIntensity: inputs.windIntensity, duck: session.stormDuck });
      engines.habitat.sync();
      engines.biome.sync();
      engines.water.sync();
      engines.volcanic.sync();
      engines.glacier.sync();
      engines.desert.sync();
      engines.shelter.sync();
      engines.buildersGate.sync();
      engines.maglev.sync();
      engines.soaringWind.sync();
      engines.tidalEstuary.sync();
      engines.redwoodCanopy.sync();
      engines.obsidianSteppe.sync();
      engines.coralLagoon.sync();
      engines.salarSaltflats.sync();
    }
  };

  const onWeatherFlash = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledFlashEv) return;
    lastHandledFlashEv = ev;
    if (
      director.getMixState().muted ||
      engines.storm.getSpecAirDensity() <= 0.01 ||
      inputs.stormAirDensity <= 0.01
    ) {
      return;
    }
    if (!engines.storm.handle) {
      if (inputs.unlocked) engines.storm.ensureStarted(true);
      return;
    }
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const distanceM =
      typeof detail.distanceM === 'number' && Number.isFinite(detail.distanceM)
        ? Math.max(0, detail.distanceM)
        : inputs.stormCellDistM;
    const azimuthRad =
      typeof detail.azimuthRad === 'number' && Number.isFinite(detail.azimuthRad)
        ? detail.azimuthRad
        : typeof detail.pan === 'number' && Number.isFinite(detail.pan)
          ? Math.asin(Math.max(-1, Math.min(1, detail.pan)))
          : 0;
    const rawIntensity =
      typeof detail.intensity === 'number' && Number.isFinite(detail.intensity)
        ? clamp01(detail.intensity)
        : 0.85;
    const intensity = clamp01(rawIntensity * (inputs.reducedMotion ? 0.55 : 1));
    session.lastAutoThunderMs = nowMs();
    try {
      engines.storm.handle.triggerThunder(distanceM, azimuthRad, intensity);
    } catch {
      // Isolate thunder port errors.
    }
  };

  const onA11yReducedMotion = (ev: Event): void => {
    if (inputs.disposed) return;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (
      typeof detail.reducedMotion === 'boolean' &&
      detail.reducedMotion !== inputs.reducedMotion
    ) {
      inputs.reducedMotion = detail.reducedMotion;
      for (const engine of allEngines) engine.sync();
      emitStatus();
    }
  };

  const reducedMotionMql = (() => {
    try {
      return win?.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null;
    } catch {
      return null;
    }
  })();
  const onReducedMotionMedia = (ev: MediaQueryListEvent): void => {
    if (inputs.disposed) return;
    const next = Boolean(ev?.matches);
    if (next !== inputs.reducedMotion) {
      inputs.reducedMotion = next;
      for (const engine of allEngines) engine.sync();
      emitStatus();
    }
  };
  try {
    reducedMotionMql?.addEventListener?.('change', onReducedMotionMedia);
  } catch {
    // Ignore unsupported MediaQueryList event listener APIs.
  }

  const onCaveAcoustics = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledCaveAcousticsEv) return;
    lastHandledCaveAcousticsEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    session.hasUndergroundCaveAcoustics = true;
    const prevFlooded = inputs.caveFlooded;
    if (typeof detail.enclosure === 'number' && Number.isFinite(detail.enclosure)) {
      inputs.caveEnclosure = clamp01(detail.enclosure);
      syncCaveEnclosure();
    }
    if (typeof detail.depthBelowM === 'number' && Number.isFinite(detail.depthBelowM)) {
      inputs.caveDepthM = Math.max(0, Math.min(300, detail.depthBelowM));
    }
    if (typeof detail.dripActivity === 'number' && Number.isFinite(detail.dripActivity)) {
      inputs.caveWetness = clamp01(detail.dripActivity);
    }
    if (typeof detail.caveTheme === 'string' && detail.caveTheme.length > 0) {
      inputs.caveThemeOverride = detail.caveTheme;
    }
    if (typeof detail.caveKind === 'string' && detail.caveKind.length > 0) {
      inputs.caveKindOverride = detail.caveKind;
    }
    if (typeof detail.flooded === 'boolean') {
      inputs.caveFlooded = detail.flooded;
    }
    syncCaveReactiveEngines();
    maybeTriggerFloodDrip(prevFlooded);
    emitStatus();
  };

  const onCavesHud = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledCavesHudEv) return;
    lastHandledCavesHudEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (detail.active === false) {
      if (!session.hasUndergroundCaveAcoustics) {
        inputs.caveEnclosure = 0;
        inputs.caveDepthM = 0;
        inputs.caveFlooded = false;
        syncCaveEnclosure();
        syncCaveReactiveEngines();
        emitStatus();
      }
      return;
    }
    const prevFlooded = inputs.caveFlooded;
    if (typeof detail.enclosure === 'number' && Number.isFinite(detail.enclosure)) {
      inputs.caveEnclosure = clamp01(detail.enclosure);
      syncCaveEnclosure();
    }
    if (typeof detail.depthBelowM === 'number' && Number.isFinite(detail.depthBelowM)) {
      inputs.caveDepthM = Math.max(0, Math.min(300, detail.depthBelowM));
    }
    if (typeof detail.flooded === 'boolean') {
      inputs.caveFlooded = detail.flooded;
    }
    if (
      !session.hasUndergroundCaveAcoustics &&
      typeof detail.waterDepthM === 'number' &&
      Number.isFinite(detail.waterDepthM)
    ) {
      inputs.caveWetness = clamp01(0.35 + detail.waterDepthM * 0.25);
    }
    syncCaveReactiveEngines();
    maybeTriggerFloodDrip(prevFlooded);
    emitStatus();
  };

  const attachTarget = (target: Pick<EventTarget, 'addEventListener'> | null | undefined): void => {
    target?.addEventListener?.(WEATHER_EVENT_NAME, onWeather);
    target?.addEventListener?.(WEATHER_COUPLED_EVENT_NAME, onWeather);
    target?.addEventListener?.(WEATHER_FLASH_EVENT_NAME, onWeatherFlash);
    target?.addEventListener?.(CAVE_ACOUSTICS_EVENT_NAME, onCaveAcoustics, { passive: true });
    target?.addEventListener?.(CAVES_HUD_EVENT_NAME, onCavesHud, { passive: true });
  };
  const detachTarget = (
    target: Pick<EventTarget, 'removeEventListener'> | null | undefined,
  ): void => {
    safeCall(() => target?.removeEventListener?.(WEATHER_EVENT_NAME, onWeather));
    safeCall(() => target?.removeEventListener?.(WEATHER_COUPLED_EVENT_NAME, onWeather));
    safeCall(() => target?.removeEventListener?.(WEATHER_FLASH_EVENT_NAME, onWeatherFlash));
    safeCall(() => target?.removeEventListener?.(CAVE_ACOUSTICS_EVENT_NAME, onCaveAcoustics));
    safeCall(() => target?.removeEventListener?.(CAVES_HUD_EVENT_NAME, onCavesHud));
  };

  attachTarget(win);
  if ((doc as unknown) !== (win as unknown)) {
    attachTarget(doc);
  }
  doc?.addEventListener?.(AUDIO_A11Y_SETTINGS_EVENT, onA11yReducedMotion);
  doc?.addEventListener?.(AUDIO_A11Y_CHANGE_EVENT, onA11yReducedMotion);

  return {
    detach(): void {
      detachTarget(win);
      if ((doc as unknown) !== (win as unknown)) {
        detachTarget(doc);
      }
      safeCall(() => doc?.removeEventListener?.(AUDIO_A11Y_SETTINGS_EVENT, onA11yReducedMotion));
      safeCall(() => doc?.removeEventListener?.(AUDIO_A11Y_CHANGE_EVENT, onA11yReducedMotion));
      safeCall(() => reducedMotionMql?.removeEventListener?.('change', onReducedMotionMedia));
    },
  };
}

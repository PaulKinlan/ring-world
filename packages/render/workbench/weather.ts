// Interactive workbench for TerminatorWeatherPass (?flags=terminator-weather, #1106, #1480).
import type { Quality } from '@arcward/core';
import { skyPresetById } from '../src/sky/presets.ts';
import { syntheticHeightAt } from '../src/terrain/synthetic.ts';
import type { TerminatorWeatherVisualOverride } from '../src/weather-terminator/config.ts';
import { TERMINATOR_WEATHER_FLAG } from '../src/weather-terminator/config.ts';
import createTerminatorWeatherPass, {
  type TerminatorWeatherPass,
} from '../src/weather-terminator/pass.ts';
import { startWorkbenchHost } from './_shared.ts';

const phaseSel = document.getElementById('sel-phase') as HTMLSelectElement;
const strengthSel = document.getElementById('sel-strength') as HTMLSelectElement;
const maskSel = document.getElementById('sel-mask') as HTMLSelectElement;
const timeSel = document.getElementById('sel-time') as HTMLSelectElement;
const qualityBtn = document.getElementById('btn-quality') as HTMLButtonElement;
const playBtn = document.getElementById('btn-play') as HTMLButtonElement;

// Great ring uses rotating shadow squares (`light.kind === 'squares'`) driving terminator phase.
const ring = skyPresetById('great').spec;
const weatherPass = createTerminatorWeatherPass() as TerminatorWeatherPass;

let quality: Quality =
  new URLSearchParams(location.search).get('quality') === 'high' ? 'high' : 'low';
let playing = new URLSearchParams(location.search).get('play') !== '0';

function applyOverride(): void {
  const phase = phaseSel.value;
  if (phase === 'live') {
    weatherPass.setDebugOverride(null);
    return;
  }
  const strength = strengthSel.value;
  const presets: Record<string, Omit<TerminatorWeatherVisualOverride, 'phase'>> = {
    balanced: {
      mistDensity: 0.38,
      mistHeightM: 320,
      dewGlint: 0.55,
      gustLevel: 0.45,
      penumbra: 0.72,
    },
    heavy: { mistDensity: 0.78, mistHeightM: 380, dewGlint: 0.9, gustLevel: 0.25, penumbra: 0.9 },
    gale: { mistDensity: 0.22, mistHeightM: 280, dewGlint: 0.3, gustLevel: 0.95, penumbra: 0.65 },
  };
  const cfg = presets[strength] ?? presets.balanced;
  if (phase === 'noon') {
    weatherPass.setDebugOverride({
      phase: 'none',
      mistDensity: 0,
      dewGlint: 0,
      gustLevel: 0,
      penumbra: 0,
    });
    return;
  }
  weatherPass.setDebugOverride({
    phase: phase === 'dusk' ? 'dusk' : 'dawn',
    ...cfg,
  });
}

const groundH = syntheticHeightAt(ring, 0, 80, 0, 1);

const host = await startWorkbenchHost({
  id: 'weather-terminator',
  ring,
  initialCamera: {
    s: 40,
    u: -10,
    h: groundH + 14,
    yaw: 0.35,
    pitch: -0.06,
    fovRad: 1.1,
  },
  initialTimeFrac: 0.26,
  flags: [TERMINATOR_WEATHER_FLAG],
  extraPasses: [
    {
      id: 'weather-terminator',
      module: { default: () => weatherPass, flag: TERMINATOR_WEATHER_FLAG },
    },
  ],
  formatExtraStats: () =>
    `phase=${phaseSel.value} · drawn=${String(weatherPass.lastDrawn)} · coalesced=${String(weatherPass.lastCoalesced)}`,
});

applyOverride();
qualityBtn.textContent = `Quality: ${quality}`;
playBtn.textContent = playing ? 'Animating' : 'Paused';

phaseSel.addEventListener('change', applyOverride);
strengthSel.addEventListener('change', applyOverride);
maskSel.addEventListener('change', () => {
  weatherPass.setRepairedMask(Number(maskSel.value) || 0);
});
timeSel.addEventListener('change', () => {
  host.handle.setTimeFrac(Number(timeSel.value));
});
qualityBtn.addEventListener('click', () => {
  quality = quality === 'low' ? 'high' : 'low';
  qualityBtn.textContent = `Quality: ${quality}`;
  host.handle.setQuality(quality);
});
playBtn.addEventListener('click', () => {
  playing = !playing;
  playBtn.textContent = playing ? 'Animating' : 'Paused';
  host.handle.setPlaying(playing);
});

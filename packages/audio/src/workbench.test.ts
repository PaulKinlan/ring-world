import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHIME_MATERIALS, CHIME_SCALES } from './chimes/params.ts';
import { ECHO_CADENCES, ECHO_TIMBRES } from './echo-stones/types.ts';
import { emptySurvivalAudioParams, SURVIVAL_CUE_KINDS, startSurvivalAudio } from './index.ts';

const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(SRC_DIR, '..');
const HTML = readFileSync(resolve(ROOT, 'workbench/index.html'), 'utf8');
const MAIN = readFileSync(resolve(ROOT, 'workbench/main.ts'), 'utf8');

const NON_ENGINE_DIRS = new Set(['worklet', '__tests__', 'testing']);

const ENGINE_WORKBENCH_SYMBOLS: Readonly<Record<string, string>> = {
  ambience: 'startAmbienceAudio',
  building: 'startBuildingAudio',
  chimes: 'startChimeAudio',
  craft: 'createCraftAudioController',
  'echo-stones': 'createEchoStonePlayer',
  fauna: 'createFaunaAudioController',
  footsteps: 'startFootstepAudio',
  soundscape: 'startSoundscapeAudio',
  stings: 'createStingPlayer',
  survival: 'startSurvivalAudio',
  'system-space': 'createSystemSpaceAudioController',
  transit: 'startTransitAudio',
  weather: 'startWeatherAudio',
};

function extractIds(source: string): Set<string> {
  const out = new Set<string>();
  const re = /\bid="([^"]+)"/g;
  for (let m = re.exec(source); m !== null; m = re.exec(source)) {
    if (m[1]) out.add(m[1]);
  }
  return out;
}

describe('audio workbench M1–M6 & 13-engine completeness (#1844)', () => {
  it('wires all 13 audio subsystem engines plus base wind into workbench/main.ts with zero innerHTML', () => {
    const engineDirs = readdirSync(SRC_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !NON_ENGINE_DIRS.has(d.name))
      .map((d) => d.name)
      .sort();

    expect(engineDirs).toEqual(Object.keys(ENGINE_WORKBENCH_SYMBOLS).sort());
    expect(MAIN).toContain('startAudio');
    expect(MAIN).not.toContain('innerHTML');
    expect(HTML).toContain('src="./main.ts"');

    for (const dir of engineDirs) {
      const symbol = ENGINE_WORKBENCH_SYMBOLS[dir];
      expect(symbol, `missing expected entry symbol for engine "${dir}"`).toBeDefined();
      expect(MAIN).toContain(symbol);
    }
  });

  it('contains all M1–M6 workbench fieldsets including M5-A Survival, Chimes, Craft, and Echo-Stones', () => {
    const requiredLegends = [
      'Ambience bed parameters',
      'Macro soundscape parameters',
      'M2 Footsteps',
      'M2 UI',
      'M3 Wildlife Fauna',
      'M4 Modular Building',
      'M4-A Transit',
      'M5-A Survival',
      'M6 System-Space',
    ];
    for (const legend of requiredLegends) {
      expect(HTML).toContain(legend);
    }
    for (const scale of CHIME_SCALES) {
      expect(HTML).toContain(`<option value="${scale}"`);
    }
    for (const mat of CHIME_MATERIALS) {
      expect(HTML).toContain(`<option value="${mat}"`);
    }
    for (const timbre of ECHO_TIMBRES) {
      expect(HTML).toContain(`<option value="${timbre}"`);
    }
    for (const cadence of ECHO_CADENCES) {
      expect(HTML).toContain(`<option value="${cadence}"`);
    }
  });

  it('matches every DOM element id queried by workbench/main.ts cleanly without duplicates', () => {
    const htmlIds = new Set<string>();
    for (const m of HTML.matchAll(/\sid="([a-z0-9-]+)"/g)) {
      const id = m[1];
      if (!id) continue;
      expect(htmlIds.has(id), `duplicate DOM id "${id}" in audio/workbench/index.html`).toBe(false);
      htmlIds.add(id);
    }
    const allIds = extractIds(HTML);
    const refs = new Set<string>();
    const refRe = /\$\s*<[^>]+>\s*\(\s*'([^']+)'\s*\)/g;
    for (let m = refRe.exec(MAIN); m !== null; m = refRe.exec(MAIN)) {
      if (m[1]) refs.add(m[1]);
    }
    expect(refs.size).toBeGreaterThanOrEqual(45);
    for (const id of refs) {
      expect(allIds.has(id), `missing id="${id}" in workbench/index.html`).toBe(true);
    }
  });

  it('exposes controls and cue triggers for every SurvivalAudioParams field and SurvivalCueKind', () => {
    const survivalControlIds = [
      'srv-active',
      'srv-pressurized',
      'srv-shelter',
      'srv-shelter-out',
      'srv-warmth',
      'srv-warmth-out',
      'srv-exertion',
      'srv-exertion-out',
      'srv-oxygen',
      'srv-oxygen-out',
      'srv-visor',
      'srv-pressurize',
      'srv-depressurize',
      'srv-warmth-cue',
      'srv-recover',
      'srv-hypo',
      'srv-cold-vac',
      'srv-warm-shelter',
    ];
    const htmlIds = extractIds(HTML);
    for (const id of survivalControlIds) {
      expect(htmlIds.has(id), `missing survival control id="${id}"`).toBe(true);
    }
    for (const cueKind of SURVIVAL_CUE_KINDS) {
      expect(MAIN).toContain(`'${cueKind}'`);
    }
  });

  it('starts dormant startSurvivalAudio cleanly with zero worklet creation until activated', async () => {
    let workletCreated = 0;
    const fakeCtx = {
      audioWorklet: {
        addModule: async () => {
          workletCreated++;
        },
      },
      createGain: () => ({
        gain: { value: 1 },
        connect() {},
        disconnect() {},
      }),
      destination: {},
    } as unknown as BaseAudioContext;

    const handle = startSurvivalAudio(fakeCtx, {
      active: false,
      initialParams: emptySurvivalAudioParams(),
    });
    await handle.ready;
    expect(handle.active).toBe(false);
    expect(workletCreated).toBe(0);
    handle.stop();
  });

  it('includes a11y/reduced-motion/forced-colors CSS, AudioContext guards, and pagehide/pageshow lifecycle without innerHTML', () => {
    expect(HTML).toContain('<meta name="viewport"');
    expect(HTML).toContain('aria-live="polite"');
    expect(HTML).toContain(':focus-visible');
    expect(HTML).toContain('@media (prefers-reduced-motion: reduce)');
    expect(HTML).toContain('@media (forced-colors: active)');

    expect(MAIN).toContain("typeof AudioContext !== 'function'");
    expect(MAIN).toContain('createWorkbenchAudioContext');
    expect(MAIN).toContain("addEventListener(\n    'pagehide'");
    expect(MAIN).toContain("addEventListener('pageshow'");
    expect(MAIN).toContain('ev.persisted');

    for (const source of [HTML, MAIN]) {
      expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
    }
  });
});

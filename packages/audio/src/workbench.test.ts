import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { emptySurvivalAudioParams, SURVIVAL_CUE_KINDS, startSurvivalAudio } from './index.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HTML = readFileSync(resolve(ROOT, 'workbench/index.html'), 'utf8');
const MAIN = readFileSync(resolve(ROOT, 'workbench/main.ts'), 'utf8');

function extractIds(source: string): Set<string> {
  const out = new Set<string>();
  const re = /\bid="([^"]+)"/g;
  for (let m = re.exec(source); m !== null; m = re.exec(source)) {
    if (m[1]) out.add(m[1]);
  }
  return out;
}

describe('audio workbench M1–M6 completeness (#1844)', () => {
  it('contains all M1–M6 workbench fieldsets including M5-A Survival', () => {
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
  });

  it('matches every DOM element id queried by workbench/main.ts cleanly', () => {
    const htmlIds = extractIds(HTML);
    const refs = new Set<string>();
    const refRe = /\$\s*<[^>]+>\s*\(\s*'([^']+)'\s*\)/g;
    for (let m = refRe.exec(MAIN); m !== null; m = refRe.exec(MAIN)) {
      if (m[1]) refs.add(m[1]);
    }
    expect(refs.size).toBeGreaterThanOrEqual(45);
    for (const id of refs) {
      expect(htmlIds.has(id), `missing id="${id}" in workbench/index.html`).toBe(true);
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
});

// Structural parity, LOC bound, acyclic DAG, and zero performance.now() tests for sound-mixer/model.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as modelExports from './model.ts';

const here = dirname(fileURLToPath(import.meta.url));
const modelSubdir = join(here, 'model');

const EXPECTED_RUNTIME_EXPORTS = [
  'A11Y_SETTINGS_CHANGE_EVENT_NAME',
  'A11Y_SETTINGS_EVENT_NAME',
  'AUDIO_DIRECTOR_GLOBAL_KEY',
  'AUDIO_DIRECTOR_STATUS_EVENT_NAME',
  'DEFAULT_SOUND_MIXER_STATE',
  'MAX_SOUND_MIXER_STORAGE_BYTES',
  'SOUND_MIXER_CHANNELS',
  'SOUND_MIXER_EVENT',
  'SOUND_MIXER_PRESETS',
  'SOUND_MIXER_STORAGE_KEY',
  'applyMixerToDirector',
  'applySoundMixerPreset',
  'classifyAcousticEnvironment',
  'classifySoundMixerHabitatStatus',
  'detectSoundMixerPreset',
  'extractDirectorTelemetry',
  'formatSoundMixerSnapshotText',
  'getSoundMixerPreset',
  'hasCuratedSoundscapeProfile',
  'isSoundMixerCleanViewActive',
  'isSoundMixerModalOpen',
  'loadSoundMixerState',
  'normalizeSoundMixerState',
  'resolveSoundMixerBandPairs',
  'resolveSoundMixerGeneratorSoundscape',
  'saveSoundMixerState',
  'shouldCloseSoundMixerOnEscape',
  'shouldToggleSoundMixer',
  'wrapSoundMixerAbsS',
] as const;

function collectSubmoduleFiles(): string[] {
  return readdirSync(modelSubdir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .sort()
    .map((f) => join(modelSubdir, f));
}

function localImports(filePath: string): string[] {
  const src = readFileSync(filePath, 'utf8');
  const out: string[] = [];
  for (const m of src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
    const spec = m[1];
    if (!spec) continue;
    const resolved = resolve(dirname(filePath), spec);
    if (resolved === resolve(here, 'model.ts') || resolved.startsWith(`${modelSubdir}/`)) {
      out.push(resolved);
    }
  }
  return out;
}

describe('sound-mixer/model modular barrel parity and structure', () => {
  it('preserves all 29 exported runtime symbols', () => {
    const entries = new Map<string, unknown>(Object.entries(modelExports));
    expect([...entries.keys()].sort()).toEqual([...EXPECTED_RUNTIME_EXPORTS]);
    for (const name of EXPECTED_RUNTIME_EXPORTS) {
      expect(entries.get(name), name).toBeDefined();
    }
  });

  it('keeps model.ts and all submodules <= 600 LOC with an acyclic DAG and zero performance.now()', () => {
    const files = [join(here, 'model.ts'), ...collectSubmoduleFiles()];
    expect(files.length).toBeGreaterThanOrEqual(5);

    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${file} exceeds 600 LOC`).toBeLessThanOrEqual(600);
      expect(src, `${file} must not call performance.now()`).not.toMatch(/\bperformance\.now\b/);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (file: string) => {
      if (visited.has(file)) return;
      expect(visiting.has(file), `cycle detected at ${file}`).toBe(false);
      visiting.add(file);
      for (const dep of localImports(file)) visit(dep);
      visiting.delete(file);
      visited.add(file);
    };
    for (const file of files) visit(file);
  });
});

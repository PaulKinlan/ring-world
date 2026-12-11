import { CLASS_ATMOSPHERE_FLAG as RINGSPEC_CLASS_ATMOSPHERE_FLAG } from '@arcward/ringspec';
import {
  DEFAULT_FOV_DEG,
  DEFAULT_FOV_RAD,
  MAX_FOV_DEG,
  MAX_SPEED_LOG10,
  MIN_FOV_DEG,
  MIN_SPEED_LOG10,
  NOTCHES_PER_DECADE,
} from '@arcward/sim';
import {
  A11Y_SETTINGS_FLAG as UI_A11Y_SETTINGS_FLAG,
  AUDIO_SOUNDSCAPE_CUE_EVENT as UI_AUDIO_SOUNDSCAPE_CUE_EVENT,
  SCENE_LUMINANCE_DATASET_KEY as UI_SCENE_LUMINANCE_DATASET_KEY,
  SCENE_LUMINANCE_EVENT as UI_SCENE_LUMINANCE_EVENT,
} from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIO_SOUNDSCAPE_ACTIVE_ATTR,
  AUDIO_SOUNDSCAPE_STATE_EVENT,
} from '../audio/a11y-bridge.ts';
import { createAudioGestureUnlock } from '../audio/gesture-unlock.ts';
import { SOUNDSCAPE_BOOT_CUE_EVENT } from '../audio/soundscape-boot.ts';
import { ECOLOGY_PORT_FLAG } from '../ecology/render-bridge.ts';
import { A11Y_SETTINGS_FLAG } from '../flags/a11y-settings.ts';
import {
  SOUNDSCAPE_FLAG_ACTIVE_ATTR,
  SOUNDSCAPE_FLAG_STATE_EVENT,
} from '../flags/audio-soundscape.ts';
import { CLASS_ATMOSPHERE_FLAG } from '../flags/class-atmosphere.ts';
import { SHARED_WORLD_SYNC_FLAG } from '../flags/shared-world-sync.ts';
import { SCRIM_LUMINANCE_DATASET_KEY, SCRIM_LUMINANCE_EVENT } from '../flags/ui-adaptive-scrim.ts';
import {
  UI_MAX_SPEED_LOG10,
  UI_MIN_SPEED_LOG10,
  UI_NOTCHES_PER_DECADE,
} from '../flags/ui-onboarding-and-privacy.ts';
import { EXPLORE_DEFAULT_FOV_RAD } from '../integration/explore-api.ts';
import {
  DEFAULT_CAMERA_FOV_DEG,
  MAX_CAMERA_FOV_DEG,
  MIN_CAMERA_FOV_DEG,
} from '../options-drawer/preferences.ts';
import { SHARED_WORLD_SYNC_FLAG as SHARED_WORLD_TYPES_FLAG } from '../shared-world/types.ts';

const FORBIDDEN_EAGER_PACKAGES = new Set([
  '@arcward/audio',
  '@arcward/content',
  '@arcward/detmath',
  '@arcward/light',
  '@arcward/render',
  '@arcward/ringspec',
  '@arcward/sim',
  '@arcward/terrain',
  '@arcward/ui',
  '@arcward/worldgen',
]);

/** Heavy relative feature modules that must stay behind dynamic `import()` in `src/flags/*.ts` (#4765). */
const FORBIDDEN_EAGER_FLAG_REL_IMPORTS = new Set([
  '../audio/a11y-bridge.ts',
  '../audio/soundscape-params.ts',
  '../audio/world-probe.ts',
  '../living-explore/compose.ts',
  '../mobile/quality/apply-tier.ts',
  '../mobile/quality/governor.ts',
  '../mobile/quality/tier.ts',
  '../perf-offer/card.ts',
  '../perf-offer/detector.ts',
  '../perf-offer/offer.ts',
  '../perf-profiler/boot.ts',
  '../perf-profiler/model.ts',
  '../perf-profiler/toggle.ts',
  '../shared-world/types.ts',
  '../ui/onboarding-boot.ts',
  '../underground-caves/acoustics.ts',
]);

/**
 * Extracts static value-import module specifiers (ignoring `import type ...` and comments) from a
 * TypeScript source file so eagerly-globbed `src/flags/*.ts` modules cannot accidentally pull
 * heavy packages onto the cold-boot main thread.
 */
function findStaticValueImports(source: string): string[] {
  // Strip single-line and block comments so JSDoc examples do not trigger false positives.
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const specs: string[] = [];
  const re = /^\s*(?:import|export)\s+(?!type\b)([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;/gm;
  for (const match of stripped.matchAll(re)) {
    const clause = match[1]?.trim() ?? '';
    const spec = match[2] ?? '';
    // Skip named imports where every individual binding is explicitly `type Foo`.
    if (clause.startsWith('{') && clause.endsWith('}')) {
      const bindings = clause
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (bindings.length > 0 && bindings.every((b) => /^type\s+/.test(b))) {
        continue;
      }
    }
    specs.push(spec);
  }
  return specs;
}

describe('cold-boot bundle diet guards', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps inlined cold-boot constants strictly equal to canonical workspace exports', () => {
    expect(A11Y_SETTINGS_FLAG).toBe(UI_A11Y_SETTINGS_FLAG);
    expect(UI_MIN_SPEED_LOG10).toBe(MIN_SPEED_LOG10);
    expect(UI_MAX_SPEED_LOG10).toBe(MAX_SPEED_LOG10);
    expect(UI_NOTCHES_PER_DECADE).toBe(NOTCHES_PER_DECADE);
    expect(EXPLORE_DEFAULT_FOV_RAD).toBe(DEFAULT_FOV_RAD);
    expect(DEFAULT_CAMERA_FOV_DEG).toBe(DEFAULT_FOV_DEG);
    expect(MIN_CAMERA_FOV_DEG).toBe(MIN_FOV_DEG);
    expect(MAX_CAMERA_FOV_DEG).toBe(MAX_FOV_DEG);
    expect(ECOLOGY_PORT_FLAG).toBe('__arcwardEcologyPort');
    expect(SOUNDSCAPE_FLAG_ACTIVE_ATTR).toBe(AUDIO_SOUNDSCAPE_ACTIVE_ATTR);
    expect(SOUNDSCAPE_FLAG_STATE_EVENT).toBe(AUDIO_SOUNDSCAPE_STATE_EVENT);
    expect(SOUNDSCAPE_BOOT_CUE_EVENT).toBe(UI_AUDIO_SOUNDSCAPE_CUE_EVENT);
    expect(SCRIM_LUMINANCE_EVENT).toBe(UI_SCENE_LUMINANCE_EVENT);
    expect(SCRIM_LUMINANCE_DATASET_KEY).toBe(UI_SCENE_LUMINANCE_DATASET_KEY);
    expect(SHARED_WORLD_SYNC_FLAG).toBe(SHARED_WORLD_TYPES_FLAG);
    expect(CLASS_ATMOSPHERE_FLAG).toBe(RINGSPEC_CLASS_ATMOSPHERE_FLAG);
  });

  it('forbids eager static value imports of heavy workspace packages and feature modules in src/flags/*.ts and explore-api.ts', () => {
    const sources: Record<string, string> = {
      ...import.meta.glob<string>(['../flags/*.ts', '!../flags/*.test.ts'], {
        eager: true,
        query: '?raw',
        import: 'default',
      }),
      ...import.meta.glob<string>('../integration/explore-api.ts', {
        eager: true,
        query: '?raw',
        import: 'default',
      }),
    };

    expect(Object.keys(sources).length).toBeGreaterThan(20);
    const violations: string[] = [];
    for (const [file, src] of Object.entries(sources)) {
      for (const spec of findStaticValueImports(src)) {
        if (FORBIDDEN_EAGER_PACKAGES.has(spec)) {
          violations.push(`${file} statically imports ${spec}`);
        } else if (file.includes('/flags/') && FORBIDDEN_EAGER_FLAG_REL_IMPORTS.has(spec)) {
          violations.push(`${file} statically imports heavy feature module ${spec}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('unlocks AudioContext synchronously on first user gesture and closes unclaimed contexts on dispose', () => {
    const listeners = new Map<string, Set<() => void>>();
    const contexts: Array<{ resume: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }> =
      [];
    vi.stubGlobal('window', {
      addEventListener(type: string, fn: () => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn);
      },
    });
    vi.stubGlobal(
      'AudioContext',
      class FakeAudioContext {
        resume = vi.fn(() => Promise.resolve());
        close = vi.fn(() => Promise.resolve());
        constructor() {
          contexts.push(this);
        }
      },
    );

    // Case 1: gesture arrives before lazy boot attaches, then boot claims the unlocked context.
    const g1 = createAudioGestureUnlock('test.gesture.1');
    for (const fn of [...(listeners.get('pointerdown') ?? [])]) fn();
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.resume).toHaveBeenCalledOnce();

    let receivedCtx: AudioContext | null = null;
    g1.onUnlock(() => {
      receivedCtx = g1.takeContext();
    });
    expect(receivedCtx).toBe(contexts[0]);
    expect(g1.takeContext()).toBeNull();
    // Claimed context is owned by the consumer, so g1.dispose() must not close it.
    g1.dispose();
    expect(contexts[0]?.close).not.toHaveBeenCalled();

    // Case 2: gesture arrives, then flag disposes before lazy boot ever claims the context.
    const g2 = createAudioGestureUnlock('test.gesture.2');
    for (const fn of [...(listeners.get('keydown') ?? [])]) fn();
    expect(contexts).toHaveLength(2);
    g2.dispose();
    expect(contexts[1]?.close).toHaveBeenCalledOnce();
  });

  it('declares tree-shaking sideEffects metadata on pure workspace packages and covers every audio worklet (#4765)', () => {
    const manifests = import.meta.glob<string>('../../../../packages/*/package.json', {
      eager: true,
      query: '?raw',
      import: 'default',
    });
    const purePackages = [
      'address',
      'content',
      'detmath',
      'input',
      'light',
      'noise',
      'obs',
      'perfkit',
      'ringspec',
      'rng',
      'sim',
      'transport',
      'worldgen',
    ] as const;

    for (const pkg of purePackages) {
      const raw = manifests[`../../../../packages/${pkg}/package.json`];
      expect(raw, `missing manifest for packages/${pkg}`).toBeDefined();
      const manifest = JSON.parse(raw ?? '{}') as { sideEffects?: unknown };
      expect(manifest.sideEffects, `packages/${pkg}/package.json sideEffects`).toBe(false);
    }

    const audioRaw = manifests['../../../../packages/audio/package.json'];
    expect(audioRaw, 'missing manifest for packages/audio').toBeDefined();
    const audioManifest = JSON.parse(audioRaw ?? '{}') as { sideEffects?: unknown };
    expect(audioManifest.sideEffects).toEqual(['./src/*/worklet.ts', './src/worklet/*.ts']);

    // Verify every non-test file in packages/audio/src calling registerProcessor matches audio sideEffects globs.
    const audioSources = import.meta.glob<string>(
      [
        '../../../../packages/audio/src/**/*.ts',
        '!../../../../packages/audio/src/**/*.d.ts',
        '!../../../../packages/audio/src/**/*.test.ts',
        '!../../../../packages/audio/src/**/*.bench.ts',
        '!../../../../packages/audio/src/**/*.spec.ts',
      ],
      { eager: true, query: '?raw', import: 'default' },
    );
    const prefix = '../../../../packages/audio/';
    const workletGlobRe = /^\.\/src\/(?:[^/]+\/worklet\.ts|worklet\/[^/]+\.ts)$/;
    const uncovered: string[] = [];
    let matchedWorklets = 0;
    for (const [file, source] of Object.entries(audioSources)) {
      if (!/\bregisterProcessor\s*\(/.test(source)) continue;
      const pkgRel = `./${file.slice(prefix.length)}`;
      if (workletGlobRe.test(pkgRel)) matchedWorklets++;
      else uncovered.push(pkgRel);
    }
    expect(matchedWorklets).toBeGreaterThanOrEqual(35);
    expect(uncovered).toEqual([]);
  });

  it('keeps lazy heavy workspace package dynamic imports behind narrow re-export shims (#4765)', () => {
    const webSources = import.meta.glob<string>(
      ['../**/*.ts', '!../**/*.test.ts', '!../**/*.browser.test.ts', '!../**/*.d.ts'],
      { eager: true, query: '?raw', import: 'default' },
    );

    expect(Object.keys(webSources).length).toBeGreaterThan(100);
    const bareNamespaceRe =
      /\bimport\s*\(\s*['"]@arcward\/(?:audio|light|render|sim|ui|worldgen)['"]\s*\)/g;
    const violations: string[] = [];
    for (const [file, source] of Object.entries(webSources)) {
      const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      if (bareNamespaceRe.test(stripped)) {
        violations.push(file);
      }
      bareNamespaceRe.lastIndex = 0;
    }

    expect(violations).toEqual([]);
  });
});

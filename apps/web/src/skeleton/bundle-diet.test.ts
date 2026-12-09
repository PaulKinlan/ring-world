import {
  DEFAULT_FOV_RAD,
  MAX_SPEED_LOG10,
  MIN_SPEED_LOG10,
  NOTCHES_PER_DECADE,
} from '@arcward/sim';
import { A11Y_SETTINGS_FLAG as UI_A11Y_SETTINGS_FLAG } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAudioGestureUnlock } from '../audio/gesture-unlock.ts';
import { ECOLOGY_PORT_FLAG } from '../ecology/render-bridge.ts';
import { A11Y_SETTINGS_FLAG } from '../flags/a11y-settings.ts';
import {
  UI_MAX_SPEED_LOG10,
  UI_MIN_SPEED_LOG10,
  UI_NOTCHES_PER_DECADE,
} from '../flags/ui-onboarding-and-privacy.ts';
import { EXPLORE_DEFAULT_FOV_RAD } from '../integration/explore-api.ts';

const FORBIDDEN_EAGER_PACKAGES = new Set([
  '@arcward/audio',
  '@arcward/render',
  '@arcward/sim',
  '@arcward/terrain',
  '@arcward/ui',
  '@arcward/worldgen',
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
  const re = /^\s*import\s+(?!type\b)([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;/gm;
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

  it('keeps inlined cold-boot constants strictly equal to @arcward/ui and @arcward/sim exports', () => {
    expect(A11Y_SETTINGS_FLAG).toBe(UI_A11Y_SETTINGS_FLAG);
    expect(UI_MIN_SPEED_LOG10).toBe(MIN_SPEED_LOG10);
    expect(UI_MAX_SPEED_LOG10).toBe(MAX_SPEED_LOG10);
    expect(UI_NOTCHES_PER_DECADE).toBe(NOTCHES_PER_DECADE);
    expect(EXPLORE_DEFAULT_FOV_RAD).toBe(DEFAULT_FOV_RAD);
    expect(ECOLOGY_PORT_FLAG).toBe('__arcwardEcologyPort');
  });

  it('forbids eager static value imports of heavy workspace packages in src/flags/*.ts and explore-api.ts', () => {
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
});

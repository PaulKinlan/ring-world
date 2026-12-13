import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
import {
  collectRenderWorkerBridgeLoaders,
  DEFAULT_BOOT_BRIDGE_PATHS,
} from '../workers/render-bridges-lazy.ts';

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

/**
 * Heavy relative feature modules (canonical paths relative to `apps/web/src/skeleton/`) that must
 * stay behind dynamic `import()` in `src/flags/*.ts` and any nested `src/flags/<flag>/` helpers
 * statically reachable from them (#4765, #5576).
 */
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
 * Extracts static value-import module specifiers (ignoring `import type ...`, `export type ...`,
 * dynamic `import(...)`, and comments) from a TypeScript source file so eagerly-globbed
 * `src/flags/*.ts` modules and their statically reachable helpers cannot accidentally pull heavy
 * packages onto the cold-boot main thread.
 */
function findStaticValueImports(source: string): string[] {
  // Strip single-line and block comments so JSDoc examples do not trigger false positives.
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const specs: string[] = [];
  const fromRe =
    /^\s*(?:import|export)\s+(?!type(?:\s*\{|\s+\*|\s+(?!from\b)[\w$]))(?!(?:const|let|var|function|class|interface|enum|default|async|abstract|declare)\b)([^;=()]*?)\s+from\s+['"]([^'"]+)['"]\s*;?/gm;
  for (const match of stripped.matchAll(fromRe)) {
    const clause = match[1]?.trim() ?? '';
    const spec = match[2] ?? '';
    // Skip named imports/re-exports where every individual binding is explicitly `type Foo`.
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
  // Side-effect-only static imports (`import './helper.ts';` or `import '@arcward/ui';`).
  const sideEffectRe = /^\s*import\s+['"]([^'"]+)['"]\s*;?/gm;
  for (const match of stripped.matchAll(sideEffectRe)) {
    const spec = match[1];
    if (spec) specs.push(spec);
  }
  return specs;
}

function isForbiddenEagerPackage(spec: string): boolean {
  if (FORBIDDEN_EAGER_PACKAGES.has(spec)) return true;
  for (const pkg of FORBIDDEN_EAGER_PACKAGES) {
    if (spec.startsWith(`${pkg}/`)) return true;
  }
  return false;
}

/**
 * Resolves a relative module specifier (`./...` or `../...`) against `fromFile` (using POSIX
 * path normalization relative to `apps/web/src/skeleton/`). Returns `null` for bare specifiers.
 */
function resolveRelativeModule(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return null;
  const cleanSpec = specifier.split(/[?#]/, 1)[0] ?? specifier;
  const parts = fromFile.split('/');
  parts.pop();
  for (const seg of cleanSpec.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') {
        parts.pop();
      } else {
        parts.push('..');
      }
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/');
}

function moduleResolutionCandidates(resolved: string): string[] {
  const candidates = [resolved];
  if (resolved.endsWith('.js')) {
    candidates.push(`${resolved.slice(0, -3)}.ts`);
  } else if (!resolved.endsWith('.ts') && !resolved.endsWith('.tsx')) {
    candidates.push(`${resolved}.ts`, `${resolved}/index.ts`);
  }
  return candidates;
}

function matchForbiddenFlagRelativeModule(resolved: string): string | null {
  for (const candidate of moduleResolutionCandidates(resolved)) {
    if (FORBIDDEN_EAGER_FLAG_REL_IMPORTS.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

function matchSourceKey(
  resolved: string,
  sources: Readonly<Record<string, string>>,
): string | null {
  for (const candidate of moduleResolutionCandidates(resolved)) {
    if (Object.hasOwn(sources, candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Walks static value imports/re-exports transitively from `entryFiles` (the eagerly-globbed
 * `src/flags/*.ts` hubs) into any statically reachable nested helper modules under `src/flags/`,
 * checking each reachable module against `FORBIDDEN_EAGER_PACKAGES` and
 * `FORBIDDEN_EAGER_FLAG_REL_IMPORTS` without flagging lazy-only modules behind dynamic `import()`.
 */
function collectEagerImportViolations(params: {
  readonly entryFiles: readonly string[];
  readonly allFlagSources: Readonly<Record<string, string>>;
  readonly extraEntries?: Readonly<Record<string, string>>;
}): { readonly violations: string[]; readonly visitedFlags: Set<string> } {
  const violations: string[] = [];
  const visitedFlags = new Set<string>();
  const queue: Array<{ readonly file: string; readonly chain: readonly string[] }> = [];

  for (const entry of [...params.entryFiles].sort()) {
    if (!Object.hasOwn(params.allFlagSources, entry) || visitedFlags.has(entry)) continue;
    visitedFlags.add(entry);
    queue.push({ file: entry, chain: [entry] });
  }

  for (let i = 0; i < queue.length; i++) {
    const item = queue[i];
    if (!item) continue;
    const src = params.allFlagSources[item.file] ?? '';
    const label = item.chain.join(' -> ');
    for (const spec of findStaticValueImports(src)) {
      if (isForbiddenEagerPackage(spec)) {
        violations.push(`${label} statically imports ${spec}`);
        continue;
      }
      const resolved = resolveRelativeModule(item.file, spec);
      if (!resolved) continue;

      const forbiddenRel = matchForbiddenFlagRelativeModule(resolved);
      if (forbiddenRel) {
        violations.push(
          forbiddenRel === spec
            ? `${label} statically imports heavy feature module ${spec}`
            : `${label} statically imports heavy feature module ${forbiddenRel} via ${spec}`,
        );
        continue;
      }

      const nextFlagFile = matchSourceKey(resolved, params.allFlagSources);
      if (nextFlagFile && !visitedFlags.has(nextFlagFile)) {
        visitedFlags.add(nextFlagFile);
        queue.push({ file: nextFlagFile, chain: [...item.chain, nextFlagFile] });
      }
    }
  }

  if (params.extraEntries) {
    for (const [file, src] of Object.entries(params.extraEntries)) {
      for (const spec of findStaticValueImports(src)) {
        if (isForbiddenEagerPackage(spec)) {
          violations.push(`${file} statically imports ${spec}`);
        }
      }
    }
  }

  return { violations, visitedFlags };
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

  it('forbids eager static value imports of heavy workspace packages and feature modules in src/flags/*.ts, nested reachable flag helpers, and explore-api.ts', () => {
    const flagHubSources = import.meta.glob<string>(
      ['../flags/*.ts', '!../flags/*.test.ts', '!../flags/*.browser.test.ts', '!../flags/*.d.ts'],
      { eager: true, query: '?raw', import: 'default' },
    );
    const allFlagSources = import.meta.glob<string>(
      [
        '../flags/**/*.ts',
        '!../flags/**/*.test.ts',
        '!../flags/**/*.browser.test.ts',
        '!../flags/**/*.d.ts',
      ],
      { eager: true, query: '?raw', import: 'default' },
    );
    const exploreApiSources = import.meta.glob<string>('../integration/explore-api.ts', {
      eager: true,
      query: '?raw',
      import: 'default',
    });

    expect(Object.keys(flagHubSources).length).toBeGreaterThan(20);
    const { violations, visitedFlags } = collectEagerImportViolations({
      entryFiles: Object.keys(flagHubSources),
      allFlagSources,
      extraEntries: exploreApiSources,
    });

    // Confirm nested eager helpers under src/flags/ui-onboarding-and-privacy/ are actively scanned,
    // while lazy-only helpers reachable solely via onboarding-boot.ts are not falsely scanned.
    expect(visitedFlags.has('../flags/ui-onboarding-and-privacy/mount.ts')).toBe(true);
    expect(visitedFlags.has('../flags/ui-onboarding-and-privacy/navigation.ts')).toBe(true);
    expect(visitedFlags.has('../flags/ui-onboarding-and-privacy/quality.ts')).toBe(true);
    expect(visitedFlags.has('../flags/ui-onboarding-and-privacy/speed.ts')).toBe(true);
    expect(visitedFlags.has('../flags/ui-onboarding-and-privacy/view.ts')).toBe(false);
    expect(visitedFlags.has('../flags/ui-onboarding-and-privacy/performance.ts')).toBe(false);

    expect(violations).toEqual([]);
  });

  it('catches transitive forbidden static imports in nested src/flags/<flag>/ helpers while allowing dynamic import() and type-only imports (#5576)', () => {
    const syntheticSources: Record<string, string> = {
      '../flags/clean-hub.ts': `
        import type { UiHandle } from '@arcward/ui';
        import { mountClean } from './clean-hub/mount.ts';
        export { helperValue } from './clean-hub/sub/helper.ts';
        export const flag = mountClean;
      `,
      '../flags/clean-hub/mount.ts': `
        import { type RingSpec } from '@arcward/ringspec';
        export function mountClean() {
          return Promise.all([
            import('./lazy-only.ts'),
            import('../../ui/onboarding-boot.ts'),
          ]);
        }
      `,
      '../flags/clean-hub/sub/helper.ts': `
        import type { App } from '../../../app.ts';
        export const helperValue = 42;
      `,
      // Lazy-only sibling: statically imports heavy modules, but is only dynamically imported.
      '../flags/clean-hub/lazy-only.ts': `
        import { dayFractionAt } from '@arcward/light';
        import { FrameProfilerRing } from '../../perf-profiler/model.ts';
        export { dayFractionAt, FrameProfilerRing };
      `,
      '../flags/leaky-hub.ts': `
        import { mountLeaky } from './leaky-hub/mount.ts';
        export * from './leaky-hub/reexport.ts';
        export const flag = mountLeaky;
      `,
      '../flags/leaky-hub/mount.ts': `
        import { deepStep } from './nested/deep.ts';
        import { ping } from './cycle-a.ts';
        export const mountLeaky = () => [deepStep, ping];
      `,
      '../flags/leaky-hub/nested/deep.ts': `
        import { dayLengthS } from '@arcward/light';
        import { mountOnboardingUi } from '../../../ui/onboarding-boot.ts';
        export const deepStep = [dayLengthS, mountOnboardingUi];
      `,
      '../flags/leaky-hub/reexport.ts': `
        import '@arcward/ui';
        export const reexported = true;
      `,
      // Cyclic nested helpers must terminate cleanly and still flag forbidden imports.
      '../flags/leaky-hub/cycle-a.ts': `
        import { pong } from './cycle-b.ts';
        export const ping = pong;
      `,
      '../flags/leaky-hub/cycle-b.ts': `
        import { ping } from './cycle-a.ts';
        import { FrameProfilerRing } from '../../perf-profiler/model.ts';
        export const pong = [ping, FrameProfilerRing];
      `,
    };

    const cleanResult = collectEagerImportViolations({
      entryFiles: ['../flags/clean-hub.ts'],
      allFlagSources: syntheticSources,
    });
    expect(cleanResult.violations).toEqual([]);
    expect(cleanResult.visitedFlags.has('../flags/clean-hub/mount.ts')).toBe(true);
    expect(cleanResult.visitedFlags.has('../flags/clean-hub/sub/helper.ts')).toBe(true);
    expect(cleanResult.visitedFlags.has('../flags/clean-hub/lazy-only.ts')).toBe(false);

    const leakyResult = collectEagerImportViolations({
      entryFiles: ['../flags/leaky-hub.ts'],
      allFlagSources: syntheticSources,
    });
    expect(leakyResult.violations).toEqual([
      '../flags/leaky-hub.ts -> ../flags/leaky-hub/reexport.ts statically imports @arcward/ui',
      '../flags/leaky-hub.ts -> ../flags/leaky-hub/mount.ts -> ../flags/leaky-hub/nested/deep.ts statically imports @arcward/light',
      '../flags/leaky-hub.ts -> ../flags/leaky-hub/mount.ts -> ../flags/leaky-hub/nested/deep.ts statically imports heavy feature module ../ui/onboarding-boot.ts via ../../../ui/onboarding-boot.ts',
      '../flags/leaky-hub.ts -> ../flags/leaky-hub/mount.ts -> ../flags/leaky-hub/cycle-a.ts -> ../flags/leaky-hub/cycle-b.ts statically imports heavy feature module ../perf-profiler/model.ts via ../../perf-profiler/model.ts',
    ]);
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

  it('keeps bare / cold-boot JS module count and default-bridge bundle within #5607 budget', () => {
    const COLD_BOOT_MAX_PRELOAD_JS = 10;
    const COLD_BOOT_MAX_JS_MODULES = 80;

    // Default-on Render Worker bridges are consolidated into one lazy bundle while opt-in bridges
    // stay split on demand.
    const discoveredPaths = new Set(collectRenderWorkerBridgeLoaders().map(([p]) => p));
    expect(DEFAULT_BOOT_BRIDGE_PATHS.length).toBeGreaterThanOrEqual(8);
    for (const path of DEFAULT_BOOT_BRIDGE_PATHS) {
      expect(discoveredPaths.has(path), `default bridge ${path} must exist`).toBe(true);
    }
    for (const optIn of [
      '../rim-aurora/render-bridge.ts',
      '../sky-trails/render-bridge.ts',
      '../system-space/render-bridge.ts',
      '../transit/render-bridge.ts',
    ]) {
      expect(DEFAULT_BOOT_BRIDGE_PATHS).not.toContain(optIn);
    }

    // When `apps/web/dist/index.html` is built, assert the cold-boot preload and static boot
    // closure stay within the <= 80 JS module startup budget (`#5607`).
    const distDir = resolve(import.meta.dirname, '../../dist');
    const htmlPath = join(distDir, 'index.html');
    if (!existsSync(htmlPath)) return;

    const assetsDir = join(distDir, 'assets');
    const jsAssets = readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
    const html = readFileSync(htmlPath, 'utf8');
    const preloadJs = [
      ...new Set(
        [...html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="\/?assets\/([^"?#]+\.js)"/gi)]
          .map((m) => m[1])
          .filter((f): f is string => Boolean(f)),
      ),
    ];
    expect(preloadJs.length).toBeLessThanOrEqual(COLD_BOOT_MAX_PRELOAD_JS);

    const staticDeps = new Map<string, string[]>();
    for (const file of jsAssets) {
      const code = readFileSync(join(assetsDir, file), 'utf8');
      const deps = new Set<string>();
      for (const m of code.matchAll(/\b(?:from|import)\s*['"]\.\/([^'"]+\.js)['"]/g)) {
        if (m[1]) deps.add(m[1]);
      }
      staticDeps.set(file, [...deps]);
    }
    const bootRoots = [
      ...preloadJs,
      ...jsAssets.filter((f) =>
        /^(?:boot-features|onboarding-boot|render-boot|default-passes|default-render-bridges|sim-boot|default-lazy-systems|worldgen-boot|start-view-worker|site-worker-boot|world-probe-worldgen-boot)-/.test(
          f,
        ),
      ),
    ];
    const seen = new Set<string>();
    const queue = [...bootRoots];
    while (queue.length > 0) {
      const cur = queue.shift();
      if (!cur || seen.has(cur)) continue;
      seen.add(cur);
      for (const dep of staticDeps.get(cur) ?? []) queue.push(dep);
    }
    expect(seen.size).toBeLessThanOrEqual(COLD_BOOT_MAX_JS_MODULES);
  });
});

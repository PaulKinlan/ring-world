// Guard test (Refs #4739): verifies every default-on feature flag whose reachable implementation
// mounts persistent DOM / `position: fixed` UI includes explicit Clean View (`aw-clean`) CSS
// suppression, preventing future Wave graduations from polluting `?benchShot=1` or `H` Clean View.
import { describe, expect, it } from 'vitest';
import { allFlags, type FeatureFlag, flagsOn } from '../skeleton/flags.ts';
import { resolveSkeletonDefaultFlags, SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';

const FLAG_MODULES = import.meta.glob<FeatureFlag>(['./*.ts', '!./*.test.ts'], {
  eager: true,
  import: 'default',
});

const RAW_WEB_SOURCES = {
  ...import.meta.glob<string>(['./*.ts', '!./*.test.ts'], {
    eager: true,
    query: '?raw',
    import: 'default',
  }),
  ...import.meta.glob<string>(['../**/*.ts', '!../**/*.test.ts'], {
    eager: true,
    query: '?raw',
    import: 'default',
  }),
};

/**
 * Modules intentionally excluded from Clean View HUD suppression:
 * - `mobile/quality/unsupported.ts`: fatal WebGPU missing/device-lost fallback screen (must remain visible).
 * - `perf-offer/card.ts`: slow-frame offer card (`lighter-graphics-offer`), gated off for `?q=`, `?scale=fixed`, `?bench=`.
 * - `photo-mode/postcard.ts`: transient `<a download>` removed synchronously after saving a postcard.
 * - `share/actions.ts`: transient `<a download>` / clipboard export element removed synchronously on click.
 */
const NON_HUD_DOM_ALLOWLIST = new Set([
  'mobile/quality/unsupported.ts',
  'perf-offer/card.ts',
  'photo-mode/postcard.ts',
  'share/actions.ts',
]);

/**
 * Modules that build the DOM while their stylesheet (with the Clean View rules) lives in a
 * sibling module. The sibling is checked instead, so the rules cannot go missing there.
 */
const CLEAN_VIEW_CSS_IN_SIBLING = new Map([
  ['weather/boot.ts', 'weather/profiles.ts'],
  ['world-screens/boot.ts', 'world-screens/atlas/model.ts'],
]);

/** Modules wired into `@arcward/ui`'s `.aw-ui` root container rather than standalone custom CSS. */
const ARCWARD_UI_MOUNT_MODULES = new Set([
  'flags/ui-onboarding-and-privacy.ts',
  'ui/onboarding-boot.ts',
]);

function buildSourceMap(rawSources: Readonly<Record<string, string>>): Map<string, string> {
  const byRel = new Map<string, string>();
  for (const [globKey, src] of Object.entries(rawSources)) {
    const rel = globKey.startsWith('./')
      ? `flags/${globKey.slice(2)}`
      : globKey.replace(/^\.\.\//, '');
    byRel.set(rel, src);
  }
  return byRel;
}

function normalizePosix(parts: string[]): string {
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) return '';
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/');
}

function resolveRelativeKey(
  fromRel: string,
  spec: string,
  sources: ReadonlyMap<string, string>,
): string | null {
  if (!spec.startsWith('.')) return null;
  const dirParts = fromRel.split('/').slice(0, -1);
  const relJoined = normalizePosix([...dirParts, ...spec.split('/')]);
  if (!relJoined) return null;
  for (const cand of [relJoined, `${relJoined}.ts`, `${relJoined}/index.ts`]) {
    if (sources.has(cand)) return cand;
  }
  return null;
}

/** Extracts static and dynamic relative `.ts` import specifiers from a source file. */
function extractRelativeImports(source: string): string[] {
  const out: string[] = [];
  const re = /(?:from\s+|import\()\s*['"]([^'"]+)['"]/g;
  for (const m of source.matchAll(re)) {
    if (m[1]?.startsWith('.')) out.push(m[1]);
  }
  return out;
}

/** Walks reachable `apps/web/src/` feature files from `entryRel` (skipping shared skeleton/app wiring). */
function collectFeatureGraph(entryRel: string, sources: ReadonlyMap<string, string>): string[] {
  const visited = new Set<string>();
  const queue = [entryRel];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur || visited.has(cur)) continue;
    const src = sources.get(cur);
    if (src === undefined) continue;
    visited.add(cur);
    for (const spec of extractRelativeImports(src)) {
      const next = resolveRelativeKey(cur, spec, sources);
      if (
        !next ||
        next.endsWith('.test.ts') ||
        next === 'app.ts' ||
        next === 'world.ts' ||
        next === 'quality.ts' ||
        next === 'keyboard-guards.ts' ||
        next.startsWith('skeleton/')
      ) {
        continue;
      }
      queue.push(next);
    }
  }
  return [...visited].sort();
}

/** Strips JS/CSS block and line comments so comments neither trigger UI detection nor spoof CSS coverage. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(?<!:)\/\/[^\n]*/g, '');
}

/** True when a module mounts top-level document UI (`position: fixed`, `<dialog>.showModal()`, or `body`/`documentElement` insertion). */
function detectsPersistentFixedOrDomUi(source: string): boolean {
  const code = stripComments(source);
  if (/position\s*:\s*fixed\b/.test(code)) return true;
  if (/\bshowModal\s*\(/.test(code)) return true;
  return /\.(?:body|documentElement)\s*\??\.\s*(?:appendChild|append|prepend|insertBefore)\s*\(/.test(
    code,
  );
}

/** Returns missing Clean View (`aw-clean`) CSS requirements from a CSS/module source. */
function missingCleanViewRequirements(source: string): string[] {
  const code = stripComments(source);
  const missing: string[] = [];
  if (!/html\.aw-clean(?:\b|:)/.test(code)) missing.push('html.aw-clean');
  if (!/body\.aw-clean(?:\b|:)/.test(code)) missing.push('body.aw-clean');
  if (!/(?:^|[\s,({])\.(?:aw-clean)\b/m.test(code)) missing.push('.aw-clean');
  if (!/display\s*:\s*none\b/.test(code)) missing.push('display: none');
  return missing;
}

describe('clean view (aw-clean) coverage guard across all default-on flags (#4739)', () => {
  const sources = buildSourceMap(RAW_WEB_SOURCES);

  it('checks every defaultEnabled: true and SKELETON_DEFAULT_FLAGS entry and leaves zero uncovered UI modules', () => {
    const flags = allFlags(FLAG_MODULES);
    const relByFlagName = new Map<string, string>();
    for (const [globPath, mod] of Object.entries(FLAG_MODULES)) {
      relByFlagName.set(mod.name, `flags/${globPath.replace(/^\.\//, '')}`);
    }

    const skeletonDefaultSet = new Set(SKELETON_DEFAULT_FLAGS);
    const defaultActive = flagsOn(resolveSkeletonDefaultFlags(new Set()), flags);
    const defaultEnabledFlags = flags.filter((f) => f.defaultEnabled === true);
    const defaultFlagFiles = defaultActive.filter(
      (f) => f.defaultEnabled === true || skeletonDefaultSet.has(f.name),
    );

    expect(defaultEnabledFlags.length).toBeGreaterThanOrEqual(20);
    expect(defaultFlagFiles.length).toBeGreaterThanOrEqual(38);
    expect(defaultActive.length).toBe(defaultFlagFiles.length);

    const inspectedUiModules: string[] = [];
    const gaps: string[] = [];

    for (const flag of defaultFlagFiles) {
      const entryRel = relByFlagName.get(flag.name);
      expect(entryRel, `missing flag file for "${flag.name}"`).toBeDefined();
      if (!entryRel) continue;
      expect(
        sources.has(entryRel),
        `missing source for "${entryRel}" (keys sample: ${[...sources.keys()].slice(0, 5).join(', ')})`,
      ).toBe(true);

      const graphRels = collectFeatureGraph(entryRel, sources);
      const graphEntries = graphRels.map((rel) => ({
        rel,
        src: sources.get(rel) ?? '',
      }));

      const uiModules = graphEntries.filter(
        ({ rel, src }) => !NON_HUD_DOM_ALLOWLIST.has(rel) && detectsPersistentFixedOrDomUi(src),
      );
      if (uiModules.length === 0) continue;

      for (const { rel, src } of uiModules) {
        inspectedUiModules.push(`${flag.name}:${rel}`);

        if (ARCWARD_UI_MOUNT_MODULES.has(rel)) {
          expect(src).toMatch(/\bmountUi\b/);
          continue;
        }

        // Require Clean View suppression in every persistent DOM / position:fixed UI module itself
        // so a second overlay in an already-covered flag cannot slip through without aw-clean CSS.
        const cssRel = CLEAN_VIEW_CSS_IN_SIBLING.get(rel);
        if (cssRel !== undefined) {
          expect(src, `${rel} must still import its stylesheet module`).toContain(
            cssRel.split('/').at(-1) ?? cssRel,
          );
        }
        const missing = missingCleanViewRequirements(
          cssRel !== undefined ? (sources.get(cssRel) ?? '') : src,
        );
        if (missing.length > 0) {
          gaps.push(`${flag.name} (${rel}): missing [${missing.join(', ')}]`);
        }
      }
    }

    expect(inspectedUiModules.length).toBeGreaterThanOrEqual(14);
    expect(gaps, 'default-on UI modules missing Clean View suppression').toEqual([]);
  });

  it('keeps bare-root launchers and ?benchShot=1 Clean View bootstrap covered', () => {
    const bareLaunchersSrc = sources.get('skeleton/bare-launchers.ts') ?? '';
    expect(bareLaunchersSrc.length).toBeGreaterThan(0);
    expect(missingCleanViewRequirements(bareLaunchersSrc)).toEqual([]);

    const benchEntrySrc = sources.get('bench/entry.ts') ?? '';
    expect(benchEntrySrc).toContain('applyBenchShotCleanView(document)');
    expect(benchEntrySrc.indexOf('applyBenchShotCleanView(document)')).toBeLessThan(
      benchEntrySrc.indexOf('startSkeleton('),
    );

    const shotCleanViewSrc = sources.get('bench/shot-clean-view.ts') ?? '';
    expect(shotCleanViewSrc).toContain("'aw-clean'");
  });

  it('self-tests Clean View CSS and DOM detection helpers', () => {
    expect(
      missingCleanViewRequirements(`
        html.aw-clean .aw-sample,
        body.aw-clean .aw-sample,
        .aw-clean .aw-sample {
          display: none;
        }
      `),
    ).toEqual([]);

    expect(missingCleanViewRequirements('.aw-sample { position: fixed; }')).toEqual([
      'html.aw-clean',
      'body.aw-clean',
      '.aw-clean',
      'display: none',
    ]);

    expect(missingCleanViewRequirements('html.aw-clean .aw-sample { display: none; }')).toEqual([
      'body.aw-clean',
      '.aw-clean',
    ]);

    expect(
      missingCleanViewRequirements('// html.aw-clean, body.aw-clean, .aw-clean { display: none; }'),
    ).toEqual(['html.aw-clean', 'body.aw-clean', '.aw-clean', 'display: none']);

    expect(detectsPersistentFixedOrDomUi('const c = doc.createElement("canvas");')).toBe(false);
    expect(detectsPersistentFixedOrDomUi('// dialog.showModal() is top-layer')).toBe(false);
    expect(
      detectsPersistentFixedOrDomUi('doc.head.appendChild(styleEl); svg.appendChild(dot);'),
    ).toBe(false);
    expect(
      detectsPersistentFixedOrDomUi(
        'const el = doc.createElement("div"); doc.body.appendChild(el);',
      ),
    ).toBe(true);
    expect(detectsPersistentFixedOrDomUi('const CSS = ".foo { position: fixed; }";')).toBe(true);
  });
});

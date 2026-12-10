import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkHudZLadder,
  checkHudZLadderInSource,
  HUD_Z_LADDER_DIRS,
  HUD_Z_SYSTEM_ALLOWLIST,
  isAllowedHudZNumber,
  isAllowedHudZValue,
  isSystemOverlayAllowed,
  LEGACY_HUD_Z_ALLOWLIST,
} from './hud-z-ladder.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const interp = (expr: string): string => ['$', '{', expr, '}'].join('');

describe('hud-z-ladder value validation (#4734)', () => {
  it('accepts canonical numeric rungs (0..9 world, 15 rest pill, 50 open drawer)', () => {
    for (let n = 0; n <= 9; n++) {
      expect(isAllowedHudZNumber(n)).toBe(true);
      expect(isAllowedHudZValue(String(n))).toBe(true);
    }
    expect(isAllowedHudZNumber(15)).toBe(true);
    expect(isAllowedHudZNumber(50)).toBe(true);
    expect(isAllowedHudZValue('15')).toBe(true);
    expect(isAllowedHudZValue('50')).toBe(true);
    expect(isAllowedHudZValue('  +5  ')).toBe(true);
  });

  it('accepts CSS reset keywords and canonical var(--aw-z-hud-*) tokens', () => {
    for (const kw of [
      '',
      'auto',
      'AUTO',
      'inherit',
      'initial',
      'unset',
      'revert',
      'revert-layer',
    ]) {
      expect(isAllowedHudZValue(kw)).toBe(true);
    }
    expect(isAllowedHudZValue('var(--aw-z-hud-pill)')).toBe(true);
    expect(isAllowedHudZValue('var(--aw-z-hud-pill, 15)')).toBe(true);
    expect(isAllowedHudZValue('var(--aw-z-hud-popover)')).toBe(true);
    expect(isAllowedHudZValue('var(--aw-z-hud-popover, 50)')).toBe(true);
    expect(isAllowedHudZValue('var(--aw-z-hud-world, 5)')).toBe(true);
    expect(isAllowedHudZValue('var(--aw-z-hud-world)')).toBe(true);
  });

  it('rejects off-ladder integers, reserved #arcward-ui rungs (30/60), bad var() fallbacks, and calc()', () => {
    for (const bad of [
      -1, 10, 11, 12, 14, 16, 18, 20, 25, 26, 30, 34, 38, 39, 42, 49, 51, 60, 99, 999, 2147483000,
    ]) {
      expect(isAllowedHudZNumber(bad)).toBe(false);
      expect(isAllowedHudZValue(String(bad))).toBe(false);
    }
    expect(isAllowedHudZNumber(5.5)).toBe(false);
    expect(isAllowedHudZValue('15.5')).toBe(false);
    expect(isAllowedHudZValue('26 !important')).toBe(false);
    expect(isAllowedHudZValue('var(--aw-z-hud-pill, 26)')).toBe(false);
    expect(isAllowedHudZValue('var(--aw-z-hud-pill, 50)')).toBe(false);
    expect(isAllowedHudZValue('var(--aw-z-hud-popover, 39)')).toBe(false);
    expect(isAllowedHudZValue('var(--aw-z-hud-popover, 15)')).toBe(false);
    expect(isAllowedHudZValue('var(--aw-z-hud-world, 26)')).toBe(false);
    expect(isAllowedHudZValue('var(--other-z, 15)')).toBe(false);
    expect(isAllowedHudZValue('var(--other-z, 40)')).toBe(false);
    expect(isAllowedHudZValue('calc(15 + 1)')).toBe(false);
  });
});

describe('checkHudZLadderInSource (#4734)', () => {
  it('allows canonical CSS rungs, var(--aw-z-hud-*), comments, comparisons, and non-style zIndex fields', () => {
    const tsSource = [
      '// Legacy z-index: 26 and z-index: 39 mentioned in comment must be ignored.',
      '/* Block comment: el.style.zIndex = "99"; z-index: 42; */',
      'export const WORLD_Z = 5;',
      'export const CSS = `',
      '  /* CSS comment inside template: z-index: 26; z-index: 39; */',
      '  .world-layer { z-index: 0; }',
      '  .world-top { z-index: 9; }',
      '  .pill { z-index: 15; /* HUD ladder: resting launcher (#4734) */ }',
      '  .pill-var { z-index: var(--aw-z-hud-pill, 15); }',
      `  .dock-rest { z-index: ${interp('HUD_Z_LAUNCHER')}; }`,
      `  .dock-open { z-index: ${interp('HUD_Z_DRAWER_OPEN')}; }`,
      '  .drawer { z-index: 50; }',
      '  .drawer-var { z-index: var(--aw-z-hud-popover, 50); }',
      '  .reset { z-index: auto; }',
      '  .custom-prop { --my-z-index: 26; }',
      '`;',
      'export function mount(el: HTMLElement, open: boolean, externalZ: number): boolean {',
      `  el.style.cssText = \`position:fixed;z-index:${interp('WORLD_Z')};\`;`,
      `  el.style.cssText = \`position:fixed;z-index:${interp('externalZ')};\`;`,
      "  el.style.zIndex = '15';",
      "  el.style.zIndex = '9';",
      "  el.style.zIndex = '';",
      "  el.style.zIndex = open ? '50' : '15';",
      "  el.style.setProperty('z-index', 'var(--aw-z-hud-popover, 50)');",
      "  const pattern = /z-index:\\s*'26'/;",
      '  const gridCell = { xIndex: 1, yIndex: 2, zIndex: 26 };',
      "  return pattern.test('') && gridCell.zIndex > 0 && el.style.zIndex === '26';",
      '}',
    ].join('\n');

    expect(checkHudZLadderInSource(tsSource, false)).toEqual([]);

    const cssSource = [
      '/* z-index: 26 in CSS comment is ignored */',
      '.world { z-index: 4; }',
      '.pill { z-index: var(--aw-z-hud-pill, 15); }',
      '.open { z-index: var(--aw-z-hud-popover, 50); }',
      '.reset { z-index: auto; }',
    ].join('\n');

    expect(checkHudZLadderInSource(cssSource, true)).toEqual([]);
  });

  it('catches raw off-ladder CSS z-index values (26, 39, 30, 60, bad var fallbacks, interpolations) and inline style writes', () => {
    const badTs = [
      'const BAD_DRAWER_Z = 39;',
      'export const CSS = `',
      '  .autopilot-pill { z-index: 26; }',
      '  .open-drawer { z-index: 39; }',
      '  .ui-root-hijack { z-index: 30; }',
      '  .ui-open-hijack { z-index: 60; }',
      `  .ui-root-const-hijack { z-index: ${interp('HUD_Z_UI_ROOT')}; }`,
      `  .ui-open-const-hijack { z-index: ${interp('HUD_Z_UI_ROOT_OPEN')}; }`,
      '  .bad-var-pill { z-index: var(--aw-z-hud-pill, 26); }',
      '  .bad-var-popover { z-index: var(--aw-z-hud-popover, 39); }',
      `  .interp-num { z-index: ${interp('26')}; }`,
      `  .interp-const { z-index: ${interp('BAD_DRAWER_Z')}; }`,
      `  .interp-ternary { z-index: ${interp('true ? 15 : 22')}; }`,
      '`;',
      'export const INLINE = ".compact{position:fixed;z-index:24}";',
      'export function applyInline(el: HTMLElement, open: boolean): void {',
      "  el.style.zIndex = '26';",
      '  el.style.zIndex = String(39);',
      "  if (open) { el.style.zIndex = '42' }",
      `  el.style.zIndex = \`${interp('34')}\`;`,
      "  el.style.zIndex = open ? '50' : '20';",
      "  el.style.setProperty('z-index', '28');",
      '}',
    ].join('\n');

    const violations = checkHudZLadderInSource(badTs, false);
    expect(violations).toEqual([
      { line: 3, value: '26' },
      { line: 4, value: '39' },
      { line: 5, value: '30' },
      { line: 6, value: '60' },
      { line: 7, value: '30' },
      { line: 8, value: '60' },
      { line: 9, value: 'var(--aw-z-hud-pill, 26)' },
      { line: 10, value: 'var(--aw-z-hud-popover, 39)' },
      { line: 11, value: '26' },
      { line: 12, value: '39' },
      { line: 13, value: '22' },
      { line: 15, value: '24' },
      { line: 17, value: '26' },
      { line: 18, value: '39' },
      { line: 19, value: '42' },
      { line: 20, value: '34' },
      { line: 21, value: '20' },
      { line: 22, value: '28' },
    ]);

    const badCss = ['.pill { z-index: 26; }', '.drawer { z-index: 39; }'].join('\n');

    expect(checkHudZLadderInSource(badCss, true)).toEqual([
      { line: 1, value: '26' },
      { line: 2, value: '39' },
    ]);
  });
});

describe('checkHudZLadder directory scan & allowlists (#4734)', () => {
  it('passes cleanly on the live repository (apps/web/src)', () => {
    expect(checkHudZLadder(REPO_ROOT)).toEqual([]);
  });

  it('exempts the explicit system-overlay allowlist and rejects lookalike paths', () => {
    const allowedPaths = [
      'apps/web/src/bench/phone/view.ts',
      'apps/web/src/mobile/quality/unsupported.ts',
      'apps/web/src/perf-offer/card.ts',
      'apps/web/src/mobile/shell.ts',
      'apps/web/src/fallback/boot.ts',
      'apps/web/src/integration/shader-debug-overlay.ts',
      'apps/web/src/hud/z-ladder.ts',
    ];
    for (const p of allowedPaths) {
      expect(isSystemOverlayAllowed(p, HUD_Z_SYSTEM_ALLOWLIST)).toBe(true);
    }

    const disallowedPaths = [
      'apps/web/src/fallback-extra/boot.ts',
      'apps/web/src/hud/other.ts',
      'apps/web/src/mobile/other.ts',
      'apps/web/src/perf-offer-extra/card.ts',
      'apps/web/src/flight-autopilot/boot.ts',
    ];
    for (const p of disallowedPaths) {
      expect(isSystemOverlayAllowed(p, HUD_Z_SYSTEM_ALLOWLIST)).toBe(false);
    }
  });

  it('scans runtime TS/CSS files, skips tests/fixtures/system overlays, and reports exact file:line violations', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'hud-z-ladder-'));
    try {
      const write = (rel: string, content: string): void => {
        const full = join(tmp, rel);
        mkdirSync(join(full, '..'), { recursive: true });
        writeFileSync(full, content);
      };

      // Compliant runtime module.
      write(
        'apps/web/src/good-tool/boot.ts',
        [
          'export const CSS = `',
          '  .world { z-index: 7; }',
          '  .pill { z-index: var(--aw-z-hud-pill, 15); }',
          '  .open { z-index: var(--aw-z-hud-popover, 50); }',
          '`;',
        ].join('\n'),
      );

      // System-overlay allowlisted files (all 7 entries) must be exempted.
      write(
        'apps/web/src/bench/phone/view.ts',
        'export const CSS = ".p { z-index: 2147483000; }";\n',
      );
      write(
        'apps/web/src/mobile/quality/unsupported.ts',
        "export const S = 'z-index:2147483000';\n",
      );
      write('apps/web/src/perf-offer/card.ts', "export const S = 'z-index:2147483000';\n");
      write('apps/web/src/mobile/shell.ts', 'export const CSS = ".m { z-index: 1000; }";\n');
      write('apps/web/src/fallback/boot.ts', 'export const CSS = ".f { z-index: 42; }";\n');
      write('apps/web/src/integration/shader-debug-overlay.ts', "export const S = 'z-index:25';\n");
      write(
        'apps/web/src/hud/z-ladder.ts',
        'export const CSS = "#arcward-ui { z-index: 30; } #arcward-ui:has(.open) { z-index: 60; }";\n',
      );

      // Test files and fixtures must be ignored.
      write('apps/web/src/bad-tool/boot.test.ts', 'const css = ".x { z-index: 26; }";\n');
      write('apps/web/src/bad-tool/boot.browser.test.ts', 'const css = ".x { z-index: 39; }";\n');
      write('apps/web/src/fixtures/sample.ts', 'export const css = ".x { z-index: 99; }";\n');

      // Offending runtime TS & CSS files must be reported.
      write(
        'apps/web/src/bad-tool/boot.ts',
        [
          'export const CSS = `',
          '  .pill { z-index: 26; }',
          '  .drawer { z-index: 39; }',
          '`;',
        ].join('\n'),
      );
      write('apps/web/src/bad-tool/extra.css', '.rogue { z-index: 44; }\n');

      const errors = checkHudZLadder(tmp, {
        dirs: HUD_Z_LADDER_DIRS,
        systemAllowlist: HUD_Z_SYSTEM_ALLOWLIST,
        legacyAllowlist: {},
      });

      expect(errors).toHaveLength(3);
      expect(errors[0]).toContain('apps/web/src/bad-tool/boot.ts:2:');
      expect(errors[0]).toContain("'26'");
      expect(errors[0]).toContain('Refs #4734');
      expect(errors[1]).toContain('apps/web/src/bad-tool/boot.ts:3:');
      expect(errors[1]).toContain("'39'");
      expect(errors[2]).toContain('apps/web/src/bad-tool/extra.css:1:');
      expect(errors[2]).toContain("'44'");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('strictly caps LEGACY_HUD_Z_ALLOWLIST to the 3 inert effect overlays without allowing new additions', () => {
    expect(Object.keys(LEGACY_HUD_Z_ALLOWLIST).sort()).toEqual([
      'apps/web/src/photo-studio/boot.ts',
      'apps/web/src/quick-jump/boot.ts',
      'apps/web/src/weather/profiles.ts',
    ]);

    const tmp = mkdtempSync(join(tmpdir(), 'hud-z-ladder-legacy-'));
    try {
      const targetDir = join(tmp, 'apps', 'web', 'src', 'weather');
      mkdirSync(targetDir, { recursive: true });
      writeFileSync(
        join(targetDir, 'profiles.ts'),
        [
          'export const CSS = `',
          '  .aw-weather-flash { z-index: 18; }',
          '  .new-regression { z-index: 26; }',
          '`;',
        ].join('\n'),
      );

      const errors = checkHudZLadder(tmp, {
        dirs: HUD_Z_LADDER_DIRS,
        systemAllowlist: HUD_Z_SYSTEM_ALLOWLIST,
        legacyAllowlist: LEGACY_HUD_Z_ALLOWLIST,
      });

      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('apps/web/src/weather/profiles.ts:3:');
      expect(errors[0]).toContain("'26'");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

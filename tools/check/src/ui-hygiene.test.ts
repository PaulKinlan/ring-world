import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAll } from './cli.ts';
import {
  checkUiHygiene,
  LEGACY_CSS_IMPORTANT_ALLOWLIST,
  LEGACY_WEB_AW_UI_HIDDEN_ALLOWLIST,
  UI_HYGIENE_DIRS,
} from './ui-hygiene.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

describe('checkUiHygiene (#5106 / #6208)', () => {
  it('passes cleanly on the current repository (apps/web/src) and full runAll', () => {
    expect(checkUiHygiene(REPO_ROOT)).toEqual([]);
    // Skip bundle-budget on the live repo (#6606) so concurrent `@arcward/web:build`
    // wiping `apps/web/dist` cannot race this test; post-build `pnpm check` enforces it (#5477).
    expect(runAll(REPO_ROOT, { skipBundleBudget: true })).toEqual([]);
  }, 30_000);

  it('allows compliant #5106/#6208 panels, TS !important negation, comments, and test files', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'ui-hygiene-pass-'));
    try {
      const webDir = join(tmp, 'apps', 'web', 'src', 'radar');
      mkdirSync(webDir, { recursive: true });
      writeFileSync(
        join(webDir, 'boot.ts'),
        [
          '// Comment mentioning el.innerHTML = "", !important, .aw-ui[hidden], aw-ui aw-radar',
          'export function mount(doc: Document, important: boolean): HTMLElement | null {',
          '  if (!important) return null;',
          "  const root = doc.createElement('aside');",
          "  root.className = 'aw-radar-hud';",
          "  root.setAttribute('data-panel', 'radar');",
          "  const label = doc.createElement('span');",
          "  label.textContent = 'Radar OK';",
          '  root.appendChild(label);',
          "  const isClean = doc.querySelector('.aw-ui.aw-clean') !== null;",
          '  if (isClean) root.hidden = true;',
          '  const css = `',
          '    .aw-radar-hud[hidden], body:has(.aw-ui.aw-clean) .aw-radar-hud { display: none; }',
          '    .aw-ui button.aw-radar-btn { color: #fff; }',
          '  `;',
          "  const st = doc.createElement('style');",
          '  st.textContent = css;',
          '  return root;',
          '}',
        ].join('\n'),
      );
      writeFileSync(
        join(webDir, 'boot.test.ts'),
        [
          'const el = { innerHTML: "", className: "aw-ui aw-radar" };',
          'const badCss = ".x { display: none !important; } .aw-ui[hidden] {}";',
        ].join('\n'),
      );
      writeFileSync(
        join(webDir, 'boot.browser.test.ts'),
        'const bad = ".aw-ui[hidden] { display: none !important; }";\n',
      );

      expect(checkUiHygiene(tmp, UI_HYGIENE_DIRS, { cssImportant: {}, awUiHidden: {} })).toEqual(
        [],
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects innerHTML/outerHTML/insertAdjacentHTML, CSS !important, .aw-ui[hidden], and aw-ui root collisions', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'ui-hygiene-fail-'));
    try {
      const webDir = join(tmp, 'apps', 'web', 'src', 'bad-panel');
      mkdirSync(webDir, { recursive: true });
      writeFileSync(
        join(webDir, 'boot.ts'),
        [
          'export function bad(doc: Document, cls: string): void {',
          "  const a = doc.createElement('div');",
          "  a.innerHTML = '<span>xss</span>';",
          "  a.outerHTML += '<div>xss</div>';",
          "  a.insertAdjacentHTML('beforeend', '<p>xss</p>');",
          '  const css = `',
          '    .aw-bad { display: block !important; }',
          '    .aw-ui[hidden] .aw-bad { display: none; }',
          '  `;',
          "  a.className = 'aw-ui aw-bad-hud';",
          "  const b = doc.createElement('div');",
          "  b.setAttribute('class', 'aw-bad-two aw-ui');",
          "  const c = doc.createElement('div');",
          `${'  c.className = `aw-ui $'}{cls}\`;`,
          "  const d = doc.createElement('div');",
          "  d.classList.add('aw-ui', 'aw-bad-four');",
          "  const e = doc.createElement('div');",
          "  e.className = 'aw-ui';",
          "  e.setAttribute('data-panel', 'bad-five');",
          "  const f = doc.createElement('div');",
          "  f.classList.add('aw-ui');",
          "  f.dataset.panel = 'bad-six';",
          '  void css;',
          '}',
        ].join('\n'),
      );

      const errors = checkUiHygiene(tmp, UI_HYGIENE_DIRS, { cssImportant: {}, awUiHidden: {} });
      expect(errors).toHaveLength(11);
      expect(errors.some((e) => e.includes(':3:') && e.includes('innerHTML'))).toBe(true);
      expect(errors.some((e) => e.includes(':4:') && e.includes('outerHTML'))).toBe(true);
      expect(errors.some((e) => e.includes(':5:') && e.includes('insertAdjacentHTML'))).toBe(true);
      expect(errors.some((e) => e.includes(':7:') && e.includes('!important'))).toBe(true);
      expect(errors.some((e) => e.includes(':8:') && e.includes('.aw-ui[hidden]'))).toBe(true);
      expect(errors.some((e) => e.includes(':10:') && e.includes("element 'a'"))).toBe(true);
      expect(errors.some((e) => e.includes(':12:') && e.includes("element 'b'"))).toBe(true);
      expect(errors.some((e) => e.includes(':14:') && e.includes("element 'c'"))).toBe(true);
      expect(errors.some((e) => e.includes(':16:') && e.includes("element 'd'"))).toBe(true);
      expect(errors.some((e) => e.includes(':18:') && e.includes("element 'e'"))).toBe(true);
      expect(errors.some((e) => e.includes(':21:') && e.includes("element 'f'"))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ratchets legacy !important and .aw-ui[hidden] allowlists to 0 entries and enforces cap logic', () => {
    expect(Object.keys(LEGACY_CSS_IMPORTANT_ALLOWLIST)).toEqual([]);
    expect(Object.keys(LEGACY_WEB_AW_UI_HIDDEN_ALLOWLIST)).toEqual([]);

    const tmp = mkdtempSync(join(tmpdir(), 'ui-hygiene-allow-'));
    try {
      const ecoDir = join(tmp, 'apps', 'web', 'src', 'ecology');
      const hubDir = join(tmp, 'apps', 'web', 'src', 'flag-hub');
      mkdirSync(ecoDir, { recursive: true });
      mkdirSync(hubDir, { recursive: true });

      writeFileSync(
        join(ecoDir, 'boot.ts'),
        [
          "const css1 = '.a { display: none !important; }';",
          "const css2 = '.b { opacity: 0 !important; }';",
        ].join('\n'),
      );
      writeFileSync(
        join(hubDir, 'boot.ts'),
        [
          "const q1 = doc.querySelector('.aw-ui[hidden]');",
          "const q2 = doc.querySelector('.aw-ui[hidden]');",
        ].join('\n'),
      );

      const errors = checkUiHygiene(tmp, UI_HYGIENE_DIRS, {
        cssImportant: { 'apps/web/src/ecology/boot.ts': 1 },
        awUiHidden: { 'apps/web/src/flag-hub/boot.ts': 1 },
      });
      expect(errors).toHaveLength(2);
      expect(
        errors.some(
          (e) => e.startsWith('apps/web/src/ecology/boot.ts:2:') && e.includes('!important'),
        ),
      ).toBe(true);
      expect(
        errors.some(
          (e) => e.startsWith('apps/web/src/flag-hub/boot.ts:2:') && e.includes('.aw-ui[hidden]'),
        ),
      ).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

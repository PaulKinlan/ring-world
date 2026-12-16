import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkNoAwUiHidden,
  LEGACY_AW_UI_HIDDEN_ALLOWLIST,
  NO_AW_UI_HIDDEN_DIRS,
} from './no-aw-ui-hidden.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

describe('checkNoAwUiHidden', () => {
  it('passes cleanly on the current repository (apps/web/src and packages/ui/src)', () => {
    expect(checkNoAwUiHidden(REPO_ROOT)).toEqual([]);
  });

  it('rejects .aw-ui[hidden] and bare [aria-modal="true"] in TS strings, templates, and CSS while ignoring comments and tests', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'no-aw-ui-hidden-'));
    try {
      const uiDir = join(tmp, 'packages', 'ui', 'src');
      const webDir = join(tmp, 'apps', 'web', 'src');
      mkdirSync(uiDir, { recursive: true });
      mkdirSync(webDir, { recursive: true });

      // Safe TS + CSS + comments + tests must pass.
      writeFileSync(
        join(uiDir, 'safe.ts'),
        [
          '// Never use .aw-ui[hidden] or bare [aria-modal="true"] in selectors.',
          '/* CSS comment: .aw-ui[hidden] { display: none; } */',
          'export const CSS = "html.aw-clean .pill, body:has(.aw-ui.aw-clean) .pill { display: none; }";',
          'export function isModal(doc: Document): boolean {',
          '  return doc.querySelector(\'[aria-modal="true"]:not([hidden])\') !== null;',
          '}',
        ].join('\n'),
      );
      writeFileSync(
        join(uiDir, 'safe.css'),
        '/* .aw-ui[hidden] comment */\nbody:has(.aw-ui.aw-clean) .hud { display: none; }\n',
      );
      writeFileSync(
        join(webDir, 'ignored.test.ts'),
        'const s = ".aw-ui[hidden]"; const m = "[aria-modal=\'true\']";\n',
      );

      // Bad TS + CSS must fail.
      writeFileSync(
        join(webDir, 'bad.ts'),
        [
          'export const CSS = `',
          '  .aw-ui[hidden] .hud { display: none; }',
          '`;',
          'export function check(doc: Document): boolean {',
          '  return doc.querySelector(\'[aria-modal="true"]\') !== null;',
          '}',
        ].join('\n'),
      );
      writeFileSync(join(webDir, 'bad.css'), '.aw-ui[hidden] .banner { opacity: 0; }\n');

      const errors = checkNoAwUiHidden(tmp, NO_AW_UI_HIDDEN_DIRS, {});
      expect(errors).toHaveLength(3);
      expect(
        errors.some((e) => e.startsWith('apps/web/src/bad.ts:2:') && e.includes('.aw-ui[hidden]')),
      ).toBe(true);
      expect(
        errors.some((e) => e.startsWith('apps/web/src/bad.ts:5:') && e.includes(':not([hidden])')),
      ).toBe(true);
      expect(
        errors.some((e) => e.startsWith('apps/web/src/bad.css:1:') && e.includes('.aw-ui[hidden]')),
      ).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ratchets LEGACY_AW_UI_HIDDEN_ALLOWLIST to 0 entries and enforces cap logic in synthetic checks', () => {
    expect(Object.keys(LEGACY_AW_UI_HIDDEN_ALLOWLIST)).toEqual([]);

    const tmp = mkdtempSync(join(tmpdir(), 'no-aw-ui-allow-'));
    try {
      const targetDir = join(tmp, 'apps', 'web', 'src', 'flag-hub');
      mkdirSync(targetDir, { recursive: true });
      writeFileSync(
        join(targetDir, 'boot.ts'),
        [
          "const ok = doc.querySelector('.aw-ui[hidden]');",
          "const extra = doc.querySelector('.aw-ui[hidden]');",
          'const bareModal = doc.querySelector(\'[aria-modal="true"]\');',
        ].join('\n'),
      );

      const errors = checkNoAwUiHidden(tmp, NO_AW_UI_HIDDEN_DIRS, {
        'apps/web/src/flag-hub/boot.ts': 1,
      });
      expect(errors).toHaveLength(2);
      expect(errors.some((e) => e.startsWith('apps/web/src/flag-hub/boot.ts:2:'))).toBe(true);
      expect(errors.some((e) => e.startsWith('apps/web/src/flag-hub/boot.ts:3:'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

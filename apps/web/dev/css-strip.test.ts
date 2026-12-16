import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isCssStripTargetId, stripCssLiteralsInSource, stripCssQuasi } from './css-strip.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

function collectUiAndWebSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      collectUiAndWebSources(full, out);
    } else if (isCssStripTargetId(full)) {
      out.push(full);
    }
  }
  return out;
}

describe('css-strip build plugin (#6868)', () => {
  it('matches only non-test, non-worker ui/web TS files without Vite query suffixes', () => {
    expect(isCssStripTargetId('/repo/packages/ui/src/style.ts')).toBe(true);
    expect(isCssStripTargetId('/repo/apps/web/src/skeleton/bare-launchers.ts')).toBe(true);
    expect(isCssStripTargetId('C:\\repo\\packages\\ui\\src\\mount.ts')).toBe(true);
    expect(isCssStripTargetId('/repo/packages/ui/src/style.test.ts')).toBe(false);
    expect(isCssStripTargetId('/repo/apps/web/src/vista-hunts/ui.browser.test.ts')).toBe(false);
    expect(isCssStripTargetId('/repo/apps/web/src/workers/sim.worker.ts')).toBe(false);
    expect(isCssStripTargetId('/repo/apps/web/src/main.ts?raw')).toBe(false);
    expect(isCssStripTargetId('/repo/packages/render/src/terrain/pass.ts')).toBe(false);
  });

  it('strips CSS block comments and indentation while keeping calc, @media, url, and quoted strings intact', () => {
    const input = `
export const SAMPLE_CSS: string = \`
  /* Top banner comment */
  .box {
    /* Multi-line
       comment block */
    width: calc(50dvw - 12px);
    padding: calc(1rem + 4px) 8px;
    margin: 10px/*glued*/20px;
    background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E/* inside url */%3C/svg%3E");
    content: "/* keep double */";
    --alt: '/* keep single */';
    --esc: "escaped \\"/* still quoted */\\" text";
  }

  @media (max-width: 560px) and (pointer: fine) or (hover: hover) {
    .box > i { color: #fff; } /* trailing comment */
  }
\`;
`;
    const out = stripCssLiteralsInSource(input);
    expect(out).not.toContain('Top banner comment');
    expect(out).not.toContain('Multi-line');
    expect(out).not.toContain('trailing comment');
    expect(out).toContain('width: calc(50dvw - 12px);');
    expect(out).toContain('padding: calc(1rem + 4px) 8px;');
    expect(out).toContain('margin: 10px 20px;');
    expect(out).toContain(
      'background: url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\'%3E/* inside url */%3C/svg%3E");',
    );
    expect(out).toContain('content: "/* keep double */";');
    expect(out).toContain("--alt: '/* keep single */';");
    expect(out).toContain('--esc: "escaped \\"/* still quoted */\\" text";');
    expect(out).toContain('@media (max-width: 560px) and (pointer: fine) or (hover: hover) {');
    expect(out).toContain('.box > i { color: #fff; }');
  });

  it('preserves boundary spacing and newlines across template interpolations without modifying JS strings or comments', () => {
    const interp = (name: string): string => `$` + `{${name}}`;
    const input = `
// const COMMENTED_OUT_CSS = \`  /* should not touch */  \`;
const SQL_TEMPLATE = \`
  /* preserved in non-CSS template */
  hello
\`;
const CLS = 'aw-notice';
const COLOR = '#ffd696';
export const FOO_CSS = \`
  /* header */
  .\${CLS} {
    color: \${COLOR};
    border: 1px solid \${COLOR};
  }

\${EXTRA_CSS}

  @media (forced-colors: active) {
    .\${CLS} { border-color: CanvasText; }
  }
\`;
`;
    const out = stripCssLiteralsInSource(input);
    expect(out).toContain('// const COMMENTED_OUT_CSS = `  /* should not touch */  `;');
    expect(out).toContain('/* preserved in non-CSS template */');
    expect(out).not.toContain('/* header */');
    expect(out).toContain(
      `.${interp('CLS')} {\ncolor: ${interp('COLOR')};\nborder: 1px solid ${interp('COLOR')};\n}\n${interp('EXTRA_CSS')}\n@media`,
    );
    expect(out).toContain(`.${interp('CLS')} { border-color: CanvasText; }`);
    expect(stripCssQuasi(' solid ', true, true)).toBe(' solid ');
    expect(stripCssQuasi(' {\n  top: 0;\n', true, false)).toBe(' {\ntop: 0;');
    expect(stripCssQuasi('\n  color: ', false, true)).toBe('color: ');
  });

  it('strips live packages/ui/src/style.ts cleanly with balanced braces and preserved @media/calc', () => {
    const stylePath = join(REPO_ROOT, 'packages/ui/src/style.ts');
    const original = readFileSync(stylePath, 'utf8');
    const stripped = stripCssLiteralsInSource(original);
    expect(stripped.length).toBeLessThan(original.length - 3000);
    expect(stripped).toContain(`$${'{MOBILE_PORTRAIT_CSS}'}`);
    expect(stripped).toContain('calc(0.875rem * var(--aw-sc))');
    expect(stripped).toContain('calc(100% - 24px - var(--aw-br-h, 0px))');
    expect(stripped).toContain('@media (min-width: 641px) and (max-height: 760px) {');
    expect(stripped).not.toContain('HUD ladder (#4734)');

    const openBraces = (stripped.match(/\{/g) ?? []).length;
    const closeBraces = (stripped.match(/\}/g) ?? []).length;
    expect(openBraces).toBe(closeBraces);
  });

  it('strips every live UI and web CSS file without syntax errors or unbalanced braces', () => {
    const files = [
      ...collectUiAndWebSources(join(REPO_ROOT, 'packages/ui/src')),
      ...collectUiAndWebSources(join(REPO_ROOT, 'apps/web/src')),
    ];
    expect(files.length).toBeGreaterThan(50);

    let changedCount = 0;
    let totalSaved = 0;
    for (const file of files) {
      const original = readFileSync(file, 'utf8');
      const stripped = stripCssLiteralsInSource(original);
      if (stripped !== original) {
        changedCount++;
        totalSaved += original.length - stripped.length;
        const openBraces = (stripped.match(/\{/g) ?? []).length;
        const closeBraces = (stripped.match(/\}/g) ?? []).length;
        expect(openBraces, `${file} brace balance`).toBe(closeBraces);
      }
    }
    expect(changedCount).toBeGreaterThan(40);
    expect(totalSaved).toBeGreaterThan(15_000);
  });
});

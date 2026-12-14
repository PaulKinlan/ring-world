import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkNoModelNames, findModelNameViolations } from './no-model-names.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

// Construct synthetic model strings at runtime so this test file stays clean of literal tokens.
const HYD = `${'hydro'}${'gen'}`;
const GEM = `${'gem'}${'ini'}`;
const CLA = `${'cla'}${'ude'}`;
const OP = `${'op'}${'us'}`;
const SON = `${'son'}${'net'}`;
const FAB = `${'fab'}${'le'}`;
const GP = `${'g'}${'pt'}`;
const NE = `${'ne'}${'on'}`;
const AST = `${'as'}${'tra'}`;

function gitIn(cwd: string, args: string[]): void {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
}

describe('no-model-names guard', () => {
  it('passes cleanly on the live repository docs/log/** and commit range', () => {
    expect(checkNoModelNames(REPO_ROOT)).toEqual([]);
  });

  it('detects forbidden model identifiers while allowing technical terms and tool-only tags', () => {
    const badSamples = [
      `[antigravity ${GEM}-4-${NE}-high]`,
      `[antigravity light ${HYD}-l-tf-xhigh]`,
      `Author: [${CLA} ${OP}-5.5-high]`,
      `Tool: ${CLA} (${FAB} 5.2)`,
      `[fleet gh-123 ${GP}-6.3 ${AST}]`,
      `${GEM}-pro / ${GEM}-flash`,
      `${CLA} (${SON} 5.5)`,
    ];
    for (const sample of badSamples) {
      expect(findModelNameViolations(sample).length).toBeGreaterThan(0);
    }

    const okSamples = [
      '[antigravity (light)]',
      '[claude planning]',
      'Tool: Claude Code, Codex, Fleet',
      `Upgraded ${NE} HUD arcs and ARM ${NE.toUpperCase()} SIMD lanes`,
      `Chrome Built-in AI ${GEM} Nano and DEFAULT_NANO_BANANA_MODEL = '${GEM}-3.1-flash-image-preview'`,
      `https://${CLA}-deploy-pipeline-1234-arcward.workers.dev/`,
    ];
    for (const sample of okSamples) {
      expect(findModelNameViolations(sample)).toEqual([]);
    }
  });

  it('flags model identifiers in synthetic docs/log/** and degrades gracefully without origin/main', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'no-model-names-'));
    try {
      const logDir = join(tmp, 'docs/log');
      mkdirSync(logDir, { recursive: true });
      writeFileSync(join(logDir, 'clean.md'), '# Clean Log\n- **Tool:** `[antigravity]`\n', 'utf8');
      writeFileSync(
        join(logDir, 'bad.md'),
        `# Bad Log\n- **Tool:** \`[antigravity ${GEM}-4-${HYD}]\`\n`,
        'utf8',
      );
      const errs = checkNoModelNames(tmp);
      expect(errs.length).toBe(1);
      expect(errs[0]).toContain('docs/log/bad.md:2');
      expect(errs[0]).toContain(`${GEM}-4-${HYD}`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('flags forbidden model identifiers in commit messages ahead of origin/main', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'no-model-names-git-'));
    try {
      gitIn(tmp, ['init', '-b', 'main']);
      gitIn(tmp, ['config', 'user.email', 'test@example.com']);
      gitIn(tmp, ['config', 'user.name', 'Test']);
      writeFileSync(join(tmp, 'README.md'), 'init\n', 'utf8');
      gitIn(tmp, ['add', 'README.md']);
      gitIn(tmp, ['commit', '-m', 'chore: initial']);
      gitIn(tmp, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);

      writeFileSync(join(tmp, 'a.txt'), 'clean\n', 'utf8');
      gitIn(tmp, ['add', 'a.txt']);
      gitIn(tmp, ['commit', '-m', 'fix: clean commit [antigravity]']);
      expect(checkNoModelNames(tmp)).toEqual([]);

      writeFileSync(join(tmp, 'b.txt'), 'bad\n', 'utf8');
      gitIn(tmp, ['add', 'b.txt']);
      gitIn(tmp, ['commit', '-m', `fix: bad commit [${CLA} ${OP}-5.5]`]);
      const errs = checkNoModelNames(tmp);
      expect(errs.length).toBe(1);
      expect(errs[0]).toContain('no-model-names: commit');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

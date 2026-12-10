import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseModelsCliArgs, runModelsCli } from './cli.ts';

function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'arcward-models-cli-unit-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

describe('parseModelsCliArgs & runModelsCli', () => {
  it('returns help for empty, -h, or --help invocations', () => {
    expect(parseModelsCliArgs([])).toEqual({ subcommand: 'help' });
    expect(parseModelsCliArgs(['-h'])).toEqual({ subcommand: 'help' });
    expect(parseModelsCliArgs(['--help'])).toEqual({ subcommand: 'help' });
  });

  it('rejects non-array argv, non-string entries, and unknown subcommands or options', () => {
    expect(() => parseModelsCliArgs(null as unknown as string[])).toThrow(/array of strings/);
    expect(() => parseModelsCliArgs(['import', 123 as unknown as string])).toThrow(
      /must be a string/,
    );
    expect(() => parseModelsCliArgs(['export'])).toThrow(/unknown subcommand/);
    expect(() => parseModelsCliArgs(['check', '--bogus'])).toThrow(/unknown option/);
    expect(() => parseModelsCliArgs(['check', 'extra'])).toThrow(/unexpected positional/);
  });

  it('rejects whitespace-only flag values, empty --materials, and subcommand-mismatched options', () => {
    for (const flag of ['--id', '--kind', '--licence', '--license', '--export', '--dir', '--out']) {
      expect(() => parseModelsCliArgs(['import', 'gen.ts', flag, '   '])).toThrow(
        `${flag} requires a value`,
      );
    }
    expect(() => parseModelsCliArgs(['import', 'gen.ts', '--materials', ' , , '])).toThrow(
      /at least one material name/,
    );
    expect(() => parseModelsCliArgs(['import', '   '])).toThrow(/must not be empty/);
    expect(() => parseModelsCliArgs(['import', 'gen.ts', '--write'])).toThrow(
      /only valid for 'check'/,
    );
    expect(() => parseModelsCliArgs(['check', '--id', 'prop/a'])).toThrow(
      /only valid for 'import'/,
    );
    expect(() => parseModelsCliArgs(['check', '--kind', 'prop'])).toThrow(
      /only valid for 'import'/,
    );
  });

  it('coerces safe integers on --arg including negatives while keeping unsafe integers as strings', () => {
    const parsed = parseModelsCliArgs([
      'import',
      'gen.ts',
      '--arg',
      '-42',
      '--arg',
      '0',
      '--arg',
      '99999999999999999999',
      '--arg',
      '',
    ]);
    expect(parsed.generatorArgs).toEqual([-42, 0, '99999999999999999999', '']);
  });

  it('validates repoRoot, missing required import flags, and supports check --write', async () => {
    const badRoot = await runModelsCli(['check'], '   ');
    expect(badRoot.code).toBe(1);
    expect(badRoot.stderr[0]).toContain('repoRoot');

    const help = await runModelsCli(['--help'], '/tmp');
    expect(help.code).toBe(0);
    expect(help.stdout[0]).toBe('Usage:');

    const missingPath = await runModelsCli(['import'], '/tmp');
    expect(missingPath.code).toBe(1);
    expect(missingPath.stderr[0]).toContain('missing <generator.ts | source.glb>');

    const missingId = await runModelsCli(['import', 'gen.ts'], '/tmp');
    expect(missingId.code).toBe(1);
    expect(missingId.stderr[0]).toContain('missing required --id');

    const badKind = await runModelsCli(
      ['import', 'gen.ts', '--id', 'prop/a', '--kind', 'bad'],
      '/tmp',
    );
    expect(badKind.code).toBe(1);
    expect(badKind.stderr[0]).toContain('missing or invalid --kind');

    const missingLic = await runModelsCli(
      ['import', 'gen.ts', '--id', 'prop/a', '--kind', 'prop'],
      '/tmp',
    );
    expect(missingLic.code).toBe(1);
    expect(missingLic.stderr[0]).toContain('missing required --licence');

    await withTempDir(async (root) => {
      const modelsDir = join(root, 'assets', 'models');
      mkdirSync(modelsDir, { recursive: true });
      const writeRes = await runModelsCli(['check', '--dir', modelsDir, '--write'], root);
      expect(writeRes.code).toBe(0);
      expect(existsSync(join(modelsDir, 'manifest.json'))).toBe(true);
      expect(JSON.parse(readFileSync(join(modelsDir, 'manifest.json'), 'utf8')).models).toEqual([]);
      writeFileSync(join(modelsDir, 'manifest.json'), '{}\n');
      const failRes = await runModelsCli(['check', '--dir', modelsDir], root);
      expect(failRes.code).toBe(1);
    });
  });
});

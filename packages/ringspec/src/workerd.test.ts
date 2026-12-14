// End-to-end Cloudflare Workers (`workerd`) verification for `#878`:
// 1. Bundles a Worker importing `@arcward/ringspec` through `wrangler` (esbuild + `workerd`
//    condition) and executes it inside the real local `workerd` runtime, asserting bit-exact
//    parity with Node across all presets and golden ring-spec cases.
// 2. Verifies TypeScript typechecking under `"customConditions": ["workerd"]` (with minimal `node` +
//    `@webgpu/types` types, matching the collector's workerd setup without `@cloudflare/workers-types`)
//    reports zero errors when importing `@arcward/ringspec` (no `import.meta.glob` or DOM errors).
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { unstable_startWorker } from 'wrangler';
import { goldenCases } from './golden-cases.ts';
import { presets, ringKey, ringSpecFromName, sectorSizeM } from './index.ts';

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const ringspecEntry = resolve(here, 'index.ts');
const goldenEntry = resolve(here, 'golden-cases.ts');
const tscBin = join(repoRoot, 'node_modules', '.bin', 'tsc');

describe('@arcward/ringspec in Cloudflare workerd (#878)', () => {
  it('bundles via wrangler and produces bit-exact ring specs inside real workerd', {
    timeout: 30_000,
  }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arcward-ringspec-workerd-'));
    let worker: Awaited<ReturnType<typeof unstable_startWorker>> | undefined;
    try {
      const entry = join(dir, 'worker.ts');
      const config = join(dir, 'wrangler.jsonc');
      writeFileSync(
        entry,
        [
          `import { presets, ringKey, ringSpecFromName, sectorSizeM } from ${JSON.stringify(ringspecEntry)};`,
          `import { goldenCases } from ${JSON.stringify(goldenEntry)};`,
          'export default {',
          '  fetch() {',
          '    const named = ringSpecFromName("amber-hollow");',
          '    const payload = {',
          '      golden: goldenCases(),',
          '      presetNames: Object.keys(presets).sort(),',
          '      amberHollowKey: ringKey(named.spec),',
          '      amberHollowSectorM: sectorSizeM(named.spec),',
          '    };',
          '    return new Response(JSON.stringify(payload), {',
          '      headers: { "content-type": "application/json" },',
          '    });',
          '  },',
          '};',
          '',
        ].join('\n'),
      );
      writeFileSync(
        config,
        JSON.stringify(
          {
            name: 'arcward-ringspec-workerd-test',
            main: entry,
            compatibility_date: '2026-08-15',
          },
          null,
          2,
        ),
      );

      worker = await unstable_startWorker({
        config,
        dev: {
          server: { hostname: '127.0.0.1', port: 0 },
          inspector: false,
          logLevel: 'error',
          watch: false,
        },
      });
      await worker.ready;
      const res = await worker.fetch('http://example.com/');
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        golden: ReturnType<typeof goldenCases>;
        presetNames: string[];
        amberHollowKey: string;
        amberHollowSectorM: number;
      };

      const nodeNamed = ringSpecFromName('amber-hollow');
      expect(body.golden).toEqual(goldenCases());
      expect(body.presetNames).toEqual(Object.keys(presets).sort());
      expect(body.amberHollowKey).toBe(ringKey(nodeNamed.spec));
      expect(body.amberHollowSectorM).toBe(sectorSizeM(nodeNamed.spec));
    } finally {
      await worker?.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('typechecks cleanly under customConditions: ["workerd"] without @cloudflare/workers-types', {
    timeout: 30_000,
  }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arcward-ringspec-workerd-tsc-'));
    try {
      const entry = join(dir, 'worker.ts');
      const tsconfig = join(dir, 'tsconfig.json');
      writeFileSync(
        entry,
        [
          `import { presets, ringKey, ringSpecFromName, sectorSizeM } from ${JSON.stringify(ringspecEntry)};`,
          'export default {',
          '  fetch(_req: Request): Response {',
          '    const { spec } = ringSpecFromName("amber-hollow", presets["amber-hollow"]);',
          '    return new Response(ringKey(spec) + ":" + String(sectorSizeM(spec)));',
          '  },',
          '};',
          '',
        ].join('\n'),
      );
      writeFileSync(
        tsconfig,
        JSON.stringify(
          {
            extends: join(repoRoot, 'tsconfig.base.json'),
            include: [entry],
            compilerOptions: {
              lib: ['ES2023', 'DOM'],
              customConditions: ['workerd'],
              typeRoots: [join(repoRoot, 'node_modules/@types'), join(repoRoot, 'node_modules')],
              types: ['node', '@webgpu/types'],
            },
          },
          null,
          2,
        ),
      );
      const { stdout, stderr } = await run(tscBin, ['--noEmit', '-p', tsconfig], {
        cwd: repoRoot,
      });
      expect(stdout).toBe('');
      expect(stderr).toBe('');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

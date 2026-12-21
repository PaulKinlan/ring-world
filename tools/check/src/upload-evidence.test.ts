import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildSnippet,
  type CommandRunner,
  executeEvidenceUpload,
  formatEvidenceReport,
  parseUploadArgs,
  planEvidenceUploads,
  USAGE_TEXT,
} from './upload-evidence.ts';

const CLI_PATH = resolve(import.meta.dirname, 'upload-evidence-cli.ts');

describe('upload-evidence helper (#5306)', () => {
  it('plans deterministic R2 dry-run uploads with content-hashed keys and markdown image snippets', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'upload-evidence-r2-'));
    try {
      const pngPath = join(tmp, 'water-house approach.png');
      writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

      const opts = parseUploadArgs(
        [
          pngPath,
          '--target',
          'r2',
          '--bucket',
          'arcward-evidence',
          '--public-url',
          'https://evidence.arcward.app/',
          '--issue',
          '5306',
          '--date',
          '2026-12-19',
          '--dry-run',
        ],
        {},
      );
      expect(opts.target).toBe('r2');
      expect(opts.dryRun).toBe(true);

      const plans = planEvidenceUploads(opts);
      expect(plans).toHaveLength(1);
      const plan = plans[0];
      if (!plan) throw new Error('expected one plan');
      expect(plan.mimeType).toBe('image/png');
      expect(plan.isImage).toBe(true);
      expect(plan.objectKey).toMatch(
        /^evidence\/2026-12-19\/issue-5306\/[0-9a-f]{8}-water-house-approach\.png$/,
      );
      expect(plan.url).toBe(`https://evidence.arcward.app/${plan.objectKey}`);
      expect(plan.command?.args).toContain('r2');
      expect(plan.command?.args).toContain('object');
      expect(plan.command?.args).toContain('put');
      expect(plan.command?.args).toContain(`arcward-evidence/${plan.objectKey}`);
      expect(plan.command?.args).toContain('--content-type');
      expect(plan.command?.args).toContain('image/png');
      expect(plan.command?.args).toContain('--remote');

      let runnerCalls = 0;
      const fakeRunner: CommandRunner = () => {
        runnerCalls++;
        return { status: 0, stdout: 'ok', stderr: '' };
      };
      const dryResult = executeEvidenceUpload(plan, { dryRun: true, runner: fakeRunner });
      expect(runnerCalls).toBe(0);
      expect(dryResult.uploaded).toBe(false);
      expect(dryResult.dryRun).toBe(true);
      expect(dryResult.markdown).toBe(`![water house approach](${plan.url})`);
      expect(buildSnippet(plan)).toBe(dryResult.markdown);

      const report = formatEvidenceReport([dryResult], true);
      expect(report).toContain('[dry-run]');
      expect(report).toContain('r2 object put');
      expect(report).toContain(dryResult.markdown);

      const liveResult = executeEvidenceUpload(plan, { dryRun: false, runner: fakeRunner });
      expect(runnerCalls).toBe(1);
      expect(liveResult.uploaded).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('supports github-release dry-run video uploads and pr-guide fallback', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'upload-evidence-modes-'));
    try {
      const webmPath = join(tmp, 'flyover-60fps.webm');
      writeFileSync(webmPath, Buffer.alloc(2048, 0x42));

      const relOpts = parseUploadArgs(
        [webmPath, '--release', 'evidence-2026-12', '--alt', 'Flyover 60fps clip', '--dry-run'],
        {},
      );
      expect(relOpts.target).toBe('github-release');
      const [relPlan] = planEvidenceUploads(relOpts);
      if (!relPlan) throw new Error('expected release plan');
      expect(relPlan.mimeType).toBe('video/webm');
      expect(relPlan.isImage).toBe(false);
      expect(relPlan.url).toBe(
        'https://github.com/PaulKinlan/ring-world/releases/download/evidence-2026-12/flyover-60fps.webm',
      );
      expect(relPlan.command?.bin).toBe('gh');
      expect(relPlan.command?.args).toEqual([
        'release',
        'upload',
        'evidence-2026-12',
        relPlan.absPath,
        '--repo',
        'PaulKinlan/ring-world',
        '--clobber',
      ]);
      const relRes = executeEvidenceUpload(relPlan, { dryRun: true });
      expect(relRes.markdown).toContain('[Flyover 60fps clip (2.0 KiB, sha256:');
      expect(relRes.markdown).toContain(relPlan.url);

      // Default pr-guide mode when neither bucket nor release is configured.
      const guideOpts = parseUploadArgs([webmPath], {});
      expect(guideOpts.target).toBe('pr-guide');
      const [guidePlan] = planEvidenceUploads(guideOpts);
      if (!guidePlan) throw new Error('expected pr-guide plan');
      expect(guidePlan.command).toBeUndefined();
      expect(guidePlan.guidance).toContain('github.com/user-attachments');
      const guideRes = executeEvidenceUpload(guidePlan, { dryRun: false });
      expect(guideRes.uploaded).toBe(false);
      expect(formatEvidenceReport([guideRes], false)).toContain('[pr-guide]');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('reads R2 env vars, defaults --target r2 to arcward-evidence, and leaves custom buckets without public URL flagged', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'upload-evidence-env-'));
    try {
      const pngPath = join(tmp, 'env-check.png');
      writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

      const envOpts = parseUploadArgs([pngPath, '--date', '2026-12-20'], {
        ARCWARD_EVIDENCE_R2_BUCKET: 'arcward-evidence',
        ARCWARD_EVIDENCE_PUBLIC_URL: 'https://pub-035e201dad5f449a9daf97ee66913182.r2.dev/',
      });
      expect(envOpts.target).toBe('r2');
      expect(envOpts.bucket).toBe('arcward-evidence');
      expect(envOpts.publicUrl).toBe('https://pub-035e201dad5f449a9daf97ee66913182.r2.dev');
      const [envPlan] = planEvidenceUploads(envOpts);
      if (!envPlan) throw new Error('expected env R2 plan');
      expect(envPlan.urlNeedsPublicBase).toBe(false);
      expect(envPlan.url).toMatch(
        /^https:\/\/pub-035e201dad5f449a9daf97ee66913182\.r2\.dev\/evidence\/2026-12-20\/misc\/[0-9a-f]{8}-env-check\.png$/,
      );
      expect(envPlan.command?.args).toContain(`arcward-evidence/${envPlan.objectKey}`);
      expect(envPlan.command?.args).toContain('--remote');

      const defaultOpts = parseUploadArgs([pngPath, '--target', 'r2', '--date', '2026-12-20'], {});
      expect(defaultOpts.bucket).toBe('arcward-evidence');
      expect(defaultOpts.publicUrl).toBe('https://pub-035e201dad5f449a9daf97ee66913182.r2.dev');
      const [defaultPlan] = planEvidenceUploads(defaultOpts);
      if (!defaultPlan) throw new Error('expected default R2 plan');
      expect(defaultPlan.urlNeedsPublicBase).toBe(false);
      expect(defaultPlan.url).toBe(envPlan.url);

      const customOpts = parseUploadArgs(
        [pngPath, '--bucket', 'other-bucket', '--date', '2026-12-20'],
        {},
      );
      expect(customOpts.target).toBe('r2');
      expect(customOpts.bucket).toBe('other-bucket');
      expect(customOpts.publicUrl).toBeUndefined();
      const [customPlan] = planEvidenceUploads(customOpts);
      if (!customPlan) throw new Error('expected custom bucket plan');
      expect(customPlan.urlNeedsPublicBase).toBe(true);
      expect(customPlan.url).toMatch(/^r2:\/\/other-bucket\//);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects unsafe options, bad URLs, and failing upload commands', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'upload-evidence-sec-'));
    try {
      const f = join(tmp, 'shot.png');
      writeFileSync(f, Buffer.from([1, 2, 3]));

      expect(() => parseUploadArgs([f, '--bucket', '-evil'], {})).toThrow(/Missing value|Invalid/);
      expect(() => parseUploadArgs([f, '--prefix', '../escape'], {})).toThrow(/Invalid --prefix/);
      expect(() =>
        parseUploadArgs([f, '--bucket', 'ok', '--public-url', 'javascript:alert(1)'], {}),
      ).toThrow(/https:\/\/ or http:\/\//);
      expect(() => parseUploadArgs([], {})).toThrow(/Provide at least one local file/);
      expect(USAGE_TEXT).toContain('docs/ops/evidence-hosting.md');

      const opts = parseUploadArgs([f, '--bucket', 'arcward-evidence'], {});
      const [plan] = planEvidenceUploads(opts);
      if (!plan) throw new Error('expected R2 plan');
      const failingRunner: CommandRunner = () => ({ status: 1, stdout: '', stderr: 'auth failed' });
      expect(() => executeEvidenceUpload(plan, { dryRun: false, runner: failingRunner })).toThrow(
        /auth failed/,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('runs the CLI end-to-end with --dry-run --json', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'upload-evidence-cli-'));
    try {
      const f = join(tmp, 'frame.png');
      writeFileSync(f, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

      const res = spawnSync(
        process.execPath,
        [
          CLI_PATH,
          f,
          '--target',
          'r2',
          '--bucket',
          'arcward-evidence',
          '--public-url',
          'https://evidence.arcward.app',
          '--date',
          '2026-12-19',
          '--dry-run',
          '--json',
        ],
        { encoding: 'utf8' },
      );
      expect(res.status).toBe(0);
      const parsed = JSON.parse(res.stdout) as Array<{
        dryRun: boolean;
        uploaded: boolean;
        markdown: string;
      }>;
      expect(parsed).toHaveLength(1);
      expect(parsed[0]?.dryRun).toBe(true);
      expect(parsed[0]?.uploaded).toBe(false);
      expect(parsed[0]?.markdown).toMatch(
        /^!\[frame\]\(https:\/\/evidence\.arcward\.app\/evidence\/2026-12-19\/misc\/[0-9a-f]{8}-frame\.png\)$/,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

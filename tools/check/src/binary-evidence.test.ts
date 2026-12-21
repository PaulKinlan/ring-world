import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type BinaryEvidenceAllowlist,
  checkBinaryEvidence,
  DOCS_MEDIA_EXTENSIONS,
  isBinaryFile,
  LEGACY_BINARY_EVIDENCE_ALLOWLIST,
  MAX_BINARY_BYTES,
} from './binary-evidence.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

const EMPTY_ALLOWLIST: BinaryEvidenceAllowlist = {
  frozenOn: 'test',
  docsMedia: [],
  largeBinaries: {},
};

function writeBytes(path: string, bytes: Uint8Array | string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, bytes);
}

function gitIn(cwd: string, args: string[]): void {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
}

describe('binary-evidence guard (#5306)', () => {
  it('passes cleanly on the live repository with the frozen legacy allowlist', () => {
    expect(checkBinaryEvidence(REPO_ROOT)).toEqual([]);
  });

  it('keeps the frozen allowlist sorted and well-formed', () => {
    expect(LEGACY_BINARY_EVIDENCE_ALLOWLIST.frozenOn).toMatch(/^[0-9a-f]{7,40}$/);
    const sorted = [...LEGACY_BINARY_EVIDENCE_ALLOWLIST.docsMedia].sort();
    expect(LEGACY_BINARY_EVIDENCE_ALLOWLIST.docsMedia).toEqual(sorted);
    for (const [rel, cap] of Object.entries(LEGACY_BINARY_EVIDENCE_ALLOWLIST.largeBinaries)) {
      expect(rel.startsWith('assets/')).toBe(false);
      expect(Number.isInteger(cap) && cap > MAX_BINARY_BYTES).toBe(true);
    }
    expect(DOCS_MEDIA_EXTENSIONS.has('.png')).toBe(true);
    expect(DOCS_MEDIA_EXTENSIONS.has('.webm')).toBe(true);
  });

  it('rejects new binary media under docs/** with actionable upload-helper guidance', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'binary-evidence-docs-'));
    try {
      const shot = join(tmp, 'docs/log/2026-12-19-demo/shot.png');
      const clip = join(tmp, 'docs/design/capture.WEBM');
      writeBytes(shot, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      writeBytes(clip, Buffer.alloc(1024, 0x00));
      writeBytes(join(tmp, 'docs/log/2026-12-19-demo.md'), '# Clean markdown log\n');

      const errs = checkBinaryEvidence(tmp, { allowlist: EMPTY_ALLOWLIST });
      expect(errs).toHaveLength(2);
      expect(errs[0]).toContain('docs/design/capture.WEBM');
      expect(errs[0]).toContain('upload-evidence-cli.ts');
      expect(errs[0]).toContain('docs/ops/evidence-hosting.md');
      expect(errs[1]).toContain('docs/log/2026-12-19-demo/shot.png');
      expect(errs[1]).toContain('new binary media file under docs/');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects new binary files > 1 MiB outside assets/** while allowing assets/*.glb and large plain text', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'binary-evidence-large-'));
    try {
      const overThreshold = 2048;
      const smallMax = 1024;
      const binaryBuf = Buffer.alloc(overThreshold, 0);
      const textBuf = Buffer.from('a'.repeat(overThreshold), 'utf8');

      writeBytes(join(tmp, 'packages/render/scratch/blob.bin'), binaryBuf);
      writeBytes(join(tmp, 'tools/misc/raw-dump'), binaryBuf);
      writeBytes(join(tmp, 'assets/models/skimmer.glb'), binaryBuf);
      writeBytes(join(tmp, 'packages/content/large-text.json'), textBuf);

      expect(isBinaryFile(join(tmp, 'tools/misc/raw-dump'))).toBe(true);
      expect(isBinaryFile(join(tmp, 'packages/content/large-text.json'))).toBe(false);

      const errs = checkBinaryEvidence(tmp, {
        maxBinaryBytes: smallMax,
        allowlist: EMPTY_ALLOWLIST,
      });
      expect(errs).toHaveLength(2);
      expect(errs[0]).toContain('packages/render/scratch/blob.bin');
      expect(errs[0]).toContain('outside assets/');
      expect(errs[0]).toContain('.glb');
      expect(errs[0]).toContain('docs/ops/evidence-hosting.md');
      expect(errs[1]).toContain('tools/misc/raw-dump');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('permits frozen legacy allowlisted entries unchanged and blocks growth beyond frozen caps', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'binary-evidence-allowlist-'));
    try {
      const smallMax = 1024;
      const allowlist: BinaryEvidenceAllowlist = {
        frozenOn: 'deadbeef',
        docsMedia: ['docs/log/legacy/ok.png', 'docs/log/legacy/big.webm'],
        largeBinaries: {
          'docs/log/legacy/big.webm': 2000,
          'tools/bench/visual/baselines/hardware/ref.png': 2500,
        },
      };

      writeBytes(join(tmp, 'docs/log/legacy/ok.png'), Buffer.alloc(512, 0));
      writeBytes(join(tmp, 'docs/log/legacy/big.webm'), Buffer.alloc(2000, 0));
      writeBytes(join(tmp, 'tools/bench/visual/baselines/hardware/ref.png'), Buffer.alloc(2500, 0));

      expect(checkBinaryEvidence(tmp, { maxBinaryBytes: smallMax, allowlist })).toEqual([]);

      // Growing a frozen legacy binary beyond its cap must fail.
      writeBytes(join(tmp, 'tools/bench/visual/baselines/hardware/ref.png'), Buffer.alloc(2501, 0));
      writeBytes(join(tmp, 'docs/log/legacy/big.webm'), Buffer.alloc(2001, 0));

      const errs = checkBinaryEvidence(tmp, { maxBinaryBytes: smallMax, allowlist });
      expect(errs).toHaveLength(2);
      expect(errs[0]).toContain('docs/log/legacy/big.webm');
      expect(errs[0]).toContain('frozen cap');
      expect(errs[1]).toContain('tools/bench/visual/baselines/hardware/ref.png');
      expect(errs[1]).toContain('frozen cap');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('scans tracked and untracked non-ignored files in git repositories while respecting .gitignore', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'binary-evidence-git-'));
    try {
      gitIn(tmp, ['init', '-b', 'main']);
      gitIn(tmp, ['config', 'user.email', 'test@example.com']);
      gitIn(tmp, ['config', 'user.name', 'Test']);

      writeBytes(join(tmp, '.gitignore'), 'ignored-media/\n');
      writeBytes(join(tmp, 'ignored-media/scratch.bin'), Buffer.alloc(2048, 0));
      writeBytes(join(tmp, 'docs/log/new-shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      gitIn(tmp, ['add', '.gitignore']);
      gitIn(tmp, ['commit', '-m', 'chore: init']);

      const errs = checkBinaryEvidence(tmp, {
        maxBinaryBytes: 1024,
        allowlist: EMPTY_ALLOWLIST,
      });
      expect(errs).toHaveLength(1);
      expect(errs[0]).toContain('docs/log/new-shot.png');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

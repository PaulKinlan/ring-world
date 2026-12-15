import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { auditTestMigrationBlockers } from './blocker-audit.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../../..');

describe('dependency-parity bench & audit (#6502)', () => {
  it('audits real repo test counts and exercised browser APIs without mutating the workspace', () => {
    const audit = auditTestMigrationBlockers(REPO_ROOT);
    assert.ok(audit.counts.browserTestFiles >= 450);
    assert.ok(audit.counts.nodeTestFiles >= 1600);
    assert.ok(
      audit.browserTestAudit.mentionVitestBrowser >= audit.browserTestAudit.importVitestBrowser,
    );
    assert.equal(audit.browserTestAudit.exercisedApis.pageLocatorFiles, 0);
    assert.equal(audit.browserTestAudit.exercisedApis.pageGetByFiles, 0);
    assert.equal(audit.browserTestAudit.exercisedApis.expectElementFiles, 0);
    assert.equal(audit.browserTestAudit.exercisedApis.grantPermissionsExercised, 0);
    assert.equal(audit.playwrightScriptsAudit.gpuChecksTotal, 29);
    assert.equal(audit.playwrightScriptsAudit.gpuChecksImportPlaywright, 23);
    assert.equal(audit.playwrightScriptsAudit.traceUsesLaunchAndCdp, true);
    assert.equal(audit.playwrightScriptsAudit.collectorCspUsesNodeTestAndPlaywright, true);
  });

  it('rejects unsupported .wgsl?raw import in bare node:test mode', () => {
    const loader = resolve(import.meta.dirname, 'node-loader.mjs');
    const childEnv = { ...process.env, ARCWARD_NODE_PARITY_RAW: '0' };
    delete childEnv.NODE_TEST_CONTEXT;
    const res = spawnSync(
      'node',
      ['--import', loader, '--test', 'packages/render/src/groundcover/season.test.ts'],
      {
        cwd: REPO_ROOT,
        env: childEnv,
        encoding: 'utf8',
      },
    );
    assert.notEqual(res.status, 0);
    assert.match(`${res.stdout}\n${res.stderr}`, /ERR_UNKNOWN_FILE_EXTENSION/);
  });
});

// Zero-dependency static and exercised-usage audit of test suites and browser blockers (#6502).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

export interface ParityBlockerAudit {
  readonly counts: {
    readonly totalTestFiles: number;
    readonly nodeTestFiles: number;
    readonly browserTestFiles: number;
    readonly workerTestFiles: number;
    readonly collectorBrowserScripts: number;
    readonly gpuCheckScripts: number;
    readonly traceFiles: number;
    readonly vitestConfigFiles: number;
  };
  readonly nodeSuiteAudit: {
    readonly viFnFiles: number;
    readonly viSpyOnFiles: number;
    readonly viTimersFiles: number;
    readonly viMockFiles: number;
    readonly viStubFiles: number;
    readonly rawImportTestFiles: number;
    readonly workerImportTestFiles: number;
    readonly urlImportTestFiles: number;
    readonly importMetaGlobTestFiles: number;
    readonly domGlobalTestFiles: number;
    readonly testTsEnumFiles: number;
    readonly testCtorParamPropFiles: number;
    readonly srcRawImports: number;
    readonly srcWorkerImports: number;
    readonly srcUrlImports: number;
    readonly srcImportMetaGlobFiles: number;
    readonly srcImportMetaEnvFiles: number;
    readonly srcTsEnumFiles: number;
    readonly srcCtorParamPropFiles: readonly string[];
  };
  readonly browserTestAudit: {
    readonly mentionVitestBrowser: number;
    readonly importVitestBrowser: number;
    readonly commentOnlyVitestBrowser: readonly string[];
    readonly exercisedApis: {
      readonly pageViewportFiles: number;
      readonly userEventFiles: number;
      readonly userEventMethods: readonly string[];
      readonly commandsFiles: number;
      readonly commandNames: readonly string[];
      readonly serverImportFiles: number;
      readonly pageLocatorFiles: number;
      readonly pageGetByFiles: number;
      readonly expectElementFiles: number;
      readonly pageScreenshotFiles: number;
      readonly grantPermissionsTextMatches: number;
      readonly grantPermissionsExercised: number;
      readonly evaluateTextMatches: number;
      readonly playwrightPageEvaluateExercised: number;
    };
  };
  readonly playwrightScriptsAudit: {
    readonly gpuChecksTotal: number;
    readonly gpuChecksTextMention: number;
    readonly gpuChecksImportPlaywright: number;
    readonly gpuChecksChromiumLaunch: number;
    readonly gpuChecksScreenshot: number;
    readonly gpuChecksWaitForFunction: number;
    readonly gpuChecksWebgpu: number;
    readonly gpuChecksNewCdpSession: number;
    readonly traceUsesLaunchAndCdp: boolean;
    readonly collectorCspUsesNodeTestAndPlaywright: boolean;
  };
  readonly provisioningAndRuntime: {
    readonly isolationHeadersRequired: boolean;
    readonly vitestClientConnectPatched: boolean;
    readonly openReliabilityIssues: readonly string[];
    readonly closedReliabilityIssues: readonly string[];
    readonly linuxFlags: readonly string[];
    readonly macOsStrategy: string;
    readonly localChromiumOverrideEnv: string;
  };
}

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === 'node_modules' ||
      entry.name === '.git' ||
      entry.name === 'dist' ||
      entry.name === '.turbo'
    ) {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function toRelPosix(root: string, abs: string): string {
  return relative(root, abs).replaceAll('\\', '/');
}

export function auditTestMigrationBlockers(root: string): ParityBlockerAudit {
  const allFiles = walkFiles(root).sort();
  const relFiles = allFiles.map((f) => toRelPosix(root, f));

  const browserTests = relFiles.filter((f) => f.endsWith('.browser.test.ts'));
  const workerTests = relFiles.filter((f) => f.endsWith('.worker.test.ts'));
  const nodeTests = relFiles.filter(
    (f) =>
      f.endsWith('.test.ts') && !f.endsWith('.browser.test.ts') && !f.endsWith('.worker.test.ts'),
  );
  const collectorBrowserScripts = relFiles.filter((f) => f.endsWith('.browser.mjs'));
  const gpuChecks = relFiles.filter(
    (f) => f.startsWith('tools/bench/gpu-checks/') && f.endsWith('.ts'),
  );
  const traceFiles = relFiles.filter((f) => f.startsWith('tools/trace/') && f.endsWith('.ts'));
  const vitestConfigs = relFiles.filter((f) => /(?:^|\/)vitest[^/]*\.config\.ts$/.test(f));
  const totalTestFiles =
    nodeTests.length + browserTests.length + workerTests.length + collectorBrowserScripts.length;

  let viFnFiles = 0;
  let viSpyOnFiles = 0;
  let viTimersFiles = 0;
  let viMockFiles = 0;
  let viStubFiles = 0;
  let rawImportTestFiles = 0;
  let workerImportTestFiles = 0;
  let urlImportTestFiles = 0;
  let importMetaGlobTestFiles = 0;
  let domGlobalTestFiles = 0;
  let testTsEnumFiles = 0;
  let testCtorParamPropFiles = 0;

  for (const rel of nodeTests) {
    const src = readFileSync(join(root, rel), 'utf8');
    if (/\bvi\.fn\b/.test(src)) viFnFiles++;
    if (/\bvi\.spyOn\b/.test(src)) viSpyOnFiles++;
    if (/\bvi\.(?:useFakeTimers|advanceTimersByTime|runAllTimers|useRealTimers)\b/.test(src)) {
      viTimersFiles++;
    }
    if (/\bvi\.(?:mock|doMock|hoisted)\b/.test(src)) viMockFiles++;
    if (/\bvi\.(?:stubGlobal|stubEnv)\b/.test(src)) viStubFiles++;
    if (/\?raw['"]/.test(src)) rawImportTestFiles++;
    if (/\?worker(?:&url)?['"]/.test(src)) workerImportTestFiles++;
    if (/\?url['"]/.test(src)) urlImportTestFiles++;
    if (/import\.meta\.glob\b/.test(src)) importMetaGlobTestFiles++;
    if (/\b(?:document|window)\./.test(src)) domGlobalTestFiles++;
    if (/^\s*(?:export\s+)?enum\s+/m.test(src)) testTsEnumFiles++;
    if (/constructor\s*\([^)]*\b(?:public|private|protected|readonly)\b/.test(src)) {
      testCtorParamPropFiles++;
    }
  }

  const nonTestSrc = relFiles.filter(
    (f) =>
      (f.startsWith('apps/') || f.startsWith('packages/') || f.startsWith('tools/')) &&
      f.endsWith('.ts') &&
      !f.endsWith('.d.ts') &&
      !/\.(?:test|browser\.test|worker\.test)\.ts$/.test(f),
  );
  let srcRawImports = 0;
  let srcWorkerImports = 0;
  let srcUrlImports = 0;
  let srcImportMetaGlobFiles = 0;
  let srcImportMetaEnvFiles = 0;
  let srcTsEnumFiles = 0;
  const srcCtorParamPropFiles: string[] = [];

  for (const rel of nonTestSrc) {
    const src = readFileSync(join(root, rel), 'utf8');
    if (/\?raw['"]/.test(src)) srcRawImports++;
    if (/\?worker(?:&url)?['"]/.test(src)) srcWorkerImports++;
    if (/\?url['"]/.test(src)) srcUrlImports++;
    if (/import\.meta\.glob\b/.test(src)) srcImportMetaGlobFiles++;
    if (/import\.meta\.env\b/.test(src)) srcImportMetaEnvFiles++;
    if (/^\s*(?:export\s+)?enum\s+/m.test(src)) srcTsEnumFiles++;
    if (/constructor\s*\([^)]*\b(?:public|private|protected|readonly)\b/.test(src)) {
      srcCtorParamPropFiles.push(rel);
    }
  }

  let mentionVitestBrowser = 0;
  let importVitestBrowser = 0;
  const commentOnlyVitestBrowser: string[] = [];
  let pageViewportFiles = 0;
  let userEventFiles = 0;
  const userEventMethods = new Set<string>();
  let commandsFiles = 0;
  const commandNames = new Set<string>();
  let serverImportFiles = 0;
  let pageLocatorFiles = 0;
  let pageGetByFiles = 0;
  let expectElementFiles = 0;
  let pageScreenshotFiles = 0;
  let grantPermissionsTextMatches = 0;
  let grantPermissionsExercised = 0;
  let evaluateTextMatches = 0;
  let playwrightPageEvaluateExercised = 0;

  for (const rel of browserTests) {
    const src = readFileSync(join(root, rel), 'utf8');
    if (src.includes('vitest/browser')) {
      mentionVitestBrowser++;
      if (/from\s+['"]vitest\/browser['"]/.test(src)) importVitestBrowser++;
      else commentOnlyVitestBrowser.push(rel);
    }
    if (/page\.viewport\s*\(/.test(src)) pageViewportFiles++;
    if (/\buserEvent\b/.test(src)) {
      userEventFiles++;
      for (const m of src.matchAll(/\buserEvent\.([a-zA-Z0-9_]+)/g)) {
        if (m[1]) userEventMethods.add(m[1]);
      }
    }
    if (/\bcommands\./.test(src)) {
      commandsFiles++;
      for (const m of src.matchAll(/\bcommands\.([a-zA-Z0-9_]+)/g)) {
        if (m[1]) commandNames.add(m[1]);
      }
    }
    if (/\bserver\b/.test(src) && /from\s+['"]vitest\/browser['"]/.test(src)) serverImportFiles++;
    if (/page\.locator\s*\(/.test(src)) pageLocatorFiles++;
    if (/page\.getBy(?:Text|Role|TestId|LabelText|Placeholder|AltText)\s*\(/.test(src)) {
      pageGetByFiles++;
    }
    if (/expect\.element\s*\(/.test(src)) expectElementFiles++;
    if (/page\.screenshot\s*\(/.test(src)) pageScreenshotFiles++;
    if (/grantPermissions|permissions/.test(src)) {
      grantPermissionsTextMatches++;
      if (/context\.grantPermissions\s*\(|grantPermissions\s*\(/.test(src)) {
        grantPermissionsExercised++;
      }
    }
    if (/\.evaluate\s*\(/.test(src)) {
      evaluateTextMatches++;
      if (/\b(?:page|frame)\.evaluate\s*\(/.test(src)) playwrightPageEvaluateExercised++;
    }
  }

  let gpuChecksTextMention = 0;
  let gpuChecksImportPlaywright = 0;
  let gpuChecksChromiumLaunch = 0;
  let gpuChecksScreenshot = 0;
  let gpuChecksWaitForFunction = 0;
  let gpuChecksWebgpu = 0;
  let gpuChecksNewCdpSession = 0;

  for (const rel of gpuChecks) {
    const src = readFileSync(join(root, rel), 'utf8');
    if (/playwright/i.test(src)) gpuChecksTextMention++;
    if (/from\s+['"]playwright['"]/.test(src)) gpuChecksImportPlaywright++;
    if (/chromium\.launch\b/.test(src)) gpuChecksChromiumLaunch++;
    if (/\.screenshot\s*\(/.test(src)) gpuChecksScreenshot++;
    if (/\.waitForFunction\s*\(/.test(src)) gpuChecksWaitForFunction++;
    if (/navigator\.gpu|requestAdapter|WebGPU|enable-unsafe-webgpu/.test(src)) gpuChecksWebgpu++;
    if (/newCDPSession\s*\(/.test(src)) gpuChecksNewCdpSession++;
  }

  const traceRecordPath = join(root, 'tools/trace/src/record.ts');
  const traceRecordSrc = existsSync(traceRecordPath) ? readFileSync(traceRecordPath, 'utf8') : '';
  const cspScriptPath = join(root, 'apps/collector/scripts/csp.browser.mjs');
  const cspScriptSrc = existsSync(cspScriptPath) ? readFileSync(cspScriptPath, 'utf8') : '';
  const testkitBrowserPath = join(root, 'packages/testkit/src/browser.ts');
  const testkitBrowserSrc = existsSync(testkitBrowserPath)
    ? readFileSync(testkitBrowserPath, 'utf8')
    : '';

  return {
    counts: {
      totalTestFiles,
      nodeTestFiles: nodeTests.length,
      browserTestFiles: browserTests.length,
      workerTestFiles: workerTests.length,
      collectorBrowserScripts: collectorBrowserScripts.length,
      gpuCheckScripts: gpuChecks.length,
      traceFiles: traceFiles.length,
      vitestConfigFiles: vitestConfigs.length,
    },
    nodeSuiteAudit: {
      viFnFiles,
      viSpyOnFiles,
      viTimersFiles,
      viMockFiles,
      viStubFiles,
      rawImportTestFiles,
      workerImportTestFiles,
      urlImportTestFiles,
      importMetaGlobTestFiles,
      domGlobalTestFiles,
      testTsEnumFiles,
      testCtorParamPropFiles,
      srcRawImports,
      srcWorkerImports,
      srcUrlImports,
      srcImportMetaGlobFiles,
      srcImportMetaEnvFiles,
      srcTsEnumFiles,
      srcCtorParamPropFiles,
    },
    browserTestAudit: {
      mentionVitestBrowser,
      importVitestBrowser,
      commentOnlyVitestBrowser,
      exercisedApis: {
        pageViewportFiles,
        userEventFiles,
        userEventMethods: [...userEventMethods].sort(),
        commandsFiles,
        commandNames: [...commandNames].sort(),
        serverImportFiles,
        pageLocatorFiles,
        pageGetByFiles,
        expectElementFiles,
        pageScreenshotFiles,
        grantPermissionsTextMatches,
        grantPermissionsExercised,
        evaluateTextMatches,
        playwrightPageEvaluateExercised,
      },
    },
    playwrightScriptsAudit: {
      gpuChecksTotal: gpuChecks.length,
      gpuChecksTextMention,
      gpuChecksImportPlaywright,
      gpuChecksChromiumLaunch,
      gpuChecksScreenshot,
      gpuChecksWaitForFunction,
      gpuChecksWebgpu,
      gpuChecksNewCdpSession,
      traceUsesLaunchAndCdp:
        traceRecordSrc.includes('chromium.launch') &&
        (traceRecordSrc.includes('newCDPSession') ||
          traceRecordSrc.includes('newBrowserCDPSession')),
      collectorCspUsesNodeTestAndPlaywright:
        cspScriptSrc.includes('node:test') && cspScriptSrc.includes('chromium.launch'),
    },
    provisioningAndRuntime: {
      isolationHeadersRequired: testkitBrowserSrc.includes('Cross-Origin-Opener-Policy'),
      vitestClientConnectPatched: testkitBrowserSrc.includes(
        'patchVitestBrowserClientConnectTimeout',
      ),
      openReliabilityIssues: ['#6457'],
      closedReliabilityIssues: ['#6417', '#5412'],
      linuxFlags: [
        '--enable-unsafe-webgpu',
        '--enable-features=Vulkan',
        '--use-angle=vulkan',
        '--use-vulkan=swiftshader',
      ],
      macOsStrategy: "channel: 'chromium' (Chrome for Testing, new headless) per #141",
      localChromiumOverrideEnv: 'ARCWARD_CHROMIUM',
    },
  };
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, '../../../..');
  const audit = auditTestMigrationBlockers(root);
  console.log(JSON.stringify(audit, null, 2));
}

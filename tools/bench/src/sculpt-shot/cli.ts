#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { parseSculptShotArgs, sculptShotUsage } from './args.ts';
import { listSculptShotSources, runSculptShotCapture } from './capture.ts';

async function main(): Promise<void> {
  const args = parseSculptShotArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(`${sculptShotUsage()}\n`);
    return;
  }
  if (args.list) {
    const listed = listSculptShotSources();
    if (args.json) {
      process.stdout.write(`${JSON.stringify(listed, null, 2)}\n`);
    } else {
      process.stdout.write(`Recipes (${listed.recipes.length}):\n`);
      for (const r of listed.recipes) process.stdout.write(`  - ${r}\n`);
      process.stdout.write(`Shipped GLBs (${listed.models.length}):\n`);
      for (const m of listed.models.slice(0, 20)) process.stdout.write(`  - ${m}\n`);
      if (listed.models.length > 20) {
        process.stdout.write(`  ... and ${listed.models.length - 20} more\n`);
      }
    }
    return;
  }

  const report = await runSculptShotCapture(args);
  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(
      `[sculpt-shot] ${report.modelId} on ${report.adapter} | ${report.vertexCount}v / ${report.triangleCount} tris | gzip ${report.gzipBytes} B\n`,
    );
    process.stdout.write(`  turnaround: ${report.outputs.turnaroundSheetPng}\n`);
    process.stdout.write(`  wireframe:  ${report.outputs.wireframeHeroPng}\n`);
    process.stdout.write(`  normals:    ${report.outputs.normalsHeroPng}\n`);
  }
  if (report.uncapturedErrors > 0 || report.consoleErrors.length > 0) {
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}

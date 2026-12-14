#!/usr/bin/env node
// Feature maturity report CLI (#5991). Reproducible for a fixed revision and reference date.
//
//   node tools/check/src/flag-maturity/cli.ts                         summary + attention to stdout
//   node tools/check/src/flag-maturity/cli.ts --date 2026-12-14       fix the reference date
//   node tools/check/src/flag-maturity/cli.ts --json out.json --md out.md
//   node tools/check/src/flag-maturity/cli.ts --flag sidekick          one row as JSON
//
// Always exits 0 unless the arguments or evidence file are malformed: this is advisory.
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { needsAttention } from './attention.ts';
import { buildInventory, readEvidence } from './inventory.ts';
import { buildReport, renderJson, renderMarkdown } from './report.ts';

const ROOT = resolve(import.meta.dirname, '../../../..');
const EVIDENCE = join(import.meta.dirname, 'evidence.json');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const date = arg('date') ?? new Date().toISOString().slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
  console.error(`--date must be YYYY-MM-DD (got ${date})`);
  process.exit(2);
}

const inventory = buildInventory(ROOT, { referenceDate: date, evidence: readEvidence(EVIDENCE) });
const report = buildReport(inventory, needsAttention(inventory));

const flag = arg('flag');
if (flag) {
  const row = report.rows.find((r) => r.name === flag);
  if (!row) {
    console.error(`no page flag named '${flag}'`);
    process.exit(2);
  }
  const attention = report.attention.filter((a) => a.flag === flag);
  console.log(JSON.stringify({ referenceDate: date, row, attention }, null, 2));
  process.exit(0);
}

const jsonOut = arg('json');
const mdOut = arg('md');
if (jsonOut) writeFileSync(jsonOut, renderJson(report));
if (mdOut) writeFileSync(mdOut, renderMarkdown(report));
if (!jsonOut && !mdOut) {
  console.log(renderMarkdown(report, { fullInventory: false, attentionPerReason: 5 }));
}

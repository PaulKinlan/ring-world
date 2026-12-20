// CLI entry point for hosting binary review evidence outside git (#5306).
// Usage: node tools/check/src/upload-evidence-cli.ts <file...> [--dry-run] [--target r2|github-release|pr-guide]
import {
  executeEvidenceUpload,
  formatEvidenceReport,
  parseUploadArgs,
  planEvidenceUploads,
  USAGE_TEXT,
} from './upload-evidence.ts';

if (import.meta.main) {
  try {
    const opts = parseUploadArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(USAGE_TEXT);
      process.exit(0);
    }
    const plans = planEvidenceUploads(opts);
    const results = plans.map((plan) => executeEvidenceUpload(plan, { dryRun: opts.dryRun }));
    if (opts.json) {
      console.log(JSON.stringify(results, null, 2));
    } else {
      console.log(formatEvidenceReport(results, opts.dryRun));
    }
  } catch (err) {
    console.error(`upload-evidence error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

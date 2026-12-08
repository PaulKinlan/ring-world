// `pnpm trace`: see USAGE in args.ts and TRACE.md.
import { ArgError, parseArgs } from './args.ts';
import { howToOpen, recordTrace } from './record.ts';

try {
  const args = parseArgs(process.argv.slice(2), process.env);
  const result = await recordTrace(args, { log: (l) => console.error(`trace: ${l}`) });
  console.log(howToOpen(result, args.format));
  if (result.navError) process.exit(1);
} catch (e) {
  if (e instanceof ArgError) {
    console.error(e.message);
    process.exit(2);
  }
  console.error(e);
  process.exit(1);
}

export function writeFabricSource(
  root: string,
  distDir: string,
  version: string | null,
): { files: number; assets: number; withheld: string[] } | null;

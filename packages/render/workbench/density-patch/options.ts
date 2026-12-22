// Local to this standalone experiment, never read by the game or its Flag Hub.
export function enabled(search: string) {
  const flags = new URLSearchParams(search).get('flags')?.split(',') ?? [];
  return flags.includes('density-patch') && !flags.includes('no-density-patch');
}

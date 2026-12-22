// The save key of one ring's fires, on its own so a page can ask whether there is a save without loading the feature.
export function storageKeyFor(ringKey: string): string {
  return `arcward.signal-fires.v1:${ringKey}`;
}

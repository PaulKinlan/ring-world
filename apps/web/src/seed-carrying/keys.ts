// The save key of one ring's pouch and plantings, on its own so a page can ask whether there is a save without loading the feature.
export function storageKeyFor(ringKey: string): string {
  return `arcward.seed-carrying.v1:${ringKey}`;
}

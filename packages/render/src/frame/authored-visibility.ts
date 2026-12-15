/** Only trusted bridge metadata may opt an item into shared-world captures. */
export class AuthoredVisibility {
  onlyLocal = false;

  visible<T extends { readonly ownedByLocal?: boolean }>(items: readonly T[]): readonly T[] {
    return this.onlyLocal ? items.filter((item) => item.ownedByLocal === true) : items;
  }
}

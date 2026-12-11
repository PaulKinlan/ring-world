// Was this flag asked for in the link, or is it only on by default?
// A feature that is on by default keeps its panel closed until asked for (a hotkey, a
// button), so the default page stays calm; a link that names the flag opens it at once.
export function isExplicitFlag(
  app: { readonly address?: { readonly flags?: readonly string[] } },
  name: string,
): boolean {
  const explicit = app.address?.flags;
  return Array.isArray(explicit) && explicit.includes(name);
}

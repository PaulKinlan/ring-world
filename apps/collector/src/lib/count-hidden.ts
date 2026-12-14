/** D1 meta.changes includes tombstone trigger writes. SQLite changes() counts
 * only the rows directly affected, in the same transaction as the hide. */
export async function countHidden(db: D1Database, hide: D1PreparedStatement): Promise<number> {
  const [, count] = await db.batch<{ n: number }>([hide, db.prepare('SELECT changes() AS n')]);
  if (!count?.results[0]) throw new Error('Missing D1 hide count');
  return Number(count.results[0].n);
}

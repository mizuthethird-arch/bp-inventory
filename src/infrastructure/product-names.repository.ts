import type { Db } from './db.js';

/** Keeps the name of one catalog product, or forgets it when name is null. */
export async function saveProductName(db: Db, venueId: string, productId: string, name: string | null): Promise<void> {
  if (name === null) {
    await db.query('DELETE FROM product_names WHERE product_id = ?', [productId]);
    return;
  }
  await db.query(
    'INSERT INTO product_names (product_id, venue_id, name) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name)',
    [productId, venueId, name],
  );
}

/** Keeps a dish name only when inventory has none yet, so the name from the catalog wins. */
export async function keepProductName(db: Db, venueId: string, productId: string, name: string): Promise<void> {
  await db.query('INSERT IGNORE INTO product_names (product_id, venue_id, name) VALUES (?, ?, ?)', [
    productId,
    venueId,
    name,
  ]);
}

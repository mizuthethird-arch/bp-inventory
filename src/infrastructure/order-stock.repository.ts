import type { RowDataPacket } from 'mysql2/promise';
import type { RecipeRow } from '../domain/order-stock.js';
import type { Db } from './db.js';

export interface TrackedLevel {
  on_hand_milli: number;
  min_level_milli: number;
}

const toRecipeRow = (row: RowDataPacket): RecipeRow => ({
  variant_id: String(row['variant_id']),
  stock_item_id: String(row['stock_item_id']),
  quantity_milli: Number(row['quantity_milli']),
});

/** The recipe lines of the given variants. */
export async function recipeOfVariants(db: Db, venueId: string, variantIds: string[]): Promise<RecipeRow[]> {
  if (variantIds.length === 0) return [];
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT variant_id, stock_item_id, quantity_milli FROM recipe_lines WHERE venue_id = ? AND variant_id IN (?)',
    [venueId, variantIds],
  );
  return rows.map(toRecipeRow);
}

/** Every recipe line that uses the item. */
export async function recipeOfItem(db: Db, venueId: string, itemId: string): Promise<RecipeRow[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT variant_id, stock_item_id, quantity_milli FROM recipe_lines WHERE venue_id = ? AND stock_item_id = ?',
    [venueId, itemId],
  );
  return rows.map(toRecipeRow);
}

/** The levels of the tracked items among the given ones, locked in id order until the transaction ends. */
export async function lockTrackedLevels(
  db: Db,
  venueId: string,
  itemIds: string[],
): Promise<Map<string, TrackedLevel>> {
  if (itemIds.length === 0) return new Map();
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, on_hand_milli, min_level_milli FROM stock_items
      WHERE venue_id = ? AND tracking = 1 AND id IN (?) ORDER BY id FOR UPDATE`,
    [venueId, itemIds],
  );
  return new Map(
    rows.map((row) => [
      String(row['id']),
      { on_hand_milli: Number(row['on_hand_milli']), min_level_milli: Number(row['min_level_milli']) },
    ]),
  );
}

/** The variants among the given ones that still lack stock for some tracked item of their recipe. */
export async function variantsLackingStock(db: Db, venueId: string, variantIds: string[]): Promise<Set<string>> {
  if (variantIds.length === 0) return new Set();
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT DISTINCT r.variant_id FROM recipe_lines r JOIN stock_items s ON s.id = r.stock_item_id
      WHERE r.venue_id = ? AND r.variant_id IN (?) AND s.tracking = 1 AND s.on_hand_milli < r.quantity_milli`,
    [venueId, variantIds],
  );
  return new Set(rows.map((row) => String(row['variant_id'])));
}

export async function hasOrderStock(db: Db, orderId: string): Promise<boolean> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT 1 FROM order_stock WHERE order_id = ? LIMIT 1', [orderId]);
  return rows.length > 0;
}

export async function saveOrderStock(
  db: Db,
  venueId: string,
  orderId: string,
  itemId: string,
  quantityMilli: number,
): Promise<void> {
  await db.query('INSERT INTO order_stock (order_id, stock_item_id, venue_id, quantity_milli) VALUES (?, ?, ?, ?)', [
    orderId,
    itemId,
    venueId,
    quantityMilli,
  ]);
}

/** What the order holds, removed from the table so a second release finds nothing. */
export async function takeOrderStock(db: Db, venueId: string, orderId: string): Promise<Map<string, number>> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT stock_item_id, quantity_milli FROM order_stock WHERE venue_id = ? AND order_id = ? ORDER BY stock_item_id FOR UPDATE',
    [venueId, orderId],
  );
  await db.query('DELETE FROM order_stock WHERE venue_id = ? AND order_id = ?', [venueId, orderId]);
  return new Map(rows.map((row) => [String(row['stock_item_id']), Number(row['quantity_milli'])]));
}

import type { RowDataPacket } from 'mysql2/promise';
import type { StockUnit } from '../domain/stock-item.js';
import type { Db } from './db.js';
import type { Portion } from './stock-items.repository.js';

export interface RecipeLineInput {
  variant_id: string;
  stock_item_id: string;
  quantity_milli: number;
}

export interface RecipeLine extends RecipeLineInput {
  name: string;
  unit: StockUnit;
}

/** The recipe lines of a dish in this venue, with the name and unit of each stock item. */
export async function listRecipeLines(db: Db, venueId: string, productId: string): Promise<RecipeLine[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT r.variant_id, r.stock_item_id, s.name, s.unit, r.quantity_milli
     FROM recipe_lines r JOIN stock_items s ON s.id = r.stock_item_id
     WHERE r.venue_id = ? AND r.product_id = ?
     ORDER BY r.variant_id, s.name`,
    [venueId, productId],
  );
  return rows.map((row) => ({
    variant_id: String(row['variant_id']),
    stock_item_id: String(row['stock_item_id']),
    name: String(row['name']),
    unit: row['unit'] as StockUnit,
    quantity_milli: Number(row['quantity_milli']),
  }));
}

/** The recipe lines of every dish of the venue. */
export async function listAllRecipeLines(db: Db, venueId: string): Promise<RecipeLineInput[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT variant_id, stock_item_id, quantity_milli FROM recipe_lines WHERE venue_id = ? ORDER BY variant_id, stock_item_id',
    [venueId],
  );
  return rows as RecipeLineInput[];
}

/** Replaces every recipe line of a dish in this venue. */
export async function replaceRecipeLines(
  db: Db,
  venueId: string,
  productId: string,
  lines: RecipeLineInput[],
): Promise<void> {
  await db.query('DELETE FROM recipe_lines WHERE venue_id = ? AND product_id = ?', [venueId, productId]);
  for (const line of lines) {
    await db.query(
      'INSERT INTO recipe_lines (venue_id, product_id, variant_id, stock_item_id, quantity_milli) VALUES (?, ?, ?, ?, ?)',
      [venueId, productId, line.variant_id, line.stock_item_id, line.quantity_milli],
    );
  }
}

/** The dishes that use each stock item of the venue, by item id, with what each of their sizes takes. */
export async function readPortions(db: Db, venueId: string): Promise<Map<string, Portion[]>> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT r.stock_item_id, p.name, r.quantity_milli
     FROM recipe_lines r JOIN product_names p ON p.product_id = r.product_id
     WHERE r.venue_id = ?
     ORDER BY p.name, r.product_id, r.quantity_milli DESC`,
    [venueId],
  );
  const portions = new Map<string, Portion[]>();
  for (const row of rows) {
    const id = String(row['stock_item_id']);
    const ofItem = portions.get(id) ?? [];
    const dish = ofItem.find((portion) => portion.dish === row['name']);
    if (dish) dish.quantities_milli.push(Number(row['quantity_milli']));
    else ofItem.push({ dish: String(row['name']), quantities_milli: [Number(row['quantity_milli'])] });
    portions.set(id, ofItem);
  }
  return portions;
}

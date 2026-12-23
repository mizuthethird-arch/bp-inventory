import type { RowDataPacket } from 'mysql2/promise';
import type { StockUnit } from '../domain/stock-item.js';
import type { Db } from './db.js';

export interface ShoppingListLine {
  stock_item_id: string;
  name: string;
  unit: StockUnit;
  on_hand_milli: number;
  min_level_milli: number;
  quantity_milli: number;
  bought: boolean;
  supplier_id: string | null;
  supplier_name: string | null;
}

export interface ShoppingListLinePatch {
  quantity_milli?: number | undefined;
  bought?: boolean | undefined;
}

const ON_THE_LIST = 'i.tracking = 1 AND i.archived_at IS NULL AND i.on_hand_milli < i.min_level_milli';

/** Forgets the saved quantity and tick of items that left the list, so they come back fresh. */
async function pruneLines(db: Db, venueId: string): Promise<void> {
  await db.query(
    `DELETE l FROM shopping_list_lines l JOIN stock_items i ON i.id = l.stock_item_id
     WHERE l.venue_id = ? AND NOT (${ON_THE_LIST})`,
    [venueId],
  );
}

/** Every tracked, active item of the venue under its minimum, by supplier then name. */
export async function listShoppingLines(db: Db, venueId: string): Promise<ShoppingListLine[]> {
  await pruneLines(db, venueId);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT i.id, i.name, i.unit, i.on_hand_milli, i.min_level_milli,
            COALESCE(l.quantity_milli, i.min_level_milli - i.on_hand_milli) AS quantity_milli,
            COALESCE(l.bought, 0) AS bought, i.supplier_id, s.name AS supplier_name
     FROM stock_items i
     LEFT JOIN shopping_list_lines l ON l.stock_item_id = i.id
     LEFT JOIN suppliers s ON s.id = i.supplier_id
     WHERE i.venue_id = ? AND ${ON_THE_LIST}
     ORDER BY s.name IS NULL, s.name, i.name`,
    [venueId],
  );
  return rows.map((row) => ({
    stock_item_id: String(row['id']),
    name: String(row['name']),
    unit: row['unit'] as StockUnit,
    on_hand_milli: Number(row['on_hand_milli']),
    min_level_milli: Number(row['min_level_milli']),
    quantity_milli: Number(row['quantity_milli']),
    bought: Number(row['bought']) === 1,
    supplier_id: row['supplier_id'] as string | null,
    supplier_name: row['supplier_name'] === null ? null : String(row['supplier_name']),
  }));
}

/** Saves the quantity to buy and the tick of one line; a field left out keeps its value. */
export async function saveShoppingLine(
  db: Db,
  venueId: string,
  stockItemId: string,
  patch: ShoppingListLinePatch,
): Promise<void> {
  const quantity = patch.quantity_milli ?? null;
  const bought = patch.bought === undefined ? null : Number(patch.bought);
  await db.query(
    `INSERT INTO shopping_list_lines (stock_item_id, venue_id, quantity_milli, bought)
     VALUES (?, ?, ?, COALESCE(?, 0))
     ON DUPLICATE KEY UPDATE quantity_milli = COALESCE(?, quantity_milli), bought = COALESCE(?, bought)`,
    [stockItemId, venueId, quantity, bought, quantity, bought],
  );
}

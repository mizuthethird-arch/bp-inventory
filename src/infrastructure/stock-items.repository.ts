import type { RowDataPacket } from 'mysql2/promise';
import { isBelowMin, type StockUnit } from '../domain/stock-item.js';
import type { Db } from './db.js';

export interface StockItem {
  id: string;
  name: string;
  unit: StockUnit;
  on_hand_milli: number;
  min_level_milli: number;
  below_min: boolean;
  tracking: boolean;
  supplier_id: string | null;
  used_in: string[];
  archived_at: string | null;
  updated_at: string;
}

export interface StockItemData {
  name: string;
  unit: StockUnit;
  min_level_milli: number;
  tracking: boolean;
  supplier_id: string | null;
  archived_at: Date | null;
}

function toStockItem(row: RowDataPacket): StockItem {
  const onHand = Number(row['on_hand_milli']);
  const minLevel = Number(row['min_level_milli']);
  const archivedAt = row['archived_at'] as Date | null;
  return {
    id: String(row['id']),
    name: String(row['name']),
    unit: row['unit'] as StockUnit,
    on_hand_milli: onHand,
    min_level_milli: minLevel,
    below_min: isBelowMin(onHand, minLevel),
    tracking: Number(row['tracking']) === 1,
    supplier_id: row['supplier_id'] as string | null,
    used_in: [],
    archived_at: archivedAt === null ? null : archivedAt.toISOString(),
    updated_at: (row['updated_at'] as Date).toISOString(),
  };
}

export async function insertStockItem(db: Db, venueId: string, id: string, data: StockItemData): Promise<void> {
  await db.query(
    `INSERT INTO stock_items (id, venue_id, name, unit, min_level_milli, tracking, supplier_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, venueId, data.name, data.unit, data.min_level_milli, data.tracking, data.supplier_id],
  );
}

export async function updateStockItem(db: Db, venueId: string, id: string, data: StockItemData): Promise<void> {
  await db.query(
    `UPDATE stock_items SET name = ?, unit = ?, min_level_milli = ?, tracking = ?, supplier_id = ?, archived_at = ?
     WHERE venue_id = ? AND id = ?`,
    [data.name, data.unit, data.min_level_milli, data.tracking, data.supplier_id, data.archived_at, venueId, id],
  );
}

/** One item; lock it for the rest of the transaction when it is about to change. */
export async function readStockItem(db: Db, venueId: string, id: string, lock = false): Promise<StockItem | null> {
  const sql = `SELECT * FROM stock_items WHERE venue_id = ? AND id = ?${lock ? ' FOR UPDATE' : ''}`;
  const [rows] = await db.query<RowDataPacket[]>(sql, [venueId, id]);
  return rows[0] === undefined ? null : toStockItem(rows[0]);
}

/** The items of a venue by name, archived ones last. */
export async function listStockItems(db: Db, venueId: string): Promise<StockItem[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT * FROM stock_items WHERE venue_id = ? ORDER BY archived_at IS NOT NULL, name, id',
    [venueId],
  );
  return rows.map(toStockItem);
}

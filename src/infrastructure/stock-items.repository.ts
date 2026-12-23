import type { RowDataPacket } from 'mysql2/promise';
import { isBelowMin, type StockUnit } from '../domain/stock-item.js';
import type { Db } from './db.js';

/** How much of a stock item each size of a dish takes. */
export interface Portion {
  dish: string;
  quantities_milli: number[];
}

export interface StockItem {
  id: string;
  name: string;
  unit: StockUnit;
  on_hand_milli: number;
  min_level_milli: number;
  below_min: boolean;
  tracking: boolean;
  supplier_id: string | null;
  barcode: string | null;
  used_in: string[];
  portions: Portion[];
  archived_at: string | null;
  updated_at: string;
}

export interface StockItemData {
  name: string;
  unit: StockUnit;
  min_level_milli: number;
  tracking: boolean;
  supplier_id: string | null;
  barcode: string | null;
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
    barcode: row['barcode'] as string | null,
    used_in: [],
    portions: [],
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
    `UPDATE stock_items SET name = ?, unit = ?, min_level_milli = ?, tracking = ?, supplier_id = ?,
       barcode = ?, archived_at = ?
     WHERE venue_id = ? AND id = ?`,
    [
      data.name,
      data.unit,
      data.min_level_milli,
      data.tracking,
      data.supplier_id,
      data.barcode,
      data.archived_at,
      venueId,
      id,
    ],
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

/** The item in use that has this barcode, or null. */
export async function findByBarcode(db: Db, venueId: string, barcode: string): Promise<StockItem | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT * FROM stock_items WHERE venue_id = ? AND barcode = ? AND archived_at IS NULL',
    [venueId, barcode],
  );
  return rows[0] === undefined ? null : toStockItem(rows[0]);
}

/** The items in use by name, each with its quantity and how to reach its supplier. */
export async function listItemsWithSupplier(db: Db, venueId: string) {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT i.id, i.name, i.unit, i.on_hand_milli, i.tracking, i.supplier_id, s.name AS supplier_name, s.email, s.phone
     FROM stock_items i LEFT JOIN suppliers s ON s.id = i.supplier_id
     WHERE i.venue_id = ? AND i.archived_at IS NULL
     ORDER BY i.name, i.id`,
    [venueId],
  );
  return rows.map((row) => ({
    id: String(row['id']),
    name: String(row['name']),
    unit: row['unit'] as StockUnit,
    on_hand_milli: Number(row['on_hand_milli']),
    tracking: Number(row['tracking']) === 1,
    supplier:
      row['supplier_id'] === null
        ? null
        : {
            id: String(row['supplier_id']),
            name: String(row['supplier_name']),
            email: row['email'] as string | null,
            phone: row['phone'] as string | null,
          },
  }));
}

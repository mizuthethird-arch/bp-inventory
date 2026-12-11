import type { RowDataPacket } from 'mysql2/promise';
import type { MovementKind } from '../domain/stock-movement.js';
import type { Db } from './db.js';

export interface StockMovement {
  id: string;
  stock_item_id: string;
  kind: MovementKind;
  delta_milli: number;
  on_hand_after_milli: number;
  note: string | null;
  staff_id: string;
  staff_name: string;
  created_at: string;
}

export interface MovementFilter {
  stockItemId?: string | undefined;
  kind?: MovementKind | undefined;
  from?: Date | undefined;
  before?: Date | undefined;
  after?: { createdAt: Date; id: string } | undefined;
}

export const PAGE_SIZE = 50;

function toMovement(row: RowDataPacket): StockMovement {
  return {
    id: String(row['id']),
    stock_item_id: String(row['stock_item_id']),
    kind: row['kind'] as MovementKind,
    delta_milli: Number(row['delta_milli']),
    on_hand_after_milli: Number(row['on_hand_after_milli']),
    note: row['note'] as string | null,
    staff_id: String(row['staff_id']),
    staff_name: String(row['staff_name']),
    created_at: (row['created_at'] as Date).toISOString(),
  };
}

/** Appends a movement and moves the item level by the same delta, on the caller's transaction. */
export async function insertMovement(
  db: Db,
  venueId: string,
  movement: Omit<StockMovement, 'created_at'>,
): Promise<void> {
  await db.query(
    `INSERT INTO stock_movements
       (id, venue_id, stock_item_id, kind, delta_milli, on_hand_after_milli, note, staff_id, staff_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      movement.id,
      venueId,
      movement.stock_item_id,
      movement.kind,
      movement.delta_milli,
      movement.on_hand_after_milli,
      movement.note,
      movement.staff_id,
      movement.staff_name,
    ],
  );
  await db.query('UPDATE stock_items SET on_hand_milli = ? WHERE venue_id = ? AND id = ?', [
    movement.on_hand_after_milli,
    venueId,
    movement.stock_item_id,
  ]);
}

export async function readMovement(db: Db, id: string): Promise<StockMovement> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT * FROM stock_movements WHERE id = ?', [id]);
  return toMovement(rows[0] as RowDataPacket);
}

export async function hasMovements(db: Db, stockItemId: string): Promise<boolean> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT 1 FROM stock_movements WHERE stock_item_id = ? LIMIT 1', [
    stockItemId,
  ]);
  return rows.length > 0;
}

/** One page of movements, newest first; asks for one extra row to know whether another page follows. */
export async function listMovements(db: Db, venueId: string, filter: MovementFilter): Promise<StockMovement[]> {
  const where = ['venue_id = ?'];
  const values: unknown[] = [venueId];
  if (filter.stockItemId !== undefined) {
    where.push('stock_item_id = ?');
    values.push(filter.stockItemId);
  }
  if (filter.kind !== undefined) {
    where.push('kind = ?');
    values.push(filter.kind);
  }
  if (filter.from !== undefined) {
    where.push('created_at >= ?');
    values.push(filter.from);
  }
  if (filter.before !== undefined) {
    where.push('created_at < ?');
    values.push(filter.before);
  }
  if (filter.after !== undefined) {
    where.push('(created_at < ? OR (created_at = ? AND id < ?))');
    values.push(filter.after.createdAt, filter.after.createdAt, filter.after.id);
  }
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT * FROM stock_movements WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`,
    [...values, PAGE_SIZE + 1],
  );
  return rows.map(toMovement);
}

import type { RowDataPacket } from 'mysql2/promise';
import type { StockUnit } from '../domain/stock-item.js';
import type { Db } from './db.js';

export interface StockCountLine {
  stock_item_id: string;
  name: string;
  unit: StockUnit;
  expected_milli: number;
  counted_milli: number | null;
  delta_milli: number | null;
}

export interface StockCount {
  id: string;
  status: 'open' | 'closed';
  started_at: string;
  started_by: string;
  closed_at: string | null;
  closed_by: string | null;
  lines: StockCountLine[];
}

function toLine(row: RowDataPacket): StockCountLine {
  const expected = Number(row['expected_milli']);
  const counted = row['counted_milli'] === null ? null : Number(row['counted_milli']);
  return {
    stock_item_id: String(row['stock_item_id']),
    name: String(row['name']),
    unit: row['unit'] as StockUnit,
    expected_milli: expected,
    counted_milli: counted,
    delta_milli: counted === null ? null : counted - expected,
  };
}

/** Opens a count; fails with ER_DUP_ENTRY when the venue already has an open one. */
export async function insertCount(
  db: Db,
  venueId: string,
  count: { id: string; staffId: string; staffName: string },
): Promise<void> {
  await db.query(
    `INSERT INTO stock_counts (id, venue_id, open_venue_id, started_by_id, started_by) VALUES (?, ?, ?, ?, ?)`,
    [count.id, venueId, venueId, count.staffId, count.staffName],
  );
}

/** Adds one line per item with its level now as the expected quantity. */
export async function insertLines(db: Db, countId: string, items: { id: string; on_hand_milli: number }[]) {
  for (const item of items) {
    await db.query('INSERT INTO stock_count_lines (count_id, stock_item_id, expected_milli) VALUES (?, ?, ?)', [
      countId,
      item.id,
      item.on_hand_milli,
    ]);
  }
}

/** One count of the venue with its lines by item name; lock the count row when it is about to change. */
export async function readCount(db: Db, venueId: string, id: string, lock = false): Promise<StockCount | null> {
  const sql = `SELECT * FROM stock_counts WHERE venue_id = ? AND id = ?${lock ? ' FOR UPDATE' : ''}`;
  const [counts] = await db.query<RowDataPacket[]>(sql, [venueId, id]);
  const row = counts[0];
  if (row === undefined) return null;
  const [lines] = await db.query<RowDataPacket[]>(
    `SELECT l.*, i.name, i.unit FROM stock_count_lines l JOIN stock_items i ON i.id = l.stock_item_id
     WHERE l.count_id = ? ORDER BY i.name, i.id`,
    [id],
  );
  const closedAt = row['closed_at'] as Date | null;
  return {
    id: String(row['id']),
    status: row['status'] as 'open' | 'closed',
    started_at: (row['started_at'] as Date).toISOString(),
    started_by: String(row['started_by']),
    closed_at: closedAt === null ? null : closedAt.toISOString(),
    closed_by: row['closed_by'] as string | null,
    lines: lines.map(toLine),
  };
}

export async function readOpenCountId(db: Db, venueId: string): Promise<string | null> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT id FROM stock_counts WHERE open_venue_id = ?', [venueId]);
  return rows[0] === undefined ? null : String(rows[0]['id']);
}

export async function setCounted(db: Db, countId: string, stockItemId: string, countedMilli: number): Promise<void> {
  await db.query('UPDATE stock_count_lines SET counted_milli = ? WHERE count_id = ? AND stock_item_id = ?', [
    countedMilli,
    countId,
    stockItemId,
  ]);
}

export async function markClosed(db: Db, id: string, staff: { staffId: string; staffName: string }): Promise<void> {
  await db.query(
    `UPDATE stock_counts SET status = 'closed', open_venue_id = NULL, closed_at = CURRENT_TIMESTAMP(3),
       closed_by_id = ?, closed_by = ? WHERE id = ?`,
    [staff.staffId, staff.staffName, id],
  );
}

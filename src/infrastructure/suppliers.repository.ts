import type { RowDataPacket } from 'mysql2/promise';
import type { Db } from './db.js';

export interface Supplier {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
  created_at: string;
}

export interface SupplierData {
  name: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
}

function toSupplier(row: RowDataPacket): Supplier {
  return {
    id: String(row['id']),
    name: String(row['name']),
    phone: row['phone'] as string | null,
    email: row['email'] as string | null,
    notes: row['notes'] as string | null,
    created_at: (row['created_at'] as Date).toISOString(),
  };
}

export async function insertSupplier(db: Db, venueId: string, id: string, data: SupplierData): Promise<void> {
  await db.query('INSERT INTO suppliers (id, venue_id, name, phone, email, notes) VALUES (?, ?, ?, ?, ?, ?)', [
    id,
    venueId,
    data.name,
    data.phone,
    data.email,
    data.notes,
  ]);
}

export async function readSupplier(db: Db, venueId: string, id: string): Promise<Supplier | null> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT * FROM suppliers WHERE venue_id = ? AND id = ?', [
    venueId,
    id,
  ]);
  return rows[0] === undefined ? null : toSupplier(rows[0]);
}

/** The suppliers of a venue by name. */
export async function listSuppliers(db: Db, venueId: string): Promise<Supplier[]> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT * FROM suppliers WHERE venue_id = ? ORDER BY name, id', [
    venueId,
  ]);
  return rows.map(toSupplier);
}

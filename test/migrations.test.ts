import { migrateDown, runMigrations } from '@barpraza/service-kit';
import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let mysql: MysqlHandle;
let db: TestDatabase;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase();
});
afterAll(async () => {
  await db.drop();
  await mysql.stop();
});

async function schema(): Promise<string[]> {
  const [tables] = await db.pool.query<RowDataPacket[]>('SHOW TABLES');
  const names = tables.map((row) => String(Object.values(row)[0])).filter((name) => name !== 'schema_migrations');
  const shows: string[] = [];
  for (const name of names.sort()) {
    const [rows] = await db.pool.query<RowDataPacket[]>(`SHOW CREATE TABLE \`${name}\``);
    shows.push(String(rows[0]?.['Create Table']));
  }
  return shows;
}

describe('migrations', () => {
  it('creates the outbox, inbox and idempotency_keys tables', async () => {
    await runMigrations(db.pool, 'migrations');
    const [tables] = await db.pool.query<RowDataPacket[]>('SHOW TABLES');
    const names = tables.map((row) => String(Object.values(row)[0]));
    expect(names).toEqual(
      expect.arrayContaining([
        'outbox',
        'inbox',
        'idempotency_keys',
        'stock_items',
        'suppliers',
        'product_names',
        'stock_movements',
        'stock_counts',
        'stock_count_lines',
        'recipe_lines',
        'shopping_list_lines',
      ]),
    );
  });

  it('gives outbox and inbox the columns that service-kit reads and writes', async () => {
    const columns = async (table: string): Promise<string[]> => {
      const [rows] = await db.pool.query<RowDataPacket[]>(`SHOW COLUMNS FROM \`${table}\``);
      return rows.map((row) => String(row['Field']));
    };
    expect(await columns('outbox')).toEqual(['id', 'type', 'payload', 'occurred_at', 'published_at', 'attempts']);
    expect(await columns('inbox')).toEqual(['message_id', 'received_at']);
  });

  it('gives idempotency_keys the columns that idempotent() reads and writes', async () => {
    const [rows] = await db.pool.query<RowDataPacket[]>('SHOW COLUMNS FROM idempotency_keys');
    expect(rows.map((row) => String(row['Field']))).toEqual(['key', 'scope', 'request_hash', 'response', 'expires_at']);
  });

  it('keeps quantities in thousandths as whole numbers and one name and one barcode per venue', async () => {
    const [rows] = await db.pool.query<RowDataPacket[]>('SHOW COLUMNS FROM stock_items');
    const types = Object.fromEntries(rows.map((row) => [String(row['Field']), String(row['Type'])]));
    expect(types['on_hand_milli']).toBe('bigint');
    expect(types['min_level_milli']).toBe('bigint');
    expect(types['unit']).toBe("enum('g','ml','unit')");
    const [keys] = await db.pool.query<RowDataPacket[]>(
      "SHOW INDEX FROM stock_items WHERE Non_unique = 0 AND Key_name <> 'PRIMARY'",
    );
    expect(keys.map((key) => String(key['Column_name']))).toEqual(['venue_id', 'name', 'venue_id', 'barcode']);
  });

  it('keeps one open count per venue and one line per item', async () => {
    const unique = async (table: string): Promise<string[]> => {
      const [keys] = await db.pool.query<RowDataPacket[]>(
        `SHOW INDEX FROM \`${table}\` WHERE Non_unique = 0 AND Key_name <> 'PRIMARY'`,
      );
      return keys.map((key) => String(key['Column_name']));
    };
    expect(await unique('stock_counts')).toEqual(['open_venue_id']);
    const [primary] = await db.pool.query<RowDataPacket[]>(
      "SHOW INDEX FROM stock_count_lines WHERE Key_name = 'PRIMARY'",
    );
    expect(primary.map((key) => String(key['Column_name']))).toEqual(['count_id', 'stock_item_id']);
  });

  it('keeps one line per variant and stock item of a dish', async () => {
    const [primary] = await db.pool.query<RowDataPacket[]>("SHOW INDEX FROM recipe_lines WHERE Key_name = 'PRIMARY'");
    expect(primary.map((key) => String(key['Column_name']))).toEqual(['product_id', 'variant_id', 'stock_item_id']);
  });

  it('keeps one shopping list line per stock item', async () => {
    const [primary] = await db.pool.query<RowDataPacket[]>(
      "SHOW INDEX FROM shopping_list_lines WHERE Key_name = 'PRIMARY'",
    );
    expect(primary.map((key) => String(key['Column_name']))).toEqual(['stock_item_id']);
  });

  it('drops the barcode on the way down', async () => {
    const columns = async () => {
      const [rows] = await db.pool.query<RowDataPacket[]>('SHOW COLUMNS FROM stock_items');
      return rows.map((row) => String(row['Field']));
    };
    expect(await columns()).toContain('barcode');
    await migrateDown(db.pool, 1, 'migrations');
    expect(await columns()).not.toContain('barcode');
    await runMigrations(db.pool, 'migrations');
  });

  it('drops order_stock and the sale movements on the way down', async () => {
    await migrateDown(db.pool, 2, 'migrations');
    const [tables] = await db.pool.query<RowDataPacket[]>('SHOW TABLES');
    const names = tables.map((row) => String(Object.values(row)[0]));
    expect(names).not.toContain('order_stock');
    expect(names).toContain('shopping_list_lines');
    await runMigrations(db.pool, 'migrations');
  });

  it('drops shopping_list_lines on the way down', async () => {
    await migrateDown(db.pool, 3, 'migrations');
    const [tables] = await db.pool.query<RowDataPacket[]>('SHOW TABLES');
    const names = tables.map((row) => String(Object.values(row)[0]));
    expect(names).not.toContain('shopping_list_lines');
    expect(names).toContain('recipe_lines');
    await runMigrations(db.pool, 'migrations');
  });

  it('drops recipe_lines on the way down', async () => {
    await migrateDown(db.pool, 4, 'migrations');
    const [tables] = await db.pool.query<RowDataPacket[]>('SHOW TABLES');
    const names = tables.map((row) => String(Object.values(row)[0]));
    expect(names).not.toContain('recipe_lines');
    expect(names).toContain('stock_counts');
    await runMigrations(db.pool, 'migrations');
  });

  it('drops the count tables on the way down', async () => {
    await migrateDown(db.pool, 5, 'migrations');
    const [tables] = await db.pool.query<RowDataPacket[]>('SHOW TABLES');
    const names = tables.map((row) => String(Object.values(row)[0]));
    expect(names).not.toContain('stock_counts');
    expect(names).not.toContain('stock_count_lines');
    expect(names).toContain('stock_movements');
    await runMigrations(db.pool, 'migrations');
  });

  it('drops stock_movements on the way down', async () => {
    await migrateDown(db.pool, 6, 'migrations');
    const [tables] = await db.pool.query<RowDataPacket[]>('SHOW TABLES');
    expect(tables.map((row) => String(Object.values(row)[0]))).not.toContain('stock_movements');
    await runMigrations(db.pool, 'migrations');
  });

  it('drops the inventory tables on the way down', async () => {
    await migrateDown(db.pool, 7, 'migrations');
    const [tables] = await db.pool.query<RowDataPacket[]>('SHOW TABLES');
    const names = tables.map((row) => String(Object.values(row)[0]));
    expect(names).not.toEqual(expect.arrayContaining(['stock_items']));
    expect(names).not.toContain('suppliers');
    expect(names).not.toContain('product_names');
    await runMigrations(db.pool, 'migrations');
  });

  it('gives the same schema after up, down and up', async () => {
    const first = await schema();
    await migrateDown(db.pool, 9, 'migrations');
    expect(await schema()).toEqual([]);
    await runMigrations(db.pool, 'migrations');
    expect(await schema()).toEqual(first);
  });
});

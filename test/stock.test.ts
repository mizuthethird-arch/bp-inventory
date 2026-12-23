import { randomUUID } from 'node:crypto';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asStaff, ORIGIN, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let manager: string;
let adjuster: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  manager = await identity.sign(['stock.manage', 'stock.adjust']);
  adjuster = await identity.sign(['stock.adjust']);
});

afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

beforeEach(async () => {
  for (const table of ['stock_items', 'suppliers', 'outbox']) await db.pool.query(`DELETE FROM ${table}`);
});

const app = () => testApp(identity, db.pool);
const create = (body: object, token = manager) => asStaff(app(), 'post', '/api/v1/stock/items', token).send(body);
const change = (id: string, body: object, token = manager) =>
  asStaff(app(), 'patch', `/api/v1/stock/items/${id}`, token).send(body);
const pulpo = { name: 'Pulpo', unit: 'g', min_level_milli: 2_000_000 };

async function audits(): Promise<Record<string, unknown>[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>(
    "SELECT payload FROM outbox WHERE type = 'audit.entry' ORDER BY occurred_at",
  );
  return rows.map((row) => (typeof row['payload'] === 'string' ? JSON.parse(row['payload']) : row['payload']));
}

async function addSupplier(name = 'Mariscos Rías'): Promise<string> {
  const res = await asStaff(app(), 'post', '/api/v1/suppliers', manager).send({ name });
  return String(res.body.id);
}

describe('POST /api/v1/stock/items', () => {
  it('creates an item with nothing on hand and audits it', async () => {
    const res = await create(pulpo);
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'inventory', 'postStockItems');
    expect(res.body).toMatchObject({
      name: 'Pulpo',
      unit: 'g',
      on_hand_milli: 0,
      min_level_milli: 2_000_000,
      below_min: true,
      tracking: true,
      supplier_id: null,
      used_in: [],
      portions: [],
      archived_at: null,
    });
    const [entry] = await audits();
    expect(entry).toMatchObject({
      producer: 'inventory',
      venue_id: VENUE_ID,
      data: { action: 'inventory.item_created', entity: 'stock_item', entity_id: res.body.id },
    });
  });

  it('takes a supplier of the venue and tracking off', async () => {
    const supplierId = await addSupplier();
    const res = await create({
      name: 'Servilletas',
      unit: 'unit',
      min_level_milli: 0,
      tracking: false,
      supplier_id: supplierId,
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ supplier_id: supplierId, tracking: false, below_min: false });
  });

  it('answers 409 duplicate_name for a name already used, whatever the case', async () => {
    await create(pulpo);
    const res = await create({ ...pulpo, name: ' pulpo ' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('duplicate_name');
    expectMatchesOpenApi(res, 'inventory', 'postStockItems');
  });

  it.each([
    ['an empty name', { ...pulpo, name: '  ' }],
    ['a name over 80 characters', { ...pulpo, name: 'x'.repeat(81) }],
    ['an unknown unit', { ...pulpo, unit: 'kg' }],
    ['a negative minimum', { ...pulpo, min_level_milli: -1 }],
    ['a minimum with decimals', { ...pulpo, min_level_milli: 1.5 }],
    ['a minimum too large', { ...pulpo, min_level_milli: 1_000_000_001 }],
    ['an unknown field', { ...pulpo, on_hand_milli: 5 }],
    ['a supplier id that is not a UUID', { ...pulpo, supplier_id: 'x' }],
    ['a supplier of no one', { ...pulpo, supplier_id: randomUUID() }],
    ['no body', undefined],
  ])('refuses %s with 400 validation_error', async (_name, body) => {
    const res = await create(body as object);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expectMatchesOpenApi(res, 'inventory', 'postStockItems');
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM stock_items');
    expect(Number(rows[0]?.['n'])).toBe(0);
  });

  it('refuses a staff member without stock.manage', async () => {
    const res = await create(pulpo, adjuster);
    expect(res.status).toBe(403);
    expectMatchesOpenApi(res, 'inventory', 'postStockItems');
  });

  it('refuses a request without a session', async () => {
    const res = await request(app()).post('/api/v1/stock/items').set('Origin', ORIGIN).send(pulpo);
    expect(res.status).toBe(401);
  });

  it('refuses a write without the CSRF header', async () => {
    const res = await request(app())
      .post('/api/v1/stock/items')
      .set('Origin', ORIGIN)
      .set('Cookie', `__Host-bp_s_at=${manager}; __Host-bp_csrf=x`)
      .send(pulpo);
    expect(res.status).toBe(403);
  });
});

describe('PATCH /api/v1/stock/items/:id', () => {
  it('changes the unit, minimum and tracking and audits before and after', async () => {
    const item = await create(pulpo);
    const res = await change(item.body.id, { unit: 'unit', min_level_milli: 3000, tracking: false });
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'inventory', 'patchStockItemsById');
    expect(res.body).toMatchObject({ unit: 'unit', min_level_milli: 3000, tracking: false, name: 'Pulpo' });
    const entry = (await audits())[1];
    expect(entry).toMatchObject({ data: { action: 'inventory.item_changed', entity_id: item.body.id } });
  });

  it('renames, sets and clears the supplier', async () => {
    const item = await create(pulpo);
    const supplierId = await addSupplier();
    const set = await change(item.body.id, { name: 'Pulpo cocido', supplier_id: supplierId });
    expect(set.body).toMatchObject({ name: 'Pulpo cocido', supplier_id: supplierId });
    const cleared = await change(item.body.id, { supplier_id: null });
    expect(cleared.body.supplier_id).toBeNull();
  });

  it('archives an item and brings it back', async () => {
    const item = await create(pulpo);
    const archived = await change(item.body.id, { archived: true });
    expect(archived.body.archived_at).toEqual(expect.any(String));
    const again = await change(item.body.id, { archived: true });
    expect(again.body.archived_at).toBe(archived.body.archived_at);
    const back = await change(item.body.id, { archived: false });
    expect(back.body.archived_at).toBeNull();
  });

  it('answers 409 unit_locked when the unit of an item with stock changes', async () => {
    const item = await create(pulpo);
    await db.pool.query('UPDATE stock_items SET on_hand_milli = 500000 WHERE id = ?', [item.body.id]);
    const res = await change(item.body.id, { unit: 'ml' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('unit_locked');
    expectMatchesOpenApi(res, 'inventory', 'patchStockItemsById');
    const same = await change(item.body.id, { unit: 'g', min_level_milli: 1 });
    expect(same.status).toBe(200);
  });

  it('answers 409 duplicate_name when renamed to another item name', async () => {
    await create(pulpo);
    const other = await create({ ...pulpo, name: 'Pan' });
    const res = await change(other.body.id, { name: 'PULPO' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('duplicate_name');
  });

  it('answers 404 for an unknown item, an id that is not a UUID and an item of another venue', async () => {
    expect((await change(randomUUID(), { tracking: false })).status).toBe(404);
    const bad = await change("1' OR '1'='1", { tracking: false });
    expect(bad.status).toBe(404);
    expectMatchesOpenApi(bad, 'inventory', 'patchStockItemsById');
    const item = await create(pulpo);
    const stranger = await identity.sign(['stock.manage'], { venue_id: randomUUID() });
    expect((await change(item.body.id, { tracking: false }, stranger)).status).toBe(404);
  });

  it.each([
    ['an empty body', {}],
    ['an unknown field', { on_hand_milli: 1 }],
    ['a bad unit', { unit: 'kg' }],
    ['a supplier of no one', { supplier_id: randomUUID() }],
  ])('refuses %s with 400 validation_error', async (_name, body) => {
    const item = await create(pulpo);
    const res = await change(item.body.id, body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
  });

  it('refuses a staff member without stock.manage', async () => {
    const item = await create(pulpo);
    expect((await change(item.body.id, { tracking: false }, adjuster)).status).toBe(403);
  });
});

describe('GET /api/v1/stock', () => {
  it('lists the items of the venue by name, archived last, never cached', async () => {
    const zz = await create({ ...pulpo, name: 'Zumo' });
    await create({ ...pulpo, name: 'Aceite', unit: 'ml', min_level_milli: 0 });
    await create({ ...pulpo, name: 'Mejillón' });
    await change(zz.body.id, { archived: true });
    await db.pool.query("UPDATE stock_items SET on_hand_milli = 5000000 WHERE name = 'Mejillón'");
    const other = await identity.sign(['stock.manage'], { venue_id: randomUUID() });
    await create({ ...pulpo, name: 'Ajeno' }, other);

    const res = await asStaff(app(), 'get', '/api/v1/stock', adjuster);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(res, 'inventory', 'getStock');
    const names = res.body.items.map((item: { name: string }) => item.name);
    expect(names).toEqual(['Aceite', 'Mejillón', 'Zumo']);
    const below = res.body.items.map((item: { below_min: boolean }) => item.below_min);
    expect(below).toEqual([false, false, true]);
  });

  it('gives an empty list to a venue without items', async () => {
    const res = await asStaff(app(), 'get', '/api/v1/stock', adjuster);
    expect(res.body).toEqual({ items: [] });
  });

  it('refuses a staff member without stock.adjust', async () => {
    const cook = await identity.sign(['console.status']);
    const res = await asStaff(app(), 'get', '/api/v1/stock', cook);
    expect(res.status).toBe(403);
    expectMatchesOpenApi(res, 'inventory', 'getStock');
  });

  it('refuses a request without a session', async () => {
    const res = await request(app()).get('/api/v1/stock');
    expect(res.status).toBe(401);
    expectMatchesOpenApi(res, 'inventory', 'getStock');
  });

  it('answers /readyz when MySQL and RabbitMQ answer', async () => {
    expect((await request(app()).get('/readyz')).status).toBe(200);
  });
});

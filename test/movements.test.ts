import { randomUUID } from 'node:crypto';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asStaff, STAFF_ID, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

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
  for (const table of ['stock_movements', 'stock_items', 'outbox', 'idempotency_keys']) {
    await db.pool.query(`DELETE FROM ${table}`);
  }
});

const app = () => testApp(identity, db.pool);
const pulpo = { name: 'Pulpo', unit: 'g', min_level_milli: 2_000_000 };

async function addItem(body: object = pulpo): Promise<string> {
  const res = await asStaff(app(), 'post', '/api/v1/stock/items', manager).send(body);
  return String(res.body.id);
}

const move = (body: object, token = adjuster, key: string = randomUUID()) =>
  asStaff(app(), 'post', '/api/v1/stock/movements', token).set('Idempotency-Key', key).send(body);
const history = (query = '', token = adjuster) => asStaff(app(), 'get', `/api/v1/stock/movements${query}`, token);

async function events(type: string): Promise<Record<string, unknown>[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>(
    'SELECT payload FROM outbox WHERE type = ? ORDER BY occurred_at',
    [type],
  );
  return rows.map((row) => (typeof row['payload'] === 'string' ? JSON.parse(row['payload']) : row['payload']));
}

describe('POST /api/v1/stock/movements', () => {
  it('adds an Entrada, keeps the level in step and audits it', async () => {
    const id = await addItem();
    const res = await move({ stock_item_id: id, kind: 'in', quantity_milli: 3_000_000, note: 'Albarán 12' });
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'inventory', 'postStockMovements');
    expect(res.body.movement).toMatchObject({
      stock_item_id: id,
      kind: 'in',
      delta_milli: 3_000_000,
      on_hand_after_milli: 3_000_000,
      note: 'Albarán 12',
      staff_id: STAFF_ID,
      staff_name: 'Uxía Test',
    });
    expect(res.body.item).toMatchObject({ id, on_hand_milli: 3_000_000, below_min: false });
    const [entry] = await events('audit.entry').then((all) =>
      all.filter((e) => JSON.stringify(e).includes('movement')),
    );
    expect(entry).toMatchObject({ data: { action: 'inventory.movement_recorded', entity: 'stock_movement' } });
  });

  it('takes a Merma away and lets the level go below zero', async () => {
    const id = await addItem();
    const res = await move({ stock_item_id: id, kind: 'waste', quantity_milli: 250_000 });
    expect(res.status).toBe(201);
    expect(res.body.movement).toMatchObject({ delta_milli: -250_000, on_hand_after_milli: -250_000, note: null });
  });

  it('sets the level with a Recuento and records the difference', async () => {
    const id = await addItem();
    await move({ stock_item_id: id, kind: 'in', quantity_milli: 3_000_000 });
    const res = await move({ stock_item_id: id, kind: 'count', quantity_milli: 2_600_000 });
    expect(res.body.movement).toMatchObject({ delta_milli: -400_000, on_hand_after_milli: 2_600_000 });
    const zero = await move({ stock_item_id: id, kind: 'count', quantity_milli: 0 });
    expect(zero.status).toBe(201);
    expect(zero.body.item.on_hand_milli).toBe(0);
  });

  it('publishes stock.low once, when the level drops under the minimum', async () => {
    const id = await addItem();
    await move({ stock_item_id: id, kind: 'in', quantity_milli: 3_000_000 });
    expect(await events('stock.low')).toEqual([]);
    await move({ stock_item_id: id, kind: 'waste', quantity_milli: 1_500_000 });
    await move({ stock_item_id: id, kind: 'waste', quantity_milli: 100_000 });
    const low = await events('stock.low');
    expect(low).toHaveLength(1);
    expect(low[0]).toMatchObject({
      producer: 'inventory',
      venue_id: VENUE_ID,
      data: { stock_item_id: id, on_hand: '1500000', min_level: '2000000' },
    });
    await move({ stock_item_id: id, kind: 'count', quantity_milli: 5_000_000 });
    await move({ stock_item_id: id, kind: 'count', quantity_milli: 0 });
    expect(await events('stock.low')).toHaveLength(2);
  });

  it('does not publish stock.low for an item without a minimum', async () => {
    const id = await addItem({ ...pulpo, min_level_milli: 0 });
    await move({ stock_item_id: id, kind: 'waste', quantity_milli: 1 });
    expect(await events('stock.low')).toEqual([]);
  });

  it('answers the same movement again for the same Idempotency-Key', async () => {
    const id = await addItem();
    const key = randomUUID();
    const body = { stock_item_id: id, kind: 'in', quantity_milli: 1_000 };
    const first = await move(body, adjuster, key);
    const again = await move(body, adjuster, key);
    expect(again.status).toBe(201);
    expect(again.body).toEqual(first.body);
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM stock_movements');
    expect(Number(rows[0]?.['n'])).toBe(1);
  });

  it('refuses a request without an Idempotency-Key', async () => {
    const id = await addItem();
    const res = await asStaff(app(), 'post', '/api/v1/stock/movements', adjuster).send({
      stock_item_id: id,
      kind: 'in',
      quantity_milli: 1,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('bad_request');
  });

  it.each([
    ['an empty body', {}],
    ['an unknown kind', { kind: 'sale', quantity_milli: 1 }],
    ['a zero Entrada', { kind: 'in', quantity_milli: 0 }],
    ['a zero Merma', { kind: 'waste', quantity_milli: 0 }],
    ['a negative count', { kind: 'count', quantity_milli: -1 }],
    ['a fraction', { kind: 'in', quantity_milli: 1.5 }],
    ['a huge quantity', { kind: 'in', quantity_milli: 1_000_000_001 }],
    ['a long note', { kind: 'in', quantity_milli: 1, note: 'x'.repeat(201) }],
    ['an unknown field', { kind: 'in', quantity_milli: 1, delta_milli: 1 }],
  ])('refuses %s with 400 validation_error', async (_name, body) => {
    const id = await addItem();
    const res = await move({ stock_item_id: id, ...body });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expectMatchesOpenApi(res, 'inventory', 'postStockMovements');
  });

  it('answers 404 for an unknown item and an item of another venue', async () => {
    const res = await move({ stock_item_id: randomUUID(), kind: 'in', quantity_milli: 1 });
    expect(res.status).toBe(404);
    expectMatchesOpenApi(res, 'inventory', 'postStockMovements');
    const id = await addItem();
    const stranger = await identity.sign(['stock.adjust'], { venue_id: randomUUID() });
    expect((await move({ stock_item_id: id, kind: 'in', quantity_milli: 1 }, stranger)).status).toBe(404);
  });

  it('answers 409 for an archived item and an item that does not track stock', async () => {
    const archived = await addItem();
    await asStaff(app(), 'patch', `/api/v1/stock/items/${archived}`, manager).send({ archived: true });
    const res = await move({ stock_item_id: archived, kind: 'in', quantity_milli: 1 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('item_archived');
    expectMatchesOpenApi(res, 'inventory', 'postStockMovements');
    const untracked = await addItem({ ...pulpo, name: 'Servilletas', tracking: false });
    const other = await move({ stock_item_id: untracked, kind: 'in', quantity_milli: 1 });
    expect(other.body.error.code).toBe('not_tracked');
  });

  it('locks the unit of an item once it has a movement, even back at zero', async () => {
    const id = await addItem();
    await move({ stock_item_id: id, kind: 'in', quantity_milli: 1_000 });
    await move({ stock_item_id: id, kind: 'count', quantity_milli: 0 });
    const res = await asStaff(app(), 'patch', `/api/v1/stock/items/${id}`, manager).send({ unit: 'ml' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('unit_locked');
  });

  it('refuses a staff member without stock.adjust, no session and no CSRF', async () => {
    const id = await addItem();
    const body = { stock_item_id: id, kind: 'in', quantity_milli: 1 };
    const none = await identity.sign([]);
    expect((await move(body, none)).status).toBe(403);
    const anonymous = await asStaff(app(), 'post', '/api/v1/stock/movements', adjuster)
      .set('Cookie', '__Host-bp_csrf=inventory-csrf')
      .set('Idempotency-Key', randomUUID())
      .send(body);
    expect(anonymous.status).toBe(401);
    const noCsrf = await asStaff(app(), 'post', '/api/v1/stock/movements', adjuster)
      .unset('X-CSRF-Token')
      .set('Idempotency-Key', randomUUID())
      .send(body);
    expect(noCsrf.status).toBe(403);
  });
});

describe('GET /api/v1/stock/movements', () => {
  async function seed(): Promise<{ pulpo: string; pan: string }> {
    const ids = { pulpo: await addItem(), pan: await addItem({ ...pulpo, name: 'Pan', unit: 'unit' }) };
    await move({ stock_item_id: ids.pulpo, kind: 'in', quantity_milli: 3_000_000 });
    await move({ stock_item_id: ids.pan, kind: 'in', quantity_milli: 20_000 });
    await move({ stock_item_id: ids.pulpo, kind: 'waste', quantity_milli: 200_000 });
    return ids;
  }

  it('lists the movements of the venue newest first, never cached', async () => {
    await seed();
    const res = await history();
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'inventory', 'getStockMovements');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.movements.map((m: { kind: string }) => m.kind)).toEqual(['waste', 'in', 'in']);
    expect(res.body.next_cursor).toBeNull();
  });

  it('filters by item and kind', async () => {
    const ids = await seed();
    const byItem = await history(`?stock_item_id=${ids.pan}`);
    expect(byItem.body.movements).toHaveLength(1);
    const byKind = await history(`?stock_item_id=${ids.pulpo}&kind=waste`);
    expect(byKind.body.movements.map((m: { delta_milli: number }) => m.delta_milli)).toEqual([-200_000]);
  });

  it('filters by Madrid dates, both included', async () => {
    const ids = await seed();
    await db.pool.query("UPDATE stock_movements SET created_at = '2026-12-11 10:00:00.000'");
    await db.pool.query("UPDATE stock_movements SET created_at = '2026-12-09 23:30:00.000' WHERE stock_item_id = ?", [
      ids.pan,
    ]);
    const tenth = await history('?from=2026-12-10&to=2026-12-10');
    expect(tenth.body.movements.map((m: { stock_item_id: string }) => m.stock_item_id)).toEqual([ids.pan]);
    expect((await history('?to=2026-12-09')).body.movements).toEqual([]);
    expect((await history('?from=2026-12-11')).body.movements).toHaveLength(2);
  });

  it('pages with a cursor, 50 at a time', async () => {
    const id = await addItem();
    for (let i = 0; i < 52; i += 1) await move({ stock_item_id: id, kind: 'in', quantity_milli: 1 });
    const first = await history();
    expect(first.body.movements).toHaveLength(50);
    const second = await history(`?cursor=${String(first.body.next_cursor)}`);
    expect(second.body.movements).toHaveLength(2);
    expect(second.body.next_cursor).toBeNull();
    const seen = new Set([...first.body.movements, ...second.body.movements].map((m: { id: string }) => m.id));
    expect(seen.size).toBe(52);
  });

  it('hides the movements of other venues', async () => {
    await seed();
    const stranger = await identity.sign(['stock.adjust'], { venue_id: randomUUID() });
    expect((await history('', stranger)).body.movements).toEqual([]);
  });

  it.each([
    ['a bad item id', '?stock_item_id=nope'],
    ['a bad kind', '?kind=sale'],
    ['a bad date', '?from=2026-13-40'],
    ['a bad cursor', '?cursor=%%%'],
    ['a forged cursor', `?cursor=${Buffer.from("x' OR 1=1|y").toString('base64url')}`],
  ])('refuses %s with 400 validation_error', async (_name, query) => {
    const res = await history(query);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expectMatchesOpenApi(res, 'inventory', 'getStockMovements');
  });

  it('refuses a staff member without stock.adjust', async () => {
    expect((await history('', await identity.sign(['stock.view']))).status).toBe(403);
  });
});

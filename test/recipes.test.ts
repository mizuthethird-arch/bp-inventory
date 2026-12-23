import { randomUUID } from 'node:crypto';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asStaff, ORIGIN, startIdentity, testApp, type Identity } from './helpers.js';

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
  for (const table of ['recipe_lines', 'product_names', 'stock_items', 'outbox']) {
    await db.pool.query(`DELETE FROM ${table}`);
  }
});

const PRODUCT = randomUUID();
const RACION = 'v-racion';
const MEDIA = 'v-media';
const app = () => testApp(identity, db.pool);
const read = (id = PRODUCT, token = manager) => asStaff(app(), 'get', `/api/v1/products/${id}/recipe`, token);
const save = (body: object, id = PRODUCT, token = manager) =>
  asStaff(app(), 'put', `/api/v1/products/${id}/recipe`, token).send(body);

async function addItem(name: string, unit = 'g'): Promise<string> {
  const res = await asStaff(app(), 'post', '/api/v1/stock/items', manager).send({ name, unit, min_level_milli: 0 });
  return String(res.body.id);
}

async function audits(): Promise<number> {
  const [rows] = await db.pool.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM outbox WHERE type = 'audit.entry'");
  return Number(rows[0]?.['n']);
}

describe('PUT /api/v1/products/{id}/recipe', () => {
  it('saves the lines of each variant, answers them with item names and audits it', async () => {
    const pulpo = await addItem('Pulpo cocido');
    const patata = await addItem('Patata gallega');
    const before = await audits();
    const res = await save({
      product_name: 'Pulpo á feira',
      lines: [
        { variant_id: RACION, stock_item_id: pulpo, quantity_milli: 250_000 },
        { variant_id: RACION, stock_item_id: patata, quantity_milli: 150_000 },
        { variant_id: MEDIA, stock_item_id: pulpo, quantity_milli: 125_000 },
      ],
    });
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'inventory', 'putProductsByIdRecipe');
    expect(res.body.product_id).toBe(PRODUCT);
    expect(res.body.lines).toEqual([
      { variant_id: MEDIA, stock_item_id: pulpo, name: 'Pulpo cocido', unit: 'g', quantity_milli: 125_000 },
      { variant_id: RACION, stock_item_id: patata, name: 'Patata gallega', unit: 'g', quantity_milli: 150_000 },
      { variant_id: RACION, stock_item_id: pulpo, name: 'Pulpo cocido', unit: 'g', quantity_milli: 250_000 },
    ]);
    expect(await audits()).toBe(before + 1);
  });

  it('replaces the whole recipe and an empty list removes it', async () => {
    const pulpo = await addItem('Pulpo cocido');
    const patata = await addItem('Patata gallega');
    await save({ product_name: 'Pulpo', lines: [{ variant_id: RACION, stock_item_id: pulpo, quantity_milli: 1 }] });
    const res = await save({
      product_name: 'Pulpo',
      lines: [{ variant_id: RACION, stock_item_id: patata, quantity_milli: 2 }],
    });
    expect(res.body.lines.map((line: { name: string }) => line.name)).toEqual(['Patata gallega']);
    const empty = await save({ product_name: 'Pulpo', lines: [] });
    expect(empty.status).toBe(200);
    expect(empty.body.lines).toEqual([]);
  });

  it('keeps the dish name for "used in" without overwriting a name from the catalog', async () => {
    const pulpo = await addItem('Pulpo cocido');
    await save({ product_name: 'Pulpo', lines: [{ variant_id: RACION, stock_item_id: pulpo, quantity_milli: 1 }] });
    await db.pool.query('UPDATE product_names SET name = ? WHERE product_id = ?', ['Pulpo á feira', PRODUCT]);
    await save({ product_name: 'Otro', lines: [{ variant_id: RACION, stock_item_id: pulpo, quantity_milli: 1 }] });
    const stock = await asStaff(app(), 'get', '/api/v1/stock', adjuster);
    expect(stock.body.items[0].used_in).toEqual(['Pulpo á feira']);
  });

  it('refuses an item of another venue, an archived item and an unknown id with 422 unknown_item', async () => {
    const archived = await addItem('Viejo');
    await asStaff(app(), 'patch', `/api/v1/stock/items/${archived}`, manager).send({ archived: true });
    const other = randomUUID();
    await db.pool.query("INSERT INTO stock_items (id, venue_id, name, unit) VALUES (?, ?, 'Ajeno', 'g')", [
      other,
      randomUUID(),
    ]);
    for (const id of [archived, other, randomUUID()]) {
      const res = await save({
        product_name: 'P',
        lines: [{ variant_id: RACION, stock_item_id: id, quantity_milli: 1 }],
      });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('unknown_item');
      expectMatchesOpenApi(res, 'inventory', 'putProductsByIdRecipe');
    }
    expect((await read()).body.lines).toEqual([]);
  });

  it('refuses the same item twice in one variant', async () => {
    const pulpo = await addItem('Pulpo cocido');
    const line = { variant_id: RACION, stock_item_id: pulpo, quantity_milli: 1 };
    const res = await save({ product_name: 'P', lines: [line, { ...line, quantity_milli: 2 }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
  });

  it.each([
    ['no product name', { lines: [] }],
    ['an empty product name', { product_name: ' ', lines: [] }],
    [
      'a zero quantity',
      { product_name: 'P', lines: [{ variant_id: 'v', stock_item_id: randomUUID(), quantity_milli: 0 }] },
    ],
    [
      'a decimal quantity',
      { product_name: 'P', lines: [{ variant_id: 'v', stock_item_id: randomUUID(), quantity_milli: 1.5 }] },
    ],
    ['a bad item id', { product_name: 'P', lines: [{ variant_id: 'v', stock_item_id: 'x', quantity_milli: 1 }] }],
    [
      'an empty variant',
      { product_name: 'P', lines: [{ variant_id: '', stock_item_id: randomUUID(), quantity_milli: 1 }] },
    ],
    [
      '51 lines',
      {
        product_name: 'P',
        lines: Array.from({ length: 51 }, (_, i) => ({
          variant_id: `v${String(i)}`,
          stock_item_id: randomUUID(),
          quantity_milli: 1,
        })),
      },
    ],
    ['an unknown field', { product_name: 'P', lines: [], cost: 1 }],
  ])('refuses %s with 400 validation_error', async (_name, body) => {
    const res = await save(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expectMatchesOpenApi(res, 'inventory', 'putProductsByIdRecipe');
  });

  it('answers 404 for a path that is not a product id', async () => {
    const res = await save({ product_name: 'P', lines: [] }, 'no%20way');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
  });

  it('refuses a staff member without stock.manage and a write without CSRF', async () => {
    expect((await save({ product_name: 'P', lines: [] }, PRODUCT, adjuster)).status).toBe(403);
    const res = await request(app())
      .put(`/api/v1/products/${PRODUCT}/recipe`)
      .set('Origin', ORIGIN)
      .set('Cookie', `__Host-bp_s_at=${manager}`)
      .send({ product_name: 'P', lines: [] });
    expect(res.status).toBe(403);
  });

  it('refuses a request without a session', async () => {
    expect((await request(app()).put(`/api/v1/products/${PRODUCT}/recipe`).send({})).status).toBe(401);
  });
});

describe('GET /api/v1/products/{id}/recipe', () => {
  it('answers an empty recipe for a dish without one', async () => {
    const res = await read();
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'inventory', 'getProductsByIdRecipe');
    expect(res.body).toEqual({ product_id: PRODUCT, lines: [] });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('answers only the lines of this venue', async () => {
    const pulpo = await addItem('Pulpo cocido');
    await save({ product_name: 'P', lines: [{ variant_id: RACION, stock_item_id: pulpo, quantity_milli: 7 }] });
    await db.pool.query(
      "INSERT INTO recipe_lines (venue_id, product_id, variant_id, stock_item_id, quantity_milli) VALUES (?, ?, 'x', ?, 1)",
      [randomUUID(), PRODUCT, pulpo],
    );
    const res = await read();
    expect(res.body.lines).toHaveLength(1);
    expect(res.body.lines[0]).toMatchObject({ variant_id: RACION, quantity_milli: 7 });
  });

  it('answers 404 for a bad id and 403 without stock.manage', async () => {
    expect((await read('bad id!')).status).toBe(404);
    expect((await read(PRODUCT, adjuster)).status).toBe(403);
  });
});

describe('GET /api/v1/stock used_in', () => {
  it('lists each dish once by name for the items its recipe uses', async () => {
    const pulpo = await addItem('Pulpo cocido');
    const patata = await addItem('Patata gallega');
    const tortilla = randomUUID();
    await save({
      product_name: 'Pulpo á feira',
      lines: [
        { variant_id: RACION, stock_item_id: pulpo, quantity_milli: 1 },
        { variant_id: MEDIA, stock_item_id: pulpo, quantity_milli: 1 },
        { variant_id: RACION, stock_item_id: patata, quantity_milli: 1 },
      ],
    });
    await save(
      { product_name: 'Tortilla', lines: [{ variant_id: 'v', stock_item_id: patata, quantity_milli: 1 }] },
      tortilla,
    );
    const res = await asStaff(app(), 'get', '/api/v1/stock', adjuster);
    const usedIn = Object.fromEntries(
      res.body.items.map((item: { name: string; used_in: string[] }) => [item.name, item.used_in]),
    );
    expect(usedIn).toEqual({ 'Patata gallega': ['Pulpo á feira', 'Tortilla'], 'Pulpo cocido': ['Pulpo á feira'] });
  });

  it('says how much each size of a dish takes, the biggest first', async () => {
    const pulpo = await addItem('Pulpo cocido');
    await save({
      product_name: 'Pulpo á feira',
      lines: [
        { variant_id: MEDIA, stock_item_id: pulpo, quantity_milli: 130_000 },
        { variant_id: RACION, stock_item_id: pulpo, quantity_milli: 250_000 },
      ],
    });
    const res = await asStaff(app(), 'get', '/api/v1/stock', adjuster);
    expectMatchesOpenApi(res, 'inventory', 'getStock');
    expect(res.body.items[0].portions).toEqual([{ dish: 'Pulpo á feira', quantities_milli: [250_000, 130_000] }]);
  });

  it('drops a dish the catalog no longer shows', async () => {
    const pulpo = await addItem('Pulpo cocido');
    await save({ product_name: 'Pulpo', lines: [{ variant_id: RACION, stock_item_id: pulpo, quantity_milli: 1 }] });
    await db.pool.query('DELETE FROM product_names WHERE product_id = ?', [PRODUCT]);
    const res = await asStaff(app(), 'get', '/api/v1/stock', adjuster);
    expect(res.body.items[0].used_in).toEqual([]);
  });
});

describe('recipe.updated', () => {
  it('is published when a recipe is saved', async () => {
    await save({ product_name: 'Pulpo', lines: [] });
    const [rows] = await db.pool.query<RowDataPacket[]>("SELECT payload FROM outbox WHERE type = 'recipe.updated'");
    expect(rows.map((row) => (row['payload'] as { data: unknown }).data)).toEqual([{ product_id: PRODUCT }]);
  });
});

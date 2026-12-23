import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asStaff, ORIGIN, startIdentity, startOps, testApp, VENUE_ID, type Identity, type Ops } from './helpers.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let ops: Ops;
let manager: string;
let adjuster: string;
let floor: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  ops = await startOps();
  manager = await identity.sign(['stock.manage', 'stock.adjust']);
  adjuster = await identity.sign(['stock.adjust']);
  floor = await identity.sign(['orders.view']);
});

afterAll(async () => {
  await ops.close();
  await identity.close();
  await db.drop();
  await mysql.stop();
});

beforeEach(async () => {
  for (const table of ['shopping_list_lines', 'stock_items', 'suppliers', 'outbox']) {
    await db.pool.query(`DELETE FROM ${table}`);
  }
  ops.reset();
});

const app = () => testApp(identity, db.pool, ops.url);
const list = (token = adjuster) => asStaff(app(), 'get', '/api/v1/shopping-list', token);
const tick = (id: string, body: object, token = adjuster) =>
  asStaff(app(), 'patch', `/api/v1/shopping-list/items/${id}`, token).send(body);
const share = (token = manager) => asStaff(app(), 'post', '/api/v1/shopping-list/share', token);
const shared = (token: string) => request(app()).get(`/api/v1/share/${token}`);

async function addSupplier(name: string): Promise<string> {
  const res = await asStaff(app(), 'post', '/api/v1/suppliers', manager).send({ name });
  return String(res.body.id);
}

async function addItem(
  name: string,
  onHand: number,
  minLevel: number,
  extra: { tracking?: boolean; supplier_id?: string | null; archived?: boolean } = {},
): Promise<string> {
  const res = await asStaff(app(), 'post', '/api/v1/stock/items', manager).send({
    name,
    unit: 'g',
    min_level_milli: minLevel,
    tracking: extra.tracking ?? true,
    supplier_id: extra.supplier_id ?? null,
  });
  const id = String(res.body.id);
  await db.pool.query('UPDATE stock_items SET on_hand_milli = ? WHERE id = ?', [onHand, id]);
  if (extra.archived) await db.pool.query('UPDATE stock_items SET archived_at = NOW(3) WHERE id = ?', [id]);
  return id;
}

describe('GET /api/v1/shopping-list', () => {
  it('lists tracked active items under their minimum, by supplier then name, buying up to the minimum', async () => {
    const lonxas = await addSupplier('Lonxa de Vigo');
    const pulpo = await addItem('Pulpo', 1_000, 5_000, { supplier_id: lonxas });
    const almejas = await addItem('Almejas', 0, 2_000, { supplier_id: lonxas });
    const pan = await addItem('Pan', 3_000, 4_000);
    await addItem('Sal', 10_000, 1_000);
    await addItem('Aceite', 4_000, 4_000);
    await addItem('Hielo', 0, 9_000, { tracking: false });
    await addItem('Viejo', 0, 9_000, { archived: true });

    const res = await list();
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'inventory', 'getShoppingList');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.lines).toEqual([
      {
        stock_item_id: almejas,
        name: 'Almejas',
        unit: 'g',
        on_hand_milli: 0,
        min_level_milli: 2_000,
        quantity_milli: 2_000,
        bought: false,
        supplier_id: lonxas,
        supplier_name: 'Lonxa de Vigo',
      },
      {
        stock_item_id: pulpo,
        name: 'Pulpo',
        unit: 'g',
        on_hand_milli: 1_000,
        min_level_milli: 5_000,
        quantity_milli: 4_000,
        bought: false,
        supplier_id: lonxas,
        supplier_name: 'Lonxa de Vigo',
      },
      {
        stock_item_id: pan,
        name: 'Pan',
        unit: 'g',
        on_hand_milli: 3_000,
        min_level_milli: 4_000,
        quantity_milli: 1_000,
        bought: false,
        supplier_id: null,
        supplier_name: null,
      },
    ]);
  });

  it('answers an empty list when nothing is under its minimum', async () => {
    await addItem('Sal', 10_000, 1_000);
    expect((await list()).body).toEqual({ lines: [] });
  });

  it('only shows the items of the caller venue', async () => {
    const id = await addItem('Pulpo', 0, 1_000);
    await db.pool.query("UPDATE stock_items SET venue_id = '99999999-9999-4999-8999-999999999999' WHERE id = ?", [id]);
    expect((await list()).body.lines).toEqual([]);
  });

  it('refuses without a session and without stock.adjust', async () => {
    expect((await request(app()).get('/api/v1/shopping-list')).status).toBe(401);
    expect((await list(floor)).status).toBe(403);
  });
});

describe('PATCH /api/v1/shopping-list/items/{id}', () => {
  it('ticks a line as bought and keeps the tick', async () => {
    const pulpo = await addItem('Pulpo', 1_000, 5_000);
    const res = await tick(pulpo, { bought: true });
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'inventory', 'patchShoppingListItemsById');
    expect(res.body).toMatchObject({ stock_item_id: pulpo, bought: true, quantity_milli: 4_000 });
    expect((await list()).body.lines[0]).toMatchObject({ bought: true });
  });

  it('changes the quantity to buy and can untick it', async () => {
    const pulpo = await addItem('Pulpo', 1_000, 5_000);
    await tick(pulpo, { quantity_milli: 6_500, bought: true });
    const res = await tick(pulpo, { bought: false });
    expect(res.body).toMatchObject({ quantity_milli: 6_500, bought: false });
  });

  it('drops the line and its tick once the item is back at its minimum', async () => {
    const pulpo = await addItem('Pulpo', 1_000, 5_000);
    await tick(pulpo, { quantity_milli: 9_000, bought: true });
    await db.pool.query('UPDATE stock_items SET on_hand_milli = 5000 WHERE id = ?', [pulpo]);
    expect((await list()).body.lines).toEqual([]);
    await db.pool.query('UPDATE stock_items SET on_hand_milli = 0 WHERE id = ?', [pulpo]);
    expect((await list()).body.lines[0]).toMatchObject({ quantity_milli: 5_000, bought: false });
  });

  it('answers 404 for an item that is not on the list, unknown or not an id', async () => {
    const sal = await addItem('Sal', 10_000, 1_000);
    expect((await tick(sal, { bought: true })).status).toBe(404);
    expect((await tick('11111111-1111-4111-8111-111111111111', { bought: true })).status).toBe(404);
    const bad = await tick('nope', { bought: true });
    expect(bad.status).toBe(404);
    expect(bad.body.error.code).toBe('not_found');
  });

  it('refuses a bad body', async () => {
    const pulpo = await addItem('Pulpo', 1_000, 5_000);
    for (const body of [{}, { quantity_milli: 0 }, { quantity_milli: 1.5 }, { bought: 'yes' }, { extra: 1 }]) {
      const res = await tick(pulpo, body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('validation_error');
    }
  });

  it('refuses floor staff and a write without the CSRF header', async () => {
    const pulpo = await addItem('Pulpo', 1_000, 5_000);
    expect((await tick(pulpo, { bought: true }, floor)).status).toBe(403);
    const noCsrf = await request(app())
      .patch(`/api/v1/shopping-list/items/${pulpo}`)
      .set('Origin', ORIGIN)
      .set('Cookie', `__Host-bp_s_at=${adjuster}`)
      .send({ bought: true });
    expect(noCsrf.status).toBe(403);
  });
});

describe('POST /api/v1/shopping-list/share', () => {
  it('asks bp-ops for a 7 day shopping_list link of the venue with the caller session', async () => {
    const res = await share();
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'inventory', 'postShoppingListShare');
    expect(res.body.token).toBe('tok-1');
    expect(ops.created).toEqual([
      { body: { kind: 'shopping_list', ref_id: VENUE_ID, ttl_minutes: 10080 }, cookie: `__Host-bp_s_at=${manager}` },
    ]);
  });

  it('answers 502 share_failed when bp-ops refuses or is down', async () => {
    ops.failNext();
    const res = await share();
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('share_failed');
    const down = await asStaff(
      testApp(identity, db.pool, 'http://127.0.0.1:9'),
      'post',
      '/api/v1/shopping-list/share',
      manager,
    );
    expect(down.status).toBe(502);
  });

  it('refuses stock.adjust alone and a write without the CSRF header', async () => {
    expect((await share(adjuster)).status).toBe(403);
    const noCsrf = await request(app())
      .post('/api/v1/shopping-list/share')
      .set('Origin', ORIGIN)
      .set('Cookie', `__Host-bp_s_at=${manager}`);
    expect(noCsrf.status).toBe(403);
    expect(ops.created).toEqual([]);
  });
});

describe('GET /api/v1/share/{token}', () => {
  it('shows the current list without stock levels and without sign-in', async () => {
    const lonxa = await addSupplier('Lonxa de Vigo');
    const pulpo = await addItem('Pulpo', 1_000, 5_000, { supplier_id: lonxa });
    await tick(pulpo, { bought: true });
    ops.links.set('good', { kind: 'shopping_list', ref_id: VENUE_ID });
    const res = await shared('good');
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'inventory', 'getShareByToken');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      lines: [{ name: 'Pulpo', unit: 'g', quantity_milli: 4_000, bought: true, supplier_name: 'Lonxa de Vigo' }],
    });
  });

  it('answers 404 for an unknown token or a link of another kind', async () => {
    ops.links.set('other', { kind: 'export', ref_id: VENUE_ID });
    for (const token of ['missing', 'other']) {
      const res = await shared(token);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('not_found');
    }
  });

  it('answers 410 link_expired for an expired link', async () => {
    ops.links.set('old', 'expired');
    const res = await shared('old');
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('link_expired');
  });

  it('answers 404 for a token with characters a link never has, without asking bp-ops', async () => {
    const res = await shared('..%2Fhealthz');
    expect(res.status).toBe(404);
    expect(ops.reads).toEqual([]);
  });

  it('answers 502 when bp-ops fails', async () => {
    ops.failNext();
    expect((await shared('good')).status).toBe(502);
  });
});

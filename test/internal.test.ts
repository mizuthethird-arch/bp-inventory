import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asStaff, startIdentity, testApp, type Identity } from './helpers.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
});
afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

const app = () => testApp(identity, db.pool);
const read = async (path: string, scope = 'recipes.read') =>
  request(app())
    .get(path)
    .set('Authorization', `Bearer ${await identity.signService(scope)}`);

describe('the internal routes for bp-procurement', () => {
  it('give the recipe lines and the items in use with their supplier', async () => {
    const manager = await identity.sign(['stock.manage', 'stock.adjust']);
    const post = async (path: string, body: object) =>
      String((await asStaff(app(), 'post', `/api/v1${path}`, manager).send(body)).body.id);
    const contact = { name: 'Lonxa', email: 'lonxa@proveedor.test', phone: '+34 600 000 001' };
    const lonxa = await post('/suppliers', contact);
    const item = { unit: 'g', min_level_milli: 0 };
    const pulpo = await post('/stock/items', { ...item, name: 'Pulpo', supplier_id: lonxa });
    const sal = await post('/stock/items', { ...item, name: 'Sal' });
    const old = await post('/stock/items', { ...item, name: 'Viejo' });
    await asStaff(app(), 'patch', `/api/v1/stock/items/${old}`, manager).send({ archived: true });
    const lines = [{ variant_id: 'v-racion', stock_item_id: pulpo, quantity_milli: 250_000 }];
    await asStaff(app(), 'put', '/api/v1/products/11111111-1111-4111-8111-111111111111/recipe', manager).send({
      product_name: 'Pulpo á feira',
      lines,
    });

    const recipes = await read('/internal/recipes');
    expectMatchesOpenApi(recipes, 'inventory', 'getInternalRecipes');
    expect(recipes.body).toEqual({ lines });
    const items = await read('/internal/stock-items');
    expectMatchesOpenApi(items, 'inventory', 'getInternalStockItems');
    expect(items.body.items).toEqual([
      { id: pulpo, name: 'Pulpo', unit: 'g', on_hand_milli: 0, tracking: true, supplier: { id: lonxa, ...contact } },
      { id: sal, name: 'Sal', unit: 'g', on_hand_milli: 0, tracking: true, supplier: null },
    ]);
  });

  it.each(['/internal/recipes', '/internal/stock-items'])('%s refuses another scope and a browser', async (path) => {
    expect((await read(path, 'jobs.run')).status).toBe(403);
    expect((await request(app()).get(path).set('Cookie', 'a=1')).status).toBe(403);
  });
});

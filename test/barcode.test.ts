import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isBarcode } from '../src/domain/barcode.js';
import { asStaff, startIdentity, testApp, type Identity } from './helpers.js';

const EAN = '4006381333931';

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
  await db.pool.query('DELETE FROM stock_items');
});

const app = () => testApp(identity, db.pool);
const change = (id: string, body: object) => asStaff(app(), 'patch', `/api/v1/stock/items/${id}`, manager).send(body);
const lookup = (barcode: unknown) => asStaff(app(), 'post', '/api/v1/stock/lookup-barcode', adjuster).send({ barcode });
async function addItem(name: string): Promise<string> {
  const body = { name, unit: 'unit', min_level_milli: 0 };
  return String((await asStaff(app(), 'post', '/api/v1/stock/items', manager).send(body)).body.id);
}

describe('isBarcode', () => {
  it.each([EAN, '96385074', '036000291452'])('takes %s', (code) => {
    expect(isBarcode(code)).toBe(true);
  });

  it.each(['4006381333932', '96385075', '', '123', '40063813339310', '400638133393a', ` ${EAN}`])(
    'refuses %j',
    (code) => {
      expect(isBarcode(code)).toBe(false);
    },
  );
});

describe('the barcode of a stock item', () => {
  it('finds the item that has it', async () => {
    const id = await addItem('Agua 1,5 l');
    const saved = await change(id, { barcode: EAN });
    expectMatchesOpenApi(saved, 'inventory', 'patchStockItemsById');
    expect(saved.body.barcode).toBe(EAN);
    const found = await lookup(EAN);
    expect(found.status).toBe(200);
    expectMatchesOpenApi(found, 'inventory', 'postStockLookupBarcode');
    expect(found.body).toMatchObject({ id, name: 'Agua 1,5 l', used_in: [] });
  });

  it('shows the dishes that use the item it finds', async () => {
    const id = await addItem('Pulpo');
    await change(id, { barcode: EAN });
    await asStaff(app(), 'put', '/api/v1/products/11111111-1111-4111-8111-111111111111/recipe', manager).send({
      product_name: 'Pulpo á feira',
      lines: [{ variant_id: 'v', stock_item_id: id, quantity_milli: 1 }],
    });
    expect((await lookup(EAN)).body.used_in).toEqual(['Pulpo á feira']);
    await db.pool.query('DELETE FROM recipe_lines');
  });

  it('answers 404 barcode_unknown for a code nobody has, one that was taken off and one of an archived item', async () => {
    const id = await addItem('Agua');
    const unknown = await lookup(EAN);
    expect([unknown.status, unknown.body.error.code]).toEqual([404, 'barcode_unknown']);
    await change(id, { barcode: EAN });
    await change(id, { barcode: null });
    expect((await lookup(EAN)).status).toBe(404);
    await change(id, { barcode: EAN, archived: true });
    expect((await lookup(EAN)).status).toBe(404);
  });

  it('belongs to one item only, and stays when something else changes', async () => {
    const [first, second] = [await addItem('Agua'), await addItem('Gaseosa')];
    await change(first, { barcode: EAN });
    const refused = await change(second, { barcode: EAN });
    expect([refused.status, refused.body.error.code]).toEqual([409, 'duplicate_barcode']);
    expect((await change(first, { name: 'Agua grande' })).body.barcode).toBe(EAN);
  });

  it('refuses a code with a wrong check digit', async () => {
    const id = await addItem('Agua');
    expect((await change(id, { barcode: '4006381333932' })).status).toBe(400);
    for (const code of ['4006381333932', '', 12, null]) {
      const res = await lookup(code);
      expect([res.status, res.body.error.code]).toEqual([422, 'validation_error']);
    }
  });
});

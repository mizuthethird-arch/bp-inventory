import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createBroker, createOutbox, createRelay, withTransaction, type Broker } from '@barpraza/service-kit';
import {
  BAR_PRAZA_VENUE_ID,
  startMysql,
  startRabbit,
  type MysqlHandle,
  type RabbitHandle,
  type TestDatabase,
} from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMovementsService } from '../src/application/movements.service.js';
import { createOrderStock } from '../src/application/order-stock.service.js';
import { consumeProducts } from '../src/consumers/products.js';
import { createCatalogClient } from '../src/infrastructure/catalog-client.js';
import { saveProductName } from '../src/infrastructure/product-names.repository.js';

const PULPO = '11111111-1111-4111-8111-111111111111';
const TORTILLA = '33333333-3333-4333-8333-333333333333';

let products: Record<string, unknown> = {};
let status = 200;
let server: Server;
let catalogUrl: string;
let mysql: MysqlHandle;
let rabbit: RabbitHandle;
let db: TestDatabase;
let broker: Broker;

beforeAll(async () => {
  server = createServer((req, res) => {
    const found = products[String(req.url).replace('/api/v1/products/', '')];
    const code = status !== 200 ? status : found === undefined ? 404 : 200;
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(found ?? { error: { code: 'not_found', message: 'nope' } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  catalogUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  rabbit = await startRabbit();
  broker = createBroker(rabbit.url, { declareExchanges: true });
});

afterAll(async () => {
  await broker.close();
  await rabbit.stop();
  await db.drop();
  await mysql.stop();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(async () => {
  products = {};
  status = 200;
  await db.pool.query('DELETE FROM product_names');
});

const client = () => createCatalogClient({ catalogUrl });

async function names(): Promise<Record<string, string>> {
  const [rows] = await db.pool.query<RowDataPacket[]>('SELECT product_id, name FROM product_names');
  return Object.fromEntries(rows.map((row) => [String(row['product_id']), String(row['name'])]));
}

describe('catalog client', () => {
  it('reads the name of a product, and null when the catalog no longer shows it', async () => {
    products[PULPO] = { id: PULPO, name: 'Pulpo á feira', is_available: true };
    expect(await client().readProductName(PULPO)).toBe('Pulpo á feira');
    expect(await client().readProductName(TORTILLA)).toBeNull();
  });

  it('fails on an error status and on a body without a name', async () => {
    status = 503;
    await expect(client().readProductName(PULPO)).rejects.toThrow('503');
    status = 200;
    products[PULPO] = { id: PULPO };
    await expect(client().readProductName(PULPO)).rejects.toThrow();
  });

  it('refuses an id that is not a plain id, so it never reaches another path', async () => {
    await expect(client().readProductName('../menu')).rejects.toThrow('product id');
  });
});

describe('product names', () => {
  it('stores, renames and forgets a product', async () => {
    await saveProductName(db.pool, BAR_PRAZA_VENUE_ID, PULPO, 'Pulpo');
    await saveProductName(db.pool, BAR_PRAZA_VENUE_ID, PULPO, 'Pulpo á feira');
    expect(await names()).toEqual({ [PULPO]: 'Pulpo á feira' });
    await saveProductName(db.pool, BAR_PRAZA_VENUE_ID, PULPO, null);
    expect(await names()).toEqual({});
  });
});

describe('product.updated', () => {
  it('keeps the name of each changed product, and forgets one the catalog removed', async () => {
    const onError = vi.fn();
    await saveProductName(db.pool, BAR_PRAZA_VENUE_ID, TORTILLA, 'Tortilla');
    products[PULPO] = { id: PULPO, name: 'Pulpo á feira' };
    const consumer = await consumeProducts({
      broker,
      pool: db.pool,
      orderStock: createOrderStock(),
      movements: createMovementsService({ pool: db.pool }),
      readProductName: (id) => client().readProductName(id),
      onError,
      queue: 'inventory.events.products-test',
    });
    const catalog = createOutbox({ producer: 'catalog', venueId: BAR_PRAZA_VENUE_ID });
    await withTransaction(db.pool, async (tx) => {
      await catalog.enqueue(tx, 'product.updated', { product_id: PULPO, fields: ['name'] });
      await catalog.enqueue(tx, 'product.updated', { product_id: TORTILLA, fields: ['deleted'] });
    });
    const relay = createRelay({ pool: db.pool, broker, onError });
    relay.start();
    await vi.waitFor(async () => expect(await names()).toEqual({ [PULPO]: 'Pulpo á feira' }), { timeout: 10_000 });
    expect(onError).not.toHaveBeenCalled();
    await relay.stop();
    await consumer.stop();
  });
});

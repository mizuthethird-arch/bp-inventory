import { randomUUID } from 'node:crypto';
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
import { announceAvailability } from '../src/application/availability.js';
import { createMovementsService } from '../src/application/movements.service.js';
import { createOrderStock } from '../src/application/order-stock.service.js';
import { consumeProducts } from '../src/consumers/products.js';

const PULPO = '11111111-1111-4111-8111-111111111111';
const PIMENTON = '22222222-2222-4222-8222-222222222222';
const SERVILLETAS = '33333333-3333-4333-8333-333333333333';
const RACION = 'variant-racion';
const MEDIA = 'variant-media';
const TAPA = 'variant-tapa';
const VENUE = BAR_PRAZA_VENUE_ID;

let mysql: MysqlHandle;
let rabbit: RabbitHandle;
let db: TestDatabase;
const orderStock = createOrderStock();

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  rabbit = await startRabbit();
});

afterAll(async () => {
  await rabbit.stop();
  await db.drop();
  await mysql.stop();
});

async function item(id: string, name: string, onHand: number, extra: { min?: number; tracking?: boolean } = {}) {
  await db.pool.query(
    `INSERT INTO stock_items (id, venue_id, name, unit, on_hand_milli, min_level_milli, tracking) VALUES (?, ?, ?, 'g', ?, ?, ?)`,
    [id, VENUE, name, onHand, extra.min ?? 0, extra.tracking ?? true],
  );
}

async function recipe(variant: string, itemId: string, quantity: number) {
  await db.pool.query(
    'INSERT INTO recipe_lines (venue_id, product_id, variant_id, stock_item_id, quantity_milli) VALUES (?, ?, ?, ?, ?)',
    [VENUE, 'product-1', variant, itemId, quantity],
  );
}

beforeEach(async () => {
  for (const table of ['order_stock', 'recipe_lines', 'stock_movements', 'stock_items', 'outbox']) {
    await db.pool.query(`DELETE FROM ${table}`);
  }
  await item(PULPO, 'Pulpo', 500_000);
  await item(PIMENTON, 'Pimentón', 100_000);
  await item(SERVILLETAS, 'Servilletas', 0, { tracking: false });
  await recipe(RACION, PULPO, 250_000);
  await recipe(RACION, PIMENTON, 5_000);
  await recipe(RACION, SERVILLETAS, 1_000);
  await recipe(MEDIA, PULPO, 125_000);
  await recipe(TAPA, PULPO, 250_000);
});

const reserve = (orderId: string, lines: { variant_id: string; qty: number }[]) =>
  withTransaction(db.pool, (tx) => orderStock.reserve(tx, VENUE, orderId, lines));
const release = (orderId: string) => withTransaction(db.pool, (tx) => orderStock.release(tx, VENUE, orderId));

async function level(id: string): Promise<number> {
  const [rows] = await db.pool.query<RowDataPacket[]>('SELECT on_hand_milli FROM stock_items WHERE id = ?', [id]);
  return Number(rows[0]?.['on_hand_milli']);
}

async function events(type: string): Promise<Record<string, unknown>[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>(
    'SELECT payload FROM outbox WHERE type = ? ORDER BY occurred_at',
    [type],
  );
  return rows.map((row) => {
    const payload = typeof row['payload'] === 'string' ? JSON.parse(row['payload']) : row['payload'];
    return (payload as { data: Record<string, unknown> }).data;
  });
}

async function movements(): Promise<{ kind: string; delta: number }[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>(
    'SELECT kind, delta_milli FROM stock_movements ORDER BY created_at, id',
  );
  return rows.map((row) => ({ kind: String(row['kind']), delta: Number(row['delta_milli']) }));
}

describe('reserving the stock of an order', () => {
  it('takes the recipe of every line off the tracked items and answers ok', async () => {
    await reserve('order-1', [{ variant_id: RACION, qty: 1 }]);
    expect(await level(PULPO)).toBe(250_000);
    expect(await level(PIMENTON)).toBe(95_000);
    expect(await level(SERVILLETAS)).toBe(0);
    expect((await movements()).map((movement) => movement.kind)).toEqual(['sale', 'sale']);
    expect(await events('stock.reserved')).toEqual([{ order_id: 'order-1', ok: true, missing: [] }]);
    expect(await events('stock.depleted')).toEqual([]);
  });

  it('tells the catalog the dishes that can no longer be made once the item runs short', async () => {
    await reserve('order-1', [{ variant_id: RACION, qty: 2 }]);
    expect(await level(PULPO)).toBe(0);
    const depleted = await events('stock.depleted');
    expect(depleted).toHaveLength(1);
    expect(depleted[0]?.['stock_item_id']).toBe(PULPO);
    expect([...(depleted[0]?.['variant_ids'] as string[])].sort()).toEqual([MEDIA, RACION, TAPA]);
  });

  it('refuses an order the stock cannot cover and takes nothing', async () => {
    await reserve('order-1', [{ variant_id: RACION, qty: 3 }]);
    expect(await level(PULPO)).toBe(500_000);
    expect(await movements()).toEqual([]);
    expect(await events('stock.reserved')).toEqual([{ order_id: 'order-1', ok: false, missing: [RACION] }]);
  });

  it('answers ok again for an order that already holds stock without taking it twice', async () => {
    await reserve('order-1', [{ variant_id: RACION, qty: 1 }]);
    await reserve('order-1', [{ variant_id: RACION, qty: 1 }]);
    expect(await level(PULPO)).toBe(250_000);
    expect(await events('stock.reserved')).toHaveLength(2);
  });

  it('accepts a dish without a recipe and writes no movement', async () => {
    await reserve('order-1', [{ variant_id: 'no-recipe', qty: 4 }]);
    expect(await movements()).toEqual([]);
    expect(await events('stock.reserved')).toEqual([{ order_id: 'order-1', ok: true, missing: [] }]);
  });

  it('says stock.low once, when an item crosses its minimum', async () => {
    await db.pool.query('UPDATE stock_items SET min_level_milli = 300000 WHERE id = ?', [PULPO]);
    await reserve('order-1', [{ variant_id: MEDIA, qty: 1 }]);
    await reserve('order-2', [{ variant_id: MEDIA, qty: 1 }]);
    expect(await events('stock.low')).toEqual([{ stock_item_id: PULPO, on_hand: '250000', min_level: '300000' }]);
  });
});

describe('releasing the stock of an order', () => {
  it('gives back what the order took and tells the catalog the dishes that can be made again', async () => {
    await reserve('order-1', [{ variant_id: RACION, qty: 2 }]);
    await release('order-1');
    expect(await level(PULPO)).toBe(500_000);
    expect(await level(PIMENTON)).toBe(100_000);
    expect((await movements()).filter((movement) => movement.kind === 'return')).toHaveLength(2);
    const restored = await events('stock.restored');
    expect(restored).toHaveLength(1);
    expect([...(restored[0]?.['variant_ids'] as string[])].sort()).toEqual([MEDIA, RACION, TAPA]);
  });

  it('gives back nothing twice and nothing for an order that holds no stock', async () => {
    await reserve('order-1', [{ variant_id: RACION, qty: 1 }]);
    await release('order-1');
    await release('order-1');
    await release('unknown-order');
    expect(await level(PULPO)).toBe(500_000);
    expect((await movements()).filter((movement) => movement.kind === 'return')).toHaveLength(2);
  });

  it('keeps a dish off while another item of its recipe is still short', async () => {
    await reserve('order-1', [{ variant_id: RACION, qty: 2 }]);
    await db.pool.query('UPDATE stock_items SET on_hand_milli = 0 WHERE id = ?', [PIMENTON]);
    await release('order-1');
    const restored = await events('stock.restored');
    expect([...(restored[0]?.['variant_ids'] as string[])].sort()).toEqual([MEDIA, TAPA]);
  });
});

describe('announcing a change of level', () => {
  const announce = (before: number, after: number) =>
    withTransaction(db.pool, (tx) => announceAvailability(tx, VENUE, PULPO, before, after));

  it('says nothing when the level did not change or crossed no recipe', async () => {
    await announce(10, 10);
    await announce(10, 20);
    await announce(20, 10);
    expect(await events('stock.depleted')).toEqual([]);
    expect(await events('stock.restored')).toEqual([]);
  });
});

describe('releasing an order whose item is no longer tracked', () => {
  it('keeps the item as it is', async () => {
    await reserve('order-1', [{ variant_id: RACION, qty: 1 }]);
    await db.pool.query('UPDATE stock_items SET tracking = 0 WHERE id = ?', [PULPO]);
    await release('order-1');
    expect(await level(PULPO)).toBe(250_000);
  });
});

describe('inventory.reserve_stock and inventory.release_stock', () => {
  it('are read from the broker and answered with stock.reserved', async () => {
    const onError = vi.fn();
    const broker: Broker = createBroker(rabbit.url, { declareExchanges: true });
    const consumer = await consumeProducts({
      broker,
      pool: db.pool,
      orderStock,
      movements: createMovementsService({ pool: db.pool }),
      readProductName: () => Promise.resolve(null),
      onError,
    });
    const ordering = createOutbox({ producer: 'ordering', venueId: VENUE });
    const orderId = randomUUID();
    await withTransaction(db.pool, async (tx) => {
      await ordering.enqueue(tx, 'inventory.reserve_stock', {
        order_id: orderId,
        lines: [{ variant_id: RACION, qty: 1 }],
      });
    });
    const relay = createRelay({ pool: db.pool, broker, onError });
    relay.start();
    await vi.waitFor(async () => expect(await level(PULPO)).toBe(250_000), { timeout: 10_000 });
    await withTransaction(db.pool, async (tx) => {
      await ordering.enqueue(tx, 'inventory.release_stock', { order_id: orderId });
    });
    await vi.waitFor(async () => expect(await level(PULPO)).toBe(500_000), { timeout: 10_000 });
    expect(onError).not.toHaveBeenCalled();
    await relay.stop();
    await consumer.stop();
    await broker.close();
  });
});

describe('goods.received', () => {
  it('adds what a purchase order brought to the stock once, and leaves alone items that are gone or not tracked', async () => {
    const onError = vi.fn();
    const broker: Broker = createBroker(rabbit.url, { declareExchanges: true });
    const consumer = await consumeProducts({
      broker,
      pool: db.pool,
      orderStock,
      movements: createMovementsService({ pool: db.pool }),
      readProductName: () => Promise.resolve(null),
      onError,
    });
    const event = {
      id: randomUUID(),
      type: 'goods.received',
      occurred_at: new Date().toISOString(),
      producer: 'procurement',
      venue_id: VENUE,
      data: {
        po_id: randomUUID(),
        po_number: 12,
        staff_id: randomUUID(),
        staff_name: 'Uxía',
        lines: [
          { stock_item_id: randomUUID(), quantity_milli: 1_000 },
          { stock_item_id: SERVILLETAS, quantity_milli: 1_000 },
          { stock_item_id: PULPO, quantity_milli: 2_000_000 },
        ],
      },
    };
    const channel = await broker.confirmChannel();
    for (let times = 0; times < 2; times += 1) {
      channel.publish('bp.events', event.type, Buffer.from(JSON.stringify(event)), { messageId: event.id });
    }
    await channel.waitForConfirms();
    await channel.close();
    await vi.waitFor(async () => expect(await level(PULPO)).toBe(2_500_000), { timeout: 10_000 });
    expect(await level(SERVILLETAS)).toBe(0);
    const [movements] = await db.pool.query<RowDataPacket[]>(
      'SELECT kind, delta_milli, note, staff_name FROM stock_movements',
    );
    expect(movements).toEqual([
      { kind: 'in', delta_milli: 2_000_000, note: 'Pedido de compra n.º 12', staff_name: 'Uxía' },
    ]);
    expect(onError).not.toHaveBeenCalled();
    await consumer.stop();
    await broker.close();
  });
});

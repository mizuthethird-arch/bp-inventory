import { randomUUID } from 'node:crypto';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asStaff, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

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
  const tables = ['stock_count_lines', 'stock_counts', 'stock_movements', 'stock_items', 'outbox', 'idempotency_keys'];
  for (const table of tables) await db.pool.query(`DELETE FROM ${table}`);
});

const app = () => testApp(identity, db.pool);

async function addItem(name: string, extra: object = {}): Promise<string> {
  const res = await asStaff(app(), 'post', '/api/v1/stock/items', manager).send({
    name,
    unit: 'g',
    min_level_milli: 0,
    ...extra,
  });
  return String(res.body.id);
}

const move = (stock_item_id: string, kind: string, quantity_milli: number) =>
  asStaff(app(), 'post', '/api/v1/stock/movements', adjuster)
    .set('Idempotency-Key', randomUUID())
    .send({ stock_item_id, kind, quantity_milli });
const start = (token = adjuster) => asStaff(app(), 'post', '/api/v1/stock/counts', token).send();
const current = (token = adjuster) => asStaff(app(), 'get', '/api/v1/stock/counts/current', token);
const fill = (id: string, lines: object[], token = adjuster) =>
  asStaff(app(), 'put', `/api/v1/stock/counts/${id}/lines`, token).send({ lines });
const close = (id: string, body: object = {}, token = adjuster) =>
  asStaff(app(), 'post', `/api/v1/stock/counts/${id}/close`, token).send(body);

async function level(id: string): Promise<number> {
  const [rows] = await db.pool.query<RowDataPacket[]>('SELECT on_hand_milli FROM stock_items WHERE id = ?', [id]);
  return Number(rows[0]?.['on_hand_milli']);
}

async function events(type: string): Promise<Record<string, unknown>[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>('SELECT payload FROM outbox WHERE type = ?', [type]);
  return rows.map((row) => (typeof row['payload'] === 'string' ? JSON.parse(row['payload']) : row['payload']));
}

describe('POST /api/v1/stock/counts', () => {
  it('opens a count with one line per tracked item and the level as expected', async () => {
    const pulpo = await addItem('Pulpo');
    const aceite = await addItem('Aceite');
    await addItem('Servilletas', { tracking: false });
    const viejo = await addItem('Viejo');
    await asStaff(app(), 'patch', `/api/v1/stock/items/${viejo}`, manager).send({ archived: true });
    await move(pulpo, 'in', 3_000_000);
    const res = await start();
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'inventory', 'postStockCounts');
    expect(res.body).toMatchObject({ status: 'open', started_by: 'Uxía Test', closed_at: null, closed_by: null });
    expect(res.body.lines).toEqual([
      { stock_item_id: aceite, name: 'Aceite', unit: 'g', expected_milli: 0, counted_milli: null, delta_milli: null },
      {
        stock_item_id: pulpo,
        name: 'Pulpo',
        unit: 'g',
        expected_milli: 3_000_000,
        counted_milli: null,
        delta_milli: null,
      },
    ]);
    const audits = await events('audit.entry');
    expect(JSON.stringify(audits)).toContain('inventory.count_started');
  });

  it('refuses a second open count', async () => {
    await addItem('Pulpo');
    expect((await start()).status).toBe(201);
    const second = await start();
    expect(second.status).toBe(409);
    expectMatchesOpenApi(second, 'inventory', 'postStockCounts');
    expect(second.body.error.code).toBe('count_open');
  });

  it('lets only one of two starts at the same time win', async () => {
    await addItem('Pulpo');
    const statuses = (await Promise.all([start(), start()])).map((res) => res.status).sort();
    expect(statuses).toEqual([201, 409]);
  });
});

describe('GET /api/v1/stock/counts/current', () => {
  it('answers 404 without an open count and the count while one is open', async () => {
    const none = await current();
    expect(none.status).toBe(404);
    expectMatchesOpenApi(none, 'inventory', 'getStockCountsCurrent');
    await addItem('Pulpo');
    const started = await start();
    const res = await current();
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'inventory', 'getStockCountsCurrent');
    expect(res.body).toEqual(started.body);
  });
});

describe('PUT /api/v1/stock/counts/{id}/lines', () => {
  it('saves counted quantities, keeps the lines not sent and gives the same state twice', async () => {
    const pulpo = await addItem('Pulpo');
    const aceite = await addItem('Aceite');
    await move(pulpo, 'in', 3_000_000);
    const id = String((await start()).body.id);
    expect((await fill(id, [{ stock_item_id: aceite, counted_milli: 500 }])).status).toBe(200);
    const body = [{ stock_item_id: pulpo, counted_milli: 2_500_000 }];
    const first = await fill(id, body);
    const again = await fill(id, body);
    expect(first.status).toBe(200);
    expectMatchesOpenApi(first, 'inventory', 'putStockCountsByIdLines');
    expect(again.body).toEqual(first.body);
    expect(first.body.lines).toEqual([
      expect.objectContaining({ stock_item_id: aceite, counted_milli: 500, delta_milli: 500 }),
      expect.objectContaining({ stock_item_id: pulpo, counted_milli: 2_500_000, delta_milli: -500_000 }),
    ]);
  });

  it('refuses bad lines, an item outside the count, an unknown count and a closed one', async () => {
    const pulpo = await addItem('Pulpo');
    const id = String((await start()).body.id);
    for (const lines of [
      [],
      [{ stock_item_id: pulpo, counted_milli: -1 }],
      [{ stock_item_id: 'x', counted_milli: 1 }],
    ]) {
      const bad = await fill(id, lines);
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('validation_error');
    }
    const outside = await fill(id, [{ stock_item_id: randomUUID(), counted_milli: 1 }]);
    expect(outside.status).toBe(422);
    expectMatchesOpenApi(outside, 'inventory', 'putStockCountsByIdLines');
    expect(outside.body.error.code).toBe('unknown_line');
    expect((await fill(randomUUID(), [{ stock_item_id: pulpo, counted_milli: 1 }])).status).toBe(404);
    expect((await fill('not-an-id', [{ stock_item_id: pulpo, counted_milli: 1 }])).status).toBe(404);
    await close(id, { skip_uncounted: true });
    const closed = await fill(id, [{ stock_item_id: pulpo, counted_milli: 1 }]);
    expect(closed.status).toBe(409);
    expect(closed.body.error.code).toBe('count_closed');
  });
});

describe('POST /api/v1/stock/counts/{id}/close', () => {
  it('writes one count movement per differing line and closes the count', async () => {
    const pulpo = await addItem('Pulpo');
    const aceite = await addItem('Aceite');
    await move(pulpo, 'in', 3_000_000);
    await move(aceite, 'in', 1_000_000);
    const id = String((await start()).body.id);
    await fill(id, [
      { stock_item_id: pulpo, counted_milli: 2_400_000 },
      { stock_item_id: aceite, counted_milli: 1_000_000 },
    ]);
    const res = await close(id);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'inventory', 'postStockCountsByIdClose');
    expect(res.body).toMatchObject({ status: 'closed', closed_by: 'Uxía Test' });
    expect(res.body.closed_at).not.toBeNull();
    expect(await level(pulpo)).toBe(2_400_000);
    expect(await level(aceite)).toBe(1_000_000);
    const [rows] = await db.pool.query<RowDataPacket[]>(
      "SELECT stock_item_id, delta_milli, note FROM stock_movements WHERE kind = 'count'",
    );
    expect(rows).toEqual([{ stock_item_id: pulpo, delta_milli: -600_000, note: 'Recuento completo' }]);
    expect(JSON.stringify(await events('audit.entry'))).toContain('inventory.count_closed');
    expect((await current()).status).toBe(404);
    expect((await start()).status).toBe(201);
  });

  it('keeps the movements made while the count was open on top of the counted quantity', async () => {
    const pulpo = await addItem('Pulpo');
    await move(pulpo, 'in', 3_000_000);
    const id = String((await start()).body.id);
    await move(pulpo, 'waste', 500_000);
    await fill(id, [{ stock_item_id: pulpo, counted_milli: 2_800_000 }]);
    await move(pulpo, 'in', 1_000_000);
    expect((await close(id)).status).toBe(200);
    expect(await level(pulpo)).toBe(2_800_000 - 500_000 + 1_000_000);
  });

  it('publishes stock.low when the count takes an item under its minimum', async () => {
    const pulpo = await addItem('Pulpo', { min_level_milli: 2_000_000 });
    await move(pulpo, 'in', 3_000_000);
    const id = String((await start()).body.id);
    await fill(id, [{ stock_item_id: pulpo, counted_milli: 1_000_000 }]);
    await close(id);
    expect(await events('stock.low')).toEqual([
      expect.objectContaining({ data: { stock_item_id: pulpo, on_hand: '1000000', min_level: '2000000' } }),
    ]);
  });

  it('refuses uncounted lines unless skip_uncounted is true', async () => {
    const pulpo = await addItem('Pulpo');
    const aceite = await addItem('Aceite');
    await move(aceite, 'in', 700_000);
    const id = String((await start()).body.id);
    await fill(id, [{ stock_item_id: pulpo, counted_milli: 100_000 }]);
    const missing = await close(id);
    expect(missing.status).toBe(422);
    expectMatchesOpenApi(missing, 'inventory', 'postStockCountsByIdClose');
    expect(missing.body.error.code).toBe('lines_missing');
    expect(await level(pulpo)).toBe(0);
    const res = await close(id, { skip_uncounted: true });
    expect(res.status).toBe(200);
    expect(await level(pulpo)).toBe(100_000);
    expect(await level(aceite)).toBe(700_000);
  });

  it('leaves an item archived or untracked during the count untouched', async () => {
    const pulpo = await addItem('Pulpo');
    const id = String((await start()).body.id);
    await fill(id, [{ stock_item_id: pulpo, counted_milli: 900 }]);
    await asStaff(app(), 'patch', `/api/v1/stock/items/${pulpo}`, manager).send({ archived: true });
    expect((await close(id)).status).toBe(200);
    expect(await level(pulpo)).toBe(0);
  });

  it('refuses a bad body, an unknown count and a second close', async () => {
    await addItem('Pulpo');
    const id = String((await start()).body.id);
    const bad = await close(id, { skip_uncounted: 'yes' });
    expect(bad.status).toBe(400);
    expect((await close(randomUUID())).status).toBe(404);
    expect((await close('not-an-id')).status).toBe(404);
    await close(id, { skip_uncounted: true });
    const again = await close(id, { skip_uncounted: true });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('count_closed');
  });

  it('closes with an empty request body', async () => {
    const id = String((await start()).body.id);
    const res = await asStaff(app(), 'post', `/api/v1/stock/counts/${id}/close`, adjuster);
    expect(res.status).toBe(200);
  });
});

describe('counts of another venue and permissions', () => {
  it('never shows or changes the count of another venue', async () => {
    const pulpo = await addItem('Pulpo');
    const id = String((await start()).body.id);
    const other = await identity.sign(['stock.adjust'], { venue_id: randomUUID(), stf: randomUUID(), name: 'Otro' });
    expect((await current(other)).status).toBe(404);
    expect((await fill(id, [{ stock_item_id: pulpo, counted_milli: 1 }], other)).status).toBe(404);
    expect((await close(id, { skip_uncounted: true }, other)).status).toBe(404);
    expect((await start(other)).status).toBe(201);
    expect(VENUE_ID).not.toBe(other);
  });

  it('refuses a staff member without stock.adjust, no session and no CSRF', async () => {
    const none = await identity.sign([]);
    expect((await start(none)).status).toBe(403);
    expect((await current(none)).status).toBe(403);
    const anonymous = await asStaff(app(), 'post', '/api/v1/stock/counts', adjuster).set(
      'Cookie',
      '__Host-bp_csrf=inventory-csrf',
    );
    expect(anonymous.status).toBe(401);
    for (const path of ['/api/v1/stock/counts', `/api/v1/stock/counts/${randomUUID()}/close`]) {
      const noCsrf = await asStaff(app(), 'post', path, adjuster).unset('X-CSRF-Token');
      expect(noCsrf.status).toBe(403);
    }
    const noCsrf = await asStaff(app(), 'put', `/api/v1/stock/counts/${randomUUID()}/lines`, adjuster)
      .unset('X-CSRF-Token')
      .send({ lines: [] });
    expect(noCsrf.status).toBe(403);
  });
});

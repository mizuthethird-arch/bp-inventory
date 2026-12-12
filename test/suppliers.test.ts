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
  manager = await identity.sign(['stock.manage']);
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
const add = (body: object, token = manager) => asStaff(app(), 'post', '/api/v1/suppliers', token).send(body);
const full = { name: 'Mariscos Rías', phone: '+34 986 123 456', email: 'pedidos@rias.test', notes: 'Reparte martes' };

describe('POST /api/v1/suppliers', () => {
  it('adds a supplier with every field and audits it', async () => {
    const res = await add(full);
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'inventory', 'postSuppliers');
    expect(res.body).toMatchObject(full);
    const [rows] = await db.pool.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM outbox WHERE type = 'audit.entry'");
    expect(Number(rows[0]?.['n'])).toBe(1);
  });

  it('adds a supplier with a name only', async () => {
    const res = await add({ name: 'Panadería' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'Panadería', phone: null, email: null, notes: null });
  });

  it('answers 409 duplicate_name for a name already used', async () => {
    await add(full);
    const res = await add({ name: 'mariscos rías' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('duplicate_name');
    expectMatchesOpenApi(res, 'inventory', 'postSuppliers');
  });

  it.each([
    ['no name', { phone: '600000000' }],
    ['a phone with letters', { name: 'A', phone: '600-ABC' }],
    ['a phone too short', { name: 'A', phone: '12345' }],
    ['a bad email', { name: 'A', email: 'no-at-sign' }],
    ['notes over 500 characters', { name: 'A', notes: 'x'.repeat(501) }],
    ['an unknown field', { name: 'A', iban: 'ES00' }],
  ])('refuses %s with 400 validation_error', async (_name, body) => {
    const res = await add(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expectMatchesOpenApi(res, 'inventory', 'postSuppliers');
  });

  it('refuses a staff member without stock.manage', async () => {
    expect((await add(full, adjuster)).status).toBe(403);
  });

  it('refuses a write without the CSRF header', async () => {
    const res = await request(app())
      .post('/api/v1/suppliers')
      .set('Origin', ORIGIN)
      .set('Cookie', `__Host-bp_s_at=${manager}; __Host-bp_csrf=x`)
      .send(full);
    expect(res.status).toBe(403);
  });
});

it('refuses a write without an Origin header', async () => {
  const res = await request(app())
    .post('/api/v1/suppliers')
    .set('X-CSRF-Token', 'x')
    .set('Cookie', `__Host-bp_s_at=${manager}; __Host-bp_csrf=x`)
    .send(full);
  expect(res.status).toBe(403);
});

describe('GET /api/v1/suppliers', () => {
  it('lists the suppliers of the venue by name', async () => {
    await add({ name: 'Panadería' });
    await add(full);
    const other = await identity.sign(['stock.manage'], { venue_id: randomUUID() });
    await add({ name: 'Ajeno' }, other);
    const res = await asStaff(app(), 'get', '/api/v1/suppliers', adjuster);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(res, 'inventory', 'getSuppliers');
    expect(res.body.items.map((s: { name: string }) => s.name)).toEqual(['Mariscos Rías', 'Panadería']);
  });

  it('refuses a staff member without stock.adjust', async () => {
    const cook = await identity.sign(['console.status']);
    expect((await asStaff(app(), 'get', '/api/v1/suppliers', cook)).status).toBe(403);
  });
});

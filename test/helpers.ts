import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAuth, createLogger, type Broker, type DbPool } from '@barpraza/service-kit';
import { BAR_PRAZA_VENUE_ID } from '@barpraza/testing';
import type { Express } from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { createCountsService } from '../src/application/counts.service.js';
import { createMovementsService } from '../src/application/movements.service.js';
import { createStockService } from '../src/application/stock.service.js';
import { createRecipesService } from '../src/application/recipes.service.js';
import { createShoppingListService } from '../src/application/shopping-list.service.js';
import { createSuppliersService } from '../src/application/suppliers.service.js';
import { createOpsClient } from '../src/infrastructure/ops-client.js';

export const ORIGIN = 'https://bp.localhost';
export const CSRF = 'inventory-csrf';
export const STAFF_ID = '22222222-2222-4222-8222-222222222222';
export const VENUE_ID = BAR_PRAZA_VENUE_ID;
const ISSUER = 'https://identity.test';

export const broker = {
  channel: () => Promise.resolve({ close: () => Promise.resolve() }),
} as unknown as Broker;

/** A local JWKS server that signs staff tokens shaped like the ones identity issues. */
export async function startIdentity() {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return {
    auth: createAuth({
      jwksUrl: url,
      issuer: ISSUER,
      staffCookie: '__Host-bp_s_at',
      denylist: { has: () => Promise.resolve(false) },
    }),
    sign: (permissions: string[], extra: Record<string, unknown> = { stf: STAFF_ID, name: 'Uxía Test' }) =>
      new SignJWT({ venue_id: VENUE_ID, role: 'staff', permissions, ...extra })
        .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
        .setIssuer(ISSUER)
        .setAudience('staff')
        .setSubject('user-1')
        .setExpirationTime('10m')
        .sign(privateKey),
    signService: (scope: string) =>
      new SignJWT({ scope })
        .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
        .setIssuer(ISSUER)
        .setAudience('service')
        .setSubject('procurement')
        .setExpirationTime('5m')
        .sign(privateKey),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type Identity = Awaited<ReturnType<typeof startIdentity>>;

/** The app under test, wired like main.ts. */
export function testApp(identity: Identity, pool: DbPool, opsUrl = 'http://127.0.0.1:9'): Express {
  return buildApp({
    serviceName: 'bp-inventory',
    pool,
    logger: createLogger('silent'),
    broker,
    stock: createStockService({ pool }),
    movements: createMovementsService({ pool }),
    counts: createCountsService({ pool }),
    suppliers: createSuppliersService({ pool }),
    recipes: createRecipesService({ pool }),
    shoppingList: createShoppingListService({ pool, ops: createOpsClient({ opsUrl }) }),
    auth: identity.auth,
    venueId: VENUE_ID,
    staffCookie: '__Host-bp_s_at',
    csrfCookie: '__Host-bp_csrf',
    csrfAllowedOrigins: [ORIGIN],
  });
}

/** A request with a staff session and a valid CSRF pair. */
export function asStaff(app: Express, method: 'get' | 'post' | 'patch' | 'put', path: string, token: string) {
  const agent = request(app);
  return agent[method](path)
    .set('Origin', ORIGIN)
    .set('X-CSRF-Token', CSRF)
    .set('Cookie', `__Host-bp_s_at=${token}; __Host-bp_csrf=${CSRF}`);
}

type SharedRef = { kind: string; ref_id: string } | 'expired';

/** A fake bp-ops for share links: records the links asked for and answers the ones put in links. */
export async function startOps() {
  const links = new Map<string, SharedRef>();
  const created: { body: unknown; cookie: string | undefined }[] = [];
  const reads: string[] = [];
  let fail = false;
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk.toString()));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (fail) {
        fail = false;
        res.statusCode = 500;
        return res.end('{}');
      }
      if (req.method === 'POST') {
        created.push({ body: JSON.parse(raw) as unknown, cookie: req.headers.cookie });
        res.statusCode = 201;
        return res.end(
          JSON.stringify({ token: `tok-${String(created.length)}`, expires_at: '2026-12-18T10:00:00.000Z' }),
        );
      }
      const token = decodeURIComponent(String(req.url).split('/').pop() ?? '');
      reads.push(token);
      const found = links.get(token);
      if (found === undefined) {
        res.statusCode = 404;
        return res.end(JSON.stringify({ error: { code: 'not_found', message: 'Link not found' } }));
      }
      if (found === 'expired') {
        res.statusCode = 410;
        return res.end(JSON.stringify({ error: { code: 'link_expired', message: 'This link has expired' } }));
      }
      res.end(JSON.stringify(found));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    links,
    created,
    reads,
    failNext: () => {
      fail = true;
    },
    reset: () => {
      links.clear();
      created.length = 0;
      reads.length = 0;
      fail = false;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type Ops = Awaited<ReturnType<typeof startOps>>;

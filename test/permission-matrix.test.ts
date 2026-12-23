import { createAuth, createLogger, type DbPool } from '@barpraza/service-kit';
import {
  checkPermissionMatrix,
  permissionCases,
  routesMissingFromContract,
  startTestJwks,
  type TestJwks,
} from '@barpraza/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createCountsService } from '../src/application/counts.service.js';
import { createMovementsService } from '../src/application/movements.service.js';
import { createRecipesService } from '../src/application/recipes.service.js';
import { createShoppingListService } from '../src/application/shopping-list.service.js';
import { createStockService } from '../src/application/stock.service.js';
import { createSuppliersService } from '../src/application/suppliers.service.js';
import { createOpsClient } from '../src/infrastructure/ops-client.js';
import { broker, ORIGIN, VENUE_ID } from './helpers.js';

const pool = { query: () => Promise.resolve([[{ ok: 1 }], []]) } as unknown as DbPool;

let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  jwks = await startTestJwks();
  const auth = createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer });
  app = buildApp({
    serviceName: 'bp-inventory',
    pool,
    logger: createLogger('silent'),
    broker,
    stock: createStockService({ pool }),
    movements: createMovementsService({ pool }),
    counts: createCountsService({ pool }),
    suppliers: createSuppliersService({ pool }),
    recipes: createRecipesService({ pool }),
    shoppingList: createShoppingListService({ pool, ops: createOpsClient({ opsUrl: 'http://127.0.0.1:9' }) }),
    auth,
    venueId: VENUE_ID,
    staffCookie: 'bp_staff',
    csrfCookie: 'bp_csrf',
    csrfAllowedOrigins: [ORIGIN],
  });
});
afterAll(() => jwks.close());

describe('permission matrix generated from inventory.yaml', () => {
  it('has cases for the guarded routes', () => {
    expect(permissionCases('inventory').length).toBeGreaterThan(0);
  });

  it('refuses every caller the contract does not allow', async () => {
    expect(await checkPermissionMatrix(app, 'inventory', jwks)).toEqual([]);
  });

  it('registers no route the contract does not declare', () => {
    expect(routesMissingFromContract(app, 'inventory')).toEqual([]);
  });
});

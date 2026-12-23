import {
  createAuth,
  createBroker,
  createLogger,
  createPool,
  createRelay,
  createSessionDenylist,
  listenForShutdown,
} from '@barpraza/service-kit';
import { Redis } from 'ioredis';
import { buildApp } from './app.js';
import { createCountsService } from './application/counts.service.js';
import { createOrderStock } from './application/order-stock.service.js';
import { createMovementsService } from './application/movements.service.js';
import { createStockService } from './application/stock.service.js';
import { createRecipesService } from './application/recipes.service.js';
import { createShoppingListService } from './application/shopping-list.service.js';
import { createSuppliersService } from './application/suppliers.service.js';
import { loadInventoryConfig } from './config.js';
import { consumeProducts } from './consumers/products.js';
import { createCatalogClient } from './infrastructure/catalog-client.js';
import { createOpsClient } from './infrastructure/ops-client.js';

const config = loadInventoryConfig();
const logger = createLogger(config.LOG_LEVEL);
const pool = createPool(config);
const broker = createBroker(config.RABBITMQ_URL);
const valkey = new Redis(config.VALKEY_URL, { maxRetriesPerRequest: 1 });
valkey.on('error', (error) => logger.error({ err: error }, 'valkey failed'));
const relay = createRelay({ pool, broker, onError: (error) => logger.error({ err: error }, 'outbox relay failed') });
relay.start();
const catalog = createCatalogClient({ catalogUrl: config.CATALOG_URL });
const movements = createMovementsService({ pool });
const products = await consumeProducts({
  broker,
  pool,
  orderStock: createOrderStock(),
  movements,
  readProductName: (id) => catalog.readProductName(id),
  onError: (error) => logger.error({ err: error }, 'product.updated failed'),
});

const app = buildApp({
  serviceName: config.SERVICE_NAME,
  pool,
  logger,
  broker,
  stock: createStockService({ pool }),
  movements,
  counts: createCountsService({ pool }),
  suppliers: createSuppliersService({ pool }),
  recipes: createRecipesService({ pool }),
  shoppingList: createShoppingListService({ pool, ops: createOpsClient({ opsUrl: config.OPS_URL }) }),
  venueId: config.VENUE_ID,
  auth: createAuth({
    jwksUrl: config.JWKS_URL,
    issuer: config.JWT_ISSUER,
    staffCookie: config.STAFF_COOKIE,
    denylist: createSessionDenylist(valkey),
  }),
  staffCookie: config.STAFF_COOKIE,
  csrfCookie: config.CSRF_COOKIE,
  csrfAllowedOrigins: config.CSRF_ALLOWED_ORIGINS,
});
const server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'listening');
});
listenForShutdown({
  server,
  pool,
  logger,
  consumers: [relay, products, { stop: () => broker.close() }, { stop: async () => valkey.disconnect() }],
});

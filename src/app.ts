import { createService, pingBroker, pingDb, type Broker, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import type { StockService } from './application/stock.service.js';
import type { SuppliersService } from './application/suppliers.service.js';
import { createGuards, type GuardDeps } from './http/guards.js';
import { registerStockRoutes } from './http/stock.js';
import { registerSupplierRoutes } from './http/suppliers.js';

export interface AppDeps extends GuardDeps {
  serviceName: string;
  pool: DbPool;
  logger: Logger;
  broker: Broker;
  stock: StockService;
  suppliers: SuppliersService;
}

/** Builds bp-inventory: the health routes of service-kit (/readyz checks MySQL and RabbitMQ), stock items and suppliers. */
export function buildApp(deps: AppDeps): Express {
  const guards = createGuards(deps);
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: () => pingDb(deps.pool),
    pingBroker: () => pingBroker(deps.broker),
    routes: (app) => {
      registerStockRoutes(app, { service: deps.stock, guards });
      registerSupplierRoutes(app, { service: deps.suppliers, guards });
    },
  });
}

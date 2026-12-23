import { createService, pingBroker, pingDb, type Broker, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import type { CountsService } from './application/counts.service.js';
import type { MovementsService } from './application/movements.service.js';
import type { RecipesService } from './application/recipes.service.js';
import type { ShoppingListService } from './application/shopping-list.service.js';
import type { StockService } from './application/stock.service.js';
import type { SuppliersService } from './application/suppliers.service.js';
import { registerCountRoutes } from './http/counts.js';
import { createGuards, type GuardDeps } from './http/guards.js';
import { registerInternalRoutes } from './http/internal.js';
import { registerMovementRoutes } from './http/movements.js';
import { registerRecipeRoutes } from './http/recipes.js';
import { registerShoppingListRoutes } from './http/shopping-list.js';
import { registerStockRoutes } from './http/stock.js';
import { registerSupplierRoutes } from './http/suppliers.js';

export interface AppDeps extends GuardDeps {
  serviceName: string;
  pool: DbPool;
  logger: Logger;
  broker: Broker;
  stock: StockService;
  movements: MovementsService;
  counts: CountsService;
  suppliers: SuppliersService;
  recipes: RecipesService;
  shoppingList: ShoppingListService;
  /** The venue the internal routes answer for. */
  venueId: string;
}

/** Builds bp-inventory: the health routes of service-kit (/readyz checks MySQL and RabbitMQ), stock items, movements, counts, suppliers, recipes and the shopping list. */
export function buildApp(deps: AppDeps): Express {
  const guards = createGuards(deps);
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: () => pingDb(deps.pool),
    pingBroker: () => pingBroker(deps.broker),
    routes: (app) => {
      registerStockRoutes(app, { service: deps.stock, guards });
      registerMovementRoutes(app, { service: deps.movements, guards, pool: deps.pool });
      registerCountRoutes(app, { service: deps.counts, guards });
      registerSupplierRoutes(app, { service: deps.suppliers, guards });
      registerRecipeRoutes(app, { service: deps.recipes, guards });
      registerShoppingListRoutes(app, { service: deps.shoppingList, guards });
      registerInternalRoutes(app, deps);
    },
  });
}

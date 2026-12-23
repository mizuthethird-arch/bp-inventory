import { AppError, type createAuth, type DbPool } from '@barpraza/service-kit';
import type { Express, NextFunction, Request, Response } from 'express';
import { listAllRecipeLines } from '../infrastructure/recipes.repository.js';
import { listItemsWithSupplier } from '../infrastructure/stock-items.repository.js';

export interface InternalRoutesDeps {
  auth: Pick<ReturnType<typeof createAuth>, 'requireService'>;
  pool: DbPool;
  /** The venue the internal routes answer for. */
  venueId: string;
}

/** /internal/* is for services on the compose network only: a request that carries a browser cookie is refused. */
function refuseCookies(req: Request, _res: Response, next: NextFunction): void {
  if (req.headers.cookie) throw new AppError('forbidden', 'Forbidden');
  next();
}

/** The recipes and the stock items with their supplier, for bp-procurement (recipes.read). */
export function registerInternalRoutes(app: Express, { auth, pool, venueId }: InternalRoutesDeps): void {
  const reader = auth.requireService('recipes.read');

  app.get('/internal/recipes', refuseCookies, reader, async (_req, res) => {
    res.json({ lines: await listAllRecipeLines(pool, venueId) });
  });

  app.get('/internal/stock-items', refuseCookies, reader, async (_req, res) => {
    res.json({ items: await listItemsWithSupplier(pool, venueId) });
  });
}

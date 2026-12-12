import type { Express } from 'express';
import { z } from 'zod';
import type { RecipesService } from '../application/recipes.service.js';
import { MAX_MILLI } from '../domain/stock-item.js';
import { actorOf } from './actor.js';
import { readBody, refuse } from './body.js';
import type { Guards } from './guards.js';

const productId = z.string().regex(/^[0-9a-f-]{1,36}$/i);
const line = z.strictObject({
  variant_id: z.string().min(1).max(36),
  stock_item_id: z.uuid(),
  quantity_milli: z.int().min(1).max(MAX_MILLI),
});
const input = z
  .strictObject({
    product_name: z.string().trim().min(1).max(160),
    lines: z.array(line).max(50),
  })
  .refine((body) => {
    const keys = body.lines.map((l) => `${l.variant_id} ${l.stock_item_id}`);
    return new Set(keys).size === keys.length;
  });
const BODY_MESSAGE = `product_name is 1 to 160 characters, up to 50 lines, each with variant_id, a stock_item_id used once per variant and quantity_milli from 1 to ${String(MAX_MILLI)}`;

/** Registers reading and replacing the recipe of a dish (stock.manage, writes with CSRF). */
export function registerRecipeRoutes(
  app: Express,
  { service, guards }: { service: RecipesService; guards: Guards },
): void {
  app.get('/api/v1/products/:id/recipe', guards.manager, async (req, res) => {
    const id = productId.safeParse(req.params['id']);
    if (!id.success) return refuse(res, 404, 'not_found', 'No such product');
    res.json(await service.read(actorOf(req, res, guards.staffCookie).venueId, id.data));
  });

  app.put('/api/v1/products/:id/recipe', guards.manager, guards.csrf, async (req, res) => {
    const id = productId.safeParse(req.params['id']);
    if (!id.success) return refuse(res, 404, 'not_found', 'No such product');
    const body = readBody(req, res, input, BODY_MESSAGE);
    if (body === null) return;
    const result = await service.replace(actorOf(req, res, guards.staffCookie), id.data, body);
    if ('invalid' in result)
      return refuse(res, 422, 'unknown_item', 'A stock item is not in this venue or is archived');
    res.json(result);
  });
}

import type { Express } from 'express';
import { z } from 'zod';
import type { ShoppingListService } from '../application/shopping-list.service.js';
import { MAX_MILLI } from '../domain/stock-item.js';
import { actorOf } from './actor.js';
import { readBody, refuse } from './body.js';
import { readCookie } from './csrf.js';
import type { Guards } from './guards.js';

const itemId = z.uuid();
const shareToken = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const patch = z
  .strictObject({ quantity_milli: z.int().min(1).max(MAX_MILLI), bought: z.boolean() })
  .partial()
  .refine((value) => Object.keys(value).length > 0);
const BODY_MESSAGE = `send bought true or false and or quantity_milli, a whole number from 1 to ${String(MAX_MILLI)}`;

/** Registers the shopping list (stock.adjust), sharing it (stock.manage) and the public read-only shared list. */
export function registerShoppingListRoutes(
  app: Express,
  { service, guards }: { service: ShoppingListService; guards: Guards },
): void {
  app.get('/api/v1/shopping-list', guards.adjuster, async (req, res) => {
    res.json({ lines: await service.list(actorOf(req, res, guards.staffCookie).venueId) });
  });

  app.patch('/api/v1/shopping-list/items/:id', guards.adjuster, guards.csrf, async (req, res) => {
    const id = itemId.safeParse(req.params['id']);
    if (!id.success) return refuse(res, 404, 'not_found', 'The item is not on the shopping list');
    const body = readBody(req, res, patch, BODY_MESSAGE);
    if (body === null) return;
    const line = await service.change(actorOf(req, res, guards.staffCookie).venueId, id.data, body);
    if (line === null) return refuse(res, 404, 'not_found', 'The item is not on the shopping list');
    res.json(line);
  });

  app.post('/api/v1/shopping-list/share', guards.manager, guards.csrf, async (req, res) => {
    const cookie = `${guards.staffCookie}=${readCookie(req, guards.staffCookie)}`;
    const link = await service.share(actorOf(req, res, guards.staffCookie).venueId, cookie);
    if (link === 'failed') return refuse(res, 502, 'share_failed', 'The link could not be made, try again');
    res.status(201).json(link);
  });

  app.get('/api/v1/share/:token', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const token = shareToken.safeParse(req.params['token']);
    if (!token.success) return refuse(res, 404, 'not_found', 'Link not found');
    const lines = await service.readShared(token.data);
    if (lines === 'not_found') return refuse(res, 404, 'not_found', 'Link not found');
    if (lines === 'expired') return refuse(res, 410, 'link_expired', 'This link has expired');
    if (lines === 'failed') return refuse(res, 502, 'share_failed', 'The list could not be read, try again');
    res.json({ lines });
  });
}


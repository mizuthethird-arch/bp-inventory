import type { Express, Response } from 'express';
import { z } from 'zod';
import type { Refusal, StockService } from '../application/stock.service.js';
import { isBarcode } from '../domain/barcode.js';
import { MAX_MILLI, STOCK_UNITS } from '../domain/stock-item.js';
import { actorOf } from './actor.js';
import { readBody, refuse } from './body.js';
import type { Guards } from './guards.js';

const name = z.string().trim().min(1).max(80);
const unit = z.enum(STOCK_UNITS);
const minLevel = z.int().min(0).max(MAX_MILLI);
const supplierId = z.uuid().nullable();
const barcode = z.string().refine(isBarcode);
const lookup = z.strictObject({ barcode });
const input = z.strictObject({
  name,
  unit,
  min_level_milli: minLevel,
  tracking: z.boolean().default(true),
  supplier_id: supplierId.default(null),
});
const patch = z
  .strictObject({
    name,
    unit,
    min_level_milli: minLevel,
    tracking: z.boolean(),
    supplier_id: supplierId,
    barcode: barcode.nullable(),
    archived: z.boolean(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0);
const itemId = z.uuid();
const BODY_MESSAGE = `name is 1 to 80 characters, unit is g, ml or unit, min_level_milli is a whole number from 0 to ${String(MAX_MILLI)}, supplier_id is a supplier id or null, barcode is an EAN-8, UPC-A or EAN-13 or null`;

const CONFLICTS = {
  unit_locked: 'The item has stock in its unit',
  duplicate_name: 'Another item has this name',
  duplicate_barcode: 'Another item has this barcode',
};

function answerRefusal(res: Response, refusal: Refusal): void {
  if ('invalid' in refusal) return refuse(res, 400, 'validation_error', refusal.invalid);
  refuse(res, 409, refusal.conflict, CONFLICTS[refusal.conflict]);
}

/** Registers the stock list (stock.adjust) and creating and editing stock items (stock.manage, with CSRF). */
export function registerStockRoutes(
  app: Express,
  { service, guards }: { service: StockService; guards: Guards },
): void {
  app.get('/api/v1/stock', guards.adjuster, async (req, res) => {
    res.json({ items: await service.list(actorOf(req, res, guards.staffCookie).venueId) });
  });

  app.post('/api/v1/stock/lookup-barcode', guards.adjuster, guards.csrf, async (req, res) => {
    const body = lookup.safeParse(req.body);
    if (!body.success) return refuse(res, 422, 'validation_error', 'barcode is an EAN-8, UPC-A or EAN-13');
    const item = await service.find(actorOf(req, res, guards.staffCookie).venueId, body.data.barcode);
    if (item === null) return refuse(res, 404, 'barcode_unknown', 'No item has this barcode');
    res.json(item);
  });

  app.post('/api/v1/stock/items', guards.manager, guards.csrf, async (req, res) => {
    const body = readBody(req, res, input, BODY_MESSAGE);
    if (body === null) return;
    const result = await service.create(actorOf(req, res, guards.staffCookie), body);
    if ('conflict' in result || 'invalid' in result) return answerRefusal(res, result);
    res.status(201).json(result);
  });

  app.patch('/api/v1/stock/items/:id', guards.manager, guards.csrf, async (req, res) => {
    const id = itemId.safeParse(req.params['id']);
    if (!id.success) return refuse(res, 404, 'not_found', 'No such stock item');
    const body = readBody(req, res, patch, BODY_MESSAGE);
    if (body === null) return;
    const result = await service.change(actorOf(req, res, guards.staffCookie), id.data, body);
    if (result === null) return refuse(res, 404, 'not_found', 'No such stock item');
    if ('conflict' in result || 'invalid' in result) return answerRefusal(res, result);
    res.json(result);
  });
}

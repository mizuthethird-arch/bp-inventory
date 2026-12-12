import type { Express, Response } from 'express';
import { z } from 'zod';
import type { CountRefusal, CountsService } from '../application/counts.service.js';
import { MAX_MILLI } from '../domain/stock-item.js';
import type { StockCount } from '../infrastructure/stock-counts.repository.js';
import { actorOf } from './actor.js';
import { readBody, refuse } from './body.js';
import type { Guards } from './guards.js';

const countId = z.uuid();
const lines = z.strictObject({
  lines: z
    .array(z.strictObject({ stock_item_id: z.uuid(), counted_milli: z.int().min(0).max(MAX_MILLI) }))
    .min(1)
    .max(500),
});
const closing = z.strictObject({ skip_uncounted: z.boolean().default(false) });
const LINES_MESSAGE = `lines is 1 to 500 items, each a stock_item_id and a counted_milli from 0 to ${String(MAX_MILLI)}`;

const MESSAGES: Record<string, string> = {
  count_open: 'Another count is open',
  count_closed: 'The count is closed',
  unknown_line: 'An item is not part of the count',
  lines_missing: 'Some lines are not counted',
};

function answer(res: Response, result: StockCount | CountRefusal, status = 200): void {
  if ('missing' in result) return refuse(res, 404, 'not_found', 'No such count');
  if ('conflict' in result) return refuse(res, 409, result.conflict, String(MESSAGES[result.conflict]));
  if ('unprocessable' in result) return refuse(res, 422, result.unprocessable, String(MESSAGES[result.unprocessable]));
  res.status(status).json(result);
}

/** Registers full counts for stock.adjust: start, the open count, counted lines and close, the changes with CSRF. */
export function registerCountRoutes(app: Express, { service, guards }: { service: CountsService; guards: Guards }) {
  app.post('/api/v1/stock/counts', guards.adjuster, guards.csrf, async (req, res) => {
    answer(res, await service.start(actorOf(req, res, guards.staffCookie)), 201);
  });

  app.get('/api/v1/stock/counts/current', guards.adjuster, async (req, res) => {
    const count = await service.current(actorOf(req, res, guards.staffCookie).venueId);
    if (count === null) return refuse(res, 404, 'not_found', 'No count is open');
    res.json(count);
  });

  app.put('/api/v1/stock/counts/:id/lines', guards.adjuster, guards.csrf, async (req, res) => {
    const id = countId.safeParse(req.params['id']);
    if (!id.success) return refuse(res, 404, 'not_found', 'No such count');
    const body = readBody(req, res, lines, LINES_MESSAGE);
    if (body === null) return;
    answer(res, await service.fill(actorOf(req, res, guards.staffCookie), id.data, body.lines));
  });

  app.post('/api/v1/stock/counts/:id/close', guards.adjuster, guards.csrf, async (req, res) => {
    const id = countId.safeParse(req.params['id']);
    if (!id.success) return refuse(res, 404, 'not_found', 'No such count');
    const body = closing.safeParse(req.body ?? {});
    if (!body.success) return refuse(res, 400, 'validation_error', 'skip_uncounted is true or false');
    const actor = actorOf(req, res, guards.staffCookie);
    answer(res, await service.close(actor, id.data, body.data.skip_uncounted));
  });
}

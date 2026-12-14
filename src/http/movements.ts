import { AppError, idempotent, type DbPool } from '@barpraza/service-kit';
import type { Express, Response } from 'express';
import { z } from 'zod';
import type { MovementsService, NewMovement } from '../application/movements.service.js';
import { MAX_MILLI } from '../domain/stock-item.js';
import { ENTERED_KINDS, madridDayStart, MOVEMENT_KINDS } from '../domain/stock-movement.js';
import type { MovementFilter } from '../infrastructure/stock-movements.repository.js';
import { actorOf } from './actor.js';
import { refuse } from './body.js';
import type { Guards } from './guards.js';

const kind = z.enum(ENTERED_KINDS);
const input = z
  .strictObject({
    stock_item_id: z.uuid(),
    kind,
    quantity_milli: z.int().min(0).max(MAX_MILLI),
    note: z.string().trim().max(200).nullable().default(null),
  })
  .refine((value) => value.kind === 'count' || value.quantity_milli > 0);
const BODY_MESSAGE = `stock_item_id is an item id, kind is in, waste or count, quantity_milli is a whole number up to ${String(MAX_MILLI)} (above zero for in and waste), note is up to 200 characters`;

const day = z.iso.date();
const query = z.object({
  stock_item_id: z.uuid().optional(),
  kind: z.enum(MOVEMENT_KINDS).optional(),
  from: day.optional(),
  to: day.optional(),
  cursor: z.string().optional(),
});
const cursor = z.tuple([z.iso.datetime(), z.uuid()]);

function nextDay(date: string): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

/** The filter of a history request, or null when a filter or the cursor is not valid. */
function filterOf(raw: unknown): MovementFilter | null {
  const parsed = query.safeParse(raw);
  if (!parsed.success) return null;
  const { stock_item_id, kind: wanted, from, to } = parsed.data;
  const filter: MovementFilter = {
    stockItemId: stock_item_id,
    kind: wanted,
    from: from === undefined ? undefined : madridDayStart(from),
    before: to === undefined ? undefined : madridDayStart(nextDay(to)),
  };
  if (parsed.data.cursor === undefined) return filter;
  const after = cursor.safeParse(Buffer.from(parsed.data.cursor, 'base64url').toString('utf8').split('|'));
  if (!after.success) return null;
  return { ...filter, after: { createdAt: new Date(after.data[0]), id: after.data[1] } };
}

/** Registers recording a movement (idempotent, with CSRF) and the movement history, both for stock.adjust. */
export function registerMovementRoutes(
  app: Express,
  { service, guards, pool }: { service: MovementsService; guards: Guards; pool: DbPool },
): void {
  app.get('/api/v1/stock/movements', guards.adjuster, async (req, res) => {
    const filter = filterOf(req.query);
    if (filter === null) return refuse(res, 400, 'validation_error', 'Bad stock_item_id, kind, from, to or cursor');
    res.json(await service.list(actorOf(req, res, guards.staffCookie).venueId, filter));
  });

  app.post(
    '/api/v1/stock/movements',
    guards.adjuster,
    guards.csrf,
    idempotent(pool, 'inventory.movement', async (req, tx) => {
      const body = input.safeParse(req.body);
      if (!body.success) throw new AppError('validation_error', BODY_MESSAGE);
      const actor = actorOf(req, req.res as Response, guards.staffCookie);
      const result = await service.record(tx, actor, body.data as NewMovement);
      if ('missing' in result)
        return { status: 404, body: { error: { code: 'not_found', message: 'No such stock item' } } };
      if ('conflict' in result) {
        const message = result.conflict === 'item_archived' ? 'The item is archived' : 'The item does not track stock';
        return { status: 409, body: { error: { code: result.conflict, message } } };
      }
      return { status: 201, body: result };
    }),
  );
}

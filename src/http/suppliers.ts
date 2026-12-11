import type { Express } from 'express';
import { z } from 'zod';
import type { SuppliersService } from '../application/suppliers.service.js';
import { actorOf } from './actor.js';
import { readBody, refuse } from './body.js';
import type { Guards } from './guards.js';

const input = z.strictObject({
  name: z.string().trim().min(1).max(80),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9 ]{6,20}$/)
    .nullable()
    .default(null),
  email: z.email().max(254).nullable().default(null),
  notes: z.string().trim().max(500).nullable().default(null),
});
const BODY_MESSAGE =
  'name is 1 to 80 characters, phone is 6 to 20 digits or spaces, email is an address, notes up to 500';

/** Registers listing suppliers (stock.adjust) and adding one (stock.manage, with CSRF). */
export function registerSupplierRoutes(
  app: Express,
  { service, guards }: { service: SuppliersService; guards: Guards },
): void {
  app.get('/api/v1/suppliers', guards.adjuster, async (req, res) => {
    res.json({ items: await service.list(actorOf(req, res, guards.staffCookie).venueId) });
  });

  app.post('/api/v1/suppliers', guards.manager, guards.csrf, async (req, res) => {
    const body = readBody(req, res, input, BODY_MESSAGE);
    if (body === null) return;
    const result = await service.create(actorOf(req, res, guards.staffCookie), body);
    if ('conflict' in result) return refuse(res, 409, 'duplicate_name', 'Another supplier has this name');
    res.status(201).json(result);
  });
}

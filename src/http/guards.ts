import type { createAuth } from '@barpraza/service-kit';
import type { RequestHandler } from 'express';
import { requireCsrf } from './csrf.js';

export interface GuardDeps {
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff' | 'requireService'>;
  staffCookie: string;
  csrfCookie: string;
  csrfAllowedOrigins: readonly string[];
}

export interface Guards {
  /** A staff session with stock.adjust: reads the stock. Answers are never cached. */
  adjuster: RequestHandler;
  /** A staff session with stock.manage: changes items and suppliers. Answers are never cached. */
  manager: RequestHandler;
  csrf: RequestHandler;
  staffCookie: string;
}

function noStore(guard: RequestHandler): RequestHandler {
  return (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    return guard(req, res, next);
  };
}

export function createGuards(deps: GuardDeps): Guards {
  return {
    adjuster: noStore(deps.auth.requireStaff('stock.adjust')),
    manager: noStore(deps.auth.requireStaff('stock.manage')),
    csrf: requireCsrf({ allowedOrigins: deps.csrfAllowedOrigins, cookieName: deps.csrfCookie }),
    staffCookie: deps.staffCookie,
  };
}

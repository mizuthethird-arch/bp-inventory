import { randomUUID } from 'node:crypto';
import { withTransaction, type DbPool } from '@barpraza/service-kit';
import { isDuplicate } from '../infrastructure/db.js';
import {
  insertSupplier,
  listSuppliers,
  readSupplier,
  type Supplier,
  type SupplierData,
} from '../infrastructure/suppliers.repository.js';
import { audit, type Actor } from './actor.js';

export interface SuppliersService {
  list(venueId: string): Promise<Supplier[]>;
  create(actor: Actor, data: SupplierData): Promise<Supplier | { conflict: 'duplicate_name' }>;
}

/** The suppliers the venue buys stock from. Every new supplier is audited. */
export function createSuppliersService(deps: { pool: DbPool }): SuppliersService {
  const { pool } = deps;

  return {
    list(venueId) {
      return listSuppliers(pool, venueId);
    },

    create(actor, data) {
      return withTransaction(pool, async (tx) => {
        const id = randomUUID();
        try {
          await insertSupplier(tx, actor.venueId, id, data);
        } catch (error) {
          if (isDuplicate(error)) return { conflict: 'duplicate_name' } as const;
          throw error;
        }
        const after = (await readSupplier(tx, actor.venueId, id)) as Supplier;
        await audit(tx, actor, {
          action: 'inventory.supplier_created',
          entity: 'supplier',
          entityId: id,
          data: { after: JSON.stringify(after) },
        });
        return after;
      });
    },
  };
}

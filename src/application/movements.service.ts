import { randomUUID } from 'node:crypto';
import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { deltaOf, droppedBelowMin, type EnteredKind } from '../domain/stock-movement.js';
import { readStockItem, type StockItem } from '../infrastructure/stock-items.repository.js';
import {
  insertMovement,
  listMovements,
  PAGE_SIZE,
  readMovement,
  type MovementFilter,
  type StockMovement,
} from '../infrastructure/stock-movements.repository.js';
import { audit, outboxOf, type Actor } from './actor.js';
import { announceAvailability } from './availability.js';

export interface NewMovement {
  stock_item_id: string;
  kind: EnteredKind;
  quantity_milli: number;
  note: string | null;
}

export type MovementRefusal = { missing: true } | { conflict: 'item_archived' | 'not_tracked' };

export interface MovementPage {
  movements: StockMovement[];
  next_cursor: string | null;
}

export interface MovementsService {
  record(
    tx: PoolConnection,
    actor: Actor,
    input: NewMovement,
  ): Promise<{ movement: StockMovement; item: StockItem } | MovementRefusal>;
  list(venueId: string, filter: MovementFilter): Promise<MovementPage>;
}

/** Writes the cursor of the next page: the time and id of the last movement shown. */
export function cursorOf(movement: StockMovement): string {
  return Buffer.from(`${movement.created_at}|${movement.id}`).toString('base64url');
}

/** Entradas, mermas and single-item counts. Each one is an append-only movement saved with the new level. */
export function createMovementsService(deps: { pool: DbPool }): MovementsService {
  return {
    async record(tx, actor, input) {
      const item = await readStockItem(tx, actor.venueId, input.stock_item_id, true);
      if (item === null) return { missing: true };
      if (item.archived_at !== null) return { conflict: 'item_archived' };
      if (!item.tracking) return { conflict: 'not_tracked' };
      const delta = deltaOf(input.kind, input.quantity_milli, item.on_hand_milli);
      const id = randomUUID();
      await insertMovement(tx, actor.venueId, {
        id,
        stock_item_id: item.id,
        kind: input.kind,
        delta_milli: delta,
        on_hand_after_milli: item.on_hand_milli + delta,
        note: input.note,
        staff_id: actor.staffId,
        staff_name: actor.name,
      });
      const movement = await readMovement(tx, id);
      const after = (await readStockItem(tx, actor.venueId, item.id)) as StockItem;
      if (droppedBelowMin(item.on_hand_milli, after.on_hand_milli, after.min_level_milli)) {
        await outboxOf(actor.venueId).enqueue(tx, 'stock.low', {
          stock_item_id: item.id,
          on_hand: String(after.on_hand_milli),
          min_level: String(after.min_level_milli),
        });
      }
      await announceAvailability(tx, actor.venueId, item.id, item.on_hand_milli, after.on_hand_milli);
      await audit(tx, actor, {
        action: 'inventory.movement_recorded',
        entity: 'stock_movement',
        entityId: id,
        data: { movement: JSON.stringify(movement) },
      });
      return { movement, item: after };
    },

    async list(venueId, filter) {
      const rows = await listMovements(deps.pool, venueId, filter);
      const movements = rows.slice(0, PAGE_SIZE);
      const last = movements[movements.length - 1];
      return { movements, next_cursor: rows.length > PAGE_SIZE && last !== undefined ? cursorOf(last) : null };
    },
  };
}

import { randomUUID } from 'node:crypto';
import { withTransaction, type DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { droppedBelowMin } from '../domain/stock-movement.js';
import { isDuplicate } from '../infrastructure/db.js';
import {
  insertCount,
  insertLines,
  markClosed,
  readCount,
  readOpenCountId,
  setCounted,
  type StockCount,
} from '../infrastructure/stock-counts.repository.js';
import { listStockItems, readStockItem, type StockItem } from '../infrastructure/stock-items.repository.js';
import { insertMovement } from '../infrastructure/stock-movements.repository.js';
import { audit, outboxOf, type Actor } from './actor.js';
import { announceAvailability } from './availability.js';

export type CountRefusal =
  { missing: true } | { conflict: 'count_open' | 'count_closed' } | { unprocessable: 'unknown_line' | 'lines_missing' };

export interface CountedLine {
  stock_item_id: string;
  counted_milli: number;
}

export interface CountsService {
  start(actor: Actor): Promise<StockCount | CountRefusal>;
  current(venueId: string): Promise<StockCount | null>;
  fill(actor: Actor, id: string, lines: CountedLine[]): Promise<StockCount | CountRefusal>;
  close(actor: Actor, id: string, skipUncounted: boolean): Promise<StockCount | CountRefusal>;
}

export const COUNT_NOTE = 'Recuento completo';

/** Writes the count movement of one counted line: the level moves by counted minus expected, so movements made during the count stay. */
async function adjust(tx: PoolConnection, actor: Actor, stockItemId: string, deltaMilli: number): Promise<void> {
  const item = (await readStockItem(tx, actor.venueId, stockItemId, true)) as StockItem;
  if (item.archived_at !== null || !item.tracking || deltaMilli === 0) return;
  const after = item.on_hand_milli + deltaMilli;
  await insertMovement(tx, actor.venueId, {
    id: randomUUID(),
    stock_item_id: item.id,
    kind: 'count',
    delta_milli: deltaMilli,
    on_hand_after_milli: after,
    note: COUNT_NOTE,
    staff_id: actor.staffId,
    staff_name: actor.name,
  });
  if (droppedBelowMin(item.on_hand_milli, after, item.min_level_milli)) {
    await outboxOf(actor.venueId).enqueue(tx, 'stock.low', {
      stock_item_id: item.id,
      on_hand: String(after),
      min_level: String(item.min_level_milli),
    });
  }
  await announceAvailability(tx, actor.venueId, item.id, item.on_hand_milli, after);
}

/** Full counts ("Hacer recuento"): one open count per venue, filled in batches and closed into count movements. */
export function createCountsService(deps: { pool: DbPool }): CountsService {
  const staffOf = (actor: Actor) => ({ staffId: actor.staffId, staffName: actor.name });
  const changeOpen = (
    actor: Actor,
    id: string,
    change: (tx: PoolConnection, count: StockCount) => Promise<CountRefusal | null>,
  ) =>
    withTransaction(deps.pool, async (tx): Promise<StockCount | CountRefusal> => {
      const count = await readCount(tx, actor.venueId, id, true);
      if (count === null) return { missing: true };
      if (count.status === 'closed') return { conflict: 'count_closed' };
      const refusal = await change(tx, count);
      return refusal ?? ((await readCount(tx, actor.venueId, id)) as StockCount);
    });

  return {
    async start(actor) {
      try {
        return await withTransaction(deps.pool, async (tx) => {
          const id = randomUUID();
          await insertCount(tx, actor.venueId, { id, ...staffOf(actor) });
          const items = await listStockItems(tx, actor.venueId);
          await insertLines(
            tx,
            id,
            items.filter((item) => item.tracking && item.archived_at === null),
          );
          await audit(tx, actor, {
            action: 'inventory.count_started',
            entity: 'stock_count',
            entityId: id,
            data: {},
          });
          return (await readCount(tx, actor.venueId, id)) as StockCount;
        });
      } catch (error) {
        if (isDuplicate(error)) return { conflict: 'count_open' };
        throw error;
      }
    },

    async current(venueId) {
      const id = await readOpenCountId(deps.pool, venueId);
      return id === null ? null : readCount(deps.pool, venueId, id);
    },

    fill(actor, id, lines) {
      return changeOpen(actor, id, async (tx, count) => {
        const known = new Set(count.lines.map((line) => line.stock_item_id));
        if (lines.some((line) => !known.has(line.stock_item_id))) return { unprocessable: 'unknown_line' };
        for (const line of lines) await setCounted(tx, id, line.stock_item_id, line.counted_milli);
        return null;
      });
    },

    close(actor, id, skipUncounted) {
      return changeOpen(actor, id, async (tx, count) => {
        if (!skipUncounted && count.lines.some((line) => line.counted_milli === null)) {
          return { unprocessable: 'lines_missing' };
        }
        for (const line of count.lines) {
          if (line.delta_milli !== null) await adjust(tx, actor, line.stock_item_id, line.delta_milli);
        }
        await markClosed(tx, id, staffOf(actor));
        await audit(tx, actor, {
          action: 'inventory.count_closed',
          entity: 'stock_count',
          entityId: id,
          data: { lines: String(count.lines.length) },
        });
        return null;
      });
    },
  };
}

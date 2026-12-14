import { randomUUID } from 'node:crypto';
import type { PoolConnection } from 'mysql2/promise';
import { missingVariants, needsOf, type OrderLine } from '../domain/order-stock.js';
import { droppedBelowMin, type MovementKind } from '../domain/stock-movement.js';
import {
  hasOrderStock,
  lockTrackedLevels,
  recipeOfVariants,
  saveOrderStock,
  takeOrderStock,
} from '../infrastructure/order-stock.repository.js';
import { insertMovement } from '../infrastructure/stock-movements.repository.js';
import { outboxOf } from './actor.js';
import { announceAvailability } from './availability.js';

const ORDER_STAFF_ID = '00000000-0000-4000-8000-000000000000';
const ORDER_STAFF_NAME = 'Pedido';

export interface OrderStock {
  /** Takes the recipes of the order lines off the stock and answers stock.reserved; an order that already holds stock is answered ok again. */
  reserve(tx: PoolConnection, venueId: string, orderId: string, lines: OrderLine[]): Promise<void>;
  /** Gives back what the order took; an order that holds nothing changes nothing. */
  release(tx: PoolConnection, venueId: string, orderId: string): Promise<void>;
}

async function move(
  tx: PoolConnection,
  venueId: string,
  orderId: string,
  itemId: string,
  kind: MovementKind,
  level: { on_hand_milli: number; min_level_milli: number },
  delta: number,
): Promise<void> {
  const after = level.on_hand_milli + delta;
  await insertMovement(tx, venueId, {
    id: randomUUID(),
    stock_item_id: itemId,
    kind,
    delta_milli: delta,
    on_hand_after_milli: after,
    note: `Pedido ${orderId.slice(0, 8)}`,
    staff_id: ORDER_STAFF_ID,
    staff_name: ORDER_STAFF_NAME,
  });
  if (droppedBelowMin(level.on_hand_milli, after, level.min_level_milli)) {
    await outboxOf(venueId).enqueue(tx, 'stock.low', {
      stock_item_id: itemId,
      on_hand: String(after),
      min_level: String(level.min_level_milli),
    });
  }
  await announceAvailability(tx, venueId, itemId, level.on_hand_milli, after);
}

/** Holds the stock of the orders placed in the app: a sale per item on the way in, a return when the order is cancelled. */
export function createOrderStock(): OrderStock {
  return {
    async reserve(tx, venueId, orderId, lines) {
      const outbox = outboxOf(venueId);
      if (await hasOrderStock(tx, orderId)) {
        await outbox.enqueue(tx, 'stock.reserved', { order_id: orderId, ok: true, missing: [] });
        return;
      }
      const recipe = await recipeOfVariants(tx, venueId, [...new Set(lines.map((line) => line.variant_id))]);
      const levels = await lockTrackedLevels(tx, venueId, [...new Set(recipe.map((row) => row.stock_item_id))]);
      const onHand = new Map([...levels].map(([id, level]) => [id, level.on_hand_milli]));
      const missing = missingVariants(lines, recipe, onHand);
      if (missing.length > 0) {
        await outbox.enqueue(tx, 'stock.reserved', { order_id: orderId, ok: false, missing });
        return;
      }
      for (const [itemId, need] of [...needsOf(lines, recipe)].sort(([a], [b]) => a.localeCompare(b))) {
        const level = levels.get(itemId);
        if (level === undefined) continue;
        await saveOrderStock(tx, venueId, orderId, itemId, need);
        await move(tx, venueId, orderId, itemId, 'sale', level, -need);
      }
      await outbox.enqueue(tx, 'stock.reserved', { order_id: orderId, ok: true, missing: [] });
    },

    async release(tx, venueId, orderId) {
      const held = await takeOrderStock(tx, venueId, orderId);
      const levels = await lockTrackedLevels(tx, venueId, [...held.keys()]);
      for (const [itemId, quantity] of held) {
        const level = levels.get(itemId);
        if (level !== undefined) await move(tx, venueId, orderId, itemId, 'return', level, quantity);
      }
    },
  };
}

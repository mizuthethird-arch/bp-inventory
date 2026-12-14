import type { PoolConnection } from 'mysql2/promise';
import { crossedDown, crossedUp } from '../domain/order-stock.js';
import { recipeOfItem, variantsLackingStock } from '../infrastructure/order-stock.repository.js';
import { outboxOf } from './actor.js';

/** Tells the catalog which dishes a change of one item turned off or on again. */
export async function announceAvailability(
  tx: PoolConnection,
  venueId: string,
  itemId: string,
  before: number,
  after: number,
): Promise<void> {
  if (before === after) return;
  const recipe = await recipeOfItem(tx, venueId, itemId);
  const outbox = outboxOf(venueId);
  if (after < before) {
    const variantIds = crossedDown(recipe, itemId, before, after);
    if (variantIds.length > 0)
      await outbox.enqueue(tx, 'stock.depleted', { stock_item_id: itemId, variant_ids: variantIds });
    return;
  }
  const candidates = crossedUp(recipe, itemId, before, after);
  const lacking = await variantsLackingStock(tx, venueId, candidates);
  const variantIds = candidates.filter((id) => !lacking.has(id));
  if (variantIds.length > 0)
    await outbox.enqueue(tx, 'stock.restored', { stock_item_id: itemId, variant_ids: variantIds });
}

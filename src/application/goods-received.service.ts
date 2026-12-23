import type { PoolConnection } from 'mysql2/promise';
import type { Actor } from './actor.js';
import type { MovementsService } from './movements.service.js';

export interface GoodsReceived {
  po_number: number;
  staff_id: string;
  staff_name: string;
  lines: { stock_item_id: string; quantity_milli: number }[];
}

/** Adds the received units of a purchase order to the stock. Items that are gone or not tracked are left as they are. */
export async function receiveGoods(
  tx: PoolConnection,
  movements: Pick<MovementsService, 'record'>,
  event: { id: string; venueId: string },
  goods: GoodsReceived,
): Promise<void> {
  const actor: Actor = {
    venueId: event.venueId,
    staffId: goods.staff_id,
    name: goods.staff_name,
    requestId: event.id,
  };
  const note = `Pedido de compra n.º ${String(goods.po_number)}`;
  for (const line of goods.lines) await movements.record(tx, actor, { ...line, kind: 'in', note });
}

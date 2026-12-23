import { consume, type Broker, type Consumer, type DbPool } from '@barpraza/service-kit';
import type { OrderLine } from '../domain/order-stock.js';
import { receiveGoods, type GoodsReceived } from '../application/goods-received.service.js';
import type { MovementsService } from '../application/movements.service.js';
import type { OrderStock } from '../application/order-stock.service.js';
import { saveProductName } from '../infrastructure/product-names.repository.js';

export interface ProductsConsumerDeps {
  broker: Broker;
  pool: DbPool;
  orderStock: OrderStock;
  movements: Pick<MovementsService, 'record'>;
  readProductName: (productId: string) => Promise<string | null>;
  onError: (error: unknown) => void;
  queue?: string;
}

/** Reads the events inventory listens to: dish names for the "used in" of stock items, the stock of orders and the goods that arrive. */
export function consumeProducts(deps: ProductsConsumerDeps): Promise<Consumer> {
  return consume({
    broker: deps.broker,
    pool: deps.pool,
    queue: deps.queue ?? 'inventory.events',
    bindings: ['product.updated', 'inventory.reserve_stock', 'inventory.release_stock', 'goods.received'],
    handler: async (event, tx) => {
      if (event.type === 'inventory.reserve_stock') {
        const { order_id: orderId, lines } = event.data as { order_id: string; lines: OrderLine[] };
        await deps.orderStock.reserve(tx, event.venue_id, orderId, lines);
        return;
      }
      if (event.type === 'inventory.release_stock') {
        await deps.orderStock.release(tx, event.venue_id, (event.data as { order_id: string }).order_id);
        return;
      }
      if (event.type === 'goods.received') {
        const source = { id: event.id, venueId: event.venue_id };
        await receiveGoods(tx, deps.movements, source, event.data as GoodsReceived);
        return;
      }
      const { product_id: productId } = event.data as { product_id: string };
      await saveProductName(tx, event.venue_id, productId, await deps.readProductName(productId));
    },
    onError: deps.onError,
  });
}

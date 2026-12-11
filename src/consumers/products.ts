import { consume, type Broker, type Consumer, type DbPool } from '@barpraza/service-kit';
import { saveProductName } from '../infrastructure/product-names.repository.js';

export interface ProductsConsumerDeps {
  broker: Broker;
  pool: DbPool;
  readProductName: (productId: string) => Promise<string | null>;
  onError: (error: unknown) => void;
}

/** Keeps inventory's copy of dish names fresh on product.updated, for the "used in" of each stock item. */
export function consumeProducts(deps: ProductsConsumerDeps): Promise<Consumer> {
  return consume({
    broker: deps.broker,
    pool: deps.pool,
    queue: 'inventory.events',
    bindings: ['product.updated'],
    handler: async (event, tx) => {
      const { product_id: productId } = event.data as { product_id: string };
      await saveProductName(tx, event.venue_id, productId, await deps.readProductName(productId));
    },
    onError: deps.onError,
  });
}

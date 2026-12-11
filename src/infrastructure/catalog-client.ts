import { z } from 'zod';

const TIMEOUT_MS = 2000;
const PLAIN_ID = /^[0-9a-f-]{1,36}$/i;
const productSchema = z.object({ name: z.string().min(1) });

export interface CatalogClient {
  /** The name of a product, or null when the catalog no longer shows it. */
  readProductName(productId: string): Promise<string | null>;
}

/** Reads product names from the public routes of bp-catalog. */
export function createCatalogClient(options: { catalogUrl: string }): CatalogClient {
  return {
    async readProductName(productId) {
      if (!PLAIN_ID.test(productId)) throw new Error('not a product id');
      const response = await fetch(`${options.catalogUrl}/api/v1/products/${productId}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 404) return null;
      if (response.status !== 200) throw new Error(`catalog request failed: ${String(response.status)}`);
      return productSchema.parse(await response.json()).name;
    },
  };
}

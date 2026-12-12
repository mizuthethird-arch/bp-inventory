import { z } from 'zod';

const TIMEOUT_MS = 2000;
const SHARE_DAYS_IN_MINUTES = 7 * 24 * 60;
const createdSchema = z.object({ token: z.string().min(1), expires_at: z.string().min(1) });
const refSchema = z.object({ kind: z.string(), ref_id: z.string() });

export type SharedRef = z.infer<typeof refSchema> | 'not_found' | 'expired';

export interface OpsClient {
  /** Makes a 7 day shopping_list link for the venue, as the staff member whose cookie is passed on. */
  createShoppingListLink(venueId: string, cookie: string): Promise<{ token: string; expires_at: string }>;
  /** What a share link points to. */
  readShareLink(token: string): Promise<SharedRef>;
}

/** Talks to the share links of bp-ops. Any other answer than the expected ones throws. */
export function createOpsClient(options: { opsUrl: string }): OpsClient {
  return {
    async createShoppingListLink(venueId, cookie) {
      const response = await fetch(`${options.opsUrl}/api/v1/share-links`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ kind: 'shopping_list', ref_id: venueId, ttl_minutes: SHARE_DAYS_IN_MINUTES }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status !== 201) throw new Error(`share link request failed: ${String(response.status)}`);
      return createdSchema.parse(await response.json());
    },

    async readShareLink(token) {
      const response = await fetch(`${options.opsUrl}/api/v1/share-links/${encodeURIComponent(token)}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 404) return 'not_found';
      if (response.status === 410) return 'expired';
      if (response.status !== 200) throw new Error(`share link read failed: ${String(response.status)}`);
      return refSchema.parse(await response.json());
    },
  };
}

import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';

export type Db = DbPool | PoolConnection;

/** True when the refused row repeats the value of this unique key. */
export function repeats(error: unknown, key: string): boolean {
  return isDuplicate(error) && String((error as Error).message).includes(key);
}

/** True when MySQL refused a row because a unique key already holds its value. */
export function isDuplicate(error: unknown): boolean {
  return (error as { code?: unknown }).code === 'ER_DUP_ENTRY';
}

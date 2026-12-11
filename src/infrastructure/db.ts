import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';

export type Db = DbPool | PoolConnection;

/** True when MySQL refused a row because a unique key already holds its value. */
export function isDuplicate(error: unknown): boolean {
  return (error as { code?: unknown }).code === 'ER_DUP_ENTRY';
}

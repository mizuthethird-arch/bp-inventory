import { describe, expect, it } from 'vitest';
import { loadInventoryConfig } from '../src/config.js';

const base = {
  SERVICE_NAME: 'bp-inventory',
  DB_HOST: 'mysql',
  DB_NAME: 'inventory',
  DB_USER: 'inventory',
  DB_PASSWORD: 'secret',
  RABBITMQ_URL: 'amqp://inventory:inventory@rabbitmq:5672/bp',
  VALKEY_URL: 'redis://valkey:6379',
  CATALOG_URL: 'http://catalog:3000',
  OPS_URL: 'http://ops:3000',
  JWKS_URL: 'http://identity:3000/.well-known/jwks.json',
  JWT_ISSUER: 'https://identity.barpraza.test',
  CSRF_ALLOWED_ORIGINS: 'https://bp.localhost, https://admin.localhost',
};

describe('loadInventoryConfig', () => {
  it('reads the inventory settings and splits the allowed origins', () => {
    const config = loadInventoryConfig(base);
    expect(config.CSRF_ALLOWED_ORIGINS).toEqual(['https://bp.localhost', 'https://admin.localhost']);
    expect(config.STAFF_COOKIE).toBe('__Host-bp_s_at');
    expect(config.VENUE_ID).toBe('11111111-1111-1111-1111-111111111111');
  });

  it('refuses a missing bp-ops URL', () => {
    expect(() => loadInventoryConfig({ ...base, OPS_URL: '' })).toThrow();
  });

  it('refuses a missing JWKS URL', () => {
    expect(() => loadInventoryConfig({ ...base, JWKS_URL: '' })).toThrow();
  });
});

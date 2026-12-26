import { describe, expect, it, vi } from 'vitest';
import type { Knex } from 'knex';
import { hashApiKey, PostgresEmailRepository } from './email-repository.js';

describe('PostgresEmailRepository', () => {
  it('hashes API keys deterministically with HMAC-SHA256 + pepper', () => {
    const hashA = hashApiKey('secret-key', 'pepper-1');
    const hashB = hashApiKey('secret-key', 'pepper-1');
    const hashC = hashApiKey('secret-key', 'pepper-2');

    expect(hashA).toBe(hashB);
    expect(hashA).not.toBe(hashC);
    expect(hashA).toHaveLength(64);
  });

  it('checkDatabase returns true when SELECT 1 succeeds and false when it fails', async () => {
    const okDb = { raw: vi.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }) } as unknown as Knex;
    const okRepo = new PostgresEmailRepository(okDb, 'pepper');
    expect(await okRepo.checkDatabase()).toBe(true);

    const failDb = { raw: vi.fn().mockRejectedValue(new Error('connection refused')) } as unknown as Knex;
    const failRepo = new PostgresEmailRepository(failDb, 'pepper');
    expect(await failRepo.checkDatabase()).toBe(false);
  });
});

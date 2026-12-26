import { describe, expect, it } from 'vitest';
import { buildApp, type AppDependencies, type EmailRecord } from './app.js';

function createMockDeps(overrides: Partial<AppDependencies> = {}): AppDependencies {
  const store = new Map<string, EmailRecord>();

  return {
    checkDatabase: async () => true,
    authenticateApiKey: async (apiKey: string) => {
      if (apiKey === 'valid-key') {
        return { apiKeyId: 'key-1', authorizedDomains: ['empresa.com.br'] };
      }
      if (apiKey === 'other-key') {
        return { apiKeyId: 'key-2', authorizedDomains: ['outra.com.br'] };
      }
      return null;
    },
    createEmail: async (record) => {
      store.set(record.trackingId, record);
    },
    findEmailByTrackingId: async (trackingId, apiKeyId) => {
      const found = store.get(trackingId);
      if (!found || found.apiKeyId !== apiKeyId) {
        return null;
      }
      return found;
    },
    ...overrides,
  };
}

const validPayload = {
  from: 'noreply@empresa.com.br',
  to: ['cliente@dominio.com'],
  bcc: ['oculto@dominio.com'],
  subject: 'Confirmação de cadastro',
  body_text: 'Seu cadastro foi concluído.',
};

describe('HTTP layer (TDD - Fastify)', () => {
  it('GET /health returns 200 ok without auth', async () => {
    const app = buildApp(createMockDeps());
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('GET /ready returns 200 when database is up and 503 when down', async () => {
    const readyApp = buildApp(createMockDeps({ checkDatabase: async () => true }));
    const okRes = await readyApp.inject({ method: 'GET', url: '/ready' });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toEqual({ status: 'ready', checks: { database: 'up' } });

    const downApp = buildApp(createMockDeps({ checkDatabase: async () => false }));
    const errRes = await downApp.inject({ method: 'GET', url: '/ready' });
    expect(errRes.statusCode).toBe(503);
    expect(errRes.json()).toEqual({ status: 'degraded', checks: { database: 'down' } });
  });

  it('POST /v1/emails returns 401 when X-API-Key is missing or invalid', async () => {
    const app = buildApp(createMockDeps());

    const missing = await app.inject({ method: 'POST', url: '/v1/emails', payload: validPayload });
    expect(missing.statusCode).toBe(401);

    const invalid = await app.inject({
      method: 'POST',
      url: '/v1/emails',
      headers: { 'x-api-key': 'wrong' },
      payload: validPayload,
    });
    expect(invalid.statusCode).toBe(401);
  });

  it('POST /v1/emails returns 403 when sender domain is not authorized (RN03)', async () => {
    const app = buildApp(createMockDeps());
    const res = await app.inject({
      method: 'POST',
      url: '/v1/emails',
      headers: { 'x-api-key': 'valid-key' },
      payload: { ...validPayload, from: 'noreply@naoautorizado.com' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('SENDER_DOMAIN_FORBIDDEN');
  });

  it('POST /v1/emails returns 400 on validation error', async () => {
    const app = buildApp(createMockDeps());
    const res = await app.inject({
      method: 'POST',
      url: '/v1/emails',
      headers: { 'x-api-key': 'valid-key' },
      payload: { from: 'noreply@empresa.com.br', to: ['cliente@dominio.com'], subject: 'Sem corpo' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('POST /v1/emails returns 202 Accepted and GET /v1/emails/:id omits bcc addresses (RN07)', async () => {
    const app = buildApp(createMockDeps());

    const postRes = await app.inject({
      method: 'POST',
      url: '/v1/emails',
      headers: { 'x-api-key': 'valid-key' },
      payload: validPayload,
    });
    expect(postRes.statusCode).toBe(202);
    const body = postRes.json();
    expect(body.status).toBe('PENDENTE');
    expect(body.tracking_id).toBeTypeOf('string');

    const getRes = await app.inject({
      method: 'GET',
      url: `/v1/emails/${body.tracking_id}`,
      headers: { 'x-api-key': 'valid-key' },
    });
    expect(getRes.statusCode).toBe(200);
    const statusBody = getRes.json();
    expect(statusBody.bcc_count).toBe(1);
    expect(statusBody.bcc).toBeUndefined();
    expect(JSON.stringify(statusBody)).not.toContain('oculto@dominio.com');

    const otherKeyRes = await app.inject({
      method: 'GET',
      url: `/v1/emails/${body.tracking_id}`,
      headers: { 'x-api-key': 'other-key' },
    });
    expect(otherKeyRes.statusCode).toBe(404);
  });
});

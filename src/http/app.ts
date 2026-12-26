import crypto from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import type { EmailStatus } from '../modules/emails/email-state-machine.js';
import {
  validateEmailRequest,
  type EmailCategory,
} from '../modules/emails/email-validation.js';

export interface AuthenticatedKey {
  apiKeyId: string;
  authorizedDomains: string[];
}

export interface EmailRecord {
  trackingId: string;
  apiKeyId: string;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  bodyText?: string;
  bodyHtml?: string;
  category: EmailCategory;
  status: EmailStatus;
  attemptCount: number;
  scheduledAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface AppDependencies {
  checkDatabase: () => Promise<boolean>;
  authenticateApiKey: (apiKey: string) => Promise<AuthenticatedKey | null>;
  createEmail: (record: EmailRecord) => Promise<void>;
  findEmailByTrackingId: (trackingId: string, apiKeyId: string) => Promise<EmailRecord | null>;
}

const MAX_BODY_BYTES = 10 * 1024 * 1024; // 10 MB

function extractDomain(email: string): string {
  const atIndex = email.lastIndexOf('@');
  return atIndex >= 0 ? email.slice(atIndex + 1).toLowerCase() : '';
}

export function buildApp(deps: AppDependencies): FastifyInstance {
  const app = Fastify({
    bodyLimit: MAX_BODY_BYTES,
    logger: false,
  });

  app.get('/health', async () => {
    return { status: 'ok' };
  });

  app.get('/ready', async (_request, reply) => {
    const dbUp = await deps.checkDatabase();
    if (!dbUp) {
      return reply.status(503).send({ status: 'degraded', checks: { database: 'down' } });
    }
    return reply.status(200).send({ status: 'ready', checks: { database: 'up' } });
  });

  app.post('/v1/emails', async (request, reply) => {
    const rawKey = request.headers['x-api-key'];
    const apiKey = typeof rawKey === 'string' ? rawKey : '';
    const auth = apiKey ? await deps.authenticateApiKey(apiKey) : null;

    if (!auth) {
      return reply.status(401).send({
        error: { code: 'UNAUTHORIZED', message: 'API Key ausente ou inválida.' },
      });
    }

    const validation = validateEmailRequest(request.body);
    if (!validation.ok) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Payload inválido.',
          details: validation.errors,
        },
      });
    }

    const senderDomain = extractDomain(validation.data.from);
    const isAuthorizedDomain = auth.authorizedDomains.some(
      (domain) => domain.toLowerCase() === senderDomain,
    );
    if (!isAuthorizedDomain) {
      return reply.status(403).send({
        error: {
          code: 'SENDER_DOMAIN_FORBIDDEN',
          message: 'Domínio do remetente não autorizado para esta chave de API.',
        },
      });
    }

    const now = new Date();
    const trackingId = crypto.randomUUID();
    const status: EmailStatus = validation.data.scheduledAt ? 'AGENDADO' : 'PENDENTE';

    await deps.createEmail({
      trackingId,
      apiKeyId: auth.apiKeyId,
      from: validation.data.from,
      to: validation.data.to,
      cc: validation.data.cc,
      bcc: validation.data.bcc,
      subject: validation.data.subject,
      bodyText: validation.data.bodyText,
      bodyHtml: validation.data.bodyHtml,
      category: validation.data.category,
      status,
      attemptCount: 0,
      scheduledAt: validation.data.scheduledAt,
      createdAt: now,
      updatedAt: now,
    });

    return reply.status(202).send({
      tracking_id: trackingId,
      status,
      category: validation.data.category,
      scheduled_at: validation.data.scheduledAt ? validation.data.scheduledAt.toISOString() : null,
      created_at: now.toISOString(),
    });
  });

  app.get<{ Params: { tracking_id: string } }>(
    '/v1/emails/:tracking_id',
    async (request, reply) => {
      const rawKey = request.headers['x-api-key'];
      const apiKey = typeof rawKey === 'string' ? rawKey : '';
      const auth = apiKey ? await deps.authenticateApiKey(apiKey) : null;

      if (!auth) {
        return reply.status(401).send({
          error: { code: 'UNAUTHORIZED', message: 'API Key ausente ou inválida.' },
        });
      }

      const record = await deps.findEmailByTrackingId(request.params.tracking_id, auth.apiKeyId);
      if (!record) {
        return reply.status(404).send({
          error: { code: 'NOT_FOUND', message: 'Recurso não encontrado.' },
        });
      }

      return reply.status(200).send({
        tracking_id: record.trackingId,
        from: record.from,
        to: record.to,
        cc: record.cc,
        bcc_count: record.bcc.length,
        subject: record.subject,
        category: record.category,
        status: record.status,
        attempt_count: record.attemptCount,
        scheduled_at: record.scheduledAt ? record.scheduledAt.toISOString() : null,
        created_at: record.createdAt.toISOString(),
        updated_at: record.updatedAt.toISOString(),
      });
    },
  );

  return app;
}

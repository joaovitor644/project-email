import crypto from 'node:crypto';
import type { Knex } from 'knex';
import type { AppDependencies, AuthenticatedKey, EmailRecord } from '../http/app.js';
import type { EmailStatus } from '../modules/emails/email-state-machine.js';
import type { EmailCategory } from '../modules/emails/email-validation.js';

export interface ClaimedEmailJob {
  trackingId: string;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  bodyText?: string;
  bodyHtml?: string;
  attemptCount: number;
  maxAttempts: number;
}

export function hashApiKey(rawKey: string, pepper: string): string {
  return crypto.createHmac('sha256', pepper).update(rawKey).digest('hex');
}

interface EmailRow {
  tracking_id: string;
  api_key_id: string;
  from_address: string;
  to_addresses: string[];
  cc_addresses: string[];
  bcc_count: number;
  subject: string;
  category: EmailCategory;
  status: EmailStatus;
  attempt_count: number;
  scheduled_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface ClaimedJobRow {
  tracking_id: string;
  from_address: string;
  to_addresses: string[];
  cc_addresses: string[];
  bcc_addresses: string[];
  subject: string;
  body_text: string | null;
  body_html: string | null;
  attempt_count: number;
  max_attempts: number;
}

export class PostgresEmailRepository implements AppDependencies {
  constructor(
    private readonly db: Knex,
    private readonly apiKeyPepper: string,
  ) {}

  checkDatabase = async (): Promise<boolean> => {
    try {
      await this.db.raw('SELECT 1');
      return true;
    } catch {
      return false;
    }
  };

  authenticateApiKey = async (apiKey: string): Promise<AuthenticatedKey | null> => {
    const keyHash = hashApiKey(apiKey, this.apiKeyPepper);
    const keyRow = await this.db('api_keys')
      .select<{ id: string }>('id')
      .where({ key_hash: keyHash, is_active: true })
      .whereNull('revoked_at')
      .first();

    if (!keyRow) {
      return null;
    }

    const domainRows = await this.db('authorized_domains')
      .select<{ domain: string }[]>('domain')
      .where({ api_key_id: keyRow.id, is_active: true });

    return {
      apiKeyId: keyRow.id,
      authorizedDomains: domainRows.map((row) => row.domain),
    };
  };

  createEmail = async (record: EmailRecord): Promise<void> => {
    await this.db.transaction(async (trx) => {
      await trx('emails').insert({
        tracking_id: record.trackingId,
        api_key_id: record.apiKeyId,
        from_address: record.from,
        to_addresses: JSON.stringify(record.to),
        cc_addresses: JSON.stringify(record.cc),
        bcc_count: record.bcc.length,
        subject: record.subject,
        category: record.category,
        status: record.status,
        attempt_count: record.attemptCount,
        scheduled_at: record.scheduledAt ?? null,
        created_at: record.createdAt,
        updated_at: record.updatedAt,
      });

      await trx('email_payloads').insert({
        tracking_id: record.trackingId,
        body_text: record.bodyText ?? null,
        body_html: record.bodyHtml ?? null,
        bcc_addresses: JSON.stringify(record.bcc),
        created_at: record.createdAt,
      });
    });
  };

  findEmailByTrackingId = async (
    trackingId: string,
    apiKeyId: string,
  ): Promise<EmailRecord | null> => {
    const row = await this.db<EmailRow>('emails')
      .where({ tracking_id: trackingId, api_key_id: apiKeyId })
      .first();

    if (!row) {
      return null;
    }

    return {
      trackingId: row.tracking_id,
      apiKeyId: row.api_key_id,
      from: row.from_address,
      to: row.to_addresses,
      cc: row.cc_addresses,
      bcc: Array.from({ length: row.bcc_count }, () => ''),
      subject: row.subject,
      category: row.category,
      status: row.status,
      attemptCount: row.attempt_count,
      scheduledAt: row.scheduled_at ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  };

  async claimNextPendingJob(now: Date = new Date()): Promise<ClaimedEmailJob | null> {
    return this.db.transaction(async (trx) => {
      const result = await trx.raw<{ rows: ClaimedJobRow[] }>(
        `
        WITH candidate AS (
          SELECT tracking_id
          FROM emails
          WHERE (
            (status = 'PENDENTE' AND (next_retry_at IS NULL OR next_retry_at <= ?))
            OR
            (status = 'AGENDADO' AND scheduled_at <= ?)
          )
          ORDER BY
            CASE category
              WHEN 'transacional' THEN 1
              WHEN 'alerta' THEN 2
              ELSE 3
            END,
            created_at ASC
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        )
        UPDATE emails e
        SET status = 'PROCESSANDO',
            attempt_count = e.attempt_count + 1,
            updated_at = ?
        FROM candidate c
        JOIN email_payloads p ON p.tracking_id = c.tracking_id
        WHERE e.tracking_id = c.tracking_id
        RETURNING
          e.tracking_id,
          e.from_address,
          e.to_addresses,
          e.cc_addresses,
          p.bcc_addresses,
          e.subject,
          p.body_text,
          p.body_html,
          e.attempt_count,
          e.max_attempts
        `,
        [now, now, now],
      );

      const row = result.rows[0];
      if (!row) {
        return null;
      }

      return {
        trackingId: row.tracking_id,
        from: row.from_address,
        to: row.to_addresses,
        cc: row.cc_addresses,
        bcc: row.bcc_addresses,
        subject: row.subject,
        bodyText: row.body_text ?? undefined,
        bodyHtml: row.body_html ?? undefined,
        attemptCount: row.attempt_count,
        maxAttempts: row.max_attempts,
      };
    });
  }

  async markSent(trackingId: string, sentAt: Date = new Date()): Promise<void> {
    await this.db('emails').where({ tracking_id: trackingId }).update({
      status: 'ENVIADO',
      sent_at: sentAt,
      updated_at: sentAt,
    });
  }

  async scheduleRetry(
    trackingId: string,
    nextRetryAt: Date,
    errorCode: string,
    errorMessage: string,
    now: Date = new Date(),
  ): Promise<void> {
    await this.db('emails').where({ tracking_id: trackingId }).update({
      status: 'PENDENTE',
      next_retry_at: nextRetryAt,
      error_code: errorCode,
      error_message: errorMessage,
      updated_at: now,
    });
  }

  async markFailed(
    trackingId: string,
    errorCode: string,
    errorMessage: string,
    now: Date = new Date(),
  ): Promise<void> {
    await this.db('emails').where({ tracking_id: trackingId }).update({
      status: 'FALHA',
      error_code: errorCode,
      error_message: errorMessage,
      updated_at: now,
    });
  }
}

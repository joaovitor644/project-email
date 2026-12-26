import { describe, expect, it, vi } from 'vitest';
import type { ClaimedEmailJob } from '../db/email-repository.js';
import type { MailProvider } from '../providers/mail-provider.js';
import { processNextEmailJob, type WorkerRepository } from './email-worker.js';

function createJob(overrides: Partial<ClaimedEmailJob> = {}): ClaimedEmailJob {
  return {
    trackingId: 'track-1',
    from: 'noreply@empresa.com.br',
    to: ['cliente@dominio.com'],
    cc: [],
    bcc: ['oculto@dominio.com'],
    subject: 'Teste',
    bodyText: 'Olá',
    attemptCount: 1,
    maxAttempts: 3,
    ...overrides,
  };
}

function createRepo(job: ClaimedEmailJob | null): WorkerRepository {
  return {
    claimNextPendingJob: vi.fn().mockResolvedValue(job),
    markSent: vi.fn().mockResolvedValue(undefined),
    scheduleRetry: vi.fn().mockResolvedValue(undefined),
    markFailed: vi.fn().mockResolvedValue(undefined),
  };
}

describe('EmailWorker (TDD - RNF03, RN06)', () => {
  it('returns false when there are no pending jobs', async () => {
    const repo = createRepo(null);
    const mailer: MailProvider = { send: vi.fn() };

    const processed = await processNextEmailJob(repo, mailer);
    expect(processed).toBe(false);
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('sends email via MailProvider and marks as ENVIADO on success', async () => {
    const job = createJob();
    const repo = createRepo(job);
    const mailer: MailProvider = { send: vi.fn().mockResolvedValue(undefined) };
    const now = new Date('2026-12-26T20:00:00Z');

    const processed = await processNextEmailJob(repo, mailer, now);
    expect(processed).toBe(true);
    expect(mailer.send).toHaveBeenCalledWith({
      from: job.from,
      to: job.to,
      cc: job.cc,
      bcc: job.bcc,
      subject: job.subject,
      text: job.bodyText,
      html: job.bodyHtml,
    });
    expect(repo.markSent).toHaveBeenCalledWith('track-1', expect.any(Date));
  });

  it('schedules retry on transient SMTP error when attempts remain', async () => {
    const job = createJob({ attemptCount: 1, maxAttempts: 3 });
    const repo = createRepo(job);
    const mailer: MailProvider = {
      send: vi.fn().mockRejectedValue({ responseCode: 421, message: 'Try again later' }),
    };
    const now = new Date('2026-12-26T20:00:00Z');

    const processed = await processNextEmailJob(repo, mailer, now);
    expect(processed).toBe(true);
    expect(repo.scheduleRetry).toHaveBeenCalledWith(
      'track-1',
      expect.any(Date),
      'SMTP_421',
      'Try again later',
      expect.any(Date),
    );
    expect(repo.markFailed).not.toHaveBeenCalled();
  });

  it('marks as FALHA on transient error when maxAttempts is reached', async () => {
    const job = createJob({ attemptCount: 3, maxAttempts: 3 });
    const repo = createRepo(job);
    const mailer: MailProvider = {
      send: vi.fn().mockRejectedValue({ code: 'ETIMEDOUT', message: 'Connection timeout' }),
    };

    const processed = await processNextEmailJob(repo, mailer);
    expect(processed).toBe(true);
    expect(repo.markFailed).toHaveBeenCalledWith(
      'track-1',
      'ETIMEDOUT',
      'Connection timeout',
      expect.any(Date),
    );
    expect(repo.scheduleRetry).not.toHaveBeenCalled();
  });

  it('immediately marks as FALHA on permanent SMTP error without retry', async () => {
    const job = createJob({ attemptCount: 1, maxAttempts: 3 });
    const repo = createRepo(job);
    const mailer: MailProvider = {
      send: vi.fn().mockRejectedValue({ responseCode: 550, message: 'Mailbox unavailable' }),
    };

    const processed = await processNextEmailJob(repo, mailer);
    expect(processed).toBe(true);
    expect(repo.markFailed).toHaveBeenCalledWith(
      'track-1',
      'SMTP_550',
      'Mailbox unavailable',
      expect.any(Date),
    );
    expect(repo.scheduleRetry).not.toHaveBeenCalled();
  });
});

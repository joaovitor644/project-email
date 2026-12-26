import type { ClaimedEmailJob } from '../db/email-repository.js';
import { classifySmtpError } from '../modules/emails/smtp-error-classifier.js';
import type { MailProvider } from '../providers/mail-provider.js';

export interface WorkerRepository {
  claimNextPendingJob: (now?: Date) => Promise<ClaimedEmailJob | null>;
  markSent: (trackingId: string, sentAt?: Date) => Promise<void>;
  scheduleRetry: (
    trackingId: string,
    nextRetryAt: Date,
    errorCode: string,
    errorMessage: string,
    now?: Date,
  ) => Promise<void>;
  markFailed: (
    trackingId: string,
    errorCode: string,
    errorMessage: string,
    now?: Date,
  ) => Promise<void>;
}

const BASE_BACKOFF_MS = 30_000;

function computeNextRetryAt(attemptCount: number, now: Date): Date {
  const exponent = Math.max(0, attemptCount - 1);
  const baseDelay = BASE_BACKOFF_MS * Math.pow(4, exponent);
  const jitter = Math.floor(Math.random() * 5_000);
  return new Date(now.getTime() + baseDelay + jitter);
}

export async function processNextEmailJob(
  repo: WorkerRepository,
  mailer: MailProvider,
  now: Date = new Date(),
): Promise<boolean> {
  const job = await repo.claimNextPendingJob(now);
  if (!job) {
    return false;
  }

  try {
    await mailer.send({
      from: job.from,
      to: job.to,
      cc: job.cc,
      bcc: job.bcc,
      subject: job.subject,
      text: job.bodyText,
      html: job.bodyHtml,
    });
    await repo.markSent(job.trackingId, new Date());
  } catch (error) {
    const classified = classifySmtpError(error);
    const current = new Date();
    if (classified.kind === 'transient' && job.attemptCount < job.maxAttempts) {
      const nextRetryAt = computeNextRetryAt(job.attemptCount, current);
      await repo.scheduleRetry(
        job.trackingId,
        nextRetryAt,
        classified.errorCode,
        classified.errorMessage,
        current,
      );
    } else {
      await repo.markFailed(
        job.trackingId,
        classified.errorCode,
        classified.errorMessage,
        current,
      );
    }
  }

  return true;
}

export function startEmailWorker(
  repo: WorkerRepository,
  mailer: MailProvider,
  pollIntervalMs = 2_000,
): () => void {
  let stopped = false;

  const tick = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    try {
      const hadJob = await processNextEmailJob(repo, mailer);
      if (!stopped) {
        setTimeout(() => void tick(), hadJob ? 50 : pollIntervalMs);
      }
    } catch {
      if (!stopped) {
        setTimeout(() => void tick(), pollIntervalMs);
      }
    }
  };

  setTimeout(() => void tick(), pollIntervalMs);

  return () => {
    stopped = true;
  };
}

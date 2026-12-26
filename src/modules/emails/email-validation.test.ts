import { describe, expect, it } from 'vitest';
import { validateEmailRequest } from './email-validation.js';

const baseValidEmail = {
  from: 'noreply@empresa.com.br',
  to: ['cliente@dominio.com'],
  subject: 'Confirmação de cadastro',
  body_text: 'Seu cadastro foi concluído com sucesso.',
};

describe('validateEmailRequest (TDD - RF02, RF03, RNF04, RNF05, RN02)', () => {
  it('accepts a valid minimal email request', () => {
    const result = validateEmailRequest(baseValidEmail);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.from).toBe('noreply@empresa.com.br');
      expect(result.data.to).toEqual(['cliente@dominio.com']);
      expect(result.data.cc).toEqual([]);
      expect(result.data.bcc).toEqual([]);
      expect(result.data.category).toBe('transacional');
    }
  });

  it('rejects when neither body_text nor body_html is provided (RF03)', () => {
    const result = validateEmailRequest({
      from: 'noreply@empresa.com.br',
      to: ['cliente@dominio.com'],
      subject: 'Sem corpo',
    });
    expect(result.ok).toBe(false);
  });

  it('rejects CRLF header injection in subject and addresses (RNF04)', () => {
    const badSubject = validateEmailRequest({
      ...baseValidEmail,
      subject: 'Assunto\r\nBcc: atacante@evil.com',
    });
    expect(badSubject.ok).toBe(false);

    const badFrom = validateEmailRequest({
      ...baseValidEmail,
      from: 'noreply@empresa.com.br\nX-Injected: true',
    });
    expect(badFrom.ok).toBe(false);
  });

  it('deduplicates recipients across to, cc and bcc preserving highest visibility (RNF04)', () => {
    const result = validateEmailRequest({
      ...baseValidEmail,
      to: ['a@dominio.com', 'A@DOMINIO.COM'],
      cc: ['a@dominio.com', 'b@dominio.com'],
      bcc: ['b@dominio.com', 'c@dominio.com'],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.to).toEqual(['a@dominio.com']);
      expect(result.data.cc).toEqual(['b@dominio.com']);
      expect(result.data.bcc).toEqual(['c@dominio.com']);
    }
  });

  it('rejects when total recipients exceed 50 (RNF05)', () => {
    const recipients = Array.from({ length: 51 }, (_, i) => `user${i}@dominio.com`);
    const result = validateEmailRequest({
      ...baseValidEmail,
      to: recipients,
    });
    expect(result.ok).toBe(false);
  });

  it('rejects subject longer than 255 characters (RNF05)', () => {
    const result = validateEmailRequest({
      ...baseValidEmail,
      subject: 'a'.repeat(256),
    });
    expect(result.ok).toBe(false);
  });

  it('validates scheduled_at between 1 minute and 90 days in the future (RN02)', () => {
    const now = new Date('2026-12-26T12:00:00Z');

    const tooSoon = validateEmailRequest(
      { ...baseValidEmail, scheduled_at: '2026-12-26T12:00:30Z' },
      now,
    );
    expect(tooSoon.ok).toBe(false);

    const tooFar = validateEmailRequest(
      { ...baseValidEmail, scheduled_at: '2027-04-01T12:00:00Z' },
      now,
    );
    expect(tooFar.ok).toBe(false);

    const valid = validateEmailRequest(
      { ...baseValidEmail, scheduled_at: '2026-12-26T10:00:00-03:00' },
      now,
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.data.scheduledAt?.toISOString()).toBe('2026-12-26T13:00:00.000Z');
    }
  });
});

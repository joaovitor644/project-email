import { describe, expect, it } from 'vitest';
import { classifySmtpError } from './smtp-error-classifier.js';

describe('classifySmtpError (TDD - RN06)', () => {
  it('classifies SMTP 4xx response codes as transient', () => {
    expect(classifySmtpError({ responseCode: 421 }).kind).toBe('transient');
    expect(classifySmtpError({ responseCode: 450 }).kind).toBe('transient');
    expect(classifySmtpError({ responseCode: 451 }).kind).toBe('transient');
    expect(classifySmtpError({ responseCode: 452 }).kind).toBe('transient');
  });

  it('classifies SMTP 5xx response codes as permanent', () => {
    expect(classifySmtpError({ responseCode: 550 }).kind).toBe('permanent');
    expect(classifySmtpError({ responseCode: 554 }).kind).toBe('permanent');
  });

  it('classifies EAUTH as permanent', () => {
    const result = classifySmtpError({ code: 'EAUTH', message: 'Invalid login: 535' });
    expect(result.kind).toBe('permanent');
    expect(result.errorCode).toBe('EAUTH');
  });

  it('classifies network timeouts and connection drops as transient', () => {
    expect(classifySmtpError({ code: 'ETIMEDOUT' }).kind).toBe('transient');
    expect(classifySmtpError({ code: 'ECONNECTION' }).kind).toBe('transient');
    expect(classifySmtpError({ code: 'ECONNRESET' }).kind).toBe('transient');
    expect(classifySmtpError({ code: 'EDNS' }).kind).toBe('transient');
  });

  it('defaults unknown errors to transient for safe retry', () => {
    const result = classifySmtpError(new Error('Unexpected socket error'));
    expect(result.kind).toBe('transient');
  });
});

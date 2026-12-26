export type SmtpErrorKind = 'transient' | 'permanent';

export interface ClassifiedSmtpError {
  kind: SmtpErrorKind;
  errorCode: string;
  errorMessage: string;
}

const TRANSIENT_CODES = new Set(['ETIMEDOUT', 'ECONNECTION', 'ECONNRESET', 'ECONNREFUSED', 'EDNS']);
const PERMANENT_CODES = new Set(['EAUTH', 'EENVELOPE', 'EMESSAGE']);

interface SmtpLikeError {
  responseCode?: unknown;
  code?: unknown;
  message?: unknown;
}

export function classifySmtpError(error: unknown): ClassifiedSmtpError {
  const err = (typeof error === 'object' && error !== null ? error : {}) as SmtpLikeError;
  const responseCode = typeof err.responseCode === 'number' ? err.responseCode : undefined;
  const code = typeof err.code === 'string' ? err.code.toUpperCase() : undefined;
  const message =
    typeof err.message === 'string' && err.message.length > 0
      ? err.message
      : 'Erro ao comunicar com o servidor SMTP.';

  if (responseCode !== undefined) {
    if (responseCode >= 500 && responseCode < 600) {
      return { kind: 'permanent', errorCode: `SMTP_${responseCode}`, errorMessage: message };
    }
    if (responseCode >= 400 && responseCode < 500) {
      return { kind: 'transient', errorCode: `SMTP_${responseCode}`, errorMessage: message };
    }
  }

  if (code && PERMANENT_CODES.has(code)) {
    return { kind: 'permanent', errorCode: code, errorMessage: message };
  }

  if (code && TRANSIENT_CODES.has(code)) {
    return { kind: 'transient', errorCode: code, errorMessage: message };
  }

  return {
    kind: 'transient',
    errorCode: code ?? 'SMTP_UNKNOWN',
    errorMessage: message,
  };
}

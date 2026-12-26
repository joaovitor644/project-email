export type EmailCategory = 'transacional' | 'alerta' | 'marketing';

export interface ValidatedEmailRequest {
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  bodyText?: string;
  bodyHtml?: string;
  category: EmailCategory;
  scheduledAt?: Date;
}

export interface ValidationIssue {
  field: string;
  reason: string;
}

export type ValidationResult =
  | { ok: true; data: ValidatedEmailRequest }
  | { ok: false; errors: ValidationIssue[] };

const MAX_RECIPIENTS = 50;
const MAX_SUBJECT_LENGTH = 255;
const MAX_BODY_BYTES = 1024 * 1024; // 1 MB
const MIN_SCHEDULE_OFFSET_MS = 60 * 1000; // 1 minute
const MAX_SCHEDULE_OFFSET_MS = 90 * 24 * 60 * 60 * 1000; // 90 days

const ADDR_SPEC_REGEX =
  /^[^\s@<>()[\]\\,;:"\r\n]+@([^\s@<>()[\]\\.,;:"\r\n]+\.)+[^\s@<>()[\]\\.,;:"\r\n]+$/;
const ISO_WITH_TIMEZONE_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const VALID_CATEGORIES = new Set<EmailCategory>(['transacional', 'alerta', 'marketing']);

function hasCrlf(value: string): boolean {
  return value.includes('\r') || value.includes('\n');
}

function isValidAddrSpec(value: string): boolean {
  if (hasCrlf(value) || value.length > 320) {
    return false;
  }
  return ADDR_SPEC_REGEX.test(value);
}

function parseAddressList(
  raw: unknown,
  field: string,
  required: boolean,
  errors: ValidationIssue[],
): string[] {
  if (raw === undefined) {
    if (required) {
      errors.push({ field, reason: 'Campo obrigatório.' });
    }
    return [];
  }
  if (!Array.isArray(raw)) {
    errors.push({ field, reason: 'Deve ser uma lista de endereços.' });
    return [];
  }
  if (required && raw.length === 0) {
    errors.push({ field, reason: 'Deve conter ao menos um destinatário.' });
    return [];
  }
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !isValidAddrSpec(item)) {
      errors.push({ field, reason: 'Contém endereço de e-mail inválido.' });
      return [];
    }
    result.push(item.toLowerCase());
  }
  return result;
}

function deduplicateRecipients(
  toList: string[],
  ccList: string[],
  bccList: string[],
): { to: string[]; cc: string[]; bcc: string[] } {
  const seen = new Set<string>();
  const unique = (list: string[]): string[] => {
    const out: string[] = [];
    for (const addr of list) {
      if (!seen.has(addr)) {
        seen.add(addr);
        out.push(addr);
      }
    }
    return out;
  };
  return {
    to: unique(toList),
    cc: unique(ccList),
    bcc: unique(bccList),
  };
}

export function validateEmailRequest(input: unknown, now: Date = new Date()): ValidationResult {
  const errors: ValidationIssue[] = [];

  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, errors: [{ field: 'body', reason: 'Payload deve ser um objeto JSON.' }] };
  }

  const record = input as Record<string, unknown>;

  const rawFrom = record['from'];
  if (typeof rawFrom !== 'string' || !isValidAddrSpec(rawFrom)) {
    errors.push({ field: 'from', reason: 'Remetente inválido.' });
  }

  const rawTo = parseAddressList(record['to'], 'to', true, errors);
  const rawCc = parseAddressList(record['cc'], 'cc', false, errors);
  const rawBcc = parseAddressList(record['bcc'], 'bcc', false, errors);

  const { to, cc, bcc } = deduplicateRecipients(rawTo, rawCc, rawBcc);
  if (to.length + cc.length + bcc.length > MAX_RECIPIENTS) {
    errors.push({
      field: 'to',
      reason: `Total de destinatários não pode exceder ${MAX_RECIPIENTS}.`,
    });
  }

  const rawSubject = record['subject'];
  if (typeof rawSubject !== 'string' || rawSubject.length === 0) {
    errors.push({ field: 'subject', reason: 'Assunto obrigatório.' });
  } else if (hasCrlf(rawSubject)) {
    errors.push({ field: 'subject', reason: 'Assunto não pode conter quebras de linha.' });
  } else if (rawSubject.length > MAX_SUBJECT_LENGTH) {
    errors.push({
      field: 'subject',
      reason: `Assunto não pode exceder ${MAX_SUBJECT_LENGTH} caracteres.`,
    });
  }

  const rawBodyText = record['body_text'];
  const rawBodyHtml = record['body_html'];
  const bodyText =
    typeof rawBodyText === 'string' && rawBodyText.length > 0 ? rawBodyText : undefined;
  const bodyHtml =
    typeof rawBodyHtml === 'string' && rawBodyHtml.length > 0 ? rawBodyHtml : undefined;

  if (!bodyText && !bodyHtml) {
    errors.push({
      field: 'body_text',
      reason: 'Informe ao menos body_text ou body_html não vazio.',
    });
  }
  if (bodyText && Buffer.byteLength(bodyText, 'utf8') > MAX_BODY_BYTES) {
    errors.push({ field: 'body_text', reason: 'body_text excede o limite de 1 MB.' });
  }
  if (bodyHtml && Buffer.byteLength(bodyHtml, 'utf8') > MAX_BODY_BYTES) {
    errors.push({ field: 'body_html', reason: 'body_html excede o limite de 1 MB.' });
  }

  const rawCategory = record['category'];
  let category: EmailCategory = 'transacional';
  if (rawCategory !== undefined) {
    if (typeof rawCategory === 'string' && VALID_CATEGORIES.has(rawCategory as EmailCategory)) {
      category = rawCategory as EmailCategory;
    } else {
      errors.push({ field: 'category', reason: 'Categoria inválida.' });
    }
  }

  const rawScheduledAt = record['scheduled_at'];
  let scheduledAt: Date | undefined;
  if (rawScheduledAt !== undefined) {
    if (typeof rawScheduledAt !== 'string' || !ISO_WITH_TIMEZONE_REGEX.test(rawScheduledAt)) {
      errors.push({
        field: 'scheduled_at',
        reason: 'Deve estar em ISO 8601 com timezone explícito.',
      });
    } else {
      const parsed = new Date(rawScheduledAt);
      const diffMs = parsed.getTime() - now.getTime();
      if (Number.isNaN(parsed.getTime())) {
        errors.push({ field: 'scheduled_at', reason: 'Data de agendamento inválida.' });
      } else if (diffMs < MIN_SCHEDULE_OFFSET_MS || diffMs > MAX_SCHEDULE_OFFSET_MS) {
        errors.push({
          field: 'scheduled_at',
          reason: 'Deve estar entre 1 minuto e 90 dias no futuro.',
        });
      } else {
        scheduledAt = parsed;
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      from: (rawFrom as string).toLowerCase(),
      to,
      cc,
      bcc,
      subject: rawSubject as string,
      bodyText,
      bodyHtml,
      category,
      scheduledAt,
    },
  };
}

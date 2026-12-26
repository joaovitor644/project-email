export type EmailStatus =
  | 'PENDENTE'
  | 'AGENDADO'
  | 'PROCESSANDO'
  | 'ENVIADO'
  | 'FALHA'
  | 'CANCELADO';

const ALLOWED_TRANSITIONS: Readonly<Record<EmailStatus, ReadonlySet<EmailStatus>>> = {
  PENDENTE: new Set<EmailStatus>(['PROCESSANDO', 'CANCELADO']),
  AGENDADO: new Set<EmailStatus>(['PENDENTE', 'PROCESSANDO', 'CANCELADO']),
  PROCESSANDO: new Set<EmailStatus>(['ENVIADO', 'PENDENTE', 'FALHA']),
  ENVIADO: new Set<EmailStatus>(),
  FALHA: new Set<EmailStatus>(),
  CANCELADO: new Set<EmailStatus>(),
};

export function canTransition(from: EmailStatus, to: EmailStatus): boolean {
  return ALLOWED_TRANSITIONS[from].has(to);
}

export function assertTransition(from: EmailStatus, to: EmailStatus): void {
  if (!canTransition(from, to)) {
    throw new Error(`Transição de estado inválida: ${from} -> ${to}`);
  }
}

import { describe, expect, it } from 'vitest';
import { canTransition, assertTransition } from './email-state-machine.js';

describe('emailStateMachine (TDD - RN05)', () => {
  it('allows valid transitions from PENDENTE', () => {
    expect(canTransition('PENDENTE', 'PROCESSANDO')).toBe(true);
    expect(canTransition('PENDENTE', 'CANCELADO')).toBe(true);
    expect(canTransition('PENDENTE', 'ENVIADO')).toBe(false);
    expect(canTransition('PENDENTE', 'FALHA')).toBe(false);
    expect(canTransition('PENDENTE', 'AGENDADO')).toBe(false);
  });

  it('allows valid transitions from AGENDADO', () => {
    expect(canTransition('AGENDADO', 'PENDENTE')).toBe(true);
    expect(canTransition('AGENDADO', 'PROCESSANDO')).toBe(true);
    expect(canTransition('AGENDADO', 'CANCELADO')).toBe(true);
    expect(canTransition('AGENDADO', 'ENVIADO')).toBe(false);
    expect(canTransition('AGENDADO', 'FALHA')).toBe(false);
  });

  it('allows valid transitions from PROCESSANDO', () => {
    expect(canTransition('PROCESSANDO', 'ENVIADO')).toBe(true);
    expect(canTransition('PROCESSANDO', 'PENDENTE')).toBe(true);
    expect(canTransition('PROCESSANDO', 'FALHA')).toBe(true);
    expect(canTransition('PROCESSANDO', 'CANCELADO')).toBe(false);
    expect(canTransition('PROCESSANDO', 'AGENDADO')).toBe(false);
  });

  it('treats ENVIADO, FALHA and CANCELADO as terminal states', () => {
    const terminals = ['ENVIADO', 'FALHA', 'CANCELADO'] as const;
    const all = ['PENDENTE', 'AGENDADO', 'PROCESSANDO', 'ENVIADO', 'FALHA', 'CANCELADO'] as const;

    for (const from of terminals) {
      for (const to of all) {
        expect(canTransition(from, to)).toBe(false);
      }
    }
  });

  it('assertTransition throws on invalid transition', () => {
    expect(() => assertTransition('ENVIADO', 'CANCELADO')).toThrow();
    expect(() => assertTransition('PENDENTE', 'PROCESSANDO')).not.toThrow();
  });
});

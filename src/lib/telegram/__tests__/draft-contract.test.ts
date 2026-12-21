import { describe, expect, it } from 'vitest';
import {
  classifyDraftProposalArguments,
  isRealCalendarDate,
  validateDraftProposalDeterministic,
} from '@/lib/telegram/draft-contract';
import type { DraftProposal } from '@/lib/telegram/contracts';

/**
 * Incremento C5 — validador DETERMINISTA del DraftProposal (módulo PURO).
 * Spec: `docs/specs/telegram-agent.md` §3.3 (reglas deterministas), §4
 * (códigos), §6.3 («unknown» sin reintento ciego — aquí solo se nombra el
 * motivo). Sin BD, sin red: todos los caminos son puros.
 */

function draftProposal(overrides?: Partial<Extract<DraftProposal, { kind: 'draft' }>>): Extract<DraftProposal, { kind: 'draft' }> {
  return {
    kind: 'draft',
    direction: 'expense',
    amount: 250,
    currency: 'DOP',
    accountId: 'acc-1',
    category: { mode: 'existing', categoryId: 'cat-1' },
    occurredOn: '2026-12-18',
    description: 'Almuerzo',
    ...overrides,
  };
}

describe('isRealCalendarDate', () => {
  it('acepta fechas reales YYYY-MM-DD (incluido 29 de febrero en año bisiesto)', () => {
    expect(isRealCalendarDate('2026-12-18')).toBe(true);
    expect(isRealCalendarDate('2024-02-29')).toBe(true);
    expect(isRealCalendarDate('2026-01-01')).toBe(true);
  });

  it('rechaza fechas imposibles y formas incorrectas', () => {
    expect(isRealCalendarDate('2026-02-30')).toBe(false); // rueda a marzo en JS
    expect(isRealCalendarDate('2026-13-01')).toBe(false);
    expect(isRealCalendarDate('2026-00-10')).toBe(false);
    expect(isRealCalendarDate('2026-04-31')).toBe(false);
    expect(isRealCalendarDate('2025-02-29')).toBe(false); // no bisiesto
    expect(isRealCalendarDate('2026-12-18T10:00:00')).toBe(false);
    expect(isRealCalendarDate('18/12/2026')).toBe(false);
    expect(isRealCalendarDate('0000-01-01')).toBe(false);
  });
});

describe('classifyDraftProposalArguments (argumentos en crudo que el schema rechazó)', () => {
  it('JSON no parseable / no objeto ⇒ llm_unavailable', () => {
    expect(classifyDraftProposalArguments('no json')).toBe('llm_unavailable');
    expect(classifyDraftProposalArguments('[1,2,3]')).toBe('llm_unavailable');
    expect(classifyDraftProposalArguments('null')).toBe('llm_unavailable');
    expect(classifyDraftProposalArguments('{}')).toBe('llm_unavailable');
  });

  it('kind distinto de draft roto ⇒ llm_unavailable', () => {
    expect(classifyDraftProposalArguments(JSON.stringify({ kind: 'clarification' }))).toBe('llm_unavailable');
  });

  it('orden determinista: dirección → moneda → monto → fecha → descripción → categoría → cuenta', () => {
    // direction
    expect(classifyDraftProposalArguments(JSON.stringify({ kind: 'draft', direction: 'transfer' }))).toBe(
      'invalid_direction'
    );
    // currency (prioridad sobre amount)
    expect(
      classifyDraftProposalArguments(JSON.stringify({ kind: 'draft', direction: 'expense', currency: 'EUR' }))
    ).toBe('invalid_currency');
    // amount
    expect(
      classifyDraftProposalArguments(
        JSON.stringify({ kind: 'draft', direction: 'expense', currency: 'DOP', amount: -5 })
      )
    ).toBe('invalid_amount');
    // occurredOn
    expect(
      classifyDraftProposalArguments(
        JSON.stringify({ kind: 'draft', direction: 'expense', currency: 'DOP', amount: 5, occurredOn: '2026-02-30' })
      )
    ).toBe('invalid_date');
    // description
    expect(
      classifyDraftProposalArguments(
        JSON.stringify({
          kind: 'draft',
          direction: 'expense',
          currency: 'DOP',
          amount: 5,
          occurredOn: '2026-12-18',
          description: 'x'.repeat(201),
        })
      )
    ).toBe('invalid_description');
    // category
    expect(
      classifyDraftProposalArguments(
        JSON.stringify({
          kind: 'draft',
          direction: 'expense',
          currency: 'DOP',
          amount: 5,
          occurredOn: '2026-12-18',
          description: 'ok',
          category: { mode: 'existing', categoryId: '' },
        })
      )
    ).toBe('category_not_found');
    // accountId
    expect(
      classifyDraftProposalArguments(
        JSON.stringify({
          kind: 'draft',
          direction: 'expense',
          currency: 'DOP',
          amount: 5,
          occurredOn: '2026-12-18',
          description: 'ok',
          category: { mode: 'create', name: 'Nueva' },
        })
      )
    ).toBe('account_not_found');
  });

  it('EUR/USDT/BTC ⇒ invalid_currency — NUNCA coerción a DOP', () => {
    for (const currency of ['EUR', 'USDT', 'BTC', 'usd', 'dop', '']) {
      expect(
        classifyDraftProposalArguments(
          JSON.stringify({ kind: 'draft', direction: 'expense', currency, amount: 5 })
        )
      ).toBe('invalid_currency');
    }
  });

  it('amount NO numérico (string/boolean) ⇒ invalid_amount sin coerción', () => {
    expect(
      classifyDraftProposalArguments(
        JSON.stringify({ kind: 'draft', direction: 'expense', currency: 'DOP', amount: '250' })
      )
    ).toBe('invalid_amount');
    expect(
      classifyDraftProposalArguments(
        JSON.stringify({ kind: 'draft', direction: 'expense', currency: 'DOP', amount: true })
      )
    ).toBe('invalid_amount');
  });

  it('claves extra bajo .strict() sin campo responsable ⇒ llm_unavailable', () => {
    const raw = {
      kind: 'draft',
      direction: 'expense',
      currency: 'DOP',
      amount: 5,
      accountId: 'acc-1',
      category: { mode: 'existing', categoryId: 'cat-1' },
      occurredOn: '2026-12-18',
      description: 'ok',
      confidence: 0.99, // campo extra: el schema estricto lo rechaza
    };
    expect(classifyDraftProposalArguments(JSON.stringify(raw))).toBe('llm_unavailable');
  });
});

describe('validateDraftProposalDeterministic (propuesta ya parseada)', () => {
  /** Afirmación del código de fallo con estrechamiento del union. */
  function expectDeterministicCode(
    proposal: Extract<DraftProposal, { kind: 'draft' }>,
    code: 'invalid_amount' | 'invalid_date' | 'category_not_found'
  ): void {
    const result = validateDraftProposalDeterministic(proposal);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe(code);
    }
  }

  it('propuesta válida ⇒ datos normalizados (trim de description y nombre create)', () => {
    const validated = validateDraftProposalDeterministic(
      draftProposal({ description: '  Almuerzo  ', category: { mode: 'create', name: '  Pan  ' } })
    );
    expect(validated).toEqual({
      ok: true,
      data: {
        direction: 'expense',
        amount: 250,
        currency: 'DOP',
        accountId: 'acc-1',
        category: { mode: 'create', name: 'Pan' },
        occurredOn: '2026-12-18',
        description: 'Almuerzo',
      },
    });
  });

  it('amount NO finito o ≤ 0 ⇒ invalid_amount (Infinity pasa el schema de forma, no este)', () => {
    expectDeterministicCode(draftProposal({ amount: 0 }), 'invalid_amount');
    expectDeterministicCode(draftProposal({ amount: -1 }), 'invalid_amount');
    expectDeterministicCode(draftProposal({ amount: Number.POSITIVE_INFINITY }), 'invalid_amount');
  });

  it('occurredOn irreal de calendario ⇒ invalid_date (más estricto que v1)', () => {
    expectDeterministicCode(draftProposal({ occurredOn: '2026-02-30' }), 'invalid_date');
  });

  it('nombre create vacío tras recortar ⇒ category_not_found', () => {
    expectDeterministicCode(draftProposal({ category: { mode: 'create', name: '   ' } }), 'category_not_found');
  });
});

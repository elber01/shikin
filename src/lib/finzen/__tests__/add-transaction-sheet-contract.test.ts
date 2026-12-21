import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = readFileSync(
  resolve(process.cwd(), 'src/components/finzen/add-transaction-sheet.tsx'),
  'utf8'
);

/** Contratos JSX sin jsdom: validación antes de escribir, cuentas y responsive. */
describe('AddTransactionSheet — contrato estático (Incremento A2)', () => {
  it('toda validación termina antes de addTransaction/updateTransaction', () => {
    const start = source.indexOf('async function handleSubmit');
    const end = source.indexOf('async function handleDelete', start);
    const submit = source.slice(start, end);
    const validationGuard = submit.indexOf('if (validationError) {');
    const writesStart = submit.indexOf('setSaving(true);');

    expect(validationGuard).toBeGreaterThan(-1);
    expect(writesStart).toBeGreaterThan(validationGuard);
    expect(submit.slice(validationGuard, writesStart)).toContain('return;');
    expect(submit.indexOf('await updateTransaction(')).toBeGreaterThan(writesStart);
    expect(submit.indexOf('await addTransaction(')).toBeGreaterThan(writesStart);
    expect(source).toContain("expense_category_required: 'tx.selectExpenseCategory'");
  });

  it('el gasto ofrece todas las cuentas elegibles, incluida credit_card con balance 0', () => {
    const start = source.indexOf("{txType === 'expense' && (");
    const end = source.indexOf("{txType === 'income' && (", start);
    const expenseSection = source.slice(start, end);

    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(expenseSection).toContain('{accounts.map((a) => (');
    expect(expenseSection).not.toContain('.filter(');
    expect(expenseSection).not.toContain('currentBalance');
  });

  it('los tres pares de selects se apilan en móvil y permiten encoger sus hijos', () => {
    const grids = source.match(
      /className="grid grid-cols-1 sm:grid-cols-2 gap-3 \*:min-w-0"/g
    );
    expect(grids).toHaveLength(3);
    expect(source).not.toContain('className="grid grid-cols-2 gap-3"');
  });
});

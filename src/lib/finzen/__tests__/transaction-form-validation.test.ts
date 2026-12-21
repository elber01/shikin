import { describe, expect, it } from 'vitest';
import {
  validateTransactionForm,
  type TransactionFormValidationInput,
} from '@/lib/finzen/transaction-form-validation';

const validExpense: TransactionFormValidationInput = {
  type: 'expense',
  amount: 100,
  fromAccountId: 'account-source',
  toAccountId: '',
  categoryId: 'category-expense',
};

describe('validateTransactionForm', () => {
  it('exige un importe finito y mayor que cero', () => {
    for (const amount of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -1]) {
      expect(validateTransactionForm({ ...validExpense, amount })).toBe('invalid_amount');
    }
    expect(validateTransactionForm({ ...validExpense, amount: 0.01 })).toBeNull();
  });

  it('un gasto exige cuenta de origen y categoría', () => {
    expect(
      validateTransactionForm({ ...validExpense, fromAccountId: '', categoryId: '' })
    ).toBe('source_account_required');
    expect(validateTransactionForm({ ...validExpense, categoryId: '' })).toBe(
      'expense_category_required'
    );
    expect(validateTransactionForm(validExpense)).toBeNull();
  });

  it('un ingreso exige categoría y cuenta de destino', () => {
    const income: TransactionFormValidationInput = {
      ...validExpense,
      type: 'income',
      fromAccountId: '',
      toAccountId: 'account-destination',
      categoryId: 'category-income',
    };
    expect(validateTransactionForm({ ...income, categoryId: '' })).toBe(
      'income_category_required'
    );
    expect(validateTransactionForm({ ...income, toAccountId: '' })).toBe(
      'destination_account_required'
    );
    expect(validateTransactionForm(income)).toBeNull();
  });

  it('una transferencia exige ambas cuentas y no exige categoría', () => {
    const transfer: TransactionFormValidationInput = {
      ...validExpense,
      type: 'transfer',
      toAccountId: 'account-destination',
      categoryId: '',
    };
    expect(validateTransactionForm({ ...transfer, fromAccountId: '' })).toBe(
      'transfer_accounts_required'
    );
    expect(validateTransactionForm({ ...transfer, toAccountId: '' })).toBe(
      'transfer_accounts_required'
    );
    expect(validateTransactionForm(transfer)).toBeNull();
  });
});

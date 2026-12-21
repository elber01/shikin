export type TransactionFormType = 'expense' | 'income' | 'transfer';

export type TransactionFormValidationError =
  | 'invalid_amount'
  | 'source_account_required'
  | 'expense_category_required'
  | 'income_category_required'
  | 'destination_account_required'
  | 'transfer_accounts_required';

export interface TransactionFormValidationInput {
  type: TransactionFormType;
  amount: number;
  fromAccountId: string;
  toAccountId: string;
  categoryId: string;
}

/**
 * Validación pura de la hoja de transacción. Un error impide cualquier escritura;
 * no construye cuentas virtuales ni altera la doble entrada del servidor.
 */
export function validateTransactionForm(
  input: TransactionFormValidationInput
): TransactionFormValidationError | null {
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    return 'invalid_amount';
  }

  if (input.type === 'expense') {
    if (!input.fromAccountId) return 'source_account_required';
    if (!input.categoryId) return 'expense_category_required';
    return null;
  }

  if (input.type === 'income') {
    if (!input.categoryId) return 'income_category_required';
    if (!input.toAccountId) return 'destination_account_required';
    return null;
  }

  if (!input.fromAccountId || !input.toAccountId) {
    return 'transfer_accounts_required';
  }
  return null;
}

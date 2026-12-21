import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  classifyTransactionReferences,
  isCategoryAvailableToUser,
  summarizeReferenceAudit,
  type AuditAccountRow,
  type AuditCategoryRow,
  type AuditTransactionRow,
  type ReferenceAuditData,
} from '@/lib/services/reference-ownership-core';

const USER_A = 'user-a-private-id';
const USER_B = 'user-b-private-id';
const ACCOUNT_A = 'account-a-private-id';
const ACCOUNT_B = 'account-b-private-id';
const CATEGORY_A = 'category-a-private-id';
const CATEGORY_B_SYSTEM = 'category-b-system-private-id';
const CATEGORY_GLOBAL = 'category-global-private-id';

const accounts: AuditAccountRow[] = [
  { id: ACCOUNT_A, userId: USER_A },
  { id: ACCOUNT_B, userId: USER_B },
];

const categories: AuditCategoryRow[] = [
  { id: CATEGORY_A, userId: USER_A, isSystem: false },
  { id: CATEGORY_B_SYSTEM, userId: USER_B, isSystem: true },
  { id: CATEGORY_GLOBAL, userId: null, isSystem: true },
  { id: 'category-unowned-non-system', userId: null, isSystem: false },
];

const accountsById = new Map(accounts.map((account) => [account.id, account]));
const categoriesById = new Map(categories.map((category) => [category.id, category]));

function transaction(overrides: Partial<AuditTransactionRow> = {}): AuditTransactionRow {
  return {
    userId: USER_A,
    type: 'expense',
    fromAccountId: ACCOUNT_A,
    toAccountId: `x_${CATEGORY_A}`,
    categoryId: CATEGORY_A,
    ...overrides,
  };
}

describe('B4 — clasificador puro de propiedad referencial', () => {
  it('acepta datos sanos: cuenta propia, destino virtual y categoría propia', () => {
    expect(classifyTransactionReferences(transaction(), accountsById, categoriesById)).toEqual({
      invalidFromAccount: false,
      invalidToAccount: false,
      unavailableCategory: false,
      hasInvalidReference: false,
    });
  });

  it.each([
    {
      label: 'origen A → cuenta de B',
      row: transaction({ fromAccountId: ACCOUNT_B, toAccountId: `x_${CATEGORY_A}` }),
      invalidFromAccount: true,
      invalidToAccount: false,
    },
    {
      label: 'destino A → cuenta de B',
      row: transaction({ type: 'transfer', toAccountId: ACCOUNT_B, categoryId: null }),
      invalidFromAccount: false,
      invalidToAccount: true,
    },
  ])('detecta $label', ({ row, invalidFromAccount, invalidToAccount }) => {
    const result = classifyTransactionReferences(row, accountsById, categoriesById);

    expect(result.invalidFromAccount).toBe(invalidFromAccount);
    expect(result.invalidToAccount).toBe(invalidToAccount);
    expect(result.hasInvalidReference).toBe(true);
  });

  it('trata una cuenta real inexistente como inválida, pero nunca una virtual', () => {
    const missing = classifyTransactionReferences(
      transaction({ fromAccountId: 'account-missing-private-id' }),
      accountsById,
      categoriesById
    );
    const virtual = classifyTransactionReferences(
      transaction({ fromAccountId: `x_${CATEGORY_A}`, toAccountId: ACCOUNT_A }),
      accountsById,
      categoriesById
    );

    expect(missing.invalidFromAccount).toBe(true);
    expect(virtual.hasInvalidReference).toBe(false);
  });

  it('rechaza una categoría isSystem privada de otro usuario', () => {
    const result = classifyTransactionReferences(
      transaction({
        categoryId: CATEGORY_B_SYSTEM,
        toAccountId: `x_${CATEGORY_B_SYSTEM}`,
      }),
      accountsById,
      categoriesById
    );

    expect(result.unavailableCategory).toBe(true);
    expect(result.hasInvalidReference).toBe(true);
  });

  it('acepta solo la global estricta (userId null AND isSystem true)', () => {
    expect(
      isCategoryAvailableToUser(categoriesById.get(CATEGORY_GLOBAL), USER_A)
    ).toBe(true);
    expect(
      isCategoryAvailableToUser(categoriesById.get('category-unowned-non-system'), USER_A)
    ).toBe(false);
    expect(isCategoryAvailableToUser(undefined, USER_A)).toBe(false);
  });

  it('resume por tipos conocidos sin copiar ids ni valores históricos a la salida', () => {
    const data: ReferenceAuditData = {
      accounts,
      categories,
      transactions: [
        transaction(),
        transaction({ type: 'transfer', toAccountId: ACCOUNT_B, categoryId: null }),
        transaction({ type: 'valor-historico-no-enum', fromAccountId: ACCOUNT_B }),
      ],
      budgets: [],
      budgetItems: [],
    };

    const summary = summarizeReferenceAudit(data);
    expect(summary.transactions).toMatchObject({
      scanned: 3,
      withInvalidReferences: 2,
      invalidFromAccounts: 1,
      invalidToAccounts: 1,
    });
    expect(summary.transactions.byType.expense).toEqual({
      scanned: 1,
      withInvalidReferences: 0,
    });
    expect(summary.transactions.byType.transfer).toEqual({
      scanned: 1,
      withInvalidReferences: 1,
    });
    expect(summary.transactions.byType.other).toEqual({
      scanned: 1,
      withInvalidReferences: 1,
    });

    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain('valor-historico-no-enum');
    expect(serialized).not.toContain(USER_A);
    expect(serialized).not.toContain(ACCOUNT_B);
    expect(serialized).not.toContain(CATEGORY_A);
  });

  it('cuenta partidas y presupuestos con categorías no disponibles, sin duplicar presupuestos', () => {
    const data: ReferenceAuditData = {
      accounts,
      categories,
      transactions: [],
      budgets: [
        { id: 'budget-a-private-id', userId: USER_A },
        { id: 'budget-b-private-id', userId: USER_B },
      ],
      budgetItems: [
        { budgetId: 'budget-a-private-id', categoryId: CATEGORY_A },
        { budgetId: 'budget-a-private-id', categoryId: CATEGORY_B_SYSTEM },
        { budgetId: 'budget-a-private-id', categoryId: 'category-missing-private-id' },
        { budgetId: 'budget-b-private-id', categoryId: CATEGORY_GLOBAL },
        { budgetId: 'budget-missing-private-id', categoryId: CATEGORY_GLOBAL },
      ],
    };

    expect(summarizeReferenceAudit(data)).toMatchObject({
      budgets: { scanned: 2, withUnavailableCategories: 1 },
      budgetItems: {
        scanned: 5,
        withUnavailableCategories: 2,
        withoutBudget: 1,
      },
    });
  });

  it('no muta las entradas y el núcleo puro no depende de Prisma ni de src/lib/db', () => {
    const data: ReferenceAuditData = {
      accounts,
      categories,
      transactions: [transaction()],
      budgets: [],
      budgetItems: [],
    };
    const before = structuredClone(data);

    expect(summarizeReferenceAudit(data)).toBeDefined();
    expect(data).toEqual(before);

    const source = readFileSync(
      resolve(process.cwd(), 'src/lib/services/reference-ownership-core.ts'),
      'utf8'
    );
    expect(source).not.toMatch(/from ['"](?:@\/lib\/db|@prisma\/client)['"]/);
  });
});

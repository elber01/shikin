/**
 * Reglas puras de propiedad referencial y agregación para la auditoría B4.
 *
 * No importa Prisma, la BD ni Next: las mismas reglas se pueden probar con
 * datos en memoria y el script de solo lectura las reutiliza sin disparar el
 * ciclo de vida (seed/init) de `src/lib/db.ts`.
 */

export interface AuditAccountRow {
  readonly id: string;
  readonly userId: string;
}

export interface AuditCategoryRow {
  readonly id: string;
  readonly userId: string | null;
  readonly isSystem: boolean;
}

export interface AuditTransactionRow {
  readonly userId: string;
  readonly type: string;
  readonly fromAccountId: string;
  readonly toAccountId: string;
  readonly categoryId: string | null;
}

export interface AuditBudgetRow {
  readonly id: string;
  readonly userId: string;
}

export interface AuditBudgetItemRow {
  readonly budgetId: string;
  readonly categoryId: string;
}

export interface ReferenceAuditData {
  readonly accounts: readonly AuditAccountRow[];
  readonly categories: readonly AuditCategoryRow[];
  readonly transactions: readonly AuditTransactionRow[];
  readonly budgets: readonly AuditBudgetRow[];
  readonly budgetItems: readonly AuditBudgetItemRow[];
}

export interface TransactionReferenceClassification {
  readonly invalidFromAccount: boolean;
  readonly invalidToAccount: boolean;
  readonly unavailableCategory: boolean;
  readonly hasInvalidReference: boolean;
}

export type AuditTransactionType =
  | 'expense'
  | 'income'
  | 'transfer'
  | 'adjustment'
  | 'other';

export interface AuditTypeBucket {
  readonly scanned: number;
  readonly withInvalidReferences: number;
}

export interface ReferenceAuditSummary {
  readonly transactions: {
    readonly scanned: number;
    readonly withInvalidReferences: number;
    readonly invalidFromAccounts: number;
    readonly invalidToAccounts: number;
    readonly unavailableCategories: number;
    readonly byType: Readonly<Record<AuditTransactionType, AuditTypeBucket>>;
  };
  readonly budgets: {
    readonly scanned: number;
    readonly withUnavailableCategories: number;
  };
  readonly budgetItems: {
    readonly scanned: number;
    readonly withUnavailableCategories: number;
    readonly withoutBudget: number;
  };
}

/** La cuenta virtual es una convención de string, nunca una fila de Account. */
export function isVirtualAccountId(id: string): boolean {
  return id.startsWith('x_');
}

/**
 * Una categoría está disponible si es propia o GLOBAL de sistema. Una fila
 * `isSystem: true` que pertenece a otro usuario sigue siendo privada.
 */
export function isCategoryAvailableToUser(
  category: Pick<AuditCategoryRow, 'userId' | 'isSystem'> | null | undefined,
  userId: string
): boolean {
  if (!category) return false;
  return category.userId === userId || (category.userId === null && category.isSystem);
}

function isInvalidRealAccountReference(
  accountId: string,
  userId: string,
  accountsById: ReadonlyMap<string, AuditAccountRow>
): boolean {
  if (isVirtualAccountId(accountId)) return false;
  return accountsById.get(accountId)?.userId !== userId;
}

/**
 * Clasifica una transacción sin exponer ni devolver identificadores. Las
 * referencias virtuales se omiten; una cuenta real ausente o de otro usuario
 * y una categoría no disponible cuentan como referencias inválidas.
 */
export function classifyTransactionReferences(
  transaction: AuditTransactionRow,
  accountsById: ReadonlyMap<string, AuditAccountRow>,
  categoriesById: ReadonlyMap<string, AuditCategoryRow>
): TransactionReferenceClassification {
  const invalidFromAccount = isInvalidRealAccountReference(
    transaction.fromAccountId,
    transaction.userId,
    accountsById
  );
  const invalidToAccount = isInvalidRealAccountReference(
    transaction.toAccountId,
    transaction.userId,
    accountsById
  );
  const unavailableCategory =
    transaction.categoryId !== null &&
    !isCategoryAvailableToUser(categoriesById.get(transaction.categoryId), transaction.userId);

  return {
    invalidFromAccount,
    invalidToAccount,
    unavailableCategory,
    hasInvalidReference: invalidFromAccount || invalidToAccount || unavailableCategory,
  };
}

function auditType(type: string): AuditTransactionType {
  switch (type) {
    case 'expense':
    case 'income':
    case 'transfer':
    case 'adjustment':
      return type;
    default:
      // Un valor histórico fuera de enum nunca se copia a la salida.
      return 'other';
  }
}

function emptyTypeBuckets(): Record<AuditTransactionType, AuditTypeBucket> {
  return {
    expense: { scanned: 0, withInvalidReferences: 0 },
    income: { scanned: 0, withInvalidReferences: 0 },
    transfer: { scanned: 0, withInvalidReferences: 0 },
    adjustment: { scanned: 0, withInvalidReferences: 0 },
    other: { scanned: 0, withInvalidReferences: 0 },
  };
}

/**
 * Resume toda la auditoría usando únicamente conteos y tipos conocidos. No
 * incluye ids, userIds, nombres, descripciones, emails ni importes/monedas.
 * Las partidas sin presupuesto se cuentan aparte: sin dueño no es posible
 * evaluar la disponibilidad de su categoría y no se disfrazan como cross-tenant.
 */
export function summarizeReferenceAudit(data: ReferenceAuditData): ReferenceAuditSummary {
  const accountsById = new Map(data.accounts.map((account) => [account.id, account]));
  const categoriesById = new Map(data.categories.map((category) => [category.id, category]));
  const budgetsById = new Map(data.budgets.map((budget) => [budget.id, budget]));

  let transactionsWithInvalidReferences = 0;
  let invalidFromAccounts = 0;
  let invalidToAccounts = 0;
  let unavailableTransactionCategories = 0;
  const mutableByType: Record<AuditTransactionType, { scanned: number; withInvalidReferences: number }> =
    emptyTypeBuckets();

  for (const transaction of data.transactions) {
    const classification = classifyTransactionReferences(
      transaction,
      accountsById,
      categoriesById
    );
    const bucket = mutableByType[auditType(transaction.type)];
    bucket.scanned += 1;

    if (classification.invalidFromAccount) invalidFromAccounts += 1;
    if (classification.invalidToAccount) invalidToAccounts += 1;
    if (classification.unavailableCategory) unavailableTransactionCategories += 1;
    if (classification.hasInvalidReference) {
      transactionsWithInvalidReferences += 1;
      bucket.withInvalidReferences += 1;
    }
  }

  let budgetItemsWithUnavailableCategories = 0;
  let budgetItemsWithoutBudget = 0;
  const budgetsWithUnavailableCategories = new Set<string>();

  for (const item of data.budgetItems) {
    const owner = budgetsById.get(item.budgetId)?.userId;
    if (owner === undefined) {
      budgetItemsWithoutBudget += 1;
      continue;
    }

    if (!isCategoryAvailableToUser(categoriesById.get(item.categoryId), owner)) {
      budgetItemsWithUnavailableCategories += 1;
      budgetsWithUnavailableCategories.add(item.budgetId);
    }
  }

  return {
    transactions: {
      scanned: data.transactions.length,
      withInvalidReferences: transactionsWithInvalidReferences,
      invalidFromAccounts,
      invalidToAccounts,
      unavailableCategories: unavailableTransactionCategories,
      byType: mutableByType,
    },
    budgets: {
      scanned: data.budgets.length,
      withUnavailableCategories: budgetsWithUnavailableCategories.size,
    },
    budgetItems: {
      scanned: data.budgetItems.length,
      withUnavailableCategories: budgetItemsWithUnavailableCategories,
      withoutBudget: budgetItemsWithoutBudget,
    },
  };
}

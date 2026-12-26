import type { AccountDto, BudgetDto, CategoryDto, TransactionDto } from '@/types/db';
import type { CurrencyCode } from './domain';

/**
 * Fixtures de la demo en vivo sin login (T2.3, ola 2 — Q3 opción A del
 * dueño: demo EN CLIENTE con fixtures, escrituras bloqueadas, cero servidor).
 *
 * Módulo PURO (cero React/Next/Prisma/fetch): lo consume el store en modo
 * demo (`startDemo`/`loadData`) y los tests de validez.
 *
 * Invariantes (verificadas en `demo-fixtures.test.ts`):
 * - **Doble entrada consistente**: cada gasto es real ↔ `x_<catId>` y cada
 *   ingreso `x_<catId>` ↔ real (la convención de `double-entry.ts`).
 * - `currency` válidas (`isCurrencyCode` en el test) y coherentes con la
 *   cuenta real del asiento (decisión 8.3: la moneda es la de la cuenta).
 * - Fechas válidas en los últimos 3 meses; el mes actual NUNCA queda en
 *   el futuro (el día se clampiza al de hoy).
 * - Importes positivos y finitos; ids únicos por colección.
 * - Los colores de categoría son CLAVES de token (`cat-1..cat-12`), nunca
 *   HEX (convención 10-U1).
 *
 * Límite declarado: los nombres/descripciones de las fixtures son datos de
 * ejemplo DECLARADOS como tales (banner "Modo demo"); están en español por
 * ser el idioma primario del producto — no son strings de UI (que viven en
 * i18n.ts).
 */

export interface DemoFixtures {
  accounts: AccountDto[];
  categories: CategoryDto[];
  transactions: TransactionDto[];
  budget: BudgetDto | null;
}

const DEMO_USER_ID = 'demo-user';
/** Timestamp fijo para las entidades de fixture (createdAt/updatedAt). */
const FIXED_STAMP = '2026-01-01T00:00:00.000Z';

const ACC_DOP = 'demo-acc-dop';
const ACC_USD = 'demo-acc-usd';

const CAT_SALARY = 'demo-cat-salary';
const CAT_FREELANCE = 'demo-cat-freelance';
const CAT_FOOD = 'demo-cat-food';
const CAT_TRANSPORT = 'demo-cat-transport';
const CAT_UTILITIES = 'demo-cat-utilities';
const CAT_HEALTH = 'demo-cat-health';
const CAT_SHOPPING = 'demo-cat-shopping';
const CAT_LEISURE = 'demo-cat-leisure';

const BUDGET_ID = 'demo-budget';

function buildAccounts(): AccountDto[] {
  return [
    {
      id: ACC_DOP,
      userId: DEMO_USER_ID,
      name: 'Cuenta principal',
      accountType: 'asset',
      subType: 'checking',
      currency: 'DOP',
      currentBalance: 87500,
      // Ola 3 (schema): saldo de apertura del ledger — la demo no lo usa aún.
      openingBalance: 0,
      institution: null,
      lastFour: null,
      createdAt: FIXED_STAMP,
      updatedAt: FIXED_STAMP,
    },
    {
      id: ACC_USD,
      userId: DEMO_USER_ID,
      name: 'Ahorros USD',
      accountType: 'asset',
      subType: 'savings',
      currency: 'USD',
      currentBalance: 2400,
      openingBalance: 0,
      institution: null,
      lastFour: null,
      createdAt: FIXED_STAMP,
      updatedAt: FIXED_STAMP,
    },
  ];
}

/**
 * Categorías demo — espejan los nombres/iconos/colores del seed
 * (`default-categories.ts`) con ids propios: consistencia visual con la app
 * real y cero colisión con datos de usuario.
 */
function buildCategories(): CategoryDto[] {
  const base = {
    userId: DEMO_USER_ID,
    isSystem: false,
    createdAt: FIXED_STAMP,
  };
  return [
    { ...base, id: CAT_SALARY, name: 'Salary', nameEs: 'Salario', nameEn: 'Salary', icon: '💼', color: 'cat-1', direction: 'income', sortOrder: 1 },
    { ...base, id: CAT_FREELANCE, name: 'Freelance', nameEs: 'Freelance', nameEn: 'Freelance', icon: '💻', color: 'cat-2', direction: 'income', sortOrder: 2 },
    { ...base, id: CAT_FOOD, name: 'Food', nameEs: 'Comida', nameEn: 'Food', icon: '🍔', color: 'cat-5', direction: 'expense', sortOrder: 3 },
    { ...base, id: CAT_TRANSPORT, name: 'Transport', nameEs: 'Transporte', nameEn: 'Transport', icon: '🚇', color: 'cat-6', direction: 'expense', sortOrder: 4 },
    { ...base, id: CAT_UTILITIES, name: 'Utilities', nameEs: 'Servicios', nameEn: 'Utilities', icon: '⚡', color: 'cat-8', direction: 'expense', sortOrder: 5 },
    { ...base, id: CAT_HEALTH, name: 'Health', nameEs: 'Salud', nameEn: 'Health', icon: '🏥', color: 'cat-9', direction: 'expense', sortOrder: 6 },
    { ...base, id: CAT_SHOPPING, name: 'Shopping', nameEs: 'Compras', nameEn: 'Shopping', icon: '🛍️', color: 'cat-10', direction: 'expense', sortOrder: 7 },
    { ...base, id: CAT_LEISURE, name: 'Leisure', nameEs: 'Ocio', nameEn: 'Leisure', icon: '🎬', color: 'cat-7', direction: 'expense', sortOrder: 8 },
  ];
}

interface TxSpec {
  /** 0 = mes corrente, -1 = mes anterior, -2 = dos meses antes. */
  monthOffset: number;
  day: number;
  type: 'expense' | 'income';
  amount: number;
  currency: CurrencyCode;
  categoryId: string;
  /** Cuenta REAL del asiento (la moneda de la fila = la de esta cuenta). */
  accountId: string;
  description: string;
}

/**
 * ~20 transacciones en 3 meses (mes actual con días clampizados a hoy:
 * la demo nunca muestra datos "en el futuro"). Importes coherentes con un
 * hogar dominicano medio (DOP) + un par de filas USD.
 */
const TX_SPECS: TxSpec[] = [
  // ── Dos meses antes ──
  { monthOffset: -2, day: 1, type: 'income', amount: 45000, currency: 'DOP', categoryId: CAT_SALARY, accountId: ACC_DOP, description: 'Salario mensual' },
  { monthOffset: -2, day: 5, type: 'expense', amount: 3200, currency: 'DOP', categoryId: CAT_FOOD, accountId: ACC_DOP, description: 'Supermercado' },
  { monthOffset: -2, day: 8, type: 'expense', amount: 950, currency: 'DOP', categoryId: CAT_TRANSPORT, accountId: ACC_DOP, description: 'Transporte' },
  { monthOffset: -2, day: 10, type: 'expense', amount: 2400, currency: 'DOP', categoryId: CAT_UTILITIES, accountId: ACC_DOP, description: 'Electricidad' },
  { monthOffset: -2, day: 15, type: 'income', amount: 11000, currency: 'DOP', categoryId: CAT_FREELANCE, accountId: ACC_DOP, description: 'Proyecto freelance' },
  { monthOffset: -2, day: 20, type: 'expense', amount: 1800, currency: 'DOP', categoryId: CAT_HEALTH, accountId: ACC_DOP, description: 'Farmacia' },
  { monthOffset: -2, day: 25, type: 'expense', amount: 1400, currency: 'DOP', categoryId: CAT_LEISURE, accountId: ACC_DOP, description: 'Cine y streaming' },
  // ── Mes anterior ──
  { monthOffset: -1, day: 1, type: 'income', amount: 45000, currency: 'DOP', categoryId: CAT_SALARY, accountId: ACC_DOP, description: 'Salario mensual' },
  { monthOffset: -1, day: 4, type: 'expense', amount: 2900, currency: 'DOP', categoryId: CAT_FOOD, accountId: ACC_DOP, description: 'Supermercado' },
  { monthOffset: -1, day: 7, type: 'expense', amount: 870, currency: 'DOP', categoryId: CAT_TRANSPORT, accountId: ACC_DOP, description: 'Transporte' },
  { monthOffset: -1, day: 9, type: 'expense', amount: 2350, currency: 'DOP', categoryId: CAT_UTILITIES, accountId: ACC_DOP, description: 'Electricidad e internet' },
  { monthOffset: -1, day: 12, type: 'income', amount: 800, currency: 'USD', categoryId: CAT_FREELANCE, accountId: ACC_USD, description: 'Cliente internacional' },
  { monthOffset: -1, day: 14, type: 'expense', amount: 4500, currency: 'DOP', categoryId: CAT_SHOPPING, accountId: ACC_DOP, description: 'Ropa' },
  { monthOffset: -1, day: 16, type: 'income', amount: 9500, currency: 'DOP', categoryId: CAT_FREELANCE, accountId: ACC_DOP, description: 'Consultoría' },
  { monthOffset: -1, day: 18, type: 'expense', amount: 120, currency: 'USD', categoryId: CAT_UTILITIES, accountId: ACC_USD, description: 'Suscripción de software' },
  { monthOffset: -1, day: 21, type: 'expense', amount: 950, currency: 'DOP', categoryId: CAT_HEALTH, accountId: ACC_DOP, description: 'Consultas médicas' },
  // ── Mes actual ──
  { monthOffset: 0, day: 1, type: 'income', amount: 45000, currency: 'DOP', categoryId: CAT_SALARY, accountId: ACC_DOP, description: 'Salario mensual' },
  { monthOffset: 0, day: 3, type: 'expense', amount: 3100, currency: 'DOP', categoryId: CAT_FOOD, accountId: ACC_DOP, description: 'Supermercado' },
  { monthOffset: 0, day: 6, type: 'expense', amount: 900, currency: 'DOP', categoryId: CAT_TRANSPORT, accountId: ACC_DOP, description: 'Transporte' },
  { monthOffset: 0, day: 8, type: 'expense', amount: 2500, currency: 'DOP', categoryId: CAT_UTILITIES, accountId: ACC_DOP, description: 'Electricidad e internet' },
  { monthOffset: 0, day: 10, type: 'income', amount: 12500, currency: 'DOP', categoryId: CAT_FREELANCE, accountId: ACC_DOP, description: 'Proyecto freelance' },
  { monthOffset: 0, day: 12, type: 'expense', amount: 1200, currency: 'DOP', categoryId: CAT_HEALTH, accountId: ACC_DOP, description: 'Farmacia' },
  { monthOffset: 0, day: 14, type: 'expense', amount: 250, currency: 'USD', categoryId: CAT_SHOPPING, accountId: ACC_USD, description: 'Compra online' },
  { monthOffset: 0, day: 15, type: 'expense', amount: 1600, currency: 'DOP', categoryId: CAT_LEISURE, accountId: ACC_DOP, description: 'Ocio' },
  { monthOffset: 0, day: 18, type: 'expense', amount: 3800, currency: 'DOP', categoryId: CAT_SHOPPING, accountId: ACC_DOP, description: 'Compras del mes' },
];

/**
 * Fecha de una transacción demo: mediodía UTC del día pedido (la misma
 * convención que `toStorageISOString`). El mes actual se clampiza al día
 * de hoy — la demo nunca muestra filas en el futuro.
 */
function demoDateIso(now: Date, monthOffset: number, day: number): string {
  const maxDay = monthOffset === 0 ? now.getDate() : 31;
  const clampedDay = Math.max(1, Math.min(day, maxDay));
  return new Date(
    Date.UTC(now.getFullYear(), now.getMonth() + monthOffset, clampedDay, 12, 0, 0, 0)
  ).toISOString();
}

function buildTransactions(now: Date): TransactionDto[] {
  return TX_SPECS.map((spec, index) => {
    const occurredOn = demoDateIso(now, spec.monthOffset, spec.day);
    const virtualAccountId = `x_${spec.categoryId}`;
    const isExpense = spec.type === 'expense';
    return {
      id: `demo-tx-${String(index + 1).padStart(2, '0')}`,
      userId: DEMO_USER_ID,
      type: spec.type,
      amount: spec.amount,
      currency: spec.currency,
      // Doble entrada POR CONSTRUCCIÓN (misma convención que el executor v1):
      // gasto real → x_<catId>; ingreso x_<catId> → real.
      fromAccountId: isExpense ? spec.accountId : virtualAccountId,
      toAccountId: isExpense ? virtualAccountId : spec.accountId,
      categoryId: spec.categoryId,
      category: null,
      description: spec.description,
      occurredOn,
      tags: 'demo',
      importSource: 'demo',
      fitid: null,
      // Ola 3 (schema): tasa FX guardada — la demo no fetchea tasas (null).
      fxRateUsd: null,
      createdAt: occurredOn,
      updatedAt: occurredOn,
    };
  });
}

function buildBudget(now: Date): BudgetDto {
  const year = now.getFullYear();
  const month = now.getMonth();
  const startDate = new Date(Date.UTC(year, month, 1, 12, 0, 0, 0)).toISOString();
  // Día 0 del mes siguiente = último día del mes actual.
  const endDate = new Date(Date.UTC(year, month + 1, 0, 12, 0, 0, 0)).toISOString();
  const item = (
    id: string,
    categoryId: string,
    plannedAmount: number
  ): BudgetDto['items'][number] => ({
    id,
    budgetId: BUDGET_ID,
    categoryId,
    plannedAmount,
    // Ola 3 (schema): moneda del planificado — la demo presupuesta en DOP
    // (moneda de la cuenta principal y del gasto que trackea).
    currency: 'DOP',
    alertThresholdPct: 80,
  });
  return {
    id: BUDGET_ID,
    userId: DEMO_USER_ID,
    name: 'Presupuesto demo',
    period: 'monthly',
    startDate,
    endDate,
    createdAt: FIXED_STAMP,
    items: [
      item('demo-budget-item-food', CAT_FOOD, 4000),
      item('demo-budget-item-transport', CAT_TRANSPORT, 1200),
      item('demo-budget-item-utilities', CAT_UTILITIES, 2600),
      item('demo-budget-item-leisure', CAT_LEISURE, 1500),
    ],
  };
}

/**
 * Construye el dataset completo de la demo. `now` es inyectable para tests
 * deterministas (default: la fecha actual — las fechas son relativas al mes
 * corrente para que la demo se sienta "viva").
 */
export function buildDemoFixtures(now: Date = new Date()): DemoFixtures {
  return {
    accounts: buildAccounts(),
    categories: buildCategories(),
    transactions: buildTransactions(now),
    budget: buildBudget(now),
  };
}
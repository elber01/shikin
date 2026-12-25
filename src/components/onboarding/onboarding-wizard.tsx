'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { 
  Wallet, 
  Plus, 
  Upload, 
  Check, 
  ArrowRight,
  ArrowLeft,
  CreditCard,
  PiggyBank,
  Target,
  Sparkles
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { useFinZenStore } from '@/store/finzen-store';

const STEPS = [
  { id: 1, title: 'Bienvenido', description: 'Configuración inicial' },
  { id: 2, title: 'Tu primera cuenta', description: 'Agrega una cuenta para comenzar' },
  { id: 3, title: 'Moneda principal', description: 'Selecciona tu moneda base' },
  { id: 4, title: 'Presupuesto inicial', description: 'Opcional: define tu primer presupuesto' },
  { id: 5, title: '¡Todo listo!', description: 'Comienza a usar Shikin' },
];

/**
 * Wizard de onboarding para usuarios nuevos (spec
 * `docs/specs/landing-onboarding-implementation.md` §3). La ruta
 * `src/app/onboarding/page.tsx` es el guard en servidor (sesión +
 * `isNewUser`); este componente es la UI pura.
 *
 * Prototipo aprobado por el dueño: los pasos son locales (sin persistencia
 * todavía — la persistencia de la primera cuenta/moneda base es el paso
 * posterior de la Ola 2, `docs/specs/onboarding-profile.md`). Al completar
 * o saltar ⇒ dashboard (`/`).
 */
export function OnboardingWizard() {
  const router = useRouter();
  const [currentStep, setCurrentStep] = useState(1);
  const [accountName, setAccountName] = useState('');
  const [accountType, setAccountType] = useState<'checking' | 'savings' | 'credit_card'>('checking');
  const [initialBalance, setInitialBalance] = useState('');
  // T1.6: la moneda inicial viene del store (`baseCurrency`, ya validada con
  // el guard canónico en `loadData`; default 'USD') — antes se hardcodeaba
  // 'DOP'. En /onboarding el store puede no estar hidratado todavía (la ruta
  // no monta el app-shell); en ese caso se usa su default, nunca 'DOP'.
  const [baseCurrency, setBaseCurrency] = useState<string>(
    () => useFinZenStore.getState().baseCurrency
  );

  const handleNext = () => {
    if (currentStep < STEPS.length) {
      setCurrentStep(currentStep + 1);
    } else {
      // Onboarding completo — redirigir al dashboard
      router.push('/');
    }
  };

  const handleBack = () => {
    if (currentStep > 1) {
      setCurrentStep(currentStep - 1);
    }
  };

  const progress = (currentStep / STEPS.length) * 100;

  return (
    <div className="min-h-screen bg-surface">
      {/* Header con progreso */}
      <div className="border-b border-border bg-surface-2">
        <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6 lg:px-8">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center">
              <Image
                src="/brand/shikin-logo.png"
                alt="Shikin logo"
                width={32}
                height={32}
                className="h-8 w-8"
                priority
              />
              <span className="ml-2 text-lg font-bold text-foreground">Shikin</span>
            </div>
            <span className="text-sm text-muted-foreground">
              Paso {currentStep} de {STEPS.length}
            </span>
          </div>
          
          {/* Barra de progreso */}
          <div className="h-2 w-full overflow-hidden rounded-full bg-border">
            <div 
              className="h-full bg-primary transition-all duration-300"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      </div>

      {/* Contenido del step */}
      <div className="mx-auto max-w-4xl px-4 py-12 sm:px-6 lg:px-8">
        {/* Step 1: Bienvenida */}
        {currentStep === 1 && (
          <Card className="p-8">
            <div className="mb-8 text-center">
              <div className="mb-6 flex justify-center">
                <Image
                  src="/brand/shikin-logo.png"
                  alt="Shikin logo"
                  width={80}
                  height={80}
                  className="h-20 w-20"
                  priority
                />
              </div>
              <h1 className="mb-4 text-3xl font-bold text-foreground">
                ¡Bienvenido a Shikin!
              </h1>
              <p className="mb-8 text-lg text-muted-foreground">
                Vamos a configurar tu cuenta en unos minutos. 
                Podrás editar todo esto después.
              </p>
            </div>

            <div className="space-y-4">
              <div className="flex items-start gap-4 rounded-lg bg-surface-2 p-4">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                  <CreditCard className="h-5 w-5 text-primary" />
                </div>
                <div>
                  <h3 className="font-semibold text-foreground">Agrega tu primera cuenta</h3>
                  <p className="text-sm text-muted-foreground">
                    Tarjeta de débito, efectivo, ahorros — lo que uses principalmente
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-4 rounded-lg bg-surface-2 p-4">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                  <Wallet className="h-5 w-5 text-primary" />
                </div>
                <div>
                  <h3 className="font-semibold text-foreground">Selecciona tu moneda</h3>
                  <p className="text-sm text-muted-foreground">
                    DOP, USD, EUR — la moneda principal de tus finanzas
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-4 rounded-lg bg-surface-2 p-4">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                  <Target className="h-5 w-5 text-primary" />
                </div>
                <div>
                  <h3 className="font-semibold text-foreground">Crea un presupuesto</h3>
                  <p className="text-sm text-muted-foreground">
                    Opcional: define cuánto quieres gastar este mes
                  </p>
                </div>
              </div>
            </div>
          </Card>
        )}

        {/* Step 2: Primera cuenta */}
        {currentStep === 2 && (
          <Card className="p-8">
            <div className="mb-8">
              <h1 className="mb-2 text-3xl font-bold text-foreground">
                Crea tu primera cuenta
              </h1>
              <p className="text-muted-foreground">
                Esta será la cuenta principal donde registras tus gastos e ingresos
              </p>
            </div>

            <div className="space-y-6">
              <div>
                <Label htmlFor="accountName">Nombre de la cuenta</Label>
                <Input
                  id="accountName"
                  placeholder="Ej: Mi cuenta principal, Efectivo, Tarjeta débito"
                  value={accountName}
                  onChange={(e) => setAccountName(e.target.value)}
                  className="mt-2"
                />
              </div>

              <div>
                <Label>Tipo de cuenta</Label>
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  <button
                    type="button"
                    onClick={() => setAccountType('checking')}
                    className={`rounded-lg border-2 p-4 text-left transition-colors ${
                      accountType === 'checking'
                        ? 'border-primary bg-primary/5'
                        : 'border-border hover:border-primary/50'
                    }`}
                  >
                    <CreditCard className="mb-2 h-6 w-6 text-primary" />
                    <div className="font-semibold text-foreground">Corriente</div>
                    <div className="text-sm text-muted-foreground">Débito o cheque</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setAccountType('savings')}
                    className={`rounded-lg border-2 p-4 text-left transition-colors ${
                      accountType === 'savings'
                        ? 'border-primary bg-primary/5'
                        : 'border-border hover:border-primary/50'
                    }`}
                  >
                    <PiggyBank className="mb-2 h-6 w-6 text-primary" />
                    <div className="font-semibold text-foreground">Ahorros</div>
                    <div className="text-sm text-muted-foreground">Cuenta de ahorro</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setAccountType('credit_card')}
                    className={`rounded-lg border-2 p-4 text-left transition-colors ${
                      accountType === 'credit_card'
                        ? 'border-primary bg-primary/5'
                        : 'border-border hover:border-primary/50'
                    }`}
                  >
                    <CreditCard className="mb-2 h-6 w-6 text-primary" />
                    <div className="font-semibold text-foreground">Crédito</div>
                    <div className="text-sm text-muted-foreground">Tarjeta de crédito</div>
                  </button>
                </div>
              </div>

              <div>
                <Label htmlFor="initialBalance">Saldo inicial (opcional)</Label>
                <Input
                  id="initialBalance"
                  type="number"
                  placeholder="0.00"
                  value={initialBalance}
                  onChange={(e) => setInitialBalance(e.target.value)}
                  className="mt-2"
                />
                <p className="mt-2 text-sm text-muted-foreground">
                  Si no recuerdas el saldo exacto, puedes dejarlo en 0 y actualizarlo después
                </p>
              </div>
            </div>
          </Card>
        )}

        {/* Step 3: Moneda principal */}
        {currentStep === 3 && (
          <Card className="p-8">
            <div className="mb-8">
              <h1 className="mb-2 text-3xl font-bold text-foreground">
                Selecciona tu moneda principal
              </h1>
              <p className="text-muted-foreground">
                Esta será la moneda base para tus reportes y presupuestos
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              {[
                { code: 'DOP', name: 'Peso Dominicano', symbol: 'RD$' },
                { code: 'USD', name: 'Dólar Estadounidense', symbol: '$' },
                { code: 'EUR', name: 'Euro', symbol: '€' },
                { code: 'MXN', name: 'Peso Mexicano', symbol: 'Mex$' },
              ].map((currency) => (
                <button
                  key={currency.code}
                  type="button"
                  onClick={() => setBaseCurrency(currency.code)}
                  className={`rounded-lg border-2 p-6 text-left transition-colors ${
                    baseCurrency === currency.code
                      ? 'border-primary bg-primary/5'
                      : 'border-border hover:border-primary/50'
                  }`}
                >
                  <div className="mb-2 text-3xl font-bold text-foreground">
                    {currency.symbol}
                  </div>
                  <div className="font-semibold text-foreground">{currency.code}</div>
                  <div className="text-sm text-muted-foreground">{currency.name}</div>
                </button>
              ))}
            </div>

            <div className="mt-6 rounded-lg bg-surface-2 p-4">
              <p className="text-sm text-muted-foreground">
                <strong className="text-foreground">Nota:</strong> Puedes agregar más monedas 
                después y convertir entre ellas. Esta es solo tu moneda base para reportes.
              </p>
            </div>
          </Card>
        )}

        {/* Step 4: Presupuesto inicial */}
        {currentStep === 4 && (
          <Card className="p-8">
            <div className="mb-8">
              <h1 className="mb-2 text-3xl font-bold text-foreground">
                ¿Quieres definir un presupuesto?
              </h1>
              <p className="text-muted-foreground">
                Opcional: puedes hacerlo después desde la sección de presupuestos
              </p>
            </div>

            <div className="space-y-6">
              <div className="rounded-lg border-2 border-dashed border-border p-8 text-center">
                <Target className="mx-auto mb-4 h-12 w-12 text-muted-foreground" />
                <h3 className="mb-2 text-lg font-semibold text-foreground">
                  Presupuesto mensual
                </h3>
                <p className="mb-6 text-muted-foreground">
                  Define cuánto quieres gastar este mes en total
                </p>
                <div className="mx-auto max-w-xs">
                  <Input
                    type="number"
                    placeholder="Ej: 50000"
                    className="text-center text-2xl font-bold"
                  />
                  <p className="mt-2 text-sm text-muted-foreground">
                    RD$ por mes (puedes ajustarlo después)
                  </p>
                </div>
              </div>

              <div className="text-center">
                <p className="text-sm text-muted-foreground">
                  ¿Prefieres saltar esto? No hay problema — puedes crear presupuestos 
                  cuando quieras desde el menú lateral.
                </p>
              </div>
            </div>
          </Card>
        )}

        {/* Step 5: Completado */}
        {currentStep === 5 && (
          <Card className="p-8">
            <div className="mb-8 text-center">
              <div className="mb-6 flex justify-center">
                <div className="flex h-20 w-20 items-center justify-center rounded-full bg-income/10">
                  <Check className="h-10 w-10 text-income" />
                </div>
              </div>
              <h1 className="mb-4 text-3xl font-bold text-foreground">
                ¡Todo listo!
              </h1>
              <p className="mb-8 text-lg text-muted-foreground">
                Tu cuenta está configurada. Ahora puedes empezar a registrar 
                tus gastos e ingresos.
              </p>
            </div>

            <div className="space-y-4">
              <div className="rounded-lg bg-surface-2 p-6">
                <h3 className="mb-4 font-semibold text-foreground">Próximos pasos sugeridos:</h3>
                <ul className="space-y-3">
                  <li className="flex items-start gap-3">
                    <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-primary">
                      1
                    </div>
                    <span className="text-muted-foreground">
                      Registra tus últimos gastos e ingresos
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-primary">
                      2
                    </div>
                    <span className="text-muted-foreground">
                      Explora la sección de reportes para ver tus finanzas
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-primary">
                      3
                    </div>
                    <span className="text-muted-foreground">
                      Considera agregar más cuentas si manejas varias
                    </span>
                  </li>
                </ul>
              </div>

              <div className="rounded-lg border border-primary/20 bg-primary/5 p-4">
                <p className="text-sm text-muted-foreground">
                  <strong className="text-foreground">💡 Tip:</strong> También puedes importar 
                  transacciones desde tu banco subiendo un archivo CSV u OFX en la sección 
                  de Importar.
                </p>
              </div>
            </div>
          </Card>
        )}

        {/* Navegación */}
        <div className="mt-8 flex items-center justify-between">
          <Button
            variant="ghost"
            onClick={handleBack}
            disabled={currentStep === 1}
          >
            <ArrowLeft className="mr-2 h-4 w-4" />
            Atrás
          </Button>

          <Button onClick={handleNext} size="lg">
            {currentStep === STEPS.length ? (
              <>
                Ir al dashboard
                <ArrowRight className="ml-2 h-5 w-5" />
              </>
            ) : (
              <>
                Continuar
                <ArrowRight className="ml-2 h-4 w-4" />
              </>
            )}
          </Button>
        </div>

        {/* Link para saltar onboarding */}
        {currentStep < STEPS.length && (
          <div className="mt-6 text-center">
            <button
              type="button"
              onClick={() => router.push('/')}
              className="text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              Saltar onboarding por ahora
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
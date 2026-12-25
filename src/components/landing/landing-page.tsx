'use client';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ScrollToFeaturesButton } from '@/components/landing/scroll-to-features-button';
import { 
  Wallet, 
  TrendingUp, 
  Shield, 
  Zap, 
  ArrowRight, 
  Check,
  Smartphone,
  Lock,
  BarChart3,
  CreditCard,
  PieChart,
  Bot
} from 'lucide-react';
import Link from 'next/link';
import Image from 'next/image';

/**
 * Landing page pública de Shikin (spec
 * `docs/specs/landing-onboarding-implementation.md` §1). Vive en `/` para
 * visitantes sin sesión; con sesión activa `/` muestra el shell de la app.
 *
 * La superficie pública completa (prerender SEO, i18n es/en, tabla
 * Free/Pro/Family, demo y legales) es el paso posterior de la Ola 2
 * (`docs/specs/public-site.md`) — este componente es el prototipo aprobado
 * por el dueño, movido tal cual de `src/app/landing/page.tsx`.
 */
export function LandingPage() {
  return (
    <div className="min-h-screen bg-surface">
      {/* Hero Section */}
      <section className="relative overflow-hidden bg-gradient-to-br from-surface via-surface-2 to-surface py-24">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="text-center">
            <div className="mb-8 flex justify-center">
              <Image
                src="/brand/shikin-logo.png"
                alt="Shikin logo"
                width={120}
                height={120}
                className="h-auto w-auto"
                priority
              />
            </div>
            
            <h1 className="mb-6 text-5xl font-bold tracking-tight text-foreground sm:text-6xl">
              Tus finanzas,
              <span className="block text-primary">sin complicaciones</span>
            </h1>
            
            <p className="mx-auto mb-10 max-w-2xl text-xl text-muted-foreground">
              Gestiona gastos, ingresos, presupuestos y objetivos financieros. 
              Multi-moneda, con API para agentes de IA y privacidad garantizada.
            </p>
            
            <div className="flex flex-col items-center justify-center gap-4 sm:flex-row">
              <Button size="lg" className="h-12 px-8 text-base" asChild>
                <Link href="/login">
                  Comenzar gratis
                  <ArrowRight className="ml-2 h-5 w-5" />
                </Link>
              </Button>
              {/* T2.3 (ola 2, Q3 aprobada): demo en vivo sin login. La
                  landing es el prototipo es-only aprobado (i18n completa =
                  paso de `docs/specs/public-site.md`); el texto sigue ese
                  patrón hasta que la spec pública migre la página. */}
              <Button variant="outline" size="lg" className="h-12 px-8 text-base" asChild>
                <Link href="/demo">Ver demo</Link>
              </Button>
              <ScrollToFeaturesButton />
            </div>
            
            <p className="mt-6 text-sm text-muted-foreground">
              Sin tarjeta de crédito · Configuración en 2 minutos · Datos cifrados
            </p>
          </div>
        </div>
      </section>

      {/* Features Section */}
      <section id="features" className="py-24">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="mb-16 text-center">
            <h2 className="mb-4 text-4xl font-bold text-foreground">
              Todo lo que necesitas para tus finanzas
            </h2>
            <p className="text-xl text-muted-foreground">
              Herramientas poderosas, diseño simple. Sin complicaciones.
            </p>
          </div>

          <div className="grid gap-8 md:grid-cols-2 lg:grid-cols-3">
            {/* Feature 1: Multi-moneda */}
            <Card className="p-6">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-primary/10">
                <CreditCard className="h-6 w-6 text-primary" />
              </div>
              <h3 className="mb-3 text-xl font-semibold text-foreground">
                Multi-moneda real
              </h3>
              <p className="text-muted-foreground">
                Gestiona cuentas en DOP, USD, EUR y más. Conversión automática y 
                control de cambio divisario para tus finanzas internacionales.
              </p>
            </Card>

            {/* Feature 2: Presupuestos */}
            <Card className="p-6">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-income/10">
                <PieChart className="h-6 w-6 text-income" />
              </div>
              <h3 className="mb-3 text-xl font-semibold text-foreground">
                Presupuestos inteligentes
              </h3>
              <p className="text-muted-foreground">
                Crea presupuestos por categoría, recibe alertas cuando te acercas 
                al límite, y mantén el control de tus gastos mensuales.
              </p>
            </Card>

            {/* Feature 3: API para IA */}
            <Card className="p-6">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-primary/10">
                <Bot className="h-6 w-6 text-primary" />
              </div>
              <h3 className="mb-3 text-xl font-semibold text-foreground">
                API para agentes de IA
              </h3>
              <p className="text-muted-foreground">
                Integra Shikin con Claude, ChatGPT o tus propios bots. 
                API REST completa con autenticación por API key.
              </p>
            </Card>

            {/* Feature 4: Seguridad */}
            <Card className="p-6">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-primary/10">
                <Shield className="h-6 w-6 text-primary" />
              </div>
              <h3 className="mb-3 text-xl font-semibold text-foreground">
                Privacidad garantizada
              </h3>
              <p className="text-muted-foreground">
                Tus datos nunca se comparten. Cifrado end-to-end, autenticación 
                de dos factores, y control total sobre tu información.
              </p>
            </Card>

            {/* Feature 5: Importación bancaria */}
            <Card className="p-6">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-primary/10">
                <Zap className="h-6 w-6 text-primary" />
              </div>
              <h3 className="mb-3 text-xl font-semibold text-foreground">
                Importa desde tu banco
              </h3>
              <p className="text-muted-foreground">
                Sube archivos CSV u OFX de tu banco. Detección automática de 
                transacciones duplicadas y categorización inteligente.
              </p>
            </Card>

            {/* Feature 6: Reportes */}
            <Card className="p-6">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-primary/10">
                <BarChart3 className="h-6 w-6 text-primary" />
              </div>
              <h3 className="mb-3 text-xl font-semibold text-foreground">
                Reportes visuales
              </h3>
              <p className="text-muted-foreground">
                Gráficos interactivos, tendencias mensuales, y análisis de 
                tus patrones de gasto. Exporta en CSV o JSON.
              </p>
            </Card>
          </div>
        </div>
      </section>

      {/* How it works */}
      <section className="bg-surface-2 py-24">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="mb-16 text-center">
            <h2 className="mb-4 text-4xl font-bold text-foreground">
              Comienza en 3 pasos simples
            </h2>
            <p className="text-xl text-muted-foreground">
              De cero a control financiero total en minutos.
            </p>
          </div>

          <div className="grid gap-12 md:grid-cols-3">
            <div className="text-center">
              <div className="mb-6 flex justify-center">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-primary text-2xl font-bold text-primary-foreground">
                  1
                </div>
              </div>
              <h3 className="mb-3 text-xl font-semibold text-foreground">
                Crea tu cuenta
              </h3>
              <p className="text-muted-foreground">
                Regístrate con tu email o continúa con Google. 
                Sin tarjeta de crédito, sin compromisos.
              </p>
            </div>

            <div className="text-center">
              <div className="mb-6 flex justify-center">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-primary text-2xl font-bold text-primary-foreground">
                  2
                </div>
              </div>
              <h3 className="mb-3 text-xl font-semibold text-foreground">
                Agrega tus cuentas
              </h3>
              <p className="text-muted-foreground">
                Crea cuentas para tus tarjetas, efectivo, ahorros. 
                Define categorías y presupuestos.
              </p>
            </div>

            <div className="text-center">
              <div className="mb-6 flex justify-center">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-primary text-2xl font-bold text-primary-foreground">
                  3
                </div>
              </div>
              <h3 className="mb-3 text-xl font-semibold text-foreground">
                Toma el control
              </h3>
              <p className="text-muted-foreground">
                Registra tus gastos e ingresos manualmente o importa 
                desde tu banco. Ve tus finanzas claras.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Pricing Section */}
      <section className="py-24">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="mb-16 text-center">
            <h2 className="mb-4 text-4xl font-bold text-foreground">
              Planes simples y transparentes
            </h2>
            <p className="mb-3 text-xl text-muted-foreground">
              Comienza gratis. Escala cuando lo necesites.
            </p>
            <p className="text-sm text-muted-foreground">
              * Precios por definir — los montos mostrados son referenciales
            </p>
          </div>

          <div className="grid gap-8 md:grid-cols-3">
            {/* Free Plan */}
            <Card className="relative flex flex-col p-8">
              <div className="mb-6">
                <h3 className="mb-2 text-2xl font-bold text-foreground">Gratis</h3>
                <p className="text-muted-foreground">Para empezar</p>
              </div>
              <div className="mb-6">
                <span className="text-5xl font-bold text-foreground">$0</span>
                <span className="text-muted-foreground">/mes</span>
              </div>
              <ul className="mb-8 flex-1 space-y-3">
                <li className="flex items-start">
                  <Check className="mr-3 h-5 w-5 shrink-0 text-income" />
                  <span className="text-muted-foreground">Hasta 3 cuentas</span>
                </li>
                <li className="flex items-start">
                  <Check className="mr-3 h-5 w-5 shrink-0 text-income" />
                  <span className="text-muted-foreground">Transacciones ilimitadas</span>
                </li>
                <li className="flex items-start">
                  <Check className="mr-3 h-5 w-5 shrink-0 text-income" />
                  <span className="text-muted-foreground">Presupuestos básicos</span>
                </li>
                <li className="flex items-start">
                  <Check className="mr-3 h-5 w-5 shrink-0 text-income" />
                  <span className="text-muted-foreground">Exportación CSV/JSON</span>
                </li>
              </ul>
              <Button className="w-full" variant="outline" asChild>
                <Link href="/login">Comenzar gratis</Link>
              </Button>
            </Card>

            {/* Pro Plan */}
            <Card className="relative flex flex-col border-2 border-primary p-8">
              <div className="absolute -top-4 left-1/2 -translate-x-1/2">
                <span className="rounded-full bg-primary px-4 py-1 text-sm font-semibold text-primary-foreground">
                  Popular
                </span>
              </div>
              <div className="mb-6">
                <h3 className="mb-2 text-2xl font-bold text-foreground">Pro</h3>
                <p className="text-muted-foreground">Para power users</p>
              </div>
              <div className="mb-6">
                <span className="text-5xl font-bold text-foreground">$5</span>
                <span className="text-muted-foreground">/mes</span>
              </div>
              <ul className="mb-8 flex-1 space-y-3">
                <li className="flex items-start">
                  <Check className="mr-3 h-5 w-5 shrink-0 text-income" />
                  <span className="text-muted-foreground">Cuentas ilimitadas</span>
                </li>
                <li className="flex items-start">
                  <Check className="mr-3 h-5 w-5 shrink-0 text-income" />
                  <span className="text-muted-foreground">Multi-moneda completo</span>
                </li>
                <li className="flex items-start">
                  <Check className="mr-3 h-5 w-5 shrink-0 text-income" />
                  <span className="text-muted-foreground">Presupuestos avanzados</span>
                </li>
                <li className="flex items-start">
                  <Check className="mr-3 h-5 w-5 shrink-0 text-income" />
                  <span className="text-muted-foreground">API access (1000 req/día)</span>
                </li>
                <li className="flex items-start">
                  <Check className="mr-3 h-5 w-5 shrink-0 text-income" />
                  <span className="text-muted-foreground">Importación bancaria</span>
                </li>
                <li className="flex items-start">
                  <Check className="mr-3 h-5 w-5 shrink-0 text-income" />
                  <span className="text-muted-foreground">Soporte prioritario</span>
                </li>
              </ul>
              <Button className="w-full" asChild>
                <Link href="/login">Comenzar prueba de 14 días</Link>
              </Button>
            </Card>

            {/* Business Plan */}
            <Card className="flex flex-col p-8">
              <div className="mb-6">
                <h3 className="mb-2 text-2xl font-bold text-foreground">Business</h3>
                <p className="text-muted-foreground">Para equipos</p>
              </div>
              <div className="mb-6">
                <span className="text-5xl font-bold text-foreground">$15</span>
                <span className="text-muted-foreground">/mes</span>
              </div>
              <ul className="mb-8 flex-1 space-y-3">
                <li className="flex items-start">
                  <Check className="mr-3 h-5 w-5 shrink-0 text-income" />
                  <span className="text-muted-foreground">Todo lo de Pro</span>
                </li>
                <li className="flex items-start">
                  <Check className="mr-3 h-5 w-5 shrink-0 text-income" />
                  <span className="text-muted-foreground">Hasta 5 usuarios</span>
                </li>
                <li className="flex items-start">
                  <Check className="mr-3 h-5 w-5 shrink-0 text-income" />
                  <span className="text-muted-foreground">API access ilimitado</span>
                </li>
                <li className="flex items-start">
                  <Check className="mr-3 h-5 w-5 shrink-0 text-income" />
                  <span className="text-muted-foreground">Webhooks</span>
                </li>
                <li className="flex items-start">
                  <Check className="mr-3 h-5 w-5 shrink-0 text-income" />
                  <span className="text-muted-foreground">Soporte dedicado</span>
                </li>
              </ul>
              <Button className="w-full" variant="outline" asChild>
                <Link href="/support">Contactar ventas</Link>
              </Button>
            </Card>
          </div>
        </div>
      </section>

      {/* Trust Signals */}
      <section className="bg-surface-2 py-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid gap-8 md:grid-cols-3">
            <div className="flex items-center gap-4">
              <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary/10">
                <Lock className="h-6 w-6 text-primary" />
              </div>
              <div>
                <h4 className="font-semibold text-foreground">Cifrado end-to-end</h4>
                <p className="text-sm text-muted-foreground">Tus datos siempre seguros</p>
              </div>
            </div>

            <div className="flex items-center gap-4">
              <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary/10">
                <Smartphone className="h-6 w-6 text-primary" />
              </div>
              <div>
                <h4 className="font-semibold text-foreground">Multi-dispositivo</h4>
                <p className="text-sm text-muted-foreground">Accede desde cualquier lugar</p>
              </div>
            </div>

            <div className="flex items-center gap-4">
              <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary/10">
                <TrendingUp className="h-6 w-6 text-primary" />
              </div>
              <div>
                <h4 className="font-semibold text-foreground">Sin anuncios</h4>
                <p className="text-sm text-muted-foreground">Experiencia limpia, siempre</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Final CTA */}
      <section className="py-24">
        <div className="mx-auto max-w-4xl px-4 text-center sm:px-6 lg:px-8">
          <h2 className="mb-6 text-4xl font-bold text-foreground">
            ¿Listo para tomar el control de tus finanzas?
          </h2>
          <p className="mb-10 text-xl text-muted-foreground">
            Únete a miles de personas que ya gestionan sus finanzas con Shikin. 
            Comienza gratis hoy.
          </p>
          <Button size="lg" className="h-14 px-12 text-lg" asChild>
            <Link href="/login">
              Comenzar ahora — es gratis
              <ArrowRight className="ml-2 h-6 w-6" />
            </Link>
          </Button>
          <p className="mt-6 text-sm text-muted-foreground">
            Sin tarjeta de crédito · Cancela cuando quieras · Soporte en español e inglés
          </p>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-border bg-surface-2 py-12">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid gap-8 md:grid-cols-4">
            <div>
              <div className="mb-4 flex items-center gap-2">
                <Wallet className="h-6 w-6 text-primary" />
                <span className="text-xl font-bold text-foreground">Shikin</span>
              </div>
              <p className="text-sm text-muted-foreground">
                Finanzas personales simples, poderosas y privadas.
              </p>
            </div>

            <div>
              <h4 className="mb-4 font-semibold text-foreground">Producto</h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li><Link href="#features" className="hover:text-foreground">Características</Link></li>
                <li><Link href="/support" className="hover:text-foreground">Soporte</Link></li>
                <li><Link href="/api-docs" className="hover:text-foreground">API Docs</Link></li>
              </ul>
            </div>

            <div>
              <h4 className="mb-4 font-semibold text-foreground">Legal</h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li><Link href="/privacy" className="hover:text-foreground">Privacidad</Link></li>
                <li><Link href="/terms" className="hover:text-foreground">Términos</Link></li>
              </ul>
            </div>

            <div>
              <h4 className="mb-4 font-semibold text-foreground">Contacto</h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li><a href="mailto:soporte@shikin.app" className="hover:text-foreground">soporte@shikin.app</a></li>
                <li><Link href="/support" className="hover:text-foreground">Centro de ayuda</Link></li>
              </ul>
            </div>
          </div>

          <div className="mt-12 border-t border-border pt-8 text-center text-sm text-muted-foreground">
            <p>&copy; {new Date().getFullYear()} Shikin. Todos los derechos reservados.</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';

export const metadata = {
  title: 'Política de Privacidad | Shikin',
  description: 'Política de privacidad de Shikin — cómo protegemos tus datos financieros.',
};

export default function PrivacyPage() {
  return (
    <div className="min-h-screen bg-surface">
      <div className="mx-auto max-w-3xl px-4 py-12">
        <Link href="/login">
          <Button variant="ghost" size="sm" className="mb-6">
            <ArrowLeft className="mr-2 h-4 w-4" />
            Volver al login
          </Button>
        </Link>

        <Card className="p-8">
          <h1 className="mb-2 text-3xl font-bold text-foreground">Política de Privacidad</h1>
          <p className="mb-8 text-sm text-muted-foreground">
            Última actualización: 23 de diciembre de 2026
          </p>

          <div className="prose prose-sm max-w-none space-y-6 text-foreground">
            <section>
              <h2 className="mb-3 text-xl font-semibold">1. Información que recopilamos</h2>
              <p className="mb-3 text-muted-foreground">
                Shikin es una aplicación de finanzas personales. Para functioning, recopilamos:
              </p>
              <ul className="list-disc space-y-2 pl-6 text-muted-foreground">
                <li><strong className="text-foreground">Información de cuenta:</strong> email, nombre (opcional), idioma preferido, moneda base.</li>
                <li><strong className="text-foreground">Datos financieros:</strong> transacciones (gastos, ingresos, transferencias), cuentas, categorías, presupuestos.</li>
                <li><strong className="text-foreground">Datos de uso:</strong> logs técnicos para debugging y mejora del servicio.</li>
              </ul>
            </section>

            <section>
              <h2 className="mb-3 text-xl font-semibold">2. Cómo usamos tus datos</h2>
              <ul className="list-disc space-y-2 pl-6 text-muted-foreground">
                <li>Proporcionar y mantener el servicio de finanzas personales.</li>
                <li>Sincronizar tus datos entre dispositivos.</li>
                <li>Generar reportes y análisis de tus finanzas.</li>
                <li>Mejorar la seguridad y detectar fraudes.</li>
              </ul>
              <p className="mt-3 text-muted-foreground">
                <strong className="text-foreground">No vendemos ni compartimos tus datos</strong> con terceros para fines publicitarios o de marketing.
              </p>
            </section>

            <section>
              <h2 className="mb-3 text-xl font-semibold">3. Almacenamiento y seguridad</h2>
              <p className="mb-3 text-muted-foreground">
                Tus datos se almacenan de forma segura:
              </p>
              <ul className="list-disc space-y-2 pl-6 text-muted-foreground">
                <li><strong className="text-foreground">Base de datos:</strong> Turso (libSQL) con cifrado en tránsito y en reposo.</li>
                <li><strong className="text-foreground">Contraseñas:</strong> nunca se almacenan en texto plano — solo hashes bcrypt.</li>
                <li><strong className="text-foreground">API keys:</strong> solo se guarda el hash SHA-256, nunca la clave completa.</li>
                <li><strong className="text-foreground">Tokens de reset:</strong> solo se guarda el hash, el token en claro existe una sola vez.</li>
              </ul>
            </section>

            <section>
              <h2 className="mb-3 text-xl font-semibold">4. Tus derechos</h2>
              <p className="mb-3 text-muted-foreground">Tienes control total sobre tus datos:</p>
              <ul className="list-disc space-y-2 pl-6 text-muted-foreground">
                <li><strong className="text-foreground">Acceso:</strong> puedes ver todos tus datos en cualquier momento desde la app.</li>
                <li><strong className="text-foreground">Exportación:</strong> puedes exportar tus datos en CSV o JSON.</li>
                <li><strong className="text-foreground">Eliminación:</strong> puedes eliminar tu cuenta y todos tus datos permanentemente.</li>
                <li><strong className="text-foreground">Corrección:</strong> puedes editar cualquier dato en cualquier momento.</li>
              </ul>
            </section>

            <section>
              <h2 className="mb-3 text-xl font-semibold">5. Cookies y almacenamiento local</h2>
              <p className="text-muted-foreground">
                Usamos cookies de sesión (NextAuth) para mantenerte autenticado. No usamos cookies de tracking ni de terceros para publicidad.
              </p>
            </section>

            <section>
              <h2 className="mb-3 text-xl font-semibold">6. Cambios a esta política</h2>
              <p className="text-muted-foreground">
                Podemos actualizar esta política ocasionalmente. Te notificaremos por email si hay cambios materiales. La fecha de "Última actualización" al inicio de esta página indica cuándo fue revisada por última vez.
              </p>
            </section>

            <section>
              <h2 className="mb-3 text-xl font-semibold">7. Contacto</h2>
              <p className="text-muted-foreground">
                Si tienes preguntas sobre esta política de privacidad, contáctanos a través de la página de{' '}
                <Link href="/support" className="text-primary underline underline-offset-2 hover:text-primary/80">
                  soporte
                </Link>.
              </p>
            </section>
          </div>
        </Card>
      </div>
    </div>
  );
}
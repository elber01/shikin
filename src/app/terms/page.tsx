import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';

export const metadata = {
  title: 'Términos y Condiciones | Shikin',
  description: 'Términos y condiciones de uso de Shikin.',
};

export default function TermsPage() {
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
          <h1 className="mb-2 text-3xl font-bold text-foreground">Términos y Condiciones</h1>
          <p className="mb-8 text-sm text-muted-foreground">
            Última actualización: 23 de diciembre de 2026
          </p>

          <div className="prose prose-sm max-w-none space-y-6 text-foreground">
            <section>
              <h2 className="mb-3 text-xl font-semibold">1. Aceptación de los términos</h2>
              <p className="text-muted-foreground">
                Al crear una cuenta o usar Shikin, aceptas estos Términos y Condiciones y nuestra{' '}
                <Link href="/privacy" className="text-primary underline underline-offset-2 hover:text-primary/80">
                  Política de Privacidad
                </Link>. Si no estás de acuerdo, no uses el servicio.
              </p>
            </section>

            <section>
              <h2 className="mb-3 text-xl font-semibold">2. Descripción del servicio</h2>
              <p className="mb-3 text-muted-foreground">
                Shikin es una aplicación de finanzas personales que te permite:
              </p>
              <ul className="list-disc space-y-2 pl-6 text-muted-foreground">
                <li>Registrar y categorizar gastos e ingresos.</li>
                <li>Crear y gestionar presupuestos.</li>
                <li>Ver reportes y análisis de tus finanzas.</li>
                <li>Importar transacciones desde tu banco (CSV, OFX).</li>
                <li>Acceder a una API pública para integrar con otras herramientas.</li>
              </ul>
            </section>

            <section>
              <h2 className="mb-3 text-xl font-semibold">3. Tu cuenta</h2>
              <ul className="list-disc space-y-2 pl-6 text-muted-foreground">
                <li><strong className="text-foreground">Responsabilidad:</strong> eres responsable de mantener la confidencialidad de tu contraseña y de todas las actividades que ocurran en tu cuenta.</li>
                <li><strong className="text-foreground">Información veraz:</strong> debes proporcionar información veraz y exacta al registrarte.</li>
                <li><strong className="text-foreground">Edad mínima:</strong> debes tener al menos 18 años para usar Shikin.</li>
              </ul>
            </section>

            <section>
              <h2 className="mb-3 text-xl font-semibold">4. Uso aceptable</h2>
              <p className="mb-3 text-muted-foreground">Te comprometes a NO:</p>
              <ul className="list-disc space-y-2 pl-6 text-muted-foreground">
                <li>Usar el servicio para actividades ilegales o no autorizadas.</li>
                <li>Intentar acceder a cuentas de otros usuarios sin autorización.</li>
                <li>Interferir con el funcionamiento del servicio o sus servidores.</li>
                <li>Realizar ingeniería inversa, descompilar o extraer el código fuente.</li>
                <li>Usar bots o scrapers para extraer datos masivamente.</li>
              </ul>
            </section>

            <section>
              <h2 className="mb-3 text-xl font-semibold">5. Datos y privacidad</h2>
              <p className="text-muted-foreground">
                Tus datos financieros son tuyos. No los vendemos ni compartimos con terceros. Para más detalles, consulta nuestra{' '}
                <Link href="/privacy" className="text-primary underline underline-offset-2 hover:text-primary/80">
                  Política de Privacidad
                </Link>.
              </p>
            </section>

            <section>
              <h2 className="mb-3 text-xl font-semibold">6. API pública</h2>
              <p className="mb-3 text-muted-foreground">
                Shikin ofrece una API pública para que puedas integrar tus datos con otras herramientas. Al usar la API:
              </p>
              <ul className="list-disc space-y-2 pl-6 text-muted-foreground">
                <li>Eres responsable de mantener seguras tus API keys.</li>
                <li>No debes compartir tus API keys con terceros no autorizados.</li>
                <li>Nos reservamos el derecho de revocar API keys que abusen del servicio.</li>
              </ul>
            </section>

            <section>
              <h2 className="mb-3 text-xl font-semibold">7. Suspensión y terminación</h2>
              <p className="mb-3 text-muted-foreground">
                Nos reservamos el derecho de suspender o terminiar tu cuenta si:
              </p>
              <ul className="list-disc space-y-2 pl-6 text-muted-foreground">
                <li>Violás estos términos y condiciones.</li>
                <li>Usás el servicio para actividades ilegales.</li>
                <li>Abusás del servicio (rate limiting, API, etc.).</li>
              </ul>
              <p className="mt-3 text-muted-foreground">
                También puedes eliminar tu cuenta en cualquier momento desde la configuración.
              </p>
            </section>

            <section>
              <h2 className="mb-3 text-xl font-semibold">8. Limitación de responsabilidad</h2>
              <p className="text-muted-foreground">
                Shikin se proporciona "tal cual". No somos responsables de:
              </p>
              <ul className="list-disc space-y-2 pl-6 text-muted-foreground">
                <li>Pérdida de datos por fallas técnicas o errores de tu parte.</li>
                <li>Decisiones financieras que tomarás basándote en los datos de la app.</li>
                <li>Interrupciones del servicio por mantenimiento o fallas de terceros.</li>
              </ul>
            </section>

            <section>
              <h2 className="mb-3 text-xl font-semibold">9. Cambios a los términos</h2>
              <p className="text-muted-foreground">
                Podemos actualizar estos términos ocasionalmente. Te notificaremos por email si hay cambios materiales. El uso continuado del servicio después de los cambios constituye aceptación de los nuevos términos.
              </p>
            </section>

            <section>
              <h2 className="mb-3 text-xl font-semibold">10. Contacto</h2>
              <p className="text-muted-foreground">
                Si tienes preguntas sobre estos términos, contáctanos a través de la página de{' '}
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
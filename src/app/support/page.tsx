import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ArrowLeft, Mail, HelpCircle, Book } from 'lucide-react';
import Link from 'next/link';

export const metadata = {
  title: 'Soporte | Shikin',
  description: 'Centro de ayuda y soporte de Shikin.',
};

export default function SupportPage() {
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
          <h1 className="mb-2 text-3xl font-bold text-foreground">Soporte</h1>
          <p className="mb-8 text-sm text-muted-foreground">
            ¿Necesitas ayuda? Estamos aquí paraassistirte.
          </p>

          <div className="space-y-6">
            <section className="rounded-lg border border-border bg-surface-2 p-6">
              <div className="mb-3 flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                  <Mail className="h-5 w-5 text-primary" />
                </div>
                <h2 className="text-xl font-semibold text-foreground">Contacto por email</h2>
              </div>
              <p className="mb-4 text-muted-foreground">
                Para soporte técnico, preguntas sobre facturación, o cualquier otro asunto, escríbenos:
              </p>
              <a
                href="mailto:soporte@shikin.app"
                className="inline-flex items-center gap-2 text-primary underline underline-offset-2 hover:text-primary/80"
              >
                <Mail className="h-4 w-4" />
                soporte@shikin.app
              </a>
            </section>

            <section className="rounded-lg border border-border bg-surface-2 p-6">
              <div className="mb-3 flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                  <HelpCircle className="h-5 w-5 text-primary" />
                </div>
                <h2 className="text-xl font-semibold text-foreground">Preguntas frecuentes</h2>
              </div>
              <div className="space-y-4 text-muted-foreground">
                <div>
                  <h3 className="mb-2 font-medium text-foreground">¿Cómo exporto mis datos?</h3>
                  <p className="text-sm">
                    Ve a Configuración → Exportar datos. Puedes exportar en CSV o JSON.
                  </p>
                </div>
                <div>
                  <h3 className="mb-2 font-medium text-foreground">¿Cómo elimino mi cuenta?</h3>
                  <p className="text-sm">
                    Ve a Configuración → Cuenta → Eliminar cuenta. Esta acción es irreversible y eliminará todos tus datos permanentemente.
                  </p>
                </div>
                <div>
                  <h3 className="mb-2 font-medium text-foreground">¿Cómo obtengo una API key?</h3>
                  <p className="text-sm">
                    Ve a Configuración → API Keys → Crear nueva key. Podrás usarla para acceder a la API pública de Shikin.
                  </p>
                </div>
                <div>
                  <h3 className="mb-2 font-medium text-foreground">Olvidé mi contraseña, ¿qué hago?</h3>
                  <p className="text-sm">
                    En la pantalla de login, haz clic en "¿Olvidaste tu contraseña?" y te enviaremos un email con las instrucciones para restablecerla.
                  </p>
                </div>
              </div>
            </section>

            <section className="rounded-lg border border-border bg-surface-2 p-6">
              <div className="mb-3 flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                  <Book className="h-5 w-5 text-primary" />
                </div>
                <h2 className="text-xl font-semibold text-foreground">Documentación</h2>
              </div>
              <p className="mb-4 text-muted-foreground">
                Consulta nuestra documentación para aprender más sobre:
              </p>
              <ul className="list-disc space-y-2 pl-6 text-muted-foreground">
                <li>API pública de Shikin</li>
                <li>Importación de datos bancarios</li>
                <li>Integración con otras herramientas</li>
                <li>Seguridad y mejores prácticas</li>
              </ul>
              <p className="mt-4 text-sm text-muted-foreground">
                La documentación completa estará disponible próximamente en docs.shikin.app
              </p>
            </section>

            <section className="rounded-lg border border-border bg-surface-2 p-6">
              <h2 className="mb-3 text-xl font-semibold text-foreground">Enlaces útiles</h2>
              <div className="space-y-2">
                <Link
                  href="/privacy"
                  className="block text-primary underline underline-offset-2 hover:text-primary/80"
                >
                  Política de Privacidad
                </Link>
                <Link
                  href="/terms"
                  className="block text-primary underline underline-offset-2 hover:text-primary/80"
                >
                  Términos y Condiciones
                </Link>
              </div>
            </section>
          </div>
        </Card>
      </div>
    </div>
  );
}
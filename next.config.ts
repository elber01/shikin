import type { NextConfig } from "next";

const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
];

const nextConfig: NextConfig = {
  output: "standalone",
  // La validación de tipos YA corre en el build (tsc pasa limpio en 0 errores).
  // Antes había `ignoreBuildErrors: true` (deuda del template que enmascaraba
  // 28 errores de tipos) — removida el 29-sep-2026. No reintroducirla.
  reactStrictMode: false,
  // Oculta el indicador flotante de dev: se superponía con el bottom nav
  // móvil y bloqueaba clicks en la esquina inferior izquierda.
  devIndicators: false,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;

import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Shikin — Personal Finance",
    short_name: "Shikin",
    description:
      "Multi-currency personal finance (USD/DOP/EUR/USDT/BTC) with budgets, reports, bank import, and AI agent integrations.",
    start_url: "/",
    display: "standalone",
    background_color: "#0B0F1A",
    theme_color: "#1E3A5F",
    icons: [
      {
        src: "/brand/shikin-icon-192.png",
        sizes: "192x192",
        type: "image/png",
      },
      {
        src: "/brand/shikin-logo.png",
        sizes: "512x512",
        type: "image/png",
      },
      {
        src: "/brand/shikin-logo.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}

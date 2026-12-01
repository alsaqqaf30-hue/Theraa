import type { MetadataRoute } from "next";

/** PWA manifest (M25-F18 foundation). Offline drafts/service worker: checkpoint D. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "ثراء | THARAA",
    short_name: "ثراء",
    description: "وعي اليوم، ثراء الغد — Manage Today. Prosper Tomorrow.",
    start_url: "/app",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    dir: "rtl",
    lang: "ar",
    background_color: "#f6f4ee",
    theme_color: "#0C3028",
    categories: ["finance", "productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}

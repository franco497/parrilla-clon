// src/lib/environment.js
// Detecta si estamos en local (Docker + Supabase CLI) o en producción (Netlify + SMTP propio)

export const isLocalEnvironment = () => {
  // ─────────────────────────────────────────────────────────
  // 1) OVERRIDE EXPLÍCITO POR VARIABLE DE ENTORNO
  //    Útil para Netlify contexts (deploy-preview, branch-deploy)
  //    o para forzar el modo en testing manual.
  //    Se define en netlify.toml [context.*.environment] o en .env.local
  // ─────────────────────────────────────────────────────────
  const forced = import.meta.env.VITE_AUTH_MODE;
  if (forced === "local") return true;
  if (forced === "prod") return false;

  // ─────────────────────────────────────────────────────────
  // 2) DETECCIÓN AUTOMÁTICA (fallback)
  // ─────────────────────────────────────────────────────────
  if (typeof window === "undefined") return false;

  const hostname = window.location.hostname;
  const port = window.location.port;

  // localhost, 127.0.0.1 o IPs locales
  const isLocalHost =
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "0.0.0.0" ||
    hostname.startsWith("192.168.") ||
    hostname.startsWith("10.") ||
    hostname.endsWith(".local");

  // Puerto de Vite configurado (5176)
  const isDevPort = port === "5176" || port === "5173";

  return isLocalHost && isDevPort;
};

export const AUTH_MODE = {
  LOCAL: "local",      // Supabase Auth nativo (signInWithOtp)
  PROD: "prod",        // SMTP propio vía Netlify Function
};

export const getAuthMode = () =>
  isLocalEnvironment() ? AUTH_MODE.LOCAL : AUTH_MODE.PROD;
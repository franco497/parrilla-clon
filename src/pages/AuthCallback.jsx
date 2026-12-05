// src/pages/AuthCallback.jsx
import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { getAuthMode, AUTH_MODE } from "../lib/environment";

function AuthCallback() {
  const [status, setStatus] = useState("Verificando tu enlace...");
  const [error, setError] = useState(null);
  const [processed, setProcessed] = useState(false);

  // ─── Extrae token del SMTP propio (?token=...) ───
  const extractSmtpToken = () => {
    const params = new URLSearchParams(window.location.search);
    return params.get("token");
  };

  // ─── Extrae sesión del hash (Supabase implicit) ───
  const extractHashSession = () => {
    const hash = window.location.hash;
    if (!hash || !hash.includes("access_token")) return null;

    const hashParams = new URLSearchParams(hash.replace(/^#/, ""));
    const access_token = hashParams.get("access_token");
    const refresh_token = hashParams.get("refresh_token");

    if (!access_token || !refresh_token) return null;
    return { access_token, refresh_token };
  };

  // ─── Detecta código PKCE de Supabase (?code=...) ───
  const extractPkceCode = () => {
    const params = new URLSearchParams(window.location.search);
    return params.get("code");
  };

  const hasActiveSession = () => {
    const stored = localStorage.getItem("supabaseSession");
    if (!stored) return false;
    try {
      const session = JSON.parse(stored);
      return !!session?.user;
    } catch {
      return false;
    }
  };

  const redirectToDashboard = () => {
    // Limpiar tokens de la URL antes de navegar
    window.history.replaceState({}, "", "/dashboard");
    window.location.replace("/dashboard");
  };

  useEffect(() => {
    if (processed) return;
    setProcessed(true);

    const verify = async () => {
      try {
        // ═══════════════════════════════════════════════════════
        // CASO 1: Supabase PKCE (?code=...) — LOCAL
        // ═══════════════════════════════════════════════════════
        const code = extractPkceCode();
        if (code) {
          console.log("🔑 Detectado PKCE code (Supabase local)");
          const { data, error: exchangeError } =
            await supabase.auth.exchangeCodeForSession(code);

          if (exchangeError) throw exchangeError;
          if (!data.session) throw new Error("No se obtuvo sesión");

          localStorage.setItem("supabaseSession", JSON.stringify(data.session));
          setStatus("✅ Sesión iniciada. Redirigiendo...");
          redirectToDashboard();
          return;
        }

        // ═══════════════════════════════════════════════════════
        // CASO 2: Supabase Implicit (#access_token=...) — LOCAL fallback
        // ═══════════════════════════════════════════════════════
        const hashSession = extractHashSession();
        if (hashSession) {
          console.log("🔑 Detectada sesión en hash (Supabase implicit)");
          const { data, error: setSessionError } = await supabase.auth.setSession({
            access_token: hashSession.access_token,
            refresh_token: hashSession.refresh_token,
          });

          if (setSessionError) throw setSessionError;
          if (!data.session) throw new Error("No se obtuvo sesión");

          localStorage.setItem("supabaseSession", JSON.stringify(data.session));
          setStatus("✅ Sesión iniciada. Redirigiendo...");
          redirectToDashboard();
          return;
        }

        // ═══════════════════════════════════════════════════════
        // CASO 3: SMTP propio (?token=...) — PROD
        // ═══════════════════════════════════════════════════════
        const smtpToken = extractSmtpToken();
        if (smtpToken) {
          console.log("🔑 Detectado token SMTP propio (prod)");
          const response = await fetch("/.netlify/functions/verify-magic-link", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({ token: smtpToken }),
          });

          const responseText = await response.text();
          let data;
          try {
            data = JSON.parse(responseText);
          } catch (parseError) {
            console.error("❌ Respuesta no JSON:", responseText);
            throw new Error("El servidor no respondió correctamente");
          }

          if (!response.ok || !data.success) {
            throw new Error(data.error || "Token inválido o expirado");
          }

          if (!data.session) {
            throw new Error("No se recibió sesión del servidor");
          }

          localStorage.setItem("supabaseSession", JSON.stringify(data.session));
          setStatus("✅ Sesión iniciada. Redirigiendo...");
          redirectToDashboard();
          return;
        }

        // ═══════════════════════════════════════════════════════
        // CASO 4: Sin tokens → probablemente ya hay sesión
        // ═══════════════════════════════════════════════════════
        if (hasActiveSession()) {
          console.log("ℹ️ Ya hay sesión activa, redirigiendo...");
          redirectToDashboard();
          return;
        }

        throw new Error("No se encontró token en la URL");
      } catch (err) {
        console.error("❌ Error en AuthCallback:", err);

        if (hasActiveSession()) {
          redirectToDashboard();
          return;
        }

        setError(err.message || "Error de autenticación");
        setStatus(`❌ ${err.message || "Error de autenticación"}`);
        setTimeout(() => window.location.replace("/"), 3000);
      }
    };

    // Pequeño delay para asegurar que Supabase procesó el hash (si aplica)
    const timer = setTimeout(verify, 150);
    return () => clearTimeout(timer);
  }, [processed]);

  return (
    <div className="auth-callback-container">
      <div className="auth-callback-spinner" />
      <h2 className="auth-callback-title">{status}</h2>
      {error && <p className="auth-callback-error">Error: {error}</p>}
    </div>
  );
}

export default AuthCallback;
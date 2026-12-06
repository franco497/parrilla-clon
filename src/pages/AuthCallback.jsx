// src/pages/AuthCallback.jsx
import { useEffect, useState, useRef } from "react";
import { supabase } from "../lib/supabase";

function AuthCallback() {
  const [status, setStatus] = useState("Verificando tu enlace...");
  const [error, setError] = useState(null);
  const processedRef = useRef(false);   // ✅ useRef en lugar de useState

  // ─── Extrae token del SMTP propio (?token=...) usando href completo ───
  const extractSmtpToken = () => {
    const currentUrl = window.location.href;
    const match = currentUrl.match(/[?&]token=([^&]+)/);
    if (match) {
      console.log("🔑 Token SMTP extraído:", match[1].substring(0, 20) + "...");
      return match[1];
    }
    return null;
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
    const currentUrl = window.location.href;
    const match = currentUrl.match(/[?&]code=([^&]+)/);
    return match ? match[1] : null;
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
    console.log("➡️ Redirigiendo al dashboard...");
    window.history.replaceState({}, "", "/dashboard");
    window.location.replace("/dashboard");
  };

  useEffect(() => {
    console.log("🔍 useEffect de AuthCallback ejecutado. processedRef:", processedRef.current);

    // ✅ Evitar doble ejecución en StrictMode (desarrollo)
    if (processedRef.current) return;
    processedRef.current = true;

    const verify = async () => {
      console.log("🔍 AuthCallback - URL completa:", window.location.href);
      console.log("🔍 AuthCallback - Search:", window.location.search);
      console.log("🔍 AuthCallback - Hash:", window.location.hash);

      try {
        // ═══════════════════════════════════════════════════════
        // CASO 1: Supabase PKCE (?code=...) — LOCAL
        // ═══════════════════════════════════════════════════════
        const code = extractPkceCode();
        if (code) {
          console.log("🔑 Detectado PKCE code");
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
          console.log("🔑 Detectada sesión en hash");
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
          console.log("🔑 Detectado token SMTP propio");
          console.log("🌐 Haciendo fetch a verify-magic-link...");

          const response = await fetch("/.netlify/functions/verify-magic-link", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({ token: smtpToken }),
          });

          console.log("📡 Respuesta del fetch - Status:", response.status);

          const responseText = await response.text();
          console.log("📄 Respuesta del fetch - Texto:", responseText.substring(0, 200));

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

          console.log("✅ Sesión recibida del servidor:", data.session.user?.email);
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

    const timer = setTimeout(verify, 150);
    return () => clearTimeout(timer);
  }, []);   // ✅ Dependencia vacía (solo una vez por montaje)

  return (
    <div className="auth-callback-container">
      <div className="auth-callback-spinner" />
      <h2 className="auth-callback-title">{status}</h2>
      {error && <p className="auth-callback-error">Error: {error}</p>}
    </div>
  );
}

export default AuthCallback;
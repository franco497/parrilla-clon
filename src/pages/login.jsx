// src/pages/login.jsx
import { useState } from "react";
import { useOrientation } from "../hooks/useOrientation";
import { supabase } from "../lib/supabase";
import { getAuthMode, AUTH_MODE } from "../lib/environment";

const MAILPIT_URL =
  import.meta.env.VITE_MAILPIT_URL || "http://localhost:54324";

function Login() {
  const authMode = getAuthMode();
  const isLocal = authMode === AUTH_MODE.LOCAL;

  const [email, setEmail] = useState("");
  const [pendingEmail, setPendingEmail] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [step, setStep] = useState("email"); // "email" | "otp" (solo se usa si isLocal)
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useOrientation();

  const handleRequestAccess = async (e) => {
    e.preventDefault();
    setLoading(true);
    setMessage("");
    setError("");

    try {
      if (isLocal) {
        const { error: otpError } = await supabase.auth.signInWithOtp({
          email,
          options: {
            shouldCreateUser: true,
          },
        });

        if (otpError) throw otpError;

        setPendingEmail(email);
        setStep("otp");
        setMessage(
          `Código OTP generado para ${email}. Abrí Mailpit para ver el código de 6 dígitos.`
        );
      } else {
        const response = await fetch("/.netlify/functions/send-magic-link", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email }),
        });

        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.error || "Error al enviar el enlace");
        }

        setMessage(`Magic link enviado a ${email}. Revisá tu correo.`);
        setEmail("");
      }
    } catch (err) {
      setError(err.message || "Error al solicitar el acceso");
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    if (!isLocal) return;

    setLoading(true);
    setMessage("");
    setError("");

    try {
      const { data, error: verifyError } = await supabase.auth.verifyOtp({
        email: pendingEmail,
        token: otpCode.trim(),
        type: "email",
      });

      if (verifyError) throw verifyError;
      if (!data?.session) {
        throw new Error("No se obtuvo sesión válida de Supabase");
      }

      localStorage.setItem("supabaseSession", JSON.stringify(data.session));
      setMessage("Sesión iniciada. Redirigiendo...");
      window.location.href = "/dashboard";
    } catch (err) {
      setError(err.message || "Código inválido o expirado");
    } finally {
      setLoading(false);
    }
  };

  const handleOpenMailpit = () => {
    window.open(MAILPIT_URL, "_blank", "noopener,noreferrer");
  };

  const handleBackToEmail = () => {
    setStep("email");
    setOtpCode("");
    setMessage("");
    setError("");
  };

  return (
    <div className="login-container">
      {isLocal && step === "otp" ? (
        <>
          <h2 className="login-title">
            Ingresá el código OTP enviado a {pendingEmail}
          </h2>

          <div className="login-actions-local">
            <button
              type="button"
              onClick={handleOpenMailpit}
              className="login-button secondary"
            >
              Abrir Mailpit ({MAILPIT_URL})
            </button>
          </div>

          <form onSubmit={handleVerifyOtp} className="login-form">
            <div>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="Código de 6 dígitos"
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value)}
                required
                disabled={loading}
                className="login-input"
              />
            </div>

            <button type="submit" disabled={loading} className="login-button">
              {loading ? "Verificando..." : "Ingresar con código"}
            </button>

            <button
              type="button"
              onClick={handleBackToEmail}
              disabled={loading}
              className="login-button secondary"
            >
              Volver / Cambiar correo
            </button>

            {message && <div className="login-message success">{message}</div>}
            {error && <div className="login-message error">{error}</div>}
          </form>
        </>
      ) : (
        <>
          <h2 className="login-title">
            Inicia Sesión con Magic Link, solo ingresa tu E-mail:
          </h2>
          <form onSubmit={handleRequestAccess} className="login-form">
            <div>
              <input
                type="email"
                placeholder="tu@email.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                disabled={loading}
                className="login-input"
              />
            </div>

            <button type="submit" disabled={loading} className="login-button">
              {loading ? "Enviando..." : "Enviar Magic Link"}
            </button>

            {message && <div className="login-message success">{message}</div>}
            {error && <div className="login-message error">{error}</div>}
          </form>
        </>
      )}
    </div>
  );
}

export default Login;
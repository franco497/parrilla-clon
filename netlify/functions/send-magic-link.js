// netlify/functions/send-magic-link.js
import { google } from "googleapis";
import nodemailer from "nodemailer";
import jwt from "jsonwebtoken";
import { createClient } from "@supabase/supabase-js";
import crypto from "crypto";

//  Cliente ADMIN con la Secret Key (salta RLS)
const supabaseAdmin = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

const CLIENT_ID = process.env.GMAIL_CLIENT_ID;
const CLIENT_SECRET = process.env.GMAIL_CLIENT_SECRET;
const REDIRECT_URI = process.env.GMAIL_REDIRECT_URI;
const REFRESH_TOKEN = process.env.GMAIL_REFRESH_TOKEN;
const FROM_EMAIL = process.env.GMAIL_FROM_EMAIL;
const SITE_URL = process.env.SITE_URL;

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error("❌ ERROR: JWT_SECRET no configurado");
  throw new Error("JWT_SECRET es requerido");
}

const RATE_LIMIT = 15;
const TIME_WINDOW = 60 * 60 * 1000; // 1 hora

//  Generar JWT
function generateJWT(email) {
  const jti = crypto.randomBytes(16).toString("hex");
  const payload = {
    email: email,
    purpose: "magic-link",
    jti: jti,
    timestamp: Date.now(),
  };
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "15m" });
}

//  Rate limiting con la DB (usa la columna `created_at`)
async function checkRateLimit(email) {
  const timeAgo = new Date(Date.now() - TIME_WINDOW);
  const { count, error } = await supabaseAdmin
    .from("magic_links")
    .select("*", { count: "exact", head: true })
    .eq("email", email)
    .gte("created_at", timeAgo.toISOString());

  if (error) {
    console.error("❌ Error checking rate limit:", error);
    return false;
  }
  return count < RATE_LIMIT;
}

//  Enviar email (igual que antes)
async function sendMagicLinkEmail(email, token) {
  try {
    const oAuth2Client = new google.auth.OAuth2(
      CLIENT_ID,
      CLIENT_SECRET,
      REDIRECT_URI,
    );
    oAuth2Client.setCredentials({ refresh_token: REFRESH_TOKEN });
    const accessToken = await oAuth2Client.getAccessToken();

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        type: "OAuth2",
        user: FROM_EMAIL,
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        refreshToken: REFRESH_TOKEN,
        accessToken: accessToken.token,
      },
      tls: { rejectUnauthorized: false },
    });

    const timestamp = Date.now();
    const magicLinkUrl = `${SITE_URL}/auth/callback?token=${token}&_t=${timestamp}`;

    // ... (el HTML y texto del email quedan igual que antes) ...
    // (No los repito acá para no hacer el mensaje eterno, pero mantené el mismo HTML que tenías)

    await transporter.sendMail({
      from: `"Franco De Vincentis - App Tareas" <${FROM_EMAIL}>`,
      to: email,
      subject: "🔐 Tu enlace para Sistema-administracion-parrilla-clon",
      text: textContent,
      html: htmlContent,
    });

    return true;
  } catch (error) {
    console.error("❌ Error enviando email:", error);
    return false;
  }
}

export const handler = async (event) => {
  if (event.httpMethod === "OPTIONS") {
    return {
      statusCode: 200,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
      },
      body: "",
    };
  }

  try {
    const { email } = JSON.parse(event.body);

    if (!email) {
      return {
        statusCode: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
        body: JSON.stringify({ error: "Email es requerido" }),
      };
    }

    //  Verificar rate limit
    const canSend = await checkRateLimit(email);
    if (!canSend) {
      return {
        statusCode: 429,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
        body: JSON.stringify({
          error: `Demasiados intentos. Espera una hora. (Límite: ${RATE_LIMIT}/hora)`,
        }),
      };
    }

    //  Generar token
    const token = generateJWT(email);

    //  Guardar el TOKEN en la DB (tu tabla usa `token`, no `token_hash`)
    const { error: dbError } = await supabaseAdmin
      .from("magic_links")
      .insert({
        email: email,
        token: token, // ← tu columna se llama `token`
        expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        is_used: false, // ← tu columna booleana
      });

    if (dbError) {
      console.error("❌ Error guardando token en DB:", dbError);
      return {
        statusCode: 500,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
        body: JSON.stringify({ error: "Error guardando el token" }),
      };
    }

    //  Enviar el email
    const emailSent = await sendMagicLinkEmail(email, token);

    if (!emailSent) {
      return {
        statusCode: 500,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
        body: JSON.stringify({ error: "Error al enviar el email" }),
      };
    }

    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
      body: JSON.stringify({ success: true, message: "Enlace enviado" }),
    };
  } catch (error) {
    console.error("❌ Error:", error);
    return {
      statusCode: 500,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
      body: JSON.stringify({ error: "Error interno del servidor" }),
    };
  }
};
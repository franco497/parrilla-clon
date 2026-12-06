// netlify/functions/verify-magic-link.js
import { createClient } from "@supabase/supabase-js";
import jwt from "jsonwebtoken";

// ✅ Cliente ADMIN
const supabaseAdmin = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY,
);

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error("❌ ERROR: JWT_SECRET no configurado");
  throw new Error("JWT_SECRET es requerido");
}

// ✅ Verificar JWT
function verifyJWT(token) {
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.purpose !== "magic-link") {
      return { valid: false, error: "Propósito inválido" };
    }
    return { valid: true, email: decoded.email, decoded, jti: decoded.jti };
  } catch (error) {
    return { valid: false, error: error.message };
  }
}

// ✅ Login con reintentos
const loginWithRetry = async (email, password, maxRetries = 5, delay = 2000) => {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const { data, error } = await supabaseAdmin.auth.signInWithPassword({
        email,
        password,
      });
      if (!error && data?.session) {
        console.log(`✅ Sesión iniciada en intento ${attempt}`);
        return { data, error: null };
      }
      if (error) {
        console.warn(`⚠️ Intento ${attempt} falló: ${error.message}`);
        if (error.message?.includes("Invalid login credentials") && attempt < maxRetries) {
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }
        return { data: null, error };
      }
    } catch (err) {
      console.warn(`⚠️ Intento ${attempt} falló:`, err);
      if (attempt < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      } else {
        return { data: null, error: err };
      }
    }
  }
  return { data: null, error: new Error("Máximo de reintentos") };
};

// ✅ Buscar token en DB con reintentos (para manejar latencia de replicación)
async function findTokenWithRetry(token, maxRetries = 3, baseDelay = 500) {
  let lastError = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    console.log(`🔍 Buscando token en DB (intento ${attempt}/${maxRetries})...`);

    const { data, error } = await supabaseAdmin
      .from("magic_links")
      .select("*")
      .eq("token", token)
      .single();

    if (!error && data) {
      console.log(`✅ Token encontrado en intento ${attempt}`);
      return { data, error: null };
    }

    lastError = error;
    console.warn(
      `⚠️ Intento ${attempt} no encontró el token: ${error?.message || "sin datos"}`,
    );

    if (attempt < maxRetries) {
      const delay = baseDelay * attempt; // 500ms, 1000ms, 1500ms
      console.log(`⏳ Esperando ${delay}ms antes del siguiente intento...`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  return { data: null, error: lastError };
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
    const { token } = JSON.parse(event.body);

    if (!token) {
      console.error("❌ Token vacío");
      return {
        statusCode: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
        body: JSON.stringify({ error: "Token es requerido" }),
      };
    }

    // ✅ 1. Verificar JWT
    const { valid, email, decoded, jti, error } = verifyJWT(token);
    if (!valid) {
      console.error("❌ JWT inválido:", error);
      return {
        statusCode: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
        body: JSON.stringify({ error: "Token inválido o expirado" }),
      };
    }

    // ✅ 2. Buscar el TOKEN en la DB (con reintentos por latencia de replicación)
    const { data: dbToken, error: dbError } = await findTokenWithRetry(token);

    if (!dbToken) {
      console.error("❌ Token no encontrado en DB después de reintentos:", dbError);
      return {
        statusCode: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
        body: JSON.stringify({ error: "Token inválido" }),
      };
    }

    // ✅ 3. Verificar que no esté usado y que no haya expirado
    if (dbToken.is_used) {
      console.error("❌ Token ya usado");
      return {
        statusCode: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
        body: JSON.stringify({ error: "Token ya utilizado" }),
      };
    }

    if (new Date(dbToken.expires_at) < new Date()) {
      console.error("❌ Token expirado");
      return {
        statusCode: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
        body: JSON.stringify({ error: "Token expirado" }),
      };
    }

    // ✅ 4. Marcar como usado (ANTES de crear la sesión, para evitar reuso)
    const { error: updateError } = await supabaseAdmin
      .from("magic_links")
      .update({ is_used: true })
      .eq("id", dbToken.id);

    if (updateError) {
      console.error("❌ Error marcando token como usado:", updateError);
      return {
        statusCode: 500,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
        body: JSON.stringify({ error: "Error interno" }),
      };
    }

    // ✅ 5. Generar contraseña temporal
    const temporaryPassword =
      "Temp_" + token.substring(0, 20) + "_" + Date.now().toString().slice(-6);

    // ✅ 6. Verificar si el usuario existe
    const { data: users, error: listError } = await supabaseAdmin.auth.admin.listUsers();
    if (listError) {
      console.error("❌ Error listando usuarios:", listError);
      return {
        statusCode: 500,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
        body: JSON.stringify({ error: "Error verificando usuario" }),
      };
    }

    const existingUser = users?.users?.find((user) => user.email === email);

    if (!existingUser) {
      const { error: signUpError } = await supabaseAdmin.auth.admin.createUser({
        email: email,
        password: temporaryPassword,
        email_confirm: true,
      });
      if (signUpError) {
        console.error("❌ Error creando usuario:", signUpError);
        return {
          statusCode: 500,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
          body: JSON.stringify({ error: "Error creando usuario" }),
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    } else {
      const { error: updateUserError } = await supabaseAdmin.auth.admin.updateUserById(
        existingUser.id,
        { password: temporaryPassword },
      );
      if (updateUserError) {
        console.error("❌ Error actualizando contraseña:", updateUserError);
        return {
          statusCode: 500,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
          body: JSON.stringify({ error: "Error actualizando contraseña" }),
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }

    // ✅ 7. Iniciar sesión
    const { data: session, error: loginError } = await loginWithRetry(
      email,
      temporaryPassword,
      5,
      2000,
    );

    if (loginError || !session?.session) {
      console.error("❌ Error iniciando sesión:", loginError);
      return {
        statusCode: 500,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
        body: JSON.stringify({ error: "Error iniciando sesión" }),
      };
    }

    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
      body: JSON.stringify({ success: true, session: session.session }),
    };
  } catch (error) {
    console.error("❌ Error en handler:", error);
    return {
      statusCode: 500,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
      body: JSON.stringify({
        error: "Error interno del servidor",
        details: error.message,
      }),
    };
  }
};
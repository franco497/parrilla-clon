// netlify/functions/verify-magic-link.js
import { createClient } from "@supabase/supabase-js";
import jwt from "jsonwebtoken";

// ✅ Cliente ADMIN (solo para DB y auth.admin, NUNCA para signInWithPassword)
const supabaseAdmin = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY,
  {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  },
);

// ✅ Cliente separado para iniciar sesión de usuario sin contaminar supabaseAdmin
const supabaseAuth = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_SECRET_KEY,
  {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  },
);

// Justo después de crear supabaseAdmin:
console.log("🔧 verify-magic-link init:", {
  supabaseUrlPrefix: process.env.SUPABASE_URL?.slice(0, 35),
  secretKeyPrefix: process.env.SUPABASE_SECRET_KEY?.slice(0, 12),
  context: process.env.CONTEXT || null,
  functionName: process.env.AWS_LAMBDA_FUNCTION_NAME || null,
});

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
const loginWithRetry = async (
  email,
  password,
  maxRetries = 5,
  delay = 2000,
) => {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const { data, error } = await supabaseAuth.auth.signInWithPassword({
        email,
        password,
      });
      if (!error && data?.session) {
        console.log(`✅ Sesión iniciada en intento ${attempt}`);
        return { data, error: null };
      }
      if (error) {
        console.warn(`⚠️ Intento ${attempt} falló: ${error.message}`);
        if (
          error.message?.includes("Invalid login credentials") &&
          attempt < maxRetries
        ) {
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

async function findTokenWithDebug(token, email, jti) {
  const normalizedEmail = email?.trim().toLowerCase();
  console.log("🔍 Buscando token exacto en magic_links:", {
    email: normalizedEmail,
    jti,
    tokenTail: token.slice(-12),
    tokenLen: token.length,
  });

  const { count: totalCount, error: countError } = await supabaseAdmin
    .from("magic_links")
    .select("*", { count: "exact", head: true });

  console.log("📊 Conteo total en magic_links:", {
    totalCount,
    countError: countError?.message || null,
  });

  const { data: exactMatch, error } = await supabaseAdmin
    .from("magic_links")
    .select("id, email, token, is_used, created_at, expires_at")
    .eq("token", token)
    .maybeSingle();

  if (error) {
    console.error("❌ Error de consulta en magic_links:", {
      code: error.code,
      message: error.message,
      details: error.details,
    });
    return { data: null, error };
  }

  if (exactMatch) {
    console.log("✅ Coincidencia exacta encontrada:", {
      id: exactMatch.id,
      is_used: exactMatch.is_used,
      created_at: exactMatch.created_at,
    });
    return { data: exactMatch, error: null };
  }

  const { data: recentRows, error: recentError } = await supabaseAdmin
    .from("magic_links")
    .select("id, email, token, is_used, created_at, expires_at")
    .eq("email", normalizedEmail)
    .order("id", { ascending: false })
    .limit(3);

  const { data: anyRecentRows, error: anyError } = await supabaseAdmin
    .from("magic_links")
    .select("id, email, is_used, created_at")
    .order("id", { ascending: false })
    .limit(3);

  console.warn("⚠️ No hubo coincidencia exacta:", {
    recentError: recentError?.message || null,
    recentForEmail: (recentRows || []).map((row) => ({
      id: row.id,
      created_at: row.created_at,
      is_used: row.is_used,
      dbLen: row.token?.length,
      dbTail: row.token?.slice(-12),
      exactEqual: row.token === token,
    })),
    anyError: anyError?.message || null,
    anyRecentRows: anyRecentRows || [],
  });

  return {
    data: null,
    error: { code: "NOT_FOUND", message: "Token no encontrado" },
  };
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
    const { data: dbToken, error: dbError } = await findTokenWithDebug(
      token,
      email,
      jti,
    );

    if (!dbToken) {
      console.error(
        "❌ Token no encontrado en DB después de reintentos:",
        dbError,
      );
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
    const { data: users, error: listError } =
      await supabaseAdmin.auth.admin.listUsers();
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
      const { error: updateUserError } =
        await supabaseAdmin.auth.admin.updateUserById(existingUser.id, {
          password: temporaryPassword,
        });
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

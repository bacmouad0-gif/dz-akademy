import { createHmac, timingSafeEqual } from "crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export interface TelegramIdentity {
  telegram_id: number;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  photo_url: string | null;
  language_code: string | null;
}

export class ConfigError extends Error {
  code = "CONFIG_REQUIRED";
}

export class AuthError extends Error {
  code = "TELEGRAM_AUTH_REQUIRED";
}

export function admin(): SupabaseClient {
  const url = process.env["SUPABASE_URL"];
  const key = process.env["SUPABASE_SERVICE_ROLE_KEY"];

  console.log("🔥 SUPABASE ADMIN CHECK", {
    hasUrl: !!url,
    hasServiceRoleKey: !!key,
  });

  if (!url || !key) {
    throw new ConfigError("Backend keys are not configured");
  }

  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

/**
 * Verifies Telegram WebApp initData server-side.
 * Never trusts identity values sent by the browser.
 */
export function verifyInitData(initData: string): TelegramIdentity {
  const token = process.env["TELEGRAM_BOT_TOKEN"];

  console.log("🔥 TELEGRAM AUTH CHECK", {
    hasBotToken: !!token,
    hasInitData: !!initData,
    initDataLength: initData.length,
  });

  if (!token) {
    throw new ConfigError("TELEGRAM_BOT_TOKEN is not configured");
  }

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");

  if (!hash) {
    throw new AuthError("Invalid Telegram session");
  }

  params.delete("hash");

  const dataCheckString = [...params.entries()]
    .map(([key, value]) => `${key}=${value}`)
    .sort()
    .join("\n");

  const secret = createHmac("sha256", "WebAppData")
    .update(token)
    .digest();

  const computed = createHmac("sha256", secret)
    .update(dataCheckString)
    .digest("hex");

  const expectedHash = Buffer.from(computed, "hex");
  const receivedHash = Buffer.from(hash, "hex");

  if (
    expectedHash.length !== receivedHash.length ||
    !timingSafeEqual(expectedHash, receivedHash)
  ) {
    throw new AuthError("Invalid Telegram signature");
  }

  const authDate = Number(params.get("auth_date") ?? 0);

  if (!authDate || Date.now() / 1000 - authDate > 86400) {
    throw new AuthError("Telegram session expired");
  }

  const rawUser = params.get("user");

  if (!rawUser) {
    throw new AuthError("Telegram user missing");
  }

  let user: {
    id: number;
    username?: string;
    first_name?: string;
    last_name?: string;
    photo_url?: string;
    language_code?: string;
  };

  try {
    user = JSON.parse(rawUser);
  } catch {
    throw new AuthError("Invalid Telegram user data");
  }

  if (!user?.id) {
    throw new AuthError("Telegram user missing");
  }

  console.log("✅ TELEGRAM USER VERIFIED", {
    telegramId: user.id,
    username: user.username ?? null,
  });

  return {
    telegram_id: user.id,
    username: user.username ?? null,
    first_name: user.first_name ?? null,
    last_name: user.last_name ?? null,
    photo_url: user.photo_url ?? null,
    language_code: user.language_code ?? null,
  };
}

/**
 * Verifies the Telegram session and upserts the real Telegram user.
 */
export async function requireUser(initData: string) {
  console.log("🔥 REQUIRE USER CALLED");

  const identity = verifyInitData(initData);

  console.log("🔥 TELEGRAM IDENTITY READY", {
    telegramId: identity.telegram_id,
  });

  const db = admin();

  console.log("🔥 CONNECTING TO SUPABASE USERS");

  const { data, error } = await db
    .from("users")
    .upsert(
      {
        ...identity,
        last_seen_at: new Date().toISOString(),
      },
      {
        onConflict: "telegram_id",
      },
    )
    .select("*")
    .single();

  if (error) {
    console.error("❌ SUPABASE USERS ERROR", {
      message: error.message,
      code: error.code,
      details: error.details,
      hint: error.hint,
    });

    throw new Error(error.message);
  }

  console.log("✅ SUPABASE USER READY", {
    userId: data.id,
    telegramId: data.telegram_id,
  });

  return {
    db,
    user: data as Record<string, unknown> & {
      id: string;
      telegram_id: number;
    },
  };
}

export function toClientError(e: unknown) {
  const code =
    e instanceof ConfigError
      ? "CONFIG_REQUIRED"
      : e instanceof AuthError
        ? "TELEGRAM_AUTH_REQUIRED"
        : "ERROR";

  return {
    code,
    message: e instanceof Error ? e.message : "Unexpected error",
  };
}

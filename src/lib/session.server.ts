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

/**
 * Creates a Supabase admin client using the server-only service role key.
 */
export function admin(): SupabaseClient {
  const url = process.env["SUPABASE_URL"];
  const key = process.env["SUPABASE_SERVICE_ROLE_KEY"];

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
 */
export function verifyInitData(initData: string): TelegramIdentity {
  const token = process.env["TELEGRAM_BOT_TOKEN"];

  console.log("🔥 BACKEND ENV TEST", {
    telegram: !!process.env["TELEGRAM_BOT_TOKEN"],
    supabaseUrl: !!process.env["SUPABASE_URL"],
    supabaseServiceKey: !!process.env["SUPABASE_SERVICE_ROLE_KEY"],
  });

  if (!token) {
    throw new ConfigError("TELEGRAM_BOT_TOKEN is not configured");
  }

  if (!initData || !initData.trim()) {
    throw new AuthError("Telegram initData is missing");
  }

  const params = new URLSearchParams(initData);

  const hash = params.get("hash");

  if (!hash) {
    throw new AuthError("Invalid Telegram session");
  }

  params.delete("hash");

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secret = createHmac("sha256", "WebAppData")
    .update(token)
    .digest();

  const computed = createHmac("sha256", secret)
    .update(dataCheckString)
    .digest("hex");

  const receivedHash = Buffer.from(hash, "hex");
  const calculatedHash = Buffer.from(computed, "hex");

  if (
    receivedHash.length !== calculatedHash.length ||
    !timingSafeEqual(receivedHash, calculatedHash)
  ) {
    throw new AuthError("Invalid Telegram signature");
  }

  const authDate = Number(params.get("auth_date") ?? 0);

  if (!authDate) {
    throw new AuthError("Telegram auth date missing");
  }

  if (Date.now() / 1000 - authDate > 86400) {
    throw new AuthError("Telegram session expired");
  }

  const rawUser = params.get("user");

  if (!rawUser) {
    throw new AuthError("Telegram user missing");
  }

  let telegramUser: {
    id: number;
    username?: string;
    first_name?: string;
    last_name?: string;
    photo_url?: string;
    language_code?: string;
  };

  try {
    telegramUser = JSON.parse(rawUser);
  } catch {
    throw new AuthError("Invalid Telegram user data");
  }

  if (!telegramUser?.id) {
    throw new AuthError("Telegram user missing");
  }

  return {
    telegram_id: telegramUser.id,
    username: telegramUser.username ?? null,
    first_name: telegramUser.first_name ?? null,
    last_name: telegramUser.last_name ?? null,
    photo_url: telegramUser.photo_url ?? null,
    language_code: telegramUser.language_code ?? null,
  };
}

/**
 * Verifies Telegram session and creates/updates the real Telegram user.
 */
export async function requireUser(initData: string) {
  console.log("🔵 STEP 1: Starting Telegram verification");

  const identity = verifyInitData(initData);

  console.log("🟢 STEP 2: Telegram verified", {
    telegram_id: identity.telegram_id,
  });

  const db = admin();

  console.log("🟢 STEP 3: Supabase client created");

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
    console.error("🔴 STEP 4: Supabase ERROR", {
      message: error.message,
      code: error.code,
      details: error.details,
      hint: error.hint,
    });

    throw new Error(`Supabase users error: ${error.message}`);
  }

  console.log("🟢 STEP 5: User created/updated", {
    id: data.id,
    telegram_id: data.telegram_id,
  });

  return {
    db,
    user: data as Record<string, unknown> & {
      id: string;
      telegram_id: number;
    },
  };
}

/**
 * Converts server errors into safe client responses.
 */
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

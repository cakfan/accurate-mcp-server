// OAuth flow otomatis untuk Accurate Online (authorization code grant).
// Alur: buka URL authorize di browser -> user login & setuju -> browser
// di-redirect ke callback lokal -> server menukar code jadi access token +
// refresh token -> token disimpan di file kredensial per user.
// Referensi: https://accurate.id/api-integration/oauth/

import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { TokenProvider } from "./accurate-client.ts";

const ACCOUNT_BASE = "https://account.accurate.id";

export interface OAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scope: string;
  credentialsPath: string;
}

export interface Credentials {
  accessToken: string;
  refreshToken?: string;
  scope?: string;
  savedAt: string;
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  scope?: string;
  expires_in?: number;
  token_type?: string;
  [key: string]: unknown;
}

/**
 * Baca konfigurasi OAuth dari environment variable. Mengembalikan null kalau
 * Client ID/Secret belum diset (mode token statis di .env tetap dipakai).
 */
export function loadOAuthConfig(env: Record<string, string | undefined> = process.env): OAuthConfig | null {
  const clientId = env.ACCURATE_CLIENT_ID?.trim();
  const clientSecret = env.ACCURATE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;

  return {
    clientId,
    clientSecret,
    redirectUri:
      env.ACCURATE_REDIRECT_URI?.trim() || "http://localhost:8000/callback",
    scope:
      env.ACCURATE_SCOPE?.trim() ||
      "item_view sales_invoice_view purchase_invoice_view",
    credentialsPath:
      env.ACCURATE_CREDENTIALS_PATH?.trim() ||
      join(homedir(), ".accurate-mcp", "credentials.json"),
  };
}

/** Baca kredensial tersimpan. Mengembalikan null kalau file tidak ada/rusak. */
export function readCredentials(path: string): Credentials | null {
  try {
    if (!existsSync(path)) return null;
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      typeof (parsed as Record<string, unknown>).accessToken === "string"
    ) {
      return parsed as Credentials;
    }
    return null;
  } catch {
    return null;
  }
}

/** Simpan kredensial dengan permission ketat (0o600) supaya tidak kebaca user lain. */
export function saveCredentials(path: string, credentials: Credentials): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(credentials, null, 2) + "\n", {
    mode: 0o600,
  });
  try {
    chmodSync(path, 0o600);
  } catch {
    // chmod tidak tersedia di semua platform (mis. Windows) — abaikan.
  }
}

export function buildAuthorizeUrl(config: OAuthConfig, state: string): string {
  const qs = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: config.scope,
    state,
  });
  return `${ACCOUNT_BASE}/oauth/authorize?${qs.toString()}`;
}

/** Pemicu proses (mis. buka browser); bisa di-mock di test. */
export type ProcessSpawn = (
  args: string[],
) => Promise<{ exited: Promise<number> }>;

async function spawnProcess(args: string[]): Promise<{ exited: Promise<number> }> {
  const proc = Bun.spawn(args, { stdout: "ignore", stderr: "ignore" });
  return { exited: proc.exited };
}

/**
 * Buka browser default ke URL yang diberikan, sesuai platform.
 * Di Windows pakai PowerShell `Start-Process`: `cmd /c start` memotong URL di
 * karakter `&` sehingga parameter query authorize hilang (bug nyata).
 */
export async function openBrowser(
  url: string,
  spawn: ProcessSpawn = spawnProcess,
): Promise<void> {
  if (process.platform === "win32") {
    await spawn([
      "powershell",
      "-NoProfile",
      "-Command",
      `Start-Process '${url}'`,
    ]);
  } else if (process.platform === "darwin") {
    await spawn(["open", url]);
  } else {
    await spawn(["xdg-open", url]);
  }
}

/**
 * Jalankan server HTTP kecil di redirectUri yang menunggu callback dari
 * Accurate, lalu kembalikan kode otorisasi. State dicocokkan untuk mencegah
 * callback palsu (CSRF).
 */
export async function waitForCallback(
  port: number,
  expectedState: string,
  timeoutMs = 120_000,
  pathname = "/callback",
): Promise<string> {
  let resolveCode: (code: string) => void;
  let reject: (err: Error) => void;
  const codePromise = new Promise<string>((res, rej) => {
    resolveCode = res;
    reject = rej;
  });

  const server = Bun.serve({
    port,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname !== pathname) {
        return new Response("Not found", { status: 404 });
      }
      const error = url.searchParams.get("error");
      if (error) {
        reject(new Error(`Login OAuth ditolak oleh Accurate (${error}).`));
        return new Response("Login gagal: ditolak oleh Accurate.", {
          status: 400,
        });
      }
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      if (!code || state !== expectedState) {
        return new Response("Callback tidak valid (state tidak cocok).", {
          status: 400,
        });
      }
      resolveCode(code);
      return new Response("Login berhasil! Kamu bisa menutup tab ini.");
    },
  });

  const timer = setTimeout(() => {
    reject(
      new Error("Tunggu callback OAuth habis (timeout). Coba jalankan login lagi."),
    );
  }, timeoutMs);

  try {
    return await codePromise;
  } finally {
    clearTimeout(timer);
    // Hentikan server beberapa saat setelah respons callback sempat terkirim
    // ke browser — kalau dihentikan langsung, koneksi terputus sebelum
    // browser menerima "Login berhasil".
    setTimeout(() => server.stop(true), 200);
  }
}

/** HTTP POST ke endpoint token Accurate (dipakai untuk exchange & refresh). */
export async function postToken(
  config: OAuthConfig,
  form: Record<string, string>,
): Promise<TokenResponse> {
  const res = await fetch(`${ACCOUNT_BASE}/oauth/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${btoa(`${config.clientId}:${config.clientSecret}`)}`,
    },
    body: new URLSearchParams(form),
  });

  const text = await res.text();
  let json: unknown = {};
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      // Respons bukan JSON — ditangani di bawah.
    }
  }

  if (!res.ok) {
    const detail =
      json !== null && typeof json === "object"
        ? JSON.stringify(json)
        : `HTTP ${res.status}`;
    throw new Error(`Gagal dapat token dari Accurate: ${detail}`);
  }
  if (
    json === null ||
    typeof json !== "object" ||
    typeof (json as Record<string, unknown>).access_token !== "string"
  ) {
    throw new Error(`Respons token tidak valid: ${JSON.stringify(json)}`);
  }
  return json as unknown as TokenResponse;
}

export function exchangeCode(
  config: OAuthConfig,
  code: string,
): Promise<TokenResponse> {
  return postToken(config, {
    code,
    grant_type: "authorization_code",
    redirect_uri: config.redirectUri,
  });
}

export function refreshAccessToken(
  config: OAuthConfig,
  refreshToken: string,
): Promise<TokenResponse> {
  return postToken(config, {
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
}

/**
 * Jalankan seluruh alur login interaktif: buka browser, tunggu callback,
 * tukar code jadi token, lalu simpan kredensial.
 */
export async function startLoginFlow(config: OAuthConfig): Promise<Credentials> {
  const state = crypto.randomUUID();
  const authUrl = buildAuthorizeUrl(config, state);
  console.log("Membuka browser untuk login ke Accurate Online...");
  try {
    await openBrowser(authUrl);
  } catch {
    // Browser gagal dibuka otomatis — user masih bisa buka manual.
  }
  console.log(
    `Kalau browser tidak terbuka, buka manual: ${authUrl}`,
  );
  console.log("Login & izinkan akses di browser, lalu tunggu...");

  const redirect = new URL(config.redirectUri);
  const code = await waitForCallback(
    Number(redirect.port) || 8000,
    state,
    undefined,
    redirect.pathname,
  );

  console.log("Code diterima, menukar jadi token...");
  const token = await exchangeCode(config, code);

  const credentials: Credentials = {
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    scope: token.scope ?? config.scope,
    savedAt: new Date().toISOString(),
  };
  saveCredentials(config.credentialsPath, credentials);
  return credentials;
}

/**
 * TokenProvider berbasis OAuth untuk AccurateClient. Access token diambil dari
 * kredensial tersimpan; kalau 401 (token kedaluwarsa), refresh token dipakai
 * untuk mendapat access token baru, lalu kredensial disimpan ulang.
 */
export class OAuthTokenProvider implements TokenProvider {
  private credentials: Credentials;

  constructor(
    private readonly config: OAuthConfig,
    credentials?: Credentials,
  ) {
    const stored = credentials ?? readCredentials(config.credentialsPath);
    if (!stored) {
      throw new Error(
        "Kredensial OAuth belum ada. Jalankan `bun run login` dulu.",
      );
    }
    this.credentials = stored;
  }

  getAccessToken(): string {
    return this.credentials.accessToken;
  }

  async tryRefresh(): Promise<string | null> {
    if (!this.credentials.refreshToken) return null;
    try {
      const token = await refreshAccessToken(
        this.config,
        this.credentials.refreshToken,
      );
      this.credentials = {
        accessToken: token.access_token,
        refreshToken: token.refresh_token ?? this.credentials.refreshToken,
        scope: token.scope ?? this.credentials.scope,
        savedAt: new Date().toISOString(),
      };
      saveCredentials(this.config.credentialsPath, this.credentials);
      return this.credentials.accessToken;
    } catch (err) {
      console.error(
        "[accurate-mcp] Gagal refresh token OAuth:",
        err instanceof Error ? err.message : err,
      );
      return null;
    }
  }
}

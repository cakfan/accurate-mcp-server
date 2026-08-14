// Unit test untuk modul OAuth (src/oauth.ts).
// Token endpoint di-mock; kredensial disimpan ke direktori temp.
// waitForCallback diuji dengan server callback beneran di port acak.

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import {
  buildAuthorizeUrl,
  exchangeCode,
  loadOAuthConfig,
  openBrowser,
  OAuthTokenProvider,
  readCredentials,
  refreshAccessToken,
  saveCredentials,
  waitForCallback,
  type OAuthConfig,
} from "./oauth.ts";

const TOKEN_URL = "https://account.accurate.id/oauth/token";

function makeConfig(overrides?: Partial<OAuthConfig>): OAuthConfig {
  return {
    clientId: "cid",
    clientSecret: "secret",
    redirectUri: "http://localhost:8000/callback",
    scope: "item_view sales_invoice_view purchase_invoice_view",
    credentialsPath: join(tmpdir(), "accurate-mcp-oauth-test-credentials.json"),
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

let originalFetch: typeof fetch;
beforeEach(() => {
  originalFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("loadOAuthConfig", () => {
  test("mengembalikan null kalau Client ID/Secret belum diset", () => {
    expect(loadOAuthConfig({})).toBeNull();
    expect(loadOAuthConfig({ ACCURATE_CLIENT_ID: "cid" })).toBeNull();
  });

  test("memakai default redirectUri/scope/credentialsPath", () => {
    const config = loadOAuthConfig({
      ACCURATE_CLIENT_ID: "cid",
      ACCURATE_CLIENT_SECRET: "sec",
    });
    expect(config?.clientId).toBe("cid");
    expect(config?.redirectUri).toBe("http://localhost:8000/callback");
    expect(config?.scope).toBe("item_view sales_invoice_view purchase_invoice_view");
    expect(config?.credentialsPath).toBe(
      join(homedir(), ".accurate-mcp", "credentials.json"),
    );
  });

  test("bisa di-override lewat env", () => {
    const config = loadOAuthConfig({
      ACCURATE_CLIENT_ID: "cid",
      ACCURATE_CLIENT_SECRET: "sec",
      ACCURATE_REDIRECT_URI: "http://localhost:9999/cb",
      ACCURATE_SCOPE: "item_view item_save",
      ACCURATE_CREDENTIALS_PATH: "C:/tmp/creds.json",
    });
    expect(config?.redirectUri).toBe("http://localhost:9999/cb");
    expect(config?.scope).toBe("item_view item_save");
    expect(config?.credentialsPath).toBe("C:/tmp/creds.json");
  });
});

describe("save/read credentials", () => {
  test("roundtrip ke file temp", () => {
    const dir = mkdtempSync(join(tmpdir(), "accurate-mcp-oauth-"));
    const path = join(dir, "credentials.json");
    saveCredentials(path, {
      accessToken: "tok-1",
      refreshToken: "rt-1",
      scope: "item_view",
      savedAt: "2026-01-01T00:00:00Z",
    });
    expect(readCredentials(path)).toEqual({
      accessToken: "tok-1",
      refreshToken: "rt-1",
      scope: "item_view",
      savedAt: "2026-01-01T00:00:00Z",
    });
  });

  test("file tidak ada / rusak -> null", () => {
    const dir = mkdtempSync(join(tmpdir(), "accurate-mcp-oauth-"));
    expect(readCredentials(join(dir, "missing.json"))).toBeNull();
    const path = join(dir, "broken.json");
    saveCredentials(path, { accessToken: "x", savedAt: "" });
    // Timpa dengan JSON rusak.
    writeFileSync(path, "{not json");
    expect(readCredentials(path)).toBeNull();
  });
});

describe("buildAuthorizeUrl", () => {
  test("berisi parameter OAuth yang benar", () => {
    const url = new URL(buildAuthorizeUrl(makeConfig(), "state-1"));
    expect(url.origin).toBe("https://account.accurate.id");
    expect(url.pathname).toBe("/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("cid");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://localhost:8000/callback",
    );
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe(
      "item_view sales_invoice_view purchase_invoice_view",
    );
    expect(url.searchParams.get("state")).toBe("state-1");
  });
});

describe("openBrowser", () => {
  test("win32: pakai powershell Start-Process, URL utuh meski ada '&'", async () => {
    const url =
      "http://localhost:9999/cb?client_id=cid&redirect_uri=http%3A%2F%2Flocalhost%3A8000%2Fcallback&response_type=code";
    let captured: string[] = [];
    await openBrowser(url, async (args) => {
      captured = args;
      return { exited: Promise.resolve(0) };
    });
    const cmd = captured.join(" ");
    // jangan kembali ke `cmd /c start` yang memotong URL di '&'
    expect(cmd).toContain("powershell");
    expect(cmd).toContain("Start-Process");
    expect(cmd).toContain(url);
  });
});

describe("token endpoint", () => {
  test("exchangeCode: POST + Basic auth + body form yang benar", async () => {
    let captured: { url: string; init?: RequestInit } | undefined;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      captured = { url: String(url), init };
      return jsonResponse(200, {
        access_token: "at-1",
        refresh_token: "rt-1",
        scope: "item_view",
        token_type: "bearer",
      });
    }) as unknown as typeof fetch;

    const token = await exchangeCode(makeConfig(), "code-123");

    expect(captured?.url).toBe(TOKEN_URL);
    expect(captured?.init?.method).toBe("POST");
    expect(captured?.init?.headers).toEqual({
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${btoa("cid:secret")}`,
    });
    expect(String(captured?.init?.body)).toBe(
      "code=code-123&grant_type=authorization_code" +
        "&redirect_uri=http%3A%2F%2Flocalhost%3A8000%2Fcallback",
    );
    expect(token.access_token).toBe("at-1");
  });

  test("refreshAccessToken: grant_type refresh_token", async () => {
    let captured: { init?: RequestInit } | undefined;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      captured = { init };
      return jsonResponse(200, { access_token: "at-2", refresh_token: "rt-2" });
    }) as unknown as typeof fetch;

    const token = await refreshAccessToken(makeConfig(), "rt-old");

    expect(String(captured?.init?.body)).toBe(
      "refresh_token=rt-old&grant_type=refresh_token",
    );
    expect(token.access_token).toBe("at-2");
  });

  test("HTTP error -> throw dengan detail", async () => {
    globalThis.fetch = (async () =>
      jsonResponse(400, { error: "invalid_grant" })) as unknown as typeof fetch;
    await expect(refreshAccessToken(makeConfig(), "rt-x")).rejects.toThrow(
      /Gagal dapat token dari Accurate/,
    );
  });

  test("respons tanpa access_token -> throw", async () => {
    globalThis.fetch = (async () =>
      jsonResponse(200, { foo: "bar" })) as unknown as typeof fetch;
    await expect(exchangeCode(makeConfig(), "code-x")).rejects.toThrow(
      /Respons token tidak valid/,
    );
  });
});

describe("OAuthTokenProvider", () => {
  test("getAccessToken & tryRefresh sukses memperbarui kredensial", async () => {
    const dir = mkdtempSync(join(tmpdir(), "accurate-mcp-oauth-"));
    const credPath = join(dir, "credentials.json");
    const config = makeConfig({ credentialsPath: credPath });
    saveCredentials(credPath, {
      accessToken: "old-token",
      refreshToken: "rt-1",
      savedAt: new Date().toISOString(),
    });

    globalThis.fetch = (async () =>
      jsonResponse(200, {
        access_token: "new-token",
        refresh_token: "rt-2",
        scope: "item_view sales_invoice_view",
      })) as unknown as typeof fetch;

    const provider = new OAuthTokenProvider(config);
    expect(provider.getAccessToken()).toBe("old-token");

    const next = await provider.tryRefresh();
    expect(next).toBe("new-token");
    expect(provider.getAccessToken()).toBe("new-token");

    const saved = readCredentials(credPath);
    expect(saved?.accessToken).toBe("new-token");
    expect(saved?.refreshToken).toBe("rt-2");
  });

  test("tryRefresh tanpa refreshToken -> null", async () => {
    const provider = new OAuthTokenProvider(
      makeConfig(),
      { accessToken: "a", savedAt: new Date().toISOString() },
    );
    expect(await provider.tryRefresh()).toBeNull();
  });

  test("konstruktor tanpa kredensial tersimpan -> minta bun run login", () => {
    const dir = mkdtempSync(join(tmpdir(), "accurate-mcp-oauth-"));
    const config = makeConfig({ credentialsPath: join(dir, "missing.json") });
    expect(() => new OAuthTokenProvider(config)).toThrow(/bun run login/);
  });
});

describe("waitForCallback", () => {
  function randomPort(): number {
    return 30000 + Math.floor(Math.random() * 20000);
  }

  // Bungkus promise jadi { value, error } dengan handler yang dipasang
  // seketika, supaya tidak ada race unhandled-rejection dan lebih stabil
  // daripada expect(...).rejects yang perlu pola await tertentu.
  async function settle<T>(p: Promise<T>): Promise<{ value?: T; error?: unknown }> {
    try {
      return { value: await p };
    } catch (err) {
      return { error: err };
    }
  }

  test("callback valid -> mengembalikan code", async () => {
    const port = randomPort();
    const pending = settle(waitForCallback(port, "state-ok", 5000));
    const res = await fetch(
      `http://localhost:${port}/callback?code=the-code&state=state-ok`,
    );
    expect(res.status).toBe(200);
    const result = await pending;
    expect(result.error).toBeUndefined();
    expect(result.value).toBe("the-code");
  });

  test("callback dengan error -> ditolak", async () => {
    const port = randomPort();
    const pending = settle(waitForCallback(port, "state-x", 5000));
    const res = await fetch(
      `http://localhost:${port}/callback?error=access_denied`,
    );
    expect(res.status).toBe(400);
    const result = await pending;
    expect(result.value).toBeUndefined();
    expect(String(result.error)).toMatch(/ditolak oleh Accurate/);
  });

  test("state tidak cocok -> timeout", async () => {
    const port = randomPort();
    const pending = settle(waitForCallback(port, "state-nyata", 150));
    await fetch(`http://localhost:${port}/callback?code=x&state=state-lain`);
    const result = await pending;
    expect(result.value).toBeUndefined();
    expect(String(result.error)).toMatch(/timeout/);
  });
});

// Unit test untuk AccurateClient — memakai test runner bawaan Bun (bun:test).
// Semua request HTTP di-mock, jadi tidak butuh token/database asli.

import {
  describe,
  test,
  expect,
  mock,
  beforeEach,
  afterEach,
} from "bun:test";
import { AccurateClient, apiErrorText } from "./accurate-client.ts";

const TOKEN = "test-token";
const DB = { id: 123, alias: "Toko Uji", admin: true, expired: false };
const SESSION = "session-abc";
const HOST = "https://public.accurate.id";

// Pulihkan fetch asli setelah tiap test supaya mock tidak bocor ke file test
// lain (bun test menjalankan beberapa file dalam satu proses).
let originalFetch: typeof fetch;
beforeEach(() => {
  originalFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

/** Pasang mock fetch global yang merekam semua panggilan. */
function installFetchMock(handler: Handler) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fn = mock((url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, init });
    return handler(u, init);
  });
  globalThis.fetch = fn as unknown as typeof fetch;
  return {
    calls,
    apiCalls: () => calls.filter((c) => !c.url.includes("db-list.do") && !c.url.includes("open-db.do")),
    openDbCalls: () => calls.filter((c) => c.url.includes("open-db.do")),
  };
}

describe("constructor", () => {
  test("melempar error kalau token kosong", () => {
    expect(() => new AccurateClient("")).toThrow(
      "ACCURATE_ACCESS_TOKEN belum diset",
    );
  });
});

describe("listDatabases", () => {
  test("berhasil mengembalikan daftar database", async () => {
    const { calls } = installFetchMock(() =>
      jsonResponse(200, { s: true, d: [DB] }),
    );
    const dbs = await new AccurateClient(TOKEN).listDatabases();
    expect(dbs).toEqual([DB]);
    expect(calls[0]!.url).toContain("/api/db-list.do");
    expect(calls[0]!.init?.headers).toEqual({
      Authorization: `Bearer ${TOKEN}`,
    });
  });

  test("401 invalid_token -> pesan ramah", async () => {
    installFetchMock(() =>
      jsonResponse(401, { error: "invalid_token", error_description: "x" }),
    );
    await expect(new AccurateClient(TOKEN).listDatabases()).rejects.toThrow(
      "Token tidak valid atau sudah kedaluwarsa",
    );
  });

  test("s:false -> error generik", async () => {
    installFetchMock(() => jsonResponse(200, { s: false, d: ["gagal"] }));
    await expect(new AccurateClient(TOKEN).listDatabases()).rejects.toThrow(
      /Gagal ambil daftar database/,
    );
  });
});

describe("call — alur sukses", () => {
  test("GET: URL dan header session benar", async () => {
    const { calls, apiCalls } = installFetchMock((url) => {
      if (url.includes("db-list.do")) return jsonResponse(200, { s: true, d: [DB] });
      if (url.includes("open-db.do"))
        return jsonResponse(200, { s: true, d: [], session: SESSION, host: HOST });
      return jsonResponse(200, { s: true, d: [{ id: 1, name: "Kaos" }] });
    });

    const res = await new AccurateClient(TOKEN).call("item/list.do", "GET", {
      "sp.page": "1",
    });

    expect(res.s).toBe(true);
    const api = apiCalls()[0]!;
    expect(api.url).toContain(`${HOST}/accurate/api/item/list.do`);
    expect(api.url).toContain("sp.page=1");
    expect(api.init?.headers).toEqual({
      Authorization: `Bearer ${TOKEN}`,
      "X-Session-ID": SESSION,
    });
    expect(calls.length).toBe(3); // db-list, open-db, api
  });

  test("POST: body form-urlencoded dan Content-Type", async () => {
    let apiInit: RequestInit | undefined;
    installFetchMock((url, init) => {
      if (url.includes("db-list.do")) return jsonResponse(200, { s: true, d: [DB] });
      if (url.includes("open-db.do"))
        return jsonResponse(200, { s: true, d: [], session: SESSION, host: HOST });
      apiInit = init;
      return jsonResponse(200, { s: true, d: [] });
    });

    await new AccurateClient(TOKEN).call("item/save.do", "POST", { name: "Kaos" });

    expect(apiInit?.method).toBe("POST");
    expect(apiInit?.body).toBeInstanceOf(URLSearchParams);
    expect(apiInit?.headers).toEqual({
      Authorization: `Bearer ${TOKEN}`,
      "X-Session-ID": SESSION,
      "Content-Type": "application/x-www-form-urlencoded",
    });
  });
});

describe("call — skenario error", () => {
  test("token invalid di endpoint -> pesan ramah, tanpa retry", async () => {
    let apiCalls = 0;
    installFetchMock((url) => {
      if (url.includes("db-list.do")) return jsonResponse(200, { s: true, d: [DB] });
      if (url.includes("open-db.do"))
        return jsonResponse(200, { s: true, d: [], session: SESSION, host: HOST });
      apiCalls++;
      return jsonResponse(401, { error: "invalid_token" });
    });

    await expect(new AccurateClient(TOKEN).call("item/list.do", "GET")).rejects.toThrow(
      "Token tidak valid atau sudah kedaluwarsa",
    );
    expect(apiCalls).toBe(1);
  });

  test("session basi (401 s:false) -> buka ulang db dan retry sekali", async () => {
    let apiCalls = 0;
    installFetchMock((url) => {
      if (url.includes("db-list.do")) return jsonResponse(200, { s: true, d: [DB] });
      if (url.includes("open-db.do"))
        return jsonResponse(200, { s: true, d: [], session: SESSION, host: HOST });
      apiCalls++;
      return apiCalls === 1
        ? jsonResponse(401, { s: false, d: ["Session tidak valid"] })
        : jsonResponse(200, { s: true, d: [{ id: 1 }] });
    });

    const res = await new AccurateClient(TOKEN).call("item/list.do", "GET");
    expect(res.s).toBe(true);
    expect(apiCalls).toBe(2);
  });

  test("database kosong -> pesan jelas", async () => {
    installFetchMock(() => jsonResponse(200, { s: true, d: [] }));
    await expect(new AccurateClient(TOKEN).call("item/list.do", "GET")).rejects.toThrow(
      "Token ini tidak punya akses ke database manapun.",
    );
  });

  test("ACCURATE_DB_ID tidak ditemukan -> tampilkan pilihan", async () => {
    installFetchMock(() => jsonResponse(200, { s: true, d: [DB] }));
    await expect(
      new AccurateClient(TOKEN, "999").call("item/list.do", "GET"),
    ).rejects.toThrow(/ACCURATE_DB_ID=999 tidak ditemukan/);
  });

  test("open-db 'Data Usaha tidak tepat' -> pesan ramah", async () => {
    installFetchMock((url) => {
      if (url.includes("db-list.do")) return jsonResponse(200, { s: true, d: [DB] });
      return jsonResponse(200, { s: false, d: ["Data Usaha tidak tepat"] });
    });
    await expect(new AccurateClient(TOKEN).call("item/list.do", "GET")).rejects.toThrow(
      /Database\/perusahaan tidak ditemukan/,
    );
  });

  test("response non-JSON (XML scope 403) -> pesan ramah, bukan 'Failed to parse JSON'", async () => {
    installFetchMock((url) => {
      if (url.includes("db-list.do")) return jsonResponse(200, { s: true, d: [DB] });
      if (url.includes("open-db.do"))
        return jsonResponse(200, { s: true, d: [], session: SESSION, host: HOST });
      return new Response(
        "<InsufficientScopeException><error>insufficient_scope</error><scope>customer_view</scope></InsufficientScopeException>",
        { status: 403, headers: { "content-type": "application/xml" } },
      );
    });

    await expect(
      new AccurateClient(TOKEN).call("customer/list.do", "GET"),
    ).rejects.toThrow(/tidak punya izin \(scope\)/);
  });

  test("error 401 {s:false} menetap -> retry sekali lalu error, tidak loop", async () => {
    let apiCalls = 0;
    installFetchMock((url) => {
      if (url.includes("db-list.do")) return jsonResponse(200, { s: true, d: [DB] });
      if (url.includes("open-db.do"))
        return jsonResponse(200, { s: true, d: [], session: SESSION, host: HOST });
      apiCalls++;
      return jsonResponse(401, { s: false, d: ["Session tidak valid"] });
    });

    await expect(
      new AccurateClient(TOKEN).call("item/list.do", "GET"),
    ).rejects.toThrow(/HTTP 401/);
    expect(apiCalls).toBe(2);
  });

  test("error bisnis HTTP 200 {s:false} -> dikembalikan, tool yang menanganinya", async () => {
    installFetchMock((url) => {
      if (url.includes("db-list.do")) return jsonResponse(200, { s: true, d: [DB] });
      if (url.includes("open-db.do"))
        return jsonResponse(200, { s: true, d: [], session: SESSION, host: HOST });
      return jsonResponse(200, { s: false, d: ["Barang & Jasa tidak tepat"] });
    });

    const res = await new AccurateClient(TOKEN).call("item/detail.do", "GET", {
      id: "999",
    });
    expect(res.s).toBe(false);
    expect(apiErrorText(res.d)).toContain("tidak ditemukan");
  });
});

describe("caching & deduplikasi openDb", () => {
  test("call paralel hanya memicu satu open-db", async () => {
    const { openDbCalls } = installFetchMock((url) => {
      if (url.includes("db-list.do")) return jsonResponse(200, { s: true, d: [DB] });
      if (url.includes("open-db.do"))
        return jsonResponse(200, { s: true, d: [], session: SESSION, host: HOST });
      return jsonResponse(200, { s: true, d: [] });
    });

    const client = new AccurateClient(TOKEN);
    const [a, b] = await Promise.all([
      client.call("item/list.do", "GET"),
      client.call("sales-invoice/list.do", "GET"),
    ]);
    expect(a.s).toBe(true);
    expect(b.s).toBe(true);
    expect(openDbCalls().length).toBe(1);
  });

  test("session di-cache: call kedua tidak membuka db lagi", async () => {
    const { openDbCalls } = installFetchMock((url) => {
      if (url.includes("db-list.do")) return jsonResponse(200, { s: true, d: [DB] });
      if (url.includes("open-db.do"))
        return jsonResponse(200, { s: true, d: [], session: SESSION, host: HOST });
      return jsonResponse(200, { s: true, d: [] });
    });

    const client = new AccurateClient(TOKEN);
    await client.call("item/list.do", "GET");
    await client.call("item/list.do", "GET");
    expect(openDbCalls().length).toBe(1);
  });
});

describe("TokenProvider (mode OAuth)", () => {
  test("constructor menerima TokenProvider, token diambil dari provider", async () => {
    const { apiCalls } = installFetchMock((url) => {
      if (url.includes("db-list.do")) return jsonResponse(200, { s: true, d: [DB] });
      if (url.includes("open-db.do"))
        return jsonResponse(200, { s: true, d: [], session: SESSION, host: HOST });
      return jsonResponse(200, { s: true, d: [{ id: 1 }] });
    });

    const provider = {
      getAccessToken: () => "oauth-token",
      tryRefresh: async () => null,
    };
    const client = new AccurateClient(provider);
    await client.call("item/list.do", "GET");

    expect(apiCalls()[0]?.init?.headers).toEqual({
      Authorization: "Bearer oauth-token",
      "X-Session-ID": SESSION,
    });
  });

  test("token expired -> tryRefresh dipanggil sekali lalu retry sukses", async () => {
    let apiCalls = 0;
    let refreshCalls = 0;
    installFetchMock((url) => {
      if (url.includes("db-list.do")) return jsonResponse(200, { s: true, d: [DB] });
      if (url.includes("open-db.do"))
        return jsonResponse(200, { s: true, d: [], session: SESSION, host: HOST });
      apiCalls++;
      return apiCalls === 1
        ? jsonResponse(401, { error: "invalid_token" })
        : jsonResponse(200, { s: true, d: [{ id: 1 }] });
    });

    const provider = {
      getAccessToken: () => "old-token",
      tryRefresh: async () => {
        refreshCalls++;
        return "new-token";
      },
    };
    const res = await new AccurateClient(provider).call("item/list.do", "GET");

    expect(res.s).toBe(true);
    expect(refreshCalls).toBe(1);
  });

  test("tryRefresh mengembalikan null -> error ramah, tidak ada retry", async () => {
    let apiCalls = 0;
    let refreshCalls = 0;
    installFetchMock((url) => {
      if (url.includes("db-list.do")) return jsonResponse(200, { s: true, d: [DB] });
      if (url.includes("open-db.do"))
        return jsonResponse(200, { s: true, d: [], session: SESSION, host: HOST });
      apiCalls++;
      return jsonResponse(401, { error: "invalid_token" });
    });

    const provider = {
      getAccessToken: () => "old-token",
      tryRefresh: async () => {
        refreshCalls++;
        return null;
      },
    };

    await expect(
      new AccurateClient(provider).call("item/list.do", "GET"),
    ).rejects.toThrow(/Token tidak valid atau sudah kedaluwarsa/);
    expect(refreshCalls).toBe(1);
    expect(apiCalls).toBe(1);
  });
});

describe("apiErrorText", () => {
  test("memetakan pesan yang dikenal", () => {
    expect(apiErrorText(["Barang & Jasa tidak tepat"])).toContain(
      "Barang/jasa dengan ID tersebut tidak ditemukan",
    );
    expect(apiErrorText("Data Usaha tidak tepat")).toContain(
      "Database/perusahaan tidak ditemukan",
    );
  });

  test("mengembalikan teks mentah kalau tidak dikenal", () => {
    expect(apiErrorText(["error aneh"])).toBe("error aneh");
    expect(apiErrorText({ a: 1 })).toBe('{"a":1}');
  });

  test("mencocokkan pola variabel (customer/barang tidak ditemukan)", () => {
    expect(
      apiErrorText(["Pelanggan CST-999 tidak ditemukan atau sudah dihapus"]),
    ).toContain("Customer tidak ditemukan");
    expect(apiErrorText(["Barang BRG-999 tidak ditemukan"])).toContain(
      "Barang tidak ditemukan",
    );
  });
});

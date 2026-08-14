# AGENTS.md

Panduan untuk AI agent yang bekerja di repo ini.

## Project overview

MCP server (Model Context Protocol) yang menghubungkan AI assistant ke data
Accurate Online. User bertanya dalam bahasa natural, server menerjemahkannya ke
panggilan API Accurate, lalu mengembalikan data asli ke AI.

Dokumen penting: `PRD.md` (requirement produk), `ROADMAP.md` (fase pengembangan),
`README.md` (panduan user).

## Tech stack

- Runtime: **Bun** (TypeScript dieksekusi langsung, tanpa build step)
- Bahasa: TypeScript (strict)
- SDK MCP: `@modelcontextprotocol/server` v2
- Validasi input: Zod v4
- Test: test runner bawaan Bun (`bun:test`) — unit test ada di `src/accurate-client.test.ts` dan `src/oauth.test.ts`
- Linter: tidak ada yang dikonfigurasi saat ini

## Commands

```bash
bun install        # install dependencies
bun run start      # jalankan server (stdio)
bun run dev        # jalankan dengan auto-reload (watch)
bun run login      # login OAuth interaktif sekali (simpan token ke ~/.accurate-mcp/)
bun test           # jalankan unit test
bun run typecheck  # typecheck: tsc --noEmit
```

Selalu jalankan `bun test` dan `bun run typecheck` setelah mengubah kode.

## Struktur project

```
src/
  index.ts              # entry point, wiring stdio server
  accurate-client.ts    # auth, session/host management, HTTP calls ke Accurate
  oauth.ts              # OAuth flow (authorize, exchange code, refresh token, kredensial)
  login.ts              # CLI `bun run login`
  tools/index.ts        # definisi tools MCP + register ke server
  tools/report-utils.ts # helper murni laporan (tanggal, laba rugi, aging) — wajib diuji
.env.example            # template konfigurasi (copy ke .env)
```

## Konvensi kode

- Komentar, pesan error, dan deskripsi tool ditulis dalam **Bahasa Indonesia**.
- Hanya tambahkan komentar bila benar-benar membantu; jangan komentar yang
  menjelaskan ulang kode.
- **Jangan pernah** log atau hardcode access token / secret. Token dibaca dari
  `process.env.ACCURATE_ACCESS_TOKEN`, atau dari kredensial OAuth di
  `~/.accurate-mcp/credentials.json` (jangan pernah log isinya).
- Log ke **stderr** (`console.error`), bukan stdout — stdout dipakai murni untuk
  protokol MCP.
- Jangan set `redirect: "manual"` di fetch — Bun/fetch wajib mengikuti redirect
  karena API Accurate bisa mengembalikan HTTP 308 ke host baru.
- Di Windows jangan buka URL via `cmd /c start <url>` — URL authorize berisi `&`
  sehingga cmd memotongnya (gejala error `Unsupported response types: []`).
  Pakai PowerShell `Start-Process` (lihat `openBrowser` di `src/oauth.ts`).
- Tambah tool baru di `src/tools/index.ts` dengan `server.registerTool(...)`,
  pakai Zod untuk `inputSchema`, dan panggil `client.call(path, method, params)`.

## Arsitektur penting (AccurateClient)

1. `db-list.do` → daftar database (perusahaan) yang bisa diakses token.
2. `open-db.do?id=` → dapatkan `session` + `host` (di-cache).
3. Setiap call API Accurate wajib header `Authorization: Bearer <token>` dan
   `X-Session-ID: <session>`.
4. `openDb` dideduplikasi dengan in-flight promise — jangan diubah jadi call
   paralel, karena membuka session baru tampak menginvalidasi session lama dan
   memicu HTTP 500.
5. Kalau response 401 (session basi), client buka ulang db dan retry sekali —
   jangan merusak pola ini.
6. Token bisa statis (`ACCURATE_ACCESS_TOKEN`) atau OAuth (`TokenProvider`).
   `AccurateClient` menerima `string | TokenProvider`. HTTP 401 `invalid_token`
   dilempar sebagai `TokenExpiredError`; `call()` lalu minta token baru ke
   `tryRefresh()` (OAuth refresh otomatis, statis mengembalikan null) dan retry
   sekali. Jangan menambah lapisan retry lain supaya tetap bounded.
7. Error dari Accurate dipetakan ke pesan ramah via `errorMessage()` /
   `apiErrorText()` di `accurate-client.ts` — tambahkan mapping baru di
   `KNOWN_ERRORS` saat menemukan pesan error mentah baru.
8. OAuth (di `src/oauth.ts`): `bun run login` menyimpan `{accessToken,
   refreshToken}` ke `~/.accurate-mcp/credentials.json` (mode 0o600). Server
   memakai provider OAuth kalau config (`ACCURATE_CLIENT_ID/SECRET`) dan
   kredensial ada; selain itu fallback token env. Jangan pernah log isi
   kredensial.

## Alur kerja mengubah sesuatu

1. Pahami dulu bagian yang relevan di `src/accurate-client.ts` dan `tools/index.ts`.
2. Buat perubahan, ikuti konvensi di atas.
3. Kalau menyentuh `AccurateClient` (auth, session, error handling), tambah/update
   kasus di `src/accurate-client.test.ts` (mock `fetch`, tanpa token asli).
4. Jalankan `bun test` dan `bun run typecheck`.
5. Update `README.md` (dan `PRD.md`/`ROADMAP.md` bila fitur baru masuk scope).

## Jangan lakukan

- Jangan commit `.env` atau kredensial apa pun (`.env` sudah di `.gitignore`).
- Jangan tambahkan test framework / dependency baru tanpa kebutuhan jelas.
- Jangan mengubah konfigurasi MCP client user (claude_desktop_config.json, dll).

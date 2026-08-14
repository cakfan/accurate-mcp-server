# Persiapan publish & pendaftaran direktori MCP

Panduan ini dipakai **setelah repo di-push ke GitHub** (push dilakukan manual).
Semua placeholder `[username]` harus diganti lebih dulu.

## 1. Checklist sebelum push

- [ ] Isi nama di `LICENSE` (baris `Copyright (c) 2026 ...`).
- [ ] Ganti semua `[username]` di `package.json` (repository, bugs, homepage, author).
- [ ] Ganti `[username]` di `README.md` (tautan Issues di bagian Berkontribusi).
- [ ] Set **GitHub Topics** di halaman repo: `mcp`, `mcp-server`, `accurate`,
      `accurate-online`, `accounting`, `claude`, `model-context-protocol`, `bun`.
- [ ] Pastikan `README.md`, `LICENSE`, dan `.env.example` ikut ter-push
      (`.gitignore` tidak mengecualikan ketiganya).
- [ ] Pastikan tidak ada `.env` / kredensial yang ter-push (`git status` bersih
      dari `credentials.json` dan token).

## 2. Ringkasan yang dipakai saat mendaftar

**One-liner (pendek):**
> MCP server untuk Accurate Online — tanya stok barang, faktur, dan laporan keuangan dalam bahasa natural.

**Deskripsi (panjang, untuk directory):**
> Model Context Protocol server yang menghubungkan AI assistant (Claude, dll.)
> ke data Accurate Online. User bertanya dalam bahasa Indonesia/Inggris, server
> menerjemahkannya ke panggilan API Accurate, lalu mengembalikan data asli.
> Tools: list_items, get_item_detail, list_sales_invoices, list_purchase_invoices,
> profit_loss_report, cash_flow_report, accounts_receivable_aging.
> OAuth flow otomatis (`bun run login`) + refresh token, retry rate-limit, caching ringan.

**Tags/keywords:** `mcp`, `mcp-server`, `accurate`, `accurate-online`, `accounting`, `claude`, `bun`, `indonesia`

**Repo URL (contoh):** `https://github.com/[username]/accurate-mcp-server`

## 3. Daftar direktori/komunitas MCP

### a. awesome-mcp-servers (kurasi komunitas, via Pull Request)
1. Buka repo <https://github.com/punkpeye/awesome-mcp-servers>.
2. Buat PR menambahkan satu baris ke bagian yang relevan di `README.md`:
   ```md
   - [Accurate Online MCP Server](https://github.com/[username]/accurate-mcp-server) — MCP server untuk data Accurate Online (barang, faktur, laporan keuangan) dalam bahasa natural.
   ```
3. Isi PR dengan: nama server, deskripsi singkat, link repo. Maintainer akan review.

### b. mcp.so (direktori crowdsourced)
1. Buka <https://mcp.so/contribute>.
2. Isi form: Nama server (`accurate-mcp-server`), URL repo, deskripsi (dari bagian 2), tags.
3. Submit — biasanya butuh akun GitHub login.

### c. Glama.ai
1. Buka <https://glama.ai/mcp/servers> → **Add server**.
2. Isi URL repo GitHub; Glama membaca metadata `package.json` dan README secara otomatis.
3. Pastikan `package.json` punya `description` dan `keywords` (sudah disiapkan).

### d. mcpservers.org
1. Buka <https://mcpservers.org> → **Submit server**.
2. Isi nama, deskripsi, dan URL repo.

### e. Lainnya (opsional, tergantung minat)
- <https://github.com/punkpeye/awesome-mcp-servers> (poin a) — paling berpengaruh.
- Komunitas Bahasa Indonesia: bagikan di grup/komunitas pengguna Accurate Online.
- Jangan asal daftar di layanan yang meminta akses read ke token — server ini
  tetap dijalankan dari repo lokal user, bukan service pihak ketiga.

## 4. Setelah terdaftar

- Update `ROADMAP.md` Fase 5: tandai pendaftaran selesai + cantumkan link direktori.
- Bila ada PR di awesome-mcp-servers, lampirkan URL PR-nya di issue/commit agar mudah dilacak.

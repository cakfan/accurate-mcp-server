// Client tipis untuk API Accurate Online.
// Menangani: exchange db-list -> open-db, caching session/host,
// dan mengikuti HTTP 308 kalau host API berubah (lihat dokumentasi resmi Accurate).

const ACCOUNT_BASE = "https://account.accurate.id";

interface AccurateDatabase {
  id: number;
  alias: string;
  admin: boolean;
  expired: boolean;
}

interface OpenDbResult {
  session: string;
  host: string;
}

interface AccurateApiResponse<T = unknown> {
  s: boolean;
  d: T;
  sp?: {
    page: number;
    pageSize: number;
    pageCount: number;
    rowCount: number;
  };
}

// Pesan error mentah dari Accurate yang dikenal, dipetakan ke pesan ramah.
const KNOWN_ERRORS: Record<string, string> = {
  invalid_token:
    "Token tidak valid atau sudah kedaluwarsa. Perbarui ACCURATE_ACCESS_TOKEN di .env.",
  insufficient_scope:
    "Token tidak punya izin (scope) untuk fitur ini. Buat ulang access token dengan scope yang dibutuhkan (lihat README).",
  "Data Usaha tidak tepat":
    "Database/perusahaan tidak ditemukan atau tidak bisa dibuka. Periksa ACCURATE_DB_ID dan pastikan akun ini punya akses ke database tersebut.",
  "Barang & Jasa tidak tepat":
    "Barang/jasa dengan ID tersebut tidak ditemukan. Gunakan list_items untuk melihat ID yang valid.",
};

// Pola error yang variabel (berisi nilai dinamis, mis. nomor customer),
// dicocokkan dengan regex sebelum ditampilkan ke AI/user.
const ERROR_PATTERNS: Array<[RegExp, string]> = [
  [
    /^Pelanggan .+ tidak ditemukan/,
    "Customer tidak ditemukan atau sudah dihapus. Periksa nomor customer pada transaksi.",
  ],
  [
    /^Barang .+ tidak ditemukan/,
    "Barang tidak ditemukan. Gunakan list_items untuk melihat kode barang yang valid.",
  ],
];

/**
 * Baca body response jadi JSON dengan aman. Kalau body bukan JSON (misalnya
 * halaman error HTML atau XML scope), kembalikan { rawText } supaya tidak
 * melempar "Failed to parse JSON" yang membingungkan.
 */
async function parseResponse(
  res: Response,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        json = parsed as Record<string, unknown>;
      } else {
        json = { rawText: text };
      }
    } catch {
      json = { rawText: text };
    }
  }
  return { status: res.status, json };
}

function errorMessage(status: number, json: Record<string, unknown>): string {
  const rawText = json.rawText;
  if (typeof rawText === "string") {
    if (status === 403 || /InsufficientScopeException|insufficient_scope/i.test(rawText)) {
      return KNOWN_ERRORS.insufficient_scope!;
    }
    if (status === 429) {
      return "Terlalu banyak permintaan ke Accurate (rate limit). Coba lagi beberapa saat.";
    }
    if (status >= 500) {
      return `Server Accurate sedang bermasalah (HTTP ${status}). Coba lagi nanti.`;
    }
    return `Respons API Accurate bukan JSON (HTTP ${status}): ${rawText.slice(0, 200)}`;
  }

  const rawError = typeof json.error === "string" ? json.error : undefined;
  if (rawError && KNOWN_ERRORS[rawError]) return KNOWN_ERRORS[rawError];

  const detail = Array.isArray(json.d) ? json.d.join("; ") : json.d;
  if (typeof detail === "string") {
    if (KNOWN_ERRORS[detail]) return KNOWN_ERRORS[detail];
    for (const [pattern, message] of ERROR_PATTERNS) {
      if (pattern.test(detail)) return message;
    }
  }

  if (status === 429) {
    return "Terlalu banyak permintaan ke Accurate (rate limit). Coba lagi beberapa saat.";
  }
  if (status === 403) {
    return `Token tidak punya izin (HTTP 403) untuk fitur ini. Periksa scope access token.`;
  }
  if (status >= 500) {
    return `Server Accurate sedang bermasalah (HTTP ${status}). Coba lagi nanti.`;
  }
  return `Panggilan API Accurate gagal (HTTP ${status}): ${JSON.stringify(json)}`;
}

/**
 * Ubah detail error dari response {s:false, d:[...]} jadi teks yang enak
 * dibaca AI/user. Dipakai oleh tools saat response gagal.
 */
export function apiErrorText(d: unknown): string {
  const text = Array.isArray(d)
    ? d.join("; ")
    : typeof d === "string"
      ? d
      : JSON.stringify(d);
  if (KNOWN_ERRORS[text]) return KNOWN_ERRORS[text];
  for (const [pattern, message] of ERROR_PATTERNS) {
    if (pattern.test(text)) return message;
  }
  return text;
}

/**
 * Sumber access token untuk AccurateClient. Token statis diimplementasikan
 * sebagai provider yang `tryRefresh`-nya mengembalikan null; token OAuth bisa
 * di-refresh otomatis saat 401 (lihat src/oauth.ts).
 */
export interface TokenProvider {
  getAccessToken(): string;
  tryRefresh(): Promise<string | null>;
}

/** Token invalid/kedaluwarsa (HTTP 401 dengan field error). */
export class TokenExpiredError extends Error {
  constructor() {
    super(errorMessage(401, { error: "invalid_token" }));
    this.name = "TokenExpiredError";
  }
}

export class AccurateClient {
  private tokenProvider: TokenProvider;
  private preferredDbId: number | null;
  private cached: OpenDbResult | null = null;
  private opening: Promise<OpenDbResult> | null = null;

  constructor(tokenOrProvider: string | TokenProvider, preferredDbId?: string) {
    if (typeof tokenOrProvider === "string") {
      if (!tokenOrProvider) {
        throw new Error(
          "ACCURATE_ACCESS_TOKEN belum diset. Cek README bagian setup.",
        );
      }
      // Token statis: tidak bisa di-refresh.
      this.tokenProvider = {
        getAccessToken: () => tokenOrProvider,
        tryRefresh: async () => null,
      };
    } else {
      this.tokenProvider = tokenOrProvider;
    }
    this.preferredDbId = preferredDbId ? Number(preferredDbId) : null;
  }

  private get accessToken(): string {
    return this.tokenProvider.getAccessToken();
  }

  /** Ambil daftar database (perusahaan) yang bisa diakses token ini. */
  async listDatabases(): Promise<AccurateDatabase[]> {
    const res = await fetch(`${ACCOUNT_BASE}/api/db-list.do`, {
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });
    const { status, json } = await parseResponse(res);

    if (json.error || status === 401 || typeof json.s !== "boolean") {
      if (status === 401 && json.error) throw new TokenExpiredError();
      throw new Error(errorMessage(status, json));
    }
    if (!json.s) {
      throw new Error(
        `Gagal ambil daftar database: ${JSON.stringify(json)}`,
      );
    }
    return json.d as AccurateDatabase[];
  }

  /**
   * Buka database dan cache session + host.
   * Dipanggil otomatis sebelum request pertama, dan diulang kalau session basi.
   * Deduplikasi call paralel: kalau beberapa tool dipanggil bersamaan, hanya
   * satu open-db yang dieksekusi supaya session tidak saling menginvalidasi.
   */
  private async openDb(): Promise<OpenDbResult> {
    if (this.cached) return this.cached;
    if (!this.opening) {
      this.opening = this.doOpenDb();
    }
    try {
      return await this.opening;
    } finally {
      this.opening = null;
    }
  }

  private async doOpenDb(): Promise<OpenDbResult> {
    const databases = await this.listDatabases();
    if (databases.length === 0) {
      throw new Error("Token ini tidak punya akses ke database manapun.");
    }

    const target = this.preferredDbId
      ? databases.find((db) => db.id === this.preferredDbId)
      : databases[0];

    if (!target) {
      const options = databases.map((db) => `${db.id} (${db.alias})`).join(", ");
      throw new Error(
        `ACCURATE_DB_ID=${this.preferredDbId} tidak ditemukan. Pilihan yang ada: ${options}`,
      );
    }

    // Log ke stderr supaya user tahu database mana yang dipakai, terutama
    // kalau ada lebih dari satu perusahaan dan ACCURATE_DB_ID tidak diset.
    if (!this.preferredDbId) {
      console.error(
        `[accurate-mcp] Memakai database "${target.alias}" (id=${target.id}).`,
      );
      if (databases.length > 1) {
        console.error(
          `[accurate-mcp] Database lain yang tersedia: ${databases
            .map((db) => `${db.id} (${db.alias})`)
            .join(", ")}. Set ACCURATE_DB_ID di .env untuk memilih.`,
        );
      }
    }

    const res = await fetch(
      `${ACCOUNT_BASE}/api/open-db.do?id=${target.id}`,
      { headers: { Authorization: `Bearer ${this.accessToken}` } },
    );
    const { status, json } = await parseResponse(res);

    if (json.error || status === 401) {
      if (status === 401 && json.error) throw new TokenExpiredError();
      throw new Error(errorMessage(status, json));
    }
    if (typeof json.s !== "boolean") {
      throw new Error(errorMessage(status, json));
    }
    if (!json.s) {
      if (Array.isArray(json.d)) {
        throw new Error(errorMessage(status, json));
      }
      throw new Error(
        `Gagal membuka database "${target.alias}": ${JSON.stringify(json)}`,
      );
    }

    const session = json.session;
    const host = json.host;
    if (typeof session !== "string" || typeof host !== "string") {
      throw new Error(
        `Respons open-db tidak lengkap (session/host hilang): ${JSON.stringify(json)}`,
      );
    }

    this.cached = { session, host };
    return this.cached;
  }

  /**
   * Satu kali panggilan HTTP ke API Accurate (tanpa retry session).
   * method: "GET" untuk /list.do dan /detail.do, "POST" untuk /save.do dan sejenisnya.
   * params: query string untuk GET, form body untuk POST.
   */
  private async rawCall(
    path: string,
    method: "GET" | "POST",
    params: Record<string, string>,
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const { session, host } = await this.openDb();

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.accessToken}`,
      "X-Session-ID": session,
    };

    let url = `${host}/accurate/api/${path}`;
    let body: URLSearchParams | undefined;

    if (method === "GET") {
      const qs = new URLSearchParams(params).toString();
      if (qs) url += `?${qs}`;
    } else {
      body = new URLSearchParams(params);
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    }

    // Bun/fetch mengikuti redirect (termasuk 308) secara default,
    // jadi kita tidak perlu handle manual di sini — cukup pastikan
    // tidak override `redirect: "manual"` di tempat lain.
    const res = await fetch(url, { method, headers, body });
    return parseResponse(res);
  }

  /** Konversi respons mentah jadi hasil call() atau error ramah. */
  private toResult<T>(
    status: number,
    json: Record<string, unknown>,
  ): AccurateApiResponse<T> {
    if (typeof json.rawText === "string" || typeof json.error === "string") {
      throw new Error(errorMessage(status, json));
    }
    if (typeof json.s !== "boolean") {
      // Endpoint save.do mengembalikan {r:{...}} tanpa field s.
      return json as unknown as AccurateApiResponse<T>;
    }
    if (!json.s && status >= 400) {
      throw new Error(errorMessage(status, json));
    }
    return json as unknown as AccurateApiResponse<T>;
  }

  /**
   * Panggil satu endpoint API Accurate (bukan API Dasar).
   * Session basi (HTTP 401) -> buka ulang database lalu retry maksimal sekali.
   * Token expired -> lempar TokenExpiredError supaya diproses di call().
   */
  private async callCore<T>(
    path: string,
    method: "GET" | "POST",
    params: Record<string, string>,
  ): Promise<AccurateApiResponse<T>> {
    const first = await this.rawCall(path, method, params);

    // Token invalid/expired -> bukan masalah session, retry tidak membantu.
    if (first.status === 401 && first.json.error) {
      throw new TokenExpiredError();
    }

    // Session basi -> buka ulang db sekali, lalu retry sekali saja
    // (dibatasi 1x supaya tidak rekursif tanpa batas kalau error menetap).
    if (first.status === 401 && typeof first.json.s === "boolean" && !first.json.s) {
      this.cached = null;
      const second = await this.rawCall(path, method, params);
      if (second.status === 401 && second.json.error) {
        throw new TokenExpiredError();
      }
      return this.toResult<T>(second.status, second.json);
    }

    return this.toResult<T>(first.status, first.json);
  }

  /**
   * Panggil endpoint API Accurate. Token expired -> minta token baru ke
   * provider (refresh OAuth) lalu retry sekali. Token statis tidak bisa
   * di-refresh, jadi error ramah langsung dilempar.
   */
  async call<T = unknown>(
    path: string,
    method: "GET" | "POST",
    params: Record<string, string> = {},
  ): Promise<AccurateApiResponse<T>> {
    try {
      return await this.callCore<T>(path, method, params);
    } catch (err) {
      if (err instanceof TokenExpiredError) {
        const refreshed = await this.tokenProvider.tryRefresh();
        if (refreshed) {
          this.cached = null;
          return await this.callCore<T>(path, method, params);
        }
      }
      throw err;
    }
  }
}

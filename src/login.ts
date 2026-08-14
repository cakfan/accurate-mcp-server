// CLI login OAuth: `bun run login`.
// Menjalankan alur login interaktif (browser + callback) lalu menyimpan
// access token & refresh token ke file kredensial per user.

import { loadOAuthConfig, startLoginFlow } from "./oauth.ts";

async function main() {
  const config = loadOAuthConfig();
  if (!config) {
    console.error(
      "ACCURATE_CLIENT_ID dan ACCURATE_CLIENT_SECRET belum diset di .env.",
    );
    console.error("Baca README bagian \"Login OAuth otomatis\" untuk setup.");
    process.exit(1);
  }

  const credentials = await startLoginFlow(config);
  console.log("Login berhasil. Token disimpan di", config.credentialsPath);
  console.log("Sekarang jalankan server MCP: bun run start");
}

main().catch((err) => {
  console.error("Login gagal:", err instanceof Error ? err.message : err);
  process.exit(1);
});

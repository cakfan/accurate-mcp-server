import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { AccurateClient } from "./accurate-client.ts";
import { registerTools } from "./tools/index.ts";
import { loadOAuthConfig, readCredentials, OAuthTokenProvider } from "./oauth.ts";

async function main() {
  const dbId = process.env.ACCURATE_DB_ID;

  // Mode OAuth: pakai token yang di-refresh otomatis. Butuh kredensial yang
  // sudah disimpan lewat `bun run login`. Kalau belum ada, fallback ke token
  // statis ACCURATE_ACCESS_TOKEN supaya alur lama tetap jalan.
  const oauthConfig = loadOAuthConfig();
  const oauthCredentials = oauthConfig
    ? readCredentials(oauthConfig.credentialsPath)
    : null;

  let client: AccurateClient;
  if (oauthConfig && oauthCredentials) {
    client = new AccurateClient(new OAuthTokenProvider(oauthConfig, oauthCredentials), dbId);
  } else {
    if (oauthConfig && !oauthCredentials) {
      console.error(
        "[accurate-mcp] Konfigurasi OAuth terdeteksi tapi kredensial belum ada. " +
          "Jalankan `bun run login` sekali untuk login otomatis.",
      );
    }
    const accessToken = process.env.ACCURATE_ACCESS_TOKEN ?? "";
    client = new AccurateClient(accessToken, dbId);
  }

  const server = new McpServer({
    name: "accurate-online",
    version: "0.1.0",
  });

  registerTools(server, client);

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Log ke stderr, bukan stdout — stdout dipakai murni untuk protokol MCP.
  console.error("accurate-mcp-server siap, terhubung lewat stdio.");
}

main().catch((err) => {
  console.error("Gagal start accurate-mcp-server:", err);
  process.exit(1);
});

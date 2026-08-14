// CLI demo: `bun run demo`.
// Menjalankan skenario yang sama dengan tools MCP dan mencetak transkrip
// "pertanyaan -> jawaban" dari data Accurate sungguhan. Dipakai sebagai bahan
// screenshot/video. Butuh login OAuth (bun run login) atau token statis.

import { AccurateClient, apiErrorText } from "./accurate-client.ts";
import { loadOAuthConfig, readCredentials, OAuthTokenProvider } from "./oauth.ts";
import {
  buildProfitLossSummary,
  bucketAging,
  parseDateInput,
  round2,
  startOfYearAccurateDate,
  toAccurateDate,
  todayAccurateDate,
  type PlAccount,
} from "./tools/report-utils.ts";

function makeClient(): AccurateClient {
  const config = loadOAuthConfig();
  const credentials = config ? readCredentials(config.credentialsPath) : null;
  if (config && credentials) {
    return new AccurateClient(
      new OAuthTokenProvider(config, credentials),
      process.env.ACCURATE_DB_ID,
    );
  }
  const token = process.env.ACCURATE_ACCESS_TOKEN;
  if (!token) {
    throw new Error(
      "Butuh ACCURATE_ACCESS_TOKEN di .env atau login OAuth dulu (bun run login).",
    );
  }
  return new AccurateClient(token, process.env.ACCURATE_DB_ID);
}

function judul(teks: string): void {
  console.log("\n" + "=".repeat(70));
  console.log("Pertanyaan: " + teks);
  console.log("=".repeat(70));
}

function tampilkan(res: { s: boolean; d: unknown }): void {
  if (res.s) console.log(JSON.stringify(res.d, null, 2));
  else console.log(apiErrorText(res.d));
}

async function main() {
  const client = makeClient();
  const today = toAccurateDate(todayAccurateDate());

  judul('"Barang apa saja yang ada dan stoknya?"');
  {
    const list = await client.call<Array<Record<string, unknown>>>(
      "item/list.do",
      "GET",
      { fields: "id,no,name,itemType" },
    );
    const stock = await client.call<Array<Record<string, unknown>>>(
      "item/list-stock.do",
      "GET",
      { "sp.page": "1", "sp.pageSize": "500" },
    );
    const stockByNo = new Map<string, number>();
    if (stock.s && Array.isArray(stock.d)) {
      for (const row of stock.d) {
        const no = String(row.no ?? "");
        const qty = Number(row.quantity);
        if (no && Number.isFinite(qty)) stockByNo.set(no, qty);
      }
    }
    const rows = (Array.isArray(list.d) ? list.d : []).map((r) => ({
      ...r,
      stock: stockByNo.get(String(r.no ?? "")) ?? null,
    }));
    console.log(JSON.stringify(rows, null, 2));
  }

  judul('"Detail barang pertama"');
  {
    const list = await client.call<Array<Record<string, unknown>>>(
      "item/list.do",
      "GET",
      { fields: "id,no,name" },
    );
    const first = Array.isArray(list.d) ? list.d[0] : undefined;
    if (first && typeof first.id === "number") {
      const detail = await client.call("item/detail.do", "GET", {
        id: String(first.id),
      });
      tampilkan(detail);
    } else {
      console.log("Belum ada barang tercatat.");
    }
  }

  judul('"Tampilkan faktur penjualan terbaru"');
  {
    const result = await client.call("sales-invoice/list.do", "GET", {
      fields: "id,number,transDate,customer,totalAmount,statusName",
      "sp.page": "1",
      "sp.sort": "transDate|desc",
    });
    tampilkan(result);
  }

  judul('"Tampilkan faktur pembelian terbaru"');
  {
    const result = await client.call("purchase-invoice/list.do", "GET", {
      fields: "id,number,transDate,vendor,vendorName,totalAmount,dueDate,statusName",
      "sp.page": "1",
      "sp.sort": "transDate|desc",
    });
    tampilkan(result);
  }

  judul('"Berapa laba bersih tahun ini?"');
  {
    const result = await client.call<Array<PlAccount>>(
      "glaccount/get-pl-account-amount.do",
      "GET",
      { fromDate: startOfYearAccurateDate(), toDate: today },
    );
    if (result.s) console.log(JSON.stringify(buildProfitLossSummary(result.d), null, 2));
    else console.log(apiErrorText(result.d));
  }

  judul('"Berapa saldo kas dan bank saya?"');
  {
    const result = await client.call<Array<PlAccount>>(
      "glaccount/get-bs-account-amount.do",
      "GET",
      { asOfDate: today },
    );
    if (result.s) {
      const akun = result.d.filter((r) => r.accountType === "CASH_BANK" && !r.isParent);
      const total = round2(akun.reduce((a, r) => a + Number(r.amount || 0), 0));
      console.log(JSON.stringify({ totalKasBank: total, akun }, null, 2));
    } else {
      console.log(apiErrorText(result.d));
    }
  }

  judul('"Berapa piutang yang sudah lewat jatuh tempo?"');
  {
    const result = await client.call<Array<Record<string, unknown>>>(
      "sales-invoice/list.do",
      "GET",
      {
        fields: "id,number,transDate,dueDate,totalAmount,customer,statusName",
        "sp.page": "1",
        "sp.pageSize": "500",
        "sp.sort": "dueDate|asc",
        "filter.status.op": "EQUAL",
        "filter.status.val": "OUTSTANDING",
      },
    );
    if (result.s) {
      const buckets = bucketAging(result.d, parseDateInput(today));
      const total = round2(buckets.reduce((a, b) => a + b.total, 0));
      console.log(JSON.stringify({ totalPiutang: total, buckets }, null, 2));
    } else {
      console.log(apiErrorText(result.d));
    }
  }

  console.log("\nSelesai. Data di atas adalah data asli dari Accurate Online.");
}

main().catch((err) => {
  console.error("Demo gagal:", err instanceof Error ? err.message : err);
  process.exit(1);
});

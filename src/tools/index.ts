import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { apiErrorText } from "../accurate-client.ts";
import type { AccurateClient } from "../accurate-client.ts";
import {
  bucketAging,
  buildProfitLossSummary,
  parseDateInput,
  round2,
  startOfYearAccurateDate,
  toAccurateDate,
  todayAccurateDate,
  type PlAccount,
} from "./report-utils.ts";

/**
 * Daftar tools MCP yang disediakan ke AI assistant. Handler dibungkus `track()`
 * supaya jumlah pemakaian tiap tool tercatat dan bisa dievaluasi.
 */

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

// Ubah error/exception jadi pesan teks yang enak dibaca AI/user.
function errorResult(err: unknown): ToolResult {
  const message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text", text: `Gagal: ${message}` }], isError: true };
}

// Pesan error yang sama di semua tool laporan: biar AI tahu kalau data kosong.
function noDataResult(keterangan: string): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: `Belum ada data. ${keterangan}`,
      },
    ],
  };
}

// Pencatat pemakaian tools: hitung berapa kali tiap tool dipanggil, lalu
// tampilkan ringkasannya ke stderr saat proses berakhir. Data ini dipakai
// untuk evaluasi tool mana yang paling sering dipakai.
const toolUsage = new Map<string, number>();

function track<TArgs>(
  name: string,
  handler: (args: TArgs) => Promise<ToolResult>,
): (args: TArgs) => Promise<ToolResult> {
  return async (args) => {
    toolUsage.set(name, (toolUsage.get(name) ?? 0) + 1);
    return handler(args);
  };
}

process.on("exit", () => {
  if (toolUsage.size === 0) return;
  const rows = [...toolUsage.entries()].sort((a, b) => b[1] - a[1]);
  console.error("[accurate-mcp] Pemakaian tools sesi ini:");
  for (const [name, count] of rows) console.error(`  ${name}: ${count}x`);
});

export function registerTools(server: McpServer, client: AccurateClient) {
  server.registerTool(
    "list_items",
    {
      description:
        "Menampilkan daftar barang/jasa dari Accurate Online. Berguna untuk pertanyaan seperti 'barang apa saja yang ada' atau 'cek stok X'.",
      inputSchema: z.object({
        search: z
          .string()
          .optional()
          .describe("Filter nama barang, opsional"),
        page: z.number().int().min(1).default(1).describe("Halaman hasil"),
      }),
    },
    track("list_items", async ({ search, page }) => {
      try {
        const params: Record<string, string> = {
          fields: "id,no,name,itemType",
          "sp.page": String(page),
        };
        if (search) params.keywords = search;

        const result = await client.call<
          Array<Record<string, unknown>>
        >("item/list.do", "GET", params, { cacheTtlMs: 5 * 60 * 1000 });

        if (!result.s) {
          return {
            content: [{ type: "text", text: `Gagal ambil data: ${apiErrorText(result.d)}` }],
            isError: true,
          };
        }

        // Stok tidak tersedia di item/list.do, jadi ambil terpisah lewat
        // item/list-stock.do lalu digabung berdasarkan nomor barang.
        const stockByNo = new Map<string, number>();
        try {
          const stock = await client.call<Array<Record<string, unknown>>>(
            "item/list-stock.do",
            "GET",
            { "sp.page": "1", "sp.pageSize": "500" },
            { cacheTtlMs: 60 * 1000 },
          );
          if (stock.s && Array.isArray(stock.d)) {
            for (const row of stock.d) {
              const no = String(row.no ?? "");
              const qty = Number(row.quantity);
              if (no && Number.isFinite(qty)) stockByNo.set(no, qty);
            }
          }
        } catch {
          // Stok opsional: kalau gagal, tetap tampilkan daftar barang.
        }

        const rows = (result.d as unknown[]).map((item) => {
          const rec = item as Record<string, unknown>;
          const stock = stockByNo.get(String(rec.no ?? ""));
          return stock === undefined ? rec : { ...rec, stock };
        });

        return {
          content: [{ type: "text", text: JSON.stringify(rows, null, 2) }],
        };
      } catch (err) {
        return errorResult(err);
      }
    }),
  );

  server.registerTool(
    "get_item_detail",
    {
      description:
        "Menampilkan detail satu barang/jasa berdasarkan ID. Gunakan setelah list_items untuk melihat rincian lengkap satu barang.",
      inputSchema: z.object({
        id: z.number().int().describe("ID barang, didapat dari list_items"),
      }),
    },
    track("get_item_detail", async ({ id }) => {
      try {
        const result = await client.call("item/detail.do", "GET", {
          id: String(id),
        }, { cacheTtlMs: 5 * 60 * 1000 });

        if (!result.s) {
          return {
            content: [{ type: "text", text: `Gagal ambil detail: ${apiErrorText(result.d)}` }],
            isError: true,
          };
        }

        return {
          content: [{ type: "text", text: JSON.stringify(result.d, null, 2) }],
        };
      } catch (err) {
        return errorResult(err);
      }
    }),
  );

  server.registerTool(
    "list_sales_invoices",
    {
      description:
        "Menampilkan daftar faktur penjualan. Berguna untuk pertanyaan soal omzet, penjualan terbaru, atau piutang.",
      inputSchema: z.object({
        page: z.number().int().min(1).default(1).describe("Halaman hasil"),
      }),
    },
    track("list_sales_invoices", async ({ page }) => {
      try {
        const result = await client.call("sales-invoice/list.do", "GET", {
          fields: "id,number,transDate,customer,totalAmount,statusName",
          "sp.page": String(page),
          "sp.sort": "transDate|desc",
        });

        if (!result.s) {
          return {
            content: [{ type: "text", text: `Gagal ambil data: ${apiErrorText(result.d)}` }],
            isError: true,
          };
        }

        return {
          content: [{ type: "text", text: JSON.stringify(result.d, null, 2) }],
        };
      } catch (err) {
        return errorResult(err);
      }
    }),
  );

  server.registerTool(
    "list_purchase_invoices",
    {
      description:
        "Menampilkan daftar faktur pembelian dari Accurate Online. Berguna untuk pertanyaan soal pembelian, utang ke pemasok, atau pengeluaran. Butuh scope purchase_invoice_view (re-login lewat `bun run login` kalau token lama belum punya).",
      inputSchema: z.object({
        page: z.number().int().min(1).default(1).describe("Halaman hasil"),
      }),
    },
    track("list_purchase_invoices", async ({ page }) => {
      try {
        const result = await client.call("purchase-invoice/list.do", "GET", {
          fields:
            "id,number,transDate,vendor,vendorNo,vendorName,totalAmount,dueDate,statusName",
          "sp.page": String(page),
          "sp.sort": "transDate|desc",
        });

        if (!result.s) {
          return {
            content: [{ type: "text", text: `Gagal ambil data: ${apiErrorText(result.d)}` }],
            isError: true,
          };
        }
        if (Array.isArray(result.d) && result.d.length === 0) {
          return noDataResult("Belum ada faktur pembelian tercatat.");
        }

        return {
          content: [{ type: "text", text: JSON.stringify(result.d, null, 2) }],
        };
      } catch (err) {
        return errorResult(err);
      }
    }),
  );

  server.registerTool(
    "profit_loss_report",
    {
      description:
        "Laporan laba rugi (income statement) dari Accurate Online: total penjualan, HPP, laba kotor, beban, dan laba bersih pada periode tertentu. Tanggal bisa ditulis YYYY-MM-DD atau DD/MM/YYYY. Contoh pertanyaan: 'berapa laba bersih bulan ini?'.",
      inputSchema: z.object({
        fromDate: z
          .string()
          .optional()
          .describe("Tanggal awal periode (default: awal tahun berjalan)"),
        toDate: z
          .string()
          .optional()
          .describe("Tanggal akhir periode (default: hari ini)"),
      }),
    },
    track("profit_loss_report", async ({ fromDate, toDate }) => {
      try {
        const from = toAccurateDate(fromDate ?? startOfYearAccurateDate());
        const to = toAccurateDate(toDate ?? todayAccurateDate());

        const result = await client.call<Array<PlAccount>>(
          "glaccount/get-pl-account-amount.do",
          "GET",
          { fromDate: from, toDate: to },
        );

        if (!result.s) {
          return {
            content: [{ type: "text", text: `Gagal ambil data: ${apiErrorText(result.d)}` }],
            isError: true,
          };
        }

        const summary = buildProfitLossSummary(result.d);
        const detail = result.d.filter((r) => !r.isParent && Number(r.amount) !== 0);

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { periode: { fromDate: from, toDate: to }, summary, detail },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    }),
  );

  server.registerTool(
    "cash_flow_report",
    {
      description:
        "Laporan kas & bank: saldo seluruh akun kas, bank, dan setara kas pada tanggal tertentu. Berguna untuk pertanyaan 'berapa kas dan saldo bank saya?'.",
      inputSchema: z.object({
        asOfDate: z
          .string()
          .optional()
          .describe("Tanggal posisi saldo (default: hari ini)"),
      }),
    },
    track("cash_flow_report", async ({ asOfDate }) => {
      try {
        const asOf = toAccurateDate(asOfDate ?? todayAccurateDate());

        const result = await client.call<Array<PlAccount>>(
          "glaccount/get-bs-account-amount.do",
          "GET",
          { asOfDate: asOf },
        );

        if (!result.s) {
          return {
            content: [{ type: "text", text: `Gagal ambil data: ${apiErrorText(result.d)}` }],
            isError: true,
          };
        }

        const akun = result.d.filter(
          (r) => r.accountType === "CASH_BANK" && !r.isParent,
        );
        const total = round2(akun.reduce((acc, r) => acc + Number(r.amount || 0), 0));

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { asOfDate: asOf, totalKasBank: total, akun },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    }),
  );

  server.registerTool(
    "accounts_receivable_aging",
    {
      description:
        "Umur piutang dari faktur penjualan yang belum lunas, dikelompokkan berdasarkan umur jatuh tempo (belum jatuh tempo, 1-30, 31-60, 61-90, >90 hari). Catatan: nilai piutang memakai totalAmount faktur karena API tidak menyediakan sisa piutang per faktur.",
      inputSchema: z.object({
        asOfDate: z
          .string()
          .optional()
          .describe("Tanggal hitung umur piutang (default: hari ini)"),
      }),
    },
    track("accounts_receivable_aging", async ({ asOfDate }) => {
      try {
        const asOf = toAccurateDate(asOfDate ?? todayAccurateDate());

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

        if (!result.s) {
          return {
            content: [{ type: "text", text: `Gagal ambil data: ${apiErrorText(result.d)}` }],
            isError: true,
          };
        }

        const buckets = bucketAging(result.d, parseDateInput(asOf));
        const total = round2(buckets.reduce((acc, b) => acc + b.total, 0));

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { asOfDate: asOf, totalPiutang: total, buckets },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    }),
  );
}

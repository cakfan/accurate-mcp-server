import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { apiErrorText } from "../accurate-client.ts";
import type { AccurateClient } from "../accurate-client.ts";

/**
 * Daftar tools MVP. Sengaja dibatasi 3 tools dulu supaya scope kecil dan
 * gampang diverifikasi sebelum nambah lebih banyak endpoint.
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
    async ({ search, page }) => {
      try {
        const params: Record<string, string> = {
          fields: "id,no,name,itemType",
          "sp.page": String(page),
        };
        if (search) params.keywords = search;

        const result = await client.call<
          Array<Record<string, unknown>>
        >("item/list.do", "GET", params);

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
    },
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
    async ({ id }) => {
      try {
        const result = await client.call("item/detail.do", "GET", {
          id: String(id),
        });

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
    },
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
    async ({ page }) => {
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
    },
  );
}

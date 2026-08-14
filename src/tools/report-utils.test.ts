// Unit test helper laporan (src/tools/report-utils.ts).

import { describe, test, expect } from "bun:test";
import {
  parseDateInput,
  toAccurateDate,
  diffDays,
  round2,
  buildProfitLossSummary,
  bucketAging,
  type PlAccount,
} from "./report-utils.ts";

describe("parseDateInput / toAccurateDate", () => {
  test("terima format YYYY-MM-DD dan DD/MM/YYYY", () => {
    expect(toAccurateDate("2026-08-15")).toBe("15/08/2026");
    expect(toAccurateDate("15/08/2026")).toBe("15/08/2026");
  });

  test("tolak tanggal tidak valid", () => {
    expect(() => parseDateInput("2026-13-01")).toThrow(/Tanggal tidak valid/);
    expect(() => parseDateInput("31/02/2026")).toThrow(/Tanggal tidak valid/);
  });

  test("tolak format tidak dikenal", () => {
    expect(() => parseDateInput("15 Aug 2026")).toThrow(/Format tanggal tidak dikenal/);
  });
});

describe("diffDays & round2", () => {
  test("selisih hari antar tanggal", () => {
    expect(diffDays(parseDateInput("2026-08-01"), parseDateInput("2026-08-15"))).toBe(14);
    expect(diffDays(parseDateInput("2026-08-20"), parseDateInput("2026-08-15"))).toBe(-5);
  });

  test("pembulatan 2 desimal", () => {
    expect(round2(2.5)).toBe(2.5);
    expect(round2(2.567)).toBe(2.57);
    expect(round2(0.1 + 0.2)).toBe(0.3);
  });
});

describe("buildProfitLossSummary", () => {
  const rows: PlAccount[] = [
    { accountNo: "400001", accountName: "Penjualan", accountType: "REVENUE", amount: 100000 },
    { accountNo: "400002", accountName: "Retur", accountType: "REVENUE", amount: -5000 },
    { accountNo: "410001", accountName: "Pendapatan Lain", accountType: "OTHER_INCOME", amount: 2000 },
    { accountNo: "500001", accountName: "HPP", accountType: "COST_OF_GOOD_SOLD", amount: 40000 },
    { accountNo: "600001", accountName: "Beban Gaji", accountType: "EXPENSE", amount: 15000 },
    { accountNo: "610001", accountName: "Beban Lain", accountType: "OTHER_EXPENSE", amount: 3000 },
  ];

  test("menghitung laba kotor dan laba bersih", () => {
    const s = buildProfitLossSummary(rows);
    expect(s.penjualan).toBe(97000); // 100000 - 5000 + 2000
    expect(s.hpp).toBe(40000);
    expect(s.labaKotor).toBe(57000);
    expect(s.beban).toBe(18000);
    expect(s.labaBersih).toBe(39000);
  });
});

describe("bucketAging", () => {
  const inv = (dueDate: string, totalAmount: number) => ({
    number: `SI-${dueDate}`,
    dueDate,
    totalAmount,
  });

  test("mengelompokkan berdasarkan umur jatuh tempo", () => {
    const asOf = parseDateInput("2026-08-15");
    const buckets = bucketAging(
      [
        inv("20/08/2026", 100), // belum jatuh tempo
        inv("01/08/2026", 200), // lewat 1-30 hari (14 hari)
        inv("10/07/2026", 300), // lewat 31-60 hari (36 hari)
        inv("01/06/2026", 400), // lewat 61-90 hari (75 hari)
        inv("01/05/2026", 500), // lewat >90 hari (106 hari)
        inv("bukan-tanggal", 600), // tidak terbaca
      ],
      asOf,
    );

    expect(buckets.map((b) => b.total)).toEqual([100, 200, 300, 400, 500, 600]);
  });

  test("invoice dengan jatuh tempo setelah tanggal acuan masuk ke bucket belum jatuh tempo", () => {
    const buckets = bucketAging([inv("16/08/2026", 50)], parseDateInput("2026-08-15"));
    expect(buckets[0]!.total).toBe(50);
  });
});

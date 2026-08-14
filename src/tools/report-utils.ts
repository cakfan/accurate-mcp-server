// Helper murni untuk tool laporan (Fase 3): konversi tanggal, agregasi
// laba rugi, dan pengelompokan umur piutang. Dipisah supaya mudah diuji.

export interface PlAccount {
  accountNo: string;
  accountName: string;
  accountType: string;
  amount: number;
  isParent?: boolean;
}

/** Konversi input tanggal (YYYY-MM-DD atau DD/MM/YYYY) jadi Date (UTC). */
export function parseDateInput(input: string): Date {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input);
  const dmy = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(input);

  let y = 0;
  let m = 0;
  let d = 0;
  if (iso) {
    y = Number(iso[1]);
    m = Number(iso[2]);
    d = Number(iso[3]);
  } else if (dmy) {
    d = Number(dmy[1]);
    m = Number(dmy[2]);
    y = Number(dmy[3]);
  } else {
    throw new Error("Format tanggal tidak dikenal. Pakai YYYY-MM-DD atau DD/MM/YYYY.");
  }

  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  ) {
    throw new Error(`Tanggal tidak valid: ${input}.`);
  }
  return date;
}

/** Format tanggal jadi DD/MM/YYYY (format yang dipakai API Accurate). */
export function toAccurateDate(input: string): string {
  const date = parseDateInput(input);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(date.getUTCDate())}/${p(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`;
}

/** Tanggal hari ini dalam format DD/MM/YYYY (zona waktu lokal user). */
export function todayAccurateDate(): string {
  const now = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(now.getDate())}/${p(now.getMonth() + 1)}/${now.getFullYear()}`;
}

/** Tanggal awal tahun berjalan dalam format DD/MM/YYYY. */
export function startOfYearAccurateDate(): string {
  return `01/01/${new Date().getFullYear()}`;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Selisih hari (to - from), dihitung per tanggal kalender. */
export function diffDays(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / 86_400_000);
}

export interface ProfitLossSummary {
  penjualan: number;
  hpp: number;
  labaKotor: number;
  beban: number;
  labaBersih: number;
}

/**
 * Ringkas akun dari get-pl-account-amount.do jadi laporan laba rugi.
 * accountType yang dipakai: REVENUE, OTHER_INCOME, COST_OF_GOOD_SOLD,
 * EXPENSE, OTHER_EXPENSE.
 */
export function buildProfitLossSummary(rows: PlAccount[]): ProfitLossSummary {
  const sum = (t: string) =>
    round2(
      rows
        .filter((r) => r.accountType === t)
        .reduce((acc, r) => acc + Number(r.amount || 0), 0),
    );

  const pendapatan = round2(sum("REVENUE") + sum("OTHER_INCOME"));
  const hpp = sum("COST_OF_GOOD_SOLD");
  const beban = round2(sum("EXPENSE") + sum("OTHER_EXPENSE"));

  return {
    penjualan: pendapatan,
    hpp,
    labaKotor: round2(pendapatan - hpp),
    beban,
    labaBersih: round2(pendapatan - hpp - beban),
  };
}

export interface AgingBucket {
  label: string;
  total: number;
  invoices: Array<Record<string, unknown>>;
}

/** Kelompokkan faktur belum lunas berdasarkan umur jatuh temponya. */
export function bucketAging(
  invoices: Array<Record<string, unknown>>,
  asOf: Date,
): AgingBucket[] {
  const buckets: AgingBucket[] = [
    { label: "Belum jatuh tempo", total: 0, invoices: [] },
    { label: "Lewat 1-30 hari", total: 0, invoices: [] },
    { label: "Lewat 31-60 hari", total: 0, invoices: [] },
    { label: "Lewat 61-90 hari", total: 0, invoices: [] },
    { label: "Lewat lebih dari 90 hari", total: 0, invoices: [] },
    { label: "Tanggal jatuh tempo tidak terbaca", total: 0, invoices: [] },
  ];

  for (const inv of invoices) {
    const amount = round2(Number(inv.totalAmount || 0));
    const rawDue = String(inv.dueDate ?? inv.dueDateView ?? "").trim();
    let due: Date | null = null;
    try {
      due = rawDue ? parseDateInput(rawDue) : null;
    } catch {
      due = null;
    }

    let index: number;
    if (!due) {
      index = 5;
    } else {
      const age = diffDays(due, asOf);
      if (age <= 0) index = 0;
      else if (age <= 30) index = 1;
      else if (age <= 60) index = 2;
      else if (age <= 90) index = 3;
      else index = 4;
    }

    const bucket = buckets[index];
    if (!bucket) continue;
    bucket.total = round2(bucket.total + amount);
    bucket.invoices.push(inv);
  }

  return buckets;
}

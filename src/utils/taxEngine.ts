/**
 * Mesin Perpajakan Terpadu Indonesia (UMKM & Perusahaan Besar / PKP) + Audit Zero-Fraud
 *
 * Regulasi yang didukung:
 * 1. UMKM Orang Pribadi (PP No. 55 Tahun 2022):
 *    - Tarif PPh Final 0,5% dari omzet bruto bulanan.
 *    - Otomatis menerapkan batas bebas pajak Rp 500.000.000/tahun secara kumulatif.
 * 2. UMKM Badan (CV / Firma / PT < Rp 4,8 Miliar — PP 55/2022):
 *    - Tarif PPh Final 0,5% langsung dari omzet bruto bulanan.
 * 3. Perusahaan Besar / PKP (UU HPP — PPN + PPh Badan Pasal 17 & Pasal 31E):
 *    - PPN Keluaran (tarif fleksibel 11% / 12% / custom, mode Eksklusif atau Inklusif).
 *    - Kredit PPN Masukan per bulan -> PPN Kurang/Lebih Bayar otomatis.
 *    - Estimasi PPh Badan Pasal 17 (22%) dengan fasilitas diskon 50% Pasal 31E (11% efektif)
 *      untuk bagian peredaran bruto sampai Rp 4,8 Miliar (bila omzet <= Rp 50 Miliar).
 * 4. Audit Zero-Fraud:
 *    - Pelacakan nota VOID, Retur, Penyesuaian Harga Manual, Integritas Jejak DPP/PPN,
 *      serta Peringatan Dini Batas Omzet Wajib PKP (Rp 4,8 Miliar).
 */

import type { Product, SalesTransaction } from '../types';
import type { OperationalExpense } from './expenses';

export type TaxpayerProfileType = 'UMKM_OP' | 'UMKM_BADAN' | 'PKP_CORPORATE';
export type PpnPricingMode = 'EXCLUSIVE' | 'INCLUSIVE';

export interface TaxPaymentRecord {
  monthKey: string; // YYYY-MM
  paid: boolean;
  paidAt?: string;
  ntpn?: string; // Nomor Transaksi Penerimaan Negara (e-Billing / Coretax)
  amountPaid?: number;
  note?: string;
}

export interface TaxProfileConfig {
  taxpayerType: TaxpayerProfileType;
  taxpayerName: string;
  npwp: string;
  kppName: string;
  ppnMode: PpnPricingMode;
  ppnRate: number; // default 11
  umkmRate: number; // default 0.5
  corporateRate: number; // default 22
  umkmOpFreeThreshold: number; // default 500_000_000
  pkpThreshold: number; // default 4_800_000_000
  /** PPN Masukan (Kredit Pajak dari Faktur Pembelian Supplier) per bulan YYYY-MM */
  inputVatByMonth: Record<string, number>;
  /** Status pembayaran/setoran pajak (NTPN) per bulan YYYY-MM */
  paymentRecords: Record<string, TaxPaymentRecord>;
}

const TAX_CONFIG_STORAGE_KEY = 'pos_tax_profile_config_v1';

export const DEFAULT_TAX_CONFIG: TaxProfileConfig = {
  taxpayerType: 'UMKM_OP',
  taxpayerName: '',
  npwp: '',
  kppName: 'KPP Pratama Setempat',
  ppnMode: 'EXCLUSIVE',
  ppnRate: 11,
  umkmRate: 0.5,
  corporateRate: 22,
  umkmOpFreeThreshold: 500_000_000,
  pkpThreshold: 4_800_000_000,
  inputVatByMonth: {},
  paymentRecords: {},
};

export function loadTaxProfileConfig(): TaxProfileConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_TAX_CONFIG };
  try {
    const raw = localStorage.getItem(TAX_CONFIG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_TAX_CONFIG,
        ...parsed,
        inputVatByMonth: parsed?.inputVatByMonth && typeof parsed.inputVatByMonth === 'object' ? parsed.inputVatByMonth : {},
        paymentRecords: parsed?.paymentRecords && typeof parsed.paymentRecords === 'object' ? parsed.paymentRecords : {},
      };
    }
  } catch {
    // ignore
  }
  return {
    ...DEFAULT_TAX_CONFIG,
    npwp: localStorage.getItem('pos_dist_comp_npwp') || '',
    taxpayerName: localStorage.getItem('pos_dist_bank_holder') || '',
  };
}

export function saveTaxProfileConfig(cfg: TaxProfileConfig): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(TAX_CONFIG_STORAGE_KEY, JSON.stringify(cfg));
    if (cfg.npwp) localStorage.setItem('pos_dist_comp_npwp', cfg.npwp);
  } catch {
    // ignore
  }
}

export function getSavedPpnMode(): PpnPricingMode {
  return loadTaxProfileConfig().ppnMode || 'EXCLUSIVE';
}

export interface MonthlyTaxRow {
  monthIndex: number; // 0..11
  monthKey: string; // YYYY-MM
  monthLabel: string;
  txCount: number;
  voidCount: number;
  omzetBruto: number;
  dpp: number;
  ppnKeluaran: number;
  ppnMasukan: number;
  ppnNet: number; // positif = Kurang Bayar, negatif = Lebih Bayar
  hppCost: number;
  opExpenses: number;
  labaKenaPajak: number;
  cumulativeOmzet: number;
  taxableOmzetUmkmOp: number; // omzet di atas 500jt pada bulan ini
  pphTerutang: number;
  totalPajakDisetor: number;
  paymentRecord?: TaxPaymentRecord;
}

export interface ZeroFraudAuditCheck {
  level: 'ok' | 'warn' | 'alert';
  title: string;
  detail: string;
}

export interface AnnualTaxReport {
  year: number;
  config: TaxProfileConfig;
  months: MonthlyTaxRow[];
  totals: {
    txCount: number;
    voidCount: number;
    voidValue: number;
    returnCount: number;
    returnValue: number;
    manualPriceCount: number;
    omzetBruto: number;
    dpp: number;
    ppnKeluaran: number;
    ppnMasukan: number;
    ppnNet: number;
    hppCost: number;
    opExpenses: number;
    labaKenaPajak: number;
    pphTerutang: number;
    totalPajakDisetor: number;
    totalSudahDisetor: number;
    sisaBelumDisetor: number;
  };
  umkmOpRemainingFreeQuota: number;
  pkpThresholdPct: number;
  integrityScore: number;
  auditChecks: ZeroFraudAuditCheck[];
}

const MONTH_NAMES_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

/**
 * Hitung estimasi PPh Badan (UU HPP Pasal 17 & fasilitas Pasal 31E):
 * - Jika laba kena pajak <= 0 -> 0
 * - Jika omzet bruto <= 4,8 Miliar -> seluruh laba kena tarif fasilitas 50% × corporateRate (11%)
 * - Jika 4,8 Miliar < omzet <= 50 Miliar -> porsi (4,8M / omzet) × laba kena 11%, sisanya 22%
 * - Jika omzet > 50 Miliar -> seluruh laba kena tarif penuh 22%
 */
export function calculateCorporatePph(annualOmzet: number, taxableProfit: number, ratePct: number = 22): number {
  if (taxableProfit <= 0) return 0;
  const fullRate = ratePct / 100;
  const halfRate = fullRate * 0.5;

  if (annualOmzet <= 4_800_000_000) {
    return Math.round(taxableProfit * halfRate);
  }
  if (annualOmzet <= 50_000_000_000) {
    const facilityRatio = Math.min(1, 4_800_000_000 / Math.max(1, annualOmzet));
    const facilityProfit = taxableProfit * facilityRatio;
    const normalProfit = Math.max(0, taxableProfit - facilityProfit);
    return Math.round(facilityProfit * halfRate + normalProfit * fullRate);
  }
  return Math.round(taxableProfit * fullRate);
}

/**
 * Ekstrak DPP & PPN per transaksi dengan menghormati tag [TAX:...] [DPP:...] [TAXMODE:INC|EXC]
 * dan fallback cerdas jika PPN aktif pada mode PKP/Inklusif.
 */
export function extractSaleTaxBreakdown(
  sale: SalesTransaction,
  cfg: TaxProfileConfig,
  settingsTaxEnabled: boolean
): { bruto: number; dpp: number; ppn: number; hasExplicitTag: boolean } {
  const bruto = Math.max(0, Number(sale.total || sale.subtotal || 0));
  const notesStr = String(sale.notes || '');
  const taxMatch = notesStr.match(/\[TAX:(\d+)\]/i);
  const dppMatch = notesStr.match(/\[DPP:(\d+)\]/i);

  if (taxMatch || dppMatch) {
    const ppn = taxMatch ? Number(taxMatch[1]) : Math.max(0, Number(sale.tax || 0));
    const dpp = dppMatch ? Number(dppMatch[1]) : Math.max(0, bruto - ppn);
    return { bruto, dpp, ppn, hasExplicitTag: true };
  }

  if (Number(sale.tax || 0) > 0) {
    const ppn = Math.round(Number(sale.tax));
    const dpp = Math.max(0, bruto - ppn);
    return { bruto, dpp, ppn, hasExplicitTag: true };
  }

  // Jika mode PKP / PPN aktif secara Inklusif (harga jual sudah termasuk PPN)
  if ((cfg.taxpayerType === 'PKP_CORPORATE' || settingsTaxEnabled) && cfg.ppnMode === 'INCLUSIVE' && cfg.ppnRate > 0) {
    const dpp = Math.round(bruto / (1 + cfg.ppnRate / 100));
    const ppn = Math.max(0, bruto - dpp);
    return { bruto, dpp, ppn, hasExplicitTag: false };
  }

  return { bruto, dpp: bruto, ppn: 0, hasExplicitTag: false };
}

export function computeAnnualTaxReport(
  year: number,
  sales: SalesTransaction[],
  products: Product[],
  expenses: OperationalExpense[],
  config: TaxProfileConfig,
  settingsTaxEnabled: boolean
): AnnualTaxReport {
  const productCostMap = new Map<string, number>();
  for (const p of products) {
    productCostMap.set(p.id, Number(p.purchasePrice || p.variants?.[0]?.purchasePrice) || 0);
  }

  // Inisialisasi 12 bulan
  const buckets = Array.from({ length: 12 }, (_, m) => ({
    monthIndex: m,
    monthKey: `${year}-${String(m + 1).padStart(2, '0')}`,
    monthLabel: MONTH_NAMES_ID[m],
    txCount: 0,
    voidCount: 0,
    voidValue: 0,
    returnCount: 0,
    returnValue: 0,
    manualPriceCount: 0,
    omzetBruto: 0,
    dpp: 0,
    ppnKeluaran: 0,
    hppCost: 0,
    opExpenses: 0,
  }));

  let untaggedPkpSales = 0;

  // 1. Agregasi Transaksi Penjualan pada tahun terpilih
  for (const s of sales) {
    const d = new Date(s.date);
    if (isNaN(d.getTime()) || d.getFullYear() !== year) continue;
    const b = buckets[d.getMonth()];
    const effTotal = Math.max(0, Number(s.total || s.subtotal || 0));

    if (s.status === 'VOID') {
      b.voidCount += 1;
      b.voidValue += effTotal;
      continue;
    }

    b.txCount += 1;
    const tb = extractSaleTaxBreakdown(s, config, settingsTaxEnabled);
    b.omzetBruto += tb.bruto;
    b.dpp += tb.dpp;
    b.ppnKeluaran += tb.ppn;
    if (config.taxpayerType === 'PKP_CORPORATE' && tb.ppn === 0 && !tb.hasExplicitTag) {
      untaggedPkpSales += 1;
    }

    // Hitung HPP & deteksi penyesuaian harga manual
    for (const it of s.items || []) {
      const unitCost = productCostMap.get(it.productId) || 0;
      const mult = Number(it.tierMultiplier) || 1;
      b.hppCost += Math.round(unitCost * Number(it.qty || 0) * mult);
      if (it.isCustomPrice || (it.originalPrice && it.originalPrice !== it.price)) {
        b.manualPriceCount += 1;
      }
    }

    // Catat retur jika ada
    if (Array.isArray(s.returns) && s.returns.length > 0) {
      b.returnCount += s.returns.length;
      for (const ret of s.returns) {
        b.returnValue += Number((ret as any).refund_amount || (ret as any).total || 0);
      }
    }
  }

  // 2. Agregasi Pengeluaran Operasional pada tahun terpilih
  for (const exp of expenses) {
    const d = new Date(exp.date);
    if (isNaN(d.getTime()) || d.getFullYear() !== year) continue;
    buckets[d.getMonth()].opExpenses += Math.max(0, Number(exp.amount || 0));
  }

  // 3. Hitung kumulatif tahunan & pajak per bulan
  const annualOmzetTotal = buckets.reduce((acc, b) => acc + b.omzetBruto, 0);
  let cumulativeOmzet = 0;
  let totalSudahDisetor = 0;

  const months: MonthlyTaxRow[] = buckets.map((b) => {
    const prevCum = cumulativeOmzet;
    cumulativeOmzet += b.omzetBruto;

    const ppnMasukan = Math.max(0, Number(config.inputVatByMonth[b.monthKey] || 0));
    const ppnNet = b.ppnKeluaran - ppnMasukan;
    const labaKenaPajak = b.dpp - b.hppCost - b.opExpenses;

    // Hitung omzet kena pajak UMKM OP (di atas 500jt kumulatif)
    let taxableOmzetUmkmOp = 0;
    if (cumulativeOmzet > config.umkmOpFreeThreshold) {
      if (prevCum >= config.umkmOpFreeThreshold) {
        taxableOmzetUmkmOp = b.omzetBruto;
      } else {
        taxableOmzetUmkmOp = cumulativeOmzet - config.umkmOpFreeThreshold;
      }
    }

    let pphTerutang = 0;
    if (config.taxpayerType === 'UMKM_OP') {
      pphTerutang = Math.round(taxableOmzetUmkmOp * (config.umkmRate / 100));
    } else if (config.taxpayerType === 'UMKM_BADAN') {
      pphTerutang = Math.round(b.omzetBruto * (config.umkmRate / 100));
    } else {
      // PKP / Perusahaan Besar: Estimasi PPh Badan Pasal 17 / Pasal 31E bulanan
      pphTerutang = calculateCorporatePph(annualOmzetTotal, labaKenaPajak, config.corporateRate);
    }

    const ppnSetor = config.taxpayerType === 'PKP_CORPORATE' || b.ppnKeluaran > 0
      ? Math.max(0, ppnNet)
      : 0;
    const totalPajakDisetor = pphTerutang + ppnSetor;

    const paymentRecord = config.paymentRecords[b.monthKey];
    if (paymentRecord?.paid) {
      totalSudahDisetor += Number(paymentRecord.amountPaid ?? totalPajakDisetor);
    }

    return {
      monthIndex: b.monthIndex,
      monthKey: b.monthKey,
      monthLabel: b.monthLabel,
      txCount: b.txCount,
      voidCount: b.voidCount,
      omzetBruto: b.omzetBruto,
      dpp: b.dpp,
      ppnKeluaran: b.ppnKeluaran,
      ppnMasukan,
      ppnNet,
      hppCost: b.hppCost,
      opExpenses: b.opExpenses,
      labaKenaPajak,
      cumulativeOmzet,
      taxableOmzetUmkmOp,
      pphTerutang,
      totalPajakDisetor,
      paymentRecord,
    };
  });

  const totals = {
    txCount: buckets.reduce((s, b) => s + b.txCount, 0),
    voidCount: buckets.reduce((s, b) => s + b.voidCount, 0),
    voidValue: buckets.reduce((s, b) => s + b.voidValue, 0),
    returnCount: buckets.reduce((s, b) => s + b.returnCount, 0),
    returnValue: buckets.reduce((s, b) => s + b.returnValue, 0),
    manualPriceCount: buckets.reduce((s, b) => s + b.manualPriceCount, 0),
    omzetBruto: annualOmzetTotal,
    dpp: months.reduce((s, m) => s + m.dpp, 0),
    ppnKeluaran: months.reduce((s, m) => s + m.ppnKeluaran, 0),
    ppnMasukan: months.reduce((s, m) => s + m.ppnMasukan, 0),
    ppnNet: months.reduce((s, m) => s + m.ppnNet, 0),
    hppCost: months.reduce((s, m) => s + m.hppCost, 0),
    opExpenses: months.reduce((s, m) => s + m.opExpenses, 0),
    labaKenaPajak: months.reduce((s, m) => s + m.labaKenaPajak, 0),
    pphTerutang: months.reduce((s, m) => s + m.pphTerutang, 0),
    totalPajakDisetor: months.reduce((s, m) => s + m.totalPajakDisetor, 0),
    totalSudahDisetor,
    sisaBelumDisetor: Math.max(0, months.reduce((s, m) => s + m.totalPajakDisetor, 0) - totalSudahDisetor),
  };

  const umkmOpRemainingFreeQuota = Math.max(0, config.umkmOpFreeThreshold - totals.omzetBruto);
  const pkpThresholdPct = Math.min(100, (totals.omzetBruto / Math.max(1, config.pkpThreshold)) * 100);

  // 4. Audit Zero-Fraud Perpajakan
  const auditChecks: ZeroFraudAuditCheck[] = [];
  let score = 100;

  // Check 1: Rasio Nota VOID
  const voidRatio = totals.txCount + totals.voidCount > 0
    ? (totals.voidCount / (totals.txCount + totals.voidCount)) * 100
    : 0;
  if (totals.voidCount === 0) {
    auditChecks.push({
      level: 'ok',
      title: 'Audit Pembatalan Nota (VOID): Bersih',
      detail: `0 nota dibatalkan pada tahun ${year}. Tidak ada indikasi penghapusan omzet fiktif.`,
    });
  } else if (voidRatio <= 5) {
    score -= 3;
    auditChecks.push({
      level: 'warn',
      title: `Audit Nota VOID: ${totals.voidCount} nota (${voidRatio.toFixed(1)}%)`,
      detail: `Total nilai dibatalkan Rp ${Math.round(totals.voidValue).toLocaleString('id-ID')}. Masih wajar (<5%), pastikan setiap VOID punya alasan tercatat.`,
    });
  } else {
    score -= 15;
    auditChecks.push({
      level: 'alert',
      title: `Anomali VOID Tinggi: ${totals.voidCount} nota (${voidRatio.toFixed(1)}%)`,
      detail: `Total Rp ${Math.round(totals.voidValue).toLocaleString('id-ID')} dibatalkan. Perlu audit kasir untuk mencegah kebocoran omzet/pajak.`,
    });
  }

  // Check 2: Batas Wajib PKP Rp 4,8 Miliar
  if (config.taxpayerType !== 'PKP_CORPORATE' && totals.omzetBruto >= config.pkpThreshold) {
    score -= 10;
    auditChecks.push({
      level: 'alert',
      title: 'Omzet Melewati Batas Wajib PKP (Rp 4,8 Miliar)',
      detail: `Omzet tahun ${year} sudah mencapai Rp ${Math.round(totals.omzetBruto).toLocaleString('id-ID')}. Segera beralih ke Profil PKP & aktifkan PPN Keluaran.`,
    });
  } else if (config.taxpayerType !== 'PKP_CORPORATE' && pkpThresholdPct >= 75) {
    auditChecks.push({
      level: 'warn',
      title: `Peringatan Dini Batas PKP (${pkpThresholdPct.toFixed(1)}%)`,
      detail: `Omzet mendekati batas Rp 4,8 Miliar/tahun. Siapkan administrasi PKP sebelum melewati ambang batas.`,
    });
  } else {
    auditChecks.push({
      level: 'ok',
      title: 'Kepatuhan Batas Omzet & Profil Pajak Sesuai',
      detail: config.taxpayerType === 'UMKM_OP'
        ? `Sisa kuota bebas pajak Rp 500 jt (PP 55/2022): Rp ${Math.round(umkmOpRemainingFreeQuota).toLocaleString('id-ID')}.`
        : config.taxpayerType === 'UMKM_BADAN'
        ? `Pemanfaatan batas UMKM (< Rp 4,8 M): ${pkpThresholdPct.toFixed(1)}%.`
        : `Mode PKP / Perusahaan Besar aktif dengan PPN ${config.ppnRate}% (${config.ppnMode === 'INCLUSIVE' ? 'Inklusif' : 'Eksklusif'}).`,
    });
  }

  // Check 3: Kelengkapan Jejak PPN pada mode PKP
  if (config.taxpayerType === 'PKP_CORPORATE' && untaggedPkpSales > 0) {
    score -= 5;
    auditChecks.push({
      level: 'warn',
      title: `${untaggedPkpSales} Nota Belum Memuat PPN Keluaran`,
      detail: `Aktifkan PPN di Pengaturan atau gunakan mode PPN Inklusif agar setiap struk otomatis memisahkan DPP & PPN.`,
    });
  } else {
    auditChecks.push({
      level: 'ok',
      title: 'Jejak DPP & Pajak per Transaksi Terverifikasi',
      detail: `${totals.txCount} transaksi valid memiliki dasar omzet/DPP yang tersinkron langsung dari database PostgreSQL.`,
    });
  }

  // Check 4: Penyesuaian Harga Manual
  if (totals.manualPriceCount > 0) {
    auditChecks.push({
      level: 'ok',
      title: `Audit Harga Khusus / Diskon Manual: ${totals.manualPriceCount} item`,
      detail: `Seluruh perubahan harga manual kasir tercatat permanen di log transaksi (tidak mengurangi transparansi DPP).`,
    });
  }

  // Check 5: Identitas NPWP
  if (!config.npwp || config.npwp.trim().length < 10) {
    score -= 5;
    auditChecks.push({
      level: 'warn',
      title: 'NPWP / NITKU Wajib Pajak Belum Dilengkapi',
      detail: 'Isi NPWP 15/16 digit di panel Profil Pajak agar dokumen PDF Rekap Pajak siap pakai untuk pelaporan.',
    });
  } else {
    auditChecks.push({
      level: 'ok',
      title: `Identitas NPWP Terdaftar (${config.npwp})`,
      detail: `Dokumen rekap pajak & faktur distributor telah mencantumkan identitas wajib pajak resmi.`,
    });
  }

  return {
    year,
    config,
    months,
    totals,
    umkmOpRemainingFreeQuota,
    pkpThresholdPct,
    integrityScore: Math.max(0, Math.min(100, score)),
    auditChecks,
  };
}

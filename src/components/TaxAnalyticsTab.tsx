import React, { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  ShieldCheck, FileText, Download, CheckCircle2, AlertTriangle,
  Building2, UserCheck, Landmark, Settings2, Receipt, BadgeCheck, X
} from 'lucide-react';
import type { Product, SalesTransaction } from '../types';
import type { OperationalExpense } from '../utils/expenses';
import { useSettingsStore } from '../store/useSettingsStore';
import {
  loadTaxProfileConfig,
  saveTaxProfileConfig,
  computeAnnualTaxReport,
  extractSaleTaxBreakdown,
  type TaxProfileConfig,
  type TaxpayerProfileType,
  type PpnPricingMode,
  type MonthlyTaxRow,
} from '../utils/taxEngine';

interface Props {
  sales: SalesTransaction[];
  products: Product[];
  expenses: OperationalExpense[];
}

const formatIDR = (n: number) => 'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');

export const TaxAnalyticsTab: React.FC<Props> = ({ sales, products, expenses }) => {
  const { appName, taxEnabled, taxRate, saveSettings } = useSettingsStore();

  const [config, setConfig] = useState<TaxProfileConfig>(() => {
    const loaded = loadTaxProfileConfig();
    return {
      ...loaded,
      taxpayerName: loaded.taxpayerName || appName || 'Usaha Saya',
      ppnRate: taxRate || loaded.ppnRate || 11,
    };
  });

  // Tahun pajak tersedia dari transaksi + tahun berjalan
  const availableYears = useMemo(() => {
    const yrs = new Set<number>([new Date().getFullYear()]);
    for (const s of sales) {
      const y = new Date(s.date).getFullYear();
      if (y >= 2020 && y <= 2035) yrs.add(y);
    }
    return Array.from(yrs).sort((a, b) => b - a);
  }, [sales]);

  const [selectedYear, setSelectedYear] = useState<number>(() => availableYears[0] || new Date().getFullYear());
  const [onlyActiveMonths, setOnlyActiveMonths] = useState<boolean>(false);
  const [showConfigPanel, setShowConfigPanel] = useState<boolean>(false);
  const [ntpnModalRow, setNtpnModalRow] = useState<MonthlyTaxRow | null>(null);
  const [ntpnInput, setNtpnInput] = useState<string>('');
  const [ntpnDate, setNtpnDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [ntpnNote, setNtpnNote] = useState<string>('');
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const updateConfig = (patch: Partial<TaxProfileConfig>, syncPosPpn?: { enabled?: boolean; rate?: number }) => {
    const next: TaxProfileConfig = { ...config, ...patch };
    setConfig(next);
    saveTaxProfileConfig(next);
    if (syncPosPpn) {
      const sPatch: any = {};
      if (syncPosPpn.enabled !== undefined) sPatch.taxEnabled = syncPosPpn.enabled;
      if (syncPosPpn.rate !== undefined) sPatch.taxRate = syncPosPpn.rate;
      if (patch.npwp !== undefined) sPatch.companyNpwp = patch.npwp;
      if (Object.keys(sPatch).length > 0) {
        void saveSettings(sPatch);
      }
    }
  };

  const handleSelectProfile = (type: TaxpayerProfileType) => {
    if (type === 'PKP_CORPORATE') {
      updateConfig({ taxpayerType: type }, { enabled: true, rate: config.ppnRate || 11 });
      setToastMsg('Profil Perusahaan Besar / PKP aktif — PPN Kasir otomatis diaktifkan.');
    } else {
      updateConfig({ taxpayerType: type }, { enabled: false });
      setToastMsg(
        type === 'UMKM_OP'
          ? 'Profil UMKM Orang Pribadi (PP 55/2022 • Bebas Pajak Rp 500 Juta) aktif.'
          : 'Profil UMKM Badan CV/PT (PPh Final 0,5%) aktif.'
      );
    }
    setTimeout(() => setToastMsg(null), 3500);
  };

  const report = useMemo(
    () => computeAnnualTaxReport(selectedYear, sales, products, expenses, config, taxEnabled),
    [selectedYear, sales, products, expenses, config, taxEnabled]
  );

  const handleUpdateInputVat = (monthKey: string, rawVal: string) => {
    const num = Math.max(0, parseInt(rawVal.replace(/\D/g, '') || '0', 10));
    updateConfig({
      inputVatByMonth: {
        ...config.inputVatByMonth,
        [monthKey]: num,
      },
    });
  };

  const handleSaveNtpn = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ntpnModalRow) return;
    const nextRecords = {
      ...config.paymentRecords,
      [ntpnModalRow.monthKey]: {
        monthKey: ntpnModalRow.monthKey,
        paid: true,
        paidAt: ntpnDate,
        ntpn: ntpnInput.trim() || 'TERCATAT-MANUAL',
        amountPaid: ntpnModalRow.totalPajakDisetor,
        note: ntpnNote.trim() || undefined,
      },
    };
    updateConfig({ paymentRecords: nextRecords });
    setToastMsg(`Setoran pajak ${ntpnModalRow.monthLabel} ${selectedYear} ditandai LUNAS (NTPN: ${ntpnInput.trim() || 'Manual'}).`);
    setTimeout(() => setToastMsg(null), 3500);
    setNtpnModalRow(null);
  };

  const handleUnmarkPaid = (monthKey: string) => {
    const nextRecords = { ...config.paymentRecords };
    delete nextRecords[monthKey];
    updateConfig({ paymentRecords: nextRecords });
  };

  const profileLabel =
    config.taxpayerType === 'UMKM_OP'
      ? 'UMKM Orang Pribadi (PP 55/2022 • 0,5% di atas Rp 500 Jt)'
      : config.taxpayerType === 'UMKM_BADAN'
      ? 'UMKM Badan CV/PT (PP 55/2022 • 0,5% Omzet)'
      : `Perusahaan Besar / PKP (PPN ${config.ppnRate}% ${config.ppnMode === 'INCLUSIVE' ? 'Inklusif' : 'Eksklusif'} + PPh Badan Pasal 31E)`;

  // Ekspor Kertas Kerja Pajak Excel 3 Sheet
  const handleExportTaxExcel = () => {
    const wb = XLSX.utils.book_new();

    // Sheet 1: Rekap Pajak Bulanan
    const monthlyRows = report.months.map((m) => ({
      'Bulan': `${m.monthLabel} ${selectedYear}`,
      'Jumlah Nota': m.txCount,
      'Nota VOID': m.voidCount,
      'Omzet Bruto (Rp)': m.omzetBruto,
      'DPP (Rp)': m.dpp,
      'Omzet Kumulatif (Rp)': m.cumulativeOmzet,
      'PPN Keluaran (Rp)': m.ppnKeluaran,
      'PPN Masukan (Rp)': m.ppnMasukan,
      'PPN Net Kurang/(Lebih) Bayar (Rp)': m.ppnNet,
      'Modal / HPP (Rp)': m.hppCost,
      'Biaya Operasional (Rp)': m.opExpenses,
      'Laba Kena Pajak (Rp)': m.labaKenaPajak,
      'PPh Terutang (Rp)': m.pphTerutang,
      'Total Pajak Disetor (Rp)': m.totalPajakDisetor,
      'Status Setor': m.paymentRecord?.paid ? 'SUDAH SETOR' : (m.totalPajakDisetor > 0 ? 'BELUM SETOR' : 'NIHIL'),
      'Kode NTPN': m.paymentRecord?.ntpn || '-',
      'Tgl Setor': m.paymentRecord?.paidAt || '-',
    }));
    const ws1 = XLSX.utils.json_to_sheet(monthlyRows);
    ws1['!cols'] = [
      { wch: 18 }, { wch: 12 }, { wch: 10 }, { wch: 18 }, { wch: 18 }, { wch: 20 },
      { wch: 16 }, { wch: 16 }, { wch: 22 }, { wch: 16 }, { wch: 18 }, { wch: 18 },
      { wch: 16 }, { wch: 18 }, { wch: 14 }, { wch: 22 }, { wch: 14 },
    ];
    XLSX.utils.book_append_sheet(wb, ws1, `Rekap Pajak ${selectedYear}`);

    // Sheet 2: Rincian Faktur Penjualan & DPP/PPN
    const yearSales = sales.filter((s) => new Date(s.date).getFullYear() === selectedYear);
    const invoiceRows = yearSales.map((s, idx) => {
      const tb = extractSaleTaxBreakdown(s, config, taxEnabled);
      return {
        'No': idx + 1,
        'No. Faktur / Invoice': s.id,
        'Tanggal': new Date(s.date).toLocaleString('id-ID'),
        'Pelanggan': s.customerName || 'Umum',
        'Kasir': s.employeeName || s.employeeId || '-',
        'Metode Bayar': s.paymentMethod || 'TUNAI',
        'Status Nota': s.status === 'VOID' ? 'VOID (BATAL)' : (s.paymentStatus || 'PAID'),
        'Omzet Bruto (Rp)': s.status === 'VOID' ? 0 : tb.bruto,
        'DPP (Rp)': s.status === 'VOID' ? 0 : tb.dpp,
        'PPN Keluaran (Rp)': s.status === 'VOID' ? 0 : tb.ppn,
      };
    });
    const ws2 = XLSX.utils.json_to_sheet(invoiceRows.length > 0 ? invoiceRows : [{ Info: `Belum ada transaksi di tahun ${selectedYear}` }]);
    ws2['!cols'] = [{ wch: 6 }, { wch: 24 }, { wch: 20 }, { wch: 22 }, { wch: 18 }, { wch: 14 }, { wch: 14 }, { wch: 18 }, { wch: 18 }, { wch: 16 }];
    XLSX.utils.book_append_sheet(wb, ws2, 'Rincian Faktur & DPP');

    // Sheet 3: Log Audit Zero-Fraud
    const auditRows = report.auditChecks.map((c, idx) => ({
      'No': idx + 1,
      'Status': c.level === 'ok' ? 'VALID / AMAN' : c.level === 'warn' ? 'PERHATIAN' : 'ANOMALI',
      'Pemeriksaan Zero-Fraud': c.title,
      'Keterangan': c.detail,
    }));
    const ws3 = XLSX.utils.json_to_sheet(auditRows);
    ws3['!cols'] = [{ wch: 6 }, { wch: 15 }, { wch: 36 }, { wch: 65 }];
    XLSX.utils.book_append_sheet(wb, ws3, 'Audit Zero-Fraud');

    XLSX.writeFile(wb, `Kertas_Kerja_Pajak_${(appName || 'POS_MART').replace(/\s+/g, '_')}_${selectedYear}.xlsx`);
  };

  // Download Rekap Pajak PDF Siap Cetak / Arsip DJP
  const handleDownloadTaxPdf = () => {
    const win = window.open('', '_blank', 'width=1024,height=760');
    if (!win) {
      alert('Izinkan pop-up browser untuk mencetak / menyimpan PDF Rekap Pajak.');
      return;
    }
    const rowsHtml = report.months
      .map(
        (m) => `
      <tr>
        <td><strong>${m.monthLabel}</strong></td>
        <td style="text-align:center">${m.txCount}</td>
        <td style="text-align:right">${formatIDR(m.omzetBruto)}</td>
        <td style="text-align:right">${formatIDR(m.dpp)}</td>
        <td style="text-align:right">${formatIDR(m.ppnKeluaran)}</td>
        <td style="text-align:right">${formatIDR(m.ppnMasukan)}</td>
        <td style="text-align:right"><strong>${formatIDR(m.pphTerutang)}</strong></td>
        <td style="text-align:right"><strong>${formatIDR(m.totalPajakDisetor)}</strong></td>
        <td style="text-align:center">${m.paymentRecord?.paid ? `LUNAS<br/><small>${m.paymentRecord.ntpn || ''}</small>` : (m.totalPajakDisetor > 0 ? 'BELUM' : 'NIHIL')}</td>
      </tr>`
      )
      .join('');

    win.document.write(`<!DOCTYPE html>
<html lang="id"><head><meta charset="utf-8"/>
<title>Rekap Pajak ${selectedYear} — ${config.taxpayerName || appName}</title>
<style>
  @page { size: A4 landscape; margin: 12mm; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; color: #0f172a; font-size: 11px; }
  h2 { margin: 0 0 4px 0; font-size: 17px; }
  .meta { display: flex; justify-content: space-between; border-bottom: 2px solid #0f172a; padding-bottom: 8px; margin-bottom: 12px; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 12px; }
  .kpi { border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 10px; background: #f8fafc; }
  .kpi .lbl { font-size: 9.5px; color: #64748b; font-weight: 700; text-transform: uppercase; }
  .kpi .val { font-size: 15px; font-weight: 900; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
  th { background: #0f172a; color: #fff; padding: 6px 7px; text-align: left; }
  td { border-bottom: 1px solid #e2e8f0; padding: 5px 7px; }
  tfoot td { background: #f1f5f9; font-weight: 800; border-top: 2px solid #0f172a; }
  .audit { margin-top: 12px; border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 12px; background: #f8fafc; font-size: 10px; }
</style></head><body>
  <div class="meta">
    <div>
      <h2>REKAPITULASI PAJAK USAHA TAHUN ${selectedYear}</h2>
      <div><strong>Wajib Pajak:</strong> ${config.taxpayerName || appName} &nbsp;|&nbsp; <strong>NPWP/NITKU:</strong> ${config.npwp || '-'} &nbsp;|&nbsp; <strong>KPP:</strong> ${config.kppName || '-'}</div>
      <div><strong>Skema Pajak:</strong> ${profileLabel}</div>
    </div>
    <div style="text-align:right">
      <div>Dicetak: ${new Date().toLocaleString('id-ID')}</div>
      <div><strong>Skor Integritas Zero-Fraud: ${report.integrityScore}/100</strong></div>
    </div>
  </div>
  <div class="kpis">
    <div class="kpi"><div class="lbl">Omzet Bruto ${selectedYear}</div><div class="val">${formatIDR(report.totals.omzetBruto)}</div></div>
    <div class="kpi"><div class="lbl">Total PPh Terutang</div><div class="val">${formatIDR(report.totals.pphTerutang)}</div></div>
    <div class="kpi"><div class="lbl">PPN Net (Keluaran - Masukan)</div><div class="val">${formatIDR(report.totals.ppnNet)}</div></div>
    <div class="kpi"><div class="lbl">Total Pajak Disetor</div><div class="val">${formatIDR(report.totals.totalPajakDisetor)}</div></div>
  </div>
  <table>
    <thead><tr>
      <th>Bulan</th><th style="text-align:center">Nota</th><th style="text-align:right">Omzet Bruto</th>
      <th style="text-align:right">DPP</th><th style="text-align:right">PPN Keluaran</th><th style="text-align:right">PPN Masukan</th>
      <th style="text-align:right">PPh Terutang</th><th style="text-align:right">Total Setor</th><th style="text-align:center">Status / NTPN</th>
    </tr></thead>
    <tbody>${rowsHtml}</tbody>
    <tfoot><tr>
      <td>TOTAL ${selectedYear}</td><td style="text-align:center">${report.totals.txCount}</td>
      <td style="text-align:right">${formatIDR(report.totals.omzetBruto)}</td><td style="text-align:right">${formatIDR(report.totals.dpp)}</td>
      <td style="text-align:right">${formatIDR(report.totals.ppnKeluaran)}</td><td style="text-align:right">${formatIDR(report.totals.ppnMasukan)}</td>
      <td style="text-align:right">${formatIDR(report.totals.pphTerutang)}</td><td style="text-align:right">${formatIDR(report.totals.totalPajakDisetor)}</td>
      <td style="text-align:center">Terbayar: ${formatIDR(report.totals.totalSudahDisetor)}</td>
    </tr></tfoot>
  </table>
  <div class="audit">
    <strong>Ringkasan Audit Zero-Fraud:</strong>
    ${report.auditChecks.map((c) => `<div>• <strong>[${c.level.toUpperCase()}] ${c.title}:</strong> ${c.detail}</div>`).join('')}
  </div>
  <script>window.onload = () => { window.print(); };</script>
</body></html>`);
    win.document.close();
  };

  const visibleMonths = useMemo(
    () => (onlyActiveMonths ? report.months.filter((m) => m.txCount > 0 || m.voidCount > 0 || m.totalPajakDisetor > 0 || m.ppnMasukan > 0) : report.months),
    [onlyActiveMonths, report.months]
  );
  const currentMonthKey = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: '4px', paddingBottom: '28px' }}>
      {toastMsg && (
        <div style={{
          background: '#ecfdf5', border: '1px solid #a7f3d0', color: '#065f46',
          padding: '10px 14px', borderRadius: '10px', fontSize: '12.5px', fontWeight: 700,
          display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0
        }}>
          <CheckCircle2 size={16} color="#059669" />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* HERO BANNER PROFIL PAJAK & AKSI CEPAT */}
      <div style={{
        background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)',
        borderRadius: '16px', padding: '18px 22px', color: '#ffffff',
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '14px', flexShrink: 0
      }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '11px', fontWeight: 800, background: '#16a34a', padding: '2px 9px', borderRadius: '999px', letterSpacing: '0.4px' }}>
              ZERO-FRAUD TAX ENGINE
            </span>
            <span style={{ fontSize: '11px', color: '#94a3b8', fontWeight: 600 }}>
              Mendukung UMKM (PP 55/2022) &amp; Perusahaan Besar / PKP (UU HPP)
            </span>
          </div>
          <h3 style={{ margin: '6px 0 2px 0', fontSize: '18px', fontWeight: 900 }}>
            Kalkulator &amp; Pembukuan Pajak Otomatis ({selectedYear})
          </h3>
          <div style={{ fontSize: '12px', color: '#cbd5e1' }}>
            Skema Aktif: <strong style={{ color: '#38bdf8' }}>{profileLabel}</strong>
            {config.npwp ? <> &nbsp;•&nbsp; NPWP: <strong>{config.npwp}</strong></> : null}
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <select
            value={selectedYear}
            onChange={(e) => setSelectedYear(Number(e.target.value))}
            style={{
              height: '36px', borderRadius: '9px', border: '1px solid #475569',
              background: '#1e293b', color: '#fff', padding: '0 28px 0 12px', fontSize: '12.5px', fontWeight: 800, cursor: 'pointer'
            }}
          >
            {availableYears.map((y) => <option key={y} value={y}>Tahun {y}</option>)}
          </select>

          <button
            type="button"
            onClick={() => setShowConfigPanel((v) => !v)}
            style={{
              height: '36px', padding: '0 13px', borderRadius: '9px', border: '1px solid #475569',
              background: showConfigPanel ? '#2563eb' : '#334155', color: '#fff', fontSize: '12px', fontWeight: 700,
              cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px'
            }}
          >
            <Settings2 size={14} /> {showConfigPanel ? 'Tutup Pengaturan' : 'Atur Profil & NPWP'}
          </button>

          <button
            type="button"
            onClick={handleDownloadTaxPdf}
            style={{
              height: '36px', padding: '0 13px', borderRadius: '9px', border: 'none',
              background: '#dc2626', color: '#fff', fontSize: '12px', fontWeight: 800,
              cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px'
            }}
          >
            <FileText size={14} /> Rekap PDF
          </button>

          <button
            type="button"
            onClick={handleExportTaxExcel}
            style={{
              height: '36px', padding: '0 13px', borderRadius: '9px', border: 'none',
              background: '#16a34a', color: '#fff', fontSize: '12px', fontWeight: 800,
              cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px'
            }}
          >
            <Download size={14} /> Excel Pajak (3 Sheet)
          </button>
        </div>
      </div>

      {/* PILIHAN CEPAT 3 SKEMA PAJAK (UMKM OP / UMKM BADAN / PERUSAHAAN BESAR PKP) */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '12px', flexShrink: 0 }}>
        {([
          {
            id: 'UMKM_OP' as TaxpayerProfileType,
            icon: <UserCheck size={18} />,
            title: 'UMKM Orang Pribadi',
            badge: 'PP 55/2022 • 0,5%',
            desc: 'Bebas pajak untuk omzet Rp 500 Juta pertama per tahun. Di atas Rp 500 Jt otomatis kena 0,5%.',
            accent: '#059669',
          },
          {
            id: 'UMKM_BADAN' as TaxpayerProfileType,
            icon: <Building2 size={18} />,
            title: 'UMKM Badan (CV / PT < 4,8M)',
            badge: 'PP 55/2022 • 0,5%',
            desc: 'Tarif PPh Final 0,5% langsung dari total omzet bruto bulanan tanpa batas bebas 500 jt.',
            accent: '#2563eb',
          },
          {
            id: 'PKP_CORPORATE' as TaxpayerProfileType,
            icon: <Landmark size={18} />,
            title: 'Perusahaan Besar / PKP',
            badge: 'PPN + PPh Badan 31E',
            desc: 'PPN Keluaran (Eksklusif/Inklusif) dikurangi PPN Masukan + Estimasi PPh Badan (11%–22%).',
            accent: '#7c3aed',
          },
        ]).map((opt) => {
          const active = config.taxpayerType === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => handleSelectProfile(opt.id)}
              style={{
                textAlign: 'left', padding: '14px 16px', borderRadius: '14px', cursor: 'pointer',
                border: active ? `2px solid ${opt.accent}` : '1px solid #e2e8f0',
                background: active ? '#f8fafc' : '#ffffff',
                boxShadow: active ? '0 4px 12px rgba(15,23,42,0.06)' : 'none',
                transition: 'all 0.15s ease'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: active ? opt.accent : '#334155', fontWeight: 800, fontSize: '13.5px' }}>
                  {opt.icon}
                  <span>{opt.title}</span>
                </div>
                <span style={{
                  fontSize: '10px', fontWeight: 800, padding: '2px 8px', borderRadius: '999px',
                  background: active ? opt.accent : '#f1f5f9', color: active ? '#fff' : '#475569'
                }}>
                  {opt.badge}
                </span>
              </div>
              <div style={{ fontSize: '11.5px', color: '#64748b', lineHeight: 1.45 }}>{opt.desc}</div>
            </button>
          );
        })}
      </div>

      {/* PANEL PENGATURAN DETAIL PROFIL & PPN */}
      {showConfigPanel && (
        <div style={{
          background: '#ffffff', border: '1.5px solid #bfdbfe', borderRadius: '14px', padding: '16px 18px',
          display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', flexShrink: 0
        }}>
          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>NAMA WAJIB PAJAK / PERUSAHAAN</label>
            <input
              type="text"
              value={config.taxpayerName}
              onChange={(e) => updateConfig({ taxpayerName: e.target.value })}
              placeholder="PT / CV / Nama Pemilik"
              style={{ width: '100%', height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '12.5px' }}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>NPWP / NITKU (15–16 DIGIT)</label>
            <input
              type="text"
              value={config.npwp}
              onChange={(e) => updateConfig({ npwp: e.target.value }, {})}
              placeholder="00.000.000.0-000.000"
              style={{ width: '100%', height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '12.5px', fontFamily: 'monospace' }}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>KANTOR PELAYANAN PAJAK (KPP)</label>
            <input
              type="text"
              value={config.kppName}
              onChange={(e) => updateConfig({ kppName: e.target.value })}
              placeholder="KPP Pratama Surabaya..."
              style={{ width: '100%', height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '12.5px' }}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>MODE PPN DI KASIR POS</label>
            <select
              value={config.ppnMode}
              onChange={(e) => updateConfig({ ppnMode: e.target.value as PpnPricingMode })}
              style={{ width: '100%', height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 8px', fontSize: '12.5px', background: '#fff' }}
            >
              <option value="EXCLUSIVE">Eksklusif (Harga Rak + PPN di Kasir)</option>
              <option value="INCLUSIVE">Inklusif (Harga Rak Sudah Termasuk PPN)</option>
            </select>
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>TARIF PPN (%) &amp; AKTIFKAN DI KASIR</label>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <input
                type="number"
                step="0.5"
                min={0}
                max={30}
                value={config.ppnRate}
                onChange={(e) => {
                  const val = Math.max(0, Number(e.target.value) || 0);
                  updateConfig({ ppnRate: val }, { rate: val });
                }}
                style={{ width: '76px', height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 8px', fontSize: '13px', fontWeight: 800 }}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: 700, color: '#0f172a', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={taxEnabled}
                  onChange={(e) => updateConfig({}, { enabled: e.target.checked, rate: config.ppnRate })}
                />
                PPN Kasir Aktif
              </label>
            </div>
          </div>
        </div>
      )}

      {/* 4 KARTU KPI PAJAK */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', flexShrink: 0 }}>
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '15px 16px' }}>
          <div style={{ fontSize: '11px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>
            OMZET BRUTO / DPP ({selectedYear})
          </div>
          <div style={{ fontSize: '21px', fontWeight: 900, color: '#0f172a', marginTop: '4px' }}>
            {formatIDR(report.totals.omzetBruto)}
          </div>
          <div style={{ fontSize: '11px', color: '#475569', marginTop: '4px' }}>
            {config.taxpayerType === 'UMKM_OP' ? (
              <>Sisa bebas pajak 500jt: <strong style={{ color: '#059669' }}>{formatIDR(report.umkmOpRemainingFreeQuota)}</strong></>
            ) : (
              <>DPP Netto: <strong>{formatIDR(report.totals.dpp)}</strong> ({report.totals.txCount} nota)</>
            )}
          </div>
          <div style={{ height: '5px', background: '#e2e8f0', borderRadius: '999px', marginTop: '8px', overflow: 'hidden' }}>
            <div style={{
              height: '100%',
              width: `${Math.min(100, config.taxpayerType === 'UMKM_OP' ? (report.totals.omzetBruto / Math.max(1, config.umkmOpFreeThreshold)) * 100 : report.pkpThresholdPct)}%`,
              background: report.pkpThresholdPct >= 90 ? '#dc2626' : '#2563eb'
            }} />
          </div>
        </div>

        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '15px 16px' }}>
          <div style={{ fontSize: '11px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>
            {config.taxpayerType === 'PKP_CORPORATE' ? 'EST. PPh BADAN (PASAL 31E)' : `PPh FINAL UMKM (${config.umkmRate}%)`}
          </div>
          <div style={{ fontSize: '21px', fontWeight: 900, color: '#2563eb', marginTop: '4px' }}>
            {formatIDR(report.totals.pphTerutang)}
          </div>
          <div style={{ fontSize: '11px', color: '#475569', marginTop: '4px' }}>
            {config.taxpayerType === 'PKP_CORPORATE'
              ? <>Laba Kena Pajak: <strong>{formatIDR(report.totals.labaKenaPajak)}</strong></>
              : <>Sudah disetor: <strong style={{ color: '#16a34a' }}>{formatIDR(report.totals.totalSudahDisetor)}</strong></>}
          </div>
        </div>

        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '15px 16px' }}>
          <div style={{ fontSize: '11px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>
            PPN KELUARAN − MASUKAN
          </div>
          <div style={{ fontSize: '21px', fontWeight: 900, color: report.totals.ppnNet > 0 ? '#7c3aed' : '#059669', marginTop: '4px' }}>
            {formatIDR(report.totals.ppnNet)}
          </div>
          <div style={{ fontSize: '11px', color: '#475569', marginTop: '4px' }}>
            Keluaran: <strong>{formatIDR(report.totals.ppnKeluaran)}</strong> • Masukan: <strong>{formatIDR(report.totals.ppnMasukan)}</strong>
          </div>
        </div>

        <div style={{
          background: report.integrityScore >= 90 ? '#ecfdf5' : '#fffbeb',
          border: `1.5px solid ${report.integrityScore >= 90 ? '#a7f3d0' : '#fde68a'}`,
          borderRadius: '14px', padding: '15px 16px'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', fontWeight: 800, color: report.integrityScore >= 90 ? '#047857' : '#b45309', textTransform: 'uppercase' }}>
            <ShieldCheck size={14} /> SKOR INTEGRITAS ZERO-FRAUD
          </div>
          <div style={{ fontSize: '22px', fontWeight: 900, color: report.integrityScore >= 90 ? '#059669' : '#d97706', marginTop: '4px' }}>
            {report.integrityScore} / 100
          </div>
          <div style={{ fontSize: '11px', color: '#475569', marginTop: '4px' }}>
            VOID: <strong>{report.totals.voidCount} nota</strong> • Sisa belum setor: <strong style={{ color: '#dc2626' }}>{formatIDR(report.totals.sisaBelumDisetor)}</strong>
          </div>
        </div>
      </div>

      {/* TABEL REKAP PAJAK 12 BULAN (SIAP SETOR e-BILLING / CORETAX DJP) */}
      <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', overflow: 'hidden', flexShrink: 0, boxShadow: '0 2px 8px rgba(15,23,42,0.03)' }}>
        <div style={{ padding: '12px 16px', borderBottom: '1px solid #f1f5f9', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', background: '#fafbfc' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800, fontSize: '13.5px', color: '#0f172a' }}>
            <Receipt size={16} color="#2563eb" />
            <span>Rekapitulasi Pajak Bulanan ({selectedYear}) — Siap Lapor e-Billing / Coretax DJP</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <div style={{ display: 'inline-flex', background: '#e2e8f0', borderRadius: '8px', padding: '2px', gap: '2px' }}>
              <button
                type="button"
                onClick={() => setOnlyActiveMonths(false)}
                style={{
                  border: 'none', borderRadius: '6px', padding: '4px 10px', fontSize: '11px', fontWeight: 700, cursor: 'pointer',
                  background: !onlyActiveMonths ? '#ffffff' : 'transparent', color: !onlyActiveMonths ? '#0f172a' : '#64748b'
                }}
              >
                Semua 12 Bulan
              </button>
              <button
                type="button"
                onClick={() => setOnlyActiveMonths(true)}
                style={{
                  border: 'none', borderRadius: '6px', padding: '4px 10px', fontSize: '11px', fontWeight: 700, cursor: 'pointer',
                  background: onlyActiveMonths ? '#ffffff' : 'transparent', color: onlyActiveMonths ? '#0f172a' : '#64748b'
                }}
              >
                Bulan Aktif Saja
              </button>
            </div>
          </div>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
            <thead>
              <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b', fontSize: '10.5px', textTransform: 'uppercase' }}>
                <th style={{ padding: '10px 14px', textAlign: 'left' }}>Bulan</th>
                <th style={{ padding: '10px 10px', textAlign: 'center' }}>Nota</th>
                <th style={{ padding: '10px 12px', textAlign: 'right' }}>Omzet Bruto</th>
                <th style={{ padding: '10px 12px', textAlign: 'right' }}>Kumulatif</th>
                {config.taxpayerType === 'PKP_CORPORATE' && (
                  <>
                    <th style={{ padding: '10px 10px', textAlign: 'right' }}>PPN Keluaran</th>
                    <th style={{ padding: '10px 10px', textAlign: 'right' }}>PPN Masukan (Input)</th>
                    <th style={{ padding: '10px 10px', textAlign: 'right' }}>PPN Net</th>
                  </>
                )}
                <th style={{ padding: '10px 12px', textAlign: 'right' }}>
                  {config.taxpayerType === 'PKP_CORPORATE' ? 'Est. PPh Badan' : `PPh Final ${config.umkmRate}%`}
                </th>
                <th style={{ padding: '10px 12px', textAlign: 'right' }}>Total Setor</th>
                <th style={{ padding: '10px 14px', textAlign: 'center' }}>Status &amp; NTPN</th>
              </tr>
            </thead>
            <tbody>
              {visibleMonths.length === 0 ? (
                <tr>
                  <td colSpan={config.taxpayerType === 'PKP_CORPORATE' ? 10 : 7} style={{ textAlign: 'center', padding: '24px', color: '#94a3b8', fontSize: '12.5px' }}>
                    Belum ada transaksi pada tahun {selectedYear}.
                  </td>
                </tr>
              ) : visibleMonths.map((m, idx) => {
                const isPaid = Boolean(m.paymentRecord?.paid);
                const isCurrentMonth = m.monthKey === currentMonthKey;
                const hasActivity = m.txCount > 0 || m.totalPajakDisetor > 0;
                return (
                  <tr
                    key={m.monthKey}
                    style={{
                      borderBottom: '1px solid #f1f5f9',
                      background: isCurrentMonth ? '#eff6ff' : (idx % 2 === 0 ? '#fff' : '#fafafa'),
                      opacity: hasActivity || isCurrentMonth ? 1 : 0.65
                    }}
                  >
                    <td style={{ padding: '10px 14px', fontWeight: 800, color: '#0f172a', whiteSpace: 'nowrap' }}>
                      <span>{m.monthLabel}</span>
                      {isCurrentMonth && (
                        <span style={{ marginLeft: '6px', fontSize: '9.5px', fontWeight: 800, background: '#2563eb', color: '#fff', padding: '1px 6px', borderRadius: '999px' }}>
                          BULAN INI
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '10px 10px', textAlign: 'center', fontWeight: 700, color: '#334155' }}>
                      {m.txCount}
                      {m.voidCount > 0 && <span style={{ color: '#dc2626', fontSize: '10px', marginLeft: '3px' }}>({m.voidCount}v)</span>}
                    </td>
                    <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 700, color: '#0f172a', whiteSpace: 'nowrap' }}>{formatIDR(m.omzetBruto)}</td>
                    <td style={{ padding: '10px 12px', textAlign: 'right', color: '#64748b', whiteSpace: 'nowrap' }}>{formatIDR(m.cumulativeOmzet)}</td>
                    {config.taxpayerType === 'PKP_CORPORATE' && (
                      <>
                        <td style={{ padding: '10px 10px', textAlign: 'right', fontWeight: 700, color: '#7c3aed', whiteSpace: 'nowrap' }}>{formatIDR(m.ppnKeluaran)}</td>
                        <td style={{ padding: '6px 10px', textAlign: 'right' }}>
                          <input
                            type="number"
                            min={0}
                            value={config.inputVatByMonth[m.monthKey] || ''}
                            onChange={(e) => handleUpdateInputVat(m.monthKey, e.target.value)}
                            placeholder="0"
                            style={{ width: '100px', height: '28px', borderRadius: '6px', border: '1px solid #cbd5e1', padding: '0 6px', fontSize: '11.5px', textAlign: 'right', fontWeight: 700 }}
                          />
                        </td>
                        <td style={{ padding: '10px 10px', textAlign: 'right', fontWeight: 800, color: m.ppnNet > 0 ? '#dc2626' : '#059669', whiteSpace: 'nowrap' }}>
                          {formatIDR(m.ppnNet)}
                        </td>
                      </>
                    )}
                    <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 800, color: '#2563eb', whiteSpace: 'nowrap' }}>{formatIDR(m.pphTerutang)}</td>
                    <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 900, color: '#0f172a', whiteSpace: 'nowrap' }}>{formatIDR(m.totalPajakDisetor)}</td>
                    <td style={{ padding: '10px 14px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                      {isPaid ? (
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                          <span style={{ background: '#dcfce7', color: '#15803d', fontSize: '10.5px', fontWeight: 800, padding: '2px 8px', borderRadius: '999px' }} title={`NTPN: ${m.paymentRecord?.ntpn || '-'}`}>
                            ✓ LUNAS {m.paymentRecord?.ntpn ? `(${m.paymentRecord.ntpn.slice(0, 8)})` : ''}
                          </span>
                          <button type="button" onClick={() => handleUnmarkPaid(m.monthKey)} title="Batalkan tanda lunas" style={{ border: 'none', background: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: '11px' }}>×</button>
                        </div>
                      ) : m.totalPajakDisetor > 0 ? (
                        <button
                          type="button"
                          onClick={() => {
                            setNtpnModalRow(m);
                            setNtpnInput('');
                            setNtpnNote('');
                          }}
                          style={{
                            background: '#eff6ff', border: '1px solid #bfdbfe', color: '#1d4ed8',
                            borderRadius: '7px', padding: '4px 10px', fontSize: '11px', fontWeight: 800, cursor: 'pointer'
                          }}
                        >
                          Catat Setor / NTPN
                        </button>
                      ) : (
                        <span style={{ fontSize: '11px', color: '#94a3b8', fontWeight: 700 }}>NIHIL (Rp 0)</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr style={{ background: '#f1f5f9', borderTop: '2px solid #cbd5e1', fontWeight: 900, color: '#0f172a' }}>
                <td style={{ padding: '11px 14px' }}>TOTAL {selectedYear}</td>
                <td style={{ padding: '11px 10px', textAlign: 'center' }}>{report.totals.txCount}</td>
                <td style={{ padding: '11px 12px', textAlign: 'right' }}>{formatIDR(report.totals.omzetBruto)}</td>
                <td style={{ padding: '11px 12px', textAlign: 'right', color: '#64748b' }}>—</td>
                {config.taxpayerType === 'PKP_CORPORATE' && (
                  <>
                    <td style={{ padding: '11px 10px', textAlign: 'right', color: '#7c3aed' }}>{formatIDR(report.totals.ppnKeluaran)}</td>
                    <td style={{ padding: '11px 10px', textAlign: 'right' }}>{formatIDR(report.totals.ppnMasukan)}</td>
                    <td style={{ padding: '11px 10px', textAlign: 'right', color: report.totals.ppnNet > 0 ? '#dc2626' : '#059669' }}>{formatIDR(report.totals.ppnNet)}</td>
                  </>
                )}
                <td style={{ padding: '11px 12px', textAlign: 'right', color: '#2563eb' }}>{formatIDR(report.totals.pphTerutang)}</td>
                <td style={{ padding: '11px 12px', textAlign: 'right' }}>{formatIDR(report.totals.totalPajakDisetor)}</td>
                <td style={{ padding: '11px 14px', textAlign: 'center', fontSize: '11px', color: '#059669' }}>
                  Terbayar: {formatIDR(report.totals.totalSudahDisetor)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      {/* PANEL AUDIT ZERO-FRAUD PERPAJAKAN */}
      <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px 18px', flexShrink: 0, boxShadow: '0 2px 8px rgba(15,23,42,0.03)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800, fontSize: '13.5px', color: '#0f172a' }}>
            <BadgeCheck size={17} color="#059669" />
            <span>Panel Audit Kepatuhan &amp; Anti-Fraud Perpajakan ({selectedYear})</span>
          </div>
          <span style={{
            fontSize: '11px', fontWeight: 800, padding: '3px 10px', borderRadius: '999px',
            background: report.integrityScore >= 90 ? '#dcfce7' : '#fef3c7',
            color: report.integrityScore >= 90 ? '#15803d' : '#b45309'
          }}>
            Skor Integritas: {report.integrityScore} / 100
          </span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '10px' }}>
          {report.auditChecks.map((c, idx) => {
            const bg = c.level === 'ok' ? '#f0fdf4' : c.level === 'warn' ? '#fffbeb' : '#fef2f2';
            const border = c.level === 'ok' ? '#bbf7d0' : c.level === 'warn' ? '#fde68a' : '#fecaca';
            const color = c.level === 'ok' ? '#166534' : c.level === 'warn' ? '#92400e' : '#991b1b';
            return (
              <div key={idx} style={{ background: bg, border: `1px solid ${border}`, borderRadius: '10px', padding: '10px 12px', display: 'flex', gap: '9px', alignItems: 'flex-start' }}>
                {c.level === 'ok' ? <CheckCircle2 size={16} color="#16a34a" style={{ flexShrink: 0, marginTop: '1px' }} /> : <AlertTriangle size={16} color={c.level === 'warn' ? '#d97706' : '#dc2626'} style={{ flexShrink: 0, marginTop: '1px' }} />}
                <div>
                  <div style={{ fontSize: '12px', fontWeight: 800, color }}>{c.title}</div>
                  <div style={{ fontSize: '11.5px', color: '#475569', marginTop: '2px', lineHeight: 1.4 }}>{c.detail}</div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* MODAL CATAT SETORAN PAJAK (NTPN) */}
      {ntpnModalRow && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10050, padding: '16px' }}>
          <form onSubmit={handleSaveNtpn} style={{ background: '#fff', borderRadius: '16px', width: '420px', maxWidth: '95vw', padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px', boxShadow: '0 20px 45px rgba(0,0,0,0.25)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#0f172a' }}>
                Catat Setoran Pajak — {ntpnModalRow.monthLabel} {selectedYear}
              </h4>
              <button type="button" onClick={() => setNtpnModalRow(null)} style={{ border: 'none', background: 'none', cursor: 'pointer', color: '#64748b' }}>
                <X size={18} />
              </button>
            </div>
            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '10px 12px', fontSize: '12.5px' }}>
              Nominal Pajak Disetor: <strong style={{ color: '#059669', fontSize: '15px' }}>{formatIDR(ntpnModalRow.totalPajakDisetor)}</strong>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>KODE NTPN (DARI BUKTI BAYAR e-BILLING / BANK)</label>
              <input
                type="text"
                value={ntpnInput}
                onChange={(e) => setNtpnInput(e.target.value)}
                placeholder="Contoh: 8A7B9C1234567890"
                style={{ width: '100%', height: '38px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '13px', fontFamily: 'monospace' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>TANGGAL SETOR</label>
              <input
                type="date"
                value={ntpnDate}
                onChange={(e) => setNtpnDate(e.target.value)}
                style={{ width: '100%', height: '38px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '12.5px' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>CATATAN (OPSIONAL)</label>
              <input
                type="text"
                value={ntpnNote}
                onChange={(e) => setNtpnNote(e.target.value)}
                placeholder="Bayar via m-Banking BCA / Coretax"
                style={{ width: '100%', height: '38px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '12.5px' }}
              />
            </div>
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '4px' }}>
              <button type="button" onClick={() => setNtpnModalRow(null)} style={{ padding: '9px 14px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#fff', fontWeight: 700, fontSize: '12.5px', cursor: 'pointer' }}>Batal</button>
              <button type="submit" style={{ padding: '9px 16px', borderRadius: '8px', border: 'none', background: '#059669', color: '#fff', fontWeight: 800, fontSize: '12.5px', cursor: 'pointer' }}>Simpan Bukti Setor</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export default TaxAnalyticsTab;

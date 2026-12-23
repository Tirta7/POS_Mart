import React, { useState } from 'react';
import { 
  FileSpreadsheet, Download, Upload, CheckCircle2, AlertCircle, 
  RefreshCw, ArrowDownCircle, ArrowUpCircle, Check, Database, Image as ImageIcon
} from 'lucide-react';
import { 
  exportMasterExcel, parseExcelFile, downloadExcelTemplate, 
  type ParsedImportData 
} from '../../utils/excelExportImport';
import { useInventoryStore } from '../../store/useInventoryStore';
import { useCustomerStore } from '../../store/useCustomerStore';
import { useSupplierStore } from '../../store/useSupplierStore';
import { useSalesStore } from '../../store/useSalesStore';
import { ensureAdminOtp } from '../../utils/adminOtp';

export const ExportImportSettings: React.FC = () => {
  const [isExporting, setIsExporting] = useState(false);
  const [exportSuccessMsg, setExportSuccessMsg] = useState<string | null>(null);

  // Full Backup & Restore (+ Gambar Produk, Varian, Visual AI, Bundle)
  const [includeHistoryBackup, setIncludeHistoryBackup] = useState(true);
  const [isBackingUpFull, setIsBackingUpFull] = useState(false);
  const [fullBackupMsg, setFullBackupMsg] = useState<string | null>(null);
  const [isRestoringFull, setIsRestoringFull] = useState(false);
  const [restoreFullResult, setRestoreFullResult] = useState<any>(null);
  const [restoreFullError, setRestoreFullError] = useState<string | null>(null);

  // Import states
  const [isParsing, setIsParsing] = useState(false);
  const [parsedData, setParsedData] = useState<ParsedImportData | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [importResult, setImportResult] = useState<any>(null);
  const [importError, setImportError] = useState<string | null>(null);

  // Refresh stores on import completion
  const { fetchProducts, fetchTransactions, fetchCategories } = useInventoryStore();
  const { fetchCustomers } = useCustomerStore();
  const { fetchSuppliers } = useSupplierStore();
  const { fetchSales } = useSalesStore();

  const handleDownloadFullBackup = async () => {
    try {
      setIsBackingUpFull(true);
      setFullBackupMsg(null);
      setRestoreFullError(null);
      const res = await fetch(`/api/saas/backup/full?includeHistory=${includeHistoryBackup ? 'true' : 'false'}`, {
        headers: { 'x-tenant-id': 'TID-DEMO-123' }
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Gagal membuat backup penuh' }));
        throw new Error(err.error || 'Gagal membuat backup penuh');
      }
      const prodCount = res.headers.get('X-Backup-Products') || '0';
      const imgCount = res.headers.get('X-Backup-Images') || '0';
      const aiCount = res.headers.get('X-Backup-VisualAI') || '0';
      const disp = res.headers.get('Content-Disposition') || '';
      const fnMatch = disp.match(/filename="([^"]+)"/);
      const filename = fnMatch ? fnMatch[1] : `POS_FullBackup_${new Date().toISOString().split('T')[0]}.posbackup.gz`;

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      const sizeMB = (blob.size / (1024 * 1024)).toFixed(2);
      setFullBackupMsg(`Backup Penuh "${filename}" (${sizeMB} MB) selesai! Berisi ${prodCount} produk, ${imgCount} foto produk/varian, dan ${aiCount} rekaman Visual AI.`);
    } catch (err: any) {
      setRestoreFullError('Gagal mengunduh Backup Penuh: ' + (err?.message || 'Error'));
    } finally {
      setIsBackingUpFull(false);
    }
  };

  const handleRestoreFullBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    const otpOk = await ensureAdminOtp({
      scope: 'DATA_MUTATION',
      actionLabel: `Pulihkan (Restore) Backup Penuh: ${file.name}`,
    });
    if (!otpOk) return;
    if (!confirm(`Pulihkan (Restore) Backup Penuh dari "${file.name}"?\n\nSemua produk, foto produk, varian, Visual AI, paket bundle, pelanggan, supplier, dan pengaturan toko akan disinkronkan ke PC ini (lisensi PC ini tetap aman).`)) {
      return;
    }
    try {
      setIsRestoringFull(true);
      setRestoreFullError(null);
      setRestoreFullResult(null);

      const arrayBuf = await file.arrayBuffer();
      const res = await fetch(`/api/saas/backup/restore?restoreHistory=${includeHistoryBackup ? 'true' : 'false'}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'x-tenant-id': 'TID-DEMO-123'
        },
        body: arrayBuf
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal memulihkan backup');

      setRestoreFullResult(data);
      await Promise.all([
        fetchProducts(),
        fetchCategories(),
        fetchCustomers(),
        fetchSuppliers(),
        fetchTransactions(),
        fetchSales()
      ]);
    } catch (err: any) {
      setRestoreFullError(err?.message || 'Gagal memulihkan file backup.');
    } finally {
      setIsRestoringFull(false);
    }
  };

  const handleExportAll = async () => {
    try {
      setIsExporting(true);
      setExportSuccessMsg(null);

      const res = await fetch('/api/saas/export/all', {
        headers: { 'x-tenant-id': 'TID-DEMO-123' }
      });

      if (!res.ok) {
        throw new Error('Gagal mengambil data lengkap dari server');
      }

      const fullData = await res.json();
      const savedName = exportMasterExcel(fullData);

      setExportSuccessMsg(`File Excel "${savedName}" berhasil diunduh ke perangkat Anda.`);
      setTimeout(() => setExportSuccessMsg(null), 8000);
    } catch (err: any) {
      console.error('Export failed:', err);
      alert('Gagal mengekspor data: ' + err.message);
    } finally {
      setIsExporting(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      setIsParsing(true);
      setImportError(null);
      setImportResult(null);

      const data = await parseExcelFile(file);
      setParsedData(data);
    } catch (err: any) {
      console.error('Parse excel failed:', err);
      setImportError('Gagal membaca file Excel. Pastikan format file adalah .xlsx atau .xls valid.');
      setParsedData(null);
    } finally {
      setIsParsing(false);
    }
  };

  const handleExecuteImport = async () => {
    if (!parsedData) return;
    const otpOk = await ensureAdminOtp({
      scope: 'DATA_MUTATION',
      actionLabel: `Import Excel Master Stok (${parsedData.products.length} Produk)`,
    });
    if (!otpOk) return;

    try {
      setIsImporting(true);
      setImportError(null);

      const payload = {
        products: parsedData.products,
        customers: parsedData.customers,
        suppliers: parsedData.suppliers,
        users: parsedData.users
      };

      const res = await fetch('/api/saas/import/master', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': 'TID-DEMO-123'
        },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const errJson = await res.json();
        throw new Error(errJson.error || 'Terjadi kesalahan saat menyimpan data import');
      }

      const result = await res.json();
      setImportResult(result);

      // Auto-refresh data stores
      await Promise.all([
        fetchProducts(),
        fetchCategories(),
        fetchCustomers(),
        fetchSuppliers(),
        fetchTransactions(),
        fetchSales()
      ]);

      setParsedData(null);
    } catch (err: any) {
      console.error('Import execute error:', err);
      setImportError(err.message || 'Gagal memproses import data.');
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>

      {/* =====================================================================
          BAGIAN 1: BACKUP & RESTORE PENUH (+ SEMUA FOTO PRODUK & VISUAL AI)
          ===================================================================== */}
      <div style={{
        background: 'linear-gradient(135deg, #f8faff 0%, #f0f9ff 100%)',
        border: '1.5px solid #bae6fd', borderRadius: '14px', padding: '18px 20px',
        display: 'flex', flexDirection: 'column', gap: '14px'
      }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '14px', flexWrap: 'wrap', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            <div style={{ width: '48px', height: '48px', borderRadius: '12px', background: '#0284c7', color: '#ffffff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <Database size={24} />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <h4 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#0f172a' }}>
                  Backup &amp; Restore Penuh (+ Semua Foto Produk, Varian &amp; Visual AI)
                </h4>
                <span style={{ background: '#dcfce7', color: '#166534', fontSize: '10.5px', fontWeight: 800, padding: '2px 8px', borderRadius: '999px' }}>
                  Pindah PC Docker Otomatis
                </span>
              </div>
              <p style={{ margin: '4px 0 0', fontSize: '12.5px', color: '#475569', lineHeight: 1.45 }}>
                Unduh 1 file arsip terkompresi (<code>.posbackup.gz</code>) berisi seluruh produk <b>beserta ratusan foto produk/varian, rekaman Visual AI, Paket Bundle, Expiry Date, Aturan Apriori, Pengeluaran Operasional, Buku Kas &amp; Rekening, &amp; Pengaturan</b>. Unggah di PC client Docker lain agar semua gambar &amp; data keuangan langsung muncul otomatis tanpa setting ulang.
              </p>
            </div>
          </div>
        </div>

        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', fontWeight: 700, color: '#334155', cursor: 'pointer', width: 'fit-content' }}>
          <input
            type="checkbox"
            checked={includeHistoryBackup}
            onChange={e => setIncludeHistoryBackup(e.target.checked)}
            style={{ width: '16px', height: '16px', accentColor: '#0284c7' }}
          />
          <span>Sertakan Riwayat Transaksi Kasir &amp; Mutasi Stok saat Backup / Restore</span>
        </label>

        {fullBackupMsg && (
          <div style={{ background: '#ecfdf5', border: '1px solid #86efac', borderRadius: '10px', padding: '11px 14px', display: 'flex', alignItems: 'center', gap: '10px', color: '#065f46', fontSize: '13px', fontWeight: 700 }}>
            <CheckCircle2 size={18} color="#059669" />
            <span>{fullBackupMsg}</span>
          </div>
        )}

        {restoreFullResult && (
          <div style={{ background: '#ecfdf5', border: '1px solid #86efac', borderRadius: '10px', padding: '12px 16px', color: '#065f46', fontSize: '13px' }}>
            <div style={{ fontWeight: 800, marginBottom: '4px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <CheckCircle2 size={18} color="#059669" /> Restore Backup Penuh Berhasil!
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', fontSize: '12.5px', fontWeight: 600 }}>
              <span>📦 {restoreFullResult.stats?.productsCreated || 0} Produk Baru / {restoreFullResult.stats?.productsUpdated || 0} Diperbarui</span>
              <span>🖼️ {restoreFullResult.stats?.imagesRestored || 0} Foto Produk Dipulihkan</span>
              <span>✨ {restoreFullResult.stats?.visualAiRestored || 0} Rekaman Visual AI</span>
              <span>🎁 {restoreFullResult.stats?.bundlesRestored || 0} Paket Bundle</span>
              {(restoreFullResult.stats?.transactionsRestored || 0) > 0 && (
                <span>🧾 {restoreFullResult.stats.transactionsRestored} Nota Transaksi</span>
              )}
            </div>
          </div>
        )}

        {restoreFullError && (
          <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '10px', padding: '11px 14px', display: 'flex', alignItems: 'center', gap: '10px', color: '#991b1b', fontSize: '13px', fontWeight: 600 }}>
            <AlertCircle size={18} color="#dc2626" />
            <span>{restoreFullError}</span>
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '12px' }}>
          <button
            type="button"
            disabled={isBackingUpFull}
            onClick={handleDownloadFullBackup}
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
              background: '#0284c7', color: '#ffffff', border: 'none', borderRadius: '10px',
              padding: '12px 16px', fontSize: '13.5px', fontWeight: 800, cursor: isBackingUpFull ? 'wait' : 'pointer',
              opacity: isBackingUpFull ? 0.75 : 1, boxShadow: '0 2px 6px rgba(2,132,199,0.22)'
            }}
          >
            {isBackingUpFull ? <RefreshCw size={16} className="animate-spin" /> : <ImageIcon size={16} />}
            <span>{isBackingUpFull ? 'Mengemas Semua Foto & Data...' : 'DOWNLOAD BACKUP PENUH (.posbackup.gz)'}</span>
          </button>

          <label style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
            background: '#ffffff', color: '#0369a1', border: '2px dashed #38bdf8', borderRadius: '10px',
            padding: '11px 16px', fontSize: '13.5px', fontWeight: 800, cursor: isRestoringFull ? 'wait' : 'pointer',
            opacity: isRestoringFull ? 0.75 : 1
          }}>
            {isRestoringFull ? <RefreshCw size={16} className="animate-spin" /> : <Upload size={16} />}
            <span>{isRestoringFull ? 'Memulihkan Data & Foto...' : 'RESTORE DARI FILE BACKUP (.posbackup.gz)'}</span>
            <input
              type="file"
              accept=".gz,.posbackup,.json"
              disabled={isRestoringFull}
              onChange={handleRestoreFullBackup}
              style={{ display: 'none' }}
            />
          </label>
        </div>
      </div>

      {/* INTRO BANNER EXCEL */}
      <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '16px 20px', display: 'flex', alignItems: 'center', gap: '16px' }}>
        <div style={{ width: '48px', height: '48px', borderRadius: '10px', background: '#e0f2fe', color: '#0284c7', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <FileSpreadsheet size={28} />
        </div>
        <div>
          <h4 style={{ margin: '0 0 4px 0', fontSize: '16px', fontWeight: 800, color: '#0f172a' }}>
            Integrasi & Backup Data Excel (.xlsx)
          </h4>
          <p style={{ margin: 0, fontSize: '13px', color: '#64748b', lineHeight: 1.5 }}>
            Export seluruh database operasional swalayan ke file Excel multi-sheet terstruktur, atau import data produk, pelanggan, dan supplier secara massal dari Excel.
          </p>
        </div>
      </div>

      {/* NOTIFICATION BANNERS */}
      {exportSuccessMsg && (
        <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '10px', padding: '14px 18px', display: 'flex', alignItems: 'center', gap: '12px', color: '#065f46', fontSize: '14px', fontWeight: 600 }}>
          <CheckCircle2 size={20} color="#059669" />
          <span>{exportSuccessMsg}</span>
        </div>
      )}

      {importResult && (
        <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '10px', padding: '16px 18px', display: 'flex', alignItems: 'flex-start', gap: '14px' }}>
          <CheckCircle2 size={24} color="#059669" style={{ marginTop: '2px' }} />
          <div>
            <h5 style={{ margin: '0 0 6px 0', fontSize: '15px', fontWeight: 800, color: '#065f46' }}>
              Import Data Excel Berhasil!
            </h5>
            <div style={{ fontSize: '13px', color: '#047857', display: 'flex', flexWrap: 'wrap', gap: '12px', marginTop: '4px' }}>
              <span>📦 <strong>{importResult.stats?.products || 0}</strong> Produk Baru</span>
              <span>🔄 <strong>{importResult.stats?.updatedProducts || 0}</strong> Produk Diperbarui</span>
              {importResult.stats?.variants > 0 && (
                <span>✨ <strong>{importResult.stats.variants}</strong> Varian Diperbarui</span>
              )}
              <span>👥 <strong>{importResult.stats?.customers || 0}</strong> Pelanggan Baru {importResult.stats?.updatedCustomers > 0 ? `(${importResult.stats.updatedCustomers} diperbarui)` : ''}</span>
              <span>🏢 <strong>{importResult.stats?.suppliers || 0}</strong> Supplier Baru {importResult.stats?.updatedSuppliers > 0 ? `(${importResult.stats.updatedSuppliers} diperbarui)` : ''}</span>
              <span>👤 <strong>{importResult.stats?.users || 0}</strong> Karyawan Baru {importResult.stats?.updatedUsers > 0 ? `(${importResult.stats.updatedUsers} diperbarui)` : ''}</span>
            </div>
          </div>
        </div>
      )}

      {importError && (
        <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '10px', padding: '14px 18px', display: 'flex', alignItems: 'center', gap: '12px', color: '#991b1b', fontSize: '14px' }}>
          <AlertCircle size={20} color="#dc2626" />
          <span>{importError}</span>
        </div>
      )}

      {/* TWO MAIN SECTIONS: EXPORT & IMPORT */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '20px' }}>
        
        {/* SECTION 1: EXPORT DATA */}
        <div style={{ background: 'white', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '24px', display: 'flex', flexDirection: 'column', gap: '20px', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div style={{ width: '40px', height: '40px', borderRadius: '8px', background: '#dcfce7', color: '#16a34a', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <ArrowDownCircle size={22} />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 800, color: '#0f172a' }}>Export Data ke Excel</h3>
              <p style={{ margin: '2px 0 0 0', fontSize: '12px', color: '#64748b' }}>Unduh data lengkap dalam 1 Master Workbook .xlsx</p>
            </div>
          </div>

          <p style={{ margin: 0, fontSize: '13px', color: '#334155', lineHeight: 1.6 }}>
            Ketika Anda mengklik tombol di bawah ini, seluruh data berikut akan diexport otomatis ke sheet masing-masing:
          </p>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            {[
              { icon: '📦', label: 'Manajemen Stok & Varian' },
              { icon: '🔄', label: 'Mutasi Stok' },
              { icon: '🛒', label: 'Pembelian Supplier (PO)' },
              { icon: '👥', label: 'Data Pelanggan' },
              { icon: '🛍️', label: 'Riwayat Order Pelanggan' },
              { icon: '🏢', label: 'Data Supplier & Hutang' },
              { icon: '👤', label: 'Data Karyawan' },
              { icon: '📊', label: 'Laporan & Analitik' },
              { icon: '🧾', label: 'Daftar Nota Penjualan' },
              { icon: '💸', label: 'Pengeluaran Operasional' },
              { icon: '🏦', label: 'Kas & Rekening' },
              { icon: '📒', label: 'Buku Mutasi Rekening' }
            ].map((item, idx) => (
              <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#f8fafc', border: '1px solid #f1f5f9', padding: '8px 12px', borderRadius: '8px', fontSize: '12px', fontWeight: 600, color: '#334155' }}>
                <span>{item.icon}</span>
                <span>{item.label}</span>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={handleExportAll}
            disabled={isExporting}
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px',
              width: '100%', padding: '14px 20px', borderRadius: '10px',
              background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
              color: 'white', border: 'none', fontWeight: 800, fontSize: '15px',
              cursor: isExporting ? 'not-allowed' : 'pointer',
              boxShadow: '0 4px 6px -1px rgba(16, 185, 129, 0.25)',
              transition: 'all 0.15s'
            }}
          >
            {isExporting ? (
              <>
                <RefreshCw size={20} className="spin" />
                <span>Memproses Export Excel...</span>
              </>
            ) : (
              <>
                <Download size={20} />
                <span>EXPORT SEMUA DATA (EXCEL .XLSX)</span>
              </>
            )}
          </button>
        </div>

        {/* SECTION 2: IMPORT DATA */}
        <div style={{ background: 'white', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '24px', display: 'flex', flexDirection: 'column', gap: '20px', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div style={{ width: '40px', height: '40px', borderRadius: '8px', background: '#eff6ff', color: '#2563eb', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <ArrowUpCircle size={22} />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 800, color: '#0f172a' }}>Import Data dari Excel</h3>
              <p style={{ margin: '2px 0 0 0', fontSize: '12px', color: '#64748b' }}>Unggah file Excel untuk menambah atau update data massal</p>
            </div>
          </div>

          <p style={{ margin: 0, fontSize: '13px', color: '#334155', lineHeight: 1.6 }}>
            Unggah file Master Excel atau download template format standar jika ingin mengisi data baru:
          </p>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 12px', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', fontSize: '12px', color: '#166534' }}>
            <span>📦</span>
            <span>
              <strong>Pola Kemasan Multi-Tier:</strong> Mendukung Barcode Dus (Karton) & Barcode Eceran, Rasio Isi Dus, Satuan Menengah (Slop/Renceng), serta Harga Grosir & Dus otomatis!
            </span>
          </div>

          {/* TEMPLATE DOWNLOAD BUTTONS */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ fontSize: '11px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
              Download Template Standar:
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <a
                href="/Template_Master_SKU_Ritel_Indonesia_POSMart.xlsx"
                download
                style={{ padding: '7px 14px', borderRadius: '8px', fontSize: '12px', fontWeight: 800, background: '#dcfce7', color: '#15803d', border: '1px solid #86efac', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px', textDecoration: 'none', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}
              >
                <Download size={14} /> Template 981 SKU Ritel Indonesia (100% Barcode Pabrik &amp; Foto Asli)
              </a>
              <button
                type="button"
                onClick={() => downloadExcelTemplate('MASTER')}
                style={{ padding: '7px 14px', borderRadius: '8px', fontSize: '12px', fontWeight: 800, background: '#e0f2fe', color: '#0369a1', border: '1px solid #7dd3fc', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}
              >
                <Download size={14} /> ✨ Template Master (Lengkap 5-in-1 + Panduan)
              </button>
              <button
                type="button"
                onClick={() => downloadExcelTemplate('PRODUCT')}
                style={{ padding: '6px 12px', borderRadius: '6px', fontSize: '12px', fontWeight: 600, background: '#f8fafc', color: '#475569', border: '1px solid #e2e8f0', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}
              >
                <Download size={14} /> Template Produk & Varian
              </button>
              <button
                type="button"
                onClick={() => downloadExcelTemplate('CUSTOMER')}
                style={{ padding: '6px 12px', borderRadius: '6px', fontSize: '12px', fontWeight: 600, background: '#f8fafc', color: '#475569', border: '1px solid #e2e8f0', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}
              >
                <Download size={14} /> Template Pelanggan
              </button>
              <button
                type="button"
                onClick={() => downloadExcelTemplate('SUPPLIER')}
                style={{ padding: '6px 12px', borderRadius: '6px', fontSize: '12px', fontWeight: 600, background: '#f8fafc', color: '#475569', border: '1px solid #e2e8f0', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}
              >
                <Download size={14} /> Template Supplier & Hutang
              </button>
              <button
                type="button"
                onClick={() => downloadExcelTemplate('USER')}
                style={{ padding: '6px 12px', borderRadius: '6px', fontSize: '12px', fontWeight: 600, background: '#f8fafc', color: '#475569', border: '1px solid #e2e8f0', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}
              >
                <Download size={14} /> Template Karyawan & Kasir
              </button>
            </div>
          </div>

          {/* FILE UPLOAD DROPZONE */}
          <div style={{
            border: '2px dashed #cbd5e1', borderRadius: '10px', padding: '24px 16px',
            textAlign: 'center', background: '#f8fafc', cursor: 'pointer',
            transition: 'border-color 0.2s'
          }}>
            <input
              type="file"
              id="excel-file-input"
              accept=".xlsx, .xls"
              onChange={handleFileChange}
              style={{ display: 'none' }}
            />
            <label htmlFor="excel-file-input" style={{ cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
              <div style={{ width: '44px', height: '44px', borderRadius: '50%', background: '#e2e8f0', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#475569' }}>
                <Upload size={22} />
              </div>
              <div style={{ fontSize: '14px', fontWeight: 700, color: '#0f172a' }}>
                {isParsing ? 'Membaca File Excel...' : 'Klik untuk Pilih File Excel (.xlsx)'}
              </div>
              <div style={{ fontSize: '12px', color: '#64748b' }}>
                Mendukung Master Workbook atau file lembar tunggal
              </div>
            </label>
          </div>

        </div>
      </div>

      {/* MODAL / SECTION PREVIEW IMPORT */}
      {parsedData && (
        <div style={{ background: 'white', border: '2px solid #3b82f6', borderRadius: '12px', padding: '24px', boxShadow: '0 10px 15px -3px rgba(0,0,0,0.1)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <h4 style={{ margin: 0, fontSize: '17px', fontWeight: 800, color: '#0f172a' }}>
                  Pratinjau Data Siap Diimpor
                </h4>
                <span style={{ fontSize: '12px', fontWeight: 700, background: '#dbeafe', color: '#1d4ed8', padding: '3px 10px', borderRadius: '20px' }}>
                  {parsedData.fileName}
                </span>
              </div>
              <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: '#64748b' }}>
                Periksa data yang terdeteksi sebelum memasukkannya ke database aplikasi.
              </p>
            </div>

            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                type="button"
                onClick={() => setParsedData(null)}
                disabled={isImporting}
                style={{ padding: '8px 16px', borderRadius: '8px', background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1', fontWeight: 600, fontSize: '13px', cursor: 'pointer' }}
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleExecuteImport}
                disabled={isImporting || parsedData.totalRows === 0}
                style={{
                  padding: '8px 20px', borderRadius: '8px',
                  background: 'var(--primary, #ef4444)', color: 'white',
                  border: 'none', fontWeight: 800, fontSize: '14px',
                  cursor: isImporting ? 'not-allowed' : 'pointer',
                  display: 'flex', alignItems: 'center', gap: '8px'
                }}
              >
                {isImporting ? <RefreshCw size={16} className="spin" /> : <Check size={16} />}
                <span>Mulai Proses Import ({parsedData.totalRows} Baris)</span>
              </button>
            </div>
          </div>

          {/* DETECTED MODULES STATS */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '20px' }}>
            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px 14px' }}>
              <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 600, textTransform: 'uppercase' }}>Manajemen Stok</div>
              <div style={{ fontSize: '18px', fontWeight: 800, color: '#0f172a', marginTop: '2px' }}>
                {parsedData.products.length} <span style={{ fontSize: '12px', fontWeight: 500, color: '#64748b' }}>produk</span>
              </div>
              {parsedData.totalVariants !== undefined && parsedData.totalVariants > 0 && (
                <div style={{ fontSize: '11px', color: '#7c3aed', fontWeight: 700, marginTop: '4px' }}>
                  ✨ {parsedData.totalVariants} varian terdeteksi
                </div>
              )}
            </div>

            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px 14px' }}>
              <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 600, textTransform: 'uppercase' }}>Data Pelanggan</div>
              <div style={{ fontSize: '18px', fontWeight: 800, color: '#0f172a', marginTop: '2px' }}>
                {parsedData.customers.length} <span style={{ fontSize: '12px', fontWeight: 500, color: '#64748b' }}>pelanggan</span>
              </div>
            </div>

            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px 14px' }}>
              <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 600, textTransform: 'uppercase' }}>Data Supplier</div>
              <div style={{ fontSize: '18px', fontWeight: 800, color: '#0f172a', marginTop: '2px' }}>
                {parsedData.suppliers.length} <span style={{ fontSize: '12px', fontWeight: 500, color: '#64748b' }}>supplier</span>
              </div>
            </div>

            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px 14px' }}>
              <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 600, textTransform: 'uppercase' }}>Data Karyawan</div>
              <div style={{ fontSize: '18px', fontWeight: 800, color: '#0f172a', marginTop: '2px' }}>
                {parsedData.users.length} <span style={{ fontSize: '12px', fontWeight: 500, color: '#64748b' }}>karyawan</span>
              </div>
            </div>
          </div>

          {/* SAMPLE PREVIEW TABLE (TOP 5 PRODUCTS) */}
          {parsedData.products.length > 0 && (
            <div style={{ marginBottom: '16px' }}>
              <div style={{ fontSize: '12px', fontWeight: 700, color: '#475569', marginBottom: '8px' }}>
                Contoh 5 Baris Pertama Produk yang Terbaca:
              </div>
              <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'left' }}>
                  <thead style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                    <tr>
                      <th style={{ padding: '8px 12px' }}>Barcode (Dus / Eceran)</th>
                      <th style={{ padding: '8px 12px' }}>Nama Produk</th>
                      <th style={{ padding: '8px 12px' }}>Kategori & Satuan</th>
                      <th style={{ padding: '8px 12px' }}>Pola Kemasan</th>
                      <th style={{ padding: '8px 12px', textAlign: 'right' }}>Harga Modal</th>
                      <th style={{ padding: '8px 12px', textAlign: 'right' }}>Harga Eceran</th>
                      <th style={{ padding: '8px 12px', textAlign: 'right' }}>Grosir Satuan</th>
                      <th style={{ padding: '8px 12px', textAlign: 'right' }}>Harga Dus</th>
                      <th style={{ padding: '8px 12px', textAlign: 'center' }}>Total Stok</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsedData.products.slice(0, 5).map((p, idx) => {
                      const boxBarcode = p.boxBarcode || p.box_barcode;
                      const retailBarcode = p.retailBarcode || p.retail_barcode || p.barcode;
                      const boxCap = Number(p.boxCapacity ?? p.box_capacity ?? 1);
                      const boxPrice = Number(p.boxPrice ?? p.box_price ?? 0);
                      const minWholesale = Number(p.minWholesaleQty ?? p.min_wholesale_qty ?? 1);
                      const unit = p.unit || 'Pcs';
                      const stockVal = Number(p.stock || 0);

                      return (
                        <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '8px 12px', fontSize: '11px' }}>
                            {boxBarcode && (
                              <div style={{ display: 'inline-block', background: '#fef3c7', color: '#92400e', padding: '1px 6px', borderRadius: '4px', fontWeight: 700, marginRight: '4px', marginBottom: '2px' }}>
                                Dus: {boxBarcode}
                              </div>
                            )}
                            {retailBarcode && (
                              <div style={{ display: 'inline-block', background: '#e0f2fe', color: '#0369a1', padding: '1px 6px', borderRadius: '4px', fontWeight: 600 }}>
                                Ecer: {retailBarcode}
                              </div>
                            )}
                            {!boxBarcode && !retailBarcode && (
                              <span style={{ color: '#94a3b8', fontFamily: 'monospace' }}>{p.sku || '-'}</span>
                            )}
                          </td>
                          <td style={{ padding: '8px 12px', fontWeight: 600 }}>{p.name}</td>
                          <td style={{ padding: '8px 12px' }}>
                            <div>{p.category || '-'}</div>
                            <div style={{ fontSize: '11px', color: '#64748b' }}>Satuan: {unit}</div>
                          </td>
                          <td style={{ padding: '8px 12px' }}>
                            {boxCap > 1 ? (
                              <div style={{ fontSize: '11px', fontWeight: 700, color: '#4338ca' }}>
                                1 Dus = {boxCap} {unit}
                              </div>
                            ) : null}
                            {p.midUnitName || p.mid_unit_name ? (
                              <div style={{ fontSize: '11px', color: '#059669', fontWeight: 600 }}>
                                1 {p.midUnitName || p.mid_unit_name} = {p.midCapacity || p.mid_capacity} {unit}
                              </div>
                            ) : null}
                            {p.variants && p.variants.length > 0 ? (
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '3px', marginTop: '2px' }}>
                                {p.variants.map((v: any, vIdx: number) => (
                                  <span key={vIdx} style={{ fontSize: '10px', background: '#f3e8ff', color: '#7e22ce', padding: '1px 5px', borderRadius: '4px', fontWeight: 600 }}>
                                    {v.name}: {v.stock}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                            {boxCap <= 1 && !p.midUnitName && !p.mid_unit_name && (!p.variants || p.variants.length === 0) && (
                              <span style={{ color: '#94a3b8', fontSize: '11px' }}>Eceran Murni</span>
                            )}
                          </td>
                          <td style={{ padding: '8px 12px', textAlign: 'right' }}>
                            Rp {Number(p.purchase_price ?? p.purchasePrice ?? 0).toLocaleString('id-ID')}
                          </td>
                          <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 700, color: '#16a34a' }}>
                            Rp {Number(p.selling_price ?? p.sellingPrice ?? 0).toLocaleString('id-ID')}
                          </td>
                          <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 700, color: '#0284c7' }}>
                            <div>Rp {Number(p.wholesale_price ?? p.wholesalePrice ?? 0).toLocaleString('id-ID')}</div>
                            {minWholesale > 1 && (
                              <div style={{ fontSize: '10px', color: '#64748b', fontWeight: 500 }}>Min {minWholesale} {unit}</div>
                            )}
                          </td>
                          <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 700, color: '#d97706' }}>
                            {boxPrice > 0 ? `Rp ${boxPrice.toLocaleString('id-ID')}` : '-'}
                          </td>
                          <td style={{ padding: '8px 12px', textAlign: 'center' }}>
                            <div style={{ fontWeight: 800 }}>{stockVal} {unit}</div>
                            {boxCap > 1 && (
                              <div style={{ fontSize: '10.5px', color: '#64748b' }}>±{Math.floor(stockVal / boxCap)} Dus</div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SAMPLE PREVIEW TABLE (TOP 5 CUSTOMERS) */}
          {parsedData.customers.length > 0 && (
            <div style={{ marginBottom: (parsedData.suppliers.length > 0 || parsedData.users.length > 0) ? '16px' : '0' }}>
              <div style={{ fontSize: '12px', fontWeight: 700, color: '#475569', marginBottom: '8px' }}>
                Contoh 5 Baris Pertama Pelanggan yang Terbaca:
              </div>
              <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'left' }}>
                  <thead style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                    <tr>
                      <th style={{ padding: '8px 12px' }}>Nama Pelanggan</th>
                      <th style={{ padding: '8px 12px' }}>Tipe</th>
                      <th style={{ padding: '8px 12px' }}>No. Telepon / WA</th>
                      <th style={{ padding: '8px 12px' }}>Alamat</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsedData.customers.slice(0, 5).map((c, idx) => (
                      <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '8px 12px', fontWeight: 600 }}>{c.name}</td>
                        <td style={{ padding: '8px 12px' }}>
                          <span style={{ fontSize: '11px', background: '#e0f2fe', color: '#0369a1', padding: '2px 6px', borderRadius: '4px', fontWeight: 600 }}>
                            {c.customerType || 'Retail'}
                          </span>
                        </td>
                        <td style={{ padding: '8px 12px' }}>{c.phone || '-'}</td>
                        <td style={{ padding: '8px 12px' }}>{c.address || '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SAMPLE PREVIEW TABLE (TOP 5 SUPPLIERS) */}
          {parsedData.suppliers.length > 0 && (
            <div style={{ marginBottom: parsedData.users.length > 0 ? '16px' : '0' }}>
              <div style={{ fontSize: '12px', fontWeight: 700, color: '#475569', marginBottom: '8px' }}>
                Contoh 5 Baris Pertama Supplier yang Terbaca:
              </div>
              <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'left' }}>
                  <thead style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                    <tr>
                      <th style={{ padding: '8px 12px' }}>Nama Supplier / Distributor</th>
                      <th style={{ padding: '8px 12px' }}>Kontak PIC</th>
                      <th style={{ padding: '8px 12px' }}>No. Telepon / WA</th>
                      <th style={{ padding: '8px 12px', textAlign: 'center' }}>Termin (Hari)</th>
                      <th style={{ padding: '8px 12px', textAlign: 'right' }}>Saldo Hutang Awal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsedData.suppliers.slice(0, 5).map((s, idx) => (
                      <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '8px 12px', fontWeight: 600 }}>{s.name}</td>
                        <td style={{ padding: '8px 12px' }}>{s.contact || '-'}</td>
                        <td style={{ padding: '8px 12px' }}>{s.phone || '-'}</td>
                        <td style={{ padding: '8px 12px', textAlign: 'center' }}>{s.payment_term_days || 0} hari</td>
                        <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 700, color: s.payable > 0 ? '#ef4444' : '#64748b' }}>
                          Rp {Number(s.payable || 0).toLocaleString('id-ID')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SAMPLE PREVIEW TABLE (TOP 5 USERS / EMPLOYEES) */}
          {parsedData.users.length > 0 && (
            <div>
              <div style={{ fontSize: '12px', fontWeight: 700, color: '#475569', marginBottom: '8px' }}>
                Contoh 5 Baris Pertama Karyawan / Staf yang Terbaca:
              </div>
              <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'left' }}>
                  <thead style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                    <tr>
                      <th style={{ padding: '8px 12px' }}>Username</th>
                      <th style={{ padding: '8px 12px' }}>Nama Lengkap</th>
                      <th style={{ padding: '8px 12px' }}>Role / Jabatan</th>
                      <th style={{ padding: '8px 12px', textAlign: 'center' }}>Shift</th>
                      <th style={{ padding: '8px 12px', textAlign: 'center' }}>PIN Kasir</th>
                      <th style={{ padding: '8px 12px', textAlign: 'center' }}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsedData.users.slice(0, 5).map((u, idx) => (
                      <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '8px 12px', fontFamily: 'monospace', fontWeight: 700 }}>{u.username}</td>
                        <td style={{ padding: '8px 12px', fontWeight: 600 }}>{u.name}</td>
                        <td style={{ padding: '8px 12px' }}>
                          <span style={{ fontSize: '11px', background: '#f1f5f9', color: '#334155', padding: '2px 8px', borderRadius: '4px', fontWeight: 700 }}>
                            {u.role}
                          </span>
                        </td>
                        <td style={{ padding: '8px 12px', textAlign: 'center' }}>Shift {u.shift || 'A'}</td>
                        <td style={{ padding: '8px 12px', textAlign: 'center', fontFamily: 'monospace' }}>{u.pin || '••••••'}</td>
                        <td style={{ padding: '8px 12px', textAlign: 'center' }}>
                          <span style={{ fontSize: '11px', background: u.is_active ? '#dcfce7' : '#fee2e2', color: u.is_active ? '#15803d' : '#b91c1c', padding: '2px 6px', borderRadius: '4px', fontWeight: 700 }}>
                            {u.is_active ? 'Aktif' : 'Non-Aktif'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

        </div>
      )}

    </div>
  );
};

export default ExportImportSettings;
